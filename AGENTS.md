# AGENTS.md

Guidance for agents working in this repo.

## What this is

Astro SSR app for a **German-learning feed**. The feed (bilingual `.md` + audio `.ogg` + `.cues.json`) lives on disk; historically a separate system (hermes) produced it, and now **the app can generate it itself** (`/generation`: research → Spanish text → German translation → Gemini TTS audio + cues, scheduled per topic/weekday). It is deployed to Fly.io as a single-user app behind Google sign-in (see `DEPLOY.md`). The feed lives at `$FEED_OUTPUT_DIR` (default `~/.hermes/cron/output/german-news-feed`); point elsewhere (e.g. `tests/fixtures/output/`) when developing without hermes.

On top of the feed reader, the app is a full study environment: bilingual reader, AI chat tutor, vocabulary notebook (SQLite), spaced-repetition practice, shadowing, and daily-activity tracking.

## Stack

- Astro 6, `output: 'server'` with `@astrojs/node` standalone adapter
- React 19 islands (`@astrojs/react`) for interactive components (`.tsx`)
- Tailwind CSS v4 via `@tailwindcss/vite` (no `tailwind.config`; styles in `src/styles/global.css`); theming via a custom `light:` variant toggled by `.dark`/`.light` on `<html>`
- remark / remark-html / **remark-gfm** for markdown → HTML (GFM tables enabled)
- Vercel AI SDK (`ai`, `@ai-sdk/react`, `@ai-sdk/openai-compatible`) for streaming chat
- better-sqlite3 for vocabulary + practice state
- Gemini TTS via OpenRouter for audio (`src/lib/generator/tts.ts`), ffmpeg for MP3 encoding, silence-based alignment for `.cues.json` sidecars (`align.ts`). edge-tts is legacy: only hermes used it.
- Vitest (unit/api), Playwright (e2e)
- Node >= 22.12.0

## Commands

```bash
npm install
npm run dev          # http://localhost:4321
npm run build        # outputs dist/server/entry.mjs (SSR)
node dist/server/entry.mjs
npm test             # vitest run (single run)
npm run test:watch
npm run e2e          # playwright (boots dev server itself)
- `npx astro check`      # TYPECHECK — no npm script; run before considering work done
- Building while `astro dev` is running is safe: the build uses its own Vite dep cache (`node_modules/.vite-build`), so it can't clobber the dev cache with production React builds.
```

There is **no lint or format script**. Verify with `npx astro check` + `npm test`.

Run a single test file: `npx vitest run tests/lib/srs.test.ts`.

## Architecture

Diagrams of the system, generation pipeline, auth, data model and data flows: [`ARCHITECTURE.md`](ARCHITECTURE.md). This section is the prose map of the code.

### Feed
- `src/lib/config.ts` — `getOutputDir` (feed dir), `getAllowedAudioDir` (audio sandbox root), `getDataDir` (SQLite dir).
- `src/lib/sessions.ts` — scans the feed dir and groups files into sessions (`<date>-<topic>[-{es|de|research|partN}].(md|ogg|cues.json)`). Legacy `-aN.ogg` ignored. `.last-session.json` supplies titles/word-count/difficulty for the most recent session. `loadAudioCues` reads a `.cues.json` sidecar. The scan is cached per directory keyed by an mtime+size fingerprint of its files — metadata-only, a cache hit reads no content.
- `src/lib/feedAdmin.ts` — deletes from the feed dir (the generator in `src/lib/generator/` is the other writer). `analyzeFeed` classifies *every* file (including the `.cues.json` / `.ogg.bak` / `-aN.ogg` ones the reader ignores) into incomplete sessions, complete sessions and leftovers (backups, legacy parts, orphan cues, off-contract files), and points each incomplete run at the complete session of the same date. `deleteFeedFiles` permanently unlinks a caller-supplied name list, re-validating each name (basename only, contained in the feed dir, regular non-symlink file, present in the current listing); `.last-session.json` is refused. Uncached by design — the admin page must never show a stale listing.
- `src/types/session.ts` — `Session`, plus `Cue`/`AudioCues` for shadowing alignment.

