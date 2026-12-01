import type { APIRoute } from 'astro';
import { requestUser } from '../../../lib/auth/user';
import { getAvailableProviders } from '../../../lib/providers';
import { methodNotAllowed } from '../../../lib/api';
import { logError } from '../../../lib/logSafe';

export const GET: APIRoute = async ({ locals }) => {
  try {
    const { userId } = requestUser(locals);
    const providers = getAvailableProviders(userId);
    return new Response(JSON.stringify({ providers }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    logError('[providers] GET /api/providers error', '', err);
    return new Response(JSON.stringify({ error: 'Provider configuration unavailable' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['GET']);

