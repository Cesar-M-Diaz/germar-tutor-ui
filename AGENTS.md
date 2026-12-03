# AGENTS.md

Guidance for agents working in this repo.

## What this is

Astro SSR app for a **German-learning feed**. The feed (bilingual `.md` + audio `.ogg` + `.cues.json`) lives on disk; historically a separate system (hermes) produced it, and now **the app can generate it itself** (`/generation`: research → Spanish text → German translation → Gemini TTS audio + cues, scheduled per topic/weekday). It is deployed to Fly.io as a single-user app behind sign-in (Auth0 or Google, see `DEPLOY.md`). The feed lives at `$FEED_OUTPUT_DIR` (default `~/.hermes/cron/output/german-news-feed`); point elsewhere (e.g. `tests/fixtures/output/`) when developing without hermes.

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
- `src/lib/database.ts` — `getDb()` singleton + `SCHEMA_SQL`. Schema evolution via `PRAGMA user_version` (v1: SRS columns; v2: cloze_sentence; v3: practice_log table; v4: app tables — `auth_sessions`, `provider_credentials`, `app_settings`, `generation_topics`, `generation_runs`, all created by `APP_TABLES_SQL`; v5: `user_id` isolation (`migrateToV5`); v6: `ai_usage`, the daily AI call counts per user and bucket, `CREATE TABLE IF NOT EXISTS`; v7: `auth_sessions.sub`, the identity-provider subject, `ADD COLUMN` guarded by `hasColumn`; v8: the scheduled-run unique index leaves out interrupted runs, so their retry can be created; v9: the `'audio'` trigger, which rebuilds `generation_runs` with the new CHECK). Indexes run after migrations. File-backed DBs use WAL.
- `src/lib/rateLimit.ts` — per-user AI quotas. `consumeAiQuota(db, userId, bucket)` counts one call in a sliding 60-second window (memory) and a UTC-day cap (`ai_usage`), with the limits in `AI_LIMITS`. A refused call consumes nothing; `aiLimitResponse` builds the 429 with `Retry-After`. Routes call it after input validation and right before the provider call.
- `src/lib/vocabulary.ts` — CRUD + `getDueWords`, `reviewWord` (SM-2), `getWordById`. **Both `insertWord` and `reviewWord` log activity** via `recordActivity`.
- `src/lib/srs.ts` — pure SM-2 `applyReview`. Intervals derive from the **previous interval**, never from the repetition count: good = 1 → 6 → round(prev × ease) (1→6→15→38 at ease 2.5); hard = max(prev+1, round(prev × 1.2)) so it always grows; easy = good × 1.3; "again" resets to ~10 min.
- `src/lib/cloze.ts` — pure `buildCloze`/`splitSentences`/`renderClozeBlank` for cloze-deletion cards.
- `src/lib/stats.ts` — daily activity log + `getStats` (streak, totals, last 7 days).
- `src/lib/chat.ts` — system prompt builder. `src/lib/providers.ts` — multi-provider config from `providers.config.json` + model caching; `reasoningSerialization` per provider (generic `openaiCompatible` vs OpenRouter nested `reasoning: { effort }`) and `buildReasoningProviderOptions` map a reasoning effort to `providerOptions`.

