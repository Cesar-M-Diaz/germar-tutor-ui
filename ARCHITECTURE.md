# Architecture

System diagrams, derived from the code. The prose map for agents is in [`AGENTS.md`](AGENTS.md); this is the bird's-eye view.

> **Keep it up to date.** If a PR changes the architecture (new or removed modules, request or data flows, DB schema, auth, external services, deploy), update this file in the same PR. See *AGENTS.md → Pull requests*.

1. [Overview](#1-overview)
2. [An authenticated request](#2-an-authenticated-request)
3. [Build, CI and deploy](#3-build-ci-and-deploy)
4. [Authentication and sessions](#4-authentication-and-sessions)
5. [Per-user isolation](#5-per-user-isolation)
6. [Session generation](#6-session-generation)
7. [Data](#7-data)
8. [Data flows](#8-data-flows)

## 1. Overview

```mermaid
flowchart LR
  subgraph NAV["Browser"]
    UI["Astro pages (HTML) and React islands<br/>src/pages, src/components"]
  end

  subgraph SRV["Astro server (Node standalone adapter)"]
    MW["src/middleware.ts<br/>scheduler, access, headers"]
    PAGES["src/pages/*.astro<br/>SSR pages"]
    API["src/pages/api<br/>JSON and streaming routes"]
    AUTHR["src/pages/auth<br/>OAuth and logout"]
  end

  subgraph LIB["src/lib"]
    AUTH["src/lib/auth<br/>sessions, user, OAuth"]
    FEED["src/lib/sessions.ts<br/>feed scan"]
    VOCAB["src/lib/vocabulary.ts, srs.ts, stats.ts<br/>review and streak"]
    PROV["src/lib/providers.ts<br/>getModel with AI SDK"]
    SEC["src/lib/secrets.ts and providerCredentials.ts<br/>encrypted keys"]
    DBM["src/lib/database.ts<br/>getDb and migrations"]
    SCHED["src/lib/generator/scheduler.ts<br/>tick every 60 s"]
    QUEUE["src/lib/generator/queue.ts<br/>one run at a time, per-user caps, 20 min deadline"]
    PIPE["src/lib/generator/pipeline.ts<br/>runGeneration"]
    RES["src/lib/generator/research.ts and htmlText.ts<br/>news, reading and HTML text"]
    TTS["src/lib/generator/tts.ts and align.ts<br/>audio, cues, ffmpeg"]
    FEEDW["src/lib/generator/feedFiles.ts<br/>temp files and commit"]
  end

  subgraph DISK["Storage"]
    SQLITE["DATA_DIR/vocab.db<br/>SQLite in WAL"]
    FEEDDIR["FEED_OUTPUT_DIR<br/>.md, .ogg, .cues.json"]
  end

  subgraph EXT["External services"]
    AIP["AI providers<br/>providers.config.json"]
    ORTTS["OpenRouter audio/speech<br/>Gemini TTS"]
    GEM["Direct Gemini API<br/>TTS and Google Search"]
    NEWS["Tavily, SearXNG, Bing News RSS,<br/>Google News RSS and article websites"]
    OIDC["Auth0 or Google<br/>OIDC"]
  end

  UI -->|"HTTP"| MW
  UI -.->|"fetch /api"| API
  MW -->|"ensureSchedulerStarted"| SCHED
  MW -->|"cookie germar_session"| AUTH
  MW --> PAGES
  MW --> API
  MW --> AUTHR
  AUTHR --> AUTH
  AUTHR -->|"authorize and token (PKCE)"| OIDC
  AUTH --> DBM
  PAGES --> FEED
  PAGES --> VOCAB
  API --> VOCAB
  API -->|"chat, translation, comprehension"| PROV
  API -->|"audio and cues"| FEEDDIR
  API -->|"save or delete keys"| SEC
  API -->|"manual run (POST)"| QUEUE
  PROV --> SEC
  PROV -->|"createOpenAICompatible"| AIP
  SEC --> DBM
  VOCAB --> DBM
  SCHED --> QUEUE
  QUEUE --> PIPE
  QUEUE -->|"run status"| DBM
  PIPE --> RES
  PIPE --> PROV
  PIPE --> TTS
  PIPE --> FEEDW
  RES -->|"search and reading"| NEWS
  RES -->|"researchWithGoogle"| GEM
  TTS -->|"openrouter"| ORTTS
  TTS -->|"google (direct)"| GEM
  FEEDW --> FEEDDIR
  FEED --> FEEDDIR
  DBM --> SQLITE
```

No request can carry more than 1 MiB of body (the adapter's `bodySizeLimit`). Every request goes through the middleware: it starts the scheduler once per process, resolves access and adds the security headers. The SSR pages read the feed and the vocabulary; the `api` routes call the AI, the generation queue or the audio files. Generation never runs inside a request: it is queued, the queue runs one run at a time, and the files are published at the end, all at once. Provider keys come from `providers.ts`, which prefers the encrypted key in the DB and only uses environment variables for the owner.

## 2. An authenticated request

`GET /` (the feed list) with Auth0 or Google login:

```mermaid
sequenceDiagram
  autonumber
  participant NAV as Browser
  participant MW as Middleware
  participant AUTH as Sessions and user
  participant DB as SQLite
  participant PAG as index.astro
  participant FEED as Feed on disk
  NAV->>MW: GET / with cookie germar_session
  MW->>MW: ensureSchedulerStarted (idempotent)
  MW->>MW: getAuthMode returns auth0 or google
  alt germar_session cookie present
    MW->>AUTH: validateSession(token)
    AUTH->>DB: SELECT auth_sessions WHERE id = sha256(token)
    alt valid session
      opt less than 15 days left
        AUTH->>DB: UPDATE expires_at to 30 days
      end
      AUTH-->>MW: email, name, renewed
      MW->>MW: accessDenial (policy and OWNER_SUB), a refused session is deleted
      MW->>PAG: next with locals.user (userId, isOwner)
      PAG->>FEED: scanSessions (readdir and stat, cache by mtime and size)
      PAG->>DB: countDueVocabulary and countVocabulary (user_id)
      PAG->>DB: resolveRequestLanguage (app_settings of the user)
      PAG-->>MW: HTML with Layout and SessionList
      MW->>MW: withSecurityHeaders
      MW-->>NAV: 200 HTML (and Set-Cookie if renewed)
      NAV->>NAV: hydrates SessionList (client:load)
    else expired or unknown
      AUTH-->>MW: null
      MW-->>NAV: 302 to /login and deletes the cookie
    end
  else no cookie
    MW-->>NAV: 302 to /login?next (on /api, 401 JSON)
  end
```

The middleware validates the cookie with a read from `auth_sessions`, checks the access policy against that same row and computes `userId` and `isOwner` without touching the DB. The page uses that `userId` to isolate the feed, the vocabulary and the language. The feed scan only compares metadata (mtime and size): if nothing changed, it does not read the `.md` files again.

## 3. Build, CI and deploy

```mermaid
flowchart LR
  subgraph GH["GitHub Actions"]
    PR["pull_request"]
    PB["push to a branch other than main"]
    PM["merge into main<br/>(ruleset: no direct push)"]
    CI["ci.yml, job test<br/>npm ci, npx astro check, npm test"]
    DEP["deploy.yml<br/>needs ci, only on main<br/>environment production"]
    PRR["pr-rules.yml<br/>Mermaid diagram in description"]
    CR["claude-review.yml<br/>verify: Claude read-only<br/>apply: code from main"]
    RS{"main ruleset<br/>checks green and<br/>conversations resolved"}
  end

  subgraph FLY["Fly.io (fly.toml and Dockerfile)"]
    MAN["manual steps (DEPLOY.md)<br/>fly volumes create, fly secrets set"]
    FT["fly.toml<br/>german-tutor in fra, 1 machine of 256 MB<br/>germar_data at /data, auto_stop off"]
    DK["Dockerfile<br/>build: npm run build and npm prune<br/>runtime: ffmpeg, dist, providers.config.json"]
    EP["entrypoint (heredoc in the Dockerfile)<br/>creates /data/feed and /data/db, switches to the node user"]
    CMD["node dist/server/entry.mjs<br/>PORT 8080"]
    HC["check GET /api/health every 15 s"]
  end

  subgraph RT["Runtime, inside the Node process"]
    MWS["middleware.ts, first request<br/>ensureSchedulerStarted"]
    TICK["scheduler.ts<br/>recoverInterruptedRuns, tick and setInterval 60 s"]
    QE["runSchedulerTick, enqueueRun<br/>trigger schedule (queue.ts)"]
    GEN["pipeline.ts, runGeneration"]
    OFF["DISABLE_SCHEDULER=1 or VITEST<br/>does not start"]
  end

  PR --> CI
  PB --> CI
  PR --> PRR
  CI -->|"Typecheck and tests"| RS
  PRR -->|"Mermaid diagram in description"| RS
  PR --> CR
  CR -->|"Claude review status per commit<br/>and review threads"| RS
  RS -->|"merge"| PM
  PM --> DEP
  DEP -->|"uses (workflow_call)"| CI
  DEP -->|"flyctl deploy (remote build)"| FT
  MAN -.-> FT
  FT -->|"build dockerfile"| DK
  DK -->|"ENTRYPOINT"| EP
  EP -->|"exec setpriv"| CMD
  FT --> HC
  HC -->|"GET /api/health"| CMD
  CMD -->|"first request"| MWS
  MWS --> TICK
  MWS -.->|"no-op if"| OFF
  TICK --> QE
  QE -->|"queue"| GEN
```

`main` only accepts merges of PRs that pass both checks and have no open review conversations (rules in the README, under *Pull requests*). Each merge into `main` reuses `ci.yml`, and only if it passes does it run `flyctl deploy`, which builds the `Dockerfile` remotely. `fly.toml` keeps one machine always on, with the volume at `/data`. The scheduler is not a separate process: it starts with the first request that goes through the middleware (usually the health check itself).

### Claude PR review

`claude-review.yml` reviews every PR targeting `main` when it is opened, and reviews it again each time the `claude-review` label is added after a round of fixes. Claude only reads and returns a verdict in JSON. It runs on `claude-opus-5-5` at high effort (`--model` and `--effort` in `claude_args`): on the default model, CI reviews took 4 to 8 turns and skipped parts of large diffs. Everything written to GitHub is done by `apply.mjs`, always the copy from `main`, which validates the verdict before publishing it.

```mermaid
sequenceDiagram
  autonumber
  actor A as Author or agent
  participant GH as GitHub, the PR
  participant P as job pending
  participant V as job verify<br/>read-only token
  participant C as Claude<br/>Read, Grep, Glob
  participant AP as job apply<br/>code from main, write token

  A->>GH: opens the PR, or adds the claude-review label
  GH->>P: pull_request
  P->>GH: Claude review status set to pending
  GH->>V: pull_request
  V->>GH: collect.mjs from main reads threads, diffs and description
  V->>C: prompt.md from main, with .review-context/ and its diff chunks
  C-->>V: verdict JSON, with files_reviewed
  V->>AP: verdict and review_files, as job outputs
  AP->>GH: re-reads the threads and the changed files
  AP->>AP: checks that every file of review_files is in files_reviewed
  AP->>GH: replies in the threads and resolves the ones it verifies
  AP->>GH: inline findings and summary, with the head marker only when every file was read
  AP->>GH: status of the reviewed commit, success or failure
  AP->>GH: removes the claude-review label
  A->>GH: push with fixes
  GH->>P: synchronize
  P->>GH: pending status on the new commit
  A->>GH: adds the label again and the re-review starts
```

What `apply.mjs` does with each thread verdict:

| Claude verdict | Check | Result |
|---|---|---|
| `fixed` or `obsolete` | The file changed since the comment's commit (GitHub compare) | Replies and resolves the thread |
| `fixed` or `obsolete` | The file did not change, or it cannot be checked | Replies and leaves it open for you to resolve |
| `dismissed` | None: it is never resolved on its own | Replies and leaves it open for you to resolve |
| `not_fixed`, or no verdict | — | Replies and counts as pending |

**Chunks and coverage.** `collect.mjs` splits the since diff into one section per file, and each section into chunks of at most 40,000 characters in `.review-context/diff/`, with an `index.json` that lists every file. Lockfiles (`package-lock.json`, `*.lock`, `pnpm-lock.yaml`), generated files (`.astro/`, `dist/`, `*.min.js`, `*.map`) and binary diffs are listed as `skipped` and have no chunks. The model reads every chunk of every other file to the end (through parallel subagents when there are more than about 8 chunks) and lists in `files_reviewed` the paths it read in full. `apply.mjs` compares that list with the files the review had to read (`REVIEW_FILES`): each file missing from it is listed under *Not reviewed* and blocks the status, whose description counts them. A review that left files unread gets no `head=` marker in its summary, so the retry reads the whole range again. A PR with more than 500 changed files blocks as well, since the review lists only the first 500. If the list of files is missing or invalid, the coverage check is skipped and the summary says so.

The `Claude review` status of the reviewed commit ends as **success** if there are no pending items, new findings or unread files, and as **failure** if there are. A push puts it back to pending until the next re-review. The threads left open for you are blocked by the ruleset's resolved-conversations rule.

Defenses against prompt injection: Claude has no Bash, no write access, no network and no access to `.git/` or `/proc`, and the token it sees is read-only. The prompt, the scripts and the rules (`AGENTS.md`) come from `main`, so a PR does not change the rules by which it is judged. Only replies from collaborators reach the model. Before publishing, all model text is trimmed, credentials and mentions are removed, and `<!--` is neutralized so it cannot forge the markers. Findings are only published on files that the PR changes.

## 4. Authentication and sessions

### Middleware decision

```mermaid
flowchart TD
    REQ["onRequest<br/>ensureSchedulerStarted()"]
    MODE{"getAuthMode(process.env)<br/>auth0, google, basic or none"}
    MISC{"isMisconfiguredProduction()<br/>production (build or NODE_ENV) and mode none"}
    HEALTH{"Route /api/health?"}
    R503["503 text/plain<br/>Service unavailable"]
    BASIC{"checkAuth: no APP_PASSWORD<br/>or valid Basic credentials?"}
    R401B["401 with WWW-Authenticate Basic"]
    NEXT["next(): the route runs"]
    SESS["authorizeSession"]
    COOKIE{"Is there a germar_session cookie?"}
    VAL{"validateSession(getDb(), token, now)<br/>format, sha256 in auth_sessions, not expired"}
    POL{"accessDenial(user, process.env)<br/>still allowed, and the owner has a matching OWNER_SUB"}
    DEL["cookies.delete germar_session<br/>a refused session row is deleted too"]
    LOC["resolveUserIdForEmail(email)<br/>locals.user with userId and isOwner<br/>Set-Cookie if session.renewed"]
    PUB{"isPublicPath(pathname)?"}
    API{"isApiPath(pathname)?"}
    R401J["401 JSON<br/>error Unauthorized"]
    R302["302 Location /login?next=..."]
    UID["requestUser(locals)<br/>no locals.user: anonymous in auth0 and google, owner in basic and none"]
    SECH["withSecurityHeaders<br/>on every response"]

    REQ --> MODE
    MODE -->|"auth0 or google"| SESS
    MODE -->|"basic or none"| MISC
    MISC -->|"yes"| HEALTH
    MISC -->|"no"| BASIC
    HEALTH -->|"yes"| NEXT
    HEALTH -->|"no"| R503
    BASIC -->|"no"| R401B
    BASIC -->|"yes"| NEXT
    NEXT --> UID
    SESS --> COOKIE
    COOKIE -->|"no"| PUB
    COOKIE -->|"yes"| VAL
    VAL -->|"valid"| POL
    POL -->|"allowed"| LOC
    POL -->|"refused"| DEL
    VAL -->|"invalid or expired"| DEL
    DEL --> PUB
    LOC --> NEXT
    PUB -->|"yes"| NEXT
    PUB -->|"no"| API
    API -->|"yes"| R401J
    API -->|"no"| R302
    UID --> SECH
    R503 --> SECH
    R401B --> SECH
    R401J --> SECH
    R302 --> SECH
```

The mode comes from `getAuthMode`, in priority order: Auth0, Google, HTTP Basic (`APP_PASSWORD`) and none. With Auth0 or Google the `germar_session` cookie is validated against `auth_sessions` (only the sha256 of the token is stored). A session is valid only while the access policy still admits its account (`accessDenial` in `src/lib/auth/config.ts`, checked on every request): removing an email from `ALLOWED_EMAILS` ends its session on the next request. In production with no access configured, everything answers 503 except `/api/health`: it fails closed. Production means the build (`import.meta.env.PROD`) or `NODE_ENV=production`, so a missing runtime variable does not downgrade it.

### Auth0 login and logout

```mermaid
sequenceDiagram
    participant N as Browser
    participant L as Login page
    participant S as Auth0 start route
    participant A as Auth0 tenant
    participant C as Auth0 callback route
    participant D as SQLite auth_sessions
    participant O as Auth logout route

    N->>L: GET /login
    Note over L: Entrar (sign in) leads to /auth/auth0. Crear cuenta (sign up) only with ALLOW_PUBLIC_SIGNUP=1 (mode=signup)
    L-->>N: landing page HTML
    N->>S: GET /auth/auth0?next=/route
    alt Mode is not auth0
        S-->>N: 404, nothing is set
    else Full settings
        Note over S: random state and code_verifier, PKCE S256 with arctic
        S-->>N: Set-Cookie auth0_oauth_state, auth0_code_verifier and auth_next (10 min)
        S-->>N: 302 https://DOMAIN/authorize
    end
    N->>A: GET /authorize (Universal Login)
    A-->>N: 302 APP_URL/auth/auth0/callback with code and state
    N->>C: GET /auth/auth0/callback with cookies
    Note over C: Mode is checked first: 404 unless auth0 is the active mode
    Note over C: Reads and deletes the OAuth cookies before validating
    alt state does not match or the verifier is missing
        C-->>N: 302 /login?error=state
    else The code parameter is missing
        C-->>N: 302 /login?error=exchange
    else Code exchange
        C->>A: POST /oauth/token with code and code_verifier
        A-->>C: tokens with id_token
        Note over C: Validates iss, aud or azp, exp, sub and email of the id_token
        alt Exchange or claims invalid
            C-->>N: 302 /login?error=exchange
        else email_verified is not true
            C-->>N: 302 /login?error=unverified
        else Refused by the access policy
            C-->>N: 302 /login?error=not_allowed
        else Owner email with another sub while OWNER_SUB is set
            C-->>N: 302 /login?error=owner_mismatch
        else Allowed
            C->>D: invalidateSession of the previous cookie and createSession
            Note over D: id = sha256 of the token, email, name, picture, sub, expires_at = now + 30 days
            C-->>N: Set-Cookie germar_session (HttpOnly, SameSite=Lax, 30 days)
            C-->>N: 302 to the sanitized next or /
        end
    end
    N->>O: POST /auth/logout
    O->>D: invalidateSession
    O-->>N: Deletes the germar_session cookie
    alt auth0 mode with APP_URL
        O-->>N: 302 https://DOMAIN/v2/logout with returnTo=APP_URL/login
        N->>A: GET /v2/logout
        A-->>N: 302 APP_URL/login
    else Any other case
        O-->>N: 302 /login
    end
```

It is OAuth 2.0 with state and PKCE S256 (the `arctic` library), for Auth0 and for Google alike. Both use the same access policy (`accessDenial`): an email gets in if it is the owner's, if it is in `ALLOWED_EMAILS`, or if `ALLOW_PUBLIC_SIGNUP=1`. With `OWNER_SUB` set, the owner's email counts only together with that subject (`owner_mismatch` otherwise). Both callbacks refuse an email the identity provider has not verified (`email_verified` must be `true`). `/auth/auth0*` answers 404 outside auth0 mode, and `/auth/google*` outside google mode. The ID token is not verified by signature: it arrives from the token endpoint over direct TLS (OIDC 3.1.3.7). The session lasts 30 days and renews itself when fewer than 15 are left. The `userId` is not stored in the session: it is computed on every request, and the policy is checked on every request too.

## 5. Per-user isolation

```mermaid
flowchart LR
    COOKIE["germar_session cookie"] --> ASDB["auth_sessions<br/>no user_id: email, name, picture"]
    ASDB --> RUID["resolveUserIdForEmail(email)<br/>on every request"]
    RUID --> OWN{"email is the owner (OWNER_EMAIL or first ALLOWED_EMAILS)<br/>and sub matches OWNER_SUB when it is set"}
    OWN -->|"yes"| DEF["userId = default<br/>root feed and earlier data"]
    OWN -->|"no"| EML["userId = email in lowercase"]
    DEF --> LOC["locals.user.userId and isOwner"]
    EML --> LOC
    LOC --> REQU["requestUser(locals)<br/>in pages and API"]
    NOSESS["no session, auth0 or google<br/>anonymous: owns no data"] --> REQU
    REQU --> FEEDU{"getUserOutputDir(userId)"}
    FEEDU -->|"default"| ROOT["FEED_OUTPUT_DIR root"]
    FEEDU -->|"other user"| SUB["FEED_OUTPUT_DIR/.users/hash<br/>sha256 of the userId, 24 hex"]
    REQU --> DBT["Tables with user_id<br/>vocabulary, practice_log, provider_credentials,<br/>app_settings, generation_topics, generation_runs, ai_usage"]
    REQU --> KEYS{"getProviderApiKey(providerId, userId)"}
    KEYS -->|"default"| ENVK["DB, then environment variable"]
    KEYS -->|"other user"| DBK["the user's DB only"]
    REQU -->|"generation and translation"| QUOTA["Feed disk quota<br/>MAX_USER_FEED_MB, 250 MB by default"]
    SCHED["runSchedulerTick (no request)<br/>listTopicUserIds: users with active topics"] --> QUEUEU["enqueueRun(topicId, userId)"]
```

Everything revolves around the `userId`. The owner is `'default'`: it keeps the feed root, the data from before multi-user mode and the environment-variable fallback for keys. Every other user is their email in lowercase, with their own subdirectory in the feed, only their own keys (SearXNG and the Tavily key from the environment belong only to the owner) and a disk quota. The scheduler does not depend on any request: it walks through the users with active topics and enqueues by `userId`.

## 6. Session generation

### End-to-end pipeline

```mermaid
flowchart TD
    subgraph DISPARO ["Trigger"]
        A["scheduler.ts runSchedulerTick<br/>every 60 s, per user"]
        B["POST /api/generation/topics/:id/run<br/>Generar ahora button"]
        AUD["POST /api/sessions/:date/:topic/regenerate-audio<br/>Regenerar audio button"]
        CANC["POST /api/generation/runs/:id/cancel"]
    end
    C["queue.ts enqueueRun, enqueueAudioRun and runJob<br/>run running with step NULL (queued)"]
    CAP["429 over the caps<br/>3 queued or running per user, 10 manual runs and audio regenerations a day"]
    subgraph INV ["Research (research.ts)"]
        E{"Google Search?<br/>google mode, or auto with a Google key and (Google model or no Tavily)"}
        F["researchWithGoogle<br/>Google Search and URL Context"]
        G["researchTopic: generateText loop<br/>with tools, up to 8 steps, at most 6 searches and 8 reads"]
        H["searchNews: Tavily"]
        I["searchNews: SearXNG"]
        J["searchNews: Bing News RSS"]
        K["searchNews: Google News RSS"]
        L["readArticle: only URLs that searchNews returned<br/>at most 3 at once, 60,000 characters in all<br/>Tavily Extract first"]
        M["fetchArticle<br/>direct download with SSRF guard"]
    end
    N["writer.ts<br/>base text in ES or EN and DE translation in validated JSON, max 2 attempts"]
    O["speech.ts splitIntoParts and tts.ts synthesizePart<br/>parts of 2,000 to 2,500 characters, at most 8 parts"]
    P{"align.ts alignSentences<br/>confidence OK?"}
    Q["Retry the whole part<br/>and if it still does not line up, one request per sentence"]
    R["encodeMp3 with ffmpeg 48k and buildCues<br/>writes .tmp-runId-... to the feed"]
    S["feedFiles.ts commitFiles<br/>renames into the feed, .md last"]
    T["generation_runs: status success<br/>step done and session_topic"]
    U["generation_runs: status error<br/>short message, temp files deleted"]
    A -->|"enqueues due topics, skipped at the queue cap"| C
    B -->|"manual trigger, 409 if a run for the topic already exists"| C
    B -->|"over the caps"| CAP
    AUD -->|"audio run with no topic, 409 if one is queued for that session"| C
    AUD -->|"over the caps"| CAP
    CANC -->|"cancelRun, 409 if already finished"| C
    C -->|"runGeneration, step research"| E
    C -->|"fails before research: validation, voice key, quota"| U
    E -->|"yes"| F
    E -->|"no"| G
    F -->|"fails in auto"| G
    F -->|"fails in google mode"| U
    F -->|"notes and sources"| N
    G -->|"query"| H
    H -->|"no results or error"| I
    I -->|"no results or error"| J
    J -->|"no results or error"| K
    H & I & J & K -->|"results"| G
    G -->|"readArticle"| L
    L -->|"no Tavily key, no text or error"| M
    L & M -->|"text"| G
    G -->|"no readings"| U
    G -->|"notes and sources"| N
    N -->|"invalid after 2 attempts"| U
    N -->|"DE text and grammar"| O
    O -->|"TTS error or no key"| U
    O -->|"audio and samples"| P
    P -->|"yes"| R
    P -->|"no"| Q
    Q -->|"aligned audio"| R
    R -->|"next part"| O
    R -->|"all parts"| S
    S -->|"commit OK"| T
    S -->|"rename error, rollback"| U
    C -->|"deadline 20 min or cancel aborts the signal"| U
```

Three triggers feed the queue. The scheduler tick and the *Generar ahora* button converge on `enqueueRun`, and the *Regenerar audio* action of a session converges on `enqueueAudioRun`, which stores a run with trigger `audio` and no topic, so it never covers a topic for the scheduler. Both create the row in `generation_runs` and process it in a queue that runs one run at a time, picking the next run fairly (the owner first, then turns between users). The per-user caps are checked before the row is created, and the cancel route and the 20-minute deadline both abort a run through its signal. Research uses Google Search only in the cases the decision diamond sends there; otherwise the model searches and reads using tools, and the search falls back through Tavily → SearXNG → Bing News RSS → Google News RSS. A search or read failure is not fatal, but if no source gets read, the run fails. Audio is encoded as MP3 even though the file is named `.ogg`: that is the feed contract (`tts.ts`). Nothing is published until `commitFiles`, which renames the temp files, with the `.md` ones last, and rolls back if anything fails.

### One run, step by step

```mermaid
sequenceDiagram
    participant Sched as Scheduler
    participant Api as API run
    participant Queue as queue
    participant Pipe as pipeline
    participant Res as research
    participant LLM as LLM getModel
    participant Ext as Tavily SearXNG RSS
    participant TTS as tts
    participant TTSAPI as OpenRouter or Gemini
    participant Align as align
    participant Feed as feed dir
    participant DB as SQLite

    Note over Sched,DB: The middleware calls ensureSchedulerStarted on the first request
    Sched->>DB: recoverInterruptedRuns moves running to error
    Sched->>Sched: runSchedulerTick now, then every 60 s
    Sched->>Queue: enqueueRun trigger schedule for each due topic
    Api->>Queue: enqueueRun trigger manual
    Api->>Queue: enqueueAudioRun trigger audio, no topic
    Note over Queue: Caps checked first, 3 per user and 10 manual a day, else 429
    Queue->>DB: createRun INSERT status running, step NULL
    Note over Queue: One run at a time, in-memory queue with a fair pick between users
    Queue->>Pipe: runGeneration
    Note over Queue: Deadline of 20 min from the start, then the signal is aborted
    Pipe->>Pipe: validateInput, requireTtsKey, enforceUserDiskQuota
    Pipe->>DB: onStep research
    Pipe->>Res: researchTopic
    alt Google Search applies and succeeds
        Res->>Ext: Google Search with URL Context
    else standard mode, or Google failed in auto
        loop up to 8 steps
            Note over Res: readArticle only takes URLs of this run's searchNews results, at most 6 searches, 8 reads and 3 at once
            Res->>LLM: generateText with searchNews and readArticle tools
            LLM->>Res: tool call searchNews
            Res->>Ext: Tavily, then SearXNG, then Bing RSS, then Google News RSS
            LLM->>Res: tool call readArticle
            Res->>Ext: Tavily Extract, or fetchArticle with SSRF guard
        end
    end
    Res-->>Pipe: notes and sources, or error if nothing was read
    Pipe->>DB: onStep write
    Pipe->>LLM: writer generateText in JSON, max 2 attempts
    Pipe->>DB: onStep translate
    Pipe->>LLM: translateToGerman in JSON with grammar, max 2 attempts
    Pipe->>DB: onStep files
    Pipe->>Feed: writes .tmp-runId-... for the .md files
    Pipe->>DB: onStep audio
    Note over Pipe: more than 8 parts fails the run before the first TTS request
    loop for each part
        Pipe->>TTS: synthesizePart
        TTS->>TTSAPI: requestPcm for the whole part, backoff on 429
        TTSAPI-->>TTS: PCM 24 kHz mono
        TTS->>Align: alignSentences
        Align-->>TTS: confidence, sentence starts, end of speech
        opt the alignment does not line up
            TTS->>TTSAPI: retry the whole part, or one request per sentence with 350 ms of silence
        end
        TTS->>TTS: encodeMp3 with ffmpeg 48k
        TTS->>Feed: writes .tmp-runId-partN.ogg and .cues.json
        Pipe->>DB: appendRunLog
    end
    Pipe->>Feed: commitFiles renames, .md last
    Pipe->>DB: onStep done
    Queue->>DB: finishRun status success and session_topic
    alt any step fails
        Pipe->>Feed: removeTempFiles deletes .tmp-runId-...
        Queue->>DB: finishRun status error with short message
    else the deadline or a user cancel aborts the signal
        Pipe->>Feed: removeTempFiles deletes .tmp-runId-...
        Queue->>DB: finishRun status error with the deadline message or Cancelado
    end
    opt a user cancels a queued or running run
        Api->>Queue: cancelRun from POST runs id cancel
        Queue->>DB: a queued run ends at once with Cancelado
    end
```

### Run states

```mermaid
stateDiagram-v2
    state "success (step done)" as success
    state "error (failure message)" as error
    state "error (Interrumpido, server restart)" as interrumpido
    state "error (Cancelado, user cancel)" as cancelado
    state "error (Tiempo máximo superado, 20 min)" as tiempo_agotado
    [*] --> running : createRun
    state running {
        state "queued (step NULL)" as en_cola
        [*] --> en_cola
        en_cola --> research : runGeneration
        research --> write
        write --> translate
        translate --> files
        files --> audio
        audio --> done
    }
    running --> success : finishRun success
    running --> error : failure in a step
    running --> interrumpido : recoverInterruptedRuns on startup
    running --> cancelado : user cancel, queued or running
    running --> tiempo_agotado : deadline MAX_RUN_MS
    success --> [*]
    error --> [*]
    interrumpido --> [*]
    cancelado --> [*]
    tiempo_agotado --> [*]
```

The DB has only three `status` values (`running`, `success` and `error`, with a CHECK on `generation_runs`) plus the `step` column. There is no separate "queued" state: a queued run is `running` with `step` NULL, and the queue lives in memory. A server restart leaves half-finished runs as `error` with the message *Interrumpido (reinicio del servidor)* (Interrupted, server restart). A user cancel ends a run as `error` with *Cancelado*, and the 20-minute deadline ends it as `error` with *Tiempo máximo superado (20 min)*; the pipeline removes its temp files on either abort, and the queue records the end once the runner settles. A scheduled run that fails with an ordinary error is not retried that day: `getScheduledTopicIds` counts `schedule` runs in any state except an interrupted one, and so do the manual runs from that day that finished successfully or are still running, so *Generar ahora* suppresses that day's scheduled run. An interrupted scheduled run (a restart or a deploy) is retried once: only its second interruption on the same session day counts the topic as covered (`MAX_INTERRUPTED_SCHEDULED_RUNS_PER_DAY`), so a run that itself crashes the VM does not loop.

## 7. Data

### Database schema (`user_version` 9)

```mermaid
erDiagram
    vocabulary {
        TEXT id PK "uuid v4"
        TEXT user_id "default or email"
        TEXT word
        TEXT translation "nullable"
        TEXT context "nullable"
        TEXT ai_note "nullable"
        TEXT session_date "feed session, no FK"
        TEXT session_topic "feed session, no FK"
        TEXT language "default de"
        INTEGER created_at "epoch ms"
        REAL ease_factor "SM-2, default 2.5"
        INTEGER interval_days
        INTEGER repetitions
        INTEGER due_at "epoch ms, nullable"
        INTEGER last_reviewed "epoch ms, nullable"
        TEXT cloze_sentence "nullable"
    }
    practice_log {
        TEXT user_id PK
        TEXT day PK "YYYY-MM-DD, local time"
        INTEGER words_added
        INTEGER reviews
        INTEGER first_at "epoch ms"
        INTEGER last_at "epoch ms"
    }
    auth_sessions {
        TEXT id PK "sha256 of the cookie token"
        TEXT email
        TEXT name "nullable"
        TEXT picture "nullable"
        TEXT sub "nullable, identity-provider subject (v7)"
        INTEGER created_at "epoch ms"
        INTEGER expires_at "epoch ms"
    }
    provider_credentials {
        TEXT user_id PK
        TEXT provider_id PK
        TEXT api_key_enc "AES-256-GCM"
        TEXT key_hint "last 4 characters"
        INTEGER created_at "epoch ms"
        INTEGER updated_at "epoch ms"
    }
    app_settings {
        TEXT user_id PK
        TEXT key PK "generation or preferences"
        TEXT value "JSON"
    }
    generation_topics {
        TEXT id PK "uuid v4"
        TEXT user_id UK "UNIQUE with slug"
        TEXT name
        TEXT slug UK "fixed after creation"
        TEXT instructions
        TEXT days "JSON array"
        INTEGER enabled
        INTEGER created_at "epoch ms"
        INTEGER updated_at "epoch ms"
    }
    generation_runs {
        TEXT id PK "uuid v4"
        TEXT user_id
        TEXT topic_id "nullable, logical reference"
        TEXT topic_name "survives topic deletion"
        TEXT trigger "schedule, manual or audio"
        TEXT status "running, success or error"
        TEXT step "nullable"
        TEXT session_date "nullable"
        TEXT session_topic "nullable"
        TEXT error "nullable"
        TEXT log
        INTEGER started_at "epoch ms"
        INTEGER finished_at "nullable"
    }
    ai_usage {
        TEXT user_id PK
        TEXT bucket PK "chat, comprehension, translate, voice-preview, provider-check or realign"
        TEXT day PK "YYYY-MM-DD, UTC"
        INTEGER count "calls counted that day"
    }
    generation_topics |o..o{ generation_runs : "topic_id, no FK"
```

Eight tables in `DATA_DIR/vocab.db`, with no declared `FOREIGN KEY`. The only relationship is logical: `generation_runs.topic_id` points to `generation_topics.id`, and `deleteTopic` sets it to NULL before deleting the topic. There is no users table: `user_id` (`'default'` or the email) is the isolation key of seven tables, and `auth_sessions` does not have it. `vocabulary.session_date` and `session_topic` point to feed files, not rows, so deleting a session from `/admin` leaves those references dangling. A partial unique index prevents two scheduled runs of the same topic on the same day, except that an interrupted one does not count, so its retry can be inserted (v8). `ai_usage` counts the AI calls per user, bucket and UTC day for the per-user limit (`src/lib/rateLimit.ts`); its rows older than seven days are deleted, at most once an hour.

### Migrations

```mermaid
flowchart TD
    A["getDb(): singleton per process"] --> B["openDatabase(DATA_DIR/vocab.db)"]
    B --> D["busy_timeout 5000 ms and journal_mode WAL<br/>(not in :memory:)"]
    D --> E["SCHEMA_SQL and APP_TABLES_SQL<br/>CREATE TABLE IF NOT EXISTS, final shape"]
    E --> G["runMigrations: reads PRAGMA user_version"]
    G --> H{"less than 1?"}
    H -->|"yes"| H1["v1: SRS columns in vocabulary"]
    H -->|"no"| I{"less than 2?"}
    H1 --> I
    I -->|"yes"| I1["v2: cloze_sentence"]
    I -->|"no"| J{"less than 3?"}
    I1 --> J
    J -->|"yes"| J1["v3: practice_log"]
    J -->|"no"| K{"less than 5?"}
    J1 --> K
    K -->|"yes"| K1["v5 migrateToV5, in a transaction<br/>user_id in all user tables, earlier data as default"]
    K -->|"no"| N{"less than 6?"}
    K1 --> N
    N -->|"yes"| N1["v6 ai_usage, CREATE TABLE IF NOT EXISTS"]
    N -->|"no"| O{"less than 7?"}
    N1 --> O
    O -->|"yes"| O1["v7 auth_sessions.sub, ADD COLUMN when hasColumn is false"]
    O -->|"no"| P{"less than 8?"}
    O1 --> P
    P -->|"yes"| P1["v8 DROP INDEX idx_generation_runs_scheduled_once"]
    P -->|"no"| Q{"less than 9?"}
    P1 --> Q
    Q -->|"yes"| Q1["v9 rebuild generation_runs with the audio trigger, if its CHECK lacks it"]
    Q -->|"no"| L["PRAGMA user_version = 9"]
    Q1 --> L
    L --> M["Indexes, including the user_id ones<br/>and the partial unique index for scheduled runs (v8 form)"]
```

The version lives in the SQLite file header (`PRAGMA user_version`). Tables are created first in their final shape, and then the missing blocks are applied according to the version. There is no v4 block: v4 only created the app's tables, and today `APP_TABLES_SQL` does that on every open. Indexes come last because the `user_id` ones need the column that v5 adds. `migrateToV5` checks each step with `hasColumn`, so re-running it after an interruption does not alter data. v6 only creates `ai_usage` with `CREATE TABLE IF NOT EXISTS`, as v3 did for `practice_log`, so it is additive and running it again changes nothing. v7 adds `auth_sessions.sub` (nullable) with an `ALTER TABLE ... ADD COLUMN` guarded by `hasColumn`: `APP_TABLES_SQL` already creates the column for new databases, so the guard applies it once to legacy ones. v8 drops the `idx_generation_runs_scheduled_once` index, which covered every scheduled run; `APP_INDEX_SQL` creates it again, this time leaving out the interrupted runs, so their retry can be inserted.

### The feed on disk

```mermaid
flowchart LR
    subgraph ESC["Writers"]
        W1["generator/pipeline.ts with feedFiles.ts"]
        W2["api/sessions/[date]/[topic]/translate.ts<br/>translation of the missing base text"]
        W3["lib/feedAdmin.ts<br/>deletion from /admin"]
        W4["api/sessions/[date]/[topic]/realign.ts<br/>re-aligned .cues.json"]
    end
    DIR["FEED_OUTPUT_DIR (owner)<br/>date-topic-es.md or -en.md (base text)<br/>date-topic-de.md (German)<br/>date-topic-research.md<br/>date-topic-partN.ogg (MP3 with .ogg extension)<br/>date-topic-partN.cues.json (alignment)<br/>.last-session.json<br/>.users/hash24/ (feed of each other user)"]
    W1 -->|"temp .tmp-runId-, then rename"| DIR
    W2 -->|"temp .tmp-translate-, then rename"| DIR
    W3 -->|"unlinkSync, never .last-session.json"| DIR
    W4 -->|"temp .tmp-realign-, then rename"| DIR
    subgraph LEC["Reader: lib/sessions.ts"]
        R1["scanSessions: readdir and fingerprint<br/>of name, mtime and size"]
        R2{"same fingerprint as the cache?"}
        R4["buildSessions: groups by date-topic<br/>parts in order, titles from .last-session.json"]
        R6["Session: textFiles, researchFile,<br/>audioFiles, availableBaseLanguages"]
        R1 --> R2
        R2 -->|"yes"| R6
        R2 -->|"no"| R4
        R4 --> R6
    end
    DIR --> R1
    subgraph CON["Consumers"]
        C1["index.astro and comprehension.astro<br/>session list"]
        C2["session/[date]/[topic].astro and api/chat.ts<br/>loadSession reads the .md files"]
        C4["api/audio/[date]/[topic]/[part].ts<br/>audio stream"]
        C5["cues and comprehension API<br/>loadAudioCues"]
        C6["admin.astro and api/admin/feed.ts<br/>analyzeFeed"]
    end
    R6 --> C1
    R6 --> C2
    DIR -->|"partN.ogg"| C4
    DIR -->|"partN.cues.json"| C5
    DIR -->|"all files"| C6
```

The feed is a flat directory with no index: a session is the pair `date-topic`, and each file is told apart by its suffix (`-es`, `-en`, `-de`, `-research`, `-partN`). `scanSessions` regroups the names and caches them in memory by fingerprint, so a cache hit reads no content. The `.cues.json` files are not part of the grouping: they are read on demand. Four modules write to the feed: the generator, the on-demand translation, the re-alignment of the cues and the deletion from `/admin`. The first three write temp files and rename them at the end. Every user other than the owner has their feed in `.users/<sha256-24>`, which the root listing ignores.

### Who touches each table

| Table | Writes | Reads | Used by |
|---|---|---|---|
| `vocabulary` | `lib/vocabulary.ts` | `lib/vocabulary.ts`, `lib/stats.ts` | `api/vocabulary/*`, `api/stats.ts`, `vocab.astro`, `practice.astro`, `index.astro`, `Layout.astro` (due counter) |
| `practice_log` | `lib/stats.ts` `recordActivity`, called when a word is added or reviewed | `lib/stats.ts` `getStats` | `api/stats.ts`, `practice.astro` |
| `auth_sessions` | `lib/auth/sessions.ts` | `lib/auth/sessions.ts` `validateSession` | `middleware.ts`, Auth0 and Google callbacks, `auth/logout.ts` |
| `provider_credentials` | `lib/providerCredentials.ts` | `lib/providerCredentials.ts`, via `lib/providers.ts` and `generator/research.ts` | `api/settings/providers/*`, `api/chat.ts`, generation and comprehension |
| `app_settings` | `lib/generator/settings.ts` (key `generation`), `lib/preferences.ts` (key `preferences`) | the same | `api/generation/settings.ts`, `api/preferences.ts`, the queue and the scheduler, pages that use the language |
| `generation_topics` | `lib/generator/topics.ts` | `lib/generator/topics.ts` | `api/generation/topics/*`, scheduler, queue |
| `generation_runs` | `lib/generator/runs.ts`; `topics.ts` sets `topic_id` to NULL on delete | `lib/generator/runs.ts` | `api/generation/runs/index.ts`, `api/generation/runs/[id]/cancel.ts`, `api/generation/topics/[id]/run.ts`, `api/sessions/[date]/[topic]/regenerate-audio.ts`, queue, scheduler |
| `ai_usage` | `lib/rateLimit.ts` `consumeAiQuota`, a check and an increment in one transaction; rows older than seven days are purged | `lib/rateLimit.ts` | `api/chat.ts`, `api/comprehension/*`, `api/sessions/[date]/[topic]/translate.ts`, `api/sessions/[date]/[topic]/realign.ts`, `api/generation/voice-preview.ts`, `api/settings/providers/[providerId]/test.ts` |

## 8. Data flows

Data flow diagrams (DFD): which data travels, from where to where, how it is transformed and where it is stored. All of them use the same notation:

```mermaid
flowchart LR
  E["External entity<br/>(person or service)"] -->|"data that travels"| P(["N · Process"])
  P -->|"data that is stored"| D[("Store<br/>table, file or browser")]
  P -->|"data → external"| X["Third-party service"]
```

### Context (level 0)

The whole app as a single process, with every service it exchanges data with. SQLite and the feed live on the Fly volume, inside the process.

```mermaid
flowchart LR
  U["User (browser)"]
  P0(["German Tutor"])
  IDP["Auth0 or Google (OIDC)"]
  CHAT["Chat providers from providers.config.json<br/>opencode-go, openrouter, google, kimi, deepseek, glm, lmstudio"]
  ORT["OpenRouter audio/speech<br/>Gemini TTS"]
  GEM["Direct Gemini API<br/>TTS and Google Search"]
  TAV["Tavily<br/>search and extract"]
  NEWS["SearXNG, Bing News RSS and Google News RSS"]
  WEB["Article websites"]
  LOGS["Fly.io logs (stdout)"]

  U -->|"forms, chat messages, API keys, topics, settings"| P0
  P0 -->|"HTML, JSON, audio, cues, germar_session and germar_lang cookies"| U
  U -.->|"credentials, only on the provider's website"| IDP
  P0 -->|"code, code_verifier, client credentials"| IDP
  IDP -->|"id_token: email, email_verified, name, picture"| P0
  P0 -->|"prompts: session text, notes, history; key in header"| CHAT
  CHAT -->|"streamed or JSON response, model list"| P0
  P0 -->|"German text per part, voice, model, key"| ORT
  ORT -->|"PCM 24 kHz mono"| P0
  P0 -->|"research prompt, text for TTS, key"| GEM
  GEM -->|"notes, sources, base64 audio"| P0
  P0 -->|"query, date range, URL to extract, key"| TAV
  TAV -->|"results and extracted text"| P0
  P0 -->|"query and language"| NEWS
  NEWS -->|"title, link, date, description"| P0
  P0 -->|"GET of the URL the model chooses"| WEB
  WEB -->|"HTML, max 2 MB"| P0
  P0 -->|"console lines: error name, message and status only"| LOGS
```

Keys never go back to the browser or travel in a URL, and the email does not reach any AI provider or search engine. Each user is billed through the key they saved; environment variables only cover the owner. Logs are reduced before they are written: every server log goes through `src/lib/logSafe.ts` (`logError`), which keeps the error name, the first line of its message (redacted and cut to 300 characters), the HTTP status and the name of its cause. AI SDK errors include the request body (the prompt, with the session text or the chat history) and the URL; neither reaches the console. Run logs (`generation_runs`) are redacted and capped the same way.

### Reader → vocabulary

```mermaid
flowchart LR
    U["User"]
    P1(["1 · Select text<br/>BilingualReader"])
    P2(["2 · Popover: Guardar (save), Traducir (translate) or Gramática (grammar)<br/>SelectionPopover"])
    P3(["3 · Cloze sentence in the browser<br/>buildCloze, no AI"])
    P4(["4 · Translate or explain in the drawer<br/>tutor chat"])
    P5(["5 · Save the answer as ai_note<br/>StudyDrawer"])
    P6(["6 · POST /api/vocabulary<br/>validation and cap of 20,000 words"])
    P7(["7 · insertWord and recordActivity<br/>one transaction"])
    P8(["8 · PATCH /api/vocabulary/:id"])
    P9(["9 · Words from the session<br/>drawer and /vocab"])
    D1[("vocabulary")]
    D2[("practice_log")]
    AI["AI provider"]

    U -->|"selects text"| P1
    P1 -->|"text, language, position"| P2
    U -->|"chooses an action"| P2
    P2 -->|"Guardar (save): word and paragraph"| P3
    P3 -->|"word, language, cloze_sentence"| P6
    P2 -->|"Traducir (translate) or Gramática (grammar): text and instruction"| P4
    P4 -->|"instruction, text and history → external"| AI
    AI -->|"streamed response"| P4
    P4 -->|"response, not saved automatically"| U
    U -->|"presses Guardar (save) in the drawer"| P5
    P5 -->|"word and ai_note"| P6
    P6 -->|"validated fields"| P7
    P7 -->|"new row with default SRS"| D1
    P7 -->|"words_added + 1"| D2
    D1 -->|"words per session"| P9
    P9 -->|"list"| U
    U -->|"translation or context by hand"| P8
    P8 -->|"UPDATE translation, context"| D1
```

Saving from the popover (*Guardar*) does not call any AI: the cloze sentence is computed in the browser. Translating and explaining do call an AI, but through the chat, and the answer is only saved (in full, into `ai_note`) if the user presses *Guardar*. `translation` and `context` are never filled in automatically: only through the manual PATCH. That is why the ES→DE review mode, which filters by `translation`, stays empty unless the user types translations.

### Spaced repetition and statistics

```mermaid
flowchart LR
    U["User"]
    P1(["1 · User's due words<br/>getDueWords, SSR of /practice"])
    P2(["2 · Queue in the browser<br/>DE→ES, ES→DE or cloze"])
    P3(["3 · POST /api/vocabulary/:id with grade"])
    P4(["4 · SM-2<br/>applyReview in srs.ts"])
    P5(["5 · UPDATE and recordActivity<br/>one transaction"])
    P6(["6 · getStats<br/>streak, today, totals, 7 days"])
    D1[("vocabulary")]
    D2[("practice_log")]

    D1 -->|"due words with their SRS state"| P1
    P1 -->|"initialWords in the island's props"| P2
    P2 -->|"card"| U
    U -->|"again, hard, good or easy"| P3
    U -.->|"De nuevo (again): back to the end of the queue, memory only"| P2
    P3 -->|"id and grade"| P4
    D1 -->|"ease_factor, interval_days, repetitions"| P4
    P4 -->|"new SRS state"| P5
    P5 -->|"ease_factor, interval_days, repetitions, due_at, last_reviewed"| D1
    P5 -->|"reviews + 1"| D2
    D1 -->|"total and due"| P6
    D2 -->|"day, words_added, reviews"| P6
    P6 -->|"streak and counters"| U
```

Due words arrive already in the HTML of `/practice`, and the queue is shuffled and reordered only in memory. Each grade goes through `reviewWord`: SM-2 computes the new state, the row is updated and `practice_log` adds a review in the same transaction. The day in `practice_log` uses the server's time zone, not the user's. Nothing is sent to third parties.

### Tutor chat

```mermaid
flowchart LR
    U["User"]
    LS[("localStorage<br/>model and reasoning effort")]
    M[("Chat history<br/>browser memory")]
    P1(["1 · Build the request<br/>useChat"])
    P2(["2 · POST /api/chat<br/>sanitizeChatMessages: text only, limits"])
    F1[("feed: -de.md and reference -es.md or -en.md")]
    P3(["3 · buildSystemPrompt<br/>max. 6,000 characters per column"])
    D3[("provider_credentials")]
    P4(["4 · getModel<br/>user's or owner's key"])
    P5(["5 · streamText"])
    P4b(["4b · consumeAiQuota<br/>chat: 20 per minute, 400 per day"])
    D2[("ai_usage<br/>counts per user and UTC day")]
    AI["AI provider"]
    P6(["6 · Save answer as ai_note<br/>optional"])
    D1[("vocabulary")]

    U -->|"question or selected text"| P1
    LS -->|"providerId:modelId, reasoningEffort"| P1
    M -->|"full history"| P1
    P1 -->|"messages, model, session, base language"| P2
    P2 -->|"session date and topic"| P3
    F1 -->|"German text and reference"| P3
    P3 -->|"system prompt"| P5
    D3 -->|"key decrypted in memory"| P4
    P4 -->|"model"| P4b
    P4b -->|"counted"| D2
    P4b -->|"within the limit"| P5
    P4b -->|"over the limit: 429 with Retry-After"| U
    P2 -->|"messages"| P5
    P5 -->|"system prompt and history → external"| AI
    AI -->|"streamed tokens"| P5
    P5 -->|"response"| U
    P5 -.->|"response appended"| M
    U -->|"Guardar (save) on a response"| P6
    P6 -->|"ai_note"| D1
```

`/api/chat` writes no content: it reads the session text from the feed, rebuilds the system prompt on every turn and returns the response as a stream. Once the request is valid and the model is configured, it counts the call against the user's `chat` limit (20 per minute, 400 per UTC day): a refused call answers 429 with `Retry-After` and reaches no provider. The history lives only in the browser's memory; each turn resends it fitted to the caps (200 messages, 8,000 characters per user message, 200,000 in total), so the cost stops growing once they are reached. `sanitizeChatMessages` only lets user and assistant text through, removes the inline `<think>` reasoning, cuts or drops the older turns that exceed the caps instead of rejecting them, and rejects attachments, system messages and a new user message over 8,000 characters; the response has a maximum of 8,192 tokens. The key is decrypted on the server and never goes back to the browser.

### Listening comprehension and shadowing

```mermaid
flowchart LR
    U["User"]
    F2[("feed: -partN.cues.json<br/>part text and timings")]
    P1(["1 · GET .../partN/cues"])
    P2(["2 · Sentence-audio sync and A-B loop<br/>ShadowingPlayer, browser only"])
    LS[("localStorage<br/>per-sentence pause")]
    P3(["3 · POST generate-questions"])
    P4(["4 · POST evaluate-answer"])
    D3[("provider_credentials")]
    AI["AI provider"]
    M[("Questions and results<br/>browser memory")]
    Q1(["consumeAiQuota, both routes<br/>comprehension: 20 per minute, 300 per day"])
    D4[("ai_usage<br/>counts per user and UTC day")]

    U -->|"opens an audio part"| P1
    F2 -->|"text and cues: offset, duration, text"| P1
    P1 -->|"cues JSON"| P2
    P2 -->|"active sentence, speed, loop"| U
    LS <-->|"autopause"| P2
    U -->|"mode, model, base language"| P3
    F2 -->|"part's German text"| P3
    D3 -->|"key"| P3
    P3 -->|"valid request"| Q1
    U -->|"written answer, max 2,000 characters"| P4
    F2 -->|"German text as reference"| P4
    D3 -->|"key"| P4
    P4 -->|"valid request"| Q1
    Q1 -->|"allowed: prompts with the German text → external"| AI
    Q1 -->|"counted"| D4
    Q1 -->|"over the limit: 429 with Retry-After"| U
    AI -->|"questions or evaluation JSON"| M
    M -->|"exercise and correction"| U
```

Shadowing runs only in the browser: it reads the `.cues.json` and syncs sentences using `offset` and `duration`; only the per-sentence pause persists. Comprehension stores no content in the DB or the feed: the server reads the part's text (the browser does not send it), sends it to the AI together with the question or answer, and returns the validated JSON, which is lost on reload. Each call is counted in `ai_usage` against the `comprehension` limit (20 per minute, 300 per UTC day), after validation and before the model call; both routes share it. The output is capped at 4,096 tokens for the questions and 2,048 for the evaluation, with one retry each.

### On-demand translation of a session

```mermaid
flowchart LR
    U["User"]
    P1(["1 · POST .../translate<br/>language and model"])
    F1[("feed: -de.md")]
    F2[("feed: -es.md or -en.md")]
    P2(["2 · Already exists?<br/>returned without AI"])
    P3(["3 · Disk quota<br/>non-owners only, 250 MB"])
    P4(["4 · Remove the grammar section"])
    D3[("provider_credentials")]
    P5(["5 · translateGermanToReference<br/>validated JSON, max 2 attempts"])
    AI["AI provider"]
    P6(["6 · Atomic write<br/>.tmp-translate- and rename"])
    P35(["3b · consumeAiQuota<br/>translate: 3 per minute, 30 per day"])
    D4[("ai_usage<br/>counts per user and UTC day")]

    U -->|"es or en, model"| P1
    P1 --> P2
    F2 -->|"saved translation"| P2
    P2 -->|"HTML"| U
    P2 -->|"does not exist"| P3
    P3 -->|"disk quota OK"| P35
    P35 -->|"counted"| D4
    P35 -->|"over the limit: 429"| U
    P35 -->|"allowed"| P5
    F1 -->|"German text"| P4
    P4 -->|"text without grammar"| P5
    D3 -->|"key"| P5
    P5 -->|"German text → external"| AI
    AI -->|"translated markdown"| P5
    P5 -->|"markdown"| P6
    P6 -->|"final file"| F2
    P6 -->|"HTML"| U
```

The browser only sends the language and the model: the server reads the user's `-de.md` from the feed. The translation stays in the feed forever as a cache, and from then on it is also the reference the tutor chat sends to the model. The only record is the daily count in `ai_usage`: the translate limit (3 per minute, 30 per UTC day) is taken right before the model call, so a saved translation costs nothing and a refused call does not count.

### Re-alignment of session audio

```mermaid
flowchart LR
    U["User"]
    P1(["1 · POST .../realign<br/>session date and topic"])
    F1[("feed: -partN.ogg and -partN.cues.json")]
    P2(["2 · Parts on disk<br/>from part 1 up to the first incomplete pair"])
    P3(["3 · Lock and regeneration check (409 while busy), then consumeAiQuota<br/>realign: 5 per minute, 30 per day"])
    D4[("ai_usage")]
    P4(["4 · Sentences of the stored text<br/>splitSentences"])
    P5(["5 · Decode with ffmpeg<br/>MP3 to PCM 24 kHz, no AI call"])
    P6(["6 · alignSentences<br/>confidence check"])
    P7(["7 · buildCues without MP3 delay<br/>atomic write of the sidecar"])

    U -->|"date, topic"| P1
    P1 --> P2
    F1 -->|"pairs"| P2
    P2 -->|"no audio: 404"| U
    P2 --> P3
    P3 -->|"counted"| D4
    P3 -->|"over the limit: 429"| U
    P3 -->|"allowed, one part at a time"| P4
    F1 -->|"voice and text"| P4
    P4 -->|"no text: skipped"| U
    P4 --> P5
    F1 -->|"audio bytes"| P5
    P5 --> P6
    P6 -->|"not confident: unchanged, reason"| U
    P6 -->|"confident"| P7
    P7 -->|"rewritten: aligned"| F1
    P7 -->|"per-part status"| U
```

The browser only sends the date and the topic. The server finds the parts on disk (a `.ogg` and a `.cues.json` for each part, from part 1 up to the first incomplete pair), refuses a second re-alignment while one runs in the process (409), and takes the `realign` quota right before the work. Then it handles one part at a time: the sentences come from the stored text of the sidecar, the audio is decoded with ffmpeg, and the sentence starts are aligned on the decoded samples. Those samples are the timeline the browser plays, so the cues are built without the MP3 delay that synthesis adds (`buildCues` in `cues.ts`). A part is rewritten only when the alignment passes its confidence check; otherwise its file stays as it was and the reason is returned. No provider is called, so the cost is CPU time only.

### API keys

```mermaid
flowchart LR
  U["User (browser)"]
  P1(["1 · PUT or DELETE<br/>/api/settings/providers/:providerId"])
  P2(["2 · setProviderKey<br/>AES-256-GCM encryption"])
  ENV[("Environment variables<br/>SECRETS_KEY and the owner's keys")]
  D1[("provider_credentials<br/>api_key_enc, key_hint")]
  Q1[("ai_usage<br/>counts per user and UTC day")]
  P3(["3 · resolveProviderKey<br/>DB and, owner only, environment"])
  P4(["4 · GET /api/settings/providers<br/>status without secrets"])
  P5(["5 · POST .../test<br/>test connection"])
  P6(["6 · getModel, TTS, search"])
  EXT["Providers and external services"]

  U -->|"key in plain text, only in the PUT JSON"| P1
  P1 -->|"validated key"| P2
  ENV -->|"SECRETS_KEY"| P2
  P2 -->|"api_key_enc and key_hint (last 4)"| D1
  U -->|"DELETE"| P1
  P1 -->|"deletes the row"| D1
  D1 -->|"api_key_enc"| P3
  ENV -->|"provider variable"| P3
  P3 -->|"key in plain text, in memory only"| P6
  P6 -->|"key in header, never in the URL → external"| EXT
  U -->|"test, without sending the key"| P5
  P5 -->|"requests the effective key"| P3
  P5 -->|"counted: 10 per minute, 100 per day"| Q1
  P5 -->|"429 with Retry-After when over the limit"| U
  P5 -->|"minimal request → external"| EXT
  P5 -->|"category: auth, rate_limit, network or unknown"| U
  U -->|"list"| P4
  D1 -->|"key_hint, updated_at"| P4
  P4 -->|"hasKey, source, keyHint"| U
```

The key travels in plain text only once, in the PUT. It is encrypted with AES-256-GCM (key derived from `SECRETS_KEY`) and stored with a `key_hint` of 4 characters in plain text. Each use decrypts it in memory, with no cache. *Probar conexión* (test connection) costs a little: on some providers it makes a real completion request, and on Tavily a search, using the key of whoever presses it. Each test counts against the `provider-check` limit (10 per minute, 100 per UTC day); a refused one answers 429 before any request leaves the server. Listing a provider's models is free and cached for 5 minutes, so it is not limited.

### Preferences and generation settings

```mermaid
flowchart LR
  U["User (browser)"]
  C1[("germar_lang cookie<br/>1 year")]
  LS[("localStorage<br/>model, effort, per-sentence pause, topic")]
  P1(["1 · PUT /api/preferences"])
  P2(["2 · PUT /api/generation/settings"])
  D2[("app_settings<br/>preferences and generation, JSON")]
  P3(["3 · resolveRequestLanguage<br/>DB, then cookie, then es"])
  P4(["4 · Queue and scheduler"])
  P5(["5 · Chat, comprehension and translation"])
  EXT["AI, TTS and search providers"]

  U -->|"baseLanguage es or en"| P1
  P1 -->|"cookie"| C1
  P1 -->|"preferences, with a session or in basic/none mode"| D2
  U -->|"model, time, time zone, level, voice, TTS, search"| P2
  P2 -->|"validated generation"| D2
  C1 -->|"germar_lang"| P3
  D2 -->|"preferences.baseLanguage"| P3
  P3 -->|"page language"| U
  D2 -->|"generation settings"| P4
  P4 -->|"model, voice, TTS and search provider → external"| EXT
  LS -->|"model and effort"| U
  U -->|"model chosen in the browser"| P5
  P5 -->|"call with that model → external"| EXT
```

The language lives in two places: the `germar_lang` cookie, which works without a session, and `app_settings` when there is a session (in basic or none mode, as the owner). The queue reads the generation settings; the chat, comprehension and translation instead use the model the browser sends, stored in localStorage.

### Generated content: research and text

```mermaid
flowchart LR
  T[("generation_topics<br/>name, instructions, days")]
  S[("app_settings generation<br/>model, time zone, time, level, search")]
  P1(["1 · Trigger<br/>scheduler or button, in-memory queue"])
  R[("generation_runs<br/>status, step, log, error")]
  P2(["2 · Research<br/>Google grounding or tool loop"])
  P3(["3 · Search<br/>Tavily, SearXNG, Bing RSS, Google News RSS"])
  P4(["4 · Reading articles<br/>only search results, Tavily Extract or GET with SSRF guard"])
  P5(["5 · Writing in ES or EN"])
  P6(["6 · Translation to DE and grammar"])
  LLM["Chosen chat provider"]
  GG["Gemini: Google Search and URL Context"]
  SRCH["Tavily, SearXNG and news RSS"]
  WEB["Article websites"]

  T -->|"name, instructions, days"| P1
  S -->|"time zone, time, run settings"| P1
  P1 -->|"running row, step and log"| R
  P1 -->|"topic, date, settings"| P2
  P2 -->|"topic, instructions, date → external"| LLM
  LLM -->|"tool calls, notes"| P2
  P2 -->|"research prompt → external"| GG
  GG -->|"notes and sources"| P2
  P2 -->|"query and language"| P3
  P3 -->|"query → external"| SRCH
  SRCH -->|"results"| P3
  P3 -->|"up to 8 results"| P2
  P2 -->|"URL chosen by the model, if a search returned it"| P4
  P4 -->|"URL → external"| SRCH
  P4 -->|"GET if Tavily returns no text"| WEB
  WEB -->|"HTML, max 2 MB"| P4
  P4 -->|"article text, max 6,000 characters, 60,000 in all"| P2
  P2 -->|"notes and sources"| P5
  P5 -->|"topic, notes, sources → external"| LLM
  LLM -->|"reference article"| P5
  P5 -->|"reference text"| P6
  P6 -->|"reference, level → external"| LLM
  LLM -->|"German markdown and grammar"| P6
  P2 -->|"queries, domains read, errors"| R
```

Until the file phase, everything lives in memory: notes, articles and texts. What persists at this stage is the `generation_runs` row. Its `log` stores the queries, the domains read and the errors as they are; the `error` column is redacted (`toShortError`), but only strips environment-variable values and patterns such as `Bearer` or `sk-`. The topic, its instructions, the queries to search engines and the URLs the model decides to read are sent to third parties. Only URLs that a `searchNews` result of the same run returned are read, and the caps in `research.ts` bound how many calls go out.

### Generated content: audio and publication

```mermaid
flowchart LR
  IN(["From the previous phase<br/>reference, DE, grammar, notes"])
  P7(["7 · Speech text<br/>without grammar, parts of 2,000 to 2,500, at most 8"])
  P8(["8 · Synthesis per part<br/>alignment and retries"])
  TTS["OpenRouter audio/speech or direct Gemini"]
  P9(["9 · PCM to MP3 48k with ffmpeg<br/>and .cues.json"])
  TMP[("Temp files .tmp-runId-*<br/>in the feed")]
  P10(["10 · commitFiles<br/>renames, .md last"])
  P11(["11 · Failure<br/>deletes temp files"])
  F1[("feed: -es.md or -en.md")]
  F2[("feed: -de.md")]
  F3[("feed: -research.md")]
  F4[("feed: -partN.ogg (MP3)")]
  F5[("feed: -partN.cues.json")]
  F6[("feed: .last-session.json")]
  R[("generation_runs")]

  IN -->|"reference markdown, DE and research"| TMP
  IN -->|"DE text"| P7
  P7 -->|"parts"| P8
  P8 -->|"part text, voice, model → external"| TTS
  TTS -->|"PCM 24 kHz mono"| P8
  P8 -->|"PCM and per-sentence timings"| P9
  P9 -->|"partN.ogg and partN.cues.json"| TMP
  TMP --> P10
  P10 --> F1
  P10 --> F2
  P10 --> F3
  P10 --> F4
  P10 --> F5
  P10 --> F6
  P10 -->|"success and session_topic"| R
  P8 -->|"error"| P11
  P10 -->|"rename error, rollback"| P11
  P11 -->|"deletes .tmp-runId-*"| TMP
  P11 -->|"error and log"| R
```

The PCM and the per-sentence timings only live in memory; the `.ogg` files, the `.cues.json` files (with the text of each part), the `.md` files and `.last-session.json` persist. If the process is cut off midway, `recoverInterruptedRuns` marks the run as error, but the temp files stay in the feed (they count toward the quota and show up in `/admin`).

The audio regeneration (`regenerateSessionAudio` in `pipeline.ts`, trigger `audio`) runs the same audio step for a session that already has its German text: it reads `<date>-<topic>-de.md` again, checks it with `speechPartsOf` (the same parts and the same `MAX_TTS_PARTS` cap, before any request), writes the parts under the run's temporary names and only then replaces the existing `partN.ogg` and `partN.cues.json` together, deleting the parts beyond the new count. The `.md` files and `.last-session.json` are not written, and a failure or a cancel removes the temporary files and leaves the old audio in place.

### Identity

```mermaid
flowchart LR
  U["User (browser)"]
  IDP["Auth0 or Google (OIDC)"]
  AVA["Avatar CDN"]
  C1[("OAuth cookies<br/>state, code_verifier, next; 10 min")]
  C2[("germar_session cookie<br/>token, HttpOnly, 30 days")]
  P1(["1 · Sign-in<br/>state and PKCE S256"])
  P2(["2 · Callback<br/>code exchange and claims validation"])
  P3(["3 · Create session<br/>256-bit token, stores its sha256"])
  D1[("auth_sessions<br/>sha256, email, name, picture, sub, expires_at")]
  P4(["4 · Middleware<br/>validates and renews"])
  P5(["5 · resolveUserIdForEmail<br/>owner = default, rest = email"])
  D2[("Seven tables with user_id")]
  F1[("Feed: root or .users/sha256-24")]
  P6(["6 · Logout"])

  U -->|"/auth/auth0 or /auth/google"| P1
  P1 -->|"state, code_verifier, next"| C1
  U -.->|"credentials, only on the provider's website"| IDP
  IDP -->|"code and state"| U
  U -->|"callback with code and state"| P2
  C1 -->|"single-use cookies"| P2
  P2 -->|"code and code_verifier → external"| IDP
  IDP -->|"id_token: email, name, picture"| P2
  P2 -->|"email in lowercase, name, picture"| P3
  P3 -->|"new row; deletes the previous one"| D1
  P3 -->|"token in Set-Cookie"| C2
  C2 -->|"cookie on every request"| P4
  P4 -->|"sha256 of the token"| D1
  D1 -->|"email, name, picture"| P4
  P4 -->|"email"| P5
  P5 -->|"userId"| D2
  P5 -->|"userId"| F1
  P4 -->|"name, email and photo URL in the HTML"| U
  U -->|"requests the photo"| AVA
  U -->|"POST /auth/logout"| P6
  P6 -->|"DELETE of the row"| D1
  P6 -->|"deletes the cookie"| U
```

The personal data the app stores is the email, name and photo from the identity provider, plus its subject (`sub`), in `auth_sessions`, and the email in lowercase as `user_id` in seven tables. The email is not sent to AI, search engines or logs. There is no account deletion: removing an email from `ALLOWED_EMAILS` cuts off its access but does not delete its vocabulary, keys or feed, and `generation_runs` keeps its finished runs for 90 days and at most the newest 500 per user (`purgeOldRuns`, at start and once per UTC day).

### Which data goes where

| Data | Where it is stored | Who it is sent to |
|---|---|---|
| Email, name, photo and identity subject (`sub`) | `auth_sessions` (30 days); the email is `user_id` in seven tables | Only to the user's browser; the browser requests the photo from the CDN |
| Session token | `germar_session` cookie (HttpOnly); its sha256 in `auth_sessions` | Only to the user's browser |
| API keys | `provider_credentials.api_key_enc` (AES-256-GCM) | To that key's provider, in a header; never to the browser |
| Key hint (last 4) | `provider_credentials.key_hint`, in plain text | To the browser, on the Ajustes (settings) page |
| Environment keys and `SECRETS_KEY` | Fly secrets; never in the DB | Only to their provider, and only for the owner |
| Session text (DE, ES, EN) | Feed: `.md` files and the `text` field of each `.cues.json` | To the chat, comprehension, translation and TTS provider |
| Chat history | Browser memory; `vocabulary.ai_note` if saved | To the chat provider, in full on every turn |
| Topic name and instructions | `generation_topics`, `generation_runs.topic_name` | To the LLM, to Google grounding and to the Fly logs |
| Search queries | `generation_runs.log` and `-research.md` | To Tavily, SearXNG, Bing News and Google News |
| Vocabulary and reviews | `vocabulary`, `practice_log` | To no one; except `ai_note`, which already came from the AI |
| Daily AI call counts | `ai_usage`, one row per user, bucket and UTC day, purged after seven days | To no one |
| Language and settings | `germar_lang` cookie, `app_settings` | The generation settings, to the chosen provider (model and voice) |
| Errors | `generation_runs.error` (redacted) and `log` (not redacted) | To the user's UI and, with the full object, to the Fly logs |

