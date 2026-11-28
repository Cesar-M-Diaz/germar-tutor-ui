import type { APIRoute } from 'astro';
import { requestUser } from '../../../../lib/auth/user';
import { listProviderSettings } from '../../../../lib/providers';
import { jsonError, methodNotAllowed } from '../../../../lib/api';

/** Catálogo de Ajustes (proveedores de IA y servicios) con el estado de cada key del usuario. Nunca devuelve la key. */
export const GET: APIRoute = ({ locals }) => {
  try {
    const { userId } = requestUser(locals);
    return new Response(JSON.stringify({ providers: listProviderSettings(userId) }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('[settings] GET providers error:', err);
    return jsonError(503, 'Configuración de proveedores no disponible');
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['GET']);
