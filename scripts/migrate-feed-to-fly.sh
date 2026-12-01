#!/usr/bin/env bash
#
# Uploads the local germar-tutor data to the app's Fly.io volume.
#
#   1. Feed: hermes folder (.md, .ogg, .cues.json, .last-session.json), without
#      *.ogg.bak nor the legacy *-aN.ogg audio files.
#   2. vocab.db: copy made with `sqlite3 .backup` (consistent even if the local app
#      is open). Without sqlite3 the file is copied as-is.
#
# Idempotent: what already exists on the volume is not overwritten, and a remote
# vocab.db that already has data is kept unless you pass --force-db.
#
# Usage:
#   scripts/migrate-feed-to-fly.sh [--dry-run] [--yes] [--force-db]
#
#   --dry-run    builds the local archive and shows the plan. Does not call fly.
#   --yes        does not ask for confirmation.
#   --force-db   replaces the remote vocab.db even if it already has data (keeps a copy).
#
# Environment variables:
#   FLY_APP   Fly.io app             (default: german-tutor)
#   FEED_SRC  local feed folder      (default: ~/.hermes/cron/output/german-news-feed)
#   DB_SRC    local vocab.db         (default: ~/.germar-tutor/data/vocab.db)

set -euo pipefail

APP="${FLY_APP:-german-tutor}"
FEED_SRC="${FEED_SRC:-$HOME/.hermes/cron/output/german-news-feed}"
DB_SRC="${DB_SRC:-$HOME/.germar-tutor/data/vocab.db}"
REMOTE_ARCHIVE="/data/import.tar.gz"

DRY_RUN=0
ASSUME_YES=0
FORCE_DB=0

die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
warn() { printf 'WARNING: %s\n' "$*" >&2; }
info() { printf '%s\n' "$*"; }

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --yes) ASSUME_YES=1 ;;
    --force-db) FORCE_DB=1 ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) die "unknown option: $1 (use --help)" ;;
  esac
  shift
done

command -v tar >/dev/null 2>&1 || die "tar is not installed"
[ -d "$FEED_SRC" ] || die "feed folder does not exist: $FEED_SRC (set FEED_SRC)"
if [ "$DRY_RUN" -eq 0 ]; then
  command -v fly >/dev/null 2>&1 || die "flyctl is not installed (https://fly.io/docs/flyctl/install/)"
fi
FEED_SRC="$(cd "$FEED_SRC" && pwd -P)"

# Everything temporary lives in its own directory, which is removed on exit. In
# --dry-run it is kept so you can inspect the archive.
WORK="$(mktemp -d "${TMPDIR:-/tmp}/germar-migrate.XXXXXX")"
cleanup() {
  if [ "$DRY_RUN" -eq 1 ]; then
    info "Dry-run archive kept at: $WORK"
  else
    rm -rf "$WORK"
  fi
}
trap cleanup EXIT
mkdir -p "$WORK/payload"

# --- 1. Local packaging -----------------------------------------------------

# The feed goes in as a symlink to the real folder; tar -h follows it without
# copying it to disk (so gigabytes are not duplicated on the local disk).
ln -s "$FEED_SRC" "$WORK/payload/feed"
members=(feed)

db_note="no vocab.db at $DB_SRC: only the feed is migrated"
if [ -f "$DB_SRC" ]; then
  mkdir -p "$WORK/payload/db"
  if command -v sqlite3 >/dev/null 2>&1; then
    sqlite3 "$DB_SRC" <<SQL
.timeout 5000
.backup '$WORK/payload/db/vocab.db'
SQL
    db_note="vocab.db: consistent copy (sqlite3 .backup)"
  else
    warn "sqlite3 is not installed: copying vocab.db as-is. Stop the local app before migrating, or pending changes in vocab.db-wal are lost."
    cp "$DB_SRC" "$WORK/payload/db/vocab.db"
    if [ -s "$DB_SRC-wal" ]; then
      cp "$DB_SRC-wal" "$WORK/payload/db/vocab.db-wal"
    fi
    db_note="vocab.db: direct copy (no sqlite3)"
  fi
  members+=(db)
else
  warn "cannot find $DB_SRC: migrating only the feed"
fi

ARCHIVE="$WORK/germar-import.tar.gz"
tar -h -C "$WORK/payload" \
  --exclude='*.ogg.bak' --exclude='*-a[0-9]*.ogg' \
  -czf "$ARCHIVE" "${members[@]}"

