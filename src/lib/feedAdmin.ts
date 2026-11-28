import fs from 'node:fs';
import path from 'node:path';
import type { LastSessionJson } from '../types/session';

/**
 * Feed janitor: detects aborted hermes runs and orphan artifacts in the feed
 * directory, and permanently deletes the exact files the operator selects.
 *
 * `src/lib/sessions.ts` intentionally ignores `.cues.json` sidecars, `.ogg.bak`
 * backups and legacy `-aN.ogg` parts; this module must classify *every* file,
 * because those ignored ones are precisely the clutter an operator wants to
 * reclaim. The grouping rules mirror the reader's so both agree on which
 * sessions exist.
 */

/** Metadata whose lifecycle belongs to hermes: deleting it only degrades titles. */
export const PROTECTED_FILES: ReadonlySet<string> = new Set(['.last-session.json']);

export type IssueCode =
  | 'no-text'
  | 'missing-es'
  | 'missing-de'
  | 'no-audio'
  | 'audio-without-cues';

export interface FeedSessionInfo {
  date: string;
  topic: string;
  /** Every file of the session; deleting the session removes exactly these. */
  files: string[];
  bytes: number;
  audioParts: number;
  issues: IssueCode[];
  /** Spanish + German text and at least one audio part. */
  complete: boolean;
  /** Topic of the complete session on the same date, when this one is incomplete. */
  siblingTopic: string | null;
  /** True when `.last-session.json` declares this session's Spanish file as the day's winner. */
  declaredByHermes: boolean;
}

export interface FeedLeftovers {
  /** `*.ogg.bak` backups written by the cues backfill. */
  backups: string[];
  /** Legacy `-aN.ogg` parts, ignored by the reader. */
  legacy: string[];
  /** `.cues.json` sidecars whose `.ogg` sibling is gone. */
  orphanCues: string[];
  /** Feed files that do not follow the `<date>-<topic>[-<suffix>].<ext>` contract. */
  unknown: string[];
}

export interface FeedReport {
  outputDir: string;
  incomplete: FeedSessionInfo[];
  complete: FeedSessionInfo[];
  leftovers: FeedLeftovers;
  /** Bytes per leftover category, keys aligned with `leftovers`. */
  leftoverBytes: Record<keyof FeedLeftovers, number>;
  totals: {
    files: number;
    bytes: number;
    sessions: number;
    incomplete: number;
    leftoverFiles: number;
    leftoverBytes: number;
  };
}

/**
 * Which blocks the admin page renders. Pure and separate from the component so
 * the invariant that matters — the session inventory is always available — is
 * covered by a test. It was once gated behind the "feed is clean" condition,
 * which hid every session right after a cleanup.
 */
export interface AdminSections {
  cleanBanner: boolean;
  incomplete: boolean;
  junk: boolean;
  /** Always true: the inventory is the only place to review any session. */
  inventory: boolean;
}

export function adminSections(report: FeedReport): AdminSections {
  return {
    cleanBanner: report.incomplete.length === 0 && report.totals.leftoverFiles === 0,
    incomplete: report.incomplete.length > 0,
    junk: report.totals.leftoverFiles > 0,
    inventory: true,
  };
}

export type DeleteSkipReason =
  | 'not-found'
  | 'protected'
  | 'invalid-name'
  | 'outside-feed'
  | 'not-a-regular-file'
  | 'delete-failed';

export interface DeleteResult {
  deleted: string[];
  skipped: { file: string; reason: DeleteSkipReason }[];
}

type FileKind = 'es' | 'en' | 'de' | 'research' | 'audio' | 'cues' | 'backup' | 'legacy' | 'other';

interface ClassifiedFile {
  name: string;
  kind: FileKind;
  date: string | null;
  topic: string | null;
  part: string | null;
}

interface SessionGroup {
  date: string;
  topic: string;
  text: { name: string; kind: 'es' | 'en' | 'de' | 'research' }[];
  audio: { name: string; part: string }[];
  cueFiles: string[];
  cueParts: Set<string>;
  other: string[];
}

const DATE_PREFIX_REGEX = /^(\d{4}-\d{2}-\d{2})-(.+)$/;

/**
 * Non-greedy topic capture, matching `SESSION_REGEX` in sessions.ts. Order
 * matters: `.ogg.bak` must be tested before `.ogg`, or a backup would be
 * classified as a playable audio part.
 */
const SUFFIX_PATTERNS: { kind: FileKind; regex: RegExp }[] = [
  { kind: 'backup', regex: /^(.*?)-part(\d+)\.ogg\.bak$/ },
  { kind: 'cues', regex: /^(.*?)-part(\d+)\.cues\.json$/ },
  { kind: 'audio', regex: /^(.*?)-part(\d+)\.ogg$/ },
  { kind: 'legacy', regex: /^(.*?)-a(\d+)\.ogg$/ },
  { kind: 'es', regex: /^(.*?)-es\.md$/ },
  // `-en.md` es un texto de referencia válido (idioma base inglés), no un resto.
  { kind: 'en', regex: /^(.*?)-en\.md$/ },
  { kind: 'de', regex: /^(.*?)-de\.md$/ },
  { kind: 'research', regex: /^(.*?)-research\.md$/ },
];

