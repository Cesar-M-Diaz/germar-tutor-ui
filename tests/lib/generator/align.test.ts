import { describe, expect, it } from 'vitest';
import { alignSentences, detectSpeech, frameEnergies } from '../../../src/lib/generator/align';

const RATE = 24_000;
/** Duration per character of the synthetic voice (≈ 14 characters per second). */
const SECONDS_PER_CHAR = 0.07;
const TOLERANCE_S = 0.03;

/** Deterministic pseudo-random generator (mulberry32): the tests are reproducible. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Synthetic {
  pcm: Int16Array;
  /** Actual start of each sentence's voice (s). */
  onsets: number[];
  /** Actual end of the voice (s), before the final silence. */
  speechEnd: number;
}

interface SpeechSpec {
  sentences: string[];
  /** Relative speed per sentence (1 = normal). Defaults to 1. */
  speeds?: number[];
  /** Internal pauses of each sentence (s), e.g. commas. */
  inner?: number[][];
  /** Pause between sentence k and k+1 (s). Length: sentences.length - 1. */
  boundaries: number[];
  seed?: number;
}

/** 170 Hz tone per sentence, with background noise of ±6 LSB in the silences. */
function synthesize({ sentences, speeds = [], inner = [], boundaries, seed = 1 }: SpeechSpec): Synthetic {
  const random = rng(seed);
  const samples: number[] = [];
  const pushNoise = (seconds: number): void => {
    const count = Math.round(seconds * RATE);
    for (let i = 0; i < count; i += 1) samples.push(Math.round((random() * 2 - 1) * 6));
  };
  const pushTone = (seconds: number): void => {
    const count = Math.round(seconds * RATE);
    for (let i = 0; i < count; i += 1) {
      samples.push(Math.round(6000 * Math.sin((2 * Math.PI * 170 * i) / RATE)));
    }
  };

  const onsets: number[] = [];
  pushNoise(0.3);
  sentences.forEach((sentence, k) => {
    if (k > 0) pushNoise(boundaries[k - 1]);
    onsets.push(samples.length / RATE);
    const pauses = inner[k] ?? [];
    const segments = pauses.length + 1;
    const seconds = sentence.length * SECONDS_PER_CHAR * (speeds[k] ?? 1);
    for (let s = 0; s < segments; s += 1) {
      pushTone(seconds / segments);
      if (s < pauses.length) pushNoise(pauses[s]);
    }
  });
  const speechEnd = samples.length / RATE;
  pushNoise(0.3);
  return { pcm: Int16Array.from(samples), onsets, speechEnd };
}

function maxOnsetError(starts: number[], onsets: number[]): number {
  return Math.max(...starts.map((start, k) => Math.abs(start - onsets[k])));
}

const GERMAN = [
  'Der erste Satz ist hier etwas länger als die anderen.',
  'Kurz.',
  'Dieser dritte Satz hat eine mittlere Länge.',
  'Noch ein Satz mit Komma, und dann das Ende.',
  'Schluss.',
];

describe('frameEnergies', () => {
  it('silence: energy 0 in every 10 ms frame', () => {
    const energy = frameEnergies(new Int16Array(RATE), RATE);
    expect(energy.length).toBe(100);
    expect(energy.every((value) => value === 0)).toBe(true);
  });

  it('a 100 Hz sine (one cycle per frame) has RMS amplitude/√2', () => {
    const amplitude = 10_000;
    const pcm = Int16Array.from({ length: RATE }, (_, i) =>
      Math.round(amplitude * Math.sin((2 * Math.PI * 100 * i) / RATE)),
    );
    const energy = frameEnergies(pcm, RATE);
    for (const value of energy) expect(Math.abs(value - amplitude / Math.SQRT2)).toBeLessThan(5);
  });

  it('discards the incomplete frame at the end', () => {
    expect(frameEnergies(new Int16Array(1000), RATE).length).toBe(4);
  });

  it('rejects an invalid sample rate', () => {
    expect(() => frameEnergies(new Int16Array(10), 0)).toThrow(RangeError);
  });
});

