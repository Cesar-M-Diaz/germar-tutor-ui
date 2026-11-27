/**
 * Acceso por contraseña (HTTP Basic) para toda la app: páginas, API y audio.
 *
 * - Con APP_PASSWORD definida y no vacía, cada petición debe llevar
 *   `Authorization: Basic` con esa contraseña. El usuario se ignora salvo que
 *   APP_USER esté definida.
 * - Sin APP_PASSWORD no se exige nada (desarrollo local). Si en ese estado
 *   llega tráfico que parece exterior (host no local o cabeceras de proxy),
 *   se avisa una vez por proceso.
 *
 * Se usa un tipo importado de 'astro' (borrado en compilación) en lugar de
 * `defineMiddleware` de 'astro:middleware': ese módulo virtual solo existe
 * dentro de Astro y vitest no puede importar este archivo si lo usa.
 */
import type { MiddlewareHandler } from 'astro';
import { createHash, timingSafeEqual } from 'node:crypto';

/** Variables de entorno que controlan el acceso (ver .env.example). */
export interface AuthEnv {
  APP_PASSWORD?: string;
  APP_USER?: string;
}

const REALM = 'germar-tutor';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const BASIC_RE = /^Basic\s+([A-Za-z0-9+/]+={0,2})\s*$/i;

let warnedExposed = false;

/** SHA-256: ambos lados de la comparación miden 32 bytes, sin fugar longitudes. */
function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

/** Decodifica `Basic <base64(usuario:contraseña)>`. Devuelve null si está mal formado. */
function parseBasic(header: string | null): { user: string; pass: string } | null {
  const match = header ? BASIC_RE.exec(header) : null;
  if (!match) return null;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const sep = decoded.indexOf(':');
  if (sep === -1) return null;
  return { user: decoded.slice(0, sep), pass: decoded.slice(sep + 1) };
}

/**
 * Decide si la petición puede continuar. Devuelve null si se permite, o la
 * respuesta 401 con el desafío Basic si no. Sin APP_PASSWORD no exige nada.
 */
export function checkAuth(request: Request, env: AuthEnv = process.env): Response | null {
  const password = env.APP_PASSWORD;
  if (!password) return null;

  const creds = parseBasic(request.headers.get('authorization'));
  // Ambas comparaciones se evalúan siempre, sin cortocircuito entre usuario y contraseña.
  const passOk = creds !== null && safeEqual(creds.pass, password);
  const userOk = !env.APP_USER || (creds !== null && safeEqual(creds.user, env.APP_USER));
  if (passOk && userOk) return null;

  return new Response('Autenticación requerida.', {
    status: 401,
    headers: {
      'WWW-Authenticate': `Basic realm="${REALM}", charset="UTF-8"`,
      'Content-Type': 'text/plain; charset=utf-8',
    },
  });
}

/** Avisa (una vez por proceso) si llega tráfico exterior sin APP_PASSWORD. */
function warnIfExposedWithoutPassword(request: Request, env: AuthEnv): void {
  if (warnedExposed || env.APP_PASSWORD) return;
  const host = (request.headers.get('host') ?? new URL(request.url).host)
    .toLowerCase()
    .replace(/:\d+$/, '');
  const proxied = request.headers.has('x-forwarded-for') || request.headers.has('forwarded');
  if (!proxied && LOCAL_HOSTS.has(host)) return;
  warnedExposed = true;
  console.warn(
    '[auth] APP_PASSWORD is not set and the app is receiving non-local traffic (tunnel or proxy). ' +
      'Set APP_PASSWORD (and optionally APP_USER) before exposing the app.',
  );
}

export const onRequest: MiddlewareHandler = async (context, next) => {
  warnIfExposedWithoutPassword(context.request, process.env);
  const denied = checkAuth(context.request, process.env);
  if (denied) return denied;
  return next();
};
