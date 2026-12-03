/**
 * Sentence alignment by silences. Pure functions: no I/O and no state.
 *
 * A part of audio is synthesized in a single request, so the boundaries between sentences
 * do not come from the API: they have to be found in the audio itself.
 *  1. Energy per 10 ms frame and an adaptive threshold → pauses (silences of at least 120 ms).
 *  2. The pause that marks each boundary is chosen, in order: the duration of each sentence
 *     (from its speech to the next pause) must be proportional to its characters, with a global
 *     rhythm for the part. Dynamic programming over pairs of silences: O(K·G²).
 *  3. Long pauses score more than short ones (commas), capped at 1 s.
 * Validated with Gemini TTS (13/13 sentences against a Whisper reference) and with edge-tts
 * (735/735 boundaries within 0.3 s).
 */

/** Analysis frame: 10 ms, whatever the sample rate. */
const FRAME_SECONDS = 0.01;
/** Minimum silence that counts as a pause (120 ms = 12 frames). */
const MIN_SILENCE_FRAMES = 12;
/** Each pause chosen as a boundary must last at least this long. */
const MIN_CHOSEN_GAP_SECONDS = 0.2;
/** Actual / expected duration of each sentence: outside this range the alignment is doubtful. */
const MIN_DURATION_RATIO = 0.35;
const MAX_DURATION_RATIO = 2.8;
/** Below this there is no speech to align. */
const MIN_SPEECH_SECONDS = 0.1;
/** RMS energy (in LSB) of the loudest frame, below which the audio counts as silence. */
const MIN_PEAK_RMS = 50;
/** DP weights (the ones validated with the prototype). */
const DURATION_WEIGHT = 2;
const GAP_WEIGHT = 3;
const GAP_CAP_SECONDS = 1;
/** Floor for the logarithm of the duration cost (avoids log(0)). */
const MIN_DURATION_FLOOR_SECONDS = 0.05;
/** Extra characters per sentence in the cost (punctuation and space). */
const CHAR_PADDING = 2;

export interface SilenceGap {
  /** Start and end of the silence (s). */
  start: number;
  end: number;
  /** Duration (s). */
  len: number;
}

export interface SpeechLayout {
  /** Start of the speech (s): end of the initial silence, or 0. */
  speechStart: number;
  /** End of the speech (s): start of the final silence, or the total duration. */
  speechEnd: number;
  /** Inner silences (between the starting speech and the ending speech). */
  inner: SilenceGap[];
}

export interface AlignmentConfidence {
  ok: boolean;
  /** Human-readable reason (in Spanish) when ok is false. */
  reason?: string;
  /** Shortest of the pauses chosen as boundaries (s); Infinity if there are no boundaries; NaN if it was not computed. */
  minChosenGap: number;
  /** Minimum and maximum actual / expected duration ratio across the sentences; NaN if it was not computed. */
  minDurationRatio: number;
  maxDurationRatio: number;
}

export interface AlignmentResult {
  /** Start of the speech of each sentence (s), one per sentence. If ok is false, it is only indicative. */
  starts: number[];
  /** End of the speech (s). */
  speechEnd: number;
  confidence: AlignmentConfidence;
}

/** RMS energy per 10 ms frame of a mono s16le PCM. Incomplete frames are discarded. */
export function frameEnergies(pcm: Int16Array, sampleRate: number): Float64Array {
  if (!Number.isInteger(sampleRate) || sampleRate <= 0) {
    throw new RangeError(`Frecuencia de muestreo no válida: ${sampleRate}`);
  }
  const frameLength = Math.round(sampleRate * FRAME_SECONDS);
  const frames = Math.floor(pcm.length / frameLength);
  const energy = new Float64Array(frames);
  for (let f = 0; f < frames; f += 1) {
    const offset = f * frameLength;
    let sum = 0;
    for (let i = 0; i < frameLength; i += 1) {
      const sample = pcm[offset + i];
      sum += sample * sample;
    }
    energy[f] = Math.sqrt(sum / frameLength);
  }
  return energy;
}

/** PCM s16le (little-endian, whatever the alignment of the Buffer) → samples. */
export function pcmToSamples(pcm: Buffer): Int16Array {
  const samples = new Int16Array(Math.floor(pcm.length / 2));
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = pcm.readInt16LE(i * 2);
  }
  return samples;
}

