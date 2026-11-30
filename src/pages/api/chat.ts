import type { APIRoute } from 'astro';
import { randomUUID } from 'node:crypto';
import { streamText, convertToModelMessages } from 'ai';
import { loadSession } from '../../lib/sessions';
import { requestUser } from '../../lib/auth/user';
import { getUserOutputDir } from '../../lib/config';
import { buildReasoningProviderOptions, getModel, getProviderConfig, isReasoningEffort } from '../../lib/providers';
import { buildSystemPrompt } from '../../lib/chat';
import { getDb } from '../../lib/database';
import { parseBaseLanguage, resolveRequestLanguage } from '../../lib/preferences';
import { isNonEmptyString, isRecord, jsonError, methodNotAllowed } from '../../lib/api';
import { sanitizeChatMessages } from '../../lib/chatMessages';

/** Tope de tokens de salida por respuesta: acota el coste y la duración de cada petición. */
const MAX_OUTPUT_TOKENS = 8192;

/** ID de chat que envía useChat como `id`: formato de generateId() y apto para cabeceras HTTP. */
const CHAT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export const POST: APIRoute = async ({ request, locals, cookies }) => {
  const { userId } = requestUser(locals);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'Invalid JSON');
  }
  if (!isRecord(body)) return jsonError(400, 'Request body must be a JSON object');

  const { id, messages, providerId, modelId, sessionDate, sessionTopic, reasoningEffort } = body;

  if (
    !messages ||
    !isNonEmptyString(providerId) ||
    !isNonEmptyString(modelId) ||
    !isNonEmptyString(sessionDate) ||
    !isNonEmptyString(sessionTopic)
  ) {
    return jsonError(400, 'Missing required fields: messages, providerId, modelId, sessionDate, sessionTopic');
  }
  // Historial saneado: solo texto de usuario y asistente, con topes de tamaño (ver chatMessages.ts).
  const sanitized = sanitizeChatMessages(messages);
  if (!sanitized.ok) return jsonError(sanitized.status, sanitized.error);

  // undefined and null both mean Auto (no reasoning option); anything else
  // must be a valid low | medium | high.
  if (reasoningEffort != null && !isReasoningEffort(reasoningEffort)) {
    return jsonError(400, 'Invalid reasoningEffort: expected low, medium, or high');
  }

  const providerConfig = getProviderConfig(providerId);
  if (!providerConfig) return jsonError(400, `Unknown provider: ${providerId}`);

  let session;
  try {
    session = loadSession(getUserOutputDir(userId), sessionDate, sessionTopic);
  } catch (err) {
    console.error('[chat] loadSession error:', err);
    return jsonError(500, 'Failed to load session content');
  }
  if (!session) {
    return jsonError(404, `Session not found: ${sessionDate}/${sessionTopic}`);
  }
  // Idioma base: el del cuerpo (validado) o el del usuario (preferencias → cookie → 'es').
  const baseLanguage = parseBaseLanguage(body.baseLanguage) ?? resolveRequestLanguage({
    cookies,
    ...(locals?.user ? { db: getDb(), userId, isAuthenticated: true } : {}),
  });
  const systemPrompt = buildSystemPrompt({
    contentDe: session.contentDe,
    contentEs: session.contentEs,
    contentEn: session.contentEn,
    baseLanguage,
  });

  // El chat de useChat es una conversación: su ID viaja al proveedor como ID de sesión.
  const sessionId = typeof id === 'string' && CHAT_ID_PATTERN.test(id) ? id : randomUUID();

  let model;
  try {
    model = getModel(providerId, modelId, { sessionId, userId });
  } catch (err) {
    console.error('[chat] getModel error:', err);
    return jsonError(400, 'Model configuration error');
  }

  try {
    const modelMessages = await convertToModelMessages(sanitized.messages);
    const result = streamText({
      model,
      system: systemPrompt,
      messages: modelMessages,
      // Si el navegador cancela (stop o cierre), también se aborta la petición upstream.
      abortSignal: request.signal,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      // Un solo reintento ante fallos transitorios del proveedor.
      maxRetries: 1,
      ...(isReasoningEffort(reasoningEffort)
        ? { providerOptions: buildReasoningProviderOptions(providerId, reasoningEffort) }
        : {}),
    });

    return result.toUIMessageStreamResponse({
      onError: (err) => {
        console.error('[chat] stream error:', err);
        return 'Streaming error';
      },
    });
  } catch (err) {
    console.error('[chat] streamText error:', err);
    return jsonError(500, 'Failed to start chat stream');
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
