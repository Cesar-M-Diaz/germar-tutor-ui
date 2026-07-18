import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanSessions, loadSession, loadAudioCues } from '../../src/lib/sessions';

const FIXTURE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/output');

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
});
