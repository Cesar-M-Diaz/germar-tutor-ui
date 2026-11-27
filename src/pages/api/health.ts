import type { APIRoute } from 'astro';
import fs from 'node:fs';
import { getDb } from '../../lib/database';
import { getOutputDir } from '../../lib/config';
import { methodNotAllowed } from '../../lib/api';

/**
 * Health check para Fly.io (`[[http_service.checks]]` en fly.toml) y monitorización.
 *
 * - 200 mientras la base SQLite responda. Que falte la carpeta del feed NO es un
 *   fallo: en un despliegue nuevo el feed llega después (scripts/migrate-feed-to-fly.sh)
 *   y un 503 haría que el proxy dejara de enrutar tráfico a la máquina.
 * - 503 si la base no abre o no responde.
 *
 * No devuelve rutas ni mensajes de error. Es pública (sin login) porque Fly la
 * sondea sin credenciales.
 */

function checkDb(): boolean {
  try {
    return getDb().prepare('SELECT 1').get() !== undefined;
  } catch (err) {
    // Solo al log del servidor: la respuesta no expone el detalle.
    console.error('[health] database check failed:', err);
    return false;
  }
}

function checkFeedDir(): boolean {
  try {
    return fs.statSync(getOutputDir()).isDirectory();
  } catch {
    return false;
  }
}

export const GET: APIRoute = () => {
  const db = checkDb();
  const body = db
    ? { status: 'ok', db: true, feedDir: checkFeedDir(), uptime: Math.floor(process.uptime()) }
    : { status: 'error' };
  return new Response(JSON.stringify(body), {
    status: db ? 200 : 503,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
};

export const ALL: APIRoute = () => methodNotAllowed(['GET']);
