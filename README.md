# German News Feed UI

Interfaz web local para leer y escuchar los feeds bilingues generados por el cronjob `german-news-feed`.

## Desarrollo

```bash
npm install
npm run dev
```

Abre http://localhost:4321/

## Variables de entorno

```bash
FEED_OUTPUT_DIR=/home/cesardiaz/.hermes/cron/output/german-news-feed
```

## Produccion

```bash
npm run build
node dist/server/entry.mjs
```

## Tests

```bash
npm test
```
