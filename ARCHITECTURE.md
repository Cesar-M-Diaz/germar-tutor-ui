# Arquitectura

Diagramas del sistema, sacados del código. El mapa en prosa para agentes está en [`AGENTS.md`](AGENTS.md); aquí va la vista de pájaro.

> **Mantener al día.** Si un PR cambia la arquitectura (módulos nuevos o eliminados, flujos de petición o de datos, esquema de la DB, auth, servicios externos, deploy), actualiza este archivo en el mismo PR. Ver *AGENTS.md → Pull requests*.

1. [Visión general](#1-visión-general)
2. [Una petición autenticada](#2-una-petición-autenticada)
3. [Build, CI y deploy](#3-build-ci-y-deploy)
4. [Autenticación y sesiones](#4-autenticación-y-sesiones)
5. [Aislamiento por usuario](#5-aislamiento-por-usuario)
6. [Generación de sesiones](#6-generación-de-sesiones)
7. [Datos](#7-datos)
8. [Flujos de datos](#8-flujos-de-datos)

## 1. Visión general

```mermaid
flowchart LR
  subgraph NAV["Navegador"]
    UI["Páginas Astro (HTML) e islas React<br/>src/pages, src/components"]
  end

  subgraph SRV["Servidor Astro (adaptador Node standalone)"]
    MW["src/middleware.ts<br/>scheduler, acceso, cabeceras"]
    PAGES["src/pages/*.astro<br/>páginas SSR"]
    API["src/pages/api<br/>rutas JSON y streaming"]
    AUTHR["src/pages/auth<br/>OAuth y logout"]
  end

  subgraph LIB["src/lib"]
    AUTH["src/lib/auth<br/>sesiones, usuario, OAuth"]
    FEED["src/lib/sessions.ts<br/>escaneo del feed"]
    VOCAB["src/lib/vocabulary.ts, srs.ts, stats.ts<br/>repaso y racha"]
    PROV["src/lib/providers.ts<br/>getModel con AI SDK"]
    SEC["src/lib/secrets.ts y providerCredentials.ts<br/>claves cifradas"]
    DBM["src/lib/database.ts<br/>getDb y migraciones"]
    SCHED["src/lib/generator/scheduler.ts<br/>tick cada 60 s"]
    QUEUE["src/lib/generator/queue.ts<br/>una generación a la vez"]
    PIPE["src/lib/generator/pipeline.ts<br/>runGeneration"]
    RES["src/lib/generator/research.ts y htmlText.ts<br/>noticias, lectura y texto del HTML"]
    TTS["src/lib/generator/tts.ts y align.ts<br/>audio, cues, ffmpeg"]
    FEEDW["src/lib/generator/feedFiles.ts<br/>temporales y commit"]
  end

  subgraph DISK["Almacenamiento"]
    SQLITE["DATA_DIR/vocab.db<br/>SQLite en WAL"]
    FEEDDIR["FEED_OUTPUT_DIR<br/>.md, .ogg, .cues.json"]
  end

  subgraph EXT["Servicios externos"]
    AIP["Proveedores IA<br/>providers.config.json"]
    ORTTS["OpenRouter audio/speech<br/>Gemini TTS"]
    GEM["Gemini API directa<br/>TTS y Google Search"]
    NEWS["Tavily, SearXNG, Bing News RSS,<br/>Google News RSS y webs de artículos"]
    OIDC["Auth0 o Google<br/>OIDC"]
  end

  UI -->|"HTTP"| MW
  UI -.->|"fetch /api"| API
  MW -->|"ensureSchedulerStarted"| SCHED
  MW -->|"cookie germar_session"| AUTH
  MW --> PAGES
  MW --> API
  MW --> AUTHR
  AUTHR --> AUTH
  AUTHR -->|"authorize y token (PKCE)"| OIDC
  AUTH --> DBM
  PAGES --> FEED
  PAGES --> VOCAB
  API --> VOCAB
  API -->|"chat, traducción, comprensión"| PROV
  API -->|"audio y cues"| FEEDDIR
  API -->|"guardar o borrar claves"| SEC
  API -->|"POST run manual"| QUEUE
  PROV --> SEC
  PROV -->|"createOpenAICompatible"| AIP
  SEC --> DBM
  VOCAB --> DBM
  SCHED --> QUEUE
  QUEUE --> PIPE
  QUEUE -->|"estado de runs"| DBM
  PIPE --> RES
  PIPE --> PROV
  PIPE --> TTS
  PIPE --> FEEDW
  RES -->|"búsqueda y lectura"| NEWS
  RES -->|"researchWithGoogle"| GEM
  TTS -->|"openrouter"| ORTTS
  TTS -->|"google (directo)"| GEM
  FEEDW --> FEEDDIR
  FEED --> FEEDDIR
  DBM --> SQLITE
```

Ninguna petición puede traer más de 1 MiB de cuerpo (`bodySizeLimit` del adaptador). Toda petición pasa por el middleware: arranca el scheduler una vez por proceso, resuelve el acceso y añade las cabeceras de seguridad. Las páginas SSR leen el feed y el vocabulario; las rutas de `api` llaman a la IA, a la cola de generación o a los ficheros de audio. La generación nunca corre dentro de una petición: se encola, la cola ejecuta un run cada vez y los ficheros se publican al final, de golpe. Las claves de proveedor salen de `providers.ts`, que prefiere la clave cifrada en la DB y solo usa variables de entorno para el propietario.

## 2. Una petición autenticada

`GET /` (la lista del feed) con login Auth0 o Google:

```mermaid
sequenceDiagram
  autonumber
  participant NAV as Navegador
  participant MW as Middleware
  participant AUTH as Sesiones y usuario
  participant DB as SQLite
  participant PAG as index.astro
  participant FEED as Feed en disco
  NAV->>MW: GET / con cookie germar_session
  MW->>MW: ensureSchedulerStarted (idempotente)
  MW->>MW: getAuthMode devuelve auth0 o google
  alt hay cookie germar_session
    MW->>AUTH: validateSession(token)
    AUTH->>DB: SELECT auth_sessions WHERE id = sha256(token)
    alt sesión válida
      opt quedan menos de 15 días
        AUTH->>DB: UPDATE expires_at a 30 días
      end
      AUTH-->>MW: email, nombre, renewed
      MW->>MW: resolveUserIdForEmail (solo variables de entorno)
      MW->>PAG: next con locals.user (userId, isOwner)
      PAG->>FEED: scanSessions (readdir y stat, caché por mtime y size)
      PAG->>DB: countDueVocabulary y countVocabulary (user_id)
      PAG->>DB: resolveRequestLanguage (app_settings del usuario)
      PAG-->>MW: HTML con Layout y SessionList
      MW->>MW: withSecurityHeaders
      MW-->>NAV: 200 HTML (y Set-Cookie si renovó)
      NAV->>NAV: hidrata SessionList (client:load)
    else caducada o desconocida
      AUTH-->>MW: null
      MW-->>NAV: 302 a /login y borra la cookie
    end
  else sin cookie
    MW-->>NAV: 302 a /login?next (en /api, 401 JSON)
  end
```

El middleware valida la cookie con una lectura a `auth_sessions` y calcula `userId` e `isOwner` sin tocar la DB. La página usa ese `userId` para aislar feed, vocabulario e idioma. El escaneo del feed compara solo metadatos (mtime y tamaño): sin cambios, no vuelve a leer los `.md`.

## 3. Build, CI y deploy

```mermaid
flowchart LR
  subgraph GH["GitHub Actions"]
    PR["pull_request"]
    PB["push a una rama que no es main"]
    PM["merge a main<br/>(ruleset: sin push directo)"]
    CI["ci.yml, job test<br/>npm ci, npx astro check, npm test"]
    DEP["deploy.yml<br/>needs ci, solo en main<br/>environment production"]
    PRR["pr-rules.yml<br/>diagrama Mermaid en la descripción"]
    CR["claude-review.yml<br/>verify: Claude solo lectura<br/>apply: código de main"]
    RS{"ruleset de main<br/>checks en verde y<br/>conversaciones resueltas"}
  end

  subgraph FLY["Fly.io (fly.toml y Dockerfile)"]
    MAN["pasos manuales (DEPLOY.md)<br/>fly volumes create, fly secrets set"]
    FT["fly.toml<br/>german-tutor en fra, 1 máquina de 256 MB<br/>germar_data en /data, auto_stop off"]
    DK["Dockerfile<br/>build: npm run build y npm prune<br/>runtime: ffmpeg, dist, providers.config.json"]
    EP["entrypoint (heredoc en el Dockerfile)<br/>crea /data/feed y /data/db, baja a node"]
    CMD["node dist/server/entry.mjs<br/>PORT 8080"]
    HC["check GET /api/health cada 15 s"]
  end

  subgraph RT["Runtime, dentro del proceso Node"]
    MWS["middleware.ts, primera petición<br/>ensureSchedulerStarted"]
    TICK["scheduler.ts<br/>recoverInterruptedRuns, tick y setInterval 60 s"]
    QE["runSchedulerTick, enqueueRun<br/>trigger schedule (queue.ts)"]
    GEN["pipeline.ts, runGeneration"]
    OFF["DISABLE_SCHEDULER=1 o VITEST<br/>no arranca"]
  end

  PR --> CI
  PB --> CI
  PR --> PRR
  CI -->|"Typecheck and tests"| RS
  PRR -->|"Diagrama en la descripción"| RS
  PR --> CR
  CR -->|"estado Claude review por commit<br/>e hilos de review"| RS
  RS -->|"merge"| PM
  PM --> DEP
  DEP -->|"uses (workflow_call)"| CI
  DEP -->|"flyctl deploy (build remoto)"| FT
  MAN -.-> FT
  FT -->|"build dockerfile"| DK
  DK -->|"ENTRYPOINT"| EP
  EP -->|"exec setpriv"| CMD
  FT --> HC
  HC -->|"GET /api/health"| CMD
  CMD -->|"primera petición"| MWS
  MWS --> TICK
  MWS -.->|"no-op si"| OFF
  TICK --> QE
  QE -->|"cola"| GEN
```

`main` solo acepta merges de PRs que pasen los dos checks y no tengan conversaciones de review abiertas (reglas en el README, *Pull requests*). Cada merge a `main` reutiliza `ci.yml` y solo si pasa lanza `flyctl deploy`, que construye el `Dockerfile` en remoto. `fly.toml` mantiene una máquina siempre encendida con el volumen en `/data`. El scheduler no es un proceso aparte: arranca con la primera petición que pasa por el middleware (normalmente el propio health check).

### Review de PRs con Claude

`claude-review.yml` revisa cada PR hacia `main` al abrirlo, y vuelve a revisarlo cada vez que se pone la etiqueta `claude-review` después de una ronda de arreglos. Claude solo lee y devuelve un veredicto en JSON. Todo lo que se escribe en GitHub lo hace `apply.mjs`, siempre la copia de `main`, que valida el veredicto antes de publicarlo.

```mermaid
sequenceDiagram
  autonumber
  actor A as Autor o agente
  participant GH as GitHub, el PR
  participant P as job pending
  participant V as job verify<br/>token de solo lectura
  participant C as Claude<br/>Read, Grep, Glob
  participant AP as job apply<br/>código de main, token de escritura

  A->>GH: abre el PR, o pone la etiqueta claude-review
  GH->>P: pull_request
  P->>GH: estado Claude review en pendiente
  GH->>V: pull_request
  V->>GH: collect.mjs de main lee hilos, diffs y descripción
  V->>C: prompt.md de main y .review-context/
  C-->>V: veredicto JSON
  V->>AP: veredicto, como output del job
  AP->>GH: vuelve a leer los hilos y los archivos cambiados
  AP->>GH: responde en los hilos y resuelve los que verifica
  AP->>GH: hallazgos en línea y resumen con la marca head=sha
  AP->>GH: estado del commit revisado, success o failure
  AP->>GH: quita la etiqueta claude-review
  A->>GH: push con arreglos
  GH->>P: synchronize
  P->>GH: estado pendiente en el commit nuevo
  A->>GH: pone la etiqueta otra vez y empieza la re-review
```

Qué hace `apply.mjs` con cada veredicto de hilo:

| Veredicto de Claude | Comprobación | Resultado |
|---|---|---|
| `fixed` u `obsolete` | El archivo cambió desde el commit del comentario (compare de GitHub) | Responde y resuelve el hilo |
| `fixed` u `obsolete` | El archivo no cambió, o no se puede comprobar | Responde y lo deja abierto para que lo resuelvas tú |
| `dismissed` | Ninguna: nunca se resuelve solo | Responde y lo deja abierto para que lo resuelvas tú |
| `not_fixed`, o sin veredicto | — | Responde y cuenta como pendiente |

El estado `Claude review` del commit revisado queda en **success** si no hay pendientes ni hallazgos nuevos, y en **failure** si los hay. Un push lo vuelve a poner en pendiente hasta la siguiente re-review. Los hilos que quedan abiertos para ti los bloquea la regla de conversaciones resueltas del ruleset.

Defensas contra prompt injection: Claude no tiene Bash, ni escritura, ni red, ni acceso a `.git/` o `/proc`, y el token que ve es de solo lectura. El prompt, los scripts y las reglas (`AGENTS.md`) salen de `main`, así que un PR no cambia las reglas con las que se le juzga. Solo llegan al modelo las respuestas de colaboradores. Antes de publicarse, todo texto del modelo se recorta, se le quitan credenciales y menciones, y se neutraliza `<!--` para que no pueda falsificar las marcas. Los hallazgos solo se publican en archivos que el PR cambia.

## 4. Autenticación y sesiones

### Decisión del middleware

```mermaid
flowchart TD
    REQ["onRequest<br/>ensureSchedulerStarted()"]
    MODE{"getAuthMode(process.env)<br/>auth0, google, basic o none"}
    MISC{"isMisconfiguredProduction()<br/>NODE_ENV=production y modo none"}
    HEALTH{"¿Ruta /api/health?"}
    R503["503 text/plain<br/>Servicio no disponible"]
    BASIC{"checkAuth: ¿sin APP_PASSWORD<br/>o credenciales Basic correctas?"}
    R401B["401 con WWW-Authenticate Basic"]
    NEXT["next(): se ejecuta la ruta"]
    SESS["authorizeSession"]
    COOKIE{"¿Hay cookie germar_session?"}
    VAL{"validateSession(getDb(), token, now)<br/>formato, sha256 en auth_sessions, no caducada"}
    DEL["cookies.delete germar_session"]
    LOC["resolveUserIdForEmail(email)<br/>locals.user con userId e isOwner<br/>Set-Cookie si session.renewed"]
    PUB{"isPublicPath(pathname)?"}
    API{"isApiPath(pathname)?"}
    R401J["401 JSON<br/>error Unauthorized"]
    R302["302 Location /login?next=..."]
    UID["requestUser(locals)<br/>sin locals.user: userId default"]
    SECH["withSecurityHeaders<br/>en toda respuesta"]

    REQ --> MODE
    MODE -->|"auth0 o google"| SESS
    MODE -->|"basic o none"| MISC
    MISC -->|"sí"| HEALTH
    MISC -->|"no"| BASIC
    HEALTH -->|"sí"| NEXT
    HEALTH -->|"no"| R503
    BASIC -->|"no"| R401B
    BASIC -->|"sí"| NEXT
    NEXT --> UID
    SESS --> COOKIE
    COOKIE -->|"no"| PUB
    COOKIE -->|"sí"| VAL
    VAL -->|"válida"| LOC
    VAL -->|"inválida o caducada"| DEL
    DEL --> PUB
    LOC --> NEXT
    PUB -->|"sí"| NEXT
    PUB -->|"no"| API
    API -->|"sí"| R401J
    API -->|"no"| R302
    UID --> SECH
    R503 --> SECH
    R401B --> SECH
    R401J --> SECH
    R302 --> SECH
```

El modo sale de `getAuthMode`, por prioridad: Auth0, Google, HTTP Basic (`APP_PASSWORD`) y ninguno. Con Auth0 o Google se valida la cookie `germar_session` contra `auth_sessions` (solo se guarda el sha256 del token). En producción sin ningún acceso configurado, todo responde 503 salvo `/api/health`: falla cerrado.

### Login con Auth0 y logout

```mermaid
sequenceDiagram
    participant N as Navegador
    participant L as Página login
    participant S as Ruta auth0 inicio
    participant A as Auth0 tenant
    participant C as Ruta auth0 callback
    participant D as SQLite auth_sessions
    participant O as Ruta auth logout

    N->>L: GET /login
    Note over L: Entrar lleva a /auth/auth0. Crear cuenta solo con ALLOW_PUBLIC_SIGNUP=1 (mode=signup)
    L-->>N: HTML de la landing
    N->>S: GET /auth/auth0?next=/ruta
    alt Sin ajustes Auth0
        S-->>N: 302 /login
    else Ajustes completos
        Note over S: state y code_verifier aleatorios, PKCE S256 con arctic
        S-->>N: Set-Cookie auth0_oauth_state, auth0_code_verifier y auth_next (10 min)
        S-->>N: 302 https://DOMINIO/authorize
    end
    N->>A: GET /authorize (Universal Login)
    A-->>N: 302 APP_URL/auth/auth0/callback con code y state
    N->>C: GET /auth/auth0/callback con cookies
    Note over C: Lee y borra las cookies de OAuth antes de validar
    alt state no coincide o falta el verifier
        C-->>N: 302 /login?error=state
    else Falta el parámetro code
        C-->>N: 302 /login?error=exchange
    else Canje del código
        C->>A: POST /oauth/token con code y code_verifier
        A-->>C: tokens con id_token
        Note over C: Valida iss, aud o azp, exp y email del id_token
        alt Canje o claims inválidos
            C-->>N: 302 /login?error=exchange
        else email_verified distinto de true
            C-->>N: 302 /login?error=unverified
        else Correo no permitido
            C-->>N: 302 /login?error=not_allowed
        else Permitido
            C->>D: invalidateSession de la cookie previa y createSession
            Note over D: id = sha256 del token, email, name, picture, expires_at = ahora + 30 días
            C-->>N: Set-Cookie germar_session (HttpOnly, SameSite=Lax, 30 días)
            C-->>N: 302 a next sanitizado o /
        end
    end
    N->>O: POST /auth/logout
    O->>D: invalidateSession
    O-->>N: Borra la cookie germar_session
    alt Modo auth0 con APP_URL
        O-->>N: 302 https://DOMINIO/v2/logout con returnTo=APP_URL/login
        N->>A: GET /v2/logout
        A-->>N: 302 APP_URL/login
    else Otro caso
        O-->>N: 302 /login
    end
```

Es OAuth 2.0 con state y PKCE S256 (librería `arctic`). Con Auth0, un correo entra si `ALLOW_PUBLIC_SIGNUP=1`, si es `OWNER_EMAIL` o si está en `ALLOWED_EMAILS` (con Google, `OWNER_EMAIL` no basta: solo cuenta `ALLOWED_EMAILS` o el registro abierto). El ID token no se verifica por firma: llega del endpoint de token por TLS directo (OIDC 3.1.3.7). La sesión dura 30 días y se renueva sola cuando le quedan menos de 15. El `userId` no se guarda en la sesión: se calcula en cada petición.

## 5. Aislamiento por usuario

```mermaid
flowchart LR
    COOKIE["Cookie germar_session"] --> ASDB["auth_sessions<br/>sin user_id: email, name, picture"]
    ASDB --> RUID["resolveUserIdForEmail(email)<br/>en cada petición"]
    RUID --> OWN{"¿email = getOwnerEmail()?<br/>OWNER_EMAIL o primer ALLOWED_EMAILS"}
    OWN -->|"sí"| DEF["userId = default<br/>feed raíz y datos previos"]
    OWN -->|"no"| EML["userId = email en minúsculas"]
    DEF --> LOC["locals.user.userId e isOwner"]
    EML --> LOC
    LOC --> REQU["requestUser(locals)<br/>en páginas y API"]
    REQU --> FEEDU{"getUserOutputDir(userId)"}
    FEEDU -->|"default"| ROOT["FEED_OUTPUT_DIR raíz"]
    FEEDU -->|"otro usuario"| SUB["FEED_OUTPUT_DIR/.users/hash<br/>sha256 del userId, 24 hex"]
    REQU --> DBT["Tablas con user_id<br/>vocabulary, practice_log, provider_credentials,<br/>app_settings, generation_topics, generation_runs"]
    REQU --> KEYS{"getProviderApiKey(providerId, userId)"}
    KEYS -->|"default"| ENVK["DB y luego variable de entorno"]
    KEYS -->|"otro usuario"| DBK["solo la DB del usuario"]
    REQU -->|"generación y traducción"| QUOTA["Cuota de disco del feed<br/>MAX_USER_FEED_MB, 250 MB por defecto"]
    SCHED["runSchedulerTick (sin petición)<br/>listTopicUserIds: usuarios con temas activos"] --> QUEUEU["enqueueRun(topicId, userId)"]
```

Todo gira en torno al `userId`. El propietario es `'default'`: conserva la raíz del feed, los datos de antes del modo multiusuario y el respaldo de claves por variable de entorno. Cada otro usuario es su correo en minúsculas, con un subdirectorio propio en el feed, solo sus claves (SearXNG y la clave de Tavily por entorno son solo del propietario) y una cuota de disco. El scheduler no depende de ninguna petición: recorre los usuarios con temas activos y encola por `userId`.

## 6. Generación de sesiones

### Pipeline de extremo a extremo

```mermaid
flowchart TD
    subgraph DISPARO ["Disparo"]
        A["scheduler.ts runSchedulerTick<br/>cada 60 s, por usuario"]
        B["POST /api/generation/topics/:id/run<br/>botón Generar ahora"]
    end
    C["queue.ts enqueueRun y runJob<br/>run running con step NULL (en cola)"]
    subgraph INV ["Investigación (research.ts)"]
        E{"¿Google Search?<br/>modo google, o auto con clave Google y (modelo Google o sin Tavily)"}
        F["researchWithGoogle<br/>Google Search y URL Context"]
        G["researchTopic: bucle generateText<br/>con tools, hasta 8 pasos"]
        H["searchNews: Tavily"]
        I["searchNews: SearXNG"]
        J["searchNews: Bing News RSS"]
        K["searchNews: Google News RSS"]
        L["readArticle: readPage<br/>Tavily Extract primero"]
        M["fetchArticle<br/>descarga directa con guardia SSRF"]
    end
    N["writer.ts<br/>texto base ES o EN y traducción DE en JSON validado, máx 2 intentos"]
    O["speech.ts splitIntoParts y tts.ts synthesizePart<br/>por cada parte de 2000 a 2500 caracteres"]
    P{"align.ts alignSentences<br/>¿confianza OK?"}
    Q["Reintento de la parte entera<br/>y si no cuadra, una petición por frase"]
    R["encodeMp3 con ffmpeg 48k y buildCues<br/>escribe .tmp-runId-... en el feed"]
    S["feedFiles.ts commitFiles<br/>renombra al feed, .md al final"]
    T["generation_runs: status success<br/>step done y session_topic"]
    U["generation_runs: status error<br/>mensaje corto, temporales borrados"]
    A -->|"encola temas vencidos"| C
    B -->|"trigger manual, 409 si ya hay run del tema"| C
    C -->|"runGeneration, step research"| E
    C -->|"falla antes de research: validación, clave de voz, cuota"| U
    E -->|"sí"| F
    E -->|"no"| G
    F -->|"falla en auto"| G
    F -->|"falla en modo google"| U
    F -->|"notas y fuentes"| N
    G -->|"query"| H
    H -->|"sin resultados o error"| I
    I -->|"sin resultados o error"| J
    J -->|"sin resultados o error"| K
    H & I & J & K -->|"resultados"| G
    G -->|"readArticle"| L
    L -->|"sin clave Tavily, sin texto o error"| M
    L & M -->|"texto"| G
    G -->|"sin lecturas"| U
    G -->|"notas y fuentes"| N
    N -->|"no válido tras 2 intentos"| U
    N -->|"texto DE y gramática"| O
    O -->|"error TTS o sin clave"| U
    O -->|"audio y muestras"| P
    P -->|"sí"| R
    P -->|"no"| Q
    Q -->|"audio alineado"| R
    R -->|"siguiente parte"| O
    R -->|"todas las partes"| S
    S -->|"commit OK"| T
    S -->|"error al renombrar, rollback"| U
```

Dos disparadores, el tick del scheduler y el botón *Generar ahora*, convergen en `enqueueRun`, que crea la fila en `generation_runs` y la procesa en una cola FIFO de un solo run. La investigación usa Google Search solo en los casos del rombo; si no, el modelo busca y lee con herramientas, y la búsqueda baja por Tavily → SearXNG → Bing News RSS → Google News RSS. Un fallo de búsqueda o de lectura no es fatal, pero si no se lee ninguna fuente, el run falla. El audio se codifica en MP3 aunque el archivo se llame `.ogg`: es el contrato del feed (`tts.ts`). Nada se publica hasta `commitFiles`, que renombra los temporales con los `.md` al final y revierte si algo falla.

### Una ejecución, paso a paso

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
    participant TTSAPI as OpenRouter o Gemini
    participant Align as align
    participant Feed as feed dir
    participant DB as SQLite

    Note over Sched,DB: El middleware llama a ensureSchedulerStarted en la primera petición
    Sched->>DB: recoverInterruptedRuns pasa running a error
    Sched->>Sched: runSchedulerTick ahora y luego cada 60 s
    Sched->>Queue: enqueueRun trigger schedule por cada tema vencido
    Api->>Queue: enqueueRun trigger manual
    Queue->>DB: createRun INSERT status running, step NULL
    Note over Queue: Un run a la vez, cola FIFO en memoria
    Queue->>Pipe: runGeneration
    Pipe->>Pipe: validateInput, requireTtsKey, enforceUserDiskQuota
    Pipe->>DB: onStep research
    Pipe->>Res: researchTopic
    alt Google Search aplica y tiene éxito
        Res->>Ext: Google Search con URL Context
    else modo estándar, o Google falló en auto
        loop hasta 8 pasos
            Res->>LLM: generateText con tools searchNews y readArticle
            LLM->>Res: tool call searchNews
            Res->>Ext: Tavily, luego SearXNG, luego Bing RSS, luego Google News RSS
            LLM->>Res: tool call readArticle
            Res->>Ext: Tavily Extract, o fetchArticle con guardia SSRF
        end
    end
    Res-->>Pipe: notas y fuentes, o error si no hay lecturas
    Pipe->>DB: onStep write
    Pipe->>LLM: writer generateText en JSON, máx 2 intentos
    Pipe->>DB: onStep translate
    Pipe->>LLM: translateToGerman en JSON con grammar, máx 2 intentos
    Pipe->>DB: onStep files
    Pipe->>Feed: escribe .tmp-runId-... de los .md
    Pipe->>DB: onStep audio
    loop por cada parte
        Pipe->>TTS: synthesizePart
        TTS->>TTSAPI: requestPcm de la parte entera, backoff en 429
        TTSAPI-->>TTS: PCM 24 kHz mono
        TTS->>Align: alignSentences
        Align-->>TTS: confianza, inicios de frase, fin de voz
        opt la alineación no cuadra
            TTS->>TTSAPI: reintento de la parte entera, o una petición por frase con 350 ms de silencio
        end
        TTS->>TTS: encodeMp3 con ffmpeg 48k
        TTS->>Feed: escribe .tmp-runId-partN.ogg y .cues.json
        Pipe->>DB: appendRunLog
    end
    Pipe->>Feed: commitFiles renombra, .md al final
    Pipe->>DB: onStep done
    Queue->>DB: finishRun status success y session_topic
    alt algún paso falla
        Pipe->>Feed: removeTempFiles borra .tmp-runId-...
        Queue->>DB: finishRun status error con mensaje corto
    end
```

### Estados de un run

```mermaid
stateDiagram-v2
    state "success (step done)" as success
    state "error (mensaje del fallo)" as error
    state "error (Interrumpido, reinicio del servidor)" as interrumpido
    [*] --> running : createRun
    state running {
        state "en cola (step NULL)" as en_cola
        [*] --> en_cola
        en_cola --> research : runGeneration
        research --> write
        write --> translate
        translate --> files
        files --> audio
        audio --> done
    }
    running --> success : finishRun success
    running --> error : fallo en un paso
    running --> interrumpido : recoverInterruptedRuns al arrancar
    success --> [*]
    error --> [*]
    interrumpido --> [*]
```

En la DB solo hay tres `status` (`running`, `success` y `error`, con un CHECK en `generation_runs`) más la columna `step`. No hay estado "en cola" propio: es `running` con `step` NULL, y la cola vive en memoria. Un reinicio del servidor deja los runs a medias en `error` con el texto *Interrumpido*. Un run programado que falla no se reintenta ese día: `getScheduledTopicIds` cuenta los runs `schedule` en cualquier estado, y también los manuales del mismo día que terminaron bien o siguen en marcha, así que *Generar ahora* suprime el programado de ese día.

## 7. Datos

### Esquema de la base (`user_version` 5)

```mermaid
erDiagram
    vocabulary {
        TEXT id PK "uuid v4"
        TEXT user_id "default o correo"
        TEXT word
        TEXT translation "nullable"
        TEXT context "nullable"
        TEXT ai_note "nullable"
        TEXT session_date "sesión del feed, sin FK"
        TEXT session_topic "sesión del feed, sin FK"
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
        TEXT day PK "YYYY-MM-DD, hora local"
        INTEGER words_added
        INTEGER reviews
        INTEGER first_at "epoch ms"
        INTEGER last_at "epoch ms"
    }
    auth_sessions {
        TEXT id PK "sha256 del token de la cookie"
        TEXT email
        TEXT name "nullable"
        TEXT picture "nullable"
        INTEGER created_at "epoch ms"
        INTEGER expires_at "epoch ms"
    }
    provider_credentials {
        TEXT user_id PK
        TEXT provider_id PK
        TEXT api_key_enc "AES-256-GCM"
        TEXT key_hint "últimos 4 caracteres"
        INTEGER created_at "epoch ms"
        INTEGER updated_at "epoch ms"
    }
    app_settings {
        TEXT user_id PK
        TEXT key PK "generation o preferences"
        TEXT value "JSON"
    }
    generation_topics {
        TEXT id PK "uuid v4"
        TEXT user_id UK "UNIQUE con slug"
        TEXT name
        TEXT slug UK "fijo tras crearse"
        TEXT instructions
        TEXT days "JSON array"
        INTEGER enabled
        INTEGER created_at "epoch ms"
        INTEGER updated_at "epoch ms"
    }
    generation_runs {
        TEXT id PK "uuid v4"
        TEXT user_id
        TEXT topic_id "nullable, referencia lógica"
        TEXT topic_name "sobrevive al borrar el tema"
        TEXT trigger "schedule o manual"
        TEXT status "running, success o error"
        TEXT step "nullable"
        TEXT session_date "nullable"
        TEXT session_topic "nullable"
        TEXT error "nullable"
        TEXT log
        INTEGER started_at "epoch ms"
        INTEGER finished_at "nullable"
    }
    generation_topics |o..o{ generation_runs : "topic_id, sin FK"
```

Siete tablas en `DATA_DIR/vocab.db`, sin ninguna `FOREIGN KEY` declarada. La única relación es lógica: `generation_runs.topic_id` apunta a `generation_topics.id`, y `deleteTopic` la pone a NULL antes de borrar el tema. No hay tabla de usuarios: `user_id` (`'default'` o el correo) es la clave de aislamiento de seis tablas, y `auth_sessions` no la tiene. `vocabulary.session_date` y `session_topic` apuntan a archivos del feed, no a filas, así que borrar una sesión desde `/admin` deja esas referencias colgando. Un índice único parcial impide dos runs programados del mismo tema el mismo día.

### Migraciones

```mermaid
flowchart TD
    A["getDb(): singleton por proceso"] --> B["openDatabase(DATA_DIR/vocab.db)"]
    B --> D["busy_timeout 5000 ms y journal_mode WAL<br/>(no en :memory:)"]
    D --> E["SCHEMA_SQL y APP_TABLES_SQL<br/>CREATE TABLE IF NOT EXISTS, forma final"]
    E --> G["runMigrations: lee PRAGMA user_version"]
    G --> H{"¿menor que 1?"}
    H -->|"sí"| H1["v1: columnas SRS en vocabulary"]
    H -->|"no"| I{"¿menor que 2?"}
    H1 --> I
    I -->|"sí"| I1["v2: cloze_sentence"]
    I -->|"no"| J{"¿menor que 3?"}
    I1 --> J
    J -->|"sí"| J1["v3: practice_log"]
    J -->|"no"| K{"¿menor que 5?"}
    J1 --> K
    K -->|"sí"| K1["v5 migrateToV5, en transacción<br/>user_id en todas las tablas de usuario, datos previos como default"]
    K -->|"no"| L
    K1 --> L["PRAGMA user_version = 5"]
    L --> M["Índices, incluidos los de user_id<br/>y el único parcial de runs programados"]
```

La versión vive en la cabecera del fichero SQLite (`PRAGMA user_version`). Las tablas se crean primero en su forma final y después se aplican los bloques que falten según la versión. No hay bloque v4: la v4 solo creaba las tablas de la app, y hoy eso lo hace `APP_TABLES_SQL` en cada apertura. Los índices van al final porque los de `user_id` necesitan la columna que añade la v5. `migrateToV5` comprueba cada paso con `hasColumn`, así que repetirla tras un corte no altera datos.

### El feed en disco

```mermaid
flowchart LR
    subgraph ESC["Escritores"]
        W1["generator/pipeline.ts con feedFiles.ts"]
        W2["api/sessions/[date]/[topic]/translate.ts<br/>traducción del texto base que falte"]
        W3["lib/feedAdmin.ts<br/>borrado desde /admin"]
    end
    DIR["FEED_OUTPUT_DIR (propietario)<br/>fecha-tema-es.md o -en.md (texto base)<br/>fecha-tema-de.md (alemán)<br/>fecha-tema-research.md<br/>fecha-tema-partN.ogg (MP3 con extensión .ogg)<br/>fecha-tema-partN.cues.json (alineación)<br/>.last-session.json<br/>.users/hash24/ (feed de cada otro usuario)"]
    W1 -->|"temporal .tmp-runId-, luego rename"| DIR
    W2 -->|"temporal .tmp-translate-, luego rename"| DIR
    W3 -->|"unlinkSync, nunca .last-session.json"| DIR
    subgraph LEC["Lector: lib/sessions.ts"]
        R1["scanSessions: readdir y huella<br/>de nombre, mtime y size"]
        R2{"¿misma huella que la caché?"}
        R4["buildSessions: agrupa por fecha-tema<br/>partes en orden, títulos de .last-session.json"]
        R6["Session: textFiles, researchFile,<br/>audioFiles, availableBaseLanguages"]
        R1 --> R2
        R2 -->|"sí"| R6
        R2 -->|"no"| R4
        R4 --> R6
    end
    DIR --> R1
    subgraph CON["Consumidores"]
        C1["index.astro y comprehension.astro<br/>lista de sesiones"]
        C2["session/[date]/[topic].astro y api/chat.ts<br/>loadSession lee los .md"]
        C4["api/audio/[date]/[topic]/[part].ts<br/>stream del audio"]
        C5["api de cues y comprehension<br/>loadAudioCues"]
        C6["admin.astro y api/admin/feed.ts<br/>analyzeFeed"]
    end
    R6 --> C1
    R6 --> C2
    DIR -->|"partN.ogg"| C4
    DIR -->|"partN.cues.json"| C5
    DIR -->|"todos los archivos"| C6
```

El feed es un directorio plano sin índice: una sesión es el par `fecha-tema`, y cada archivo se distingue por su sufijo (`-es`, `-en`, `-de`, `-research`, `-partN`). `scanSessions` reagrupa los nombres y cachea en memoria por huella, así que un acierto de caché no lee contenido. Los `.cues.json` no entran en el agrupado: se leen bajo demanda. Escriben tres módulos: el generador, la traducción bajo demanda y el borrado de `/admin`. Los dos primeros escriben temporales y los renombran al final. Cada usuario que no es el propietario tiene su feed en `.users/<sha256-24>`, que el listado de la raíz ignora.

### Quién toca cada tabla

| Tabla | Escribe | Lee | Lo usan |
|---|---|---|---|
| `vocabulary` | `lib/vocabulary.ts` | `lib/vocabulary.ts`, `lib/stats.ts` | `api/vocabulary/*`, `api/stats.ts`, `vocab.astro`, `practice.astro`, `index.astro`, `Layout.astro` (contador de pendientes) |
| `practice_log` | `lib/stats.ts` `recordActivity`, llamado al añadir o repasar una palabra | `lib/stats.ts` `getStats` | `api/stats.ts`, `practice.astro` |
| `auth_sessions` | `lib/auth/sessions.ts` | `lib/auth/sessions.ts` `validateSession` | `middleware.ts`, callbacks de Auth0 y Google, `auth/logout.ts` |
| `provider_credentials` | `lib/providerCredentials.ts` | `lib/providerCredentials.ts`, vía `lib/providers.ts` y `generator/research.ts` | `api/settings/providers/*`, `api/chat.ts`, generación y comprensión |
| `app_settings` | `lib/generator/settings.ts` (clave `generation`), `lib/preferences.ts` (clave `preferences`) | los mismos | `api/generation/settings.ts`, `api/preferences.ts`, la cola y el scheduler, páginas con idioma |
| `generation_topics` | `lib/generator/topics.ts` | `lib/generator/topics.ts` | `api/generation/topics/*`, scheduler, cola |
| `generation_runs` | `lib/generator/runs.ts`; `topics.ts` pone `topic_id` a NULL al borrar | `lib/generator/runs.ts` | `api/generation/runs.ts`, `api/generation/topics/[id]/run.ts`, cola, scheduler |

## 8. Flujos de datos

Diagramas de flujo de datos (DFD): qué dato viaja, de dónde a dónde, cómo se transforma y dónde se guarda. Todos usan la misma notación:

```mermaid
flowchart LR
  E["Entidad externa<br/>(persona o servicio)"] -->|"dato que viaja"| P(["N · Proceso"])
  P -->|"dato que se guarda"| D[("Almacén<br/>tabla, archivo o navegador")]
  P -->|"dato → externo"| X["Servicio de terceros"]
```

### Contexto (nivel 0)

Toda la app como un solo proceso, con cada servicio con el que intercambia datos. SQLite y el feed viven en el volumen de Fly, dentro del proceso.

```mermaid
flowchart LR
  U["Usuario (navegador)"]
  P0(["German Tutor"])
  IDP["Auth0 o Google (OIDC)"]
  CHAT["Proveedores de chat de providers.config.json<br/>opencode-go, openrouter, google, kimi, deepseek, glm, lmstudio"]
  ORT["OpenRouter audio/speech<br/>Gemini TTS"]
  GEM["Gemini API directa<br/>TTS y Google Search"]
  TAV["Tavily<br/>search y extract"]
  NEWS["SearXNG, Bing News RSS y Google News RSS"]
  WEB["Webs de artículos"]
  LOGS["Logs de Fly.io (stdout)"]

  U -->|"formularios, mensajes del chat, claves de API, temas, ajustes"| P0
  P0 -->|"HTML, JSON, audio, cues, cookies germar_session y germar_lang"| U
  U -.->|"credenciales, solo en la web del proveedor"| IDP
  P0 -->|"code, code_verifier, credenciales del cliente"| IDP
  IDP -->|"id_token: email, email_verified, name, picture"| P0
  P0 -->|"prompts: texto de la sesión, notas, historial; clave en cabecera"| CHAT
  CHAT -->|"respuesta en streaming o JSON, lista de modelos"| P0
  P0 -->|"texto alemán por parte, voz, modelo, clave"| ORT
  ORT -->|"PCM 24 kHz mono"| P0
  P0 -->|"prompt de investigación, texto para TTS, clave"| GEM
  GEM -->|"notas, fuentes, audio en base64"| P0
  P0 -->|"consulta, ventana de fechas, URL a extraer, clave"| TAV
  TAV -->|"resultados y texto extraído"| P0
  P0 -->|"consulta e idioma"| NEWS
  NEWS -->|"título, enlace, fecha, descripción"| P0
  P0 -->|"GET de la URL que elige el modelo"| WEB
  WEB -->|"HTML, máx. 2 MB"| P0
  P0 -->|"líneas de consola, errores con el objeto completo"| LOGS
```

Las claves nunca vuelven al navegador ni viajan en una URL, y el correo no llega a ningún proveedor de IA ni buscador. Paga la clave que guardó cada usuario; las variables de entorno solo cubren al propietario. Ojo con los logs: varias rutas (`chat.ts`, `comprehension/*`, `translate.ts`, la cola de generación) hacen `console.error` del error completo, y los errores del AI SDK incluyen el cuerpo de la petición, es decir, el prompt con el texto de la sesión o el historial del chat.

### Lector → vocabulario

```mermaid
flowchart LR
    U["Usuario"]
    P1(["1 · Seleccionar texto<br/>BilingualReader"])
    P2(["2 · Popover: Guardar, Traducir o Gramática<br/>SelectionPopover"])
    P3(["3 · Frase cloze en el navegador<br/>buildCloze, sin IA"])
    P4(["4 · Traducir o explicar en el cajón<br/>chat del tutor"])
    P5(["5 · Guardar la respuesta como ai_note<br/>StudyDrawer"])
    P6(["6 · POST /api/vocabulary<br/>validación y tope de 20.000 palabras"])
    P7(["7 · insertWord y recordActivity<br/>una transacción"])
    P8(["8 · PATCH /api/vocabulary/:id"])
    P9(["9 · Palabras de la sesión<br/>cajón y /vocab"])
    D1[("vocabulary")]
    D2[("practice_log")]
    AI["Proveedor de IA"]

    U -->|"selecciona texto"| P1
    P1 -->|"text, language, posición"| P2
    U -->|"elige una acción"| P2
    P2 -->|"Guardar: palabra y párrafo"| P3
    P3 -->|"word, language, cloze_sentence"| P6
    P2 -->|"Traducir o Gramática: texto e instrucción"| P4
    P4 -->|"instrucción, texto e historial → externo"| AI
    AI -->|"respuesta en streaming"| P4
    P4 -->|"respuesta, no se guarda sola"| U
    U -->|"pulsa Guardar en el cajón"| P5
    P5 -->|"word y ai_note"| P6
    P6 -->|"campos validados"| P7
    P7 -->|"fila nueva con SRS por defecto"| D1
    P7 -->|"words_added + 1"| D2
    D1 -->|"palabras por sesión"| P9
    P9 -->|"lista"| U
    U -->|"translation o context a mano"| P8
    P8 -->|"UPDATE translation, context"| D1
```

Guardar desde el popover no llama a ninguna IA: la frase cloze se calcula en el navegador. Traducir y explicar sí, pero a través del chat, y la respuesta solo se guarda (completa, en `ai_note`) si el usuario pulsa *Guardar*. `translation` y `context` nunca se rellenan solos: solo con el PATCH manual. Por eso el modo de repaso ES→DE, que filtra por `translation`, queda vacío salvo que el usuario escriba traducciones.

### Repaso espaciado y estadísticas

```mermaid
flowchart LR
    U["Usuario"]
    P1(["1 · Pendientes del usuario<br/>getDueWords, SSR de /practice"])
    P2(["2 · Cola en el navegador<br/>DE→ES, ES→DE o cloze"])
    P3(["3 · POST /api/vocabulary/:id con grade"])
    P4(["4 · SM-2<br/>applyReview en srs.ts"])
    P5(["5 · UPDATE y recordActivity<br/>una transacción"])
    P6(["6 · getStats<br/>racha, hoy, totales, 7 días"])
    D1[("vocabulary")]
    D2[("practice_log")]

    D1 -->|"palabras pendientes con su estado SRS"| P1
    P1 -->|"initialWords en las props de la isla"| P2
    P2 -->|"tarjeta"| U
    U -->|"again, hard, good o easy"| P3
    U -.->|"De nuevo: vuelve al final de la cola, solo en memoria"| P2
    P3 -->|"id y grade"| P4
    D1 -->|"ease_factor, interval_days, repetitions"| P4
    P4 -->|"nuevo estado SRS"| P5
    P5 -->|"ease_factor, interval_days, repetitions, due_at, last_reviewed"| D1
    P5 -->|"reviews + 1"| D2
    D1 -->|"total y pendientes"| P6
    D2 -->|"day, words_added, reviews"| P6
    P6 -->|"racha y contadores"| U
```

Los pendientes llegan ya en el HTML de `/practice`, y la cola se baraja y se reordena solo en memoria. Cada calificación pasa por `reviewWord`: SM-2 calcula el nuevo estado, se actualiza la fila y `practice_log` suma un repaso en la misma transacción. El día de `practice_log` usa la zona horaria del servidor, no la del usuario. Nada sale a terceros.

### Chat del tutor

```mermaid
flowchart LR
    U["Usuario"]
    LS[("localStorage<br/>modelo y esfuerzo de razonamiento")]
    M[("Historial del chat<br/>memoria del navegador")]
    P1(["1 · Armar la petición<br/>useChat"])
    P2(["2 · POST /api/chat<br/>sanitizeChatMessages: solo texto, topes"])
    F1[("feed: -de.md y referencia -es.md o -en.md")]
    P3(["3 · buildSystemPrompt<br/>máx. 6000 caracteres por columna"])
    D3[("provider_credentials")]
    P4(["4 · getModel<br/>clave del usuario o del propietario"])
    P5(["5 · streamText"])
    AI["Proveedor de IA"]
    P6(["6 · Guardar respuesta como ai_note<br/>opcional"])
    D1[("vocabulary")]

    U -->|"pregunta o texto seleccionado"| P1
    LS -->|"providerId:modelId, reasoningEffort"| P1
    M -->|"historial completo"| P1
    P1 -->|"messages, modelo, sesión, idioma base"| P2
    P2 -->|"fecha y tema de la sesión"| P3
    F1 -->|"texto alemán y referencia"| P3
    P3 -->|"system prompt"| P5
    D3 -->|"clave descifrada en memoria"| P4
    P4 -->|"modelo"| P5
    P2 -->|"mensajes"| P5
    P5 -->|"system prompt e historial → externo"| AI
    AI -->|"tokens en streaming"| P5
    P5 -->|"respuesta"| U
    P5 -.->|"respuesta añadida"| M
    U -->|"Guardar sobre una respuesta"| P6
    P6 -->|"ai_note"| D1
```

`/api/chat` no escribe nada: lee el texto de la sesión del feed, rehace el system prompt en cada turno y devuelve la respuesta en streaming. El historial vive solo en la memoria del navegador y se reenvía entero en cada turno, así que el coste crece con la conversación. `sanitizeChatMessages` deja pasar solo texto de usuario y asistente, con topes (200 mensajes, 8.000 caracteres por mensaje del usuario, 200.000 en total), y rechaza adjuntos y mensajes de sistema; la respuesta tiene un máximo de 8.192 tokens. La clave se descifra en el servidor y nunca vuelve al navegador.

### Comprensión auditiva y shadowing

```mermaid
flowchart LR
    U["Usuario"]
    F2[("feed: -partN.cues.json<br/>texto de la parte y tiempos")]
    P1(["1 · GET .../partN/cues"])
    P2(["2 · Sincronía frase-audio y bucle A-B<br/>ShadowingPlayer, solo navegador"])
    LS[("localStorage<br/>pausa por frase")]
    P3(["3 · POST generate-questions"])
    P4(["4 · POST evaluate-answer"])
    D3[("provider_credentials")]
    AI["Proveedor de IA"]
    M[("Preguntas y resultados<br/>memoria del navegador")]

    U -->|"abre una parte de audio"| P1
    F2 -->|"text y cues: offset, duration, text"| P1
    P1 -->|"JSON de cues"| P2
    P2 -->|"frase activa, velocidad, bucle"| U
    LS <-->|"autopause"| P2
    U -->|"modo, modelo, idioma base"| P3
    F2 -->|"texto alemán de la parte"| P3
    D3 -->|"clave"| P3
    P3 -->|"prompt con el texto alemán → externo"| AI
    U -->|"respuesta escrita, máx. 2000 caracteres"| P4
    F2 -->|"texto alemán como referencia"| P4
    D3 -->|"clave"| P4
    P4 -->|"pregunta, respuesta y texto alemán → externo"| AI
    AI -->|"JSON de preguntas o evaluación"| M
    M -->|"ejercicio y corrección"| U
```

El shadowing es solo de navegador: lee el `.cues.json` y sincroniza frases con `offset` y `duration`; solo la pausa por frase persiste. La comprensión no escribe en la DB ni en el feed: el servidor lee el texto de la parte (el navegador no lo envía), lo manda a la IA con la pregunta o la respuesta y devuelve el JSON validado, que se pierde al recargar.

### Traducción bajo demanda de una sesión

```mermaid
flowchart LR
    U["Usuario"]
    P1(["1 · POST .../translate<br/>idioma y modelo"])
    F1[("feed: -de.md")]
    F2[("feed: -es.md o -en.md")]
    P2(["2 · ¿Ya existe?<br/>se devuelve sin IA"])
    P3(["3 · Cuota de disco<br/>solo no propietarios, 250 MB"])
    P4(["4 · Quitar la sección de gramática"])
    D3[("provider_credentials")]
    P5(["5 · translateGermanToReference<br/>JSON validado, máx. 2 intentos"])
    AI["Proveedor de IA"]
    P6(["6 · Escritura atómica<br/>.tmp-translate- y rename"])

    U -->|"es o en, modelo"| P1
    P1 --> P2
    F2 -->|"traducción guardada"| P2
    P2 -->|"HTML"| U
    P2 -->|"no existe"| P3
    P3 -->|"cuota OK, o 429"| P5
    F1 -->|"texto alemán"| P4
    P4 -->|"texto sin gramática"| P5
    D3 -->|"clave"| P5
    P5 -->|"texto alemán → externo"| AI
    AI -->|"markdown traducido"| P5
    P5 -->|"markdown"| P6
    P6 -->|"archivo final"| F2
    P6 -->|"HTML"| U
```

El navegador solo envía el idioma y el modelo: el servidor lee el `-de.md` del feed del usuario. La traducción se queda en el feed para siempre como caché, y desde entonces es también la referencia que el chat del tutor manda al modelo. No hay tabla ni registro de uso.

### Claves de API

```mermaid
flowchart LR
  U["Usuario (navegador)"]
  P1(["1 · PUT o DELETE<br/>/api/settings/providers/:providerId"])
  P2(["2 · setProviderKey<br/>cifrado AES-256-GCM"])
  ENV[("Variables de entorno<br/>SECRETS_KEY y claves del propietario")]
  D1[("provider_credentials<br/>api_key_enc, key_hint")]
  P3(["3 · resolveProviderKey<br/>DB y, solo propietario, entorno"])
  P4(["4 · GET /api/settings/providers<br/>estado sin secretos"])
  P5(["5 · POST .../test<br/>probar conexión"])
  P6(["6 · getModel, TTS, búsqueda"])
  EXT["Proveedores y servicios externos"]

  U -->|"clave en claro, solo en el JSON del PUT"| P1
  P1 -->|"clave validada"| P2
  ENV -->|"SECRETS_KEY"| P2
  P2 -->|"api_key_enc y key_hint (últimos 4)"| D1
  U -->|"DELETE"| P1
  P1 -->|"borra la fila"| D1
  D1 -->|"api_key_enc"| P3
  ENV -->|"variable del proveedor"| P3
  P3 -->|"clave en claro, solo en memoria"| P6
  P6 -->|"clave en cabecera, nunca en la URL → externo"| EXT
  U -->|"probar, sin enviar la clave"| P5
  P5 -->|"pide la clave efectiva"| P3
  P5 -->|"petición mínima → externo"| EXT
  P5 -->|"categoría: auth, rate_limit, network o unknown"| U
  U -->|"listar"| P4
  D1 -->|"key_hint, updated_at"| P4
  P4 -->|"hasKey, source, keyHint"| U
```

La clave viaja en claro una sola vez, en el PUT. Se cifra con AES-256-GCM (clave derivada de `SECRETS_KEY`) y se guarda con un `key_hint` de 4 caracteres en claro. Cada uso la descifra en memoria, sin caché. *Probar conexión* gasta un poco: en algunos proveedores hace una completion real y en Tavily una búsqueda, con la clave de quien pulsa.

### Preferencias y ajustes de generación

```mermaid
flowchart LR
  U["Usuario (navegador)"]
  C1[("Cookie germar_lang<br/>1 año")]
  LS[("localStorage<br/>modelo, esfuerzo, pausa por frase, tema")]
  P1(["1 · PUT /api/preferences"])
  P2(["2 · PUT /api/generation/settings"])
  D2[("app_settings<br/>preferences y generation, JSON")]
  P3(["3 · resolveRequestLanguage<br/>DB, luego cookie, luego es"])
  P4(["4 · Cola y scheduler"])
  P5(["5 · Chat, comprensión y traducción"])
  EXT["Proveedores de IA, TTS y búsqueda"]

  U -->|"baseLanguage es o en"| P1
  P1 -->|"cookie"| C1
  P1 -->|"preferences, con sesión o en modo basic/none"| D2
  U -->|"modelo, hora, zona, nivel, voz, TTS, búsqueda"| P2
  P2 -->|"generation validado"| D2
  C1 -->|"germar_lang"| P3
  D2 -->|"preferences.baseLanguage"| P3
  P3 -->|"idioma de la página"| U
  D2 -->|"ajustes de generación"| P4
  P4 -->|"modelo, voz, proveedor de TTS y de búsqueda → externo"| EXT
  LS -->|"modelo y esfuerzo"| U
  U -->|"modelo elegido en el navegador"| P5
  P5 -->|"llamada con ese modelo → externo"| EXT
```

El idioma vive en dos sitios: la cookie `germar_lang`, que sirve sin sesión, y `app_settings` cuando hay sesión (en modo basic o none, como propietario). Los ajustes de generación los lee la cola; el chat, la comprensión y la traducción usan en cambio el modelo que manda el navegador, guardado en localStorage.

### Contenido generado: investigación y texto

```mermaid
flowchart LR
  T[("generation_topics<br/>name, instructions, days")]
  S[("app_settings generation<br/>modelo, zona, hora, nivel, búsqueda")]
  P1(["1 · Disparo<br/>scheduler o botón, cola en memoria"])
  R[("generation_runs<br/>status, step, log, error")]
  P2(["2 · Investigación<br/>Google grounding o bucle con herramientas"])
  P3(["3 · Búsqueda<br/>Tavily, SearXNG, Bing RSS, Google News RSS"])
  P4(["4 · Lectura de artículos<br/>Tavily Extract o GET con guardia SSRF"])
  P5(["5 · Redacción ES o EN"])
  P6(["6 · Traducción a DE y gramática"])
  LLM["Proveedor de chat elegido"]
  GG["Gemini: Google Search y URL Context"]
  SRCH["Tavily, SearXNG y RSS de noticias"]
  WEB["Webs de artículos"]

  T -->|"nombre, indicaciones, días"| P1
  S -->|"zona, hora, ajustes del run"| P1
  P1 -->|"fila running, paso y log"| R
  P1 -->|"tema, fecha, ajustes"| P2
  P2 -->|"tema, indicaciones, fecha → externo"| LLM
  LLM -->|"llamadas a herramientas, notas"| P2
  P2 -->|"prompt de investigación → externo"| GG
  GG -->|"notas y fuentes"| P2
  P2 -->|"consulta e idioma"| P3
  P3 -->|"consulta → externo"| SRCH
  SRCH -->|"resultados"| P3
  P3 -->|"hasta 8 resultados"| P2
  P2 -->|"URL elegida por el modelo"| P4
  P4 -->|"URL → externo"| SRCH
  P4 -->|"GET si Tavily no da texto"| WEB
  WEB -->|"HTML, máx. 2 MB"| P4
  P4 -->|"texto del artículo, máx. 6000 caracteres"| P2
  P2 -->|"notas y fuentes"| P5
  P5 -->|"tema, notas, fuentes → externo"| LLM
  LLM -->|"artículo de referencia"| P5
  P5 -->|"texto de referencia"| P6
  P6 -->|"referencia, nivel → externo"| LLM
  LLM -->|"markdown alemán y gramática"| P6
  P2 -->|"consultas, dominios leídos, errores"| R
```

Hasta la fase de archivos, todo vive en memoria: notas, artículos y textos. Lo que persiste a estas alturas es la fila de `generation_runs`. Su `log` guarda las consultas, los dominios leídos y los errores tal cual; la columna `error` sí se redacta (`toShortError`), pero solo quita valores de variables de entorno y patrones como `Bearer` o `sk-`. Salen a terceros el tema, sus indicaciones, las consultas a buscadores y las URLs que el modelo decide leer.

### Contenido generado: audio y publicación

```mermaid
flowchart LR
  IN(["Desde la fase anterior<br/>referencia, DE, gramática, notas"])
  P7(["7 · Texto de voz<br/>sin gramática, partes de 2000 a 2500"])
  P8(["8 · Síntesis por parte<br/>alineación y reintentos"])
  TTS["OpenRouter audio/speech o Gemini directo"]
  P9(["9 · PCM a MP3 48k con ffmpeg<br/>y .cues.json"])
  TMP[("Temporales .tmp-runId-*<br/>en el feed")]
  P10(["10 · commitFiles<br/>renombra, .md al final"])
  P11(["11 · Fallo<br/>borra temporales"])
  F1[("feed: -es.md o -en.md")]
  F2[("feed: -de.md")]
  F3[("feed: -research.md")]
  F4[("feed: -partN.ogg (MP3)")]
  F5[("feed: -partN.cues.json")]
  F6[("feed: .last-session.json")]
  R[("generation_runs")]

  IN -->|"markdown de referencia, DE e investigación"| TMP
  IN -->|"texto DE"| P7
  P7 -->|"partes"| P8
  P8 -->|"texto de la parte, voz, modelo → externo"| TTS
  TTS -->|"PCM 24 kHz mono"| P8
  P8 -->|"PCM y tiempos por frase"| P9
  P9 -->|"partN.ogg y partN.cues.json"| TMP
  TMP --> P10
  P10 --> F1
  P10 --> F2
  P10 --> F3
  P10 --> F4
  P10 --> F5
  P10 --> F6
  P10 -->|"success y session_topic"| R
  P8 -->|"error"| P11
  P10 -->|"error al renombrar, rollback"| P11
  P11 -->|"borra .tmp-runId-*"| TMP
  P11 -->|"error y log"| R
```

El PCM y los tiempos por frase solo viven en memoria; persisten los `.ogg`, los `.cues.json` (con el texto de cada parte), los `.md` y `.last-session.json`. Si el proceso se corta a mitad, `recoverInterruptedRuns` marca el run como error, pero los temporales se quedan en el feed (cuentan para la cuota y aparecen en `/admin`).

### Identidad

```mermaid
flowchart LR
  U["Usuario (navegador)"]
  IDP["Auth0 o Google (OIDC)"]
  AVA["CDN de avatares"]
  C1[("Cookies OAuth<br/>state, code_verifier, next; 10 min")]
  C2[("Cookie germar_session<br/>token, HttpOnly, 30 días")]
  P1(["1 · Inicio de sesión<br/>state y PKCE S256"])
  P2(["2 · Callback<br/>canje y validación de claims"])
  P3(["3 · Crear sesión<br/>token de 256 bits, guarda su sha256"])
  D1[("auth_sessions<br/>sha256, email, name, picture, expires_at")]
  P4(["4 · Middleware<br/>valida y renueva"])
  P5(["5 · resolveUserIdForEmail<br/>propietario = default, resto = correo"])
  D2[("Seis tablas con user_id")]
  F1[("Feed: raíz o .users/sha256-24")]
  P6(["6 · Logout"])

  U -->|"/auth/auth0 o /auth/google"| P1
  P1 -->|"state, code_verifier, next"| C1
  U -.->|"credenciales, solo en la web del proveedor"| IDP
  IDP -->|"code y state"| U
  U -->|"callback con code y state"| P2
  C1 -->|"cookies de un solo uso"| P2
  P2 -->|"code y code_verifier → externo"| IDP
  IDP -->|"id_token: email, name, picture"| P2
  P2 -->|"email en minúsculas, name, picture"| P3
  P3 -->|"fila nueva; borra la anterior"| D1
  P3 -->|"token en Set-Cookie"| C2
  C2 -->|"cookie en cada petición"| P4
  P4 -->|"sha256 del token"| D1
  D1 -->|"email, name, picture"| P4
  P4 -->|"email"| P5
  P5 -->|"userId"| D2
  P5 -->|"userId"| F1
  P4 -->|"nombre, email y URL de la foto en el HTML"| U
  U -->|"pide la foto"| AVA
  U -->|"POST /auth/logout"| P6
  P6 -->|"DELETE de la fila"| D1
  P6 -->|"borra la cookie"| U
```

Los datos personales que guarda la app son el correo, el nombre y la foto del proveedor de identidad, en `auth_sessions`, y el correo en minúsculas como `user_id` en seis tablas. El correo no sale a IA, buscadores ni logs. No hay borrado de cuenta: quitar un correo de `ALLOWED_EMAILS` le cierra el acceso pero no borra su vocabulario, sus claves ni su feed, y `generation_runs` no se purga nunca.

### Qué dato va a dónde

| Dato | Dónde se guarda | A quién se envía |
|---|---|---|
| Correo, nombre y foto | `auth_sessions` (30 días); el correo es `user_id` en seis tablas | Solo al navegador del usuario; la foto la pide el navegador a la CDN |
| Token de sesión | Cookie `germar_session` (HttpOnly); su sha256 en `auth_sessions` | Solo al navegador del usuario |
| Claves de API | `provider_credentials.api_key_enc` (AES-256-GCM) | Al proveedor de esa clave, en cabecera; nunca al navegador |
| Pista de la clave (últimos 4) | `provider_credentials.key_hint`, en claro | Al navegador, en Ajustes |
| Claves del entorno y `SECRETS_KEY` | Secrets de Fly; nunca en la DB | Solo a su proveedor, y solo para el propietario |
| Texto de la sesión (DE, ES, EN) | Feed: `.md` y el campo `text` de cada `.cues.json` | Al proveedor de chat, comprensión, traducción y TTS |
| Historial del chat | Memoria del navegador; `vocabulary.ai_note` si se guarda | Al proveedor de chat, completo en cada turno |
| Nombre e indicaciones del tema | `generation_topics`, `generation_runs.topic_name` | Al LLM, a Google grounding y a los logs de Fly |
| Consultas de búsqueda | `generation_runs.log` y `-research.md` | A Tavily, SearXNG, Bing News y Google News |
| Vocabulario y repasos | `vocabulary`, `practice_log` | A nadie; salvo `ai_note`, que ya venía de la IA |
| Idioma y ajustes | Cookie `germar_lang`, `app_settings` | Los ajustes de generación, al proveedor elegido (modelo y voz) |
| Errores | `generation_runs.error` (redactado) y `log` (sin redactar) | A la UI del usuario y, con el objeto completo, a los logs de Fly |

