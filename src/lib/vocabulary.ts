import type { Database as DatabaseType } from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import type { Vocabulary, NewVocabulary, ReviewGrade, VocabularyPatch } from '../types/vocabulary';
import { DEFAULT_USER_ID } from './auth/user';
import { applyReview, FRESH_STATE } from './srs';
import { recordActivity } from './stats';

const VOCAB_COLUMNS =
  'id, word, translation, context, ai_note, session_date, session_topic, language, created_at, ease_factor, interval_days, repetitions, due_at, last_reviewed, cloze_sentence';

/** Longitudes máximas (caracteres) de los campos de texto; las rutas de API las validan. */
export const VOCAB_MAX_LENGTH = {
  word: 200,
  translation: 500,
  context: 2000,
  cloze_sentence: 2000,
  ai_note: 20000,
} as const;

export type VocabTextField = keyof typeof VOCAB_MAX_LENGTH;

/**
 * Palabras guardadas por usuario. La BD SQLite es un volumen compartido: la API de alta
 * responde 409 al llegar a este tope para que nadie pueda llenarlo para todos.
 */
export const MAX_WORDS_PER_USER = 20000;

/** Texto opcional: null, undefined o solo espacios → null; si no, el texto recortado. */
export function normalizeOptionalText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

export function insertWord(
  db: DatabaseType,
  input: NewVocabulary,
  userId: string = DEFAULT_USER_ID,
): Vocabulary {
  const id = uuidv4();
  const created_at = Date.now();
  const language = input.language ?? 'de';

  const insert = db.prepare(`
    INSERT INTO vocabulary (id, user_id, word, translation, context, ai_note, cloze_sentence, session_date, session_topic, language, created_at)
    VALUES (@id, @user_id, @word, @translation, @context, @ai_note, @cloze_sentence, @session_date, @session_topic, @language, @created_at)
  `);

  db.transaction(() => {
    insert.run({
      id,
      user_id: userId,
      word: input.word,
      translation: input.translation ?? null,
      context: input.context ?? null,
      ai_note: input.ai_note ?? null,
      cloze_sentence: input.cloze_sentence ?? null,
      session_date: input.session_date,
      session_topic: input.session_topic,
      language,
      created_at,
    });
    recordActivity(db, { kind: 'word', at: created_at }, userId);
  })();

  return {
    id,
    word: input.word,
    translation: input.translation ?? null,
    context: input.context ?? null,
    ai_note: input.ai_note ?? null,
    cloze_sentence: input.cloze_sentence ?? null,
    session_date: input.session_date,
    session_topic: input.session_topic,
    language,
    created_at,
    ease_factor: FRESH_STATE.ease_factor,
    interval_days: FRESH_STATE.interval_days,
    repetitions: FRESH_STATE.repetitions,
    due_at: FRESH_STATE.due_at,
    last_reviewed: FRESH_STATE.last_reviewed,
  };
}

export function getWordsBySession(
  db: DatabaseType,
  session_date: string,
  session_topic: string,
  userId: string = DEFAULT_USER_ID,
): Vocabulary[] {
  return db.prepare(`
    SELECT ${VOCAB_COLUMNS} FROM vocabulary
    WHERE user_id = ? AND session_date = ? AND session_topic = ?
    ORDER BY created_at DESC, rowid DESC
  `).all(userId, session_date, session_topic) as Vocabulary[];
}

export function getAllWords(db: DatabaseType, userId: string = DEFAULT_USER_ID): Vocabulary[] {
  return db.prepare(`
    SELECT ${VOCAB_COLUMNS} FROM vocabulary
    WHERE user_id = ?
    ORDER BY created_at DESC, rowid DESC
  `).all(userId) as Vocabulary[];
}

