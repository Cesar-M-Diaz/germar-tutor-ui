# AGENTS.md

Guidance for agents working in this repo.

## What this is

Astro SSR UI for a **German-learning feed** produced by a separate system (hermes). This repo **reads** the feed off disk at request time — it does not generate it. The feed lives at `$FEED_OUTPUT_DIR` (default `~/.hermes/cron/output/german-news-feed`); point elsewhere (e.g. `tests/fixtures/output/`) when developing without hermes.

On top of the feed reader, the app is a full study environment: bilingual reader, AI chat tutor, vocabulary notebook (SQLite), spaced-repetition practice, shadowing, and daily-activity tracking.

## Stack

- Astro 6, `output: 'server'` with `@astrojs/node` standalone adapter
- React 19 islands (`@astrojs/react`) for interactive components (`.tsx`)
- Tailwind CSS v4 via `@tailwindcss/vite` (no `tailwind.config`; styles in `src/styles/global.css`); theming via a custom `light:` variant toggled by `.dark`/`.light` on `<html>`
- remark / remark-html / **remark-gfm** for markdown → HTML (GFM tables enabled)
- Vercel AI SDK (`ai`, `@ai-sdk/react`, `@ai-sdk/openai-compatible`) for streaming chat
- better-sqlite3 for vocabulary + practice state
- edge-tts (in hermes, not here) produces audio + `.cues.json` alignment sidecars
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

### Feed (read-only)
- `src/lib/config.ts` — `getOutputDir` (feed dir), `getAllowedAudioDir` (audio sandbox root), `getDataDir` (SQLite dir).
- `src/lib/sessions.ts` — scans the feed dir and groups files into sessions (`<date>-<topic>[-{es|de|research|partN}].(md|ogg|cues.json)`). Legacy `-aN.ogg` ignored. `.last-session.json` supplies titles/word-count/difficulty for the most recent session. `loadAudioCues` reads a `.cues.json` sidecar. The scan is cached per directory keyed by an mtime+size fingerprint of its files — metadata-only, a cache hit reads no content.
- `src/types/session.ts` — `Session`, plus `Cue`/`AudioCues` for shadowing alignment.

### Data layer (SQLite)
- `src/lib/database.ts` — `getDb()` singleton + `SCHEMA_SQL`. Schema evolution via `PRAGMA user_version` (v1: SRS columns; v2: cloze_sentence; v3: practice_log table). Indexes run after migrations.
- `src/lib/vocabulary.ts` — CRUD + `getDueWords`, `reviewWord` (SM-2), `getWordById`. **Both `insertWord` and `reviewWord` log activity** via `recordActivity`.
- `src/lib/srs.ts` — pure SM-2 `applyReview` (1→6→15→38 day intervals at ease 2.5; "again" resets to ~10 min).
- `src/lib/cloze.ts` — pure `buildCloze`/`splitSentences`/`renderClozeBlank` for cloze-deletion cards.
- `src/lib/stats.ts` — daily activity log + `getStats` (streak, totals, last 7 days).
- `src/lib/chat.ts` — system prompt builder. `src/lib/providers.ts` — multi-provider config from `providers.config.json` + model caching; `reasoningSerialization` per provider (generic `openaiCompatible` vs OpenRouter nested `reasoning: { effort }`) and `buildReasoningProviderOptions` map a reasoning effort to `providerOptions`.

### API (`src/pages/api/**`, plain `.ts` GET/POST/DELETE returning `Response`)
- `audio/[date]/[topic]/[part].ts` — serves `.ogg` as a byte-range stream (206 + `Content-Range`, 304 via ETag, `Accept-Ranges`) so the browser can seek and cache; `.../[part]/cues.ts` serves the alignment sidecar. Both enforce path-traversal protection against `getAllowedAudioDir()`.
- `chat.ts` — streaming chat via `streamText` (Vercel AI SDK `toUIMessageStreamResponse`); accepts `reasoningEffort` (`low|medium|high|null`) and maps it to `providerOptions`.
- `comprehension/generate-questions.ts`, `comprehension/evaluate-answer.ts` — LLM-generated listening exercises (open questions + true/false with correction).
- `providers/` — available providers + models.
- `vocabulary/index.ts`, `vocabulary/[id].ts` (incl. review POST), `vocabulary/due.ts`.
- `stats.ts`.

### UI (`src/components/**`)
- `.astro` = server-rendered; `.tsx` = React islands (interactive state). Keep interactive state in islands.
- `SessionReader.tsx` — top-level session island; wraps children in `SessionProvider` and renders header (`StudyHeaderControls` + `ThemeToggle`), `SessionController` and the audio bar. When **shadowing** is on, the reader is forced to German-only and `ShadowingPlayer` replaces `AudioPlayer`.
- `SessionContext.tsx` — global session state via context + `useCallback` + localStorage (provider/model, `reasoningEffort` low|medium|high|null, drawer seed, shadowing toggle).
- `SessionController.tsx` — renders `StudySession` + the chat drawer, positioned above the audio bar.
- `BilingualReader.tsx` — DE/ES columns, text selection → persistent CSS Custom Highlight (`::highlight(reader-selection)`); **memoized** so selection state changes don't re-render/destroy the DOM.
- `SelectionPopover.tsx`, `StudySession.tsx`, `StudyDrawer.tsx` (chat + vocab tabs), `ModelSelector.tsx`, `AudioPlayer.tsx`, `Markdown.tsx` (remark + GFM rendering client-side).
- `ShadowingPlayer.tsx` — sentence-synced transcript highlight, AB-loop, 0.5/0.75/1× speed; consumes `.cues.json`.
- `PracticeDeck.tsx` — SM-2 review with cloze mode, direction switch (DE→ES / ES→DE / Mezclado), interleaved shuffle.
- `StatsPanel.tsx` — streak + 7-day mini-calendar; refreshes on a `practice:activity` custom event.
- `SessionList.tsx` / `SessionCard.tsx` — feed index with pagination (10/page) and **data-derived** topic filters.
- `VocabManager.tsx` — `/vocab`: search, aprendiendo/aprendidas filter, delete with confirm.
- `ComprehensionView.tsx` — `/comprehension`: open questions + true/false over each session part, with a mini player per part; uses `src/lib/comprehension.ts` (client-only fetch helpers).

### Pages
- `/` (index.astro) — feed list, with a due-count badge on the Practicar link.
- `/session/[date]/[topic]` — bilingual reader + study environment.
- `/practice` — SM-2 review + stats dashboard.
- `/vocab` — vocabulary manager.
- `/comprehension` — listening comprehension (3 modes).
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

## External: hermes audio pipeline

Audio + alignment are produced by hermes (separate system), not here:
- `~/.hermes/scripts/generate_german_audio_cued.py` — edge-tts streaming that emits a `.cues.json` sidecar with `SentenceBoundary` alignment (granularity: per sentence; edge-tts 7.2.7 dropped per-word events). Offsets in seconds (ticks ÷ 10,000,000).
- `~/.hermes/scripts/regenerate_audio_cues.py` — backfills `.cues.json` for historical sessions from the `.md` text (multipart, ~2200 chars/part, backups as `.ogg.bak`). Idempotent (skips parts that already have cues). Runs automatically every day at 12:30 via the user's crontab (log: `~/.hermes/logs/cues-backfill.log`) — it is the safety net when the cron agent omits cues.
- The cron prompt (`~/.hermes/scripts/german-news-feed-prompt.md`, Paso 5) instructs the agent to use the cued script for new sessions and now includes a mandatory check that every `partN.ogg` has its `partN.cues.json` before finishing.
