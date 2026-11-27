import type {
  GenerationRun,
  GenerationSettings,
  GenerationTopic,
  TtsModel,
  TtsProvider,
  Weekday,
} from '../types/generation';

// --- Cliente de la API de generación (solo I/O, sin lógica de UI) ---

const BASE = '/api/generation';

/** Campos de un tema en el alta y la edición. */
export interface TopicInput {
  name: string;
  instructions?: string;
  /** 0 = domingo … 6 = sábado. */
  days: Weekday[];
  enabled?: boolean;
}

/** Cambios parciales de un tema (PATCH). */
export type TopicPatch = Partial<TopicInput>;

/** Error de la API: `message` viene de `{ error }` y `status` es el HTTP (0 = sin conexión). */
export class GenerationApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'GenerationApiError';
    this.status = status;
  }
}

/** Mensaje legible para mostrar en la UI. */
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
    /* cuerpo que no es JSON: me quedo con el status */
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

/** Temas de generación (sin orden garantizado: la UI ordena por nombre). */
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

/** Encola una generación manual. Lanza GenerationApiError 409 si el tema ya se está generando. */
export async function runTopic(id: string): Promise<GenerationRun> {
  const res = await send('POST', `/topics/${encodeURIComponent(id)}/run`);
  const data = (await res.json()) as { run: GenerationRun };
  return data.run;
}

/** Últimos runs, el más reciente primero. */
export async function listRuns(limit = 20): Promise<GenerationRun[]> {
  const res = await send('GET', `/runs?limit=${limit}`);
  const data = (await res.json()) as { runs?: GenerationRun[] };
  return data.runs ?? [];
}

export async function getSettings(): Promise<GenerationSettings> {
  const res = await send('GET', '/settings');
  return (await res.json()) as GenerationSettings;
}

/** Guarda los ajustes completos. Lanza GenerationApiError 400 si el servidor los rechaza. */
export async function saveSettings(settings: GenerationSettings): Promise<GenerationSettings> {
  const res = await send('PUT', '/settings', settings);
  return (await res.json()) as GenerationSettings;
}

/**
 * Muestra de audio (audio/mpeg) de una voz. El servidor la cachea, así que repetirla no
 * vuelve a llamar al proveedor. Lanza GenerationApiError con el `{ error }` del servidor.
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
