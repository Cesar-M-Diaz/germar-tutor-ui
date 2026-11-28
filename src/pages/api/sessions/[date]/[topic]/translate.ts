/**
 * Traducción bajo demanda de una sesión: POST /api/sessions/:date/:topic/translate
 *
 * Genera (y guarda en el feed del usuario) el texto de referencia en el idioma base
 * que falte: `<date>-<topic>-es.md` o `<date>-<topic>-en.md`, traducido del alemán.
 *
 * - Si el archivo ya existe, se devuelve su HTML al instante (cached: true), sin LLM.
 * - La ruta es estrictamente por usuario: feed propio (getUserOutputDir), modelo y API
 *   key del usuario, y cuota de disco para los que no son el propietario.
 * - Nunca se escribe fuera del directorio del feed y nunca se devuelven claves.
 */
import type { APIRoute } from 'astro';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { remark } from 'remark';
import remarkHtml from 'remark-html';
import remarkGfm from 'remark-gfm';
import { isRecord, jsonError, llmAbortSignal, methodNotAllowed } from '../../../../../lib/api';
import { isOwnerUser, requestUser } from '../../../../../lib/auth/user';
import { getMaxUserFeedBytes, getUserOutputDir } from '../../../../../lib/config';
import { getDb } from '../../../../../lib/database';
import { extractTitle } from '../../../../../lib/generator/feedFiles';
import { getGenerationSettings, MODEL_ID_MAX } from '../../../../../lib/generator/settings';
import { translateGermanToReference } from '../../../../../lib/generator/writer';
import { parseBaseLanguage, type BaseLanguage } from '../../../../../lib/preferences';
import { classifyProviderError, getModel, getProviderConfig } from '../../../../../lib/providers';
import { SAFE_DATE_REGEX, SAFE_TOPIC_REGEX, loadSession } from '../../../../../lib/sessions';

/** La traducción la genera un LLM: 60 s como el resto de llamadas de la app. */
const LLM_TIMEOUT_MS = 60_000;
const TEMP_PREFIX = '.tmp-translate-';

interface TranslateResponse {
  language: BaseLanguage;
  title: string;
  html: string;
  cached: boolean;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

async function renderMarkdown(markdown: string): Promise<string> {
  return String(await remark().use(remarkGfm).use(remarkHtml).process(markdown));
}

/** Tamaño total (bytes) de los archivos del feed de un usuario (no recursivo). */
function feedDiskUsageBytes(dir: string): number {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let total = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    try {
      total += fs.statSync(path.join(dir, entry.name)).size;
    } catch {
      // Archivo borrado entre readdir y stat.
    }
  }
  return total;
}

/** Cuota de disco del feed para usuarios no propietarios (0 = sin límite). */
function overDiskQuota(outputDir: string, userId: string): boolean {
  if (isOwnerUser(userId)) return false;
  const limitBytes = getMaxUserFeedBytes();
  if (limitBytes <= 0) return false;
  return feedDiskUsageBytes(outputDir) >= limitBytes;
}

function withTrailingNewline(text: string): string {
  return text.endsWith('\n') ? text : `${text}\n`;
}

/** Guarda la traducción de forma atómica: temporal nuevo y renombrado final. */
function writeTranslation(finalPath: string, outputDir: string, markdown: string): void {
  const tempPath = path.join(
    outputDir,
    `${TEMP_PREFIX}${randomUUID()}-${path.basename(finalPath)}`,
  );
  try {
    fs.writeFileSync(tempPath, withTrailingNewline(markdown), { encoding: 'utf-8', flag: 'wx' });
    fs.renameSync(tempPath, finalPath);
  } catch (err) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Mejor esfuerzo: el error original manda.
    }
    throw err;
  }
}

