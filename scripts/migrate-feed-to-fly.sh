#!/usr/bin/env bash
#
# Sube los datos locales de germar-tutor al volumen de Fly.io de la app.
#
#   1. Feed: carpeta de hermes (.md, .ogg, .cues.json, .last-session.json), sin
#      *.ogg.bak ni los audios legacy *-aN.ogg.
#   2. vocab.db: copia con `sqlite3 .backup` (consistente aunque la app local
#      esté abierta). Sin sqlite3 se copia el fichero tal cual.
#
# Idempotente: lo que ya existe en el volumen no se sobrescribe, y una vocab.db
# remota que ya tenga datos se conserva salvo que pases --force-db.
#
# Uso:
#   scripts/migrate-feed-to-fly.sh [--dry-run] [--yes] [--force-db]
#
#   --dry-run    construye el archivo local y muestra el plan. No llama a fly.
#   --yes        no pide confirmación.
#   --force-db   reemplaza la vocab.db remota aunque ya tenga datos (guarda una copia).
#
# Variables de entorno:
#   FLY_APP   app de Fly.io          (por defecto: germar-tutor)
#   FEED_SRC  carpeta local del feed (por defecto: ~/.hermes/cron/output/german-news-feed)
#   DB_SRC    vocab.db local         (por defecto: ~/.germar-tutor/data/vocab.db)

set -euo pipefail

APP="${FLY_APP:-germar-tutor}"
FEED_SRC="${FEED_SRC:-$HOME/.hermes/cron/output/german-news-feed}"
DB_SRC="${DB_SRC:-$HOME/.germar-tutor/data/vocab.db}"
REMOTE_ARCHIVE="/data/import.tar.gz"

DRY_RUN=0
ASSUME_YES=0
FORCE_DB=0

die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
warn() { printf 'AVISO: %s\n' "$*" >&2; }
info() { printf '%s\n' "$*"; }

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --yes) ASSUME_YES=1 ;;
    --force-db) FORCE_DB=1 ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) die "opción desconocida: $1 (usa --help)" ;;
  esac
  shift
done

command -v tar >/dev/null 2>&1 || die "falta tar"
[ -d "$FEED_SRC" ] || die "no existe la carpeta del feed: $FEED_SRC (define FEED_SRC)"
if [ "$DRY_RUN" -eq 0 ]; then
  command -v fly >/dev/null 2>&1 || die "falta flyctl (https://fly.io/docs/flyctl/install/)"
fi
FEED_SRC="$(cd "$FEED_SRC" && pwd -P)"

# Todo lo temporal vive en un directorio propio que se borra al salir. En
# --dry-run se conserva para que puedas inspeccionar el archivo.
WORK="$(mktemp -d "${TMPDIR:-/tmp}/germar-migrate.XXXXXX")"
cleanup() {
  if [ "$DRY_RUN" -eq 1 ]; then
    info "Archivo de prueba conservado en: $WORK"
  else
    rm -rf "$WORK"
  fi
}
trap cleanup EXIT
mkdir -p "$WORK/payload"

# --- 1. Empaquetado local ---------------------------------------------------

# El feed entra como enlace simbólico a la carpeta real; tar -h lo recorre sin
# copiarlo a disco (así no se duplican gigas en el disco local).
ln -s "$FEED_SRC" "$WORK/payload/feed"
members=(feed)

db_note="no hay vocab.db en $DB_SRC: solo se migra el feed"
if [ -f "$DB_SRC" ]; then
  mkdir -p "$WORK/payload/db"
  if command -v sqlite3 >/dev/null 2>&1; then
    sqlite3 "$DB_SRC" <<SQL
.timeout 5000
.backup '$WORK/payload/db/vocab.db'
SQL
    db_note="vocab.db: copia consistente (sqlite3 .backup)"
  else
    warn "sqlite3 no está instalado: copio vocab.db tal cual. Para la app local antes de migrar, o los cambios pendientes en vocab.db-wal se pierden."
    cp "$DB_SRC" "$WORK/payload/db/vocab.db"
    if [ -s "$DB_SRC-wal" ]; then
      cp "$DB_SRC-wal" "$WORK/payload/db/vocab.db-wal"
    fi
    db_note="vocab.db: copia directa (sin sqlite3)"
  fi
  members+=(db)
else
  warn "no encuentro $DB_SRC: se migra solo el feed"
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
info "Plan de migración -> app $APP"
info "  feed local:  $FEED_SRC"
info "               $n_entries entradas en el archivo; excluidos: $n_bak x *.ogg.bak, $n_legacy x audios legacy *-aN.ogg"
info "  base datos:  $db_note"
info "  archivo:     $archive_h (se sube a $REMOTE_ARCHIVE y se borra al terminar)"
info ""
if [ "$archive_bytes" -gt 1073741824 ]; then
  warn "el archivo supera 1 GB. Al extraerlo ocupa otro tanto en el volumen de 3 GB; el remoto lo comprueba antes de extraer."
fi

if [ "$DRY_RUN" -eq 1 ]; then
  info "Modo --dry-run: no se llama a fly. Con confirmación se haría:"
  info "  1. subir el archivo a $REMOTE_ARCHIVE en la app $APP (fly ssh sftp put)"
  info "  2. extraer el feed en /data/feed sin sobrescribir ficheros existentes"
  info "  3. reemplazar /data/db/vocab.db solo si la remota no tiene datos (o con --force-db)"
  info "  4. reiniciar la app si la base de datos se reemplaza"
  info "  5. borrar $REMOTE_ARCHIVE"
  info "Tus ficheros locales no se modifican en ningún caso."
  exit 0
fi

# --- 2. Confirmación ----------------------------------------------------------

