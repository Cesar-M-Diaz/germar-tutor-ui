import type { Database as DatabaseType } from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import type { GenerationTopic, Weekday } from '../../types/generation';
import { DEFAULT_USER_ID } from '../auth/user';

/** Longitudes máximas (caracteres Unicode) del nombre y de las instrucciones. */
export const TOPIC_NAME_MAX = 80;
export const TOPIC_INSTRUCTIONS_MAX = 2000;

/** Charset que exige sessions.ts para los nombres de archivo del feed. */
export const SLUG_PATTERN = /^[a-z0-9-]{1,60}$/;
const SLUG_MAX = 60;
const SLUG_FALLBACK = 'tema';

/** Letras que NFKD no descompone a ASCII. */
const SLUG_LETTERS: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ł: 'l', đ: 'd' };

/** Error de validación de un campo del tema (la API responde 400 con `field`). */
export class TopicValidationError extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = 'TopicValidationError';
    this.field = field;
  }
}

/** Campos tal como llegan del cliente: no se confía en el tipo, se valida aquí. */
export interface TopicFields {
  name?: unknown;
  instructions?: unknown;
  days?: unknown;
  enabled?: unknown;
}

interface TopicRow {
  id: string;
  name: string;
  slug: string;
  instructions: string;
  days: string;
  enabled: number;
  created_at: number;
  updated_at: number;
}

/**
 * Slug para los archivos del feed: sin acentos, minúsculas, [a-z0-9-], máximo 60.
 * "Größe & Ñandú 🎉" → "grosse-nandu". Sin nada útil → "tema".
 */
export function slugify(name: string): string {
  const folded = name
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[ßæœøłđ]/g, (letter) => SLUG_LETTERS[letter] ?? '');
  const slug = folded
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/, '');
  return slug || SLUG_FALLBACK;
}

/** Primer slug libre para el usuario: `base`, luego `base-2`, `base-3`… recortando `base` a 60 chars. */
function uniqueSlug(db: DatabaseType, base: string, userId: string): string {
  const taken = db.prepare('SELECT 1 FROM generation_topics WHERE user_id = ? AND slug = ?');
  let candidate = base;
  for (let n = 2; taken.get(userId, candidate) !== undefined; n++) {
    const suffix = `-${n}`;
    candidate = `${base.slice(0, SLUG_MAX - suffix.length).replace(/-+$/, '')}${suffix}`;
  }
  return candidate;
}

function charCount(text: string): number {
  return Array.from(text).length;
}

function parseName(value: unknown): string {
  if (typeof value !== 'string') {
    throw new TopicValidationError('name', 'name must be a string');
  }
  const name = value.trim();
  const length = charCount(name);
  if (length < 1 || length > TOPIC_NAME_MAX) {
    throw new TopicValidationError('name', `name must be between 1 and ${TOPIC_NAME_MAX} characters`);
  }
  return name;
}

function parseInstructions(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value !== 'string') {
    throw new TopicValidationError('instructions', 'instructions must be a string');
  }
  const instructions = value.trim();
  if (charCount(instructions) > TOPIC_INSTRUCTIONS_MAX) {
    throw new TopicValidationError(
      'instructions',
      `instructions must be at most ${TOPIC_INSTRUCTIONS_MAX} characters`,
    );
  }
  return instructions;
}

/** Array de días únicos 0–6 (0 = domingo), ordenado. Vacío = el tema no se programa. */
export function parseDays(value: unknown): Weekday[] {
  if (!Array.isArray(value)) {
    throw new TopicValidationError('days', 'days must be an array of weekdays (0 = Sunday … 6 = Saturday)');
  }
  const seen = new Set<number>();
  for (const day of value as unknown[]) {
    if (typeof day !== 'number' || !Number.isInteger(day) || day < 0 || day > 6) {
      throw new TopicValidationError('days', 'days must only contain integers from 0 (Sunday) to 6 (Saturday)');
    }
    if (seen.has(day)) {
      throw new TopicValidationError('days', 'days must not repeat a weekday');
    }
    seen.add(day);
  }
  return [...seen].sort((a, b) => a - b) as Weekday[];
}

function parseEnabled(value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw new TopicValidationError('enabled', 'enabled must be a boolean');
  }
  return value;
}

/** Lectura tolerante de la columna JSON: un valor corrupto cuenta como sin días. */
function readDays(raw: string): Weekday[] {
  try {
    return parseDays(JSON.parse(raw));
  } catch {
    return [];
  }
}

