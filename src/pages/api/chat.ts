import type { APIRoute } from 'astro';
import { streamText, convertToModelMessages } from 'ai';
import { loadSession } from '../../lib/sessions';
import { getOutputDir } from '../../lib/config';
import { getModel, getProviderConfig } from '../../lib/providers';
import { buildSystemPrompt } from '../../lib/chat';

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

  const { messages, providerId, modelId, sessionDate, sessionTopic } = body;

  if (!messages || !providerId || !modelId || !sessionDate || !sessionTopic) {
    return new Response(
      JSON.stringify({ error: 'Missing required fields: messages, providerId, modelId, sessionDate, sessionTopic' }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const providerConfig = getProviderConfig(providerId);
  if (!providerConfig) {
    return new Response(JSON.stringify({ error: `Unknown provider: ${providerId}` }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const session = loadSession(getOutputDir(), sessionDate, sessionTopic);
  const systemPrompt = buildSystemPrompt({
    contentDe: session?.contentDe ?? null,
    contentEs: session?.contentEs ?? null,
  });

  let model;
  try {
    model = getModel(providerId, modelId);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[chat] getModel error:', message);
    return new Response(JSON.stringify({ error: message }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const modelMessages = await convertToModelMessages(messages);
    const result = streamText({
      model,
      system: systemPrompt,
      messages: modelMessages,
    });

    return result.toUIMessageStreamResponse({
      onError: (err) => {
        const message = err instanceof Error ? err.message : 'Unknown error';
        console.error('[chat] stream error:', message);
        return message;
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[chat] streamText error:', message);
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};
