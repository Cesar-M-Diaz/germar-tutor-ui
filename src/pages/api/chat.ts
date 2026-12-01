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
import { aiLimitResponse, consumeAiQuota } from '../../lib/rateLimit';
import { logError } from '../../lib/logSafe';

/** Output token cap per response: bounds the cost and duration of each request. */
const MAX_OUTPUT_TOKENS = 8192;

/** Chat ID that useChat sends as `id`: generateId() format, safe for HTTP headers. */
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
  // Sanitized history: only user and assistant text, with size caps (see chatMessages.ts).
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
    logError('[chat] loadSession error', '', err);
    return jsonError(500, 'Failed to load session content');
  }
  if (!session) {
    return jsonError(404, `Session not found: ${sessionDate}/${sessionTopic}`);
  }
  // Base language: the one from the body (validated) or the user's (preferences → cookie → 'es').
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

  // The useChat chat is a conversation: its ID travels to the provider as the session ID.
  const sessionId = typeof id === 'string' && CHAT_ID_PATTERN.test(id) ? id : randomUUID();

  let model;
  try {
    model = getModel(providerId, modelId, { sessionId, userId });
  } catch (err) {
    logError('[chat] getModel error', '', err);
    return jsonError(400, 'Model configuration error');
  }

  // Counted only now: every check above answers without reaching the provider.
  const quota = consumeAiQuota(getDb(), userId, 'chat');
  if (!quota.ok) return aiLimitResponse(quota);

  try {
    const modelMessages = await convertToModelMessages(sanitized.messages);
    const result = streamText({
      model,
      system: systemPrompt,
      messages: modelMessages,
      // If the browser cancels (stop or close), the upstream request is aborted too.
      abortSignal: request.signal,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      // A single retry on transient provider failures.
      maxRetries: 1,
      ...(isReasoningEffort(reasoningEffort)
        ? { providerOptions: buildReasoningProviderOptions(providerId, reasoningEffort) }
        : {}),
    });

    return result.toUIMessageStreamResponse({
      onError: (err) => {
        logError('[chat] stream error', '', err);
        return 'Streaming error';
      },
    });
  } catch (err) {
    logError('[chat] streamText error', '', err);
    return jsonError(500, 'Failed to start chat stream');
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
