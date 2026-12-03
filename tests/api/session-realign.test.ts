import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The real decoder calls ffmpeg: the route tests replace it with a fake that maps the audio
// (written as a short marker string) to its PCM.
const ffmpeg = vi.hoisted(() => ({ decodeAudioToPcm: vi.fn() }));
vi.mock('../../src/lib/generator/ffmpeg', () => ffmpeg);

import { ALL, POST } from '../../src/pages/api/sessions/[date]/[topic]/realign';
import { getDb, resetDb } from '../../src/lib/database';
import { createAudioRun } from '../../src/lib/generator/runs';
import { resetAiQuotaMemory } from '../../src/lib/rateLimit';

const DATE = '2026-06-12';
const TOPIC = 'llm-hardware';
const URL = `http://localhost/api/sessions/${DATE}/${TOPIC}/realign`;
const RATE = 24_000;
const VOICE = 'google/gemini-3.8-flash-lite-tts:Kore';
const SENTENCES = ['Der erste Satz ist kurz.', 'Der zweite Satz ist etwas länger als der erste.', 'Ende.'];
const OWNER = { email: 'dueno@example.com', userId: 'default', isOwner: true };
const OTHER = { email: 'otra@example.com', userId: 'otra@example.com', isOwner: false };

let feedDir: string;
let dataDir: string;
const pcmByContent = new Map<string, Buffer>();

/** Synthetic speech: one tone per sentence, duration ∝ characters, with pauses between sentences. */
function speechPcm(sentences: readonly string[]): Buffer {
  const segments: Array<{ seconds: number; voiced: boolean }> = [{ seconds: 0.3, voiced: false }];
  sentences.forEach((sentence, k) => {
    if (k > 0) segments.push({ seconds: 0.6, voiced: false });
    segments.push({ seconds: (sentence.length + 2) * 0.07, voiced: true });
  });
  segments.push({ seconds: 0.3, voiced: false });
  const lengths = segments.map((segment) => Math.round(segment.seconds * RATE));
  const pcm = Buffer.alloc(lengths.reduce((sum, n) => sum + n, 0) * 2);
  let at = 0;
  segments.forEach((segment, index) => {
    for (let i = 0; i < lengths[index]; i += 1) {
      const value = segment.voiced ? Math.round(6000 * Math.sin((2 * Math.PI * 220 * (at + i)) / RATE)) : 0;
      pcm.writeInt16LE(value, (at + i) * 2);
    }
    at += lengths[index];
  });
  return pcm;
}

beforeEach(() => {
  feedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-realign-feed-'));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-realign-data-'));
  process.env.FEED_OUTPUT_DIR = feedDir;
  process.env.DATA_DIR = dataDir;
  resetDb();
  resetAiQuotaMemory();
  pcmByContent.clear();
  pcmByContent.set('speech', speechPcm(SENTENCES));
  pcmByContent.set('silence', Buffer.alloc(RATE * 2));
  ffmpeg.decodeAudioToPcm.mockReset();
  ffmpeg.decodeAudioToPcm.mockImplementation(async (audio: Buffer) => {
    const pcm = pcmByContent.get(audio.toString('utf-8'));
    if (!pcm) throw new Error('unknown test audio');
    return pcm;
  });
});

