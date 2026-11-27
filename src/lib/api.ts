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

/** Objeto JSON (no null, no array): forma válida del cuerpo de una petición. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** String no vacío: validación de campos obligatorios del cuerpo. */
export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Extrae el primer objeto JSON de un texto de LLM (tolera fences y prosa alrededor).
 * Lanza si no hay un objeto JSON válido.
 */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('No se halló JSON en la respuesta');
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    throw new Error('JSON inválido en la respuesta del modelo');
  }
}

/**
 * Señal para una llamada a la IA: se cancela cuando el cliente cierra la
 * petición (request.signal) o al cumplirse `timeoutMs`, lo que antes ocurra.
 */
export function llmAbortSignal(request: Request, timeoutMs = 60_000): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
}
