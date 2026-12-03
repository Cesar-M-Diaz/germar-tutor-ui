/**
 * Session pipeline: research → writing in Spanish → translation to German →
 * temporary files → audio in parts → confirmation in the feed.
 *
 * Nothing is published until the end: everything is written under `.tmp-<runId>-…`
 * names and renamed into the feed in `commitFiles`, with the `.md` files last (the
 * reader groups sessions by them). On any error the temporary files are deleted.
 * It does not touch generation_runs: it reports via onStep/log and returns where it wrote.
 */
import fs from 'node:fs';
import path from 'node:path';
import type {
  GenerationStep,
  RegenerateAudioInput,
  RegenerateAudioResult,
  RunGenerationInput,
  RunGenerationResult,
  TtsModel,
  TtsProvider,
} from '../../types/generation';
import { DEFAULT_USER_ID, isOwnerUser } from '../auth/user';
import { getMaxUserFeedBytes, getUserOutputDir } from '../config';
import { getModel } from '../providers';
import { SAFE_TOPIC_REGEX } from '../sessions';
import {
  LAST_SESSION_FILE,
  SESSION_DATE_RE,
  SESSION_SLUG_RE,
  buildLastSession,
  commitFiles,
  extractTitle,
  listFeedFiles,
  removeTempFiles,
  resolveSessionSlug,
  tempName,
  writeLastSessionTemp,
  writeTempText,
} from './feedFiles';
import { renderResearchLog, researchTopic } from './research';
import { markdownToSpeechText, splitIntoParts } from './speech';
import { synthesizePart, ttsApiKey } from './tts';
import { countWords, translateToGerman, writeReferenceArticle, writeSpanish } from './writer';

const PART_MIN_CHARS = 2000;
const PART_MAX_CHARS = 2500;
/** Most audio parts a run synthesizes, one TTS request each (AGENTS.md security rule 8). */
export const MAX_TTS_PARTS = 8;
const RUN_ID_RE = /^[A-Za-z0-9-]{1,80}$/;

const STEP_LABEL: Record<GenerationStep, string> = {
  research: 'investigación',
  write: 'redacción',
  translate: 'traducción',
  files: 'archivos',
  audio: 'audio',
  done: 'cierre',
};

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function assertNotCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new Error('Generación cancelada');
}

function validateInput(input: RunGenerationInput): void {
  if (!RUN_ID_RE.test(input.runId)) throw new Error('Identificador de ejecución no válido');
  const time = Date.parse(`${input.sessionDate}T00:00:00Z`);
  if (!SESSION_DATE_RE.test(input.sessionDate) || Number.isNaN(time)) {
    throw new Error(`Fecha de sesión no válida: ${input.sessionDate}`);
  }
  if (!SESSION_SLUG_RE.test(input.topic.slug)) {
    throw new Error(`Slug no válido: "${input.topic.slug}" (solo a-z, 0-9 y guiones)`);
  }
}

function withTrailingNewline(text: string): string {
  return text.endsWith('\n') ? text : `${text}\n`;
}

function removeTempsQuietly(outputDir: string, runId: string): void {
  try {
    removeTempFiles(outputDir, runId);
  } catch {
    // Best effort: the generation error is the one that gets reported.
  }
}

/** Total size (bytes) of a user's feed files (not recursive). */
function feedDiskUsageBytes(dir: string): number {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let total = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    try {
      total += fs.statSync(path.join(dir, entry.name)).size;
    } catch {
      // File deleted between readdir and stat.
    }
  }
  return total;
}

/** Checks the disk quota for non-owner users before spending on AI. */
function enforceUserDiskQuota(outputDir: string, userId: string, log: (line: string) => void): void {
  if (isOwnerUser(userId)) return;
  const limitBytes = getMaxUserFeedBytes();
  if (limitBytes <= 0) return;
  const used = feedDiskUsageBytes(outputDir);
  if (used >= limitBytes) {
    const limitMb = Math.round(limitBytes / (1024 * 1024));
    const message = `Has alcanzado el límite de espacio de tu feed (${limitMb} MB). Elimina sesiones antiguas en /admin.`;
    log(message);
    throw new Error(message);
  }
}

