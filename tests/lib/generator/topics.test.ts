import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Database as DatabaseType } from 'better-sqlite3';
import { openDatabase } from '../../../src/lib/database';
import {
  createTopic,
  deleteTopic,
  getTopic,
  listTopics,
  MAX_TOPICS_PER_USER,
  SLUG_PATTERN,
  slugify,
  TopicLimitError,
  TopicValidationError,
  updateTopic,
} from '../../../src/lib/generator/topics';
import { createRun, listRuns } from '../../../src/lib/generator/runs';

let db: DatabaseType;

beforeEach(() => {
  db = openDatabase(':memory:');
});

afterEach(() => {
  db.close();
});

describe('slugify', () => {
  it.each([
    ['Inteligencia Artificial', 'inteligencia-artificial'],
    ['Ñandú & Café', 'nandu-cafe'],
    ['Größe', 'grosse'],
    ['Straße', 'strasse'],
    ['ÆØ Ålborg', 'aeo-alborg'],
    ['İstanbul', 'istanbul'],
    ['🎉 Fiesta 🎊', 'fiesta'],
    ['  Hola,   mundo!!  ', 'hola-mundo'],
    ['C++ & Rust', 'c-rust'],
    ['x'.repeat(59) + ' y', 'x'.repeat(59)],
  ])('slugifies %j to %j', (name, expected) => {
    expect(slugify(name)).toBe(expected);
  });

  it.each(['', '   ', '🎉🎉', '!!!', '日本語'])('falls back to "tema" for %j', (name) => {
    expect(slugify(name)).toBe('tema');
  });

  it('caps the slug at 60 characters and matches the feed charset', () => {
    const slug = slugify('a'.repeat(100));
    expect(slug).toBe('a'.repeat(60));
    expect(slug).toMatch(SLUG_PATTERN);
  });
});

describe('createTopic', () => {
  it('stores the topic with a slug, sorted days and defaults', () => {
    const topic = createTopic(db, { name: '  Inteligencia Artificial  ', days: [5, 1] });

    expect(topic).toMatchObject({
      name: 'Inteligencia Artificial',
      slug: 'inteligencia-artificial',
      instructions: '',
      days: [1, 5],
      enabled: true,
    });
    expect(topic.id).toBeTruthy();
    expect(getTopic(db, topic.id)).toEqual(topic);
  });

  it('accepts an empty days list (the topic runs only manually)', () => {
    expect(createTopic(db, { name: 'Solo manual', days: [] }).days).toEqual([]);
  });

  it('appends -2, -3 to colliding slugs', () => {
    const first = createTopic(db, { name: 'Historia', days: [1] });
    const second = createTopic(db, { name: 'Historia', days: [1] });
    const third = createTopic(db, { name: 'Historia', days: [1] });
    const numbered = createTopic(db, { name: 'Historia 2', days: [1] });

    expect([first.slug, second.slug, third.slug, numbered.slug]).toEqual([
      'historia',
      'historia-2',
      'historia-3',
      'historia-2-2',
    ]);
  });

  it('keeps colliding slugs within 60 characters', () => {
    const first = createTopic(db, { name: 'a'.repeat(80), days: [1] });
    const second = createTopic(db, { name: 'a'.repeat(80), days: [1] });

    expect(first.slug).toBe('a'.repeat(60));

    expect(second.slug).toBe(`${'a'.repeat(58)}-2`);
    expect(second.slug).toMatch(SLUG_PATTERN);
  });

  it('keeps the slug when the topic is renamed', () => {
    const topic = createTopic(db, { name: 'Historia', days: [1] });
    const renamed = updateTopic(db, topic.id, { name: 'Otra cosa' });

    expect(renamed?.name).toBe('Otra cosa');
    expect(renamed?.slug).toBe('historia');
  });

  it('accepts names of exactly 80 characters and instructions of exactly 2000', () => {
    const topic = createTopic(db, {
      name: 'n'.repeat(80),
      instructions: 'i'.repeat(2000),
      days: [],
    });
    expect(topic.name).toHaveLength(80);
    expect(topic.instructions).toHaveLength(2000);
  });

  it.each([
    [{ name: '', days: [] }, 'name'],
    [{ name: '   ', days: [] }, 'name'],
    [{ name: 'n'.repeat(81), days: [] }, 'name'],
    [{ name: 42, days: [] }, 'name'],
    [{ days: [] }, 'name'],
    [{ name: 'ok', days: [7] }, 'days'],
    [{ name: 'ok', days: [-1] }, 'days'],
    [{ name: 'ok', days: [1.5] }, 'days'],
    [{ name: 'ok', days: [1, 1] }, 'days'],
    [{ name: 'ok', days: 'mon' }, 'days'],
    [{ name: 'ok' }, 'days'],
    [{ name: 'ok', days: [], instructions: 'i'.repeat(2001) }, 'instructions'],
    [{ name: 'ok', days: [], instructions: 7 }, 'instructions'],
    [{ name: 'ok', days: [], enabled: 'yes' }, 'enabled'],
  ])('rejects %j with a field error on %s', (input, field) => {
    expect(() => createTopic(db, input)).toThrow(TopicValidationError);
    try {
      createTopic(db, input);
    } catch (err) {
      expect((err as TopicValidationError).field).toBe(field);
    }
    expect(listTopics(db)).toEqual([]);
  });
});

