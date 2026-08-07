/**
 * Helpers compartidos para las rutas de API (contrato JSON uniforme).
 */

/** Respuesta de error en JSON con el status dado. */
export function jsonError(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * 405 para métodos no soportados en una ruta, con el header `Allow` (RFC 9110).
 * Astro despacha `mod[method] ?? mod['ALL']`; sin handler devuelve 404 vacío,
 * así que cada ruta exporta un handler `ALL` que delega aquí.
 */
export function methodNotAllowed(allowed: string[]): Response {
  return new Response(JSON.stringify({ error: 'Method Not Allowed' }), {
    status: 405,
    headers: { 'Content-Type': 'application/json', Allow: allowed.join(', ') },
  });
}
