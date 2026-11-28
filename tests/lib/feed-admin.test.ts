import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeFeed, deleteFeedFiles, adminSections } from '../../src/lib/feedAdmin';

const FIXTURE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/output');

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-admin-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function write(name: string, content = 'x'): void {
  fs.writeFileSync(path.join(dir, name), content);
}

/**
 * Reproduces the 2026-09-14 incident: one good run plus two aborted attempts
 * that left a research-only file and a Spanish-only file behind, on top of the
 * junk hermes accumulates (backups, legacy parts, orphan cues).
 */
function seedIncidentFeed(): void {
  write('2026-09-14-inteligencia-artificial-es.md', '# Bueno');
  write('2026-09-14-inteligencia-artificial-de.md', '# Gut');
  write('2026-09-14-inteligencia-artificial-part1.ogg', 'audio');
  write('2026-09-14-inteligencia-artificial-part1.cues.json', '{"cues":[]}');
  write('2026-09-14-inteligencia-artificial-part1.ogg.bak', 'backup');
  write('2026-09-14-inteligencia-artificial-a1.ogg', 'legacy');

  write('2026-09-14-intelligenz-artificial-research.md', '# Recherche');
  write('2026-09-14-ki-es.md', '# Espanol');
  write('2026-09-14-ki-part1.cues.json', '{"cues":[]}');

  write('2026-09-09-solo-audio-part1.ogg', 'audio');
  write('2026-09-09-solo-audio-part2.ogg', 'audio');
  write('notas.txt', 'suelto');

  write(
    '.last-session.json',
    JSON.stringify({ date: '2026-09-14', text_files: { es: '2026-09-14-inteligencia-artificial-es.md' } }),
  );
}

function topicMap(report: ReturnType<typeof analyzeFeed>) {
  return new Map(report.incomplete.map((s) => [s.topic, s]));
}

