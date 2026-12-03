# Deploying to Fly.io

This guide deploys german-tutor to Fly.io with **a single machine** (`shared-cpu-1x`, 256 MB of RAM) and **a 3 GB volume**, within the free *legacy Hobby* plan. It is designed so you pay nothing. The [Costs and limits](#6-costs-and-limits-legacy-hobby-plan) section explains exactly what would start to be charged.

## Architecture

- A Node process (`node dist/server/entry.mjs`) serves the web app and the API. The image is defined in `Dockerfile` and includes `ffmpeg`, which encodes the audio generated with Gemini TTS (via OpenRouter) to MP3.
- A volume `germar_data` mounted at `/data`:
  - `/data/feed`: the feed (`.md`, `.ogg`, `.cues.json`, `.last-session.json`). Variable `FEED_OUTPUT_DIR`.
  - `/data/db`: the SQLite database `vocab.db`. Variable `DATA_DIR`.
- A single machine, always on (`auto_stop_machines = "off"`): the scheduler generates content every day.
- Time zone `Europe/Berlin`: streaks and schedules use local time.
- Health check: `GET /api/health`, which responds 200 while the database works.
- Non-secret configuration lives in `fly.toml`. Secrets are stored with `fly secrets` and never go into the repository.

## 1. Prerequisites

```bash
curl -L https://fly.io/install.sh | sh
fly auth login
```

You do not need Docker on your machine: `fly deploy --remote-only` builds the image on Fly.

## 2. First time, in this order

App names are global on Fly. If `german-tutor` is already taken, pick another one, change it in `app = "..."` in `fly.toml` and in `FLY_APP` when using the migration script.

### 2.1 App and volume

```bash
fly apps create german-tutor
fly volumes create germar_data --region fra --size 3 -a german-tutor
```

The volume uses the whole free allowance: 3 GB in total across all the organization's volumes. A volume can be extended with `fly volumes extend`, but not shrunk, and every GB above the limit is billed.

### 2.2 Secrets

Generate the encryption key **only once** and store it in a password manager:

```bash
openssl rand -base64 32
```

Then store the secrets without deploying (`--stage`):

```bash
fly secrets set --stage -a german-tutor \
  SECRETS_KEY='<openssl output>' \
  AUTH0_DOMAIN='<your-tenant>.eu.auth0.com' \
  AUTH0_CLIENT_ID='<client id>' \
  AUTH0_CLIENT_SECRET='<client secret>' \
  OWNER_EMAIL='you@example.com' \
  ALLOWED_EMAILS='you@example.com' \
  APP_URL='https://german-tutor.fly.dev'
```

| Variable | Required | Purpose |
|---|---|---|
| `SECRETS_KEY` | Yes | 32-byte base64 key that encrypts the API keys saved in `/settings` (OpenRouter, OpenCode Go, Tavily). **It must always stay the same: if you change it, the keys already saved can no longer be decrypted** and you will have to enter them again in `/settings`. |
| `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET` | Yes (production) | Auth0 sign-in (section 4.1). The three are used together: when all three are set, Auth0 is the sign-in. Otherwise Google is used, if its variables are set. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Only for Google sign-in | Google sign-in (section 4.2). Not used while the three `AUTH0_*` variables are set. |
| `ALLOWED_EMAILS` | Yes | Emails allowed in, comma-separated. With an empty list, nobody gets in (unless `OWNER_EMAIL` or `ALLOW_PUBLIC_SIGNUP=1` is set). |
| `OWNER_EMAIL` | Recommended | The owner's email: it keeps the root feed and the data of the single-user install. Without it, the first entry of `ALLOWED_EMAILS` is the owner. |
| `OWNER_SUB` | Recommended | Pins the owner to one identity-provider account, so the owner's email alone cannot sign in as the owner. See "Pinning the owner" below. |
| `ALLOW_PUBLIC_SIGNUP` | No | `1` lets any account with a verified email in; its data is kept apart per user. |
| `APP_URL` | Yes | Public URL with no trailing slash, for example `https://german-tutor.fly.dev`. The Auth0 callback and logout URLs are built from it (and Google's redirect URI). Without it in production, the callback uses the request's origin, which will not match the Auth0 settings. |
| `OPENROUTER_API_KEY` | No | Gemini TTS for the audio and the OpenRouter models. **Without it there is no audio**: set it here or save it in `/settings`. |
| `TAVILY_API_KEY` | No | News search and extraction for generation. It can also be saved in `/settings`. Without it, SearXNG is used (if you configure it) or the RSS feeds. |
| `OPENCODE_GO_API_KEY` | No | OpenCode Go key. It can also be saved in `/settings`. The others from `providers.config.json` are added the same way. |

`--stage` stores the secrets without deploying. The first `fly deploy` applies them.

#### Pinning the owner (`OWNER_SUB`)

Without `OWNER_SUB`, whoever signs in with the owner's email is the owner. With it, the owner's email signs in only with that one account, and any other account keeps its own isolated data. To find the value:

1. In the Auth0 dashboard, open **User Management → Users**, select your user and copy its **User ID**, for example `auth0|65a1…` or `google-oauth2|112233445566778899`. With Google sign-in alone (no Auth0), it is the `sub` of your Google account, a number.
2. Store it and deploy: `fly secrets set -a german-tutor OWNER_SUB='<User ID>'` (this also restarts the app).

Sessions created before this setting carry no subject, so the owner signs in once more after the change. If the owner account later switches its login method, its User ID changes: update `OWNER_SUB`, or the owner is refused with "Esta cuenta no está autorizada.".

### 2.3 First deploy

```bash
fly deploy --remote-only -a german-tutor
fly scale count 1 -a german-tutor
fly status -a german-tutor
```

`fly scale count 1` leaves a single machine. A volume can only be attached to one machine at a time.

### 2.4 Migrate your local data

Do this before using the deployed app and before saving keys in `/settings`:

```bash
scripts/migrate-feed-to-fly.sh --dry-run   # shows the plan; does not call Fly
scripts/migrate-feed-to-fly.sh             # asks for confirmation and applies
```

Optional variables: `FLY_APP` (default `german-tutor`), `FEED_SRC` (default `~/.hermes/cron/output/german-news-feed`) and `DB_SRC` (default `~/.germar-tutor/data/vocab.db`). With `--yes` it does not ask for confirmation. `--help` shows the script's header comment.

What it does:
- Packages the feed without `*.ogg.bak` or the legacy `*-aN.ogg` audio files, and the database with `sqlite3 .backup` (consistent copy).
- Copies to the volume only the feed files that do not exist yet. It never overwrites what is on the remote.
- Replaces the remote `vocab.db` **only if it is empty**. The app creates an empty one as soon as it starts, so the criterion is the content, not the date. If it already has data, it is left alone unless you use `--force-db`, and in that case a copy is saved first.
- Restarts the app when the database changes, so it opens it.
- Does not modify your local files.

If your local database has API keys saved, use **the same** `SECRETS_KEY` on Fly. Otherwise those keys cannot be decrypted and you will have to enter them again.

### 2.5 Verify

```bash
curl -i https://german-tutor.fly.dev/api/health
fly logs -a german-tutor
```

It should respond `200` with `{"status":"ok", ...}`.

## 3. Custom domain

```bash
fly certs add tutor.<your-domain> -a german-tutor
fly ips list -a german-tutor
fly certs check tutor.<your-domain> -a german-tutor
```

In your DNS provider, create one of these two options:
- `CNAME tutor` pointing to `german-tutor.fly.dev` (if your DNS allows CNAME on subdomains), or
- `A` and `AAAA` records with the IPs from `fly ips list`. The shared IPv4 is included. A dedicated IPv4 costs USD 2/month and you do not need it.

When the certificate is ready, point the app at your domain. This command **without** `--stage` restarts the app to apply the change:

```bash
fly secrets set -a german-tutor APP_URL=https://tutor.<your-domain>
```

Then add the new callback and logout URLs in Auth0 (section 4.1), and the redirect URI in Google if you use Google sign-in (section 4.2).

## 4. Sign-in

Production signs in with **Auth0** (section 4.1). Google sign-in (section 4.2) is the alternative. The app uses Auth0 when `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID` and `AUTH0_CLIENT_SECRET` are all set, and Google otherwise.

### 4.1 Auth0 application

1. In the Auth0 dashboard, go to **Applications → Applications → Create Application** and choose **Regular Web Applications**: the app keeps the client secret on the server.
2. In the application's **Settings**, add these URLs:
   - **Allowed Callback URLs**: `https://<your-domain>/auth/auth0/callback` and `http://localhost:4321/auth/auth0/callback` (local development).
   - **Allowed Logout URLs**: `https://<your-domain>/login` and `http://localhost:4321/login`.

   `<your-domain>` is the host of `APP_URL`: `german-tutor.fly.dev` or your own domain. The app sends the browser to Auth0 with the callback `${APP_URL}/auth/auth0/callback`, and on logout to `https://<AUTH0_DOMAIN>/v2/logout` with `returnTo` set to `${APP_URL}/login`. The URLs must match exactly: same protocol and host, no trailing slash.
3. Copy the values into secrets with `fly secrets set`: **Domain** into `AUTH0_DOMAIN` (the host only, without `https://`, for example `your-tenant.eu.auth0.com`), **Client ID** into `AUTH0_CLIENT_ID` and **Client Secret** into `AUTH0_CLIENT_SECRET`. The app checks that the token's issuer is `https://<AUTH0_DOMAIN>/`, so if you use an Auth0 custom domain, put that domain here.
4. In the application's **Connections** tab, enable the connections to offer on the login page (for example, a database connection and Google).
5. An account gets in only if Auth0 reports its email as verified (`email_verified`). Verify the emails of database users.

### 4.2 Google sign-in (alternative)

Use Google only when Auth0 is not configured.

1. Open Google Cloud Console → **APIs & Services → Credentials**.
2. Click **Create credentials → OAuth client ID** and choose the type **Web application**.
3. Under **Authorized redirect URIs**, add these two:
   - `https://tutor.<your-domain>/auth/google/callback` (or `https://german-tutor.fly.dev/auth/google/callback` if you don't have your own domain yet)
   - `http://localhost:4321/auth/google/callback` (local development)
4. Copy the client ID and secret into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` with `fly secrets set`.
5. If the consent screen is in **Testing** mode, add your account under **Test users**. If you don't, Google will not let you in.

The URI must match `APP_URL` + `/auth/google/callback` exactly: same protocol and same domain, no trailing slash.

## 5. Deploying from GitHub

- `.github/workflows/ci.yml`: type check (`astro check`) and tests, on every push and every PR.
- `.github/workflows/deploy.yml`: on a push to `main` (or manually from the Actions tab) it runs CI and, only if it passes, deploys with `flyctl deploy --remote-only` in the GitHub environment `production`. Two deploys never overlap, and a run from any other branch does not deploy.

Create a token that only works for this app:

```bash
fly tokens create deploy -a german-tutor
```

Store it as an **environment** secret, not a repository secret, so that only the `production` environment can read it: repository → **Settings → Environments**, create `production` and restrict its deployment branches to `main`; then add the secret `FLY_API_TOKEN` in that environment (**Environment secrets → Add secret**). With `gh` installed: `gh secret set FLY_API_TOKEN --env production`.

To revoke it: `fly tokens list`, then `fly tokens revoke <id>`.

## 6. Costs and limits (legacy Hobby plan)

Included for free in your plan, according to Fly's documentation:
- Up to **3 VMs** `shared-cpu-1x` with **256 MB** each.
- **3 GB of volume in total**, adding up all the organization's volumes.
- **100 GB of egress** per month in North America and Europe.
- One shared IPv4 per app, and IPv6, at no cost.

This app uses **one 256 MB VM and a 3 GB volume**, so it stays within the free tier.

**Note:** the `vshorten` app also counts toward those 3 VMs. Check how many machines it has with `fly machine list -a vshorten`.

Charges would start if:
- The VM goes above 256 MB. For example, 512 MB costs USD 3.69/month according to the public `shared-cpu-1x` pricing.
- The volume exceeds 3 GB in total. Each extra GB costs USD 0.15/month.
- You have a second machine for this app, or more than 3 VMs across all your apps. The smallest one costs USD 2.19/month.
- You exceed 100 GB of egress per month in North America and Europe. Anything beyond that is billed.
- You get a dedicated IPv4 (USD 2/month) or keep more than 10 GB of snapshots per month (USD 0.08/GB-month over the excess).

This app cannot have more than one machine: SQLite and the volume belong to a single process.

### AI cost (separate from Fly)

- **Audio:** Gemini TTS via OpenRouter. With the default model, `google/gemini-3.8-flash-lite-tts`, each session costs about USD 0.08, that is, **about USD 2/month**. With `google/gemini-3.8-flash-tts` it is **about USD 3/month**.
- **News:** Tavily has a free plan of about 1,000 credits per month. Each session uses about 15, so that covers about 65 sessions per month.
- **Text** (research, Spanish writing and translation): depends on the model you choose in the app and is billed per token by that provider. It is the most variable part.
- **SearXNG** is optional. If you ran it on Fly, it would be another VM and would count toward the 3 free VMs, an allowance that `vshorten` also uses.

## 7. Backups

Fly takes a daily snapshot of the volume and keeps it for 5 days by default.

```bash
fly volumes list -a german-tutor                        # volume ID (vol_...)
fly volumes snapshots list <vol_id> -a german-tutor     # available snapshots
fly volumes snapshots create <vol_id> -a german-tutor   # manual snapshot
```

For a copy outside Fly:

```bash
mkdir -p backup
fly ssh sftp get /data/db/vocab.db ./backup/vocab.db -a german-tutor
fly ssh sftp get /data/db/vocab.db-wal ./backup/vocab.db-wal -a german-tutor
```

Snapshots are the most reliable option. A manual copy taken while the app is writing may not be consistent, because recent changes live in `vocab.db-wal`; always copy both files together.

Restoring (a **procedure not tested** in this project): create a new volume from a snapshot with `fly volumes create germar_data_restore --snapshot-id <vs_...> -s 3 -r fra -a german-tutor`, change `source` in `[[mounts]]` of `fly.toml` to that name, and deploy.

## 8. Logs and diagnostics

```bash
fly logs -a german-tutor          # live logs
fly status -a german-tutor        # machine status
fly ssh console -a german-tutor   # shell inside the machine
fly apps restart german-tutor     # restart
```

## Technical notes

- **One machine:** SQLite and the volume belong to a single process. Two machines cannot share the volume.
- **`immediate` strategy:** `canary` and `bluegreen` do not support volumes. `rolling` would also work with one machine, but `immediate` replaces it without waiting for health checks. Either way, each deploy causes a few seconds of downtime.
- **512 MB swap:** absorbs memory spikes, for example during content generation. It does not replace RAM.
- **Node memory:** `NODE_OPTIONS=--max-old-space-size=192` caps the JavaScript heap so that it fits in 256 MB.
- **Time zone:** `TZ=Europe/Berlin` (streaks and schedules in local time).
- **ffmpeg on the same VM:** MP3 encoding runs as a child process inside the 256 MB VM and shares its memory with Node. That is why only one session is generated at a time.
