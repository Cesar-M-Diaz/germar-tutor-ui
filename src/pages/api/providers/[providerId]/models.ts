import type { APIRoute } from 'astro';
import { requestUser } from '../../../../lib/auth/user';
import { getProviderConfig, getProviderApiKey, fetchProviderModels } from '../../../../lib/providers';
import { methodNotAllowed } from '../../../../lib/api';
import { logError } from '../../../../lib/logSafe';

export const GET: APIRoute = async ({ params, locals }) => {
  const { providerId } = params;
  if (!providerId) {
    return new Response(JSON.stringify({ error: 'Missing providerId' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const config = getProviderConfig(providerId);
  if (!config) {
    return new Response(JSON.stringify({ error: 'Provider not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const { userId } = requestUser(locals);
  if (!getProviderApiKey(providerId, userId)) {
    return new Response(JSON.stringify({ error: 'Provider not configured' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const models = await fetchProviderModels(providerId, { userId });
    return new Response(JSON.stringify({ models }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    logError('[providers] fetch models error', '', err);
    return new Response(
      JSON.stringify({ error: 'Failed to fetch models', fallback: true }),
      { status: 502, headers: { 'Content-Type': 'application/json' } },
    );
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['GET']);

