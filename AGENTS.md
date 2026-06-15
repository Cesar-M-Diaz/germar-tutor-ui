# AGENTS.md

Guidance for OpenCode agents working in this repo.

## What this is

Read-only Astro SSR UI that renders a **cron-generated German-learning feed** produced by a separate system (hermes). This repo does **not** own or generate the feed files — it only reads them off disk at request time. The feed lives outside the repo at `$FEED_OUTPUT_DIR` (default `/home/cesardiaz/.hermes/cron/output/german-news-feed`). Missing/empty data usually means the env var points nowhere; set `FEED_OUTPUT_DIR` or run against `tests/fixtures/output/`.

## Stack

- Astro 6, `output: 'server'` with `@astrojs/node` standalone adapter
- React 19 islands (`@astrojs/react`) for interactive components (`.tsx`)
- Tailwind CSS v4 via `@tailwindcss/vite` (no `tailwind.config`; styles in `src/styles/global.css`)
- remark / remark-html for markdown → HTML
- Vitest for tests
- Node >= 22.12.0

## Commands

```bash
npm install
npm run dev          # dev server on http://localhost:4321
npm run build        # outputs dist/server/entry.mjs (SSR, not static)
node dist/server/entry.mjs   # run the built server
npm test             # vitest run (single run)
npm run test:watch   # vitest watch
npx astro check      # TYPECHECK — no npm script exists for this
```

There is **no lint or format script**. Verify with `npx astro check` + `npm test` before considering work done.

Run a single test file: `npx vitest run tests/lib/sessions.test.ts`.

## Architecture

- `src/lib/config.ts` — resolves the feed output dir (`getOutputDir`) and the audio sandbox root (`getAllowedAudioDir`).
- `src/lib/sessions.ts` — scans the feed dir and groups files into sessions. Files are named `<date>-<topic>[-{es|de|research|partN}].(md|ogg)`. Legacy `-aN.ogg` audio is ignored. `.last-session.json` (if present) supplies titles/word-count/difficulty for the most recent session.
- `src/types/session.ts` — `Session` and the raw `LastSessionJson` shape (snake_case, from hermes).
- `src/pages/api/**` — plain `.ts` GET handlers returning `Response` objects (JSON or raw `.ogg` bytes). Audio endpoint enforces path-traversal protection against `getAllowedAudioDir()`.
- `src/pages/session/[date]/[topic].astro` — bilingual reader detail page.

## Testing conventions

- Tests live in `tests/` mirroring src (`tests/lib`, `tests/api`), **not** colocated with source.
- Vitest is `globals: true`, `environment: 'node'`.
- API tests call the exported `GET` handler **directly** with a hand-rolled `APIContext` (mocked `request` + `params`) — there is no dev server / supertest.
- API tests set `process.env.FEED_OUTPUT_DIR = <fixture dir>` and delete it after; follow this pattern instead of mocking fs.
- Fixtures are a realistic sample feed in `tests/fixtures/output/` (includes `.ogg`, `.md`, and `.last-session.json`).

## Conventions

- Commit messages follow conventional commits (`feat:`, `fix:`, `docs:`, `chore:`).
- `.astro/types.d.ts` is generated — never hand-edit (`.astro/` is gitignored).
- Astro components (`.astro`) = server-rendered UI; React (`.tsx`) = client islands. Keep interactive state in React islands.
- Content is bilingual (ES + DE) with an optional research panel; preserve that structure when editing reader UI.