/**
 * Locates the speech and the silences from the energy per frame. The threshold is adaptive
 * (the 5th and 90th percentiles of the recording itself), so it works at different volume levels.
 */
export function detectSpeech(energy: ArrayLike<number>): SpeechLayout {
  const frames = energy.length;
  if (frames === 0) return { speechStart: 0, speechEnd: 0, inner: [] };

  const sorted = Float64Array.from(energy).sort();
  const threshold = Math.max(
    sorted[Math.floor(frames * 0.05)] * 3,
    sorted[Math.floor(frames * 0.9)] * 0.04,
  );

  const gaps: SilenceGap[] = [];
  let quietStart = -1;
  for (let i = 0; i <= frames; i += 1) {
    const quiet = i < frames && energy[i] < threshold;
    if (quiet && quietStart < 0) quietStart = i;
    if (!quiet && quietStart >= 0) {
      const quietFrames = i - quietStart;
      if (quietFrames >= MIN_SILENCE_FRAMES) {
        gaps.push({
          start: quietStart * FRAME_SECONDS,
          end: i * FRAME_SECONDS,
          len: quietFrames * FRAME_SECONDS,
        });
      }
      quietStart = -1;
    }
  }

  const total = frames * FRAME_SECONDS;
  const first = gaps[0];
  const last = gaps[gaps.length - 1];
  const speechStart = first !== undefined && first.start === 0 ? first.end : 0;
  const speechEnd = last !== undefined && last.end >= total - 0.02 ? last.start : total;
  const inner = gaps.filter((gap) => gap.start > speechStart && gap.end < speechEnd);
  return { speechStart, speechEnd, inner };
}

/**
 * Start of the speech of each sentence, with the confidence of the result. `sentences` are the
 * sentences in order (those from splitSentences) and `pcm` is the complete audio of the part.
 */
export function alignSentences(
  sentences: readonly string[],
  pcm: Int16Array,
  sampleRate: number,
): AlignmentResult {
  const energy = frameEnergies(pcm, sampleRate);
  let peak = 0;
  for (const value of energy) if (value > peak) peak = value;
  if (peak < MIN_PEAK_RMS) {
    return failure(sentences, 0, 'no se detecta voz en el audio', 0);
  }
  return alignLayout(sentences, detectSpeech(energy));
}

function alignLayout(sentences: readonly string[], layout: SpeechLayout): AlignmentResult {
  const { speechStart, speechEnd, inner } = layout;
  const chars = sentences.map((sentence) => sentence.length + CHAR_PADDING);
  const boundaries = Math.max(0, sentences.length - 1);
  const span = speechEnd - speechStart;

  if (sentences.length === 0) {
    return { starts: [], speechEnd, confidence: unscored(false, 'no hay frases que alinear') };
  }
  if (!(span >= MIN_SPEECH_SECONDS)) {
    return failure(sentences, speechStart, 'no se detecta voz suficiente en el audio', span);
  }
  if (inner.length < boundaries) {
    return failure(
      sentences,
      speechStart,
      `faltan pausas: ${inner.length} silencios para ${boundaries} fronteras`,
      span,
      speechEnd,
    );
  }

  const totalChars = chars.reduce((sum, count) => sum + count, 0);
  const rate = span / totalChars;
  const chosen = chooseBoundaries(chars, layout, rate);
  const starts = [speechStart, ...chosen.map((gap) => inner[gap].end)];

  const minChosenGap =
    chosen.length > 0 ? Math.min(...chosen.map((gap) => inner[gap].len)) : Number.POSITIVE_INFINITY;
  // Speech duration of each sentence (without the pause that follows it) versus the expected one.
  const ratios = chars.map((count, k) => {
    const end = k < boundaries ? inner[chosen[k]].start : speechEnd;
    return (end - starts[k]) / (count * rate);
  });
  const minDurationRatio = Math.min(...ratios);
  const maxDurationRatio = Math.max(...ratios);

  let reason: string | undefined;
  if (minChosenGap < MIN_CHOSEN_GAP_SECONDS) {
    reason = `pausa entre frases demasiado corta (${minChosenGap.toFixed(2)} s)`;
  } else {
    // Names the sentence furthest from the expected value (on a log scale), not the first one.
    let worst = -1;
    let worstDeviation = 0;
    ratios.forEach((ratio, k) => {
      if (ratio >= MIN_DURATION_RATIO && ratio <= MAX_DURATION_RATIO) return;
      const deviation = Math.abs(Math.log(ratio));
      if (deviation > worstDeviation) {
        worst = k;
        worstDeviation = deviation;
      }
    });
    if (worst >= 0) reason = `la frase ${worst + 1} dura ${ratios[worst].toFixed(2)} veces lo esperado`;
  }

  return {
    starts,
    speechEnd,
    confidence: {
      ok: reason === undefined,
      ...(reason !== undefined ? { reason } : {}),
      minChosenGap,
      minDurationRatio,
      maxDurationRatio,
    },
  };
}