/** Busca palabras del usuario cuyo texto o traducción contiene `query`. */
export function searchWords(db: DatabaseType, query: string, userId: string = DEFAULT_USER_ID): Vocabulary[] {
  const like = `%${query.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
  return db
    .prepare(
      `SELECT ${VOCAB_COLUMNS} FROM vocabulary WHERE user_id = ? AND (word LIKE ? ESCAPE '\\' OR translation LIKE ? ESCAPE '\\') ORDER BY created_at DESC`,
    )
    .all(userId, like, like) as Vocabulary[];
}

export function deleteWord(db: DatabaseType, id: string, userId: string = DEFAULT_USER_ID): boolean {
  const result = db.prepare('DELETE FROM vocabulary WHERE id = ? AND user_id = ?').run(id, userId);
  return result.changes > 0;
}

export function getWordById(db: DatabaseType, id: string, userId: string = DEFAULT_USER_ID): Vocabulary | null {
  const row = db
    .prepare(`SELECT ${VOCAB_COLUMNS} FROM vocabulary WHERE id = ? AND user_id = ?`)
    .get(id, userId);
  return (row as Vocabulary | undefined) ?? null;
}

/** Columnas que `updateWord` puede escribir: allowlist, nunca input del usuario en el SQL. */
const EDITABLE_COLUMNS = ['word', 'translation', 'context'] as const;
type EditableColumn = (typeof EDITABLE_COLUMNS)[number];

/**
 * Actualiza solo los campos presentes en `patch` (undefined = no tocar). En
 * translation/context, null o texto vacío borran el valor. `word` no puede
 * quedar vacía (lanza). Devuelve la palabra actualizada o null si no existe.
 * No toca el estado SRS ni registra actividad.
 */
export function updateWord(
  db: DatabaseType,
  id: string,
  patch: VocabularyPatch,
  userId: string = DEFAULT_USER_ID,
): Vocabulary | null {
  const values: Partial<Record<EditableColumn, string | null>> = {};

  if (patch.word !== undefined) {
    const word = patch.word.trim();
    if (word === '') throw new Error('word must not be empty');
    values.word = word;
  }
  if (patch.translation !== undefined) {
    values.translation = normalizeOptionalText(patch.translation);
  }
  if (patch.context !== undefined) {
    values.context = normalizeOptionalText(patch.context);
  }

  const columns = EDITABLE_COLUMNS.filter((column) => column in values);
  if (columns.length === 0) return getWordById(db, id, userId);

  const assignments = columns.map((column) => `${column} = @${column}`).join(', ');
  const result = db
    .prepare(`UPDATE vocabulary SET ${assignments} WHERE id = @id AND user_id = @user_id`)
    .run({ ...values, id, user_id: userId });

  return result.changes === 0 ? null : getWordById(db, id, userId);
}

/**
 * Words due for review at or before `now`: never-reviewed words (due_at IS NULL)
 * plus overdue words. Ordered so the most overdue / newest come first.
 */
export function getDueWords(db: DatabaseType, now: number, userId: string = DEFAULT_USER_ID): Vocabulary[] {
  return db
    .prepare(
      `SELECT ${VOCAB_COLUMNS} FROM vocabulary
       WHERE user_id = ? AND (due_at IS NULL OR due_at <= ?)
       ORDER BY (due_at IS NULL) DESC, due_at ASC, created_at DESC`,
    )
    .all(userId, now) as Vocabulary[];
}

export function countVocabulary(db: DatabaseType, userId: string = DEFAULT_USER_ID): number {
  return (db.prepare('SELECT COUNT(*) AS c FROM vocabulary WHERE user_id = ?').get(userId) as { c: number }).c;
}

export function countDueVocabulary(db: DatabaseType, now: number, userId: string = DEFAULT_USER_ID): number {
  return (
    db
      .prepare('SELECT COUNT(*) AS c FROM vocabulary WHERE user_id = ? AND (due_at IS NULL OR due_at <= ?)')
      .get(userId, now) as { c: number }
  ).c;
}

/** Apply an SM-2 review grade to a word and persist the new SRS state. */
export function reviewWord(
  db: DatabaseType,
  id: string,
  grade: ReviewGrade,
  now: number,
  userId: string = DEFAULT_USER_ID,
): Vocabulary | null {
  const word = getWordById(db, id, userId);
  if (!word) return null;

  const prev = {
    ease_factor: word.ease_factor,
    interval_days: word.interval_days,
    repetitions: word.repetitions,
    due_at: word.due_at,
    last_reviewed: word.last_reviewed,
  };
  const next = applyReview(grade, prev, now);

  const update = db.prepare(
    `UPDATE vocabulary
     SET ease_factor = ?, interval_days = ?, repetitions = ?, due_at = ?, last_reviewed = ?
     WHERE id = ? AND user_id = ?`,
  );

  db.transaction(() => {
    update.run(next.ease_factor, next.interval_days, next.repetitions, next.due_at, next.last_reviewed, id, userId);
    recordActivity(db, { kind: 'review', at: now }, userId);
  })();

  return { ...word, ...next };
}

/**
 * Umbral de "tarjeta madura" (convención Anki): una palabra que ya se repasa
 * con intervalos largos. Con `good` y ease 2.5 se alcanza al 4º repaso
 * (escala 1d→6d→15d→38d), así que interval_days >= 21 marca las que han
 * demostrar retención a medio plazo. No hay campo persistente: se deriva.
 */
export const LEARNED_INTERVAL_DAYS = 21;

/** ¿La palabra ya se considera aprendida (intervalo SM-2 maduro)? */
export function isLearned(v: Vocabulary): boolean {
  return v.interval_days >= LEARNED_INTERVAL_DAYS;
}