describe('detectSpeech', () => {
  const frames = (value: number, count: number): number[] => new Array<number>(count).fill(value);

  it('locates the voice between silences and separates the internal pause', () => {
    // 0.5 s silence · 1 s voice · 0.3 s pause · 1 s voice · 0.5 s silence
    const energy = [
      ...frames(0, 50),
      ...frames(100, 100),
      ...frames(0, 30),
      ...frames(100, 100),
      ...frames(0, 50),
    ];
    const layout = detectSpeech(energy);
    expect(layout.speechStart).toBeCloseTo(0.5, 6);
    expect(layout.speechEnd).toBeCloseTo(2.8, 6);
    expect(layout.inner).toHaveLength(1);
    expect(layout.inner[0].start).toBeCloseTo(1.5, 6);
    expect(layout.inner[0].len).toBeCloseTo(0.3, 6);
  });

  it('ignores silences shorter than 120 ms', () => {
    const energy = [...frames(100, 50), ...frames(0, 11), ...frames(100, 50)];
    expect(detectSpeech(energy).inner).toEqual([]);
  });

  it('returns an empty layout when there are no frames', () => {
    expect(detectSpeech([])).toEqual({ speechStart: 0, speechEnd: 0, inner: [] });
  });
});

describe('alignSentences', () => {
  it('aligns sentences with different rhythms and pauses between them', () => {
    const { pcm, onsets } = synthesize({
      sentences: GERMAN,
      speeds: [0.85, 1.2, 1, 1.3, 0.9],
      inner: [[], [], [], [0.22], []],
      boundaries: [0.7, 0.55, 0.8, 0.6],
    });
    const result = alignSentences(GERMAN, pcm, RATE);

    expect(result.confidence.ok).toBe(true);
    expect(result.confidence.reason).toBeUndefined();
    expect(result.starts).toHaveLength(GERMAN.length);
    expect(maxOnsetError(result.starts, onsets)).toBeLessThan(TOLERANCE_S);
    expect(result.confidence.minChosenGap).toBeGreaterThanOrEqual(0.5);
  });

  it('short comma pauses inside a sentence are not chosen as a boundary', () => {
    const sentences = [
      'Die Regierung meldet neue Zahlen, die alle überraschen, und niemand erwartet sie.',
      'Die Experten diskutieren darüber, ob die Maßnahmen wirken, oder ob sie zu spät kommen.',
      'Am Montag wird das Parlament darüber abstimmen, ob das Gesetz geändert wird.',
      'Dann folgt eine Pressekonferenz, bei der alle Fragen beantwortet werden sollen.',
    ];
    const { pcm, onsets } = synthesize({
      sentences,
      inner: [
        [0.2, 0.25],
        [0.2, 0.25],
        [0.2, 0.25],
        [0.2, 0.25],
      ],
      boundaries: [0.8, 0.8, 0.8],
    });
    const result = alignSentences(sentences, pcm, RATE);

    expect(result.confidence.ok).toBe(true);
    expect(result.confidence.minChosenGap).toBeGreaterThanOrEqual(0.7);
    expect(maxOnsetError(result.starts, onsets)).toBeLessThan(TOLERANCE_S);
  });

  it('a single sentence: starts where the voice starts', () => {
    const { pcm, onsets } = synthesize({ sentences: ['Hallo.'], boundaries: [] });
    const result = alignSentences(['Hallo.'], pcm, RATE);
    expect(result.confidence.ok).toBe(true);
    expect(result.starts).toHaveLength(1);
    expect(Math.abs(result.starts[0] - onsets[0])).toBeLessThan(TOLERANCE_S);
  });

  it('fewer pauses than boundaries: ok=false, with a reason, and one position per sentence', () => {
    const { pcm } = synthesize({ sentences: GERMAN.slice(0, 4), boundaries: [0.6, 0, 0.6] });
    const result = alignSentences(GERMAN.slice(0, 4), pcm, RATE);

    expect(result.confidence.ok).toBe(false);
    expect(result.confidence.reason).toMatch(/faltan pausas: 2 silencios para 3 fronteras/);
    expect(result.starts).toHaveLength(4);
    expect(result.starts.every((start) => Number.isFinite(start))).toBe(true);
  });

  it('pauses between sentences shorter than 0.2 s: ok=false because the pause is too short', () => {
    const { pcm } = synthesize({ sentences: GERMAN.slice(0, 4), boundaries: [0.15, 0.15, 0.15] });
    const result = alignSentences(GERMAN.slice(0, 4), pcm, RATE);

    expect(result.confidence.ok).toBe(false);
    expect(result.confidence.reason).toMatch(/pausa entre frases demasiado corta/);
    expect(result.confidence.minChosenGap).toBeLessThan(0.2);
  });

  it('a sentence that lasts much longer than its characters explain: ok=false', () => {
    const sentence = 'Dieser Satz ist lang genug.';
    const sentences = Array.from({ length: 5 }, () => sentence);
    const { pcm } = synthesize({
      sentences,
      speeds: [1, 1, 10, 1, 1],
      boundaries: [0.7, 0.7, 0.7, 0.7],
    });
    const result = alignSentences(sentences, pcm, RATE);

    expect(result.confidence.ok).toBe(false);
    expect(result.confidence.reason).toMatch(/la frase 3 dura/);
    expect(result.confidence.maxDurationRatio).toBeGreaterThan(2.8);
  });

  it('audio without voice: ok=false and one position per sentence', () => {
    const result = alignSentences(['Eins.', 'Zwei.'], new Int16Array(RATE * 2), RATE);
    expect(result.confidence.ok).toBe(false);
    expect(result.confidence.reason).toMatch(/no se detecta voz/);
    expect(result.starts).toHaveLength(2);
  });

  it('with no sentences there is nothing to align', () => {
    const result = alignSentences([], new Int16Array(RATE), RATE);
    expect(result.starts).toEqual([]);
    expect(result.confidence.ok).toBe(false);
  });
});

