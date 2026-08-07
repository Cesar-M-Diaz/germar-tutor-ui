import type { Database as DatabaseType } from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import type { Vocabulary, NewVocabulary, ReviewGrade } from '../types/vocabulary';
import { applyReview, FRESH_STATE } from './srs';
import { recordActivity } from './stats';

export function insertWord(db: DatabaseType, input: NewVocabulary): Vocabulary {
  const id = uuidv4();
  const created_at = Date.now();
  const language = input.language ?? 'de';

  const insert = db.prepare(`
    INSERT INTO vocabulary (id, word, translation, context, ai_note, cloze_sentence, session_date, session_topic, language, created_at)
    VALUES (@id, @word, @translation, @context, @ai_note, @cloze_sentence, @session_date, @session_topic, @language, @created_at)
  `);

  db.transaction(() => {
    insert.run({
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
    });
    recordActivity(db, { kind: 'word', at: created_at });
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
): Vocabulary[] {
  return db.prepare(`
    SELECT * FROM vocabulary
    WHERE session_date = ? AND session_topic = ?
    ORDER BY created_at DESC, rowid DESC
  `).all(session_date, session_topic) as Vocabulary[];
}

export function getAllWords(db: DatabaseType): Vocabulary[] {
  return db.prepare(`
    SELECT * FROM vocabulary ORDER BY created_at DESC, rowid DESC
  `).all() as Vocabulary[];
}

export function deleteWord(db: DatabaseType, id: string): boolean {
  const result = db.prepare('DELETE FROM vocabulary WHERE id = ?').run(id);
  return result.changes > 0;
}

export function getWordById(db: DatabaseType, id: string): Vocabulary | null {
  const row = db.prepare('SELECT * FROM vocabulary WHERE id = ?').get(id);
  return (row as Vocabulary | undefined) ?? null;
}

/**
 * Words due for review at or before `now`: never-reviewed words (due_at IS NULL)
 * plus overdue words. Ordered so the most overdue / newest come first.
 */
export function getDueWords(db: DatabaseType, now: number): Vocabulary[] {
  return db
    .prepare(
      `SELECT * FROM vocabulary
       WHERE due_at IS NULL OR due_at <= ?
       ORDER BY (due_at IS NULL) DESC, due_at ASC, created_at DESC`,
    )
    .all(now) as Vocabulary[];
}

/** Apply an SM-2 review grade to a word and persist the new SRS state. */
export function reviewWord(
  db: DatabaseType,
  id: string,
  grade: ReviewGrade,
  now: number,
): Vocabulary | null {
  const word = getWordById(db, id);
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
     WHERE id = ?`,
  );

  db.transaction(() => {
    update.run(next.ease_factor, next.interval_days, next.repetitions, next.due_at, next.last_reviewed, id);
    recordActivity(db, { kind: 'review', at: now });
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
