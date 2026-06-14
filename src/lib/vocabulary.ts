import type { Database as DatabaseType } from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import type { Vocabulary, NewVocabulary } from '../types/vocabulary';

export function insertWord(db: DatabaseType, input: NewVocabulary): Vocabulary {
  const id = uuidv4();
  const created_at = Date.now();
  const language = input.language ?? 'de';

  db.prepare(`
    INSERT INTO vocabulary (id, word, translation, context, ai_note, session_date, session_topic, language, created_at)
    VALUES (@id, @word, @translation, @context, @ai_note, @session_date, @session_topic, @language, @created_at)
  `).run({
    id,
    word: input.word,
    translation: input.translation ?? null,
    context: input.context ?? null,
    ai_note: input.ai_note ?? null,
    session_date: input.session_date,
    session_topic: input.session_topic,
    language,
    created_at,
  });

  return {
    id,
    word: input.word,
    translation: input.translation ?? null,
    context: input.context ?? null,
    ai_note: input.ai_note ?? null,
    session_date: input.session_date,
    session_topic: input.session_topic,
    language,
    created_at,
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
