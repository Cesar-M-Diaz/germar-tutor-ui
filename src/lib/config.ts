import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_USER_ID, isOwnerUser } from './auth/user';

const DEFAULT_OUTPUT_DIR = path.join(os.homedir(), '.hermes', 'cron', 'output', 'german-news-feed');
/** Cuota por defecto en disco para el feed privado de usuarios no propietarios (en MB). */
const DEFAULT_MAX_USER_FEED_MB = 250;

/** Nombre seguro de subdirectorio por usuario: 24 hex del SHA-256 (sin correos en rutas). */
export function userDirKey(userId: string): string {
  return createHash('sha256').update(userId, 'utf8').digest('hex').slice(0, 24);
}

export function getOutputDir(): string {
  return process.env.FEED_OUTPUT_DIR ?? DEFAULT_OUTPUT_DIR;
}

/**
 * Directorio de feed del usuario: el propietario (`default`) usa la raíz `FEED_OUTPUT_DIR`
 * para conservar sus sesiones migradas; cualquier otro usuario tiene su propio subdirectorio
 * aislado bajo `<FEED_OUTPUT_DIR>/.users/<sha256-24>`.
 */
export function getUserOutputDir(userId: string = DEFAULT_USER_ID): string {
  const base = getOutputDir();
  if (!userId || isOwnerUser(userId)) return base;
  return path.join(base, '.users', userDirKey(userId));
}

export function getAllowedAudioDir(userId: string = DEFAULT_USER_ID): string {
  return path.resolve(getUserOutputDir(userId));
}

/** Cuota máxima (bytes) del feed de un usuario no propietario (0 = sin límite). */
export function getMaxUserFeedBytes(): number {
  const raw = process.env.MAX_USER_FEED_MB?.trim();
  if (!raw) return DEFAULT_MAX_USER_FEED_MB * 1024 * 1024;
  const mb = Number(raw);
  if (!Number.isFinite(mb) || mb < 0) return DEFAULT_MAX_USER_FEED_MB * 1024 * 1024;
  return Math.floor(mb * 1024 * 1024);
}

export function getDataDir(): string {
  const defaultDir = path.join(os.homedir(), '.germar-tutor', 'data');
  return process.env.DATA_DIR ?? defaultDir;
}