describe('analyzeFeed', () => {
  it('flags the aborted runs of a date and points them at the good sibling', () => {
    seedIncidentFeed();
    const report = analyzeFeed(dir);
    const incomplete = topicMap(report);

    expect(incomplete.get('intelligenz-artificial')!.issues).toEqual(['no-text', 'no-audio']);
    expect(incomplete.get('ki')!.issues).toEqual(['missing-de', 'no-audio']);
    expect(incomplete.get('solo-audio')!.issues).toEqual(['no-text', 'audio-without-cues']);

    expect(incomplete.get('intelligenz-artificial')!.siblingTopic).toBe('inteligencia-artificial');
    expect(incomplete.get('ki')!.siblingTopic).toBe('inteligencia-artificial');
    // No complete session exists on that date, so nothing to point at.
    expect(incomplete.get('solo-audio')!.siblingTopic).toBeNull();
  });

  it('separates complete sessions from incomplete ones', () => {
    seedIncidentFeed();
    const report = analyzeFeed(dir);

    expect(report.complete.map((s) => s.topic)).toEqual(['inteligencia-artificial']);
    expect(report.totals.sessions).toBe(4);
    expect(report.totals.incomplete).toBe(3);
  });

  it('reports audio parts that have no cues sidecar', () => {
    write('2026-01-02-sin-cues-es.md');
    write('2026-01-02-sin-cues-de.md');
    write('2026-01-02-sin-cues-part1.ogg');
    write('2026-01-02-sin-cues-part1.cues.json', '{"cues":[]}');
    write('2026-01-02-sin-cues-part2.ogg');

    const report = analyzeFeed(dir);
    const session = topicMap(report).get('sin-cues')!;

    expect(session.issues).toEqual(['audio-without-cues']);
    expect(session.audioParts).toBe(2);
  });

  it('reports only the issues of an incomplete session, not the ones it satisfies', () => {
    write('2026-01-03-medio-es.md');
    write('2026-01-03-medio-part1.ogg');
    write('2026-01-03-medio-part1.cues.json', '{"cues":[]}');

    const report = analyzeFeed(dir);
    const session = topicMap(report).get('medio')!;

    expect(session.issues).toEqual(['missing-de']);
    expect(session.issues).not.toContain('no-text');
    expect(session.issues).not.toContain('no-audio');
    expect(session.issues).not.toContain('missing-es');
  });

  it('classifies backups, legacy parts, orphan cues and off-contract files as leftovers', () => {
    seedIncidentFeed();
    const report = analyzeFeed(dir);

    expect(report.leftovers.backups).toEqual(['2026-09-14-inteligencia-artificial-part1.ogg.bak']);
    expect(report.leftovers.legacy).toEqual(['2026-09-14-inteligencia-artificial-a1.ogg']);
    expect(report.leftovers.orphanCues).toEqual(['2026-09-14-ki-part1.cues.json']);
    expect(report.leftovers.unknown).toEqual(['notas.txt']);
    // `.last-session.json` is hermes metadata, never reported as junk.
    expect(report.leftovers.unknown).not.toContain('.last-session.json');
  });

  it('keeps backups and legacy parts out of the session file lists', () => {
    seedIncidentFeed();
    const report = analyzeFeed(dir);
    const good = report.complete[0];

    expect(good.files).toEqual([
      '2026-09-14-inteligencia-artificial-de.md',
      '2026-09-14-inteligencia-artificial-es.md',
      '2026-09-14-inteligencia-artificial-part1.cues.json',
      '2026-09-14-inteligencia-artificial-part1.ogg',
    ]);
  });

  it('reports bytes per leftover category', () => {
    write('2026-01-04-x-part1.ogg.bak', 'x'.repeat(2048));
    write('2026-01-04-y-a1.ogg', 'x'.repeat(1024));
    write('2026-01-04-z-part1.cues.json', 'x'.repeat(512));
    write('suelto.bin', 'x'.repeat(64));

    const report = analyzeFeed(dir);

    expect(report.leftoverBytes.backups).toBe(2048);
    expect(report.leftoverBytes.legacy).toBe(1024);
    expect(report.leftoverBytes.orphanCues).toBe(512);
    expect(report.leftoverBytes.unknown).toBe(64);
    expect(report.totals.leftoverBytes).toBe(2048 + 1024 + 512 + 64);
    expect(report.totals.leftoverFiles).toBe(4);
  });

  it('marks the session declared by hermes and no other', () => {
    seedIncidentFeed();
    const report = analyzeFeed(dir);

    expect(report.complete[0].declaredByHermes).toBe(true);
    expect(report.incomplete.every((s) => !s.declaredByHermes)).toBe(true);
  });

  it('does not mistake a topic prefix for the declared session', () => {
    // `politics` is a prefix of `politics-edge`: the match must be exact.
    write('2026-02-01-politics-edge-es.md');
    write('2026-02-01-politics-es.md');
    write('2026-02-01-politics-de.md');
    write('2026-02-01-politics-part1.ogg');
    write('2026-02-01-politics-part1.cues.json', '{"cues":[]}');
    write(
      '.last-session.json',
      JSON.stringify({ date: '2026-02-01', text_files: { es: '2026-02-01-politics-edge-es.md' } }),
    );

    const report = analyzeFeed(dir);

    expect(report.complete.map((s) => s.topic)).toEqual(['politics']);
    expect(report.complete[0].declaredByHermes).toBe(false);
  });

  it('returns an empty report when the feed directory does not exist', () => {
    const report = analyzeFeed(path.join(dir, 'no-existe'));

    expect(report.incomplete).toEqual([]);
    expect(report.complete).toEqual([]);
    expect(report.totals).toEqual({
      files: 0,
      bytes: 0,
      sessions: 0,
      incomplete: 0,
      leftoverFiles: 0,
      leftoverBytes: 0,
    });
  });

  it('agrees with the reader on the shared fixtures', () => {
    // scanSessions() builds exactly these three sessions from the fixtures.
    const report = analyzeFeed(FIXTURE_DIR);

    expect(report.complete).toEqual([]);
    expect(report.incomplete.map((s) => `${s.date}-${s.topic}`).sort()).toEqual([
      '2026-06-09-politics',
      '2026-06-09-politik',
      '2026-06-12-llm-hardware',
    ]);
    // The legacy `-a1.ogg` fixture never becomes a session.
    expect(report.incomplete.some((s) => s.topic.includes('a1'))).toBe(false);
    expect(report.leftovers.legacy).toEqual(['2026-05-26-politik-a1.ogg']);
  });
});

