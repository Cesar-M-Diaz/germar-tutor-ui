import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openDatabase } from '../../src/lib/database';
import type { Database as DatabaseType } from 'better-sqlite3';
import { insertWord, getWordsBySession, getAllWords, deleteWord } from '../../src/lib/vocabulary';

describe('vocabulary CRUD', () => {
  let db: DatabaseType;

  beforeEach(() => {
    db = openDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  describe('insertWord', () => {
    it('inserts a word and returns it with id and created_at', () => {
      const result = insertWord(db, {
        word: 'beschleunigte Rechenleistung',
        context: 'Die beschleunigte Rechenleistung ist wichtig.',
        session_date: '2026-06-12',
        session_topic: 'llm-hardware',
      });
      expect(result.id).toBeTruthy();
      expect(result.word).toBe('beschleunigte Rechenleistung');
      expect(result.translation).toBeNull();
      expect(result.ai_note).toBeNull();
      expect(result.language).toBe('de');
      expect(result.created_at).toBeGreaterThan(0);
    });

    it('stores optional fields when provided', () => {
      const result = insertWord(db, {
        word: 'Haus',
        translation: 'casa',
        ai_note: 'Sustantivo neutro.',
        session_date: '2026-06-12',
        session_topic: 'llm-hardware',
        language: 'de',
      });
      expect(result.translation).toBe('casa');
      expect(result.ai_note).toBe('Sustantivo neutro.');
    });
  });

  describe('getWordsBySession', () => {
    it('returns words for a specific session', () => {
      insertWord(db, { word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' });
      insertWord(db, { word: 'Auto', session_date: '2026-06-12', session_topic: 'llm-hardware' });
      insertWord(db, { word: 'Hund', session_date: '2026-06-09', session_topic: 'politik' });

      const words = getWordsBySession(db, '2026-06-12', 'llm-hardware');
      expect(words).toHaveLength(2);
      expect(words.map((w) => w.word)).toEqual(expect.arrayContaining(['Haus', 'Auto']));
    });

    it('returns empty array for unknown session', () => {
      const words = getWordsBySession(db, '2099-01-01', 'nope');
      expect(words).toEqual([]);
    });

    it('orders by created_at descending', () => {
      const first = insertWord(db, { word: 'first', session_date: '2026-06-12', session_topic: 'llm-hardware' });
      const second = insertWord(db, { word: 'second', session_date: '2026-06-12', session_topic: 'llm-hardware' });
      const words = getWordsBySession(db, '2026-06-12', 'llm-hardware');
      expect(words[0].id).toBe(second.id);
      expect(words[1].id).toBe(first.id);
    });
  });

  describe('getAllWords', () => {
    it('returns all words across sessions', () => {
      insertWord(db, { word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' });
      insertWord(db, { word: 'Hund', session_date: '2026-06-09', session_topic: 'politik' });
      expect(getAllWords(db)).toHaveLength(2);
    });
  });

  describe('deleteWord', () => {
    it('deletes a word and returns true', () => {
      const word = insertWord(db, { word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' });
      const result = deleteWord(db, word.id);
      expect(result).toBe(true);
      expect(getWordsBySession(db, '2026-06-12', 'llm-hardware')).toHaveLength(0);
    });

    it('returns false for unknown id', () => {
      const result = deleteWord(db, 'nonexistent-id');
      expect(result).toBe(false);
    });
  });
});
