import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DEFAULT_GENERATION_SETTINGS, type RunGenerationResult, type TtsModel } from '../../src/types/generation';
import { getDb, resetDb } from '../../src/lib/database';
import { MAX_MANUAL_RUNS_PER_DAY, waitForGenerationIdle } from '../../src/lib/generator/queue';
import { createRun } from '../../src/lib/generator/runs';
import { createTopic, MAX_TOPICS_PER_USER } from '../../src/lib/generator/topics';
import { GET as topicsGet, POST as topicsPost, ALL as topicsAll } from '../../src/pages/api/generation/topics/index';
import { PATCH as topicPatch, DELETE as topicDelete, ALL as topicItemAll } from '../../src/pages/api/generation/topics/[id]';
import { POST as runPost, ALL as runAll } from '../../src/pages/api/generation/topics/[id]/run';
import { GET as runsGet, ALL as runsAll } from '../../src/pages/api/generation/runs/index';
import { POST as cancelPost, ALL as cancelAll } from '../../src/pages/api/generation/runs/[id]/cancel';
import { GET as settingsGet, PUT as settingsPut, ALL as settingsAll } from '../../src/pages/api/generation/settings';
import { GenerationApiError, previewVoice } from '../../src/lib/generationClient';

// The real pipeline calls an LLM: these tests replace it with a fake.
const pipeline = vi.hoisted(() => ({ runGeneration: vi.fn() }));
vi.mock('../../src/lib/generator/pipeline', () => pipeline);

// Only 'opencode-go' exists in this test's provider config.
vi.mock('../../src/lib/providers', () => ({
  getProviderConfig: (id: string) =>
    id === 'opencode-go'
      ? { id, name: 'OpenCode Go', baseURL: 'https://example.test/v1', apiKeyEnv: 'OPENCODE_GO_API_KEY' }
      : null,
}));

const TOPICS_URL = 'http://localhost/api/generation/topics';
const RUNS_URL = 'http://localhost/api/generation/runs';
const SETTINGS_URL = 'http://localhost/api/generation/settings';

let tempDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'generation-api-test-'));
  process.env.DATA_DIR = tempDir;
  resetDb();
  pipeline.runGeneration.mockReset();
  pipeline.runGeneration.mockImplementation(async (input) => ({
    sessionDate: input.sessionDate,
    sessionTopic: input.topic.slug,
    files: [],
  }));
});

afterEach(async () => {
  await waitForGenerationIdle();
  resetDb();
  delete process.env.DATA_DIR;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function request(url: string, method: string, body?: unknown, contentType = 'application/json'): Request {
  return new Request(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': contentType },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
}

/** Minimal APIRoute context: only what these handlers read. */
function ctx(req: Request, params: Record<string, string> = {}) {
  return { request: req, params, url: new URL(req.url) } as any;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function createTopicViaApi(name = 'Inteligencia Artificial', days = [1]) {
  const res = await topicsPost(ctx(request(TOPICS_URL, 'POST', { name, days })));
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; name: string; slug: string };
}

async function listRunsViaApi(query = '') {
  const res = await runsGet(ctx(request(`${RUNS_URL}${query}`, 'GET')));
  return { status: res.status, body: await res.json() };
}

describe('GET and POST /api/generation/topics', () => {
  it('lists no topics on a fresh database', async () => {
    const res = await topicsGet(ctx(request(TOPICS_URL, 'GET')));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ topics: [] });
  });

  it('creates a topic with 201, its slug and sorted days', async () => {
    const res = await topicsPost(
      ctx(request(TOPICS_URL, 'POST', { name: 'Inteligencia Artificial', days: [5, 1], instructions: 'Fuentes de España' })),
    );

    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      name: 'Inteligencia Artificial',
      slug: 'inteligencia-artificial',
      instructions: 'Fuentes de España',
      days: [1, 5],
      enabled: true,
    });
  });

  it('answers 400 with the offending field', async () => {
    const res = await topicsPost(ctx(request(TOPICS_URL, 'POST', { name: '', days: [1] })));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.field).toBe('name');
    expect(body.error).toMatch(/name/);
  });

  it('answers 400 for invalid JSON and for a non-object body', async () => {
    const invalid = await topicsPost(ctx(request(TOPICS_URL, 'POST', '{nope')));
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: 'Invalid JSON' });

    const array = await topicsPost(ctx(request(TOPICS_URL, 'POST', [1, 2])));
    expect(array.status).toBe(400);
    expect(await array.json()).toEqual({ error: 'Body must be a JSON object' });
  });

  it('answers 415 when the body is not application/json', async () => {
    const res = await topicsPost(ctx(request(TOPICS_URL, 'POST', '{"name":"x","days":[1]}', 'text/plain')));
    expect(res.status).toBe(415);
  });

  it('lists the created topics', async () => {
    await createTopicViaApi('Alfa');
    await createTopicViaApi('Beta');

    const res = await topicsGet(ctx(request(TOPICS_URL, 'GET')));
    const { topics } = await res.json();
    expect(topics.map((t: { name: string }) => t.name)).toEqual(['Alfa', 'Beta']);
  });

  it('answers 405 with Allow for other methods', async () => {
    const res = await topicsAll(ctx(request(TOPICS_URL, 'PUT')));
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('GET, POST');
  });
});

