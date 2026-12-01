import type { APIRoute } from 'astro';
import { requestUser } from '../../../../lib/auth/user';
import { getDb } from '../../../../lib/database';
import { deleteTopic, TopicValidationError, updateTopic } from '../../../../lib/generator/topics';
import { isRecord, jsonError, methodNotAllowed } from '../../../../lib/api';
import { logError } from '../../../../lib/logSafe';

const TOPIC_FIELDS = ['name', 'instructions', 'days', 'enabled'];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function fieldError(err: { message: string; field: string }): Response {
  return json({ error: err.message, field: err.field }, 400);
}

type JsonBody = { ok: true; body: Record<string, unknown> } | { ok: false; response: Response };

/** JSON body: 415 without Content-Type application/json, 400 if it is not an object. */
async function readJsonObject(request: Request): Promise<JsonBody> {
  const mediaType = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    return { ok: false, response: jsonError(415, 'Content-Type must be application/json') };
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return { ok: false, response: jsonError(400, 'Invalid JSON') };
  }
  if (!isRecord(body)) {
    return { ok: false, response: jsonError(400, 'Body must be a JSON object') };
  }
  return { ok: true, body };
}

/**
 * PATCH /api/generation/topics/:id → topic. Only name, instructions, days and
 * enabled are read; the slug does not change. 404 if the topic does not exist.
 */
export const PATCH: APIRoute = async ({ params, request, locals }) => {
  const { id } = params;
  if (!id) return jsonError(400, 'Missing id');

  const parsed = await readJsonObject(request);
  if (!parsed.ok) return parsed.response;
  if (!TOPIC_FIELDS.some((field) => field in parsed.body)) {
    return jsonError(400, 'No updatable fields: send name, instructions, days and/or enabled');
  }

  try {
    const { userId } = requestUser(locals);
    const topic = updateTopic(getDb(), id, parsed.body, userId);
    if (!topic) return jsonError(404, 'Not found');
    return json(topic);
  } catch (err) {
    if (err instanceof TopicValidationError) return fieldError(err);
    logError('[generation] PATCH /api/generation/topics/:id error', '', err);
    return jsonError(500, 'Internal error');
  }
};

/** DELETE /api/generation/topics/:id → 204. Its runs keep topic_name. */
export const DELETE: APIRoute = ({ params, locals }) => {
  const { id } = params;
  if (!id) return jsonError(400, 'Missing id');

  try {
    const { userId } = requestUser(locals);
    if (!deleteTopic(getDb(), id, userId)) return jsonError(404, 'Not found');
    return new Response(null, { status: 204 });
  } catch (err) {
    logError('[generation] DELETE /api/generation/topics/:id error', '', err);
    return jsonError(500, 'Internal error');
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['DELETE', 'PATCH']);
