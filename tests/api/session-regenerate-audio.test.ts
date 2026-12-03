import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The audio is synthesized by the pipeline (a paid TTS call): the route tests hold each regeneration
// open until the test releases it, so the queue state is known at every step.
const pipeline = vi.hoisted(() => ({ regenerateSessionAudio: vi.fn() }));
vi.mock('../../src/lib/generator/pipeline', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/generator/pipeline')>()),
  regenerateSessionAudio: pipeline.regenerateSessionAudio,
}));

import { ALL, POST } from '../../src/pages/api/sessions/[date]/[topic]/regenerate-audio';
import { getDb, resetDb } from '../../src/lib/database';
import { MAX_MANUAL_RUNS_PER_DAY, waitForGenerationIdle } from '../../src/lib/generator/queue';
import { createRun, finishRun } from '../../src/lib/generator/runs';
import { sessionDateFor } from '../../src/lib/generator/settings';

const DATE = '2026-06-12';
const TOPIC = 'llm-hardware';
const URL = `http://localhost/api/sessions/${DATE}/${TOPIC}/regenerate-audio`;
const OWNER = { email: 'dueno@example.com', userId: 'default', isOwner: true };
const OTHER = { email: 'otra@example.com', userId: 'otra@example.com', isOwner: false };
const GERMAN_TEXT = '# Lokale Modelle\n\nDie Regierung meldet am Montag neue Zahlen aus Berlin.\n';

let feedDir: string;
let dataDir: string;
/** Resolvers of the regenerations that are still held open. */
let releases: Array<() => void> = [];
/** False once a test ends: the runs still queued then finish at once, so the queue can drain. */
let holding = true;

beforeEach(() => {
  feedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'regenerate-audio-feed-'));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'regenerate-audio-data-'));
  process.env.FEED_OUTPUT_DIR = feedDir;
  process.env.DATA_DIR = dataDir;
  resetDb();
  holding = true;
  pipeline.regenerateSessionAudio.mockReset();
  pipeline.regenerateSessionAudio.mockImplementation(async (input) => {
    if (holding) await new Promise<void>((resolve) => releases.push(resolve));
    return { sessionDate: input.sessionDate, sessionTopic: input.sessionTopic, parts: 1 };
  });
});

afterEach(async () => {
  holding = false;
  releases.forEach((release) => release());
  releases = [];
  await waitForGenerationIdle();
  resetDb();
  delete process.env.FEED_OUTPUT_DIR;
  delete process.env.DATA_DIR;
  fs.rmSync(feedDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function writeGermanText(topic = TOPIC, text = GERMAN_TEXT, dir = feedDir): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${DATE}-${topic}-de.md`), text);
}

function call(params: Record<string, string | undefined> = { date: DATE, topic: TOPIC }, user = OWNER) {
  return POST({ request: new Request(URL, { method: 'POST' }), params, locals: { user } } as any);
}

describe('POST /api/sessions/[date]/[topic]/regenerate-audio', () => {
  it('answers 400 for a malformed date or topic, before reading the feed', async () => {
    writeGermanText();
    for (const params of [
      { date: '12-06-2026', topic: TOPIC },
      { date: DATE, topic: '..' },
      { date: DATE, topic: 'a b' },
    ]) {
      expect((await call(params)).status, JSON.stringify(params)).toBe(400);
    }
    expect(pipeline.regenerateSessionAudio).not.toHaveBeenCalled();
  });

  it('answers 404 when the session has no German text', async () => {
    const res = await call();
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe('La sesión no tiene texto en alemán');
  });

  it("does not reach another user's session", async () => {
    writeGermanText();
    expect((await call({ date: DATE, topic: TOPIC }, OTHER)).status).toBe(404);
  });

  it('answers 422, before queueing anything, when the text cannot be read aloud in MAX parts', async () => {
    writeGermanText(TOPIC, '## 📐 GRAMMATIK DEUTSCH\n\n1. "x"\n');
    const nothing = await call();
    expect(nothing.status).toBe(422);
    expect((await nothing.json()).error).toContain('no tiene contenido que leer');

    writeGermanText(TOPIC, 'Die Regierung meldet am Montag neue Zahlen aus Berlin für das Jahr 2026. '.repeat(400));
    const tooLong = await call();
    expect(tooLong.status).toBe(422);
    expect((await tooLong.json()).error).toContain('demasiado largo para el audio');
    expect(getDb().prepare("SELECT COUNT(*) AS n FROM generation_runs WHERE trigger = 'audio'").get()).toEqual({ n: 0 });
  });

  it('answers 202 with a queued audio run that has no topic, and starts it in the background', async () => {
    writeGermanText();

    const res = await call();
    expect(res.status).toBe(202);
    const { run } = await res.json();
    expect(run).toMatchObject({
      trigger: 'audio',
      status: 'running',
      topic_id: null,
      topic_name: TOPIC,
      session_date: DATE,
      session_topic: TOPIC,
    });
    await vi.waitFor(() => expect(pipeline.regenerateSessionAudio).toHaveBeenCalledTimes(1));
    expect(pipeline.regenerateSessionAudio.mock.calls[0][0]).toMatchObject({
      userId: 'default',
      sessionDate: DATE,
      sessionTopic: TOPIC,
    });
  });

  it('answers 409 while a regeneration of the same session is queued or running, but not for another session', async () => {
    writeGermanText();
    writeGermanText('otro-tema');
    expect((await call()).status).toBe(202);

    const duplicate = await call();
    expect(duplicate.status).toBe(409);
    expect((await duplicate.json()).error).toContain('en cola o en curso');

    expect((await call({ date: DATE, topic: 'otro-tema' })).status).toBe(202);
  });

  it('answers 429 once the user has MAX_MANUAL_RUNS_PER_DAY manual runs and regenerations today', async () => {
    writeGermanText();
    const today = sessionDateFor(new Date(), 'Europe/Berlin');
    for (let i = 0; i < MAX_MANUAL_RUNS_PER_DAY; i += 1) {
      const run = createRun(getDb(), {
        topic: { id: 'tema', name: 'Tema' },
        trigger: 'manual',
        sessionDate: today,
        userId: 'default',
      });
      finishRun(getDb(), run.id, { status: 'error', error: 'fallo' });
    }

    const res = await call();
    expect(res.status).toBe(429);
    expect((await res.json()).error).toBe(
      `Has alcanzado el máximo de ${MAX_MANUAL_RUNS_PER_DAY} generaciones manuales por día.`,
    );
  });

  it('answers 429 when the user already has three runs queued or running', async () => {
    for (const topic of ['tema-a', 'tema-b', 'tema-c', 'tema-d']) writeGermanText(topic);
    for (const topic of ['tema-a', 'tema-b', 'tema-c']) {
      expect((await call({ date: DATE, topic })).status).toBe(202);
    }

    const res = await call({ date: DATE, topic: 'tema-d' });
    expect(res.status).toBe(429);
    expect((await res.json()).error).toBe('Ya tienes 3 generaciones en cola. Espera a que terminen.');
  });

  it('answers 405 with Allow for other methods', async () => {
    const res = await ALL({} as any);
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST');
  });
});