/**
 * Without a key for the voice provider there is no audio: this is reported before spending
 * on research, writing and translation. The error is the Spanish message exactly as written,
 * without a step prefix.
 */
function requireTtsKey(
  ttsProvider: RunGenerationInput['settings']['ttsProvider'],
  userId: string,
  log: (line: string) => void,
): void {
  try {
    ttsApiKey(ttsProvider, userId);
  } catch (err) {
    log(messageOf(err));
    throw err;
  }
}

/**
 * Generates a complete session and leaves it in the user's feed (`<date>-<slug>-{es,de,research}.md`,
 * `-partN.ogg` + `-partN.cues.json`, and `.last-session.json`).
 */
export async function runGeneration(input: RunGenerationInput): Promise<RunGenerationResult> {
  validateInput(input);
  const { runId, topic, settings, sessionDate, onStep, log, signal } = input;
  const userId = input.userId ?? DEFAULT_USER_ID;
  // Base language of the reference text: 'es' by default (full backwards compatibility).
  const baseLanguage = input.baseLanguage ?? 'es';
  requireTtsKey(settings.ttsProvider, userId, log);
  const outputDir = getUserOutputDir(userId);
  enforceUserDiskQuota(outputDir, userId, log);
  fs.mkdirSync(outputDir, { recursive: true });

  let step: GenerationStep = 'research';
  const enter = (next: GenerationStep): void => {
    step = next;
    onStep(next);
    assertNotCancelled(signal);
  };

  try {
    assertNotCancelled(signal);
    const model = getModel(
      settings.providerId,
      settings.modelId,
      userId === DEFAULT_USER_ID ? { sessionId: runId } : { sessionId: runId, userId },
    );

    enter('research');
    const research = await researchTopic({
      model,
      topic,
      sessionDate,
      log,
      signal,
      ...(userId === DEFAULT_USER_ID ? {} : { userId }),
      researchProvider: settings.researchProvider,
      googleModelId: settings.providerId === 'google' ? settings.modelId : undefined,
    });

    enter('write');
    // 'es' uses writeSpanish (the historical API, which the existing tests mock); 'en' uses
    // the generalized version. Both write the same Markdown contract.
    const referenceMd = baseLanguage === 'en'
      ? await writeReferenceArticle({ model, topic, research, baseLanguage, log, signal })
      : await writeSpanish({ model, topic, research, log, signal });

    enter('translate');
    const german = await translateToGerman({
      model,
      referenceMd,
      baseLanguage,
      level: settings.level,
      log,
      signal,
    });

    enter('files');
    const sessionTopic = resolveSessionSlug(listFeedFiles(outputDir), sessionDate, topic.slug);
    const base = `${sessionDate}-${sessionTopic}`;
    // The reference text is written in the user's base language.
    const referenceFile = `${base}-${baseLanguage}.md`;
    const deFile = `${base}-de.md`;
    const researchFile = `${base}-research.md`;
    const lastSessionFile = LAST_SESSION_FILE;

    const parts = speechPartsOf(german.markdown);
    const audioFiles = parts.map((_, i) => `${base}-part${i + 1}.ogg`);
    const cuesFiles = parts.map((_, i) => `${base}-part${i + 1}.cues.json`);

    writeTempText(outputDir, tempName(runId, referenceFile), withTrailingNewline(referenceMd));
    writeTempText(outputDir, tempName(runId, deFile), withTrailingNewline(german.markdown));
    writeTempText(
      outputDir,
      tempName(runId, researchFile),
      renderResearchLog({
        sessionDate,
        topicName: topic.name,
        research,
        generatedAt: new Date().toISOString(),
      }),
    );

    enter('audio');
    await synthesizeAudioParts({
      runId,
      outputDir,
      parts,
      audioFiles,
      cuesFiles,
      userId,
      provider: settings.ttsProvider,
      model: settings.ttsModel,
      voice: settings.ttsVoice,
      signal,
      log,
    });

    // Confirmation: everything is generated; now it is moved into the feed.
    assertNotCancelled(signal);
    const referenceTitle = extractTitle(referenceMd, topic.name);
    const lastSession = buildLastSession({
      sessionDate,
      topicName: topic.name,
      baseLanguage,
      titleEs: referenceTitle,
      titleDe: extractTitle(german.markdown, topic.name),
      grammar: german.grammar,
      wordCount: countWords(german.markdown),
      level: settings.level,
      textEs: referenceFile,
      textDe: deFile,
      researchFile,
      audioFiles,
      outputDir,
    });
    writeLastSessionTemp(outputDir, tempName(runId, lastSessionFile), lastSession);

    const entries = [
      ...audioFiles.flatMap((file, i) => [
        { tmp: tempName(runId, file), final: file },
        { tmp: tempName(runId, cuesFiles[i]), final: cuesFiles[i] },
      ]),
      { tmp: tempName(runId, lastSessionFile), final: lastSessionFile, overwrite: true },
      { tmp: tempName(runId, researchFile), final: researchFile },
      { tmp: tempName(runId, referenceFile), final: referenceFile },
      { tmp: tempName(runId, deFile), final: deFile },
    ];
    commitFiles(outputDir, entries);

    onStep('done');
    log(`Sesión guardada: ${base} (${parts.length} partes de audio)`);
    return {
      sessionDate,
      sessionTopic,
      files: entries.map((entry) => entry.final),
    };
  } catch (err) {
    removeTempsQuietly(outputDir, runId);
    const message = signal?.aborted
      ? 'Generación cancelada'
      : `Generación fallida (${STEP_LABEL[step]}): ${messageOf(err)}`;
    log(message);
    throw new Error(message, { cause: err });
  }
}

