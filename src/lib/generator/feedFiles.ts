/**
 * Feed files for a generated session: names, slug collision resolution, temporary
 * writes, atomic confirmation (renaming) and `.last-session.json`. All I/O is
 * synchronous and confined to the feed directory.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { LastSessionJson } from '../../types/session';
import type { BaseLanguage } from '../preferences';
import type { GrammarItem } from './writer';

export const SESSION_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Slug charset of the contract (src/types/generation.ts). */
export const SESSION_SLUG_RE = /^[a-z0-9-]{1,60}$/;
export const LAST_SESSION_FILE = '.last-session.json';

const DAYS_ES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

/** Spanish day-of-the-week name for a YYYY-MM-DD date (independent of the time zone). */
export function dayOfWeekEs(sessionDate: string): string {
  const day = new Date(`${sessionDate}T12:00:00Z`).getUTCDay();
  return DAYS_ES[day] ?? DAYS_ES[0];
}

/** Temporary name of a final file for one run: `.tmp-<runId>-<final>`. */
export function tempName(runId: string, finalName: string): string {
  return `.tmp-${runId}-${finalName}`;
}

/** Lists the names in the directory (empty if it does not exist). */
export function listFeedFiles(outputDir: string): string[] {
  return fs.existsSync(outputDir) ? fs.readdirSync(outputDir) : [];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Are there already files for this session (`<date>-<slug>-…`), final or temporary
 * from another run? Also counts the partN and research files: an orphan audio from an
 * earlier attempt would mix its parts into the new session.
 */
export function isSlugTaken(names: readonly string[], sessionDate: string, slug: string): boolean {
  const pattern = new RegExp(
    `(?:^|-)${escapeRegExp(sessionDate)}-${escapeRegExp(slug)}-(?:es|en|de|research|part\\d+)(?:\\.|$)`,
  );
  return names.some((name) => pattern.test(name));
}

/** Returns the base slug or `<slug>-2`, `<slug>-3`… depending on what already exists. */
export function resolveSessionSlug(names: readonly string[], sessionDate: string, baseSlug: string): string {
  let candidate = baseSlug;
  let n = 2;
  while (isSlugTaken(names, sessionDate, candidate)) {
    candidate = `${baseSlug}-${n}`;
    n += 1;
  }
  return candidate;
}

/** Writes a new temporary file (fails if it already exists: it never overwrites another attempt). */
export function writeTempText(outputDir: string, temp: string, content: string): void {
  fs.writeFileSync(path.join(outputDir, temp), content, { encoding: 'utf-8', flag: 'wx' });
}

/** Writes the temporary `.last-session.json` (confirmed with commitFiles, with overwrite). */
export function writeLastSessionTemp(outputDir: string, temp: string, lastSession: LastSessionJson): void {
  writeTempText(outputDir, temp, `${JSON.stringify(lastSession, null, 2)}\n`);
}

export interface CommitEntry {
  /** Temporary name (inside outputDir). */
  tmp: string;
  /** Final name (inside outputDir). */
  final: string;
  /** Only for `.last-session.json`, which may exist and is replaced. */
  overwrite?: boolean;
}

/**
 * Renames the temporary files to their final names in the given order (the caller puts
 * the `.md` files last: the reader groups sessions by those files). If anything fails,
 * it undoes what was already renamed (restoring the previous content of the `overwrite`
 * entries) and rethrows.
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
        // Best effort: the original error is the one that matters.
      }
    }
    throw err;
  }
}

/** Deletes the temporary files of one run (prefix `.tmp-<runId>-`). */
export function removeTempFiles(outputDir: string, runId: string): void {
  const prefix = `.tmp-${runId}-`;
  for (const name of listFeedFiles(outputDir)) {
    if (name.startsWith(prefix)) fs.rmSync(path.join(outputDir, name), { force: true });
  }
}

/** Title of a Markdown file: its first `# …` line, or `fallback`. */
export function extractTitle(markdown: string, fallback: string): string {
  const match = /^#[ \t]+(.+)$/m.exec(markdown);
  return match ? match[1].trim() : fallback;
}

export interface LastSessionInput {
  sessionDate: string;
  topicName: string;
  /**
   * Base language of the session ('es' by default). With 'en', `title_en` and
   * `text_files.en` are also declared; the inherited `title_es`/`text_files.es` keys
   * are filled with the English text so the contract is not broken.
   */
  baseLanguage?: BaseLanguage;
  /** Title of the reference text (`-es.md` or `-en.md`, depending on baseLanguage). */
  titleEs: string;
  titleDe: string;
  /** Title of the English text, only when the session was generated with base language 'en'. */
  titleEn?: string;
  grammar: GrammarItem[];
  wordCount: number;
  level: string;
  textEs: string;
  textDe: string;
  /** The `-en.md` file, only when the session was generated with base language 'en'. */
  textEn?: string;
  researchFile: string;
  audioFiles: string[];
  outputDir: string;
}

/** Content of `.last-session.json`, with the same keys as the one generated by hermes. */
export function buildLastSession(input: LastSessionInput): LastSessionJson {
  const baseLanguage = input.baseLanguage ?? 'es';
  // With base language 'en', title_en/text_files.en are declared; if the caller does not
  // pass them, they are derived from the reference text (which is English in that case).
  const titleEn = input.titleEn ?? (baseLanguage === 'en' ? input.titleEs : undefined);
  const textEn = input.textEn ?? (baseLanguage === 'en' ? input.textEs : undefined);

  return {
    date: input.sessionDate,
    day_of_week: dayOfWeekEs(input.sessionDate),
    scheduled_topic: input.topicName,
    actual_topic: input.topicName,
    // The inherited contract requires title_es/text_files.es: in sessions with base language 'en'
    // the pipeline passes the English data there, and title_en/text_files.en are also declared.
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
