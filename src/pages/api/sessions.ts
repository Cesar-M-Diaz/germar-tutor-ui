import type { APIRoute } from 'astro';
import { scanSessions } from '../../lib/sessions';
import { getOutputDir } from '../../lib/config';

export const GET: APIRoute = async () => {
  const sessions = scanSessions(getOutputDir());
  return new Response(JSON.stringify(sessions), {
    headers: { 'Content-Type': 'application/json' },
  });
};
