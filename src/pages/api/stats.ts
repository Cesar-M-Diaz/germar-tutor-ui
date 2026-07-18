import type { APIRoute } from 'astro';
import { getDb } from '../../lib/database';
import { getStats } from '../../lib/stats';

export const GET: APIRoute = async () => {
  const db = getDb();
  const stats = getStats(db, Date.now());
  return new Response(JSON.stringify(stats), {
    headers: { 'Content-Type': 'application/json' },
  });
};