### Data layer (SQLite)
- `src/lib/database.ts` — `getDb()` singleton + `SCHEMA_SQL`. Schema evolution via `PRAGMA user_version` (v1: SRS columns; v2: cloze_sentence; v3: practice_log table; v4: app tables — `auth_sessions`, `provider_credentials`, `app_settings`, `generation_topics`, `generation_runs`, all created by `APP_TABLES_SQL`). Indexes run after migrations. File-backed DBs use WAL.
- `src/lib/vocabulary.ts` — CRUD + `getDueWords`, `reviewWord` (SM-2), `getWordById`. **Both `insertWord` and `reviewWord` log activity** via `recordActivity`.
- `src/lib/srs.ts` — pure SM-2 `applyReview`. Intervals derive from the **previous interval**, never from the repetition count: good = 1 → 6 → round(prev × ease) (1→6→15→38 at ease 2.5); hard = max(prev+1, round(prev × 1.2)) so it always grows; easy = good × 1.3; "again" resets to ~10 min.
- `src/lib/cloze.ts` — pure `buildCloze`/`splitSentences`/`renderClozeBlank` for cloze-deletion cards.
- `src/lib/stats.ts` — daily activity log + `getStats` (streak, totals, last 7 days).
- `src/lib/chat.ts` — system prompt builder. `src/lib/providers.ts` — multi-provider config from `providers.config.json` + model caching; `reasoningSerialization` per provider (generic `openaiCompatible` vs OpenRouter nested `reasoning: { effort }`) and `buildReasoningProviderOptions` map a reasoning effort to `providerOptions`.

### Auth (`src/middleware.ts`, `src/lib/auth/`)
- Mode from `getAuthMode` (`src/lib/auth/config.ts`): **google** (GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET; only `ALLOWED_EMAILS` get in; empty list = nobody) → **basic** (`APP_PASSWORD`, pure `checkAuth`) → **none** (dev only).
- **Fails closed in production**: `NODE_ENV=production` with mode `none` (e.g. a forgotten Google secret) answers 503 everywhere except `/api/health`. Never weaken this.
- Google flow (`arctic`): `/auth/google` (state + PKCE cookies, sanitized `next`) → `/auth/google/callback` (constant-time state check, ID-token claims `iss/aud/exp/email_verified`, allowlist) → session. `/auth/logout` is POST-only.
- Sessions (`src/lib/auth/sessions.ts`): 256-bit random token in the `germar_session` cookie (HttpOnly, SameSite=Lax, Secure on https/production), only its sha256 in `auth_sessions`, 30-day sliding expiry. `context.locals.user` is typed in `src/env.d.ts`.
- Public paths: `/login`, `/auth/*`, `/api/health`, favicons, `/theme-init.js`, `/_astro/*`. Pages without a session redirect to `/login?next=…`; `/api/*` returns 401 JSON.
- Security headers on every response (nosniff, Referrer-Policy, X-Frame-Options DENY) plus a **CSP** from `astro.config.mjs` (`security.csp`, build/preview only — Astro hashes its scripts). Consequences: no inline `<script>` (the theme bootstrap is `public/theme-init.js`) and no SSR-rendered `style=""` attributes (blocked; React-set styles after hydration are fine — e.g. the practice progress bar is a native `<progress>`).
- Request bodies are capped at 1 MiB (`bodySizeLimit` in `astro.config.mjs`; the adapter default was 1 GiB, buffered in memory). Do not raise it without a per-route reason.
- The middleware also starts the daily generation scheduler (`ensureSchedulerStarted`, idempotent, no-op under VITEST or `DISABLE_SCHEDULER=1`).

### Provider credentials & settings
- `src/lib/secrets.ts` — AES-256-GCM with `SECRETS_KEY` (required in production). `src/lib/providerCredentials.ts` — encrypted API keys per provider (`provider_credentials`). Key resolution in `providers.ts`: DB first, then the env var. `/settings` manages the `opencode-go`, `openrouter` and `tavily` keys (encrypted; env var as fallback). OpenRouter's "Probar conexión" uses `GET /api/v1/key` (free, validates the key) instead of a completion.
- `getModel(providerId, modelId, { sessionId })` sends the provider's `sessionHeader` (OpenCode Go **requires** `x-opencode-session`, a stable id per conversation; chat uses the useChat id, other calls a uuid) and a `germar-tutor/<version>` User-Agent.

