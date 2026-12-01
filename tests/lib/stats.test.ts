import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Database as DatabaseType } from 'better-sqlite3';
import { openDatabase } from '../../src/lib/database';
import { recordActivity, getStats, localDay } from '../../src/lib/stats';
import { insertWord, reviewWord } from '../../src/lib/vocabulary';

describe('localDay', () => {
  it('formats an epoch ms as YYYY-MM-DD (local)', () => {
    // 2026-07-18T00:00:00 local -> '2026-07-18'
    const d = new Date(2026, 6, 18, 0, 0, 0);
    expect(localDay(d.getTime())).toBe('2026-07-18');
  });
});

describe('recordActivity + getStats', () => {
  let db: DatabaseType;

  beforeEach(() => {
    db = openDatabase(':memory:');
  });
  afterEach(() => {
    db.close();
  });

  it('aggregates multiple events on the same day into one row', () => {
    const now = Date.now();
    recordActivity(db, { kind: 'word', at: now });
    recordActivity(db, { kind: 'word', at: now + 1000 });
    recordActivity(db, { kind: 'review', at: now + 2000 });

    const stats = getStats(db, now);
    expect(stats.practicedToday).toBe(true);
    expect(stats.totalWords).toBe(0); // without inserting any real words
    expect(stats.totalReviews).toBe(1);
    const today = stats.last7Days.find((d) => d.day === localDay(now));
    expect(today?.words_added).toBe(2);
    expect(today?.reviews).toBe(1);
  });

  it('counts a 1-day streak after practicing today', () => {
    const now = Date.now();
    recordActivity(db, { kind: 'review', at: now });
    expect(getStats(db, now).streak).toBe(1);
  });

  it('keeps the streak alive from yesterday if today is empty', () => {
    const yesterday = Date.now() - 24 * 60 * 60 * 1000;
    recordActivity(db, { kind: 'word', at: yesterday });
    expect(getStats(db, Date.now()).streak).toBe(1);
  });

  it('breaks the streak when a full day is skipped', () => {
    const twoDaysAgo = Date.now() - 2 * 24 * 60 * 60 * 1000;
    recordActivity(db, { kind: 'word', at: twoDaysAgo });
    // No activity today or yesterday -> streak 0.
    expect(getStats(db, Date.now()).streak).toBe(0);
  });

  it('builds a 3-day streak across consecutive days', () => {
    const now = Date.now();
    recordActivity(db, { kind: 'review', at: now });
    recordActivity(db, { kind: 'review', at: now - 1 * 24 * 60 * 60 * 1000 });
    recordActivity(db, { kind: 'review', at: now - 2 * 24 * 60 * 60 * 1000 });
    expect(getStats(db, now).streak).toBe(3);
  });

  /** Consecutive local days backwards from today (calendar stepping, DST-safe). */
  function daysBack(now: Date, count: number): string[] {
    const days: string[] = [];
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    for (let i = 0; i < count; i++) {
      days.push(localDay(d.getTime()));
      d.setDate(d.getDate() - 1);
    }
    return days;
  }

  /** Records activity on specific local days (at local midnight). */
  function recordDays(days: string[]): void {
    for (const day of days) {
      recordActivity(db, { kind: 'review', at: new Date(day + 'T00:00:00').getTime() });
    }
  }

  it('reports a streak longer than the 7-day window (10 consecutive days)', () => {
    recordDays(daysBack(new Date(), 10));
    expect(getStats(db, Date.now()).streak).toBe(10);
  });

  it('keeps a long streak from yesterday when today is empty (9 of 10 days)', () => {
    const days = daysBack(new Date(), 10);
    recordDays(days.slice(1)); // excludes today: 9 consecutive days ending yesterday
    expect(getStats(db, Date.now()).streak).toBe(9);
  });

  it('stops a long history streak at the first gap', () => {
    const days = daysBack(new Date(), 10);
    recordDays([days[1], days[9]]); // yesterday and 9 days ago, with a gap in between
    expect(getStats(db, Date.now()).streak).toBe(1);
  });
});

describe('vocabulary integration logs activity', () => {
  let db: DatabaseType;

  beforeEach(() => {
    db = openDatabase(':memory:');
  });
  afterEach(() => {
    db.close();
  });

  it('insertWord increments words_added for today', () => {
    const word = insertWord(db, {
      word: 'Haus',
      session_date: '2026-06-12',
      session_topic: 'llm-hardware',
    });
    expect(word.id).toBeTruthy();
    const stats = getStats(db, Date.now());
    expect(stats.totalWords).toBe(1);
    const today = stats.last7Days.find((d) => d.day === localDay(Date.now()));
    expect(today?.words_added).toBe(1);
  });

  it('reviewWord increments reviews for today', () => {
    const word = insertWord(db, {
      word: 'Haus',
      session_date: '2026-06-12',
      session_topic: 'llm-hardware',
    });
    reviewWord(db, word.id, 'good', Date.now());
    const stats = getStats(db, Date.now());
    expect(stats.totalReviews).toBe(1);
    const today = stats.last7Days.find((d) => d.day === localDay(Date.now()));
    expect(today?.reviews).toBe(1);
  });
});
