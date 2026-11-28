/**
 * Configuración de autenticación. Todo se lee del entorno en cada llamada (no al
 * importar el módulo), así los tests pueden fijar process.env.
 *
 * Modos, por orden de prioridad (ver getAuthMode):
 * - 'auth0': AUTH0_DOMAIN, AUTH0_CLIENT_ID y AUTH0_CLIENT_SECRET. Con
 *   ALLOW_PUBLIC_SIGNUP=1 entra cualquier cuenta verificada; si no, solo
 *   ALLOWED_EMAILS y OWNER_EMAIL.
 * - 'google': GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET. Solo entran las cuentas de
 *   ALLOWED_EMAILS (o cualquier verificada si ALLOW_PUBLIC_SIGNUP=1).
 * - 'basic': APP_PASSWORD (HTTP Basic, ver checkAuth en src/middleware.ts).
 * - 'none': sin acceso configurado (desarrollo local).
 */
import { getOwnerEmail } from './user';

export type AuthMode = 'auth0' | 'google' | 'basic' | 'none';

/** Forma de process.env: cualquier variable puede faltar. */
export type Env = Record<string, string | undefined>;

export interface GoogleSettings {
  clientId: string;
  clientSecret: string;
  /** Correos permitidos, en minúsculas y sin espacios. */
  allowedEmails: string[];
  allowPublicSignup?: boolean;
}

export interface Auth0Settings {
  /** Dominio del tenant sin esquema ni barras (p. ej. "mi-tenant.eu.auth0.com"). */
  domain: string;
  clientId: string;
  clientSecret: string;
  allowedEmails: string[];
  allowPublicSignup: boolean;
  ownerEmail: string | null;
}

/** Ruta del callback OAuth de Google. Debe coincidir con la URI registrada en Google Cloud. */
export const CALLBACK_PATH = '/auth/google/callback';
/** Ruta del callback OAuth de Auth0. Debe coincidir con Allowed Callback URLs en Auth0. */
export const AUTH0_CALLBACK_PATH = '/auth/auth0/callback';

const reported = new Set<string>();

/** Registra un problema de configuración una sola vez por proceso. */
function reportOnce(key: string, message: string): void {
  if (reported.has(key)) return;
  reported.add(key);
  console.error(message);
}

function clean(value: string | undefined): string {
  return (value ?? '').trim();
}

/** ALLOWED_EMAILS: lista separada por comas → correos en minúsculas, sin vacíos. */
export function parseAllowedEmails(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter((email) => email.length > 0);
}

/** ALLOW_PUBLIC_SIGNUP=1|true permite registro abierto con correo verificado. */
export function isPublicSignupAllowed(env: Env = process.env): boolean {
  const raw = clean(env.ALLOW_PUBLIC_SIGNUP).toLowerCase();
  return raw === '1' || raw === 'true';
}

