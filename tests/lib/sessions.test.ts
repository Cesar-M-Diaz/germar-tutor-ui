import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanSessions, loadSession, loadAudioCues } from '../../src/lib/sessions';

const FIXTURE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/output');

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

/** Creates an isolated temporary feed for cache tests (does not touch the fixtures). */
function makeTempFeed(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'germar-feed-'));
  tempDirs.push(dir);
  return dir;
}

describe('scanSessions', () => {
  it('returns sessions sorted by date descending', () => {
    const sessions = scanSessions(FIXTURE_DIR);
    expect(sessions).toHaveLength(3);
    expect(sessions[0].date).toBe('2026-06-12');
    expect(sessions[0].topic).toBe('llm-hardware');
    expect(sessions[1].date).toBe('2026-06-09');
    expect(sessions[1].topic).toBe('politics');
    expect(sessions[2].date).toBe('2026-06-09');
    expect(sessions[2].topic).toBe('politik');
  });

  it('ignores legacy audio files', () => {
    const sessions = scanSessions(FIXTURE_DIR);
    const legacySession = sessions.find((s) => s.date === '2026-05-26');
    expect(legacySession).toBeUndefined();
  });

  it('loads metadata from last-session.json', () => {
    const sessions = scanSessions(FIXTURE_DIR);
    const session = sessions.find((s) => s.date === '2026-06-12');
    expect(session?.titleEs).toBe('La Revolucion del Hardware Local para LLM');
    expect(session?.titleDe).toBe('Die Revolution der lokalen Hardware fuer KI-Modelle');
    expect(session?.wordCount).toBe(1095);
    expect(session?.audioFiles).toHaveLength(2);
  });

  it('keeps distinct topics as separate sessions', () => {
    const sessions = scanSessions(FIXTURE_DIR);
    const jun9 = sessions.filter((s) => s.date === '2026-06-09');
    expect(jun9).toHaveLength(2);
  });

  it('orders audio parts numerically (part10 after part2, not lexicographic)', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-parts-'));
    try {
      for (let i = 1; i <= 12; i++) {
        fs.writeFileSync(path.join(tmp, `2026-01-01-parts-part${i}.ogg`), '');
      }
      const sessions = scanSessions(tmp);
      const session = sessions.find((s) => s.topic === 'parts');
      expect(session).toBeDefined();
      const parts = session!.audioFiles.map((f) => Number(f.match(/part(\d+)/)?.[1]));
      expect(parts).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('scanSessions cache', () => {
  it('serves the cached result without re-reading files when unchanged', () => {
    const dir = makeTempFeed();
    fs.writeFileSync(path.join(dir, '2026-06-12-test-de.md'), '# Titel\n\nInhalt.');
    fs.writeFileSync(path.join(dir, '2026-06-12-test-es.md'), '# Titulo\n\nContenido.');

    const spy = vi.spyOn(fs, 'readFileSync');
    const first = scanSessions(dir);
    expect(first).toHaveLength(1);
    const firstReads = spy.mock.calls.length;
    expect(firstReads).toBeGreaterThan(0);

    const second = scanSessions(dir);
    expect(second).toHaveLength(1);
    // Cache hit: zero new file reads, only a stat of the directory.
    expect(spy.mock.calls.length).toBe(firstReads);
  });

  it('invalidates when a file is rewritten with a different size', () => {
    const dir = makeTempFeed();
    const deFile = path.join(dir, '2026-06-12-test-de.md');
    fs.writeFileSync(deFile, '# Old title\n\nBody.');
    fs.writeFileSync(path.join(dir, '2026-06-12-test-es.md'), '# Titulo\n\nContenido.');

    expect(scanSessions(dir)[0].titleDe).toBe('Old title');

    fs.writeFileSync(deFile, '# New title\n\nBody much longer than before.');
    expect(scanSessions(dir)[0].titleDe).toBe('New title');
  });

  it('picks up newly added files', () => {
    const dir = makeTempFeed();
    fs.writeFileSync(path.join(dir, '2026-06-12-test-de.md'), '# Titel\n\nInhalt.');
    expect(scanSessions(dir)).toHaveLength(1);

    fs.writeFileSync(path.join(dir, '2026-06-13-test2-de.md'), '# Titel 2\n\nInhalt 2.');
    expect(scanSessions(dir)).toHaveLength(2);
  });

  it('keeps separate cache entries per directory', () => {
    const dirA = makeTempFeed();
    const dirB = makeTempFeed();
    fs.writeFileSync(path.join(dirA, '2026-06-12-x-de.md'), '# A\n\nx');
    fs.writeFileSync(path.join(dirB, '2026-06-12-y-de.md'), '# B\n\nx');

    expect(scanSessions(dirA)[0].topic).toBe('x');
    expect(scanSessions(dirB)[0].topic).toBe('y');
    // A scan of A does not contaminate B.
    expect(scanSessions(dirB)[0].topic).toBe('y');
  });
});

describe('scanSessions last-session metadata', () => {
  it('applies last-session metadata only to the topic it points at', () => {
    const dir = makeTempFeed();
    fs.writeFileSync(path.join(dir, '2026-01-01-ai-es.md'), '# Titulo IA\n\nContenido.');
    fs.writeFileSync(path.join(dir, '2026-01-01-ai-de.md'), '# Titel KI\n\nInhalt.');
    fs.writeFileSync(path.join(dir, '2026-01-01-ai-ethics-es.md'), '# Titulo etica\n\nContenido.');
    fs.writeFileSync(path.join(dir, '2026-01-01-ai-ethics-de.md'), '# Titel Ethik\n\nInhalt.');
    fs.writeFileSync(
      path.join(dir, '.last-session.json'),
      JSON.stringify({
        date: '2026-01-01',
        title_es: 'Etica de la IA',
        title_de: 'KI-Ethik',
        word_count: 800,
        difficulty_level: 'B2',
        text_files: { es: '2026-01-01-ai-ethics-es.md', de: '2026-01-01-ai-ethics-de.md' },
      }),
    );

    const sessions = scanSessions(dir);
    const ethics = sessions.find((s) => s.topic === 'ai-ethics');
    const ai = sessions.find((s) => s.topic === 'ai');

    expect(ethics).toMatchObject({
      titleEs: 'Etica de la IA',
      titleDe: 'KI-Ethik',
      wordCount: 800,
      difficultyLevel: 'B2',
    });
    expect(ai).toMatchObject({ titleEs: 'Titulo IA', titleDe: 'Titel KI' });
    expect(ai?.wordCount).toBeUndefined();
    expect(ai?.difficultyLevel).toBeUndefined();
  });

  it('does not throw when .last-session.json has no text_files', () => {
    const dir = makeTempFeed();
    fs.writeFileSync(path.join(dir, '2026-01-01-ai-es.md'), '# Titulo IA\n\nContenido.');
    fs.writeFileSync(
      path.join(dir, '.last-session.json'),
      JSON.stringify({ date: '2026-01-01', title_es: 'Etica de la IA', title_de: 'KI-Ethik' }),
    );

    expect(() => scanSessions(dir)).not.toThrow();
    const sessions = scanSessions(dir);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].titleEs).toBe('Titulo IA');
  });
});

describe('loadSession', () => {
  it('returns null for missing session', () => {
    const session = loadSession(FIXTURE_DIR, '2026-01-01', 'missing');
    expect(session).toBeNull();
  });

  it('loads content for existing session', () => {
    const session = loadSession(FIXTURE_DIR, '2026-06-12', 'llm-hardware');
    expect(session).not.toBeNull();
    expect(session?.contentEs).toContain('La Revolucion del Hardware Local para LLM');
    expect(session?.contentDe).toContain('Die Revolution der lokalen Hardware fuer KI-Modelle');
    expect(session?.contentResearch).toContain('Research Log');
  });
});

describe('loadAudioCues', () => {
  it('returns cues when the sidecar exists', () => {
    const cues = loadAudioCues(FIXTURE_DIR, '2026-06-12', 'llm-hardware', 'part1');
    expect(cues).not.toBeNull();
    expect(cues!.voice).toBe('de-DE-KatjaNeural');
    expect(cues!.cues).toHaveLength(2);
    expect(cues!.cues[0]).toMatchObject({ offset: 0.1, duration: 3.4 });
    expect(cues!.cues[0].text).toContain('Rechenleistung');
  });

  it('returns null when the sidecar is absent', () => {
    const cues = loadAudioCues(FIXTURE_DIR, '2026-06-12', 'llm-hardware', 'part2');
    expect(cues).toBeNull();
  });

  it('returns null for path-traversal attempts (defense in depth)', () => {
    const cases: Array<[string, string, string]> = [
      ['../../etc', 'passwd', 'part1'],
      ['2026-06-12', '..', 'part1'],
      ['2026-06-12', 'llm-hardware', '../part1'],
      ['2026-06-12', 'llm-hardware', 'part1/../../x'],
      ['2026-06-12/../..', 'llm-hardware', 'part1'],
    ];
    for (const [date, topic, part] of cases) {
      expect(loadAudioCues(FIXTURE_DIR, date, topic, part)).toBeNull();
    }
  });

  it('returns null for values outside the safe format', () => {
    const cases: Array<[string, string, string]> = [
      ['2026/06/12', 'llm-hardware', 'part1'],
      ['12-06-2026', 'llm-hardware', 'part1'],
      ['2026-06-12', 'LLM_Hardware!', 'part1'],
      ['2026-06-12', 'llm.hardware', 'part1'],
      ['2026-06-12', 'llm-hardware', 'Part1'],
      ['2026-06-12', 'llm-hardware', 'part'],
      ['2026-06-12', 'llm-hardware', 'part1x'],
    ];
    for (const [date, topic, part] of cases) {
      expect(loadAudioCues(FIXTURE_DIR, date, topic, part)).toBeNull();
    }
  });

  it('still loads valid cues after the guard was added', () => {
    const cues = loadAudioCues(FIXTURE_DIR, '2026-06-12', 'llm-hardware', 'part1');
    expect(cues).not.toBeNull();
  });

  it('accepts topics with uppercase, underscore and umlauts (aligned with scanSessions)', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cues-charset-'));
    try {
      const sidecar = path.join(tmp, '2026-06-12-LLM_Hardware-part1.cues.json');
      fs.writeFileSync(sidecar, JSON.stringify({ voice: 'x', text: 't', cues: [] }));
      const cues = loadAudioCues(tmp, '2026-06-12', 'LLM_Hardware', 'part1');
      expect(cues).not.toBeNull();
      expect(cues!.voice).toBe('x');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('still rejects characters outside the safe charset', () => {
    const cases: Array<[string, string, string]> = [
      ['2026-06-12', 'LLM_Hardware!', 'part1'],
      ['2026-06-12', 'llm%hardware', 'part1'],
      ['2026-06-12', 'llm hardware', 'part1'],
    ];
    for (const [date, topic, part] of cases) {
      expect(loadAudioCues(FIXTURE_DIR, date, topic, part)).toBeNull();
    }
  });
});

describe('English sessions (-en.md)', () => {
  it('groups -en.md as the reference text and exposes it in textFiles and availableBaseLanguages', () => {
    const dir = makeTempFeed();
    fs.writeFileSync(path.join(dir, '2026-07-01-ai-en.md'), '# AI in Berlin\n\nBody.');
    fs.writeFileSync(path.join(dir, '2026-07-01-ai-de.md'), '# KI in Berlin\n\nInhalt.');

    const sessions = scanSessions(dir);
    expect(sessions).toHaveLength(1);
    const session = sessions[0];
    expect(session.textFiles).toEqual({
      es: null,
      en: '2026-07-01-ai-en.md',
      de: '2026-07-01-ai-de.md',
    });
    expect(session.availableBaseLanguages).toEqual(['en']);
    expect(session.titleEn).toBe('AI in Berlin');
    // titleEs is never left empty: it falls back to the English title.
    expect(session.titleEs).toBe('AI in Berlin');
  });

  it('lists both base languages when the session has -es.md and -en.md', () => {
    const dir = makeTempFeed();
    fs.writeFileSync(path.join(dir, '2026-07-02-doble-es.md'), '# Titulo ES\n\nx');
    fs.writeFileSync(path.join(dir, '2026-07-02-doble-en.md'), '# Title EN\n\nx');
    fs.writeFileSync(path.join(dir, '2026-07-02-doble-de.md'), '# Titel DE\n\nx');

    const [session] = scanSessions(dir);
    expect(session.availableBaseLanguages).toEqual(['es', 'en']);
    expect(session.textFiles).toEqual({
      es: '2026-07-02-doble-es.md',
      en: '2026-07-02-doble-en.md',
      de: '2026-07-02-doble-de.md',
    });
    expect(session.titleEs).toBe('Titulo ES');
    expect(session.titleEn).toBe('Title EN');
  });

  it('keeps existing Spanish-only sessions backward compatible', () => {
    const sessions = scanSessions(FIXTURE_DIR);
    expect(sessions).toHaveLength(3);
    for (const session of sessions) {
      expect(session.textFiles.en).toBeNull();
      expect(session.availableBaseLanguages).toEqual(['es']);
    }
    const llm = sessions.find((s) => s.topic === 'llm-hardware');
    expect(llm?.titleEn).toBeUndefined();
    expect(llm?.titleEs).toBe('La Revolucion del Hardware Local para LLM');
  });

  it('applies .last-session.json metadata declared through text_files.en', () => {
    const dir = makeTempFeed();
    // No "# " heading, so what is declared in .last-session.json takes precedence.
    fs.writeFileSync(path.join(dir, '2026-07-03-english-en.md'), 'Cuerpo sin titulo.');
    fs.writeFileSync(path.join(dir, '2026-07-03-english-de.md'), 'Text ohne Titel.');
    fs.writeFileSync(
      path.join(dir, '.last-session.json'),
      JSON.stringify({
        date: '2026-07-03',
        title_es: 'Titulo declarado',
        title_en: 'Declared English title',
        title_de: 'Deklarierter Titel',
        word_count: 640,
        difficulty_level: 'B1',
        text_files: { es: '2026-07-03-english-es.md', en: '2026-07-03-english-en.md', de: '2026-07-03-english-de.md' },
      }),
    );

    const [session] = scanSessions(dir);
    expect(session.titleEn).toBe('Declared English title');
    expect(session.titleEs).toBe('Titulo declarado');
    expect(session.wordCount).toBe(640);
    expect(session.difficultyLevel).toBe('B1');
  });

  it('loadSession exposes contentEn and leaves contentEs null for English-only sessions', () => {
    const dir = makeTempFeed();
    fs.writeFileSync(path.join(dir, '2026-07-04-solo-en.md'), '# Only English\n\nThe body.');
    fs.writeFileSync(path.join(dir, '2026-07-04-solo-de.md'), '# Nur Deutsch\n\nDer Text.');

    const session = loadSession(dir, '2026-07-04', 'solo');
    expect(session).not.toBeNull();
    expect(session?.contentEn).toContain('The body.');
    expect(session?.contentEs).toBeNull();
    expect(session?.contentDe).toContain('Der Text.');
  });
});