describe('PATCH and DELETE /api/generation/topics/:id', () => {
  it('updates the given fields and keeps the slug', async () => {
    const topic = await createTopicViaApi();

    const res = await topicPatch(
      ctx(request(`${TOPICS_URL}/${topic.id}`, 'PATCH', { name: 'Historia', enabled: false, days: [6, 2] }), { id: topic.id }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id: topic.id,
      name: 'Historia',
      slug: 'inteligencia-artificial',
      enabled: false,
      days: [2, 6],
    });
  });

  it('answers 404 for an unknown topic', async () => {
    const res = await topicPatch(
      ctx(request(`${TOPICS_URL}/missing`, 'PATCH', { name: 'x' }), { id: 'missing' }),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
  });

  it('answers 400 when the patch has no updatable field', async () => {
    const topic = await createTopicViaApi();
    const res = await topicPatch(ctx(request(`${TOPICS_URL}/${topic.id}`, 'PATCH', { slug: 'otro' }), { id: topic.id }));

    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/No updatable fields/);
  });

  it('answers 400 with the field for an invalid value', async () => {
    const topic = await createTopicViaApi();
    const res = await topicPatch(ctx(request(`${TOPICS_URL}/${topic.id}`, 'PATCH', { days: [9] }), { id: topic.id }));

    expect(res.status).toBe(400);
    expect((await res.json()).field).toBe('days');
  });

  it('answers 415 when the body is not application/json', async () => {
    const topic = await createTopicViaApi();
    const res = await topicPatch(
      ctx(request(`${TOPICS_URL}/${topic.id}`, 'PATCH', '{"name":"x"}', 'text/plain'), { id: topic.id }),
    );
    expect(res.status).toBe(415);
  });

  it('deletes the topic with 204; its runs keep the topic name', async () => {
    const topic = await createTopicViaApi('Historia');
    await runPost(ctx(request(`${TOPICS_URL}/${topic.id}/run`, 'POST'), { id: topic.id }));
    await waitForGenerationIdle();

    const res = await topicDelete(ctx(request(`${TOPICS_URL}/${topic.id}`, 'DELETE'), { id: topic.id }));
    expect(res.status).toBe(204);

    const listed = await (await topicsGet(ctx(request(TOPICS_URL, 'GET')))).json();
    expect(listed.topics).toEqual([]);
    const { body } = await listRunsViaApi();
    expect(body.runs[0]).toMatchObject({ topic_id: null, topic_name: 'Historia' });
  });

  it('answers 404 when deleting an unknown topic', async () => {
    const res = await topicDelete(ctx(request(`${TOPICS_URL}/missing`, 'DELETE'), { id: 'missing' }));
    expect(res.status).toBe(404);
  });

  it('answers 405 with Allow for other methods', async () => {
    const res = await topicItemAll(ctx(request(`${TOPICS_URL}/x`, 'GET'), { id: 'x' }));
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('DELETE, PATCH');
  });
});