function toTopic(row: TopicRow): GenerationTopic {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    instructions: row.instructions,
    days: readDays(row.days),
    enabled: row.enabled === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function listTopics(db: DatabaseType, userId: string = DEFAULT_USER_ID): GenerationTopic[] {
  const rows = db
    .prepare('SELECT * FROM generation_topics WHERE user_id = ? ORDER BY created_at ASC, rowid ASC')
    .all(userId) as TopicRow[];
  return rows.map(toTopic);
}

/** Usuarios que tienen al menos un tema habilitado (para el scheduler multi-usuario). */
export function listTopicUserIds(db: DatabaseType): string[] {
  const rows = db
    .prepare('SELECT DISTINCT user_id FROM generation_topics WHERE enabled = 1 ORDER BY user_id ASC')
    .all() as { user_id: string }[];
  return rows.map((row) => row.user_id);
}

export function getTopic(
  db: DatabaseType,
  id: string,
  userId: string = DEFAULT_USER_ID,
): GenerationTopic | null {
  const row = db
    .prepare('SELECT * FROM generation_topics WHERE id = ? AND user_id = ?')
    .get(id, userId) as TopicRow | undefined;
  return row ? toTopic(row) : null;
}

/**
 * Alta de un tema para el usuario. `name` y `days` son obligatorios; `instructions` vale '' y
 * `enabled` true si se omiten. El slug se fija aquí y no cambia al renombrar.
 * Lanza TopicValidationError si algún campo no es válido.
 */
export function createTopic(
  db: DatabaseType,
  input: TopicFields,
  userId: string = DEFAULT_USER_ID,
): GenerationTopic {
  const name = parseName(input.name);
  const instructions = parseInstructions(input.instructions);
  const days = parseDays(input.days);
  const enabled = input.enabled === undefined ? true : parseEnabled(input.enabled);
  const now = Date.now();
  const topic: GenerationTopic = {
    id: uuidv4(),
    name,
    slug: uniqueSlug(db, slugify(name), userId),
    instructions,
    days,
    enabled,
    created_at: now,
    updated_at: now,
  };

  db.prepare(`
    INSERT INTO generation_topics (id, user_id, name, slug, instructions, days, enabled, created_at, updated_at)
    VALUES (@id, @user_id, @name, @slug, @instructions, @days, @enabled, @created_at, @updated_at)
  `).run({
    id: topic.id,
    user_id: userId,
    name: topic.name,
    slug: topic.slug,
    instructions: topic.instructions,
    days: JSON.stringify(topic.days),
    enabled: topic.enabled ? 1 : 0,
    created_at: topic.created_at,
    updated_at: topic.updated_at,
  });

  return topic;
}

/**
 * Edita name / instructions / days / enabled (el resto de campos se ignora; el
 * slug es inmutable). Devuelve el tema actualizado o null si no existe para el usuario.
 */
export function updateTopic(
  db: DatabaseType,
  id: string,
  patch: TopicFields,
  userId: string = DEFAULT_USER_ID,
): GenerationTopic | null {
  const changes: Partial<Pick<GenerationTopic, 'name' | 'instructions' | 'days' | 'enabled'>> = {};
  if (patch.name !== undefined) changes.name = parseName(patch.name);
  if (patch.instructions !== undefined) changes.instructions = parseInstructions(patch.instructions);
  if (patch.days !== undefined) changes.days = parseDays(patch.days);
  if (patch.enabled !== undefined) changes.enabled = parseEnabled(patch.enabled);

  const current = getTopic(db, id, userId);
  if (!current) return null;
  if (Object.keys(changes).length === 0) return current;

  const next: GenerationTopic = { ...current, ...changes, updated_at: Date.now() };
  db.prepare(`
    UPDATE generation_topics
    SET name = ?, instructions = ?, days = ?, enabled = ?, updated_at = ?
    WHERE id = ? AND user_id = ?
  `).run(next.name, next.instructions, JSON.stringify(next.days), next.enabled ? 1 : 0, next.updated_at, id, userId);
  return next;
}

/**
 * Borra un tema del usuario. Sus runs conservan `topic_name` y pierden el vínculo
 * (`topic_id` = NULL). Devuelve false si no existía.
 */
export function deleteTopic(db: DatabaseType, id: string, userId: string = DEFAULT_USER_ID): boolean {
  return db.transaction((): boolean => {
    db.prepare('UPDATE generation_runs SET topic_id = NULL WHERE topic_id = ? AND user_id = ?').run(id, userId);
    return db.prepare('DELETE FROM generation_topics WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
  })();
}