describe('adminSections', () => {
  it('always offers the session inventory, even on a fully clean feed', () => {
    // Regression: gating the inventory behind the "feed is clean" condition hid
    // every session right after an operator finished a cleanup.
    write('2026-01-01-solo-completa-es.md');
    write('2026-01-01-solo-completa-de.md');
    write('2026-01-01-solo-completa-part1.ogg');
    write('2026-01-01-solo-completa-part1.cues.json', '{"cues":[]}');

    const clean = analyzeFeed(dir);
    expect(clean.incomplete).toEqual([]);
    expect(clean.totals.leftoverFiles).toBe(0);
    expect(adminSections(clean)).toEqual({
      cleanBanner: true,
      incomplete: false,
      junk: false,
      inventory: true,
    });
  });

  it('shows the triage and junk blocks only when there is something in them', () => {
    seedIncidentFeed();
    const report = analyzeFeed(dir);

    expect(adminSections(report)).toEqual({
      cleanBanner: false,
      incomplete: true,
      junk: true,
      inventory: true,
    });
  });

  it('drops the clean banner as soon as one problem remains', () => {
    write('2026-01-05-huerfano-research.md');

    const report = analyzeFeed(dir);
    expect(adminSections(report).cleanBanner).toBe(false);
    expect(adminSections(report).incomplete).toBe(true);
  });
});