### Generation (`src/lib/generator/`, contract in `src/types/generation.ts`)
- `pipeline.ts` `runGeneration` — research → writer → speech → audio → feed files:
  - `research.ts`: news search chain **Tavily → SearXNG (`SEARXNG_URL`) → Bing / Google News RSS**. `readPage` tries Tavily Extract first and falls back to the SSRF-guarded `fetchArticle` (1 MB cap). Text extraction from HTML lives in `htmlText.ts` and is linear-time by design: never run regexes with lazy `[\s\S]*?` or `[^>]*` scans over fetched HTML.
  - `writer.ts`: Spanish markdown + German translation with a validated `## 📐 GRAMMATIK DEUTSCH` section (JSON output, one retry).
  - `speech.ts`: markdown → speech text (headings end with ".", grammar section dropped), split into 2000–2500-char parts on sentence boundaries.
  - `tts.ts`: **Gemini TTS via OpenRouter** (`POST https://openrouter.ai/api/v1/audio/speech`), one request per part (~2.5 min of audio). Raw PCM (s16le 24 kHz mono) is encoded to MP3 48 kbps by **ffmpeg** (spawned by Node). Default model `google/gemini-3.8-flash-lite-tts` (~0.08 USD per session); `google/gemini-3.8-flash-tts` is the alternative. Voice selectable, default `Kore`.
  - `align.ts`: silence-based aligner v2 for the `.cues.json` sidecars. DP over silence pairs explaining per-sentence duration ∝ characters, bonus for long pauses, confidence check → retry → sentence-by-sentence fallback.
  - `feedFiles.ts`: writes everything under `.tmp-<runId>-*` and renames into place at the end (`.md` last) + `.last-session.json`. Output follows the exact hermes file contract (the `.ogg` files contain MP3 bytes — keep the extension; the audio route sniffs the real type).
