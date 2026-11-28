/**
 * Identidad de usuario y aislamiento multi-usuario.
 *
 * El propietario (`OWNER_EMAIL`, o el primer correo de `ALLOWED_EMAILS` cuando no se
 * indica) usa `userId = 'default'`: conserva el feed raíz (`/data/feed`) y todos los
 * datos migrados de la instalación monousuario, además del respaldo de variables de
 * entorno del servidor.
 *
 * Cualquier otro usuario recibe su correo normalizado como `userId`: tiene su propio
 * vocabulario, racha, temas, runs, feed aislado en disco y sus propias API keys (sin
 * acceso jamás a las variables de entorno ni a los créditos del propietario).
 */
import type { Env } from './config';

export const DEFAULT_USER_ID = 'default';

export interface RequestUserContext {
  userId: string;
  isOwner: boolean;
  email: string | null;
}

/** Correo del propietario (OWNER_EMAIL, o primer correo de ALLOWED_EMAILS), en minúsculas. */
export function getOwnerEmail(env: Env = process.env): string | null {
  const explicit = (env.OWNER_EMAIL ?? '').trim().toLowerCase();
  if (explicit) return explicit;
  const firstAllowed = (env.ALLOWED_EMAILS ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .find((entry) => entry.length > 0);
  return firstAllowed ?? null;
}

/** Identificador interno estable de almacenamiento para un correo autenticado. */
export function resolveUserIdForEmail(email: string, env: Env = process.env): string {
  const normalized = email.trim().toLowerCase();
  const owner = getOwnerEmail(env);
  if (owner && normalized === owner) return DEFAULT_USER_ID;
  return normalized;
}

export function isOwnerUser(userId: string): boolean {
  return userId === DEFAULT_USER_ID;
}

/**
 * Contexto de usuario efectivo de una petición Astro/API. En desarrollo, tests o modo
 * `basic` (sin `locals.user`) cae al propietario (`default`), preservando compatibilidad.
 */
export function requestUser(locals?: App.Locals | null): RequestUserContext {
  const user = locals?.user;
  if (!user) {
    return { userId: DEFAULT_USER_ID, isOwner: true, email: null };
  }
  const userId = user.userId ?? resolveUserIdForEmail(user.email);
  return {
    userId,
    isOwner: user.isOwner ?? isOwnerUser(userId),
    email: user.email,
  };
}
