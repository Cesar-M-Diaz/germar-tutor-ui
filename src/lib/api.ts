/**
 * Shared helpers for the API routes (uniform JSON contract).
 */

/** JSON error response with the given status. */
export function jsonError(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * 405 for methods a route does not support, with the `Allow` header (RFC 9110).
 * Astro dispatches `mod[method] ?? mod['ALL']`; without a handler it returns an empty 404,
 * so each route exports an `ALL` handler that delegates here.
 */
export function methodNotAllowed(allowed: string[]): Response {
  return new Response(JSON.stringify({ error: 'Method Not Allowed' }), {
    status: 405,
    headers: { 'Content-Type': 'application/json', Allow: allowed.join(', ') },
  });
}

/** JSON object (not null, not an array): the valid shape of a request body. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Non-empty string: validation of required body fields. */
export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Extracts the first JSON object from LLM text (tolerates code fences and surrounding prose).
 * Throws if there is no valid JSON object.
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
 * Abort signal for an AI call: it is cancelled when the client closes the
 * request (request.signal) or when `timeoutMs` elapses, whichever comes first.
 */
export function llmAbortSignal(request: Request, timeoutMs = 60_000): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
}
