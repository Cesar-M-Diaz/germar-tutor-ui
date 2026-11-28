/**
 * Archivos del feed para una sesión generada: nombres, resolución de colisiones de
 * slug, escritura temporal, confirmación atómica (renombrado) y `.last-session.json`.
 * Todo el I/O es síncrono y acotado al directorio del feed.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { LastSessionJson } from '../../types/session';
import type { BaseLanguage } from '../preferences';
import type { GrammarItem } from './writer';

export const SESSION_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Charset de slug del contrato (src/types/generation.ts). */
export const SESSION_SLUG_RE = /^[a-z0-9-]{1,60}$/;
export const LAST_SESSION_FILE = '.last-session.json';

const DAYS_ES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

/** Día de la semana en español para una fecha YYYY-MM-DD (independiente de la zona horaria). */
export function dayOfWeekEs(sessionDate: string): string {
  const day = new Date(`${sessionDate}T12:00:00Z`).getUTCDay();
  return DAYS_ES[day] ?? DAYS_ES[0];
}

/** Nombre temporal de un archivo final para una ejecución: `.tmp-<runId>-<final>`. */
export function tempName(runId: string, finalName: string): string {
  return `.tmp-${runId}-${finalName}`;
}

/** Lista los nombres del directorio (vacío si no existe). */
export function listFeedFiles(outputDir: string): string[] {
  return fs.existsSync(outputDir) ? fs.readdirSync(outputDir) : [];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * ¿Ya hay archivos de esta sesión (`<date>-<slug>-…`), finales o temporales de otra
 * ejecución? Cuenta también los partN y el research: un audio huérfano de un intento
 * anterior mezclaría sus partes con la nueva sesión.
 */
export function isSlugTaken(names: readonly string[], sessionDate: string, slug: string): boolean {
  const pattern = new RegExp(
    `(?:^|-)${escapeRegExp(sessionDate)}-${escapeRegExp(slug)}-(?:es|en|de|research|part\\d+)(?:\\.|$)`,
  );
  return names.some((name) => pattern.test(name));
}

/** Devuelve el slug base o `<slug>-2`, `<slug>-3`… según lo que ya exista. */
export function resolveSessionSlug(names: readonly string[], sessionDate: string, baseSlug: string): string {
  let candidate = baseSlug;
  let n = 2;
  while (isSlugTaken(names, sessionDate, candidate)) {
    candidate = `${baseSlug}-${n}`;
    n += 1;
  }
  return candidate;
}

/** Escribe un temporal nuevo (falla si ya existe: nunca pisa a otro intento). */
export function writeTempText(outputDir: string, temp: string, content: string): void {
  fs.writeFileSync(path.join(outputDir, temp), content, { encoding: 'utf-8', flag: 'wx' });
}

/** Escribe el temporal de `.last-session.json` (se confirma con commitFiles, con overwrite). */
export function writeLastSessionTemp(outputDir: string, temp: string, lastSession: LastSessionJson): void {
  writeTempText(outputDir, temp, `${JSON.stringify(lastSession, null, 2)}\n`);
}

export interface CommitEntry {
  /** Nombre temporal (dentro de outputDir). */
  tmp: string;
  /** Nombre final (dentro de outputDir). */
  final: string;
  /** Solo para `.last-session.json`, que sí puede existir y se reemplaza. */
  overwrite?: boolean;
}

/**
 * Renombra los temporales a sus nombres finales en el orden dado (el llamador pone los
 * `.md` al final: el lector agrupa las sesiones por esos archivos). Si algo falla, deshace
 * lo ya renombrado (restaurando el contenido previo de los `overwrite`) y relanza.
 */
export function commitFiles(outputDir: string, entries: readonly CommitEntry[]): void {
  for (const entry of entries) {
    if (!fs.existsSync(path.join(outputDir, entry.tmp))) {
      throw new Error(`Falta el archivo temporal ${entry.tmp}`);
    }
    if (!entry.overwrite && fs.existsSync(path.join(outputDir, entry.final))) {
      throw new Error(`Ya existe ${entry.final}; no se sobrescribe`);
    }
  }

  const done: Array<{ finalPath: string; backup: Buffer | null }> = [];
  try {
    for (const entry of entries) {
      const finalPath = path.join(outputDir, entry.final);
      const backup = entry.overwrite && fs.existsSync(finalPath) ? fs.readFileSync(finalPath) : null;
      fs.renameSync(path.join(outputDir, entry.tmp), finalPath);
      done.push({ finalPath, backup });
    }
  } catch (err) {
    for (const item of done.reverse()) {
      try {
        if (item.backup) fs.writeFileSync(item.finalPath, item.backup);
        else fs.rmSync(item.finalPath, { force: true });
      } catch {
        // Mejor esfuerzo: el error original es el que importa.
      }
    }
    throw err;
  }
}

/** Borra los temporales de una ejecución (prefijo `.tmp-<runId>-`). */
export function removeTempFiles(outputDir: string, runId: string): void {
  const prefix = `.tmp-${runId}-`;
  for (const name of listFeedFiles(outputDir)) {
    if (name.startsWith(prefix)) fs.rmSync(path.join(outputDir, name), { force: true });
  }
}

/** Título de un Markdown: su primera línea `# …`, o `fallback`. */
export function extractTitle(markdown: string, fallback: string): string {
  const match = /^#[ \t]+(.+)$/m.exec(markdown);
  return match ? match[1].trim() : fallback;
}

export interface LastSessionInput {
  sessionDate: string;
  topicName: string;
  /**
   * Idioma base de la sesión ('es' por defecto). Con 'en' se declaran además
   * `title_en` y `text_files.en`; las claves heredadas `title_es`/`text_files.es`
   * se rellenan con el texto inglés para no romper el contrato.
   */
  baseLanguage?: BaseLanguage;
  /** Título del texto de referencia (`-es.md` o `-en.md` según baseLanguage). */
  titleEs: string;
  titleDe: string;
  /** Título del texto inglés, solo cuando la sesión se generó con idioma base 'en'. */
  titleEn?: string;
  grammar: GrammarItem[];
  wordCount: number;
  level: string;
  textEs: string;
  textDe: string;
  /** Archivo `-en.md`, solo cuando la sesión se generó con idioma base 'en'. */
  textEn?: string;
  researchFile: string;
  audioFiles: string[];
  outputDir: string;
}

/** Contenido de `.last-session.json` con las mismas claves que el generado por hermes. */
export function buildLastSession(input: LastSessionInput): LastSessionJson {
  const baseLanguage = input.baseLanguage ?? 'es';
  // Con idioma base 'en' se declaran title_en/text_files.en; si el llamador no los pasa,
  // se derivan del texto de referencia (que en ese caso es el inglés).
  const titleEn = input.titleEn ?? (baseLanguage === 'en' ? input.titleEs : undefined);
  const textEn = input.textEn ?? (baseLanguage === 'en' ? input.textEs : undefined);

  return {
    date: input.sessionDate,
    day_of_week: dayOfWeekEs(input.sessionDate),
    scheduled_topic: input.topicName,
    actual_topic: input.topicName,
    // El contrato heredado exige title_es/text_files.es: en sesiones con idioma base 'en'
    // el pipeline pasa ahí los datos ingleses, y además se declaran title_en/text_files.en.
    title_es: input.titleEs,
    ...(titleEn ? { title_en: titleEn } : {}),
    title_de: input.titleDe,
    grammar_structures: input.grammar.map((item, index) => ({
      example: item.example,
      full_line: `${index + 1}. "${item.example}"`,
    })),
    word_count: input.wordCount,
    difficulty_level: input.level,
    text_files: {
      es: input.textEs,
      ...(textEn ? { en: textEn } : {}),
      de: input.textDe,
    },
    research_file: input.researchFile,
    audio_files: input.audioFiles,
    output_dir: path.resolve(input.outputDir),
  };
}
