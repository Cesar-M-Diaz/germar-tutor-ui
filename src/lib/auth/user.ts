/**
 * User identity and multi-user isolation.
 *
 * The owner (`OWNER_EMAIL`, or the first email in `ALLOWED_EMAILS` when it is not
 * set) uses `userId = 'default'`: it keeps the root feed (`/data/feed`) and all the
 * data migrated from the single-user install, plus the fallback to the
 * server's environment variables.
 *
 * Any other user gets their normalized email as `userId`: it has its own
 * vocabulary, streak, topics, runs, an isolated feed on disk and its own API keys (without
 * ever having access to the server's environment variables or the owner's credits).
 */
import type { Env } from './config';

export const DEFAULT_USER_ID = 'default';

export interface RequestUserContext {
  userId: string;
  isOwner: boolean;
  email: string | null;
}

/** Owner's email (OWNER_EMAIL, or the first email in ALLOWED_EMAILS), in lowercase. */
export function getOwnerEmail(env: Env = process.env): string | null {
  const explicit = (env.OWNER_EMAIL ?? '').trim().toLowerCase();
  if (explicit) return explicit;
  const firstAllowed = (env.ALLOWED_EMAILS ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .find((entry) => entry.length > 0);
  return firstAllowed ?? null;
}

/** Stable internal storage identifier for an authenticated email. */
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
 * Effective user context for an Astro/API request. In development, tests, or
 * `basic` mode (no `locals.user`) falls back to the owner (`default`), preserving compatibility.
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