afterEach(() => {
  resetDb();
  delete process.env.FEED_OUTPUT_DIR;
  delete process.env.DATA_DIR;
  fs.rmSync(feedDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/** The owner's feed is the root; any other user's feed is a hashed subdirectory. */
function ownerDir(): string {
  return feedDir;
}

/** Writes one part: the audio marker and a sidecar with stale cues and the given text. */
function writePart(dir: string, part: number, audio: string, text: string = SENTENCES.join(' ')): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${DATE}-${TOPIC}-part${part}.ogg`), audio);
  const staleCues = SENTENCES.map((sentence) => ({ offset: 0, duration: 1, text: sentence }));
  fs.writeFileSync(
    path.join(dir, `${DATE}-${TOPIC}-part${part}.cues.json`),
    JSON.stringify({ voice: VOICE, text, cues: staleCues }, null, 2),
  );
}

function call(params: Record<string, string | undefined> = { date: DATE, topic: TOPIC }, user = OWNER) {
  const request = new Request(URL, { method: 'POST' });
  return POST({ request, params, locals: { user } } as any);
}

describe('POST /api/sessions/[date]/[topic]/realign', () => {
  it('rejects a malformed date or topic with 400 before touching the feed', async () => {
    writePart(ownerDir(), 1, 'speech');
    const cases: Array<Record<string, string>> = [
      { date: '2026-06-12/../..', topic: TOPIC },
      { date: DATE, topic: '..' },
      { date: DATE, topic: 'a b' },
      { date: '12-06-2026', topic: TOPIC },
    ];
    for (const params of cases) {
      const res = await call(params);
      expect(res.status, JSON.stringify(params)).toBe(400);
    }
    expect(ffmpeg.decodeAudioToPcm).not.toHaveBeenCalled();
  });

  it('answers 404 when the session has no audio', async () => {
    const res = await call();
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe('La sesión no tiene audio');
  });

  it("does not reach another user's session", async () => {
    writePart(ownerDir(), 1, 'speech');
    const res = await call({ date: DATE, topic: TOPIC }, OTHER);
    expect(res.status).toBe(404);
    expect(ffmpeg.decodeAudioToPcm).not.toHaveBeenCalled();
  });

  it('answers 200 with the outcome of each part, rewrites only the aligned one and exposes no paths', async () => {
    writePart(ownerDir(), 1, 'speech');
    writePart(ownerDir(), 2, 'silence');
    writePart(ownerDir(), 3, 'speech', '   ');
    const before2 = fs.readFileSync(path.join(ownerDir(), `${DATE}-${TOPIC}-part2.cues.json`), 'utf-8');

    const res = await call();
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(feedDir);
    const body = JSON.parse(text);
    expect(body.parts).toEqual([
      { part: 1, status: 'aligned' },
      { part: 2, status: 'unchanged', reason: 'no se detecta voz en el audio' },
      { part: 3, status: 'skipped', reason: 'sin texto guardado' },
    ]);

    const aligned = JSON.parse(fs.readFileSync(path.join(ownerDir(), `${DATE}-${TOPIC}-part1.cues.json`), 'utf-8'));
    expect(aligned.voice).toBe(VOICE);
    expect(aligned.text).toBe(SENTENCES.join(' '));
    expect(aligned.cues.map((cue: { text: string }) => cue.text)).toEqual(SENTENCES);
    expect(aligned.cues[0].offset).not.toBe(0);
    expect(fs.readFileSync(path.join(ownerDir(), `${DATE}-${TOPIC}-part2.cues.json`), 'utf-8')).toBe(before2);
  });

  it('answers 405 with Allow for other methods', async () => {
    const res = await ALL({} as any);
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST');
  });

  it('answers 409 while another re-alignment is running in the process', async () => {
    writePart(ownerDir(), 1, 'speech');
    let release!: (pcm: Buffer) => void;
    ffmpeg.decodeAudioToPcm.mockImplementationOnce(
      () => new Promise<Buffer>((resolve) => {
        release = resolve;
      }),
    );

    const first = call();
    // Let the first request reach the decoder, which then waits.
    await vi.waitFor(() => expect(ffmpeg.decodeAudioToPcm).toHaveBeenCalledTimes(1));
    const second = await call();
    expect(second.status).toBe(409);
    expect((await second.json()).error).toContain('re-alineación en curso');

    release(speechPcm(SENTENCES));
    expect((await first).status).toBe(200);
  });

  it('answers 409 while an audio regeneration of the session is queued or running', async () => {
    writePart(ownerDir(), 1, 'speech');
    createAudioRun(getDb(), { sessionDate: DATE, sessionTopic: TOPIC });

    const res = await call();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain('regeneración de audio');
    expect(ffmpeg.decodeAudioToPcm).not.toHaveBeenCalled();
  });

  it('answers 429 with Retry-After once the minute quota of the user is used up', async () => {
    writePart(ownerDir(), 1, 'silence');
    for (let i = 0; i < 5; i += 1) {
      expect((await call()).status).toBe(200);
    }
    const res = await call();
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect((await res.json()).error).toContain('Demasiadas peticiones');
  });
});