describe('alignment on random synthetic audio', () => {
  it('recovers the boundaries of 40 well-formed audios (error < 30 ms)', () => {
    const failures: Array<{ seed: number; reason?: string; error?: number }> = [];
    for (let seed = 1; seed <= 40; seed += 1) {
      const random = rng(seed * 7919);
      const count = 3 + Math.floor(random() * 6);
      const sentences = Array.from({ length: count }, () =>
        'x'.repeat(30 + Math.floor(random() * 80)),
      );
      const speeds = sentences.map(() => 0.8 + random() * 0.45);
      const inner = sentences.map((sentence) => {
        const pauses: number[] = [];
        if (random() < 0.5) pauses.push(0.15 + random() * 0.15);
        if (sentence.length > 90 && random() < 0.5) pauses.push(0.15 + random() * 0.15);
        return pauses;
      });
      const boundaries = sentences.slice(1).map(() => 0.5 + random() * 0.4);
      const { pcm, onsets } = synthesize({ sentences, speeds, inner, boundaries, seed });

      const result = alignSentences(sentences, pcm, RATE);
      const error = maxOnsetError(result.starts, onsets);
      if (!result.confidence.ok || error >= TOLERANCE_S) {
        failures.push({ seed, reason: result.confidence.reason, error });
      }
    }
    expect(failures).toEqual([]);
  }, 30_000);

  it('with noise or arbitrary audio it never throws and returns one position per sentence', () => {
    for (let seed = 1; seed <= 30; seed += 1) {
      const random = rng(seed * 104729);
      const amplitude = Math.floor(random() * 20_000);
      const pcm = Int16Array.from({ length: Math.floor(random() * 10 * RATE) }, () =>
        Math.round((random() * 2 - 1) * amplitude),
      );
      const count = 1 + Math.floor(random() * 8);
      const sentences = Array.from({ length: count }, (_, i) => `Satz ${i}.`);

      const result = alignSentences(sentences, pcm, RATE);
      expect(result.starts).toHaveLength(count);
      expect(result.starts.every((start) => Number.isFinite(start))).toBe(true);
      expect(Number.isFinite(result.speechEnd)).toBe(true);
      expect(typeof result.confidence.ok).toBe('boolean');
    }
  });
});