describe('POST /api/generation/topics/:id/run', () => {
  it('answers 202 with the queued run, which then completes in the background', async () => {
    const topic = await createTopicViaApi();

    const res = await runPost(ctx(request(`${TOPICS_URL}/${topic.id}/run`, 'POST'), { id: topic.id }));

    expect(res.status).toBe(202);
    const { run } = await res.json();
    expect(run).toMatchObject({
      trigger: 'manual',
      status: 'running',
      step: null,
      topic_id: topic.id,
      topic_name: 'Inteligencia Artificial',
    });

    await waitForGenerationIdle();
    const { body } = await listRunsViaApi();
    expect(body.runs[0]).toMatchObject({ id: run.id, status: 'success', step: 'done', session_topic: topic.slug });
  });

  it('answers 404 for an unknown topic', async () => {
    const res = await runPost(ctx(request(`${TOPICS_URL}/missing/run`, 'POST'), { id: 'missing' }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
  });

  it('answers 409 with an error while the topic has a run in progress', async () => {
    const topic = await createTopicViaApi();
    // The run starts as soon as the pipeline is imported (async): wait until
    // the fake starts, and the gate is always closed in `finally` so the queue is not left hanging.
    const gate = deferred<RunGenerationResult>();
    const started = vi.fn();
    pipeline.runGeneration.mockImplementationOnce(() => {
      started();
      return gate.promise;
    });

    try {
      const first = await runPost(ctx(request(`${TOPICS_URL}/${topic.id}/run`, 'POST'), { id: topic.id }));
      expect(first.status).toBe(202);
      await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(1));

      const second = await runPost(ctx(request(`${TOPICS_URL}/${topic.id}/run`, 'POST'), { id: topic.id }));
      expect(second.status).toBe(409);
      expect((await second.json()).error).toMatch(/already running/);
    } finally {
      gate.resolve({ sessionDate: '2026-06-15', sessionTopic: topic.slug, files: [] });
      await waitForGenerationIdle();
    }
  });

  it('answers 405 with Allow for other methods', async () => {
    const res = await runAll(ctx(request(`${TOPICS_URL}/x/run`, 'GET'), { id: 'x' }));
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST');
  });
});

describe('GET /api/generation/runs', () => {
  it('lists no runs on a fresh database', async () => {
    const { status, body } = await listRunsViaApi();
    expect(status).toBe(200);
    expect(body).toEqual({ runs: [] });
  });

  it('lists the newest runs first and honours limit', async () => {
    const names = ['Alfa', 'Beta', 'Gamma'];
    for (const name of names) {
      const topic = await createTopicViaApi(name);
      await runPost(ctx(request(`${TOPICS_URL}/${topic.id}/run`, 'POST'), { id: topic.id }));
    }
    await waitForGenerationIdle();

    const { body } = await listRunsViaApi('?limit=2');
    expect(body.runs.map((run: { topic_name: string }) => run.topic_name)).toEqual(['Gamma', 'Beta']);
    expect((await listRunsViaApi()).body.runs).toHaveLength(3);
  });

  it.each(['0', '101', 'abc', '1.5', '-3', ''])('answers 400 for limit=%s', async (limit) => {
    const { status, body } = await listRunsViaApi(`?limit=${limit}`);
    expect(status).toBe(400);
    expect(body.error).toMatch(/limit/);
  });

  it('accepts the upper bound limit=100', async () => {
    expect((await listRunsViaApi('?limit=100')).status).toBe(200);
  });

  it('answers 405 with Allow for other methods', async () => {
    const res = await runsAll(ctx(request(RUNS_URL, 'POST')));
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('GET');
  });
});

describe('GET and PUT /api/generation/settings', () => {
  it('returns the default settings on a fresh database', async () => {
    const res = await settingsGet(ctx(request(SETTINGS_URL, 'GET')));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(DEFAULT_GENERATION_SETTINGS);
  });

  it('merges the given fields, returns the result and persists it', async () => {
    const res = await settingsPut(ctx(request(SETTINGS_URL, 'PUT', { runAt: '06:30' })));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...DEFAULT_GENERATION_SETTINGS, runAt: '06:30' });
    const stored = await (await settingsGet(ctx(request(SETTINGS_URL, 'GET')))).json();
    expect(stored.runAt).toBe('06:30');
  });

  it('answers 400 with the field for an invalid runAt', async () => {
    const res = await settingsPut(ctx(request(SETTINGS_URL, 'PUT', { runAt: '7:00' })));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.field).toBe('runAt');
    expect(body.error).toMatch(/runAt/);
  });

  it('answers 400 for an unknown provider', async () => {
    const res = await settingsPut(ctx(request(SETTINGS_URL, 'PUT', { providerId: 'nope' })));

    expect(res.status).toBe(400);
    expect((await res.json()).field).toBe('providerId');
  });

  it('answers 400 for an invalid timezone', async () => {
    const res = await settingsPut(ctx(request(SETTINGS_URL, 'PUT', { timezone: 'Mars/Olympus' })));

    expect(res.status).toBe(400);
    expect((await res.json()).field).toBe('timezone');
  });

  it('answers 400 for invalid JSON and 415 without a JSON content type', async () => {
    const invalid = await settingsPut(ctx(request(SETTINGS_URL, 'PUT', '{nope')));
    expect(invalid.status).toBe(400);

    const wrongType = await settingsPut(ctx(request(SETTINGS_URL, 'PUT', '{"runAt":"06:30"}', 'text/plain')));
    expect(wrongType.status).toBe(415);
  });

  it('defaults the voice to Gemini Flash Lite with Kore', async () => {
    const body = await (await settingsGet(ctx(request(SETTINGS_URL, 'GET')))).json();
    expect(body).toMatchObject({ ttsModel: 'google/gemini-3.8-flash-lite-tts', ttsVoice: 'Kore' });
  });

  it('saves the voice model and voice, and keeps them when other fields change', async () => {
    const res = await settingsPut(
      ctx(request(SETTINGS_URL, 'PUT', { ttsModel: 'google/gemini-3.8-flash-tts', ttsVoice: 'Zephyr' })),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ...DEFAULT_GENERATION_SETTINGS,
      ttsModel: 'google/gemini-3.8-flash-tts',
      ttsVoice: 'Zephyr',
    });

    const later = await settingsPut(ctx(request(SETTINGS_URL, 'PUT', { runAt: '06:30' })));
    expect(await later.json()).toMatchObject({
      runAt: '06:30',
      ttsModel: 'google/gemini-3.8-flash-tts',
      ttsVoice: 'Zephyr',
    });
  });

  it('answers 400 with the field for an unknown voice model', async () => {
    const res = await settingsPut(ctx(request(SETTINGS_URL, 'PUT', { ttsModel: 'openai/tts-1' })));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.field).toBe('ttsModel');
    expect(body.error).toMatch(/ttsModel/);
  });

  it('answers 400 with the field for a voice that is not in the list (case-sensitive)', async () => {
    const res = await settingsPut(ctx(request(SETTINGS_URL, 'PUT', { ttsVoice: 'kore' })));

    expect(res.status).toBe(400);
    expect((await res.json()).field).toBe('ttsVoice');
  });

  it('saves nothing when a voice field is invalid, even if the other fields are valid', async () => {
    const res = await settingsPut(ctx(request(SETTINGS_URL, 'PUT', { runAt: '06:30', ttsVoice: 'Nadie' })));

    expect(res.status).toBe(400);
    const stored = await (await settingsGet(ctx(request(SETTINGS_URL, 'GET')))).json();
    expect(stored).toEqual(DEFAULT_GENERATION_SETTINGS);
  });

  it('answers 405 with Allow for other methods', async () => {
    const res = await settingsAll(ctx(request(SETTINGS_URL, 'DELETE')));
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('GET, PUT');
  });
});

