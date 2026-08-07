import type { APIRoute } from 'astro';
import { streamText, convertToModelMessages } from 'ai';
import { loadSession } from '../../lib/sessions';
import { getOutputDir } from '../../lib/config';
import { buildReasoningProviderOptions, getModel, getProviderConfig, isReasoningEffort } from '../../lib/providers';
import { buildSystemPrompt } from '../../lib/chat';

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export const POST: APIRoute = async ({ request }) => {
  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const { messages, providerId, modelId, sessionDate, sessionTopic, reasoningEffort } = body;

  if (!messages || !providerId || !modelId || !sessionDate || !sessionTopic) {
    return new Response(
      JSON.stringify({ error: 'Missing required fields: messages, providerId, modelId, sessionDate, sessionTopic' }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    );
  }

  // undefined and null both mean Auto (no reasoning option); anything else
  // must be a valid low | medium | high.
  if (reasoningEffort != null && !isReasoningEffort(reasoningEffort)) {
    return new Response(JSON.stringify({ error: 'Invalid reasoningEffort: expected low, medium, or high' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const providerConfig = getProviderConfig(providerId);
  if (!providerConfig) {
    return new Response(JSON.stringify({ error: `Unknown provider: ${providerId}` }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let session;
  try {
    session = loadSession(getOutputDir(), sessionDate, sessionTopic);
  } catch (err) {
    console.error('[chat] loadSession error:', err);
    return jsonResponse({ error: 'Failed to load session content' }, 500);
  }
  if (!session) {
    return jsonResponse({ error: `Session not found: ${sessionDate}/${sessionTopic}` }, 404);
  }
  const systemPrompt = buildSystemPrompt({
    contentDe: session?.contentDe ?? null,
    contentEs: session?.contentEs ?? null,
  });

  let model;
  try {
    model = getModel(providerId, modelId);
  } catch (err) {
    console.error('[chat] getModel error:', err);
    return jsonResponse({ error: 'Model configuration error' }, 400);
  }

  try {
    const modelMessages = await convertToModelMessages(messages);
    const result = streamText({
      model,
      system: systemPrompt,
      messages: modelMessages,
      ...(reasoningEffort != null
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
    return jsonResponse({ error: 'Failed to start chat stream' }, 500);
  }
};