n_entries=$(tar -tzf "$ARCHIVE" | grep -c '^feed/.' || true)
n_bak=$(find -L "$FEED_SRC" -maxdepth 1 -type f -name '*.ogg.bak' | wc -l | tr -d ' ')
n_legacy=$(find -L "$FEED_SRC" -maxdepth 1 -type f -name '*-a[0-9]*.ogg' | wc -l | tr -d ' ')
archive_h=$(du -h "$ARCHIVE" | cut -f1)
archive_bytes=$(wc -c < "$ARCHIVE" | tr -d ' ')

info ""
info "Migration plan -> app $APP"
info "  local feed:  $FEED_SRC"
info "               $n_entries entries in the archive; excluded: $n_bak x *.ogg.bak, $n_legacy x legacy audio *-aN.ogg"
info "  database:    $db_note"
info "  archive:     $archive_h (uploaded to $REMOTE_ARCHIVE and deleted afterwards)"
info ""
if [ "$archive_bytes" -gt 1073741824 ]; then
  warn "the archive exceeds 1 GB. Extracting it takes the same amount again on the 3 GB volume; the remote side checks before extracting."
fi

if [ "$DRY_RUN" -eq 1 ]; then
  info "--dry-run mode: fly is not called. With confirmation, it would:"
  info "  1. upload the archive to $REMOTE_ARCHIVE in app $APP (fly ssh sftp put)"
  info "  2. extract the feed into /data/feed without overwriting existing files"
  info "  3. replace /data/db/vocab.db only if the remote one has no data (or with --force-db)"
  info "  4. restart the app if the database is replaced"
  info "  5. delete $REMOTE_ARCHIVE"
  info "Your local files are never modified."
  exit 0
fi

# --- 2. Confirmation ----------------------------------------------------------

if [ "$ASSUME_YES" -eq 0 ]; then
  [ -t 0 ] || die "no terminal to confirm with; add --yes if this is intended"
  read -r -p "Upload and apply to app $APP? [y/N] " answer
  # The Spanish affirmatives (s, si, sí) are still accepted as "yes".
  case "$answer" in
    y|Y|s|S|si|sí|Sí) ;;
    *) info "Cancelled. Nothing was uploaded."; exit 0 ;;
  esac
fi

# --- 3. Upload ----------------------------------------------------------------

info "Uploading the archive to $REMOTE_ARCHIVE..."
fly ssh sftp put "$ARCHIVE" "$REMOTE_ARCHIVE" -a "$APP"

# --- 4. Remote apply ----------------------------------------------------------
# The script travels base64-encoded inside the `fly ssh console` command, so there
# is no quoting to fight with. It runs as root (fly ssh logs in as root).

REMOTE_SCRIPT="$WORK/remote-apply.sh"
cat > "$REMOTE_SCRIPT" <<'REMOTE'
set -eu

FORCE_DB="${1:-0}"
ARCHIVE=/data/import.tar.gz
STAGE=/data/import-staging
TS=$(date +%Y%m%d-%H%M%S)

if [ ! -f "$ARCHIVE" ]; then
  echo "ERROR: $ARCHIVE does not exist" >&2
  exit 1
fi

# The archive and its extracted contents take up space at the same time: room for both is needed.
size=$(stat -c %s "$ARCHIVE")
need=$((size + size / 5 + 52428800))
avail=$(df -B1 --output=avail /data | tail -n 1 | tr -d ' ')
if [ "$avail" -lt "$need" ]; then
  echo "ERROR: not enough free space in /data (free=${avail}B, needed=${need}B). Grow the volume or free up space." >&2
  exit 1
fi

mkdir -p /data/feed /data/db
rm -rf "$STAGE"
mkdir -p "$STAGE"
tar -xzf "$ARCHIVE" -C "$STAGE"

# Reading the database as root would create -wal/-shm files owned by root, and the
# app (user node) could not write them. So it is read as node whenever possible.
as_app_user() {
  if [ "$(id -u)" -eq 0 ]; then
    setpriv --reuid=node --regid=node --init-groups "$@"
  else
    "$@"
  fi
}