function classify(name: string): ClassifiedFile {
  const dateMatch = name.match(DATE_PREFIX_REGEX);
  if (!dateMatch) {
    return { name, kind: 'other', date: null, topic: null, part: null };
  }

  const [, date, rest] = dateMatch;
  for (const { kind, regex } of SUFFIX_PATTERNS) {
    const match = rest.match(regex);
    if (match) {
      return { name, kind, date, topic: match[1], part: match[2] ?? null };
    }
  }

  // Dated file without a recognized suffix (`<date>-<topic>.md`): keep it in the
  // group so it stays visible and deletable instead of silently ignored.
  const topic = rest.replace(/\.(md|ogg|json)$/, '');
  return { name, kind: 'other', date, topic: topic || null, part: null };
}

function loadLastSession(outputDir: string): LastSessionJson | null {
  try {
    const data = fs.readFileSync(path.join(outputDir, '.last-session.json'), 'utf-8');
    return JSON.parse(data) as LastSessionJson;
  } catch {
    return null;
  }
}

function sizeOf(outputDir: string, name: string): number {
  try {
    return fs.statSync(path.join(outputDir, name)).size;
  } catch {
    return 0;
  }
}

function sumSizes(outputDir: string, names: string[]): number {
  let total = 0;
  for (const name of names) total += sizeOf(outputDir, name);
  return total;
}

function issuesFor(group: SessionGroup): IssueCode[] {
  // El texto de referencia puede estar en español (`-es.md`) o en inglés (`-en.md`):
  // una sesión es completa con alemán + al menos uno de los dos (compatibilidad total
  // con las sesiones antiguas, que solo tienen `-es.md`).
  const hasReference = group.text.some((f) => f.kind === 'es' || f.kind === 'en');
  const hasDe = group.text.some((f) => f.kind === 'de');
  const issues: IssueCode[] = [];

  if (!hasReference && !hasDe) issues.push('no-text');
  else {
    if (!hasReference) issues.push('missing-es');
    if (!hasDe) issues.push('missing-de');
  }
  if (group.audio.length === 0) issues.push('no-audio');
  if (group.audio.some((a) => !group.cueParts.has(a.part))) issues.push('audio-without-cues');

  return issues;
}

function sessionFiles(group: SessionGroup): string[] {
  return [
    ...group.text.map((f) => f.name),
    ...group.other,
    ...group.audio.map((a) => a.name),
    ...group.cueFiles,
  ].sort();
}

/**
 * Scans the feed directory and reports incomplete sessions plus reclaimable
 * leftovers. Reads filenames and sizes only (no file contents), so it is cheap
 * enough to run on every request; deliberately uncached, unlike `scanSessions`.
 */
