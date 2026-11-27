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
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Login con Google (recomendado en producción). Redirect URI: `${APP_URL}/auth/google/callback` |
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

Más detalle de la arquitectura en [`AGENTS.md`](AGENTS.md).