### Auth (`src/middleware.ts`, `src/lib/auth/`)
- Mode from `getAuthMode` (`src/lib/auth/config.ts`), in priority order: **auth0** (AUTH0_DOMAIN + AUTH0_CLIENT_ID + AUTH0_CLIENT_SECRET) → **google** (GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET) → **basic** (`APP_PASSWORD`, pure `checkAuth`) → **none** (dev only).
- **One access policy** (`isEmailAllowed` and `accessDenial` in `config.ts`, the only place that decides): the owner (`OWNER_EMAIL`, or the first `ALLOWED_EMAILS` entry), `ALLOWED_EMAILS`, or any account with a verified email when `ALLOW_PUBLIC_SIGNUP=1`. Both sign-in callbacks apply it, the middleware applies it on **every request** (a session it refuses is deleted and its cookie cleared: pages redirect to `/login`, `/api/*` answers 401), and the scheduler applies it before enqueueing a user's topics (a refused user is skipped and logged once).
- **Owner pinned to the IdP subject**: with `OWNER_SUB` set (Auth0 `auth0|…` / `google-oauth2|…`, or the Google `sub`), the owner email signs in only with that subject (otherwise `/login?error=owner_mismatch`, logged), and only a session whose `auth_sessions.sub` matches gets the owner context. Without `OWNER_SUB` the owner is recognised by email alone, and production logs a one-time warning. Every callback refuses an unverified email (`email_verified !== true`) before the policy.
- **Mode-gated routes** (`src/lib/auth/routeMode.ts`): `/auth/auth0*` answers 404 outside auth0 mode and `/auth/google*` outside google mode, before any cookie is read or the IdP is called.
- **Fails closed in production**: production is the build (`import.meta.env.PROD`) **or** `NODE_ENV=production` (`isProduction`); mode `none` in production (e.g. a forgotten secret) answers 503 everywhere except `/api/health`. Secure cookies use the same check. Never weaken this.
- Sign-in flows (`arctic`, PKCE S256): `/auth/google` → `/auth/google/callback`, and `/auth/auth0` → `/auth/auth0/callback`. The callbacks check state in constant time, the ID-token claims `iss/aud/exp/sub/email_verified`, then the policy. `/auth/logout` is POST-only.
- `requestUser(locals)` (`src/lib/auth/user.ts`): the session user, or in **auth0** and **google** an **anonymous** context (`userId: 'anonymous'`, `isOwner: false`, owns no data). Only **basic** and **none** fall back to the owner (`default`), so public pages show no data without a session.
- Sessions (`src/lib/auth/sessions.ts`): 256-bit random token in the `germar_session` cookie (HttpOnly, SameSite=Lax, Secure on https or production), only its sha256 in `auth_sessions` (email, name, picture, `sub`), 30-day sliding expiry. `context.locals.user` is typed in `src/env.d.ts`.
- Public paths: `/login`, `/auth/*`, `/api/health`, favicons, `/theme-init.js`, `/_astro/*`. Pages without a session redirect to `/login?next=…`; `/api/*` returns 401 JSON.
- Security headers on every response (nosniff, Referrer-Policy, X-Frame-Options DENY) plus a **CSP** from `astro.config.mjs` (`security.csp`, build/preview only — Astro hashes its scripts). Consequences: no inline `<script>` (the theme bootstrap is `public/theme-init.js`) and no SSR-rendered `style=""` attributes (blocked; React-set styles after hydration are fine — e.g. the practice progress bar is a native `<progress>`).
- Request bodies are capped at 1 MiB (`bodySizeLimit` in `astro.config.mjs`; the adapter default was 1 GiB, buffered in memory). Do not raise it without a per-route reason.
- The middleware also starts the daily generation scheduler (`ensureSchedulerStarted`, idempotent, no-op under VITEST or `DISABLE_SCHEDULER=1`).

### Provider credentials & settings
- `src/lib/secrets.ts` — AES-256-GCM with `SECRETS_KEY` (required in production). `src/lib/providerCredentials.ts` — encrypted API keys per provider (`provider_credentials`). Key resolution in `providers.ts`: DB first, then the env var. `/settings` manages the `opencode-go`, `openrouter` and `tavily` keys (encrypted; env var as fallback). OpenRouter's "Probar conexión" uses `GET /api/v1/key` (free, validates the key) instead of a completion.
- `getModel(providerId, modelId, { sessionId })` sends the provider's `sessionHeader` (OpenCode Go **requires** `x-opencode-session`, a stable id per conversation; chat uses the useChat id, other calls a uuid) and a `germar-tutor/<version>` User-Agent.