export function analyzeFeed(outputDir: string): FeedReport {
  let names: string[];
  try {
    // Subdirectorios (p. ej. `.users/` de feeds de otros usuarios) no son archivos del feed.
    names = fs
      .readdirSync(outputDir, { withFileTypes: true })
      .filter((entry) => !entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    names = [];
  }

  const groups = new Map<string, SessionGroup>();
  const leftovers: FeedLeftovers = { backups: [], legacy: [], orphanCues: [], unknown: [] };
  const present = new Set(names);
  const cueNames: string[] = [];

  for (const name of names) {
    if (PROTECTED_FILES.has(name)) continue;

    const file = classify(name);
    if (file.kind === 'backup') {
      leftovers.backups.push(name);
      continue;
    }
    if (file.kind === 'legacy') {
      leftovers.legacy.push(name);
      continue;
    }
    if (file.kind === 'cues') cueNames.push(name);
    if (file.date === null || file.topic === null) {
      leftovers.unknown.push(name);
      continue;
    }

    const key = `${file.date}-${file.topic}`;
    if (!groups.has(key)) {
      groups.set(key, {
        date: file.date,
        topic: file.topic,
        text: [],
        audio: [],
        cueFiles: [],
        cueParts: new Set(),
        other: [],
      });
    }
    const group = groups.get(key)!;

    if (file.kind === 'es' || file.kind === 'en' || file.kind === 'de' || file.kind === 'research') {
      group.text.push({ name, kind: file.kind });
    } else if (file.kind === 'audio') {
      group.audio.push({ name, part: file.part! });
    } else if (file.kind === 'cues') {
      group.cueFiles.push(name);
      group.cueParts.add(file.part!);
    } else {
      group.other.push(name);
    }
  }

  leftovers.backups.sort();
  leftovers.legacy.sort();
  leftovers.unknown.sort();

  // A cues sidecar is orphaned when its `.ogg` sibling is gone: the alignment
  // data is unusable and the reader will never request it.
  for (const cue of cueNames) {
    if (!present.has(cue.replace(/\.cues\.json$/, '.ogg'))) leftovers.orphanCues.push(cue);
  }
  leftovers.orphanCues.sort();

  const lastSession = loadLastSession(outputDir);

  const built: FeedSessionInfo[] = [];
  for (const group of groups.values()) {
    const issues = issuesFor(group);
    const files = sessionFiles(group);
    // Hermes declares the day's winner by naming its reference file (Spanish, or
    // English for sessions generated with base language 'en'); exact match avoids a
    // prefix collision such as `politics` vs `politics-edge`.
    const declaredByHermes = Boolean(
      (lastSession?.text_files?.es &&
        group.text.some((f) => f.kind === 'es' && f.name === lastSession.text_files.es)) ||
        (lastSession?.text_files?.en &&
          group.text.some((f) => f.kind === 'en' && f.name === lastSession.text_files.en)),
    );
    built.push({
      date: group.date,
      topic: group.topic,
      files,
      bytes: sumSizes(outputDir, files),
      audioParts: group.audio.length,
      issues,
      complete: issues.length === 0,
      siblingTopic: null,
      declaredByHermes,
    });
  }

  const byDateDesc = (a: FeedSessionInfo, b: FeedSessionInfo) =>
    a.date === b.date ? a.topic.localeCompare(b.topic) : b.date.localeCompare(a.date);

  const complete = built.filter((s) => s.complete).sort(byDateDesc);
  const incomplete = built.filter((s) => !s.complete).sort(byDateDesc);

  // Point every incomplete run at the good session of its date, so the operator
  // can tell debris apart from the run they actually studied.
  for (const session of incomplete) {
    session.siblingTopic = complete.find((c) => c.date === session.date)?.topic ?? null;
  }

  const leftoverFiles = [
    ...leftovers.backups,
    ...leftovers.legacy,
    ...leftovers.orphanCues,
    ...leftovers.unknown,
  ];
  const leftoverBytes = {
    backups: sumSizes(outputDir, leftovers.backups),
    legacy: sumSizes(outputDir, leftovers.legacy),
    orphanCues: sumSizes(outputDir, leftovers.orphanCues),
    unknown: sumSizes(outputDir, leftovers.unknown),
  };

  return {
    outputDir,
    incomplete,
    complete,
    leftovers,
    leftoverBytes,
    totals: {
      files: names.length,
      bytes: sumSizes(outputDir, names),
      sessions: built.length,
      incomplete: incomplete.length,
      leftoverFiles: leftoverFiles.length,
      leftoverBytes: sumSizes(outputDir, leftoverFiles),
    },
  };
}

/**
 * Permanently unlinks the given feed files. Callers pass names the UI already
 * displayed; every name is re-validated here (basename only, contained in the
 * feed directory, a regular non-symlink file that actually exists in the
 * current listing) so a crafted request cannot escape the feed directory.
 */
export function deleteFeedFiles(outputDir: string, names: string[]): DeleteResult {
  const result: DeleteResult = { deleted: [], skipped: [] };
  const root = path.resolve(outputDir);

  let present: Set<string>;
  try {
    present = new Set(fs.readdirSync(root));
  } catch {
    for (const name of unique(names)) result.skipped.push({ file: name, reason: 'not-found' });
    return result;
  }

  for (const name of unique(names)) {
    // Shape check first: it is the security property, and it needs no filesystem
    // access, so it also yields the accurate reason for traversal attempts.
    if (path.basename(name) !== name || name === '.' || name === '..') {
      result.skipped.push({ file: name, reason: 'invalid-name' });
      continue;
    }
    if (!present.has(name)) {
      result.skipped.push({ file: name, reason: 'not-found' });
      continue;
    }
    if (PROTECTED_FILES.has(name)) {
      result.skipped.push({ file: name, reason: 'protected' });
      continue;
    }

    const filePath = path.resolve(root, name);
    if (filePath !== root && !filePath.startsWith(root + path.sep)) {
      result.skipped.push({ file: name, reason: 'outside-feed' });
      continue;
    }

    // lstat, not stat: a symlink pointing elsewhere must never be followed.
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(filePath);
    } catch {
      result.skipped.push({ file: name, reason: 'not-found' });
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      result.skipped.push({ file: name, reason: 'not-a-regular-file' });
      continue;
    }

    try {
      fs.unlinkSync(filePath);
      result.deleted.push(name);
    } catch {
      result.skipped.push({ file: name, reason: 'delete-failed' });
    }
  }

  return result;
}

function unique(names: string[]): string[] {
  return [...new Set(names)];
}