describe('deleteFeedFiles', () => {
  it('deletes the requested files and reports them', () => {
    write('2026-09-14-ki-es.md');
    write('2026-09-14-ki-part1.cues.json');

    const result = deleteFeedFiles(dir, ['2026-09-14-ki-es.md', '2026-09-14-ki-part1.cues.json']);

    expect(result.deleted).toEqual(['2026-09-14-ki-es.md', '2026-09-14-ki-part1.cues.json']);
    expect(result.skipped).toEqual([]);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('reports a file that is no longer there instead of failing', () => {
    write('a.md');

    const result = deleteFeedFiles(dir, ['a.md', 'fantasma.md']);

    expect(result.deleted).toEqual(['a.md']);
    expect(result.skipped).toEqual([{ file: 'fantasma.md', reason: 'not-found' }]);
  });

  it('refuses to delete hermes metadata', () => {
    write('.last-session.json', '{}');

    const result = deleteFeedFiles(dir, ['.last-session.json']);

    expect(result.deleted).toEqual([]);
    expect(result.skipped).toEqual([{ file: '.last-session.json', reason: 'protected' }]);
    expect(fs.existsSync(path.join(dir, '.last-session.json'))).toBe(true);
  });

  it('refuses names that try to escape the feed directory', () => {
    fs.mkdirSync(path.join(dir, 'sub'));
    write('sub/inner.md');
    write('outside.md');

    const result = deleteFeedFiles(dir, ['../outside.md', 'sub/inner.md', '/etc/passwd']);

    expect(result.deleted).toEqual([]);
    expect(result.skipped.map((s) => s.reason)).toEqual([
      'invalid-name',
      'invalid-name',
      'invalid-name',
    ]);
    // Nothing outside the feed directory was touched.
    expect(fs.existsSync(path.join(dir, 'outside.md'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'sub', 'inner.md'))).toBe(true);
  });

  it('refuses directories and symlinks', () => {
    fs.mkdirSync(path.join(dir, '2026-01-01-x-es.md'));
    write('real.md');
    let linked = true;
    try {
      fs.symlinkSync(path.join(dir, 'real.md'), path.join(dir, 'link.md'));
    } catch {
      linked = false;
    }

    const names = ['2026-01-01-x-es.md', ...(linked ? ['link.md'] : [])];
    const result = deleteFeedFiles(dir, names);

    expect(result.deleted).toEqual([]);
    expect(result.skipped[0]).toEqual({
      file: '2026-01-01-x-es.md',
      reason: 'not-a-regular-file',
    });
    if (linked) {
      expect(result.skipped[1]).toEqual({ file: 'link.md', reason: 'not-a-regular-file' });
      expect(fs.existsSync(path.join(dir, 'real.md'))).toBe(true);
    }
  });

  it('deletes a duplicated name only once', () => {
    write('dup.md');

    const result = deleteFeedFiles(dir, ['dup.md', 'dup.md']);

    expect(result.deleted).toEqual(['dup.md']);
    expect(result.skipped).toEqual([]);
  });

  it('reports every name as missing when the feed directory is gone', () => {
    const result = deleteFeedFiles(path.join(dir, 'no-existe'), ['a.md', 'b.md']);

    expect(result.deleted).toEqual([]);
    expect(result.skipped).toEqual([
      { file: 'a.md', reason: 'not-found' },
      { file: 'b.md', reason: 'not-found' },
    ]);
  });
});

describe('English reference text (-en.md)', () => {
  it('treats -en.md as a valid reference file, not a leftover', () => {
    write('2026-01-07-ingles-de.md', '# Deutsch');
    write('2026-01-07-ingles-en.md', '# English');
    write('2026-01-07-ingles-part1.ogg', 'audio');
    write('2026-01-07-ingles-part1.cues.json', '{"cues":[]}');

    const report = analyzeFeed(dir);

    expect(report.complete.map((s) => s.topic)).toEqual(['ingles']);
    expect(report.complete[0].issues).toEqual([]);
    expect(report.complete[0].files).toContain('2026-01-07-ingles-en.md');
    expect(report.leftovers.unknown).toEqual([]);
    expect(report.incomplete).toEqual([]);
  });

  it('accepts a session that has both reference languages', () => {
    write('2026-01-09-bilingue-es.md');
    write('2026-01-09-bilingue-en.md');
    write('2026-01-09-bilingue-de.md');
    write('2026-01-09-bilingue-part1.ogg');
    write('2026-01-09-bilingue-part1.cues.json', '{"cues":[]}');

    const report = analyzeFeed(dir);

    expect(report.complete).toHaveLength(1);
    expect(report.complete[0].files).toEqual([
      '2026-01-09-bilingue-de.md',
      '2026-01-09-bilingue-en.md',
      '2026-01-09-bilingue-es.md',
      '2026-01-09-bilingue-part1.cues.json',
      '2026-01-09-bilingue-part1.ogg',
    ]);
  });

  it('still flags a session that only has German as incomplete', () => {
    write('2026-01-10-solo-de.md');
    write('2026-01-10-solo-part1.ogg');
    write('2026-01-10-solo-part1.cues.json', '{"cues":[]}');

    const report = analyzeFeed(dir);

    expect(report.incomplete).toHaveLength(1);
    expect(report.incomplete[0].issues).toEqual(['missing-es']);
  });

  it('uses text_files.en to know which session hermes declared', () => {
    write('2026-01-11-english-en.md');
    write('2026-01-11-english-de.md');
    write('2026-01-11-english-part1.ogg');
    write('2026-01-11-english-part1.cues.json', '{"cues":[]}');
    write(
      '.last-session.json',
      JSON.stringify({
        date: '2026-01-11',
        text_files: { es: '2026-01-11-english-es.md', en: '2026-01-11-english-en.md' },
      }),
    );

    const report = analyzeFeed(dir);

    expect(report.complete[0].declaredByHermes).toBe(true);
  });

  it('keeps the Spanish declaration working when both keys exist', () => {
    write('2026-01-12-otra-es.md');
    write('2026-01-12-otra-en.md');
    write('2026-01-12-otra-de.md');
    write('2026-01-12-otra-part1.ogg');
    write('2026-01-12-otra-part1.cues.json', '{"cues":[]}');
    write(
      '.last-session.json',
      JSON.stringify({
        date: '2026-01-12',
        text_files: { es: '2026-01-12-otra-es.md', en: '2026-01-12-otra-en.md' },
      }),
    );

    const report = analyzeFeed(dir);

    expect(report.complete[0].declaredByHermes).toBe(true);
  });
});

