import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cutText,
  describeError,
  errorLine,
  logError,
  redactSecrets,
  SHORT_ERROR_MAX_CHARS,
  toShortError,
} from '../../src/lib/logSafe';

/** Shaped like an AI SDK APICallError: the prompt, the response, the URL and the headers travel with it. */
function apiCallErrorLike(): Error {
  return Object.assign(new Error('Too many requests'), {
    name: 'AI_APICallError',
    statusCode: 429,
    url: 'https://openrouter.ai/api/v1/chat/completions?key=AIzaSECRETKEY0123456789012345',
    requestBodyValues: { messages: [{ role: 'user', content: 'PROMPT_MARKER texto del alumno' }] },
    responseBody: '{"error":"RESPONSE_MARKER"}',
    responseHeaders: { authorization: 'Bearer sk-or-v1-HEADERKEY0123456789' },
    cause: new TypeError('connect ECONNRESET'),
  });
}

afterEach(() => {
  delete process.env.TEST_PROVIDER_KEY;
  vi.restoreAllMocks();
});

describe('describeError', () => {
  it('keeps the name, the message, the HTTP status and the cause name, and nothing else', () => {
    const text = describeError(apiCallErrorLike());

    expect(text).toBe('AI_APICallError: Too many requests (HTTP 429) (cause: TypeError)');
    expect(text).not.toContain('PROMPT_MARKER');
    expect(text).not.toContain('RESPONSE_MARKER');
    expect(text).not.toContain('openrouter');
    expect(text).not.toContain('SECRETKEY');
    expect(text).not.toContain('HEADERKEY');
    expect(text).not.toContain('ECONNRESET');
  });

  it('reads the status from `status` when there is no `statusCode`', () => {
    expect(describeError(Object.assign(new Error('Unavailable'), { status: 503 }))).toBe(
      'Error: Unavailable (HTTP 503)',
    );
  });

  it('ignores a status that is not an HTTP status number', () => {
    expect(describeError(Object.assign(new Error('x'), { statusCode: '429' }))).toBe('Error: x');
    expect(describeError(Object.assign(new Error('x'), { statusCode: 42 }))).toBe('Error: x');
  });

  it('redacts bearer tokens, provider keys, Google keys and key query parameters', () => {
    expect(describeError(new Error('Bearer abc.def-123 rechazado'))).toBe('Error: Bearer [redacted] rechazado');
    expect(describeError(new Error('clave sk-ABCDEFGH12345678 y tvly-dev-SECRETVALUE1'))).toBe(
      'Error: clave [redacted] y [redacted]',
    );
    expect(describeError(new Error('GET https://x.test/v1?key=AIzaSyA1234567890abcdefghijklmnop failed'))).toBe(
      'Error: GET https://x.test/v1?key=[redacted] failed',
    );
  });

  it('redacts the value of a secret-named environment variable', () => {
    process.env.TEST_PROVIDER_KEY = 'hunter2-secret-value';
    expect(describeError(new Error('usando hunter2-secret-value'))).toBe('Error: usando [redacted]');
  });

  it('keeps only the first line of the message, so stack traces and bodies stay out', () => {
    expect(describeError(new Error('primera línea\n    at x (file.js:1:1)\n{"prompt":"PROMPT_MARKER"}'))).toBe(
      'Error: primera línea',
    );
  });

  it('cuts a long message to SHORT_ERROR_MAX_CHARS characters', () => {
    const text = describeError(new Error('x'.repeat(500)));

    expect(text).toBe(`Error: ${'x'.repeat(SHORT_ERROR_MAX_CHARS - 1)}…`);
  });

  it('describes a string by its text and any other non-error value as unknown', () => {
    expect(describeError('cadena suelta')).toBe('cadena suelta');
    expect(describeError(42)).toBe('unknown error');
    expect(describeError(null)).toBe('unknown error');
    expect(describeError(undefined)).toBe('unknown error');
    expect(describeError({})).toBe('unknown error');
  });

  it('names an object that only has a message, and an error with no message by its name', () => {
    expect(describeError({ message: 'objeto con mensaje' })).toBe('Error: objeto con mensaje');
    expect(describeError(new Error(''))).toBe('Error');
  });

  it('does not log a name that is not a plain identifier', () => {
    expect(describeError({ name: 'Bad name with PROMPT_MARKER', message: 'm' })).toBe('Error: m');
  });
});

describe('errorLine and logError', () => {
  it('puts the tag, the context and the description on one line', () => {
    expect(errorLine('[generator] run failed', 'run-1', new Error('boom'))).toBe(
      '[generator] run failed (run-1): Error: boom',
    );
    expect(errorLine('[chat] stream error', '', new Error('x'))).toBe('[chat] stream error: Error: x');
  });

  it('writes a single string to console.error and never the error object', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    logError('[chat] stream error', '', apiCallErrorLike());

    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]).toHaveLength(1);
    const line = error.mock.calls[0][0];
    expect(typeof line).toBe('string');
    expect(line).toBe('[chat] stream error: AI_APICallError: Too many requests (HTTP 429) (cause: TypeError)');
    expect(line).not.toContain('PROMPT_MARKER');
  });
});

describe('redactSecrets and toShortError', () => {
  it('leaves ordinary text untouched', () => {
    expect(redactSecrets('Generación fallida (research): sin resultados')).toBe(
      'Generación fallida (research): sin resultados',
    );
  });

  it('keeps toShortError for run errors: first line, redacted, capped', () => {
    expect(toShortError(new Error('primera línea\n    at x (file.js:1:1)'))).toBe('primera línea');
    expect(toShortError(new Error('x'.repeat(500)))).toHaveLength(SHORT_ERROR_MAX_CHARS);
    expect(cutText('abcdef', 4)).toBe('abc…');
  });
});
