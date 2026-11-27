/**
 * Alineación de frases por silencios. Funciones puras: sin E/S ni estado.
 *
 * Una parte de audio se sintetiza en una sola petición, así que las fronteras entre frases no
 * vienen de la API: hay que buscarlas en el propio audio.
 *  1. Energía por trama de 10 ms y umbral adaptativo → pausas (silencios de al menos 120 ms).
 *  2. Se elige, en orden, la pausa que marca cada frontera: la duración de cada frase (desde su
 *     voz hasta la pausa siguiente) debe ser proporcional a sus caracteres, con un ritmo global
 *     para la parte. Programación dinámica sobre pares de silencios: O(K·G²).
 *  3. Las pausas largas puntúan más que las cortas (comas), con tope de 1 s.
 * Validado con Gemini TTS (13/13 frases contra una referencia Whisper) y con edge-tts
 * (735/735 fronteras a menos de 0,3 s).
 */

/** Trama de análisis: 10 ms, sea cual sea la frecuencia de muestreo. */
const FRAME_SECONDS = 0.01;
/** Silencio mínimo que cuenta como pausa (120 ms = 12 tramas). */
const MIN_SILENCE_FRAMES = 12;
/** Cada pausa elegida como frontera debe durar al menos esto. */
const MIN_CHOSEN_GAP_SECONDS = 0.2;
/** Duración real / esperada de cada frase: fuera de este rango la alineación es dudosa. */
const MIN_DURATION_RATIO = 0.35;
const MAX_DURATION_RATIO = 2.8;
/** Por debajo de esto no hay voz que alinear. */
const MIN_SPEECH_SECONDS = 0.1;
/** Energía RMS (en LSB) de la trama más fuerte por debajo de la cual el audio es silencio. */
const MIN_PEAK_RMS = 50;
/** Pesos de la DP (los validados con el prototipo). */
const DURATION_WEIGHT = 2;
const GAP_WEIGHT = 3;
const GAP_CAP_SECONDS = 1;
/** Suelo para el logaritmo del coste de duración (evita log(0)). */
const MIN_DURATION_FLOOR_SECONDS = 0.05;
/** Caracteres extra por frase en el coste (puntuación y espacio). */
const CHAR_PADDING = 2;

export interface SilenceGap {
  /** Inicio y fin del silencio (s). */
  start: number;
  end: number;
  /** Duración (s). */
  len: number;
}

export interface SpeechLayout {
  /** Inicio de la voz (s): fin del silencio inicial, o 0. */
  speechStart: number;
  /** Fin de la voz (s): inicio del silencio final, o la duración total. */
  speechEnd: number;
  /** Silencios internos (entre la voz de inicio y la de fin). */
  inner: SilenceGap[];
}

export interface AlignmentConfidence {
  ok: boolean;
  /** Motivo legible (en español) cuando ok es false. */
  reason?: string;
  /** Pausa más corta de las elegidas como frontera (s); Infinity si no hay fronteras; NaN si no se calculó. */
  minChosenGap: number;
  /** Mínimo y máximo de duración real / esperada entre las frases; NaN si no se calculó. */
  minDurationRatio: number;
  maxDurationRatio: number;
}

export interface AlignmentResult {
  /** Inicio de la voz de cada frase (s), una por frase. Si ok es false, solo es orientativo. */
  starts: number[];
  /** Fin de la voz (s). */
  speechEnd: number;
  confidence: AlignmentConfidence;
}

/** Energía RMS por trama de 10 ms de un PCM s16le mono. Las tramas incompletas se descartan. */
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

/**
 * Localiza la voz y los silencios a partir de la energía por trama. El umbral es adaptativo
 * (percentiles 5 y 90 de la propia grabación), así que sirve para distintos niveles de volumen.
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
 * Inicio de la voz de cada frase, con la confianza del resultado. `sentences` son las frases
 * en orden (las de splitSentences) y `pcm` el audio completo de la parte.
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
  // Duración de la voz de cada frase (sin la pausa que le sigue) frente a lo esperado.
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
    // Se nombra la frase más alejada de lo esperado (en escala logarítmica), no la primera.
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

/** Resultado fallido: las fronteras son proporcionales a los caracteres (solo orientativas). */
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
 * Índice (en `inner`) del silencio que marca cada frontera, en orden. Requiere al menos tantos
 * silencios como fronteras. Coste: log-ratio entre la duración de cada frase y su parte
 * proporcional a los caracteres, menos un bonus por pausa larga.
 */
function chooseBoundaries(chars: readonly number[], layout: SpeechLayout, rate: number): number[] {
  const { speechStart, speechEnd, inner } = layout;
  const boundaries = chars.length - 1;
  if (boundaries <= 0) return [];
  const gaps = inner.length;

  const durationCost = (seconds: number, sentence: number): number =>
    Math.abs(Math.log(Math.max(seconds, MIN_DURATION_FLOOR_SECONDS) / (chars[sentence] * rate)));
  const gapBonus = (g: number): number => GAP_WEIGHT * Math.min(inner[g].len, GAP_CAP_SECONDS);

  // dp[k][g]: coste mínimo con la frontera k (inicio de la frase k+1) en el silencio g.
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