describe('listTopics / getTopic', () => {
  it('lists topics in creation order and maps enabled and days', () => {
    const a = createTopic(db, { name: 'Alfa', days: [3, 1], enabled: false });
    const b = createTopic(db, { name: 'Beta', days: [0] });

    const topics = listTopics(db);
    expect(topics.map((t) => t.id)).toEqual([a.id, b.id]);
    expect(topics[0]).toMatchObject({ enabled: false, days: [1, 3] });
    expect(topics[1]).toMatchObject({ enabled: true, days: [0] });
  });

  it('returns null for an unknown id', () => {
    expect(getTopic(db, 'missing')).toBeNull();
  });
});

describe('updateTopic', () => {
  it('updates only the given fields and bumps updated_at', async () => {
    const topic = createTopic(db, { name: 'Alfa', instructions: 'uno', days: [1] });
    await new Promise((resolve) => setTimeout(resolve, 2));

    const updated = updateTopic(db, topic.id, { instructions: '  dos  ', days: [6, 2], enabled: false });

    expect(updated).toMatchObject({
      name: 'Alfa',
      instructions: 'dos',
      days: [2, 6],
      enabled: false,
    });
    expect(updated!.updated_at).toBeGreaterThan(topic.updated_at);
    expect(getTopic(db, topic.id)).toEqual(updated);
  });

  it('returns the current topic unchanged for an empty patch', () => {
    const topic = createTopic(db, { name: 'Alfa', days: [1] });
    expect(updateTopic(db, topic.id, {})).toEqual(topic);
  });

  it('returns null for an unknown id', () => {
    expect(updateTopic(db, 'missing', { name: 'x' })).toBeNull();
  });

  it('rejects invalid values without writing anything', () => {
    const topic = createTopic(db, { name: 'Alfa', days: [1] });

    expect(() => updateTopic(db, topic.id, { name: 'Ok', days: [9] })).toThrow(TopicValidationError);
    expect(getTopic(db, topic.id)).toEqual(topic);
  });
});

describe('deleteTopic', () => {
  it('removes the topic and detaches its runs, keeping topic_name', () => {
    const topic = createTopic(db, { name: 'Historia', days: [1] });
    createRun(db, { topic, trigger: 'manual', sessionDate: '2026-06-15' });

    expect(deleteTopic(db, topic.id)).toBe(true);

    expect(getTopic(db, topic.id)).toBeNull();
    const [run] = listRuns(db);
    expect(run.topic_id).toBeNull();
    expect(run.topic_name).toBe('Historia');
  });

  it('returns false for an unknown id', () => {
    expect(deleteTopic(db, 'missing')).toBe(false);
  });
});

describe('the topic cap per user', () => {
  it('refuses the 21st topic of a user with TopicLimitError, and other users are not affected', () => {
    for (let n = 1; n <= MAX_TOPICS_PER_USER; n += 1) {
      createTopic(db, { name: `Tema ${n}`, days: [1] });
    }

    expect(() => createTopic(db, { name: 'Tema 21', days: [1] })).toThrow(TopicLimitError);
    expect(listTopics(db)).toHaveLength(MAX_TOPICS_PER_USER);
    expect(createTopic(db, { name: 'Tema 21', days: [1] }, 'alice@example.com').name).toBe('Tema 21');
  });
});
