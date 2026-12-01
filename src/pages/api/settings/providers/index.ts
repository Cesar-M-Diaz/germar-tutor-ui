import type { APIRoute } from 'astro';
import { requestUser } from '../../../../lib/auth/user';
import { listProviderSettings } from '../../../../lib/providers';
import { jsonError, methodNotAllowed } from '../../../../lib/api';
import { logError } from '../../../../lib/logSafe';

/** Settings catalog (AI providers and services) with the status of each of the user's keys. Never returns the key. */
export const GET: APIRoute = ({ locals }) => {
  try {
    const { userId } = requestUser(locals);
    return new Response(JSON.stringify({ providers: listProviderSettings(userId) }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    logError('[settings] GET providers error', '', err);
    return jsonError(503, 'Configuración de proveedores no disponible');
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['GET']);