describe('generationClient.previewVoice', () => {
  const PREVIEW: { model: TtsModel; voice: string } = { model: 'google/gemini-3.8-flash-tts', voice: 'Zephyr' };
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts the model and voice as JSON and resolves to the audio blob', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } }),
    );

    const blob = await previewVoice(PREVIEW);

    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe('audio/mpeg');
    expect(blob.size).toBe(3);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/generation/voice-preview');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body as string)).toEqual(PREVIEW);
  });

  it('rejects with the server error message and status', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Unknown voice' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const error = (await previewVoice(PREVIEW).catch((err: unknown) => err)) as GenerationApiError;
    expect(error).toBeInstanceOf(GenerationApiError);
    expect(error.message).toBe('Unknown voice');
    expect(error.status).toBe(400);
  });

  it('falls back to the status when the error body is not JSON', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>Bad Gateway</html>', { status: 502 }));

    await expect(previewVoice(PREVIEW)).rejects.toThrow('Error 502');
  });

  it('rejects with a connection message when the request cannot be sent', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));

    await expect(previewVoice(PREVIEW)).rejects.toThrow('No se pudo conectar con el servidor.');
  });
});

describe('per-user limits on topics and runs', () => {
  it('answers 409 for a 21st topic', async () => {
    for (let n = 1; n <= MAX_TOPICS_PER_USER; n += 1) await createTopicViaApi(`Tema ${n}`);

    const res = await topicsPost(ctx(request(TOPICS_URL, 'POST', { name: 'Tema 21', days: [1] })));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'Has alcanzado el máximo de 20 temas.' });
  });

  it('answers 429 for a fourth run queued or running at the same time', async () => {
    const gate = deferred<RunGenerationResult>();
    pipeline.runGeneration.mockImplementation(() => gate.promise);
    const topics: { id: string }[] = [];
    for (const name of ['Alfa', 'Beta', 'Gamma', 'Delta']) topics.push(await createTopicViaApi(name));

    try {
      for (const topic of topics.slice(0, 3)) {
        const res = await runPost(ctx(request(`${TOPICS_URL}/${topic.id}/run`, 'POST'), { id: topic.id }));
        expect(res.status).toBe(202);
      }
      const res = await runPost(ctx(request(`${TOPICS_URL}/${topics[3].id}/run`, 'POST'), { id: topics[3].id }));

      expect(res.status).toBe(429);
      expect(await res.json()).toEqual({ error: 'Ya tienes 3 generaciones en cola. Espera a que terminen.' });
    } finally {
      gate.resolve({ sessionDate: '2026-06-15', sessionTopic: 'alfa', files: [] });
      await waitForGenerationIdle();
    }
  });

  it('answers 429 once the user has requested the daily maximum of manual runs', async () => {
    const topic = await createTopicViaApi('Historia');
    for (let n = 0; n < MAX_MANUAL_RUNS_PER_DAY; n += 1) {
      const res = await runPost(ctx(request(`${TOPICS_URL}/${topic.id}/run`, 'POST'), { id: topic.id }));
      expect(res.status).toBe(202);
      await waitForGenerationIdle();
    }

    const res = await runPost(ctx(request(`${TOPICS_URL}/${topic.id}/run`, 'POST'), { id: topic.id }));

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'Has alcanzado el máximo de 10 generaciones manuales por día.' });
  });
});