export const POST: APIRoute = async ({ request, params, locals }) => {
  const { userId } = requestUser(locals);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'Invalid JSON');
  }
  if (!isRecord(body)) return jsonError(400, 'Request body must be a JSON object');

  const targetLanguage = parseBaseLanguage(body.targetLanguage);
  if (!targetLanguage) return jsonError(400, "targetLanguage must be 'es' or 'en'");

  if (body.providerId !== undefined && (typeof body.providerId !== 'string' || body.providerId.trim() === '')) {
    return jsonError(400, 'providerId must be a non-empty string');
  }
  if (body.modelId !== undefined && (typeof body.modelId !== 'string' || body.modelId.trim() === '')) {
    return jsonError(400, 'modelId must be a non-empty string');
  }

  const date = params.date ?? '';
  const topic = params.topic ?? '';
  if (!SAFE_DATE_REGEX.test(date) || !SAFE_TOPIC_REGEX.test(topic)) {
    return jsonError(400, 'Invalid session date or topic');
  }

  const outputDir = getUserOutputDir(userId);
  const root = path.resolve(outputDir);
  const fileName = `${date}-${topic}-${targetLanguage}.md`;
  const finalPath = path.resolve(root, fileName);
  // Segunda capa contra traversal: el nombre construido debe quedar dentro del feed.
  if (finalPath !== root && !finalPath.startsWith(root + path.sep)) {
    return jsonError(400, 'Invalid session path');
  }

  const session = loadSession(outputDir, date, topic);
  if (!session || !session.textFiles.de || !session.contentDe) {
    return jsonError(404, `Session not found: ${date}/${topic}`);
  }

  // Caché: la traducción ya está en disco y no hace falta gastar en el LLM.
  if (fs.existsSync(finalPath)) {
    try {
      const cached = fs.readFileSync(finalPath, 'utf-8');
      const payload: TranslateResponse = {
        language: targetLanguage,
        title: extractTitle(cached, session.titleDe || topic),
        html: await renderMarkdown(cached),
        cached: true,
      };
      return json(payload);
    } catch (err) {
      // Archivo ilegible: se intenta regenerar en lugar de fallar.
      console.error('[session-translate] no se pudo leer la traducción guardada:', err);
    }
  }

  if (overDiskQuota(outputDir, userId)) {
    const limitMb = Math.round(getMaxUserFeedBytes() / (1024 * 1024));
    return jsonError(
      429,
      `Has alcanzado el límite de espacio de tu feed (${limitMb} MB). Elimina sesiones antiguas en /admin.`,
    );
  }

  const db = getDb();
  const settings = getGenerationSettings(db, userId);
  const providerId = typeof body.providerId === 'string' ? body.providerId.trim() : settings.providerId;
  const modelId = typeof body.modelId === 'string' ? body.modelId.trim() : settings.modelId;

  if (!getProviderConfig(providerId)) return jsonError(400, `Unknown provider: ${providerId}`);
  if (modelId.length > MODEL_ID_MAX) {
    return jsonError(400, `modelId must be at most ${MODEL_ID_MAX} characters`);
  }

  let model;
  try {
    // Aislamiento multi-usuario: modelo y credenciales del usuario que pide la traducción.
    model = getModel(providerId, modelId, { userId, sessionId: randomUUID() });
  } catch (err) {
    console.error('[session-translate] getModel error:', err);
    return jsonError(
      400,
      `No hay una API key configurada para ${providerId} (revísala en /settings).`,
    );
  }

  let translated: string;
  try {
    translated = await translateGermanToReference({
      model,
      germanMd: session.contentDe,
      targetLanguage,
      log: () => {},
      signal: llmAbortSignal(request, LLM_TIMEOUT_MS),
    });
  } catch (err) {
    console.error('[session-translate] translate error:', err);
    if (classifyProviderError(err) === 'rate_limit') {
      return jsonError(
        429,
        'El proveedor ha limitado las peticiones. Inténtalo de nuevo en unos minutos.',
      );
    }
    return jsonError(500, 'No se pudo traducir la sesión.');
  }

  try {
    writeTranslation(finalPath, outputDir, translated);
  } catch (err) {
    console.error('[session-translate] write error:', err);
    return jsonError(500, 'No se pudo guardar la traducción.');
  }

  const payload: TranslateResponse = {
    language: targetLanguage,
    title: extractTitle(translated, session.titleDe || topic),
    html: await renderMarkdown(translated),
    cached: false,
  };
  return json(payload);
};

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
