import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_USER_ID, isOwnerUser } from './auth/user';

const DEFAULT_OUTPUT_DIR = path.join(os.homedir(), '.hermes', 'cron', 'output', 'german-news-feed');
/** Default disk quota for the private feed of non-owner users (in MB). */
const DEFAULT_MAX_USER_FEED_MB = 250;

/** Safe per-user subdirectory name: 24 hex characters of the SHA-256 (no emails in paths). */
export function userDirKey(userId: string): string {
  return createHash('sha256').update(userId, 'utf8').digest('hex').slice(0, 24);
}

export function getOutputDir(): string {
  return process.env.FEED_OUTPUT_DIR ?? DEFAULT_OUTPUT_DIR;
}

/**
 * User feed directory: the owner (`default`) uses the `FEED_OUTPUT_DIR` root
 * to keep their migrated sessions; any other user has their own subdirectory
 * isolated under `<FEED_OUTPUT_DIR>/.users/<sha256-24>`.
 */
export function getUserOutputDir(userId: string = DEFAULT_USER_ID): string {
  const base = getOutputDir();
  if (!userId || isOwnerUser(userId)) return base;
  return path.join(base, '.users', userDirKey(userId));
}

export function getAllowedAudioDir(userId: string = DEFAULT_USER_ID): string {
  return path.resolve(getUserOutputDir(userId));
}

/** Maximum quota (bytes) for the feed of a non-owner user (0 = no limit). */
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