describe('POST /api/generation/runs/:id/cancel', () => {
  const cancelUrl = (id: string) => `${RUNS_URL}/${id}/cancel`;

  it('drops a queued run without starting it, and answers 200', async () => {
    const gate = deferred<RunGenerationResult>();
    pipeline.runGeneration.mockImplementation(() => gate.promise);
    const first = await createTopicViaApi('Alfa');
    const second = await createTopicViaApi('Beta');

    try {
      await runPost(ctx(request(`${TOPICS_URL}/${first.id}/run`, 'POST'), { id: first.id }));
      const { run: queued } = await (
        await runPost(ctx(request(`${TOPICS_URL}/${second.id}/run`, 'POST'), { id: second.id }))
      ).json();
      await vi.waitFor(() => expect(pipeline.runGeneration).toHaveBeenCalledTimes(1));

      const res = await cancelPost(ctx(request(cancelUrl(queued.id), 'POST'), { id: queued.id }));

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      const { body } = await listRunsViaApi();
      expect(body.runs.find((run: { id: string }) => run.id === queued.id)).toMatchObject({
        status: 'error',
        error: 'Cancelado',
      });
      expect(pipeline.runGeneration).toHaveBeenCalledTimes(1);
    } finally {
      gate.resolve({ sessionDate: '2026-06-15', sessionTopic: 'alfa', files: [] });
      await waitForGenerationIdle();
    }
  });

  it('aborts the run in progress, which ends as Cancelado once the pipeline stops', async () => {
    pipeline.runGeneration.mockImplementation(
      (input: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          input.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const topic = await createTopicViaApi('Alfa');
    const { run } = await (
      await runPost(ctx(request(`${TOPICS_URL}/${topic.id}/run`, 'POST'), { id: topic.id }))
    ).json();
    await vi.waitFor(() => expect(pipeline.runGeneration).toHaveBeenCalledTimes(1));

    const res = await cancelPost(ctx(request(cancelUrl(run.id), 'POST'), { id: run.id }));
    await waitForGenerationIdle();

    expect(res.status).toBe(200);
    const { body } = await listRunsViaApi();
    expect(body.runs[0]).toMatchObject({ id: run.id, status: 'error', error: 'Cancelado' });
  });

  it('answers 409 for a run that has already finished', async () => {
    const topic = await createTopicViaApi('Alfa');
    const { run } = await (
      await runPost(ctx(request(`${TOPICS_URL}/${topic.id}/run`, 'POST'), { id: topic.id }))
    ).json();
    await waitForGenerationIdle();

    const res = await cancelPost(ctx(request(cancelUrl(run.id), 'POST'), { id: run.id }));

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/ya terminó/);
  });

  it('closes a running run that the queue does not hold as Cancelado', async () => {
    const topic = await createTopicViaApi('Alfa');
    // The queue is created first: its first use marks the runs of an earlier process as interrupted.
    await waitForGenerationIdle();
    const orphan = createRun(getDb(), {
      topic: { id: topic.id, name: topic.name },
      trigger: 'manual',
      sessionDate: '2026-06-15',
    });

    const res = await cancelPost(ctx(request(cancelUrl(orphan.id), 'POST'), { id: orphan.id }));

    expect(res.status).toBe(200);
    const { body } = await listRunsViaApi();
    expect(body.runs.find((run: { id: string }) => run.id === orphan.id)).toMatchObject({
      status: 'error',
      error: 'Cancelado',
    });
  });

  it('answers 404 for an unknown run and for a run that belongs to another user', async () => {
    const missing = await cancelPost(ctx(request(cancelUrl('missing'), 'POST'), { id: 'missing' }));
    expect(missing.status).toBe(404);

    const aliceTopic = createTopic(getDb(), { name: 'Alicia', days: [1] }, 'alice@example.com');
    const aliceRun = createRun(getDb(), {
      topic: aliceTopic,
      trigger: 'manual',
      sessionDate: '2026-06-15',
      userId: 'alice@example.com',
    });
    const res = await cancelPost(ctx(request(cancelUrl(aliceRun.id), 'POST'), { id: aliceRun.id }));

    expect(res.status).toBe(404);
    expect(getDb().prepare('SELECT status FROM generation_runs WHERE id = ?').get(aliceRun.id)).toEqual({
      status: 'running',
    });
  });

  it('answers 405 with Allow for other methods', async () => {
    const res = await cancelAll(ctx(request(cancelUrl('x'), 'GET'), { id: 'x' }));

    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST');
  });
});