function unscored(ok: boolean, reason: string): AlignmentConfidence {
  return { ok, reason, minChosenGap: Number.NaN, minDurationRatio: Number.NaN, maxDurationRatio: Number.NaN };
}

/** Failed result: the boundaries are proportional to the characters (indicative only). */
function failure(
  sentences: readonly string[],
  speechStart: number,
  reason: string,
  span: number,
  speechEnd = speechStart + Math.max(0, span),
): AlignmentResult {
  const chars = sentences.map((sentence) => sentence.length + CHAR_PADDING);
  const totalChars = chars.reduce((sum, count) => sum + count, 0);
  const width = Math.max(0, span);
  let before = 0;
  const starts = chars.map((count) => {
    const start = speechStart + (width * before) / totalChars;
    before += count;
    return start;
  });
  return { starts, speechEnd, confidence: unscored(false, reason) };
}

/**
 * Index (in `inner`) of the silence that marks each boundary, in order. Requires at least as
 * many silences as boundaries. Cost: log-ratio between the duration of each sentence and its
 * share proportional to its characters, minus a bonus for long pauses.
 */
function chooseBoundaries(chars: readonly number[], layout: SpeechLayout, rate: number): number[] {
  const { speechStart, speechEnd, inner } = layout;
  const boundaries = chars.length - 1;
  if (boundaries <= 0) return [];
  const gaps = inner.length;

  const durationCost = (seconds: number, sentence: number): number =>
    Math.abs(Math.log(Math.max(seconds, MIN_DURATION_FLOOR_SECONDS) / (chars[sentence] * rate)));
  const gapBonus = (g: number): number => GAP_WEIGHT * Math.min(inner[g].len, GAP_CAP_SECONDS);

  // dp[k][g]: minimum cost with boundary k (start of sentence k+1) in silence g.
  const dp: Float64Array[] = [];
  const back: Int32Array[] = [];
  for (let k = 0; k < boundaries; k += 1) {
    dp.push(new Float64Array(gaps).fill(Number.POSITIVE_INFINITY));
    back.push(new Int32Array(gaps).fill(-1));
  }
  for (let g = 0; g < gaps; g += 1) {
    dp[0][g] = DURATION_WEIGHT * durationCost(inner[g].start - speechStart, 0) - gapBonus(g);
  }
  for (let k = 1; k < boundaries; k += 1) {
    for (let g = k; g < gaps; g += 1) {
      let best = Number.POSITIVE_INFINITY;
      let from = -1;
      for (let p = k - 1; p < g; p += 1) {
        if (dp[k - 1][p] === Number.POSITIVE_INFINITY) continue;
        const cost = dp[k - 1][p] + DURATION_WEIGHT * durationCost(inner[g].start - inner[p].end, k);
        if (cost < best) {
          best = cost;
          from = p;
        }
      }
      if (from >= 0) {
        dp[k][g] = best - gapBonus(g);
        back[k][g] = from;
      }
    }
  }

  let last = -1;
  let best = Number.POSITIVE_INFINITY;
  for (let g = boundaries - 1; g < gaps; g += 1) {
    const cost = dp[boundaries - 1][g] + DURATION_WEIGHT * durationCost(speechEnd - inner[g].end, boundaries);
    if (cost < best) {
      best = cost;
      last = g;
    }
  }

  const chosen = new Array<number>(boundaries).fill(-1);
  let g = last;
  for (let k = boundaries - 1; k >= 0; k -= 1) {
    chosen[k] = g;
    g = back[k][g];
  }
  return chosen;
}
