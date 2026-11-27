# German Learning Feed

Entorno de estudio de alemán para hispanohablantes sobre un feed bilingüe (DE/ES) con audio, generado por un sistema externo (hermes). La app **lee** el feed del disco; no lo genera.

- Lector bilingüe con selección de texto → guardar, traducir o explicar gramática con IA
- Chat tutor con IA (proveedores OpenAI-compatibles: OpenRouter, DeepSeek, LM Studio…)
- Vocabulario con repaso espaciado (SM-2), tarjetas cloze y modos DE→ES / ES→DE
- Shadowing con transcripción sincronizada, AB-loop y pausa automática por frase
- Comprensión auditiva con preguntas generadas por IA

Stack: Astro 6 (SSR, adaptador Node) · React 19 · Tailwind 4 · better-sqlite3 · Vercel AI SDK.

## Desarrollo

```bash
npm install
cp .env.example .env   # añade al menos una API key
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
| `APP_PASSWORD` / `APP_USER` | HTTP Basic auth para toda la app. **Obligatoria si la expones fuera de localhost** (tunnel, servidor) |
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
