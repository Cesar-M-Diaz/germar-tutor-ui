import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MP3_DELAY_SECONDS } from '../../../src/lib/generator/cues';
import {
  listSessionAudioParts,
  realignSessionAudio,
  type SessionAudioPart,
} from '../../../src/lib/generator/realign';

const RATE = 24_000;
/** Duration per character of the synthetic voice (the aligner expects durations ∝ characters). */
const SECONDS_PER_CHAR = 0.07;
const LEAD_IN = 0.08;
const TOLERANCE_S = 0.03;
const DATE = '2026-06-12';
const TOPIC = 'llm-hardware';
const VOICE = 'google/gemini-3.8-flash-lite-tts:Kore';
const SENTENCES = [
  'Der erste Satz ist kurz.',
  'Der zweite Satz ist etwas länger als der erste.',
  'Ende.',
];
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

interface Speech {
  samples: Int16Array;
  /** Start of each sentence in the samples (s). */
  starts: number[];
  speechEnd: number;
}

/** Tone per sentence (duration ∝ characters), with pauses between sentences and at both ends. */
function syntheticSpeech(sentences: readonly string[]): Speech {
  const segments: Array<{ seconds: number; voiced: boolean }> = [{ seconds: 0.3, voiced: false }];
  const starts: number[] = [];
  let cursor = 0.3;
  sentences.forEach((sentence, k) => {
    if (k > 0) {
      segments.push({ seconds: 0.6, voiced: false });
      cursor += 0.6;
    }
    const seconds = (sentence.length + 2) * SECONDS_PER_CHAR;
    starts.push(cursor);
    segments.push({ seconds, voiced: true });
    cursor += seconds;
  });
  const speechEnd = cursor;
  segments.push({ seconds: 0.3, voiced: false });

  const lengths = segments.map((segment) => Math.round(segment.seconds * RATE));
  const samples = new Int16Array(lengths.reduce((sum, n) => sum + n, 0));
  let at = 0;
  segments.forEach((segment, index) => {
    for (let i = 0; i < lengths[index]; i += 1) {
      const phase = (2 * Math.PI * 220 * (at + i)) / RATE;
      samples[at + i] = segment.voiced ? Math.round(6000 * Math.sin(phase)) : 0;
    }
    at += lengths[index];
  });
  return { samples, starts, speechEnd };
}

function pcmBuffer(samples: Int16Array): Buffer {
  const pcm = Buffer.alloc(samples.length * 2);
  samples.forEach((value, i) => pcm.writeInt16LE(value, i * 2));
  return pcm;
}

/** Encodes PCM exactly as tts.ts does (MP3 through a pipe, no gapless header). */
function encodeLikeTts(pcm: Buffer): Buffer {
  const result = spawnSync(
    'ffmpeg',
    ['-loglevel', 'error', '-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', 'pipe:0', '-b:a', '48k', '-f', 'mp3', 'pipe:1'],
    { input: pcm, maxBuffer: 1 << 26 },
  );
  if (result.status !== 0) throw new Error(`ffmpeg failed: ${result.stderr.toString()}`);
  return result.stdout;
}

let feedDir: string;
/** Fake decoder: the test writes the audio as a short string, which maps to its PCM. */
const decodedByContent = new Map<string, Buffer>();
const decode = vi.fn(async (audio: Buffer) => {
  const pcm = decodedByContent.get(audio.toString('utf-8'));
  if (!pcm) throw new Error('unknown test audio');
  return pcm;
});

beforeEach(() => {
  feedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'realign-test-'));
  decodedByContent.clear();
  decode.mockClear();
});

afterEach(() => {
  fs.rmSync(feedDir, { recursive: true, force: true });
});

function partFiles(part: number): { audioPath: string; cuesPath: string } {
  return {
    audioPath: path.join(feedDir, `${DATE}-${TOPIC}-part${part}.ogg`),
    cuesPath: path.join(feedDir, `${DATE}-${TOPIC}-part${part}.cues.json`),
  };
}

/** Writes one part: its audio (a marker string for the fake decoder) and a sidecar with stale cues. */
function writePart(part: number, audio: string, text: string = SENTENCES.join(' ')): SessionAudioPart {
  const files = partFiles(part);
  fs.writeFileSync(files.audioPath, audio);
  const staleCues = SENTENCES.map((sentence) => ({ offset: 0, duration: 1, text: sentence }));
  fs.writeFileSync(files.cuesPath, JSON.stringify({ voice: VOICE, text, cues: staleCues }, null, 2));
  return { part, ...files };
}

function readSidecar(part: number): { voice: string; text: string; cues: Array<{ offset: number; duration: number; text: string }> } {
  return JSON.parse(fs.readFileSync(partFiles(part).cuesPath, 'utf-8'));
}

describe('listSessionAudioParts', () => {
  it('lists the parts from 1 up to the first incomplete pair', () => {
    writePart(1, 'a1');
    fs.writeFileSync(partFiles(2).audioPath, 'a2'); // audio without its sidecar
    writePart(3, 'a3');

    const parts = listSessionAudioParts(feedDir, DATE, TOPIC);
    expect(parts.map((part) => part.part)).toEqual([1]);
    expect(parts[0].audioPath).toBe(path.join(feedDir, `${DATE}-${TOPIC}-part1.ogg`));
  });

  it('returns nothing for a session without audio', () => {
    expect(listSessionAudioParts(feedDir, DATE, TOPIC)).toEqual([]);
  });
});

