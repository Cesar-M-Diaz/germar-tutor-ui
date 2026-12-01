import type { APIRoute } from 'astro';
import fs from 'node:fs';
import { getDb } from '../../lib/database';
import { getOutputDir } from '../../lib/config';
import { methodNotAllowed } from '../../lib/api';
import { logError } from '../../lib/logSafe';

/**
 * Health check for Fly.io (`[[http_service.checks]]` in fly.toml) and monitoring.
 *
 * - 200 while the SQLite database responds. A missing feed folder is NOT a
 *   failure: on a new deployment the feed arrives later (scripts/migrate-feed-to-fly.sh)
 *   and a 503 would make the proxy stop routing traffic to the machine.
 * - 503 if the database does not open or does not respond.
 *
 * It returns no routes or error messages. It is public (no login) because Fly
 * probes it without credentials.
 */

function checkDb(): boolean {
  try {
    return getDb().prepare('SELECT 1').get() !== undefined;
  } catch (err) {
    // Only to the server log: the response does not expose the detail.
    logError('[health] database check failed', '', err);
    return false;
  }
}

function checkFeedDir(): boolean {
  try {
    return fs.statSync(getOutputDir()).isDirectory();
  } catch {
    return false;
  }
}

export const GET: APIRoute = () => {
  const db = checkDb();
  const body = db
    ? { status: 'ok', db: true, feedDir: checkFeedDir(), uptime: Math.floor(process.uptime()) }
    : { status: 'error' };
  return new Response(JSON.stringify(body), {
    status: db ? 200 : 503,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
};

export const ALL: APIRoute = () => methodNotAllowed(['GET']);
