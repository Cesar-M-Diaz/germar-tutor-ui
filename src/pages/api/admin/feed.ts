import type { APIRoute } from 'astro';
import { requestUser } from '../../../lib/auth/user';
import { getUserOutputDir } from '../../../lib/config';
import { analyzeFeed, deleteFeedFiles } from '../../../lib/feedAdmin';
import { jsonError, methodNotAllowed } from '../../../lib/api';
import { logError } from '../../../lib/logSafe';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

export const GET: APIRoute = async ({ locals }) => {
  try {
    const { userId } = requestUser(locals);
    const report = analyzeFeed(getUserOutputDir(userId));
    return new Response(JSON.stringify(report), { headers: JSON_HEADERS });
  } catch (err) {
    logError('[admin/feed] GET /api/admin/feed error', '', err);
    return jsonError(500, 'Internal error');
  }
};

export const DELETE: APIRoute = async ({ request, locals }) => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'Invalid JSON');
  }

  const files = (body as { files?: unknown } | null)?.files;
  if (!Array.isArray(files) || files.length === 0 || !files.every((f) => typeof f === 'string')) {
    return jsonError(400, 'Missing or invalid field: files (non-empty array of strings)');
  }

  try {
    const { userId } = requestUser(locals);
    const result = deleteFeedFiles(getUserOutputDir(userId), files as string[]);
    return new Response(JSON.stringify(result), { headers: JSON_HEADERS });
  } catch (err) {
    logError('[admin/feed] DELETE /api/admin/feed error', '', err);
    return jsonError(500, 'Internal error');
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'DELETE']);
