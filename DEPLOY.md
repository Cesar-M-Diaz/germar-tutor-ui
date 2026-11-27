# Despliegue en Fly.io

Esta guía despliega germar-tutor en Fly.io con **una sola máquina** (`shared-cpu-1x`, 256 MB de RAM) y **un volumen de 3 GB**, dentro del plan gratuito *legacy Hobby*. Está pensada para no pagar nada. La sección [Costes y límites](#6-costes-y-límites-plan-legacy-hobby) indica exactamente qué empezaría a cobrarse.

## Arquitectura

- Un proceso Node (`node dist/server/entry.mjs`) sirve la web y la API. La imagen está en `Dockerfile` e incluye `ffmpeg`, que codifica a MP3 el audio generado con Gemini TTS (vía OpenRouter).
- Un volumen `germar_data` montado en `/data`:
  - `/data/feed`: el feed (`.md`, `.ogg`, `.cues.json`, `.last-session.json`). Variable `FEED_OUTPUT_DIR`.
  - `/data/db`: la base SQLite `vocab.db`. Variable `DATA_DIR`.
- Una sola máquina, siempre encendida (`auto_stop_machines = "off"`): el programador genera contenido cada día.
- Zona horaria `Europe/Berlin`: las rachas y los horarios usan hora local.
- Health check: `GET /api/health`, que responde 200 mientras la base funciona.
- La configuración no secreta está en `fly.toml`. Los secretos se guardan con `fly secrets` y nunca van al repositorio.

## 1. Prerrequisitos

```bash
curl -L https://fly.io/install.sh | sh
fly auth login
```

No necesitas Docker en tu equipo: `fly deploy --remote-only` construye la imagen en Fly.

## 2. Primera vez, en este orden

Los nombres de app son globales en Fly. Si `germar-tutor` ya está cogido, elige otro, cámbialo en `app = "..."` de `fly.toml` y en `FLY_APP` al usar el script de migración.

### 2.1 App y volumen

```bash
fly apps create germar-tutor
fly volumes create germar_data --region fra --size 3 -a germar-tutor
```

El volumen usa todo el límite gratuito: 3 GB en total entre todos los volúmenes de la organización. Un volumen se puede ampliar con `fly volumes extend`, pero no reducir, y cada GB por encima del límite se factura.

### 2.2 Secretos

Genera la clave de cifrado **una sola vez** y guárdala en un gestor de contraseñas:

```bash
openssl rand -base64 32
```

Después guarda los secretos sin desplegar (`--stage`):

```bash
fly secrets set --stage -a germar-tutor \
  SECRETS_KEY='<salida de openssl>' \
  GOOGLE_CLIENT_ID='<id de cliente>' \
  GOOGLE_CLIENT_SECRET='<secreto de cliente>' \
  ALLOWED_EMAILS='tu@correo.com' \
  APP_URL='https://germar-tutor.fly.dev'
```

| Variable | Obligatoria | Para qué |
|---|---|---|
| `SECRETS_KEY` | Sí | Clave de 32 bytes en base64 que cifra las API keys guardadas en `/settings` (OpenRouter, OpenCode Go, Tavily). **Debe ser siempre la misma: si la cambias, las claves ya guardadas dejan de descifrarse** y tendrás que volver a introducirlas en `/settings`. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Sí | Login con Google (sección 4). |
| `ALLOWED_EMAILS` | Sí | Correos que pueden entrar, separados por comas. Con la lista vacía no entra nadie. |
| `APP_URL` | Sí | URL pública sin barra final. Con ella se forma la URI de redirección de Google. |
| `OPENROUTER_API_KEY` | No | Gemini TTS para el audio y los modelos de OpenRouter. **Sin ella no hay audio**: defínela aquí o guárdala en `/settings`. |
| `TAVILY_API_KEY` | No | Búsqueda y extracción de noticias para la generación. También se puede guardar en `/settings`. Sin ella se usa SearXNG (si lo configuras) o el RSS. |
| `OPENCODE_GO_API_KEY` | No | Clave de OpenCode Go. También se puede guardar en `/settings`. Las demás de `providers.config.json` se añaden igual. |

`--stage` guarda los secretos sin desplegar. El primer `fly deploy` los aplica.

### 2.3 Primer despliegue

```bash
fly deploy --remote-only -a germar-tutor
fly scale count 1 -a germar-tutor
fly status -a germar-tutor
```

`fly scale count 1` deja una única máquina. Un volumen solo puede estar adjunto a una máquina a la vez.

### 2.4 Migrar tus datos locales

Hazlo antes de usar la app desplegada y antes de guardar claves en `/settings`:

```bash
scripts/migrate-feed-to-fly.sh --dry-run   # muestra el plan; no llama a Fly
scripts/migrate-feed-to-fly.sh             # pide confirmación y aplica
```

Variables opcionales: `FLY_APP` (por defecto `germar-tutor`), `FEED_SRC` (por defecto `~/.hermes/cron/output/german-news-feed`) y `DB_SRC` (por defecto `~/.germar-tutor/data/vocab.db`). Con `--yes` no pide confirmación. `--help` muestra la cabecera del script.

Qué hace:
- Empaqueta el feed sin `*.ogg.bak` ni los audios legacy `*-aN.ogg`, y la base con `sqlite3 .backup` (copia consistente).
- Copia al volumen solo los ficheros del feed que no existan ya. Nunca sobrescribe lo que hay en remoto.
- Reemplaza la `vocab.db` remota **solo si está vacía**. La app crea una vacía en cuanto arranca, así que el criterio es el contenido y no la fecha. Si ya tiene datos, no la toca salvo que uses `--force-db`, y en ese caso guarda una copia antes.
- Reinicia la app cuando cambia la base, para que la abra.
- No modifica tus ficheros locales.

Si tu base local tiene API keys guardadas, usa **la misma** `SECRETS_KEY` en Fly. Si no, esas claves no se podrán descifrar y tendrás que volver a introducirlas.

### 2.5 Comprobar

```bash
curl -i https://germar-tutor.fly.dev/api/health
fly logs -a germar-tutor
```

Debe responder `200` con `{"status":"ok", ...}`.

## 3. Dominio propio

```bash
fly certs add tutor.<tu-dominio> -a germar-tutor
fly ips list -a germar-tutor
fly certs check tutor.<tu-dominio> -a germar-tutor
```

En tu proveedor DNS crea una de estas dos opciones:
- `CNAME tutor` apuntando a `germar-tutor.fly.dev` (si tu DNS permite CNAME en subdominios), o
- registros `A` y `AAAA` con las IPs de `fly ips list`. La IPv4 compartida está incluida. Una IPv4 dedicada cuesta 2 USD/mes y no la necesitas.

Cuando el certificado esté listo, apunta la app a tu dominio. Este comando **sin** `--stage` reinicia la app para aplicar el cambio:

```bash
fly secrets set -a germar-tutor APP_URL=https://tutor.<tu-dominio>
```

Después añade la nueva URI de redirección en Google (sección 4).

## 4. Cliente OAuth de Google

1. Abre Google Cloud Console → **APIs y servicios → Credenciales**.
2. Pulsa **Crear credenciales → ID de cliente de OAuth** y elige el tipo **Aplicación web**.
3. En **URI de redirección autorizados** añade estas dos:
   - `https://tutor.<tu-dominio>/auth/google/callback` (o `https://germar-tutor.fly.dev/auth/google/callback` si aún no tienes dominio propio)
   - `http://localhost:4321/auth/google/callback` (desarrollo local)
4. Copia el ID y el secreto del cliente a `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET` con `fly secrets set`.
5. Si la pantalla de consentimiento está en modo **Prueba**, añade tu cuenta en **Usuarios de prueba**. Si no lo haces, Google no te dejará entrar.

La URI tiene que coincidir exactamente con `APP_URL` + `/auth/google/callback`: mismo protocolo y mismo dominio, sin barra final.

## 5. Despliegue desde GitHub

- `.github/workflows/ci.yml`: comprobación de tipos (`astro check`) y tests, en cada push y en cada PR.
- `.github/workflows/deploy.yml`: al hacer push a `main` (o a mano desde la pestaña Actions) ejecuta CI y, si pasa, despliega con `flyctl deploy --remote-only`. Dos despliegues nunca se solapan.

Crea un token que sirva solo para esta app:

```bash
fly tokens create deploy -a germar-tutor
```

Guárdalo en GitHub: repositorio → **Settings → Secrets and variables → Actions → New repository secret**, con el nombre `FLY_API_TOKEN`. Si tienes `gh` instalado: `gh secret set FLY_API_TOKEN`.

Para revocarlo: `fly tokens list` y después `fly tokens revoke <id>`.

## 6. Costes y límites (plan legacy Hobby)

Incluido gratis en tu plan, según la documentación de Fly:
- Hasta **3 VMs** `shared-cpu-1x` de **256 MB**.
- **3 GB de volumen en total**, sumando todos los volúmenes de la organización.
- **100 GB de salida** al mes en Norteamérica y Europa.
- Una IPv4 compartida por app y IPv6, sin coste.

Esta app usa **una VM de 256 MB y 3 GB de volumen**, así que queda dentro de lo gratis.

**Ojo:** la app `vshorten` también cuenta dentro de esas 3 VMs. Revisa cuántas máquinas tiene con `fly machine list -a vshorten`.

Empezaría a cobrarse si:
- La VM pasa de 256 MB. Por ejemplo, 512 MB cuestan 3,69 USD/mes según la tarifa pública de `shared-cpu-1x`.
- El volumen supera 3 GB en total. Cada GB extra cuesta 0,15 USD/mes.
- Tienes una segunda máquina de esta app, o más de 3 VMs entre todas tus apps. La más pequeña cuesta 2,19 USD/mes.
- Superas 100 GB de salida al mes en Norteamérica y Europa. Lo que pase de ahí se factura.
- Contratas una IPv4 dedicada (2 USD/mes) o guardas más de 10 GB de snapshots al mes (0,08 USD/GB-mes sobre el exceso).

Esta app no puede tener más de una máquina: SQLite y el volumen son de un solo proceso.

### Coste de la IA (aparte de Fly)

- **Audio:** Gemini TTS vía OpenRouter. Con el modelo por defecto, `google/gemini-3.8-flash-lite-tts`, cada sesión cuesta unos 0,08 USD, es decir, **unos 2 USD/mes**. Con `google/gemini-3.8-flash-tts` son **unos 3 USD/mes**.
- **Noticias:** Tavily tiene un plan gratuito de unos 1.000 créditos al mes. Cada sesión consume unos 15, así que da para unas 65 sesiones al mes.
- **Texto** (investigación, redacción en español y traducción): depende del modelo que elijas en la app y se factura por tokens en ese proveedor. Es la parte más variable.
- **SearXNG** es opcional. Si quisieras ejecutarlo en Fly, sería otra VM y contaría dentro de las 3 VMs gratuitas, cupo que `vshorten` también usa.

## 7. Copias de seguridad

Fly crea una copia (snapshot) diaria del volumen y la conserva 5 días por defecto.

```bash
fly volumes list -a germar-tutor                        # ID del volumen (vol_...)
fly volumes snapshots list <vol_id> -a germar-tutor     # snapshots disponibles
fly volumes snapshots create <vol_id> -a germar-tutor   # snapshot manual
```

Para una copia fuera de Fly:

```bash
mkdir -p backup
fly ssh sftp get /data/db/vocab.db ./backup/vocab.db -a germar-tutor
fly ssh sftp get /data/db/vocab.db-wal ./backup/vocab.db-wal -a germar-tutor
```

Lo más fiable son los snapshots. Una copia manual mientras la app escribe puede no ser consistente, porque los cambios recientes están en `vocab.db-wal`; copia siempre los dos ficheros juntos.

Restaurar (procedimiento **no probado** en este proyecto): crea un volumen nuevo desde un snapshot con `fly volumes create germar_data_restore --snapshot-id <vs_...> -s 3 -r fra -a germar-tutor`, cambia `source` en `[[mounts]]` de `fly.toml` por ese nombre y despliega.

## 8. Logs y diagnóstico

```bash
fly logs -a germar-tutor          # logs en directo
fly status -a germar-tutor        # estado de la máquina
fly ssh console -a germar-tutor   # shell dentro de la máquina
fly apps restart germar-tutor     # reinicio
```

## Notas técnicas

- **Una máquina:** SQLite y el volumen son de un solo proceso. Dos máquinas no pueden compartir el volumen.
- **Estrategia `immediate`:** `canary` y `bluegreen` no admiten volúmenes. `rolling` también funcionaría con una máquina, pero `immediate` la reemplaza sin esperar a los health checks. En cualquier caso, cada despliegue provoca unos segundos de caída.
- **Swap de 512 MB:** amortigua picos de memoria, por ejemplo durante la generación de contenido. No sustituye a la RAM.
- **Memoria de Node:** `NODE_OPTIONS=--max-old-space-size=192` limita el heap de JavaScript para que quepa en 256 MB.
- **Zona horaria:** `TZ=Europe/Berlin` (rachas y horarios en hora local).
- **ffmpeg en la misma VM:** la codificación MP3 corre como proceso hijo dentro de la VM de 256 MB y comparte su memoria con Node. Por eso solo se genera una sesión a la vez.
