/**
 * Access control for the whole app (pages, API and audio). The mode is decided by
 * getAuthMode (src/lib/auth/config.ts):
 *
 * - 'auth0' and 'google': without a valid session (germar_session cookie), pages redirect to
 *   /login and the API responds with 401 JSON. A session is valid only while the access policy
 *   (accessDenial in src/lib/auth/config.ts) still admits its account; it is checked on every
 *   request, and a session it refuses is ended. With a session it exposes context.locals.user and
 *   renews the cookie when the session is extended.
 * - 'basic': APP_PASSWORD with HTTP Basic (checkAuth, unchanged).
 * - 'none': no access configured. If outside traffic arrives, a warning is logged once.
 *
 * Every response that goes through here carries basic security headers.
 *
 * A type imported from 'astro' (erased at build time) is used instead of
 * `defineMiddleware` from 'astro:middleware': that virtual module only exists
 * inside Astro, and vitest cannot import this file if it uses it.
 */
import type { APIContext, MiddlewareHandler } from 'astro';
import { createHash, timingSafeEqual } from 'node:crypto';
import { jsonError } from './lib/api';
import { accessDenial, authCookieAttributes, getAppUrl, getAuthMode, isProduction } from './lib/auth/config';
import { invalidateSession, SESSION_COOKIE, sessionCookieOptions, validateSession } from './lib/auth/sessions';
import { isOwnerUser, resolveUserIdForEmail } from './lib/auth/user';
import { getDb } from './lib/database';
import { ensureSchedulerStarted } from './lib/generator/scheduler';

/** Environment variables that control access (see .env.example). */
export interface AuthEnv {
  APP_PASSWORD?: string;
  APP_USER?: string;
}

type MiddlewareNext = Parameters<MiddlewareHandler>[1];

const REALM = 'germar-tutor';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const BASIC_RE = /^Basic\s+([A-Za-z0-9+/]+={0,2})\s*$/i;

/** Reachable without a session in 'auth0' or 'google' mode. /auth/logout works with or without a session. */
const PUBLIC_PATHS = new Set([
  '/login',
  // UI language: /login needs it before there is a session. Without a session it only
  // writes the germar_lang cookie (never the DB, and it never returns user data).
  '/api/preferences',
  '/auth/auth0',
  '/auth/auth0/callback',
  '/auth/google',
  '/auth/google/callback',
  '/auth/logout',
  '/api/health',
  '/favicon.ico',
  '/favicon.svg',
  // Theme script: /login loads it too (without a session).
  '/theme-init.js',
]);
const PUBLIC_PREFIXES = ['/_astro/'];
/** Development only: Vite's internal requests. */
const DEV_ONLY_PREFIXES = ['/@vite/', '/@fs/', '/node_modules/', '/src/'];

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
};

let warnedExposed = false;

/** SHA-256: both sides of the comparison are 32 bytes, so no lengths leak. */
function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

/** Decodes `Basic <base64(user:password)>`. Returns null if it is malformed. */
function parseBasic(header: string | null): { user: string; pass: string } | null {
  const match = header ? BASIC_RE.exec(header) : null;
  if (!match) return null;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const sep = decoded.indexOf(':');
  if (sep === -1) return null;
  return { user: decoded.slice(0, sep), pass: decoded.slice(sep + 1) };
}

/**
 * Decides whether the request may continue. Returns null if it is allowed, or the
 * 401 response with the Basic challenge if not. Without APP_PASSWORD it requires nothing.
 */
export function checkAuth(request: Request, env: AuthEnv = process.env): Response | null {
  const password = env.APP_PASSWORD;
  if (!password) return null;

  const creds = parseBasic(request.headers.get('authorization'));
  // Both comparisons are always evaluated, with no short-circuit between user and password.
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

/** Warns (once per process) if outside traffic arrives without APP_PASSWORD. */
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

/** Strips the trailing slash (except for "/") to compare exact paths. */
function normalizePath(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
}

function isPublicPath(pathname: string): boolean {
  if (PUBLIC_PATHS.has(normalizePath(pathname))) return true;
  if (PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return true;
  return !isProduction(process.env) && DEV_ONLY_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

function redirectTo(location: string): Response {
  return new Response(null, { status: 302, headers: { Location: location } });
}

/**
 * 'auth0' or 'google' mode: public routes pass; the rest needs a valid session. The access
 * policy is checked on every request, not only at sign-in: an account that is no longer
 * allowed (removed from ALLOWED_EMAILS, public signup switched off, owner subject changed)
 * loses its session at once.
 */
async function authorizeSession(context: APIContext, next: MiddlewareNext): Promise<Response> {
  const url = new URL(context.request.url);
  const publicPath = isPublicPath(url.pathname);

  // The session is also resolved on public routes: /api/preferences needs to know whether
  // there is a user to save the language for (without a session it only writes the cookie).
  const token = context.cookies.get(SESSION_COOKIE)?.value;
  if (token) {
    const db = getDb();
    const session = validateSession(db, token, Date.now());
    if (session && accessDenial(session.user, process.env) === null) {
      const { email, name, picture } = session.user;
      const userId = resolveUserIdForEmail(email, process.env);
      context.locals.user = { email, name, picture, userId, isOwner: isOwnerUser(userId) };
      if (session.renewed) {
        context.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(getAppUrl()));
      }
      return next();
    }
    if (session) {
      // The policy no longer admits this account: its session ends here (the row is deleted).
      invalidateSession(db, token);
      console.warn('[auth] session ended: the account is no longer allowed by the access policy');
    }
    // Expired, unknown or ended: the cookie is cleared so it is not sent again on every request.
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
 * Adds the security headers without rebuilding the response, so that the body
 * of audio ranges is left untouched. Only if the headers are immutable (e.g.
 * Response.redirect()), the response is copied with the same body.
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
 * Production without any access configured (e.g. a Google secret forgotten in
 * Fly): it responds 503 instead of serving the app open. It fails closed; /api/health
 * keeps responding so the platform does not restart the machine in a loop. Production is
 * the build flag or NODE_ENV (see isProduction); the build flag is a parameter for the tests.
 */
export function isMisconfiguredProduction(
  env: NodeJS.ProcessEnv = process.env,
  buildIsProduction: boolean = import.meta.env.PROD,
): boolean {
  return isProduction(env, buildIsProduction) && getAuthMode(env) === 'none';
}

async function authorize(context: APIContext, next: MiddlewareNext): Promise<Response> {
  const mode = getAuthMode(process.env);
  if (mode === 'auth0' || mode === 'google') return authorizeSession(context, next);

  if (isMisconfiguredProduction(process.env)) {
    if (normalizePath(new URL(context.request.url).pathname) === '/api/health') return next();
    console.error(
      '[auth] Production without any authentication configured (AUTH0_*, GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET or APP_PASSWORD): all access is blocked.',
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
  // The Node adapter has no startup hook: the daily scheduler starts with the
  // first request (on Fly, the health check arrives a few seconds after the deploy).
  // It is idempotent and does nothing in tests (VITEST) or with DISABLE_SCHEDULER=1.
  ensureSchedulerStarted();
  return withSecurityHeaders(await authorize(context, next));
};
