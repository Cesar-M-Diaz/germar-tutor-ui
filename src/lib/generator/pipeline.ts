/**
 * Pipeline de una sesión: investigación → redacción en español → traducción al alemán →
 * archivos temporales → audio por partes → confirmación en el feed.
 *
 * Nada se publica hasta el final: todo se escribe con nombres `.tmp-<runId>-…` y se
 * renombra al feed en `commitFiles`, con los `.md` al final (el lector agrupa las
 * sesiones por ellos). Ante cualquier error se borran los temporales.
 * No toca generation_runs: informa por onStep/log y devuelve dónde escribió.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { GenerationStep, RunGenerationInput, RunGenerationResult } from '../../types/generation';
import { DEFAULT_USER_ID, isOwnerUser } from '../auth/user';
import { getMaxUserFeedBytes, getUserOutputDir } from '../config';
import { getModel } from '../providers';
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
    // Mejor esfuerzo: el error de la generación es el que se informa.
  }
}

/** Tamaño total (bytes) de los archivos del feed de un usuario (no recursivo). */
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
      // Archivo borrado entre readdir y stat.
    }
  }
  return total;
}

/** Comprueba la cuota de disco para usuarios no propietarios antes de gastar en IA. */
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
 * Sin key del proveedor de voz no hay audio: se avisa antes de gastar en investigación, redacción y
 * traducción. El error es el mensaje en español tal cual, sin prefijo de paso.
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
 * Genera una sesión completa y la deja en el feed del usuario (`<date>-<slug>-{es,de,research}.md`,
 * `-partN.ogg` + `-partN.cues.json`, y `.last-session.json`).
 */
export async function runGeneration(input: RunGenerationInput): Promise<RunGenerationResult> {
  validateInput(input);
  const { runId, topic, settings, sessionDate, onStep, log, signal } = input;
  const userId = input.userId ?? DEFAULT_USER_ID;
  // Idioma base del texto de referencia: 'es' por defecto (compatibilidad total).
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
    // 'es' usa writeSpanish (API histórica, los tests existentes la mockean); 'en' usa
    // la versión generalizada. Ambas escriben el mismo contrato de Markdown.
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
    // El texto de referencia se escribe en el idioma base del usuario.
    const referenceFile = `${base}-${baseLanguage}.md`;
    const deFile = `${base}-de.md`;
    const researchFile = `${base}-research.md`;
    const lastSessionFile = LAST_SESSION_FILE;

    const parts = splitIntoParts(markdownToSpeechText(german.markdown), {
      min: PART_MIN_CHARS,
      max: PART_MAX_CHARS,
    });
    if (parts.length === 0) throw new Error('el texto alemán no tiene contenido que leer');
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
    const ttsLabel = settings.ttsProvider === 'google' ? 'Gemini directo' : 'Gemini';
    for (let i = 0; i < parts.length; i += 1) {
      assertNotCancelled(signal);
      log(`Audio: parte ${i + 1}/${parts.length} (${ttsLabel}, ${settings.ttsVoice})`);
      await synthesizePart({
        text: parts[i],
        audioPath: path.join(outputDir, tempName(runId, audioFiles[i])),
        cuesPath: path.join(outputDir, tempName(runId, cuesFiles[i])),
        provider: settings.ttsProvider,
        ...(userId === DEFAULT_USER_ID ? {} : { userId }),
        model: settings.ttsModel,
        voice: settings.ttsVoice,
        signal,
        log,
      });
    }

    // Confirmación: todo está generado; ahora se mueve al feed.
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
