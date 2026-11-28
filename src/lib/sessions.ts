import fs from 'node:fs';
import path from 'node:path';
import type { LastSessionJson, Session, AudioCues } from '../types/session';

const SESSION_REGEX = /^(\d{4}-\d{2}-\d{2})-(.+?)(?:-(es|en|de|research|part\d+))?(?:\.ogg|\.md)$/;
const LEGACY_AUDIO_REGEX = /-a\d+\.ogg$/;

// Formatos estrictos para los componentes del nombre de sidecar (defensa en profundidad
// contra path traversal: el nombre se construye por concatenación, así que cualquier
// '/', '..' o carácter fuera de rango se rechaza ANTES de tocar el filesystem).
export const SAFE_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
/**
 * Charset alineado con lo que scanSessions acepta (SESSION_REGEX usa `.+?`):
 * mayúsculas, underscore y umlauts son topics válidos del feed. Se siguen
 * rechazando `/`, `\`, `.` (y por tanto `..` y traversal) y cualquier char
 * raro; la verificación de contención (path.resolve vs outputDir) es la
 * segunda capa de defensa.
 */
export const SAFE_TOPIC_REGEX = /^[A-Za-z0-9ÄÖÜäöüß_-]{1,80}$/;
const SAFE_PART_REGEX = /^part\d{1,3}$/;

interface FileGroup {
  date: string;
  topic: string;
  es: string | null;
  en: string | null;
  de: string | null;
  research: string | null;
  audio: string[];
}

interface ScanCacheEntry {
  fingerprint: string;
  sessions: Session[];
}

// El feed se escanea en cada request SSR. La huella son solo metadatos (mtime +
// size) de cada archivo del directorio: detecta cualquier cambio (añadir,
// renombrar, editar) sin releer el contenido de los .md, que es la parte cara.
// Un test que reescriba un archivo preservando size y mtime podría ver un
// resultado stale — aceptable para un feed que solo cambia vía hermes.
const scanCache = new Map<string, ScanCacheEntry>();

function buildFingerprint(outputDir: string, files: string[]): string {
  return files
    .map((file) => {
      try {
        const stat = fs.statSync(path.join(outputDir, file));
        return `${file}:${stat.mtimeMs}:${stat.size}`;
      } catch {
        return `${file}:missing`;
      }
    })
    .sort()
    .join('|');
}

export function scanSessions(outputDir: string): Session[] {
  if (!fs.existsSync(outputDir)) return [];

  // Ignora subdirectorios (como `.users/` de feeds privados de otros usuarios) para que
  // sus escrituras no invaliden la huella ni contaminen la lista del propietario.
  const files = fs
    .readdirSync(outputDir, { withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => entry.name);
  const fingerprint = buildFingerprint(outputDir, files);

  const cached = scanCache.get(outputDir);
  if (cached && cached.fingerprint === fingerprint) return cached.sessions;

  const sessions = buildSessions(outputDir, files);
  scanCache.set(outputDir, { fingerprint, sessions });
  return sessions;
}

/** Agrupa y ordena los archivos del feed en sesiones (sin caché). */
function buildSessions(outputDir: string, files: string[]): Session[] {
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
      groups.set(key, { date, topic, es: null, en: null, de: null, research: null, audio: [] });
    }

    const group = groups.get(key)!;

    if (suffix === 'es' && file.endsWith('.md')) {
      group.es = file;
    } else if (suffix === 'en' && file.endsWith('.md')) {
      group.en = file;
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
    // Orden numérico de partes: `part10` debe ir después de `part2`
    // (el string sort pondría part1, part10, part2).
    group.audio.sort((a, b) => {
      const partNum = (f: string) => Number((f.match(/-part(\d+)\.ogg$/) ?? [])[1] ?? 0);
      return partNum(a) - partNum(b);
    });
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
  // Exact match on the reference file name: a prefix match would let `ai` claim `ai-ethics`.
  // `.last-session.json` comes from an external system, so text_files may be missing.
  // A session generated with English as base language declares its `-en.md` file.
  const isLast =
    lastSession?.date === group.date &&
    (lastSession?.text_files?.es === `${group.date}-${group.topic}-es.md` ||
      lastSession?.text_files?.en === `${group.date}-${group.topic}-en.md`);

  const fallbackDe = group.de?.replace(/\.md$/, '') ?? `${group.date}-${group.topic}`;

  const headingEs = group.es ? extractFirstHeading(path.join(outputDir, group.es)) : null;
  const headingEn = group.en ? extractFirstHeading(path.join(outputDir, group.en)) : null;
  const headingDe = group.de ? extractFirstHeading(path.join(outputDir, group.de)) : null;

  // titleEn solo existe si la sesión tiene texto inglés (o si .last-session.json lo declara).
  const titleEn = headingEn ?? (isLast ? (lastSession!.title_en ?? null) : null);
  const availableBaseLanguages = [
    ...(group.es ? (['es'] as const) : []),
    ...(group.en ? (['en'] as const) : []),
  ];

  return {
    date: group.date,
    topic: group.topic,
    // Compatibilidad: titleEs nunca queda vacío, aunque la sesión solo tenga inglés o alemán.
    titleEs: isLast
      ? lastSession!.title_es || headingEs || titleEn || headingDe || group.topic
      : (headingEs ?? titleEn ?? headingDe ?? group.topic),
    ...(titleEn ? { titleEn } : {}),
    titleDe: isLast ? lastSession!.title_de : (headingDe ?? fallbackDe),
    wordCount: isLast ? lastSession!.word_count : undefined,
    difficultyLevel: isLast ? lastSession!.difficulty_level : undefined,
    textFiles: { es: group.es, en: group.en, de: group.de },
    ...(availableBaseLanguages.length > 0 ? { availableBaseLanguages } : {}),
    researchFile: group.research,
    audioFiles: group.audio,
    outputDir,
  };
}

export interface SessionContent extends Session {
  contentEs: string | null;
  contentEn: string | null;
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
    contentEn: read(session.textFiles.en),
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
  // Defensa en profundidad: valida formato y contención ANTES de tocar el FS.
  // Devuelve null (mismo contrato que "sidecar inexistente") ante cualquier intento
  // de escape del directorio del feed.
  if (
    typeof date !== 'string' ||
    typeof topic !== 'string' ||
    typeof part !== 'string' ||
    !SAFE_DATE_REGEX.test(date) ||
    !SAFE_TOPIC_REGEX.test(topic) ||
    !SAFE_PART_REGEX.test(part)
  ) {
    return null;
  }

  const sidecar = path.join(outputDir, `${date}-${topic}-${part}.cues.json`);
  const resolved = path.resolve(sidecar);
  const root = path.resolve(outputDir);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    return null;
  }
  if (!fs.existsSync(sidecar)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(sidecar, 'utf-8')) as AudioCues;
    if (!Array.isArray(data.cues)) return null;
    return data;
  } catch {
    return null;
  }
}
