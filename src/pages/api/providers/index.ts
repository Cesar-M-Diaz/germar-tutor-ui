import type { APIRoute } from 'astro';
import { getAvailableProviders } from '../../../lib/providers';
import { methodNotAllowed } from '../../../lib/api';

export const GET: APIRoute = async () => {
  try {
    const providers = getAvailableProviders();
    return new Response(JSON.stringify({ providers }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('[providers] GET /api/providers error:', err);
    return new Response(JSON.stringify({ error: 'Provider configuration unavailable' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['GET']);

