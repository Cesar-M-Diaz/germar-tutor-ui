import type { APIRoute } from 'astro';
import { loadSession } from '../../../../lib/sessions';
import { getOutputDir } from '../../../../lib/config';

export const GET: APIRoute = async ({ params }) => {
  const { date, topic } = params;
  if (!date || !topic) {
    return new Response(JSON.stringify({ error: 'Missing params' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const session = loadSession(getOutputDir(), date, topic);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  return new Response(JSON.stringify(session), {
    headers: { 'Content-Type': 'application/json' },
  });
};