describe('realignSessionAudio', () => {
  it('rewrites the cues of a part whose audio lines up with its sentences, keeping voice and text', async () => {
    const speech = syntheticSpeech(SENTENCES);
    decodedByContent.set('audio-1', pcmBuffer(speech.samples));
    const part = writePart(1, 'audio-1');

    const results = await realignSessionAudio({ parts: [part], decode });

    expect(results).toEqual([{ part: 1, status: 'aligned' }]);
    const sidecar = readSidecar(1);
    expect(sidecar.voice).toBe(VOICE);
    expect(sidecar.text).toBe(SENTENCES.join(' '));
    expect(sidecar.cues.map((cue) => cue.text)).toEqual(SENTENCES);
    // The decoded samples are the playback timeline, so the cues are the starts minus the lead-in only.
    sidecar.cues.forEach((cue, k) => {
      expect(Math.abs(cue.offset - Math.max(0, speech.starts[k] - LEAD_IN))).toBeLessThan(TOLERANCE_S);
    });
    // The last cue ends where the speech ends (buildCues adds no lead-in to the end).
    const last = sidecar.cues[sidecar.cues.length - 1];
    expect(Math.abs(last.offset + last.duration - speech.speechEnd)).toBeLessThan(TOLERANCE_S);
    expect(decode).toHaveBeenCalledTimes(1);
  });

  it('leaves the file as it was when the alignment is not confident', async () => {
    // Silence only: there is no voice to align.
    decodedByContent.set('silent', Buffer.alloc(RATE * 2));
    const part = writePart(1, 'silent');
    const before = fs.readFileSync(part.cuesPath, 'utf-8');

    const results = await realignSessionAudio({ parts: [part], decode });

    expect(results).toEqual([{ part: 1, status: 'unchanged', reason: 'no se detecta voz en el audio' }]);
    expect(fs.readFileSync(part.cuesPath, 'utf-8')).toBe(before);
  });

  it('skips a part without stored text and does not decode its audio', async () => {
    const part = writePart(1, 'audio-empty', '   ');

    const results = await realignSessionAudio({ parts: [part], decode });

    expect(results).toEqual([{ part: 1, status: 'skipped', reason: 'sin texto guardado' }]);
    expect(decode).not.toHaveBeenCalled();
  });

  it('skips a part whose audio cannot be decoded and keeps its cues', async () => {
    const part = writePart(1, 'corrupt');
    const before = fs.readFileSync(part.cuesPath, 'utf-8');

    const results = await realignSessionAudio({ parts: [part], decode });

    expect(results).toEqual([{ part: 1, status: 'skipped', reason: 'no se pudo decodificar el audio' }]);
    expect(fs.readFileSync(part.cuesPath, 'utf-8')).toBe(before);
  });

  it('reports each part in order, mixing the outcomes', async () => {
    decodedByContent.set('audio-1', pcmBuffer(syntheticSpeech(SENTENCES).samples));
    decodedByContent.set('silent', Buffer.alloc(RATE * 2));
    const first = writePart(1, 'audio-1');
    const second = writePart(2, 'silent');
    const third = writePart(3, 'audio-3', '');

    const results = await realignSessionAudio({ parts: [first, second, third], decode });

    expect(results.map((result) => [result.part, result.status])).toEqual([
      [1, 'aligned'],
      [2, 'unchanged'],
      [3, 'skipped'],
    ]);
  });

  it('stops before the next part when the signal is aborted', async () => {
    decodedByContent.set('audio-1', pcmBuffer(syntheticSpeech(SENTENCES).samples));
    const first = writePart(1, 'audio-1');
    const second = writePart(2, 'audio-1');
    const controller = new AbortController();
    decode.mockImplementationOnce(async () => {
      controller.abort();
      return pcmBuffer(syntheticSpeech(SENTENCES).samples);
    });

    await expect(realignSessionAudio({ parts: [first, second], decode, signal: controller.signal })).rejects.toThrow();
    expect(decode).toHaveBeenCalledTimes(1);
  });
});

describe.skipIf(!hasFfmpeg)('realignSessionAudio with the real decoder', () => {
  it('gives the cues that synthesis would write for the same audio (the MP3 delay counted once)', async () => {
    const speech = syntheticSpeech(SENTENCES);
    const mp3 = encodeLikeTts(pcmBuffer(speech.samples));
    const files = partFiles(1);
    fs.writeFileSync(files.audioPath, mp3);
    fs.writeFileSync(
      files.cuesPath,
      JSON.stringify({ voice: VOICE, text: SENTENCES.join(' '), cues: [] }, null, 2),
    );

    const results = await realignSessionAudio({
      parts: listSessionAudioParts(feedDir, DATE, TOPIC),
    });

    expect(results).toEqual([{ part: 1, status: 'aligned' }]);
    const sidecar = readSidecar(1);
    // synthesizePart adds MP3_DELAY_SECONDS to the PCM starts; decoding the MP3 already includes it.
    sidecar.cues.forEach((cue, k) => {
      const expected = Math.max(0, speech.starts[k] + MP3_DELAY_SECONDS - LEAD_IN);
      expect(Math.abs(cue.offset - expected)).toBeLessThan(TOLERANCE_S);
    });
  });
});