# 1) Feed: only what is missing is copied. What already exists on the volume (e.g.
#    sessions generated by the app) is left alone.
copied=0
kept=0
for f in "$STAGE"/feed/* "$STAGE"/feed/.[!.]*; do
  if [ ! -f "$f" ]; then
    continue
  fi
  name=$(basename "$f")
  if [ -e "/data/feed/$name" ]; then
    kept=$((kept + 1))
  else
    mv "$f" "/data/feed/$name"
    copied=$((copied + 1))
  fi
done
echo "feed: copied=$copied already_existed=$kept"

# 2) vocab.db. The file date cannot decide: the app creates an empty vocab.db on its
#    first boot, so it would always look "newer". The contents are checked instead: if
#    the remote one has rows in any table, it is not replaced.
RESULT_DB=no-local-vocab-db
if [ -f "$STAGE/db/vocab.db" ]; then
  COUNT_JS="const D=require('better-sqlite3');const db=new D(process.argv[1],{readonly:true,fileMustExist:true});const t=['vocabulary','practice_log','provider_credentials','generation_topics','app_settings','generation_runs'];console.log(t.map(x=>x+'='+db.prepare('SELECT COUNT(*) AS n FROM '+x).get().n).join(' '));"
  counts="no-remote-vocab-db"
  has_data=0
  if [ -f /data/db/vocab.db ]; then
    if counts=$(cd /app && as_app_user node -e "$COUNT_JS" /data/db/vocab.db 2>/dev/null); then
      case "$counts" in *=[1-9]*) has_data=1 ;; esac
    else
      counts="unreadable"
      has_data=1
    fi
  fi
  echo "remote vocab.db: $counts"

  if [ "$has_data" -eq 1 ] && [ "$FORCE_DB" != 1 ]; then
    RESULT_DB=kept
    echo "vocab.db: the remote one already has data; not replacing it (use --force-db to do so)"
  else
    if [ -e /data/db/vocab.db ]; then
      mv /data/db/vocab.db "/data/db/vocab.db.antes-de-importar-$TS"
    fi
    for ext in -wal -shm; do
      if [ -e "/data/db/vocab.db$ext" ]; then
        mv "/data/db/vocab.db$ext" "/data/db/vocab.db.antes-de-importar-$TS$ext"
      fi
    done
    mv "$STAGE/db/vocab.db" /data/db/vocab.db
    if [ -e "$STAGE/db/vocab.db-wal" ]; then
      mv "$STAGE/db/vocab.db-wal" /data/db/vocab.db-wal
    fi
    RESULT_DB=replaced
  fi
fi

rm -rf "$STAGE"
rm -f "$ARCHIVE"
if [ "$(id -u)" -eq 0 ]; then
  chown -R node:node /data/feed /data/db
fi
echo "RESULT db=$RESULT_DB"
REMOTE

REMOTE_B64=$(base64 < "$REMOTE_SCRIPT" | tr -d '\n')
info "Extracting and importing into the volume (this may take a while)..."
if ! REMOTE_OUT=$(fly ssh console -a "$APP" -C "sh -c 'echo $REMOTE_B64 | base64 -d | sh -s -- $FORCE_DB'"); then
  printf '%s\n' "$REMOTE_OUT" >&2
  die "remote import failed. The archive is still at $REMOTE_ARCHIVE: check the error and run the script again."
fi
printf '%s\n' "$REMOTE_OUT"
if ! grep -q '^RESULT db=' <<< "$REMOTE_OUT"; then
  die "the remote import did not confirm the result. The archive is still at $REMOTE_ARCHIVE: check the output and run the script again."
fi

# --- 5. Restart and next steps ------------------------------------------------
# The app has the previous vocab.db open. After replacing it, it must be restarted
# to open the new one; otherwise it would keep writing to the old file.

if grep -q '^RESULT db=replaced$' <<< "$REMOTE_OUT"; then
  info "Restarting the app so it opens the new vocab.db..."
  fly apps restart "$APP"
fi

info ""
info "Done. Your local files were not modified."
info "Next steps:"
info "  - Status and logs:  fly status -a $APP   and   fly logs -a $APP"
info "  - Open the app and check the feed and the vocabulary."
info "  - Previous copies of the database (vocab.db.antes-de-importar-*) are still on the volume."
info "  - If the local database had API keys saved, Fly's SECRETS_KEY must be the same (see DEPLOY.md)."
