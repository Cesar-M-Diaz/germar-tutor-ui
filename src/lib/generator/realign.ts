/**
 * Re-alignment of a session's existing audio. The cues of each part are computed again from the
 * audio itself (align.ts), with the sentences of the text stored in its `.cues.json`. This repairs
 * sessions whose cues came from the old sentence splitter. The audio is not synthesized again:
 * there is no TTS call, so the cost is only the CPU of decoding (ffmpeg).
 *
 * The alignment runs on the decoded MP3, which is the timeline the browser plays. The decoded samples
 * already include the MP3 delay, so buildCues gets no extra delay (MP3_DELAY_SECONDS is for audio
 * aligned before its encoding, in tts.ts). A part is rewritten only when the alignment passes its
 * confidence check; otherwise its file is left untouched and the reason is reported.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isRecord } from '../api';
import { splitSentences } from '../cloze';
import { logError } from '../logSafe';
import { alignSentences, pcmToSamples } from './align';
import { buildCues } from './cues';
import { decodeAudioToPcm } from './ffmpeg';
import { MAX_TTS_PARTS } from './pipeline';

/** Sample rate of the audio that is aligned (the TTS output and the decoded MP3). */
const SAMPLE_RATE = 24_000;
const MAX_AUDIO_BYTES = 32 * 1024 * 1024;
const MAX_CUES_BYTES = 2 * 1024 * 1024;
/** A part is 2000–2500 characters; a longer stored text is not split (safety cap). */
const MAX_TEXT_CHARS = 10_000;
const NO_TEXT_REASON = 'sin texto guardado';

export interface SessionAudioPart {
  part: number;
  /** Absolute path of `<date>-<topic>-partN.ogg` (inside the feed directory). */
  audioPath: string;
  /** Absolute path of `<date>-<topic>-partN.cues.json`. */
  cuesPath: string;
}

export interface RealignPartResult {
  part: number;
  status: 'aligned' | 'unchanged' | 'skipped';
  /** Why the part was not rewritten, in Spanish. */
  reason?: string;
}

/** Decodes an audio file to PCM s16le 24 kHz mono. The default is ffmpeg; tests inject a fake. */
export type AudioDecoder = (audio: Buffer, options: { signal?: AbortSignal }) => Promise<Buffer>;

/** Path of a file of the feed directory, confined to it (AGENTS.md security rule 5). */
function feedFilePath(root: string, name: string): string {
  if (path.basename(name) !== name) throw new Error(`Nombre de archivo no válido: ${name}`);
  const resolved = path.resolve(root, name);
  if (!resolved.startsWith(root + path.sep)) throw new Error(`Ruta fuera del feed: ${name}`);
  return resolved;
}

function isRegularFile(file: string): boolean {
  try {
    return fs.lstatSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * The audio parts of a session on disk: `<date>-<topic>-partN.ogg` with its `.cues.json`, from part 1
 * up to the first part whose pair is incomplete, and at most MAX_TTS_PARTS. `outputDir` is the user's
 * feed directory; the date and topic must already be validated by the caller.
 */
export function listSessionAudioParts(
  outputDir: string,
  sessionDate: string,
  sessionTopic: string,
): SessionAudioPart[] {
  const root = path.resolve(outputDir);
  const parts: SessionAudioPart[] = [];
  for (let part = 1; part <= MAX_TTS_PARTS; part += 1) {
    const audioPath = feedFilePath(root, `${sessionDate}-${sessionTopic}-part${part}.ogg`);
    const cuesPath = feedFilePath(root, `${sessionDate}-${sessionTopic}-part${part}.cues.json`);
    if (!isRegularFile(audioPath) || !isRegularFile(cuesPath)) break;
    parts.push({ part, audioPath, cuesPath });
  }
  return parts;
}

/** Content of a regular file of at most `maxBytes`, or null (missing, not a file or too big). */
function readCapped(file: string, maxBytes: number): Buffer | null {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

interface StoredSidecar {
  voice: unknown;
  text: string;
}

/** `voice` and `text` of a `.cues.json`, or null when it cannot be read as a sidecar. */
function readStoredSidecar(file: string): StoredSidecar | null {
  const raw = readCapped(file, MAX_CUES_BYTES);
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf-8'));
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.text !== 'string') return null;
  return { voice: parsed.voice, text: parsed.text };
}

/** Writes a file as a whole: a temporary file in the same directory, then a rename over the target. */
function writeAtomically(file: string, content: string): void {
  const temp = path.join(path.dirname(file), `.tmp-realign-${randomUUID()}-${path.basename(file)}`);
  try {
    fs.writeFileSync(temp, content, { encoding: 'utf-8', flag: 'wx' });
    fs.renameSync(temp, file);
  } catch (err) {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // Best effort: the original error is the one that matters.
    }
    throw err;
  }
}

async function realignPart(
  audio: SessionAudioPart,
  decode: AudioDecoder,
  signal: AbortSignal | undefined,
): Promise<RealignPartResult> {
  const { part } = audio;
  const stored = readStoredSidecar(audio.cuesPath);
  if (stored === null) return { part, status: 'skipped', reason: 'el archivo de alineación no se puede leer' };
  if (stored.text.trim() === '') return { part, status: 'skipped', reason: NO_TEXT_REASON };
  if (stored.text.length > MAX_TEXT_CHARS) {
    return { part, status: 'skipped', reason: 'texto guardado demasiado largo' };
  }
  const sentences = splitSentences(stored.text);
  if (sentences.length === 0) return { part, status: 'skipped', reason: NO_TEXT_REASON };

  const bytes = readCapped(audio.audioPath, MAX_AUDIO_BYTES);
  if (bytes === null) return { part, status: 'skipped', reason: 'el audio no se puede leer' };

  let pcm: Buffer;
  try {
    pcm = await decode(bytes, { signal });
  } catch (err) {
    if (signal?.aborted) throw err;
    logError('[session-realign] could not decode the audio', `part ${part}`, err);
    return { part, status: 'skipped', reason: 'no se pudo decodificar el audio' };
  }

  const alignment = alignSentences(sentences, pcmToSamples(pcm), SAMPLE_RATE);
  if (!alignment.confidence.ok) {
    return { part, status: 'unchanged', reason: alignment.confidence.reason ?? 'sin alineación' };
  }

  // The decoded samples already include the MP3 delay, so none is added here (see the module comment).
  const cues = buildCues(sentences, alignment.starts, alignment.speechEnd, 0);
  try {
    writeAtomically(audio.cuesPath, JSON.stringify({ voice: stored.voice, text: stored.text, cues }, null, 2));
  } catch (err) {
    logError('[session-realign] could not write the cues', `part ${part}`, err);
    return { part, status: 'skipped', reason: 'no se pudo guardar el archivo de alineación' };
  }
  return { part, status: 'aligned' };
}

export interface RealignInput {
  parts: readonly SessionAudioPart[];
  /** Decoder of the audio (ffmpeg by default). */
  decode?: AudioDecoder;
  signal?: AbortSignal;
}

/**
 * Re-aligns the parts one after another (one decoded part in memory at a time). A part that cannot be
 * aligned or rewritten is reported as skipped or unchanged; only an abort of the signal throws.
 */
export async function realignSessionAudio({
  parts,
  decode = decodeAudioToPcm,
  signal,
}: RealignInput): Promise<RealignPartResult[]> {
  const results: RealignPartResult[] = [];
  for (const audio of parts) {
    signal?.throwIfAborted();
    results.push(await realignPart(audio, decode, signal));
  }
  return results;
}
