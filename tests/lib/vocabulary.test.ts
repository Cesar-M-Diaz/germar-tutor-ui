import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { openDatabase } from '../../src/lib/database';
import type { Database as DatabaseType } from 'better-sqlite3';
import * as stats from '../../src/lib/stats';
import { insertWord, getWordsBySession, getAllWords, deleteWord, getWordById, getDueWords, reviewWord, updateWord, isLearned, LEARNED_INTERVAL_DAYS } from '../../src/lib/vocabulary';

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

    it('stores cloze_sentence when provided', () => {
      const result = insertWord(db, {
        word: 'Rechenleistung',
        cloze_sentence: 'Die {{Rechenleistung}} ist wichtig.',
        session_date: '2026-06-12',
        session_topic: 'llm-hardware',
      });
      expect(result.cloze_sentence).toBe('Die {{Rechenleistung}} ist wichtig.');
      // persisted to the row
      const row = getWordById(db, result.id);
      expect(row!.cloze_sentence).toBe('Die {{Rechenleistung}} ist wichtig.');
    });

    it('defaults cloze_sentence to null when omitted', () => {
      const result = insertWord(db, {
        word: 'Haus',
        session_date: '2026-06-12',
        session_topic: 'llm-hardware',
      });
      expect(result.cloze_sentence).toBeNull();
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

  describe('getDueWords', () => {
    it('includes never-reviewed words (due_at IS NULL)', () => {
      insertWord(db, { word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' });
      const due = getDueWords(db, 1000);
      expect(due).toHaveLength(1);
      expect(due[0].word).toBe('Haus');
    });

    it('excludes words scheduled for the future', () => {
      const word = insertWord(db, { word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' });
      db.prepare('UPDATE vocabulary SET due_at = ? WHERE id = ?').run(99999, word.id);
      expect(getDueWords(db, 1000)).toHaveLength(0);
    });

    it('includes overdue words (due_at <= now)', () => {
      const word = insertWord(db, { word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' });
      db.prepare('UPDATE vocabulary SET due_at = ? WHERE id = ?').run(500, word.id);
      const due = getDueWords(db, 1000);
      expect(due).toHaveLength(1);
    });
  });

  describe('reviewWord', () => {
    it('applies a "good" review and updates SRS columns', () => {
      const word = insertWord(db, { word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' });
      const now = 5000;
      const updated = reviewWord(db, word.id, 'good', now);
      expect(updated).not.toBeNull();
      expect(updated!.repetitions).toBe(1);
      expect(updated!.interval_days).toBe(1);
      expect(updated!.due_at).toBeGreaterThan(now);
      expect(updated!.last_reviewed).toBe(now);
    });

    it('persists the updated SRS state to the row', () => {
      const word = insertWord(db, { word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' });
      reviewWord(db, word.id, 'again', 1000);
      const row = getWordById(db, word.id);
      expect(row!.repetitions).toBe(0);
      expect(row!.ease_factor).toBeCloseTo(2.3, 5);
      expect(row!.last_reviewed).toBe(1000);
    });

    it('returns null for an unknown id', () => {
      expect(reviewWord(db, 'no-such-id', 'good', 1000)).toBeNull();
    });
  });

  describe('isLearned', () => {
    function withInterval(interval_days: number) {
      const w = insertWord(db, { word: 'x', session_date: '2026-06-12', session_topic: 't' });
      db.prepare('UPDATE vocabulary SET interval_days = ? WHERE id = ?').run(interval_days, w.id);
      return getWordById(db, w.id)!;
    }

    it('threshold is 21 days (Anki mature convention)', () => {
      expect(LEARNED_INTERVAL_DAYS).toBe(21);
    });

    it('a fresh word (interval 0) is not learned', () => {
      const w = insertWord(db, { word: 'x', session_date: '2026-06-12', session_topic: 't' });
      expect(isLearned(w)).toBe(false);
    });

    it('just below the threshold is not learned', () => {
      expect(isLearned(withInterval(20))).toBe(false);
    });

    it('at the threshold is learned', () => {
      expect(isLearned(withInterval(21))).toBe(true);
    });

    it('well past the threshold is learned', () => {
      expect(isLearned(withInterval(38))).toBe(true);
    });

    it('reflects review progression: good×4 → learned', () => {
      const w = insertWord(db, { word: 'x', session_date: '2026-06-12', session_topic: 't' });
      let now = 10_000;
      // Escala good/ease2.5: 1d → 6d → 15d → 38d
      for (let i = 0; i < 3; i++) {
        reviewWord(db, w.id, 'good', now);
        now += 100_000;
        expect(isLearned(getWordById(db, w.id)!)).toBe(false);
      }
      reviewWord(db, w.id, 'good', now);
      expect(isLearned(getWordById(db, w.id)!)).toBe(true);
    });
  });

  describe('updateWord', () => {
    const base = { session_date: '2026-06-12', session_topic: 'llm-hardware' };

    it('sets translation and context and returns the persisted word', () => {
      const w = insertWord(db, { word: 'Haus', ...base });
      const updated = updateWord(db, w.id, { translation: 'casa', context: 'Das Haus ist groß.' });
      expect(updated).not.toBeNull();
      expect(updated!.translation).toBe('casa');
      expect(updated!.context).toBe('Das Haus ist groß.');
      expect(getWordById(db, w.id)).toEqual(updated);
    });

    it('updates only the fields present in the patch', () => {
      const w = insertWord(db, { word: 'Haus', translation: 'casa', context: 'Das Haus.', ...base });
      const updated = updateWord(db, w.id, { context: 'Ein neues Haus.' });
      expect(updated!.word).toBe('Haus');
      expect(updated!.translation).toBe('casa');
      expect(updated!.context).toBe('Ein neues Haus.');
    });

    it('stores empty or whitespace-only text as null', () => {
      const w = insertWord(db, { word: 'Haus', translation: 'casa', context: 'Das Haus.', ...base });
      const updated = updateWord(db, w.id, { translation: '   ', context: '' });
      expect(updated!.translation).toBeNull();
      expect(updated!.context).toBeNull();
    });

    it('clears a field when given null', () => {
      const w = insertWord(db, { word: 'Haus', translation: 'casa', ...base });
      expect(updateWord(db, w.id, { translation: null })!.translation).toBeNull();
    });

    it('trims surrounding whitespace from word and translation', () => {
      const w = insertWord(db, { word: 'Haus', ...base });
      const updated = updateWord(db, w.id, { word: '  Hund  ', translation: '  perro ' });
      expect(updated!.word).toBe('Hund');
      expect(updated!.translation).toBe('perro');
    });

    it('rejects an empty word and leaves the row unchanged', () => {
      const w = insertWord(db, { word: 'Haus', ...base });
      expect(() => updateWord(db, w.id, { word: '   ' })).toThrow('word must not be empty');
      expect(getWordById(db, w.id)!.word).toBe('Haus');
    });

    it('returns null for an unknown id', () => {
      expect(updateWord(db, 'no-such-id', { translation: 'casa' })).toBeNull();
    });

    it('with an empty patch returns the current word unchanged', () => {
      const w = insertWord(db, { word: 'Haus', translation: 'casa', ...base });
      expect(updateWord(db, w.id, {})).toEqual(getWordById(db, w.id));
    });

    it('ignores keys outside the allowlist', () => {
      const w = insertWord(db, { word: 'Haus', ...base });
      const updated = updateWord(db, w.id, { translation: 'casa', id: 'hijacked' } as any);
      expect(updated!.id).toBe(w.id);
      expect(updated!.translation).toBe('casa');
    });

    it('does not touch the SRS state', () => {
      const w = insertWord(db, { word: 'Haus', ...base });
      reviewWord(db, w.id, 'good', 5000);
      const before = getWordById(db, w.id)!;
      const after = updateWord(db, w.id, { translation: 'casa' })!;
      expect(after.repetitions).toBe(before.repetitions);
      expect(after.interval_days).toBe(before.interval_days);
      expect(after.due_at).toBe(before.due_at);
      expect(after.last_reviewed).toBe(before.last_reviewed);
    });
  });

  describe('transactions (word write + activity log)', () => {
    it('insertWord rolls back both writes when recordActivity fails', () => {
      const spy = vi.spyOn(stats, 'recordActivity').mockImplementation(() => {
        throw new Error('boom');
      });
      try {
        expect(() =>
          insertWord(db, { word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' }),
        ).toThrow('boom');
      } finally {
        spy.mockRestore();
      }
      expect(getAllWords(db)).toHaveLength(0);
    });

    it('reviewWord rolls back the SRS update when recordActivity fails', () => {
      const word = insertWord(db, { word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' });
      const spy = vi.spyOn(stats, 'recordActivity').mockImplementation(() => {
        throw new Error('boom');
      });
      try {
        expect(() => reviewWord(db, word.id, 'good', 1000)).toThrow('boom');
      } finally {
        spy.mockRestore();
      }
      const row = getWordById(db, word.id)!;
      expect(row.repetitions).toBe(0);
      expect(row.interval_days).toBe(0);
      expect(row.due_at).toBeNull();
    });

    it('records activity exactly once per successful review', () => {
      const word = insertWord(db, { word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' });
      const spy = vi.spyOn(stats, 'recordActivity');
      reviewWord(db, word.id, 'good', 5000);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith(db, { kind: 'review', at: 5000 }, 'default');
      spy.mockRestore();
    });
  });
});
