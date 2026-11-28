/**
 * Control de acceso de toda la app (páginas, API y audio). El modo lo decide
 * getAuthMode (src/lib/auth/config.ts):
 *
 * - 'google': sin sesión válida (cookie germar_session), las páginas redirigen a
 *   /login y la API responde 401 JSON. Con sesión expone context.locals.user y
 *   renueva la cookie cuando la sesión se extiende.
 * - 'basic': APP_PASSWORD con HTTP Basic (checkAuth, sin cambios).
 * - 'none': sin acceso configurado. Si llega tráfico exterior, se avisa una vez.
 *
 * Todas las respuestas que pasan por aquí llevan cabeceras de seguridad básicas.
 *
 * Se usa un tipo importado de 'astro' (borrado en compilación) en lugar de
 * `defineMiddleware` de 'astro:middleware': ese módulo virtual solo existe
 * dentro de Astro y vitest no puede importar este archivo si lo usa.
 */
import type { APIContext, MiddlewareHandler } from 'astro';
import { createHash, timingSafeEqual } from 'node:crypto';
import { jsonError } from './lib/api';
import { authCookieAttributes, getAppUrl, getAuthMode } from './lib/auth/config';
import { SESSION_COOKIE, sessionCookieOptions, validateSession } from './lib/auth/sessions';
import { isOwnerUser, resolveUserIdForEmail } from './lib/auth/user';
import { getDb } from './lib/database';
import { ensureSchedulerStarted } from './lib/generator/scheduler';

/** Variables de entorno que controlan el acceso (ver .env.example). */
export interface AuthEnv {
  APP_PASSWORD?: string;
  APP_USER?: string;
}

type MiddlewareNext = Parameters<MiddlewareHandler>[1];

const REALM = 'germar-tutor';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const BASIC_RE = /^Basic\s+([A-Za-z0-9+/]+={0,2})\s*$/i;

/** Accesibles sin sesión en modo 'auth0' o 'google'. /auth/logout funciona con o sin sesión. */
const PUBLIC_PATHS = new Set([
  '/login',
  // Idioma de la interfaz: /login lo necesita antes de tener sesión. Sin sesión solo
  // escribe la cookie germar_lang (nunca la BD ni devuelve datos de usuario).
  '/api/preferences',
  '/auth/auth0',
  '/auth/auth0/callback',
  '/auth/google',
  '/auth/google/callback',
  '/auth/logout',
  '/api/health',
  '/favicon.ico',
  '/favicon.svg',
  // Script del tema: lo carga también /login (sin sesión).
  '/theme-init.js',
]);
const PUBLIC_PREFIXES = ['/_astro/'];
/** Solo en desarrollo: peticiones internas de Vite. */
const DEV_ONLY_PREFIXES = ['/@vite/', '/@fs/', '/node_modules/', '/src/'];

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
};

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

/** Quita la barra final (salvo en "/") para comparar rutas exactas. */
function normalizePath(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
}

function isPublicPath(pathname: string): boolean {
  if (PUBLIC_PATHS.has(normalizePath(pathname))) return true;
  if (PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return true;
  return process.env.NODE_ENV !== 'production' && DEV_ONLY_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

function redirectTo(location: string): Response {
  return new Response(null, { status: 302, headers: { Location: location } });
}

/** Modo 'auth0' o 'google': las rutas públicas pasan; el resto necesita una sesión válida. */
async function authorizeSession(context: APIContext, next: MiddlewareNext): Promise<Response> {
  const url = new URL(context.request.url);
  const publicPath = isPublicPath(url.pathname);

  // La sesión se resuelve también en rutas públicas: /api/preferences necesita saber si
  // hay usuario para guardar el idioma (sin sesión solo escribe la cookie).
  const token = context.cookies.get(SESSION_COOKIE)?.value;
  if (token) {
    const session = validateSession(getDb(), token, Date.now());
    if (session) {
      const userId = resolveUserIdForEmail(session.user.email, process.env);
      context.locals.user = {
        ...session.user,
        userId,
        isOwner: isOwnerUser(userId),
      };
      if (session.renewed) {
        context.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(getAppUrl()));
      }
      return next();
    }
    // Caducada o desconocida: se borra para no reenviarla en cada petición.
    context.cookies.delete(SESSION_COOKIE, authCookieAttributes(getAppUrl()));
  }

  if (publicPath) return next();
  if (isApiPath(url.pathname)) return jsonError(401, 'Unauthorized');
  return redirectTo(`/login?next=${encodeURIComponent(url.pathname + url.search)}`);
}

function applySecurityHeaders(headers: Headers): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
}

/**
 * Añade las cabeceras de seguridad sin reconstruir la respuesta, para que el cuerpo
 * de los rangos de audio no se toque. Solo si las cabeceras son inmutables (p. ej.
 * Response.redirect()) se copia la respuesta con el mismo cuerpo.
 */
function withSecurityHeaders(response: Response): Response {
  try {
    applySecurityHeaders(response.headers);
    return response;
  } catch {
    const headers = new Headers(response.headers);
    applySecurityHeaders(headers);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
}

/**
 * Producción sin ningún acceso configurado (p. ej. un secret de Google olvidado en
 * Fly): se responde 503 en vez de servir la app abierta. Falla cerrado; /api/health
 * sigue respondiendo para que la plataforma no reinicie la máquina en bucle.
 */
export function isMisconfiguredProduction(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === 'production' && getAuthMode(env) === 'none';
}

async function authorize(context: APIContext, next: MiddlewareNext): Promise<Response> {
  const mode = getAuthMode(process.env);
  if (mode === 'auth0' || mode === 'google') return authorizeSession(context, next);

  if (isMisconfiguredProduction(process.env)) {
    if (normalizePath(new URL(context.request.url).pathname) === '/api/health') return next();
    console.error(
      '[auth] Producción sin autenticación configurada (AUTH0_*, GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET o APP_PASSWORD): se bloquea todo el acceso.',
    );
    return new Response('Servicio no disponible: el acceso no está configurado.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }

  warnIfExposedWithoutPassword(context.request, process.env);
  const denied = checkAuth(context.request, process.env);
  if (denied) return denied;
  return next();
}

export const onRequest: MiddlewareHandler = async (context, next) => {
  // El adaptador Node no tiene hook de arranque: el scheduler diario se inicia con la
  // primera petición (en Fly, el health check llega a los pocos segundos del deploy).
  // Es idempotente y no hace nada en tests (VITEST) ni con DISABLE_SCHEDULER=1.
  ensureSchedulerStarted();
  return withSecurityHeaders(await authorize(context, next));
};
