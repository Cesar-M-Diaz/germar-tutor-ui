/**
 * Safe logging of server-side failures (Security rule 13: logs never contain prompts, model
 * output, request bodies or keys). A failure is reduced to its name, a short message, the HTTP
 * status and the name of its cause. The rest of the error object is never logged: AI SDK errors
 * carry `requestBodyValues` (the prompt), `responseBody`, `url` and headers, plus a stack trace.
 */

/** Longest message kept from an error, and the cap of a run's stored error (characters). */
export const SHORT_ERROR_MAX_CHARS = 300;

const MIN_SECRET_LENGTH = 8;
/** Environment variable names whose value must not appear in a saved or logged message. */
const SECRET_ENV_NAME = /KEY|TOKEN|SECRET|PASS/i;
/** Operator-log fallback for a failure with neither a name nor a message. */
const UNKNOWN_ERROR = 'unknown error';

/**
 * Replaces credentials with `[redacted]`: bearer tokens, `sk-`, `tvly-` and `AIza` keys,
 * key-like query parameters, and the value of any secret-named environment variable.
 */
export function redactSecrets(text: string): string {
  let redacted = text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/\btvly-[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/\bAIza[A-Za-z0-9_-]{20,}/g, '[redacted]')
    .replace(/([?&](?:key|api_key|apikey|access_token|token)=)[^&\s#'"]+/gi, '$1[redacted]');
  for (const [name, value] of Object.entries(process.env)) {
    if (!value || value.length < MIN_SECRET_LENGTH || !SECRET_ENV_NAME.test(name)) continue;
    if (redacted.includes(value)) redacted = redacted.split(value).join('[redacted]');
  }
  return redacted;
}

/** Cuts a text to `max` characters; the last one becomes an ellipsis. */
export function cutText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** First line of a text, trimmed: stack traces and response bodies after it are dropped. */
function firstLine(text: string): string {
  return text.split(/\r?\n/, 1)[0].trim();
}

/**
 * Short message stored for a failed run and shown to the user (Spanish): first line, redacted,
 * capped at SHORT_ERROR_MAX_CHARS, with no stack trace.
 */
export function toShortError(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const text = redactSecrets(firstLine(raw));
  if (!text) return 'Error desconocido al generar la sesión';
  return cutText(text, SHORT_ERROR_MAX_CHARS);
}

/** An error name is a plain identifier; anything else (free text, a secret) is not logged. */
function safeName(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z_$][\w$.-]{0,79}$/.test(value) ? value : null;
}

/** HTTP status from `statusCode` (AI SDK) or `status`, when it is a valid status number. */
function httpStatusOf(record: Record<string, unknown>): number | null {
  for (const key of ['statusCode', 'status']) {
    const value = record[key];
    if (typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599) return value;
  }
  return null;
}

/**
 * One line describing a failure without its payload: `name: message (HTTP status) (cause: name)`.
 * The message is its first line, redacted and cut to SHORT_ERROR_MAX_CHARS. A string is described
 * by its text; any other value without a name or a message is "unknown error".
 */
export function describeError(err: unknown): string {
  if (typeof err === 'string') {
    return cutText(redactSecrets(firstLine(err)), SHORT_ERROR_MAX_CHARS) || UNKNOWN_ERROR;
  }
  if (typeof err !== 'object' || err === null) return UNKNOWN_ERROR;

  const record = err as Record<string, unknown>;
  const name = safeName(record.name);
  const message =
    typeof record.message === 'string'
      ? cutText(redactSecrets(firstLine(record.message)), SHORT_ERROR_MAX_CHARS)
      : '';
  if (!name && !message) return UNKNOWN_ERROR;

  let text = message ? `${name ?? 'Error'}: ${message}` : (name ?? 'Error');
  const status = httpStatusOf(record);
  if (status !== null) text += ` (HTTP ${status})`;
  const cause = record.cause;
  const causeName =
    typeof cause === 'object' && cause !== null ? safeName((cause as Record<string, unknown>).name) : null;
  if (causeName) text += ` (cause: ${causeName})`;
  return text;
}

/**
 * One log line for a failure: the `tag`, the `context` in parentheses when it is not empty (an
 * id, for instance), then describeError. The context is redacted too. Operator messages are English.
 */
export function errorLine(tag: string, context: string, err: unknown): string {
  const subject = context ? ` (${cutText(redactSecrets(firstLine(context)), 120)})` : '';
  return `${tag}${subject}: ${describeError(err)}`;
}

/** Writes a failure to the console as a single string. The error object is never passed on. */
export function logError(tag: string, context: string, err: unknown): void {
  console.error(errorLine(tag, context, err));
}