- `topics.ts` (slug fixed at creation), `settings.ts` (`app_settings['generation']`), `runs.ts`, `queue.ts` (one generation at a time — the Fly VM has 256 MB), `scheduler.ts` (`computeDueTopics`: enabled topic, today's weekday in settings.timezone, local time ≥ runAt, not already covered today by a scheduled run or a successful/running manual one; catches up later the same day, never back-fills).

### API (`src/pages/api/**`, plain `.ts` GET/POST/DELETE returning `Response`)
- `audio/[date]/[topic]/[part].ts` — serves `.ogg` as a byte-range stream (206 + `Content-Range`, 304 via ETag, `Accept-Ranges`) so the browser can seek and cache. The files are really MP3 (legacy and new), so `Content-Type` is sniffed from the first 12 bytes (`ID3` or MPEG frame sync → `audio/mpeg`, `OggS` → `audio/ogg`, `RIFF….WAVE` → `audio/wav`, anything else → `audio/ogg`), cached per (path, mtime, size). `.../[part]/cues.ts` serves the alignment sidecar. Both enforce path-traversal protection against `getAllowedAudioDir()`.
- `chat.ts` — streaming chat via `streamText` (Vercel AI SDK `toUIMessageStreamResponse`); accepts `reasoningEffort` (`low|medium|high|null`) and maps it to `providerOptions`. `messages` goes through `sanitizeChatMessages` (`src/lib/chatMessages.ts`): user/assistant text parts only, `<think>` reasoning removed from assistant text, and the history fitted to the caps instead of rejected (an older turn over its cap is cut; the oldest turns are dropped beyond 200 messages or 200,000 characters). Only a new user message over 8,000 characters gets 413; file parts or system messages get 400. The browser sends the same fitted history (`requestHistory`), which keeps the body under the 1 MiB limit; `maxOutputTokens` 8192; `abortSignal: request.signal` cancels the upstream call when the client stops.
- `comprehension/generate-questions.ts`, `comprehension/evaluate-answer.ts` — LLM-generated listening exercises (open questions + true/false with correction). Both take `date/topic/part` and load the German text **server-side** from the `.cues.json` sidecar (never trust client-supplied source text); LLM calls get a 60 s timeout via `llmAbortSignal`. Shared helpers (`jsonError`, `methodNotAllowed`, `isRecord`, `extractJson`, `llmAbortSignal`) live in `src/lib/api.ts`; every route exports `ALL` → 405.
- `providers/` — available providers + models.
- `admin/feed.ts` — GET the feed report (incomplete runs + leftovers), DELETE a list of file names permanently. Destructive: gated behind `confirm` in the UI and re-validated server-side.
- `vocabulary/index.ts` (POST validates every field + max lengths, `session_date`/`session_topic` with the session regexes, and caps each user at `MAX_WORDS_PER_USER` = 20,000 → 409), `vocabulary/[id].ts` (DELETE, review POST, `PATCH {word?, translation?, context?}` → `updateWord`), `vocabulary/due.ts`.
- `stats.ts`.
- `GET|POST /api/generation/voice-preview` — short sample of the chosen TTS voice, cached under `DATA_DIR/voice-previews`. The UI plays the **GET** URL in an `<audio>` created inside the click (iOS Safari needs play() in the gesture; the CSP `media-src 'self'` blocks `blob:` URLs).

### UI (`src/components/**`)
- `.astro` = server-rendered; `.tsx` = React islands (interactive state). Keep interactive state in islands.
- `SessionReader.tsx` — top-level session island; wraps children in `SessionProvider` and renders header (`StudyHeaderControls` + `ThemeToggle`), `SessionController` and the audio bar. When **shadowing** is on, the reader is forced to German-only and `ShadowingPlayer` replaces `AudioPlayer`.
- `SessionContext.tsx` — global session state via context + `useCallback` + localStorage (provider/model, `reasoningEffort` low|medium|high|null, drawer seed, shadowing toggle).
- `SessionController.tsx` — renders `StudySession` + the chat drawer, positioned above the audio bar.
- `BilingualReader.tsx` — DE/ES columns, text selection → persistent CSS Custom Highlight (`::highlight(reader-selection)`); **memoized** so selection state changes don't re-render/destroy the DOM.
- `SelectionPopover.tsx`, `StudySession.tsx`, `StudyDrawer.tsx` (chat + vocab tabs), `ModelSelector.tsx`, `AudioPlayer.tsx`, `Markdown.tsx` (remark + GFM rendering client-side).
- `ShadowingPlayer.tsx` — sentence-synced transcript highlight, AB-loop (cleared on part change), 0.5/0.75/1× speed (re-applied after `audio.load()`, which resets `playbackRate`), the "Pausa por frase" (pause per sentence) option auto-pauses after each sentence (localStorage `germar-shadowing-autopause`), shortcuts Space = play/pause, R = replay sentence; consumes `.cues.json`.
- `PracticeDeck.tsx` — SM-2 review with cloze mode, direction switch (DE→ES / ES→DE / Mezclado = mixed), interleaved shuffle; "De nuevo" (Again) re-queues the card at the end of the session; shortcuts Space/Enter reveal, 1–4 grade.
- `StatsPanel.tsx` — streak + 7-day mini-calendar; refreshes on a `practice:activity` custom event.
- `SessionList.tsx` / `SessionCard.tsx` — feed index with pagination (10/page) and **data-derived** topic filters.
- `VocabManager.tsx` — `/vocab`: search, "aprendiendo" / "aprendidas" (learning / learned) filter, inline edit of translation/context (PATCH; needed for ES→DE practice), delete with confirm.
- `ComprehensionView.tsx` — `/comprehension`: open questions + true/false over each session part, with a mini player per part; uses `src/lib/comprehension.ts` (client-only fetch helpers).
- `FeedAdmin.tsx` — `/admin`: the feed janitor. Three blocks — incomplete runs with issue badges and their good sibling, bulk cleanup for backups/legacy parts/orphan cues, and an always-visible filterable inventory of every session (paginated, 10 per page) for manual deletion. Page composition is decided by the pure `adminSections(report)` in `feedAdmin.ts` (unit-tested: the inventory must never disappear, not even on a fully clean feed). Two-step confirm; refetches the report after every delete (the filesystem is the source of truth, so no optimistic updates).
- `Pagination.tsx` — shared numbered pager (`…` gaps, disabled ends, renders nothing on a single page). The pure parts — `paginate` (clamps a page left stale by a filter change or a deletion) and `buildPageWindow` — live in `src/lib/pagination.ts`, unit-tested, and are reused by both the feed list and the admin inventory.

### Pages
- `/` (index.astro) — feed list, with a due-count badge on the "Practicar" (Practice) link.
- `/session/[date]/[topic]` — bilingual reader + study environment.
- `/practice` — SM-2 review + stats dashboard.
- `/vocab` — vocabulary manager.
- `/comprehension` — listening comprehension (3 modes).
- `/generation` — topics (name, instructions, weekdays), "Generar ahora", live run history, generation settings (model, voice, time, timezone, level).
- `/settings` — AI keys (encrypted): OpenCode Go, OpenRouter and Tavily, with "Probar conexión".
- `/login` — Google sign-in.
- `/admin` — feed janitor: detects and permanently deletes aborted hermes runs and accumulated junk. Reached from a muted `Admin` link in the header.
- `/404`.

## Testing conventions

- Tests live in `tests/` mirroring src (`tests/lib`, `tests/api`), **not** colocated.
- Vitest: `globals: true`, `environment: 'node'`.
- API tests call the exported handler directly with a hand-rolled `APIContext` (mocked `request` + `params`/`url`) cast `as any` — no dev server/supertest.
- DB-backed tests: either `openDatabase(':memory:')` + `db.close()` (lib tests), or set `process.env.DATA_DIR = <tmp>` + `resetDb()` in beforeEach/afterEach (API tests).
- Feed API tests set `process.env.FEED_OUTPUT_DIR = <fixture>` and delete it after.
- Fixtures: realistic sample feed in `tests/fixtures/output/` (`.ogg`, `.md`, `.last-session.json`, `.cues.json`).

## Conventions

- Commit messages: conventional commits (`feat:`, `fix:`, `docs:`, `chore:`).
- `.astro/types.d.ts` is generated — never hand-edit (`.astro/` is gitignored).
- DB columns are snake_case (e.g. `session_date`, `created_at`, `ai_note`, `due_at`, `cloze_sentence`); TypeScript types mirror them 1:1.
- Content is bilingual (ES + DE) with an optional research panel; preserve that structure when editing reader UI.
- Theming is dark-first with `light:` overrides (see `src/styles/global.css` for the custom variant).

## Pull requests

`main` is protected by a ruleset: no direct pushes, everything lands through a PR, and merging requires the checks *Typecheck and tests* and *Mermaid diagram in description*, the *Claude review* commit status, and every review conversation resolved. Third-party actions are pinned to a full commit SHA with a version comment.

- **Claude reviews every PR** (`.github/workflows/claude-review.yml`, diagram in [`ARCHITECTURE.md`](ARCHITECTURE.md) → *Claude PR review*). It reviews when the PR is opened or marked ready, posts findings as inline threads, and sets the *Claude review* status of the reviewed commit. Every push puts the status back to pending. **After fixing a round of findings, push and add the `claude-review` label** (`gh api -X POST repos/{owner}/{repo}/issues/{n}/labels -f 'labels[]=claude-review'`): the re-review checks each open thread against the code, resolves the ones whose file really changed, reviews the new commits and removes the label. If you think a finding is wrong, reply in its thread with the reason before adding the label; Claude may agree (`dismissed`), but a human resolves those threads. Never resolve Claude's threads yourself to get past the gate.
- The review prompt and scripts live in `scripts/claude-review/` and always run from `main`: a change to them only takes effect after it is merged.

- **Every PR description includes a Mermaid diagram** (a ```` ```mermaid ```` block) of what the PR changes: only the pieces it touches and how they connect, with new or changed parts marked. Fill in `.github/pull_request_template.md`. CI (`.github/workflows/pr-rules.yml`) fails without the diagram; an empty block or a diagram left inside an HTML comment does not count. Trivial PRs (typos, dependency bumps) take the `no-diagram` label instead.
- **If a PR changes the architecture, it updates [`ARCHITECTURE.md`](ARCHITECTURE.md) in the same PR.** Architecture means: new or removed modules, request or data flows, the DB schema, auth, external services, deploy. The diagrams there must stay true to the code.

## External: hermes audio pipeline (legacy — the in-app generator replaces it once deployed)

Audio + alignment were produced by hermes (separate system, using edge-tts). The app now generates them itself with Gemini TTS (see Generation). The legacy hermes pipeline, kept as history:
- `~/.hermes/scripts/generate_german_audio_cued.py` — edge-tts streaming that emits a `.cues.json` sidecar with `SentenceBoundary` alignment (granularity: per sentence; edge-tts 7.2.7 dropped per-word events). Offsets in seconds (ticks ÷ 10,000,000).
- `~/.hermes/scripts/regenerate_audio_cues.py` — backfills `.cues.json` for historical sessions from the `.md` text (multipart, ~2200 chars/part, backups as `.ogg.bak`). Idempotent (skips parts that already have cues). Runs automatically every day at 12:30 via the user's crontab (log: `~/.hermes/logs/cues-backfill.log`) — it is the safety net when the cron agent omits cues.
- The cron prompt (`~/.hermes/scripts/german-news-feed-prompt.md`, its "Paso 5" (step 5) section) instructs the agent to use the cued script for new sessions and now includes a mandatory check that every `partN.ogg` has its `partN.cues.json` before finishing.