/**
 * Audio parts of a German Markdown text (speech.ts). Throws the Spanish reason, before any TTS request,
 * when there is nothing to read or when the text needs more than MAX_TTS_PARTS parts.
 */
export function speechPartsOf(markdown: string): string[] {
  const parts = splitIntoParts(markdownToSpeechText(markdown), { min: PART_MIN_CHARS, max: PART_MAX_CHARS });
  if (parts.length === 0) throw new Error('el texto alemán no tiene contenido que leer');
  if (parts.length > MAX_TTS_PARTS) {
    throw new Error(
      `el texto alemán es demasiado largo para el audio (${parts.length} partes, máximo ${MAX_TTS_PARTS})`,
    );
  }
  return parts;
}

/** Most bytes of a session's German text read for its audio (far above MAX_TTS_PARTS parts of text). */
const MAX_SESSION_TEXT_BYTES = 512 * 1024;

/**
 * The German text of a session (`<date>-<topic>-de.md` in the user's feed), or null when there is no such
 * file. Throws for an invalid session name, or for a file that is not regular or is too big.
 */
export function readSessionGermanMarkdown(
  userId: string,
  sessionDate: string,
  sessionTopic: string,
): string | null {
  if (!SESSION_DATE_RE.test(sessionDate) || !SAFE_TOPIC_REGEX.test(sessionTopic)) {
    throw new Error('Sesión no válida');
  }
  const root = path.resolve(getUserOutputDir(userId));
  const file = path.resolve(root, `${sessionDate}-${sessionTopic}-de.md`);
  if (!file.startsWith(root + path.sep)) throw new Error('Sesión no válida');
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(file);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  if (stat.size > MAX_SESSION_TEXT_BYTES) throw new Error('el texto alemán de la sesión es demasiado grande');
  return fs.readFileSync(file, 'utf-8');
}

interface AudioStep {
  runId: string;
  outputDir: string;
  parts: readonly string[];
  /** Final names of the parts; each run writes them under its temporary names. */
  audioFiles: readonly string[];
  cuesFiles: readonly string[];
  userId: string;
  provider: TtsProvider;
  model: TtsModel;
  voice: string;
  signal?: AbortSignal;
  log: (line: string) => void;
}

