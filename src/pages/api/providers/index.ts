import type { APIRoute } from 'astro';
import { getAvailableProviders } from '../../../lib/providers';

export const GET: APIRoute = async () => {
  const providers = getAvailableProviders();
  return new Response(JSON.stringify({ providers }), {
    headers: { 'Content-Type': 'application/json' },
  });
};
