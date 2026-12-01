import type {
  GenerationRun,
  GenerationSettings,
  GenerationTopic,
  TtsModel,
  TtsProvider,
  Weekday,
} from '../types/generation';

// --- Client for the generation API (I/O only, no UI logic) ---

const BASE = '/api/generation';

/** Topic fields for creation and editing. */
export interface TopicInput {
  name: string;
  instructions?: string;
  /** 0 = Sunday … 6 = Saturday. */
  days: Weekday[];
  enabled?: boolean;
}

/** Partial changes to a topic (PATCH). */
export type TopicPatch = Partial<TopicInput>;

/** API error: `message` comes from `{ error }` and `status` is the HTTP status (0 = no connection). */
export class GenerationApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'GenerationApiError';
    this.status = status;
  }
}

/** Human-readable message to show in the UI. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Error inesperado.';
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

async function readError(res: Response): Promise<string> {
  try {
    const data: unknown = await res.json();
    if (
      typeof data === 'object' &&
      data !== null &&
      'error' in data &&
      typeof data.error === 'string' &&
      data.error
    ) {
      return data.error;
    }
  } catch {
    /* body is not JSON: keep the status */
  }
  return `Error ${res.status}`;
}

async function send(method: Method, path: string, body?: unknown): Promise<Response> {
  const init: RequestInit = { method };
  if (method === 'GET') init.cache = 'no-store';
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }

  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, init);
  } catch {
    throw new GenerationApiError('No se pudo conectar con el servidor.', 0);
  }
  if (!res.ok) throw new GenerationApiError(await readError(res), res.status);
  return res;
}

/** Generation topics (no guaranteed order: the UI sorts by name). */
export async function listTopics(): Promise<GenerationTopic[]> {
  const res = await send('GET', '/topics');
  const data = (await res.json()) as { topics?: GenerationTopic[] };
  return data.topics ?? [];
}

export async function createTopic(input: TopicInput): Promise<GenerationTopic> {
  const res = await send('POST', '/topics', input);
  return (await res.json()) as GenerationTopic;
}

export async function updateTopic(id: string, patch: TopicPatch): Promise<GenerationTopic> {
  const res = await send('PATCH', `/topics/${encodeURIComponent(id)}`, patch);
  return (await res.json()) as GenerationTopic;
}

export async function deleteTopic(id: string): Promise<void> {
  await send('DELETE', `/topics/${encodeURIComponent(id)}`);
}

/** Queues a manual generation. Throws GenerationApiError 409 if the topic is already being generated. */
export async function runTopic(id: string): Promise<GenerationRun> {
  const res = await send('POST', `/topics/${encodeURIComponent(id)}/run`);
  const data = (await res.json()) as { run: GenerationRun };
  return data.run;
}

/** Latest runs, most recent first. */
export async function listRuns(limit = 20): Promise<GenerationRun[]> {
  const res = await send('GET', `/runs?limit=${limit}`);
  const data = (await res.json()) as { runs?: GenerationRun[] };
  return data.runs ?? [];
}

/**
 * Cancels a queued or running generation. Throws GenerationApiError 404 (not found) or
 * 409 (already finished), with the server's message.
 */
export async function cancelRun(runId: string): Promise<void> {
  await send('POST', `/runs/${encodeURIComponent(runId)}/cancel`);
}

export async function getSettings(): Promise<GenerationSettings> {
  const res = await send('GET', '/settings');
  return (await res.json()) as GenerationSettings;
}

/** Saves the full settings. Throws GenerationApiError 400 if the server rejects them. */
export async function saveSettings(settings: GenerationSettings): Promise<GenerationSettings> {
  const res = await send('PUT', '/settings', settings);
  return (await res.json()) as GenerationSettings;
}

/**
 * Audio sample (audio/mpeg) of a voice. The server caches it, so repeating it does not
 * call the provider again. Throws GenerationApiError with the server's `{ error }`.
 */
export async function previewVoice({
  provider,
  model,
  voice,
}: {
  provider?: TtsProvider;
  model: TtsModel;
  voice: string;
}): Promise<Blob> {
  const res = await send('POST', '/voice-preview', provider ? { provider, model, voice } : { model, voice });
  return res.blob();
}