if [ "$ASSUME_YES" -eq 0 ]; then
  [ -t 0 ] || die "sin terminal para confirmar; añade --yes si es intencionado"
  read -r -p "¿Subir y aplicar en la app $APP? [y/N] " answer
  case "$answer" in
    y|Y|s|S|si|sí|Sí) ;;
    *) info "Cancelado. No se ha subido nada."; exit 0 ;;
  esac
fi

# --- 3. Subida ----------------------------------------------------------------

info "Subiendo el archivo a $REMOTE_ARCHIVE..."
fly ssh sftp put "$ARCHIVE" "$REMOTE_ARCHIVE" -a "$APP"

# --- 4. Aplicación remota -----------------------------------------------------
# El script viaja en base64 dentro del comando de `fly ssh console`, así no hay
# que pelear con las comillas. Corre como root (fly ssh entra como root).

REMOTE_SCRIPT="$WORK/remote-apply.sh"
cat > "$REMOTE_SCRIPT" <<'REMOTE'
set -eu

FORCE_DB="${1:-0}"
ARCHIVE=/data/import.tar.gz
STAGE=/data/import-staging
TS=$(date +%Y%m%d-%H%M%S)

if [ ! -f "$ARCHIVE" ]; then
  echo "ERROR: no existe $ARCHIVE" >&2
  exit 1
fi

# El archivo y su contenido extraído ocupan a la vez: hace falta espacio para ambos.
size=$(stat -c %s "$ARCHIVE")
need=$((size + size / 5 + 52428800))
avail=$(df -B1 --output=avail /data | tail -n 1 | tr -d ' ')
if [ "$avail" -lt "$need" ]; then
  echo "ERROR: espacio libre insuficiente en /data (libre=${avail}B, necesario=${need}B). Amplía el volumen o libera espacio." >&2
  exit 1
fi

mkdir -p /data/feed /data/db
rm -rf "$STAGE"
mkdir -p "$STAGE"
tar -xzf "$ARCHIVE" -C "$STAGE"

# Leer la base como root crearía ficheros -wal/-shm propiedad de root, y la app
# (usuario node) no podría escribirlos. Por eso se lee como node cuando se puede.
as_app_user() {
  if [ "$(id -u)" -eq 0 ]; then
    setpriv --reuid=node --regid=node --init-groups "$@"
  else
    "$@"
  fi
}

# 1) Feed: solo se copia lo que falta. Lo que ya existe en el volumen (p. ej.
#    sesiones generadas por la app) no se toca.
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
echo "feed: copiados=$copied ya_existian=$kept"

# 2) vocab.db. El fichero de fecha no sirve para decidir: la app crea una vocab.db
#    vacía en el primer arranque, así que siempre parecería "más nueva". Se mira
#    el contenido: si la remota tiene filas en alguna tabla, no se reemplaza.
RESULT_DB=sin-vocab-db-local
if [ -f "$STAGE/db/vocab.db" ]; then
  COUNT_JS="const D=require('better-sqlite3');const db=new D(process.argv[1],{readonly:true,fileMustExist:true});const t=['vocabulary','practice_log','provider_credentials','generation_topics','app_settings','generation_runs'];console.log(t.map(x=>x+'='+db.prepare('SELECT COUNT(*) AS n FROM '+x).get().n).join(' '));"
  counts="sin-vocab-db-remota"
  has_data=0
  if [ -f /data/db/vocab.db ]; then
    if counts=$(cd /app && as_app_user node -e "$COUNT_JS" /data/db/vocab.db 2>/dev/null); then
      case "$counts" in *=[1-9]*) has_data=1 ;; esac
    else
      counts="no-se-pudo-leer"
      has_data=1
    fi
  fi
  echo "vocab.db remota: $counts"

  if [ "$has_data" -eq 1 ] && [ "$FORCE_DB" != 1 ]; then
    RESULT_DB=conservada
    echo "vocab.db: la remota ya tiene datos; no la reemplazo (usa --force-db para hacerlo)"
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
    RESULT_DB=reemplazada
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
info "Extrayendo e importando en el volumen (puede tardar)..."
if ! REMOTE_OUT=$(fly ssh console -a "$APP" -C "sh -c 'echo $REMOTE_B64 | base64 -d | sh -s -- $FORCE_DB'"); then
  printf '%s\n' "$REMOTE_OUT" >&2
  die "falló la importación remota. El archivo sigue en $REMOTE_ARCHIVE: revisa el error y vuelve a ejecutar el script."
fi
printf '%s\n' "$REMOTE_OUT"
if ! grep -q '^RESULT db=' <<< "$REMOTE_OUT"; then
  die "la importación remota no confirmó el resultado. El archivo sigue en $REMOTE_ARCHIVE: revisa la salida y vuelve a ejecutar el script."
fi

# --- 5. Reinicio y siguientes pasos ------------------------------------------
# La app tiene abierta la vocab.db anterior. Tras reemplazarla hay que reiniciarla
# para que abra la nueva; si no, seguiría escribiendo en el fichero antiguo.

if grep -q '^RESULT db=reemplazada$' <<< "$REMOTE_OUT"; then
  info "Reinicio la app para que abra la nueva vocab.db..."
  fly apps restart "$APP"
fi

info ""
info "Listo. Tus ficheros locales no se han modificado."
info "Siguientes pasos:"
info "  - Estado y logs:  fly status -a $APP   y   fly logs -a $APP"
info "  - Abre la app y revisa el feed y el vocabulario."
info "  - Las copias anteriores de la base (vocab.db.antes-de-importar-*) siguen en el volumen."
info "  - Si la base local tenía API keys guardadas, la SECRETS_KEY de Fly debe ser la misma (ver DEPLOY.md)."
