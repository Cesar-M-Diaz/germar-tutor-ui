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
import { type Env, getAuthMode, getOwnerEmail } from './config';

export const DEFAULT_USER_ID = 'default';
/**
 * userId of a request without a session in 'auth0' or 'google' mode. It owns no data: no
 * stored userId is an email, so no row or directory can match it.
 */
export const ANONYMOUS_USER_ID = 'anonymous';

export interface RequestUserContext {
  userId: string;
  isOwner: boolean;
  email: string | null;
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
 * Effective user context for an Astro/API request. With a session (`locals.user`) it is that
 * user. Without one, 'auth0' and 'google' modes give an anonymous context that owns no data
 * (public pages then show nothing of anyone). Only 'basic' and 'none' (single user, dev) fall
 * back to the owner (`default`).
 */
export function requestUser(locals?: App.Locals | null, env: Env = process.env): RequestUserContext {
  const user = locals?.user;
  if (!user) {
    const mode = getAuthMode(env);
    if (mode === 'auth0' || mode === 'google') {
      return { userId: ANONYMOUS_USER_ID, isOwner: false, email: null };
    }
    return { userId: DEFAULT_USER_ID, isOwner: true, email: null };
  }
  const userId = user.userId ?? resolveUserIdForEmail(user.email, env);
  return {
    userId,
    isOwner: user.isOwner ?? isOwnerUser(userId),
    email: user.email,
  };
}