### Generation (`src/lib/generator/`, contract in `src/types/generation.ts`)
- `pipeline.ts` `runGeneration` — research → writer → speech → audio → feed files:
  - `research.ts`: news search chain **Tavily → SearXNG (`SEARXNG_URL`) → Bing / Google News RSS**. `readPage` tries Tavily Extract first and falls back to the SSRF-guarded `fetchArticle` (1 MB cap). Text extraction from HTML lives in `htmlText.ts` and is linear-time by design: never run regexes with lazy `[\s\S]*?` or `[^>]*` scans over fetched HTML. The tools come from `createResearchTools`: `readArticle` accepts only a URL that a `searchNews` result of the same run returned (`collector.seen`, compared after trimming, `new URL()` and dropping the `#fragment`); any other URL gets the Spanish tool error and no fetch. Per-run caps, enforced in code: `MAX_SEARCHES_PER_RUN` = 6 searches, `MAX_READS_PER_RUN` = 8 read attempts (successful or not), `MAX_CONCURRENT_READS` = 3 reads in flight (a semaphore), `MAX_TOTAL_ARTICLE_CHARS` = 60,000 characters of article text returned to the model (a longer text is cut to what is left, and reads are refused once less than a minimum-size article remains). The Google Search grounding path fetches no pages from our server (Google's URL Context does, on its side), so the URL rule does not apply there; its URLs are only recorded as sources.
  - `writer.ts`: Spanish markdown + German translation with a validated `## 📐 GRAMMATIK DEUTSCH` section (JSON output, one retry). The reference-article prompt carries the topic name, the topic instructions, the source titles and the research notes only inside `<nombre_tema>`, `<indicaciones_tema>`, `<titulos_fuentes>` and `<notas>` (English: `<topic_name>`, `<topic_instructions>`, `<source_titles>`, `<notes>`); the translation prompts carry the text only inside `<texto_es>`, `<texto_en>` or `<texto_de>`. All of it is built with `wrapData` (`promptData.ts`), which strips any copy of the tag from the text. The system prompts say the tagged content is data, not instructions.
  - `speech.ts`: markdown → speech text (headings end with ".", grammar section dropped), split into 2000–2500-char parts on sentence boundaries. `pipeline.ts` allows at most `MAX_TTS_PARTS` = 8 parts per run: more fails the run (`el texto alemán es demasiado largo para el audio`) before any TTS request.
  - `tts.ts`: **Gemini TTS via OpenRouter** (`POST https://openrouter.ai/api/v1/audio/speech`), one request per part (~2.5 min of audio). Raw PCM (s16le 24 kHz mono) is encoded to MP3 48 kbps by **ffmpeg** (spawned by Node). Default model `google/gemini-3.8-flash-lite-tts` (~0.08 USD per session); `google/gemini-3.8-flash-tts` is the alternative. Voice selectable, default `Kore`. Gemini 3.8 TTS reads `input` verbatim and detects the language itself, so every OpenRouter request sends `instructions: GERMAN_DELIVERY_STYLE` (forwarded as Gemini's `speech_metadata.style`) to keep the whole audio in German; never write delivery directions into the text, they would be read aloud. The direct Google path (`generateContent`) has no documented style field for 3.8 yet.
  - `align.ts`: silence-based aligner v2 for the `.cues.json` sidecars. DP over silence pairs explaining per-sentence duration ∝ characters, bonus for long pauses, confidence check → retry → sentence-by-sentence fallback.
  - `cues.ts`: `buildCues`, the offset and duration math of the sidecar, shared by `tts.ts` (adds the MP3 delay, which the audio aligned before encoding needs) and `realign.ts` (adds none: the decoded samples already include the delay).
  - `ffmpeg.ts`: `decodeAudioToPcm`, the MP3 → PCM 24 kHz mono decoder (constant argv, stdin/stdout, timeout, 64 MB cap, the caller's AbortSignal). `realign.ts`: `listSessionAudioParts` and `realignSessionAudio`, used by the realign route below.
  - `feedFiles.ts`: writes everything under `.tmp-<runId>-*` and renames into place at the end (`.md` last) + `.last-session.json`. Output follows the exact hermes file contract (the `.ogg` files contain MP3 bytes — keep the extension; the audio route sniffs the real type).
  - Audio regeneration (`regenerateSessionAudio`, same file, trigger `'audio'`): reads `<date>-<topic>-de.md` again (`readSessionGermanMarkdown`, size-capped), splits it with `speechPartsOf` (the generation's parts and `MAX_TTS_PARTS` cap, checked before any request), synthesizes each part into the run's temporary names with the user's current voice (`synthesizeAudioParts`, the step `runGeneration` also uses), then commits them over the old `partN.ogg` and `partN.cues.json` and deletes the parts beyond the new count (lstat, never a symlink). It never writes the `.md` files or `.last-session.json`; on a failure or a cancel it removes its temporary files and keeps the old audio.
- `topics.ts` (slug fixed at creation; `MAX_TOPICS_PER_USER` = 20 topics per user, `TopicLimitError` beyond it), `settings.ts` (`app_settings['generation']`), `runs.ts`, `queue.ts` (one run at a time — the Fly VM has 256 MB — with per-user caps and a deadline):
  - Next run: `pickNextJob`. The owner's oldest pending run goes first; otherwise the user served least recently gets the turn, and their oldest run runs.
  - Caps: at most `MAX_ACTIVE_RUNS_PER_USER` = 3 runs queued or running per user (`RunQueueFullError`), and at most `MAX_MANUAL_RUNS_PER_DAY` = 10 manual runs per session day in the user's timezone, failed and cancelled ones included (`DailyManualLimitError`). Scheduled runs count toward the queue cap but not toward the daily manual cap. Audio regenerations count toward both: the daily count is the manual runs of the session day plus the audio runs requested since its local midnight (`sessionDayStart` in `settings.ts`).
  - Audio regenerations (`enqueueAudioRun`, trigger `audio`): the run has `topic_id` NULL and `topic_name` = the session's slug, so `getScheduledTopicIds` never counts it as covering a topic. A second regeneration of a session that is queued or running is refused with `AudioRunBusyError` (409). The queue runs it through `regenerateSessionAudio` (`audioRunner` in the options, the same deadline and cancel as a topic run).
  - Deadline: `MAX_RUN_MS` = 20 min from the start of a run (queued time does not count). It aborts the run's signal with a `RunDeadlineError` reason, and the run ends as error `Tiempo máximo superado (20 min)`; a user cancel ends it as `Cancelado`. The pipeline must honour the signal, since a run is recorded only when its runner settles.
- `scheduler.ts` (`computeDueTopics`: enabled topic, today's weekday in settings.timezone, local time ≥ runAt, not already covered today by a scheduled run or a successful/running manual one; catches up later the same day, never back-fills; a scheduled run over the queue cap is not created and is retried on a later tick; a scheduled run interrupted by a restart is retried once per session day, and its second interruption covers the day).
- **Run logs.** `appendRunLog` redacts each line (`redactSecrets` from `src/lib/logSafe.ts`, the redactor `toShortError` uses) before the line and log caps apply; `finishRun` redacts and caps the stored error. The queue's `GenerationLogger` receives formatted lines, never error objects. Runs are purged by `purgeOldRuns` (`runs.ts`) at start and once per UTC day: finished runs older than 90 days go, and each user keeps at most the newest 500 finished runs (queued and running ones are never purged).

### API (`src/pages/api/**`, plain `.ts` GET/POST/DELETE returning `Response`)
- `audio/[date]/[topic]/[part].ts` — serves `.ogg` as a byte-range stream (206 + `Content-Range`, 304 via ETag, `Accept-Ranges`) so the browser can seek and cache. The files are really MP3 (legacy and new), so `Content-Type` is sniffed from the first 12 bytes (`ID3` or MPEG frame sync → `audio/mpeg`, `OggS` → `audio/ogg`, `RIFF….WAVE` → `audio/wav`, anything else → `audio/ogg`), cached per (path, mtime, size). `.../[part]/cues.ts` serves the alignment sidecar. Both enforce path-traversal protection against `getAllowedAudioDir()`.
- `chat.ts` — streaming chat via `streamText` (Vercel AI SDK `toUIMessageStreamResponse`); accepts `reasoningEffort` (`low|medium|high|null`) and maps it to `providerOptions`. `messages` goes through `sanitizeChatMessages` (`src/lib/chatMessages.ts`): user/assistant text parts only, `<think>` reasoning removed from assistant text, and the history fitted to the caps instead of rejected (an older turn over its cap is cut; the oldest turns are dropped beyond 200 messages or 200,000 characters). Only a new user message over 8,000 characters gets 413; file parts or system messages get 400. The browser sends the same fitted history (`requestHistory`), which keeps the body under the 1 MiB limit; `maxOutputTokens` 8192; `abortSignal: request.signal` cancels the upstream call when the client stops. Per-user limit: the `chat` bucket (20 per minute, 400 per day) via `consumeAiQuota`, after validation and before the stream; over it, 429 with `Retry-After`.
- `comprehension/generate-questions.ts`, `comprehension/evaluate-answer.ts` — LLM-generated listening exercises (open questions + true/false with correction). Both take `date/topic/part` and load the German text **server-side** from the `.cues.json` sidecar (never trust client-supplied source text); LLM calls get a 60 s timeout via `llmAbortSignal`. Both share the `comprehension` limit (20 per minute, 300 per day), counted after validation and before the model call (429 with `Retry-After`); caps: `maxOutputTokens` 4096 for the questions and 2048 for the evaluation, `maxRetries` 1. Shared helpers (`jsonError`, `methodNotAllowed`, `isRecord`, `extractJson`, `llmAbortSignal`) live in `src/lib/api.ts`; every route exports `ALL` → 405.
- `providers/` — available providers + models. `settings/providers/[providerId]/test.ts` counts against the `provider-check` bucket (10 per minute, 100 per day), after the key check and before the provider call; over it, 429 with `Retry-After`. The model listing (`providers/[providerId]/models.ts`) is not limited: it spends no tokens and is cached for 5 minutes per provider and user.
- `admin/feed.ts` — GET the feed report (incomplete runs + leftovers), DELETE a list of file names permanently. Destructive: gated behind `confirm` in the UI and re-validated server-side.
- `vocabulary/index.ts` (POST validates every field + max lengths, `session_date`/`session_topic` with the session regexes, and caps each user at `MAX_WORDS_PER_USER` = 20,000 → 409), `vocabulary/[id].ts` (DELETE, review POST, `PATCH {word?, translation?, context?}` → `updateWord`), `vocabulary/due.ts`.
- `stats.ts`.
- `GET|POST /api/generation/voice-preview` — short sample of the chosen TTS voice, cached under `DATA_DIR/voice-previews`. The UI plays the **GET** URL in an `<audio>` created inside the click (iOS Safari needs play() in the gesture; the CSP `media-src 'self'` blocks `blob:` URLs). Only a disk-cache miss counts against the `voice-preview` bucket (6 per minute, 40 per day), right before synthesis: over it, 429 with `Retry-After`; a cached sample is served regardless.
- `generation/topics/index.ts` (POST: 409 past `MAX_TOPICS_PER_USER`), `generation/topics/[id]/run.ts` (POST: 409 while the topic runs; 429 past the queue cap or the daily manual cap, with Spanish messages), `generation/runs/index.ts` (GET, the history) and `generation/runs/[id]/cancel.ts` (POST → 200 `{ ok: true }`; 404 for an unknown run or another user's, 409 once the run has finished). Cancelling a run that the queue does not hold closes it as `Cancelado` in the DB.
- `sessions/[date]/[topic]/translate.ts` — on-demand translation of a session into the missing base language (`-es.md` or `-en.md`), kept in the feed as a cache. A saved translation is returned without a model call and without quota; a model call counts against the `translate` bucket (3 per minute, 30 per day), right before the call: over it, 429 with `Retry-After`.
- `sessions/[date]/[topic]/realign.ts` — re-aligns the audio of a session with no TTS call (`realignSessionAudio`): each part from part 1 up to the first incomplete `partN.ogg` + `partN.cues.json` pair (at most `MAX_TTS_PARTS`) is decoded with ffmpeg, its stored sentences are aligned, and its sidecar is rewritten atomically (temp file and rename, `voice` and `text` kept) only when the alignment passes its confidence check; otherwise the file is left as it was. Response 200 `{ parts: [{ part, status: 'aligned' | 'unchanged' | 'skipped', reason? }] }`, with no paths. 404 when the session has no audio; 409 while another re-alignment runs in the process (a module-level lock) or while an audio regeneration of the session is queued or running (`getRunningAudioRun`, so the cues never follow audio being replaced), checked before the quota; the `realign` bucket (5 per minute, 30 per day) is taken after validation and the lock, right before the work: over it, 429 with `Retry-After`.
- `sessions/[date]/[topic]/regenerate-audio.ts` — queues the audio regeneration of a session (POST → 202 `{ run }`): the German text is checked first (404 without `-de.md`, 422 when it cannot be read aloud within `MAX_TTS_PARTS`, before queueing), then `enqueueAudioRun`. 409 while a regeneration of that session is queued or running; 429 with the same Spanish messages as `generation/topics/[id]/run.ts` over `MAX_ACTIVE_RUNS_PER_USER` or `MAX_MANUAL_RUNS_PER_DAY`. It costs a TTS call per part (about 0.08 USD per session), so the caps are its per-user limit (rule 8). Its run is listed by `GET /api/generation/runs` with trigger `audio`, and `RunHistory.tsx` labels it `Audio regenerado`.
- **Logging and caching.** Server logs go through `logError(tag, context, err)` in `src/lib/logSafe.ts` (Security rule 13): one string with the error name, its first line (redacted, cut to 300 characters), the HTTP status and the cause name. Never pass an error object to `console.error`, since AI SDK errors carry the prompt and the URL. The audio and cues routes send `Cache-Control: private`, because the feed belongs to one user and shared caches must not keep it.

### UI (`src/components/**`)
- `.astro` = server-rendered; `.tsx` = React islands (interactive state). Keep interactive state in islands.
- `SessionReader.tsx` — top-level session island; wraps children in `SessionProvider` and renders header (`StudyHeaderControls` + `ThemeToggle`), `SessionController` and the audio bar. When **shadowing** is on, the reader is forced to German-only and `ShadowingPlayer` replaces `AudioPlayer`. On `sm:` and up its right margin follows the drawer width (`--tutor-width`).
- `SessionAudioActions.tsx` — the **Audio** menu in the session header, rendered only when the session has audio: *Re-alinear* posts to the realign route, shows each part's outcome (`aligned`, `unchanged` with its reason, `skipped`) and reloads the page after 2.5 s so the player reads the new cues; *Regenerar audio* asks `confirm()` (about 0.08 USD, replaces the audio), then posts to the regenerate route and shows the link to `/generation` while it is queued. Server errors (429, 409, 404, 422) show the server's Spanish message. Texts are in `src/lib/i18n.ts` (`session.audio*`).
- `SessionContext.tsx` — global session state via context + `useCallback` + localStorage (provider/model, `reasoningEffort` low|medium|high|null, drawer seed, shadowing toggle).
- `SessionController.tsx` — renders `StudySession` + the chat drawer, positioned above the audio bar. On `sm:` and up the drawer is resizable (`TutorResizeHandle.tsx`; pure rules in `src/lib/tutorWidth.ts`).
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
- `/generation` — topics (name, instructions, weekdays), "Generar ahora", live run history (with "Cancelar" on queued and running runs), generation settings (model, voice, time, timezone, level).
- `/settings` — AI keys (encrypted): OpenCode Go, OpenRouter and Tavily, with "Probar conexión".
- `/login` — sign-in (Auth0 or Google, whichever mode is active).
- `/admin` — feed janitor: detects and permanently deletes aborted hermes runs and accumulated junk. Reached from a muted `Admin` link in the header.
- `/404`.

## Testing conventions

- Tests live in `tests/` mirroring src (`tests/lib`, `tests/api`), **not** colocated.
- Vitest: `globals: true`, `environment: 'node'`.
- API tests call the exported handler directly with a hand-rolled `APIContext` (mocked `request` + `params`/`url`) cast `as any` — no dev server/supertest.
- DB-backed tests: either `openDatabase(':memory:')` + `db.close()` (lib tests), or set `process.env.DATA_DIR = <tmp>` + `resetDb()` in beforeEach/afterEach (API tests).
- Routes that call `consumeAiQuota`: give each test its own `DATA_DIR` (the day counts live in the DB, and the default is the owner's real database) and call `resetAiQuotaMemory()` in `beforeEach` (the minute windows live in memory), or the limits leak between tests.
- Feed API tests set `process.env.FEED_OUTPUT_DIR = <fixture>` and delete it after.
- Fixtures: realistic sample feed in `tests/fixtures/output/` (`.ogg`, `.md`, `.last-session.json`, `.cues.json`).

## Conventions

- Commit messages: conventional commits (`feat:`, `fix:`, `docs:`, `chore:`).
- `.astro/types.d.ts` is generated — never hand-edit (`.astro/` is gitignored).
- DB columns are snake_case (e.g. `session_date`, `created_at`, `ai_note`, `due_at`, `cloze_sentence`); TypeScript types mirror them 1:1.
- Content is bilingual (ES + DE) with an optional research panel; preserve that structure when editing reader UI.
- Theming is dark-first with `light:` overrides (see `src/styles/global.css` for the custom variant).

## Security rules

The app is multi-user (Auth0 sign-in) and calls paid AI providers, so these rules are binding for every change, and the Claude PR review enforces them. They apply to code a PR adds or changes. Known gaps in existing code are tracked separately and are not review findings, but a PR must not widen them.

**Users and access**
1. Every page and API handler that touches per-user data gets the user from `requestUser(locals)` and passes `userId` explicitly to every lib call. Never rely on a `DEFAULT_USER_ID` default parameter, and never take a user id, email or owner flag from the body, query, params or headers. Every query on a table with `user_id` filters by it (the scheduler's user enumeration, the run-retention purge `purgeOldRuns` and migrations are the only exceptions).
2. Routes are private by default. A new entry in `PUBLIC_PATHS` or `PUBLIC_PREFIXES` is allowed only if its handler reads no DB or feed data. The access policy is checked on every request and scheduler tick, not only at login, and owner status never derives from an unverified email. `security.checkOrigin` stays on, and GET/HEAD handlers never write state or trigger a paid call.

**Input, paths and processes**
3. All SQL goes through `db.prepare()` with placeholders. No request or model value is ever interpolated into SQL; dynamic identifiers come only from constant lists. Queries that return rows have a `LIMIT` or are bounded by a per-user cap.
4. Every request string has an explicit maximum length and every array a maximum count, checked in the route; every per-user table has a row cap. `bodySizeLimit` in `astro.config.mjs` is not raised without a per-route reason.
5. A filesystem path built from request input starts at `getUserOutputDir(userId)`, validates each component with `SAFE_DATE_REGEX`, `SAFE_TOPIC_REGEX` or `SAFE_PART_REGEX` (or `path.basename(name) === name`), and checks `resolved.startsWith(root + path.sep)` before any `fs` call. Deletes use `lstat` and refuse symlinks. No response or island prop contains an absolute server path.
6. `spawn`/`execFile` take a constant binary and a constant argv shape: never `exec`, never `shell: true`, never request or model text as an argument. Every outbound fetch and spawned process has a timeout, a byte cap and the caller's `AbortSignal`.
7. A URL that comes from a model, a search result, the feed or a request is fetched only through `fetchArticle` (`assertSafeUrl` on every hop, manual redirects, byte cap, timeout). Every other `fetch` targets a constant host or operator config; users never supply a base URL. Fetched content is size-capped before any regex runs on it, and never scanned with lazy `[\s\S]*?` or `[^>]*` patterns (see `htmlText.ts`).

**AI calls and prompt injection**
8. Every `generateText`/`streamText` call sets `maxOutputTokens`, `maxRetries` and an abort signal with a timeout (`llmAbortSignal` or `request.signal`). Any loop driven by model output (parts, sentences, tool calls, articles, retries) has a numeric cap in code; a limit stated only in a prompt does not count. A new route that calls a paid provider or enqueues a generation must enforce a per-user limit. The per-user limit is `consumeAiQuota` (`src/lib/rateLimit.ts`, one bucket per route): call it after input validation and right before the provider call, and answer a refusal with `aiLimitResponse`.
9. Text not written in this repo (web pages, search results, feed files, cues, topic instructions, chat history, earlier model output) enters a prompt only inside a named delimiter tag, with that closing tag stripped from the content, and the system prompt says the tagged content is data, not instructions.
10. Model tools accept only URLs returned by the search step of the same run and enforce per-run count, concurrency and byte limits. Model output is validated in code (shape, length, count) before it is stored, spoken or rendered.
11. Chat requests forward only `user`/`assistant` text parts to the SDK (`sanitizeChatMessages`); client-supplied files, URLs, system messages or tool parts never reach a provider.

**Output and secrets**
12. Markdown becomes HTML only through `remark-gfm` + `remark-html` with default sanitization: never `sanitize: false`, `allowDangerousHtml` or `rehype-raw`, and `set:html`/`dangerouslySetInnerHTML` only on that output. The CSP never gains `'unsafe-inline'`, `'unsafe-eval'`, a wildcard or a new external host. Redirect targets from request input go through `sanitizeNextPath`.
13. API keys travel only in request headers to their own provider. They never appear in URLs, responses, logs, run logs, run errors or feed files; responses expose at most `keyHint`. Logs never contain prompts, model output or full error objects that embed them. Production safeguards (the 503 fail-closed, the `SECRETS_KEY` requirement, Secure cookies) never depend on an env var that defaults to the insecure branch.

**CI and agents**
14. A workflow step that holds a write token, `id-token: write` or a secret never executes a file from the PR checkout or one a model session could have written. No `github.event.*` text is interpolated into a `run:` script or a prompt (numbers and SHAs only; text goes through `env`). `pull_request_target` and `workflow_run` workflows never check out PR content. Third-party actions are pinned to a full commit SHA; deploy credentials live only in the `production` environment.
15. Agents never resolve Claude's review threads, never add `no-diagram` to skip a real diagram, and never merge without the owner's explicit go-ahead. A PR that touches `.github/**`, `scripts/claude-review/**`, `.claude/**`, `CLAUDE.md` or `AGENTS.md` says so in its description: its automated review cannot be fully trusted and it needs a line-by-line human review. Renaming a required check (`Typecheck and tests`, `Mermaid diagram in description`, `Claude review`) updates the ruleset in the same change.

## Pull requests

`main` is protected by a ruleset: no direct pushes, everything lands through a PR, and merging requires the checks *Typecheck and tests* and *Mermaid diagram in description*, the *Claude review* commit status, and every review conversation resolved. Third-party actions are pinned to a full commit SHA with a version comment.

- **Claude reviews every PR** (`.github/workflows/claude-review.yml`, diagram in [`ARCHITECTURE.md`](ARCHITECTURE.md) → *Claude PR review*). It reviews when the PR is opened or marked ready, posts findings as inline threads, and sets the *Claude review* status of the reviewed commit. Every push puts the status back to pending. **After fixing a round of findings, push and add the `claude-review` label** (`gh api -X POST repos/{owner}/{repo}/issues/{n}/labels -f 'labels[]=claude-review'`): the re-review checks each open thread against the code, resolves the ones whose file really changed, reviews the new commits and removes the label. If you think a finding is wrong, reply in its thread with the reason before adding the label; Claude may agree (`dismissed`), but a human resolves those threads. Never resolve Claude's threads yourself to get past the gate.
- The review prompt and scripts live in `scripts/claude-review/` and always run from `main`: a change to them only takes effect after it is merged.
- The Claude review must read every changed file in full: a file it did not read blocks the status (listed under *Not reviewed*), and the retry reads it again.

- **Every PR description includes a Mermaid diagram** (a ```` ```mermaid ```` block) of what the PR changes: only the pieces it touches and how they connect, with new or changed parts marked. Fill in `.github/pull_request_template.md`. CI (`.github/workflows/pr-rules.yml`) fails without the diagram; an empty block or a diagram left inside an HTML comment does not count. Trivial PRs (typos, dependency bumps) take the `no-diagram` label instead.
- **If a PR changes the architecture, it updates [`ARCHITECTURE.md`](ARCHITECTURE.md) in the same PR.** Architecture means: new or removed modules, request or data flows, the DB schema, auth, external services, deploy. The diagrams there must stay true to the code.

## External: hermes audio pipeline (legacy — the in-app generator replaces it once deployed)

Audio + alignment were produced by hermes (separate system, using edge-tts). The app now generates them itself with Gemini TTS (see Generation). The legacy hermes pipeline, kept as history:
- `~/.hermes/scripts/generate_german_audio_cued.py` — edge-tts streaming that emits a `.cues.json` sidecar with `SentenceBoundary` alignment (granularity: per sentence; edge-tts 7.2.7 dropped per-word events). Offsets in seconds (ticks ÷ 10,000,000).
- `~/.hermes/scripts/regenerate_audio_cues.py` — backfills `.cues.json` for historical sessions from the `.md` text (multipart, ~2200 chars/part, backups as `.ogg.bak`). Idempotent (skips parts that already have cues). Runs automatically every day at 12:30 via the user's crontab (log: `~/.hermes/logs/cues-backfill.log`) — it is the safety net when the cron agent omits cues.
- The cron prompt (`~/.hermes/scripts/german-news-feed-prompt.md`, its "Paso 5" (step 5) section) instructs the agent to use the cued script for new sessions and now includes a mandatory check that every `partN.ogg` has its `partN.cues.json` before finishing.
