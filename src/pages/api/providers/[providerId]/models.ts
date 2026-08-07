import type { APIRoute } from 'astro';
import { getProviderConfig, fetchProviderModels } from '../../../../lib/providers';
import { methodNotAllowed } from '../../../../lib/api';

export const GET: APIRoute = async ({ params }) => {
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

  const apiKey = process.env[config.apiKeyEnv];
  if (!apiKey) {
    return new Response(JSON.stringify({ error: 'Provider not configured' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const models = await fetchProviderModels(providerId);
    return new Response(JSON.stringify({ models }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('[providers] fetch models error:', err);
    return new Response(
      JSON.stringify({ error: 'Failed to fetch models', fallback: true }),
      { status: 502, headers: { 'Content-Type': 'application/json' } },
    );
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['GET']);