/** One TTS request per part, into the run's temporary names (the caller moves them into the feed). */
async function synthesizeAudioParts(step: AudioStep): Promise<void> {
  const { runId, outputDir, parts, audioFiles, cuesFiles, userId, provider, model, voice, signal, log } = step;
  const ttsLabel = provider === 'google' ? 'Gemini directo' : 'Gemini';
  for (let i = 0; i < parts.length; i += 1) {
    assertNotCancelled(signal);
    log(`Audio: parte ${i + 1}/${parts.length} (${ttsLabel}, ${voice})`);
    await synthesizePart({
      text: parts[i],
      audioPath: path.join(outputDir, tempName(runId, audioFiles[i])),
      cuesPath: path.join(outputDir, tempName(runId, cuesFiles[i])),
      provider,
      ...(userId === DEFAULT_USER_ID ? {} : { userId }),
      model,
      voice,
      signal,
      log,
    });
  }
}

/**
 * Deletes the audio parts of a session beyond `count` (`<base>-partN.ogg` and `.cues.json` for N > count).
 * Only regular files are removed: lstat, so a symlink is never followed. The log never names a path.
 */
function removeStaleParts(outputDir: string, base: string, count: number, log: (line: string) => void): void {
  const prefix = `${base}-part`;
  for (const name of listFeedFiles(outputDir)) {
    if (!name.startsWith(prefix)) continue;
    const match = /^(\d+)\.(?:ogg|cues\.json)$/.exec(name.slice(prefix.length));
    if (!match || Number(match[1]) <= count) continue;
    try {
      const file = path.join(outputDir, name);
      if (fs.lstatSync(file).isFile()) fs.rmSync(file);
    } catch {
      log('No se pudo borrar una parte sobrante del audio anterior.');
    }
  }
}

/**
 * Regenerates the audio of a session whose German text is already in the feed. The text
 * (`<date>-<topic>-de.md`) is read aloud again with the user's current voice settings, one TTS request per
 * part, into temporary names. The new parts then replace the old `partN.ogg` and `partN.cues.json`, and the
 * parts beyond the new count are deleted. The `.md` files and `.last-session.json` are not touched. On a
 * failure or a cancel the temporary files are removed and the existing audio stays as it was.
 */
export async function regenerateSessionAudio(input: RegenerateAudioInput): Promise<RegenerateAudioResult> {
  const { runId, userId, sessionDate, sessionTopic, settings, onStep, log, signal } = input;
  requireTtsKey(settings.ttsProvider, userId, log);
  const outputDir = getUserOutputDir(userId);
  enforceUserDiskQuota(outputDir, userId, log);
  const base = `${sessionDate}-${sessionTopic}`;

  try {
    assertNotCancelled(signal);
    const markdown = readSessionGermanMarkdown(userId, sessionDate, sessionTopic);
    if (markdown === null) throw new Error('la sesión no tiene texto en alemán');
    const parts = speechPartsOf(markdown);
    const audioFiles = parts.map((_, i) => `${base}-part${i + 1}.ogg`);
    const cuesFiles = parts.map((_, i) => `${base}-part${i + 1}.cues.json`);

    onStep('audio');
    await synthesizeAudioParts({
      runId,
      outputDir,
      parts,
      audioFiles,
      cuesFiles,
      userId,
      provider: settings.ttsProvider,
      model: settings.ttsModel,
      voice: settings.ttsVoice,
      signal,
      log,
    });

    assertNotCancelled(signal);
    commitFiles(
      outputDir,
      audioFiles.flatMap((file, i) => [
        { tmp: tempName(runId, file), final: file, overwrite: true },
        { tmp: tempName(runId, cuesFiles[i]), final: cuesFiles[i], overwrite: true },
      ]),
    );
    removeStaleParts(outputDir, base, parts.length, log);
    onStep('done');
    log(`Audio regenerado: ${base} (${parts.length} partes)`);
    return { sessionDate, sessionTopic, parts: parts.length };
  } catch (err) {
    removeTempsQuietly(outputDir, runId);
    const message = signal?.aborted
      ? 'Generación cancelada'
      : `Regeneración del audio fallida: ${messageOf(err)}`;
    log(message);
    throw new Error(message, { cause: err });
  }
}