function normalizeAuth0Domain(raw: string): string {
  const stripped = raw
    .replace(/^https?:\/\//i, '')
    .replace(/\/+.*$/, '')
    .trim()
    .toLowerCase();
  // Solo hostnames válidos (sin espacios, barras ni credenciales).
  return /^[a-z0-9.-]+$/.test(stripped) && stripped.includes('.') ? stripped : '';
}

/** Ajustes de Auth0, o null si falta domain, clientId o clientSecret. */
export function getAuth0Settings(env: Env = process.env): Auth0Settings | null {
  const domain = normalizeAuth0Domain(clean(env.AUTH0_DOMAIN));
  const clientId = clean(env.AUTH0_CLIENT_ID);
  const clientSecret = clean(env.AUTH0_CLIENT_SECRET);
  if (!domain || !clientId || !clientSecret) return null;
  return {
    domain,
    clientId,
    clientSecret,
    allowedEmails: parseAllowedEmails(env.ALLOWED_EMAILS),
    allowPublicSignup: isPublicSignupAllowed(env),
    ownerEmail: getOwnerEmail(env),
  };
}

/** Ajustes de Google, o null si falta el id o el secreto del cliente. */
export function getGoogleSettings(env: Env = process.env): GoogleSettings | null {
  const clientId = clean(env.GOOGLE_CLIENT_ID);
  const clientSecret = clean(env.GOOGLE_CLIENT_SECRET);
  if (!clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    allowedEmails: parseAllowedEmails(env.ALLOWED_EMAILS),
    allowPublicSignup: isPublicSignupAllowed(env),
  };
}

/**
 * Modo de acceso activo: auth0 → google → basic → none.
 */
export function getAuthMode(env: Env = process.env): AuthMode {
  const auth0 = getAuth0Settings(env);
  if (auth0) {
    if (!auth0.allowPublicSignup && auth0.allowedEmails.length === 0 && !auth0.ownerEmail) {
      reportOnce(
        'empty-auth0-access',
        '[auth] Auth0 activo sin ALLOW_PUBLIC_SIGNUP=1 ni ALLOWED_EMAILS/OWNER_EMAIL: nadie puede entrar.',
      );
    }
    return 'auth0';
  }
  if (clean(env.AUTH0_DOMAIN) || clean(env.AUTH0_CLIENT_ID) || clean(env.AUTH0_CLIENT_SECRET)) {
    reportOnce(
      'partial-auth0',
      '[auth] AUTH0_DOMAIN, AUTH0_CLIENT_ID y AUTH0_CLIENT_SECRET deben definirse juntas: Auth0 está desactivado.',
    );
  }

  const google = getGoogleSettings(env);
  if (google) {
    if (!google.allowPublicSignup && google.allowedEmails.length === 0) {
      reportOnce(
        'empty-allowlist',
        '[auth] ALLOWED_EMAILS está vacía: con el inicio de sesión con Google activo, nadie puede entrar.',
      );
    }
    return 'google';
  }
  if (clean(env.GOOGLE_CLIENT_ID) || clean(env.GOOGLE_CLIENT_SECRET)) {
    reportOnce(
      'partial-google',
      '[auth] GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET deben definirse juntas: el inicio de sesión con Google está desactivado.',
    );
  }
  return env.APP_PASSWORD ? 'basic' : 'none';
}

/**
 * APP_URL sin barras finales, o undefined si no está definida. Si no es una URL
 * http(s) absoluta se ignora y se avisa una vez.
 */
export function getAppUrl(env: Env = process.env): string | undefined {
  const raw = clean(env.APP_URL);
  if (!raw) return undefined;
  let valid = false;
  try {
    valid = ['http:', 'https:'].includes(new URL(raw).protocol);
  } catch {
    valid = false;
  }
  if (!valid) {
    reportOnce('invalid-app-url', '[auth] APP_URL no es una URL absoluta http(s) válida: se ignora.');
    return undefined;
  }
  return raw.replace(/\/+$/, '');
}

/**
 * URI de redirección para Google: APP_URL + /auth/google/callback. Sin APP_URL se usa
 * el origen de la petición (desarrollo). En producción se avisa, porque casi nunca
 * coincidirá con la registrada en Google.
 */
export function getRedirectUri(
  request: Request,
  env: Env = process.env,
  callbackPath: string = CALLBACK_PATH,
): string {
  const appUrl = getAppUrl(env);
  if (appUrl) return `${appUrl}${callbackPath}`;
  if (env.NODE_ENV === 'production') {
    reportOnce(
      'missing-app-url',
      '[auth] APP_URL no está definida en producción: la URI de redirección usa el origen de la petición y no coincidirá con la registrada en el proveedor OAuth.',
    );
  }
  return `${new URL(request.url).origin}${callbackPath}`;
}

/** Secure en las cookies de auth: si APP_URL es https o el build es de producción. */
export function isSecureCookies(appUrl: string | undefined, env: Env = process.env): boolean {
  return /^https:\/\//i.test(appUrl ?? '') || env.NODE_ENV === 'production';
}

/**
 * Atributos comunes de las cookies de auth. Para borrar una cookie se usan solo
 * estos (sin maxAge ni expires).
 */
export function authCookieAttributes(appUrl: string | undefined, env: Env = process.env) {
  return {
    httpOnly: true as const,
    sameSite: 'lax' as const,
    secure: isSecureCookies(appUrl, env),
    path: '/' as const,
  };
}
