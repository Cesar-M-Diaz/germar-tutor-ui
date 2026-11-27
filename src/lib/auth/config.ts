/**
 * Configuración de autenticación. Todo se lee del entorno en cada llamada (no al
 * importar el módulo), así los tests pueden fijar process.env.
 *
 * Modos, por orden de prioridad (ver getAuthMode):
 * - 'google': GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET. Solo entran las cuentas de
 *   ALLOWED_EMAILS; con la lista vacía no entra nadie.
 * - 'basic': APP_PASSWORD (HTTP Basic, ver checkAuth en src/middleware.ts).
 * - 'none': sin acceso configurado (desarrollo local).
 */

export type AuthMode = 'google' | 'basic' | 'none';

/** Forma de process.env: cualquier variable puede faltar. */
export type Env = Record<string, string | undefined>;

export interface GoogleSettings {
  clientId: string;
  clientSecret: string;
  /** Correos permitidos, en minúsculas y sin espacios. */
  allowedEmails: string[];
}

/** Ruta del callback OAuth. Debe coincidir con la URI registrada en Google Cloud. */
export const CALLBACK_PATH = '/auth/google/callback';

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

/** Ajustes de Google, o null si falta el id o el secreto del cliente. */
export function getGoogleSettings(env: Env = process.env): GoogleSettings | null {
  const clientId = clean(env.GOOGLE_CLIENT_ID);
  const clientSecret = clean(env.GOOGLE_CLIENT_SECRET);
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, allowedEmails: parseAllowedEmails(env.ALLOWED_EMAILS) };
}

/**
 * Modo de acceso activo. Con id y secreto de Google es siempre 'google', aunque
 * ALLOWED_EMAILS esté vacía (entonces nadie entra y se registra un error).
 */
export function getAuthMode(env: Env = process.env): AuthMode {
  const google = getGoogleSettings(env);
  if (google) {
    if (google.allowedEmails.length === 0) {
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
export function getRedirectUri(request: Request, env: Env = process.env): string {
  const appUrl = getAppUrl(env);
  if (appUrl) return `${appUrl}${CALLBACK_PATH}`;
  if (env.NODE_ENV === 'production') {
    reportOnce(
      'missing-app-url',
      '[auth] APP_URL no está definida en producción: la URI de redirección usa el origen de la petición y no coincidirá con la registrada en Google.',
    );
  }
  return `${new URL(request.url).origin}${CALLBACK_PATH}`;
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
