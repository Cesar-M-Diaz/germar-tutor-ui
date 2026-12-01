# German Learning Feed

German study environment for Spanish speakers, built on a bilingual (DE/ES) feed with audio. The app can **generate** its own feed (`/generation`, scheduled by topic and weekday) and also reads the one on disk, including the one produced by hermes (an external, legacy system).

- Bilingual reader with text selection → save, translate or explain grammar with AI
- AI chat tutor (OpenAI-compatible providers: OpenRouter, DeepSeek, LM Studio…)
- Vocabulary with spaced repetition (SM-2), cloze cards and DE→ES / ES→DE modes
- Shadowing with synced transcript, AB loop and automatic pause per sentence
- Listening comprehension with AI-generated questions
- Session generation (`/generation`): news, DE/ES text and audio voiced by **Gemini TTS via OpenRouter**, with per-sentence sync for shadowing

Stack: Astro 6 (SSR, Node adapter) · React 19 · Tailwind 4 · better-sqlite3 · Vercel AI SDK.

## Development

```bash
npm install
cp .env.example .env   # add at least one API key (OPENROUTER_API_KEY to generate audio)
npm run dev            # http://localhost:4321
```

> **Local login: always use port 4321.** It is the only localhost port registered in Auth0 (Allowed Callback URLs and Allowed Logout URLs). If 4321 is busy, `astro dev` starts on another port (4322…) and login fails with *Callback URL mismatch*: free up 4321, or add `http://localhost:<port>/auth/auth0/callback` and `http://localhost:<port>/login` in Auth0. On localhost, Auth0 always shows a consent screen; that is normal.

Without hermes you can point the app at the test example feed:

```bash
FEED_OUTPUT_DIR="$PWD/tests/fixtures/output" npm run dev
```

## Environment variables

See [`.env.example`](.env.example).

| Variable | Purpose |
|---|---|
| `FEED_OUTPUT_DIR` | Feed folder (`.md`, `.ogg`, `.cues.json`). Default `~/.hermes/cron/output/german-news-feed` |
| `DATA_DIR` | SQLite database folder (`vocab.db`). Default `~/.germar-tutor/data` |
| `AUTH0_DOMAIN` / `AUTH0_CLIENT_ID` / `AUTH0_CLIENT_SECRET` | Auth0 login (the one production uses; takes priority over Google). Callback: `${APP_URL}/auth/auth0/callback`. Locally, only on port 4321 (see *Development*) |
| `OWNER_EMAIL` | Owner email: keeps the root feed and the data of the single-user installation |
| `ALLOW_PUBLIC_SIGNUP` | `1` = any account with a verified email can sign up (each with its own isolated data) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google login (alternative to Auth0). Redirect URI: `${APP_URL}/auth/google/callback` |
| `ALLOWED_EMAILS` | Emails with access, comma-separated. Empty = nobody gets in |
| `APP_URL` | Public URL of the app (e.g. `https://tutor.yourdomain.com`) |
| `APP_PASSWORD` / `APP_USER` | Without Google: HTTP Basic for the whole app. In production, without Google or `APP_PASSWORD` the app answers 503 |
| `OPENROUTER_API_KEY` | Gemini TTS to generate the audio (no audio without it) and OpenRouter models. Can also be saved in `/settings` |
| `TAVILY_API_KEY` | News search and extraction for generation. Optional; can also be saved in `/settings` |
| `SEARXNG_URL` | Your own SearXNG (e.g. `http://localhost:8888`), second in the news chain: Tavily → SearXNG → RSS. Optional; must allow `format=json` |
| `SECRETS_KEY` | Encrypts the keys saved in `/settings`. Required in production; do not change it |
| `*_API_KEY` | Keys for the providers defined in `providers.config.json` |

## Production

```bash
npm run build
node dist/server/entry.mjs
```

## Tests

```bash
npm test          # vitest
npx astro check   # typecheck
npm run e2e       # playwright
```

## Architecture

Architecture diagrams are in [`ARCHITECTURE.md`](ARCHITECTURE.md); the code map for agents is in [`AGENTS.md`](AGENTS.md).

## Pull requests

`main` is protected by a ruleset: no direct pushes, everything lands through a PR, and to merge, *Typecheck and tests* and *Mermaid diagram in description* must pass, along with the *Claude review* status, and no review conversation may be left open.

**Claude review.** Claude reviews every PR when it is opened and leaves its findings as inline threads. After fixing them, push and add the `claude-review` label: the re-review checks each thread against the code, resolves the fixed ones, reviews the new commits and removes the label. Each push puts the *Claude review* status back to pending until the next re-review. For how it works and what safeguards it has, see [`ARCHITECTURE.md`](ARCHITECTURE.md) → *Claude PR review*.

Repo rules (details in [`AGENTS.md`](AGENTS.md) → *Pull requests*):

- **Every PR description includes a Mermaid diagram of what it changes.** The PR template has the slot; the `PR rules` check fails if it is missing or the block is empty. For trivial PRs (typos, dependencies), add the `no-diagram` label.
- **If a PR changes the architecture, update [`ARCHITECTURE.md`](ARCHITECTURE.md)** in the same PR.
