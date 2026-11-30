# German Learning Feed

Entorno de estudio de alemán para hispanohablantes sobre un feed bilingüe (DE/ES) con audio. La app puede **generar** su propio feed (`/generation`, programado por temas y días) y también lee el que haya en disco, incluido el de hermes (sistema externo, legado).

- Lector bilingüe con selección de texto → guardar, traducir o explicar gramática con IA
- Chat tutor con IA (proveedores OpenAI-compatibles: OpenRouter, DeepSeek, LM Studio…)
- Vocabulario con repaso espaciado (SM-2), tarjetas cloze y modos DE→ES / ES→DE
- Shadowing con transcripción sincronizada, AB-loop y pausa automática por frase
- Comprensión auditiva con preguntas generadas por IA
- Generación de sesiones (`/generation`): noticias, texto DE/ES y audio con voz de **Gemini TTS vía OpenRouter**, con sincronización por frase para el shadowing

Stack: Astro 6 (SSR, adaptador Node) · React 19 · Tailwind 4 · better-sqlite3 · Vercel AI SDK.

## Desarrollo

```bash
npm install
cp .env.example .env   # añade al menos una API key (OPENROUTER_API_KEY para generar audio)
npm run dev            # http://localhost:4321
```

> **Login en local: usa siempre el puerto 4321.** Es el único puerto de localhost registrado en Auth0 (Allowed Callback URLs y Allowed Logout URLs). Si 4321 está ocupado, `astro dev` arranca en otro puerto (4322…) y el login falla con *Callback URL mismatch*: libera el 4321 o añade en Auth0 `http://localhost:<puerto>/auth/auth0/callback` y `http://localhost:<puerto>/login`. En localhost, Auth0 siempre muestra una pantalla de consentimiento; es normal.

Sin hermes puedes apuntar al feed de ejemplo de los tests:

```bash
FEED_OUTPUT_DIR="$PWD/tests/fixtures/output" npm run dev
```

## Variables de entorno

Ver [`.env.example`](.env.example).

| Variable | Para qué |
|---|---|
| `FEED_OUTPUT_DIR` | Carpeta del feed (`.md`, `.ogg`, `.cues.json`). Por defecto `~/.hermes/cron/output/german-news-feed` |
| `DATA_DIR` | Carpeta de la base SQLite (`vocab.db`). Por defecto `~/.germar-tutor/data` |
| `AUTH0_DOMAIN` / `AUTH0_CLIENT_ID` / `AUTH0_CLIENT_SECRET` | Login con Auth0 (el que usa producción; tiene prioridad sobre Google). Callback: `${APP_URL}/auth/auth0/callback`. En local, solo en el puerto 4321 (ver *Desarrollo*) |
| `OWNER_EMAIL` | Correo del propietario: conserva el feed raíz y los datos de la instalación monousuario |
| `ALLOW_PUBLIC_SIGNUP` | `1` = cualquier cuenta con correo verificado puede registrarse (cada una con sus datos aislados) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Login con Google (alternativa a Auth0). Redirect URI: `${APP_URL}/auth/google/callback` |
| `ALLOWED_EMAILS` | Emails con acceso, separados por comas. Vacía = nadie entra |
| `APP_URL` | URL pública de la app (p. ej. `https://tutor.tudominio.com`) |
| `APP_PASSWORD` / `APP_USER` | Alternativa sin Google: HTTP Basic para toda la app. En producción, sin Google ni `APP_PASSWORD` la app responde 503 |
| `OPENROUTER_API_KEY` | Gemini TTS para generar el audio (sin ella no hay audio) y modelos de OpenRouter. También se puede guardar en `/settings` |
| `TAVILY_API_KEY` | Búsqueda y extracción de noticias para la generación. Opcional; también se puede guardar en `/settings` |
| `SEARXNG_URL` | Tu propio SearXNG (p. ej. `http://localhost:8888`), segundo en la cadena de noticias: Tavily → SearXNG → RSS. Opcional; debe permitir `format=json` |
| `SECRETS_KEY` | Cifra las claves guardadas en `/settings`. Obligatoria en producción; no la cambies |
| `*_API_KEY` | Claves de los proveedores definidos en `providers.config.json` |

## Producción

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

## Arquitectura

Diagramas de la arquitectura en [`ARCHITECTURE.md`](ARCHITECTURE.md); el mapa del código para agentes, en [`AGENTS.md`](AGENTS.md).

## Pull requests

`main` está protegida por un ruleset: nada de push directo, todo entra por PR, y para mergear tienen que pasar *Typecheck and tests*, *Diagrama en la descripción* y el estado *Claude review*, y no puede quedar ninguna conversación de review abierta.

**Review de Claude.** Claude revisa cada PR al abrirlo y deja los hallazgos como hilos en línea. Después de arreglarlos, haz push y pon la etiqueta `claude-review`: la re-review comprueba cada hilo contra el código, resuelve los arreglados, revisa los commits nuevos y quita la etiqueta. Cada push deja el estado *Claude review* en pendiente hasta la siguiente re-review. Cómo funciona y qué defensas tiene: [`ARCHITECTURE.md`](ARCHITECTURE.md) → *Review de PRs con Claude*.

Reglas del repo (detalle en [`AGENTS.md`](AGENTS.md) → *Pull requests*):

- **Cada PR lleva en su descripción un diagrama Mermaid de lo que modifica.** La plantilla de PR tiene el hueco; el check `PR rules` falla si falta o si el bloque está vacío. Para PRs triviales (erratas, dependencias), etiqueta `sin-diagrama`.
- **Si un PR cambia la arquitectura, actualiza [`ARCHITECTURE.md`](ARCHITECTURE.md)** en el mismo PR.
