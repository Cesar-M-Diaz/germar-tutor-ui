import type { APIRoute } from 'astro';
import { getAvailableProviders } from '../../../lib/providers';

export const GET: APIRoute = async () => {
  console.log('[API /providers] OPENCODE_GO_API_KEY present?', !!process.env.OPENCODE_GO_API_KEY);
  const providers = getAvailableProviders();
  return new Response(JSON.stringify({ providers }), {
    headers: { 'Content-Type': 'application/json' },
  });
};
