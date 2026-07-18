import fs from 'node:fs';
import path from 'node:path';
import type { LastSessionJson, Session, AudioCues } from '../types/session';

const SESSION_REGEX = /^(\d{4}-\d{2}-\d{2})-(.+?)(?:-(es|de|research|part\d+))?(?:\.ogg|\.md)$/;
const LEGACY_AUDIO_REGEX = /-a\d+\.ogg$/;

interface FileGroup {
  date: string;
  topic: string;
  es: string | null;
  de: string | null;
  research: string | null;
  audio: string[];
}

export function scanSessions(outputDir: string): Session[] {
  if (!fs.existsSync(outputDir)) return [];

  const files = fs.readdirSync(outputDir);
  const groups = new Map<string, FileGroup>();
  const lastSession = loadLastSession(outputDir);

  for (const file of files) {
    if (file === '.last-session.json') continue;
    if (LEGACY_AUDIO_REGEX.test(file)) continue;

    const match = file.match(SESSION_REGEX);
    if (!match) continue;

    const [, date, topic, suffix] = match;
    const key = `${date}-${topic}`;

    if (!groups.has(key)) {
      groups.set(key, { date, topic, es: null, de: null, research: null, audio: [] });
    }

    const group = groups.get(key)!;

    if (suffix === 'es' && file.endsWith('.md')) {
      group.es = file;
    } else if (suffix === 'de' && file.endsWith('.md')) {
      group.de = file;
    } else if (suffix === 'research' && file.endsWith('.md')) {
      group.research = file;
    } else if (suffix?.startsWith('part') && file.endsWith('.ogg')) {
      group.audio.push(file);
    }
  }

  const sessions: Session[] = [];

  for (const group of groups.values()) {
    group.audio.sort();
    sessions.push(buildSession(group, lastSession, outputDir));
  }

  return sessions.sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return a.topic.localeCompare(b.topic);
  });
}

function loadLastSession(outputDir: string): LastSessionJson | null {
  const filePath = path.join(outputDir, '.last-session.json');
  if (!fs.existsSync(filePath)) return null;
  try {
    const data = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(data) as LastSessionJson;
  } catch {
    return null;
  }
}

function extractFirstHeading(filePath: string | null): string | null {
  if (!filePath) return null;
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    const match = content.match(/^#\s+(.+)$/m);
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

function buildSession(group: FileGroup, lastSession: LastSessionJson | null, outputDir: string): Session {
  const isLast = lastSession?.date === group.date && lastSession?.text_files.es?.startsWith(`${group.date}-${group.topic}`);

  const fallbackEs = group.es?.replace(/\.md$/, '') ?? `${group.date}-${group.topic}`;
  const fallbackDe = group.de?.replace(/\.md$/, '') ?? `${group.date}-${group.topic}`;

  const headingEs = group.es ? extractFirstHeading(path.join(outputDir, group.es)) : null;
  const headingDe = group.de ? extractFirstHeading(path.join(outputDir, group.de)) : null;

  return {
    date: group.date,
    topic: group.topic,
    titleEs: isLast ? lastSession!.title_es : (headingEs ?? fallbackEs),
    titleDe: isLast ? lastSession!.title_de : (headingDe ?? fallbackDe),
    wordCount: isLast ? lastSession!.word_count : undefined,
    difficultyLevel: isLast ? lastSession!.difficulty_level : undefined,
    textFiles: { es: group.es, de: group.de },
    researchFile: group.research,
    audioFiles: group.audio,
    outputDir,
  };
}

export interface SessionContent extends Session {
  contentEs: string | null;
  contentDe: string | null;
  contentResearch: string | null;
}

export function loadSession(outputDir: string, date: string, topic: string): SessionContent | null {
  const sessions = scanSessions(outputDir);
  const session = sessions.find((s) => s.date === date && s.topic === topic);
  if (!session) return null;

  const read = (file: string | null) => {
    if (!file) return null;
    const filePath = path.join(outputDir, file);
    if (!fs.existsSync(filePath)) return null;
    return fs.readFileSync(filePath, 'utf-8');
  };

  return {
    ...session,
    contentEs: read(session.textFiles.es),
    contentDe: read(session.textFiles.de),
    contentResearch: read(session.researchFile),
  };
}

/**
 * Carga el sidecar de cues (.cues.json) para una parte de audio.
 * Devuelve null si el sidecar no existe (audio sin alineación).
 */
export function loadAudioCues(
  outputDir: string,
  date: string,
  topic: string,
  part: string,
): AudioCues | null {
  // `part` llega como "part1", "part2"...; el sidecar sigue el mismo prefijo.
  const sidecar = path.join(outputDir, `${date}-${topic}-${part}.cues.json`);
  if (!fs.existsSync(sidecar)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(sidecar, 'utf-8')) as AudioCues;
    if (!Array.isArray(data.cues)) return null;
    return data;
  } catch {
    return null;
  }
}
