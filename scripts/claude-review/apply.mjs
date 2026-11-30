/**
 * Publishes the verdict of the Claude PR review (job `apply` of .github/workflows/claude-review.yml).
 *
 * This is the only code in the pipeline that writes to GitHub. It runs from the copy of main, with the
 * write token, after the read-only verify job. The verdict is trusted only for its shape (parseVerdict).
 * The state of the PR (open threads, head, base) is read from GitHub again, never taken from the verify
 * job. Every model text goes through sanitizeModelText before it is published.
 *
 * Writes, in order: replies and resolves, findings, summary comment, commit status. The label is removed
 * on every path. A failed reply, resolve or summary is logged; a failed status fails the run.
 */

import { pathToFileURL } from 'node:url';
import {
  FINDING_MARKER,
  LABEL,
  LIMITS,
  MAX_FINDINGS,
  SHA_RE,
  STATUS_CONTEXT,
  createContext,
  errorMessage,
  graphql,
  isOurOpenThread,
  isRecord,
  isStatus,
  requiredEnv,
  sanitizeModelText,
  scrub,
  send,
  summaryMarker,
} from './lib.mjs';

/**
 * @typedef {import('./lib.mjs').MainDeps} MainDeps
 * @typedef {import('./lib.mjs').Ctx} Ctx
 * @typedef {'fixed' | 'not_fixed' | 'obsolete' | 'dismissed'} ThreadStatus
 * @typedef {{ thread_id: string, status: ThreadStatus, note: string }} ThreadVerdict
 * @typedef {'high' | 'medium' | 'low'} Severity
 * @typedef {'bug' | 'security' | 'rules'} Category
 * @typedef {{ path: string, line: number, severity: Severity, category: Category, title: string, body: string, placeable: boolean }} Finding
 * @typedef {{ summary: string, threads: ThreadVerdict[], findings: Finding[], omitted: number }} Verdict
 * @typedef {{ databaseId: number, url: string | null, body?: string | null, author: { __typename?: string, login?: string } | null, originalCommit: { oid: string } | null }} ThreadComment
 * @typedef {{ id: string, isResolved: boolean, path: string, comments: { nodes: Array<ThreadComment | null> } }} ReviewThread
 * @typedef {{ resolved: number, obsolete: number, pending: number, needsHuman: number, unjudged: number, findings: number, omitted: number }} Counts
 * @typedef {{ path: string, url: string | null, note: string, reason?: string }} ThreadRow
 * @typedef {{ names: Set<string>, truncated: boolean }} ChangedNames
 */

/** GitHub accepts comments up to 65536 characters; the summary stays well under that. */
const MAX_COMMENT_CHARS = 60000;
/** A compare response lists at most this many files; a full list means the rest is unknown. */
const COMPARE_FILE_LIMIT = 300;
/** Pages of 100 review threads. The cap stops a misbehaving cursor; reaching it fails the run. */
const MAX_THREAD_PAGES = 50;
const LEFTOVER_CHARS = 1000;
const NO_VERDICT_NOTE = 'sin veredicto en esta review';
const FOOTER = '<sub>Cuando lo arregles, haz push y pon la etiqueta `claude-review`.</sub>';
const LEFTOVER_HEADING = '### Hallazgos que no se pudieron publicar en línea';
const THREAD_STATUSES = new Set(['fixed', 'not_fixed', 'obsolete', 'dismissed']);
const SEVERITIES = new Set(['high', 'medium', 'low']);
const CATEGORIES = new Set(['bug', 'security', 'rules']);
const VERIFY_RESULTS = new Set(['success', 'failure', 'cancelled']);
const SEVERITY_EMOJI = new Map([
  ['high', '🔴'],
  ['medium', '🟠'],
  ['low', '🟡'],
]);
const CATEGORY_LABEL = new Map([
  ['bug', 'Bug'],
  ['security', 'Seguridad'],
  ['rules', 'Reglas'],
]);
const HUNK_RE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const RUN_ID_RE = /^[1-9][0-9]*$/;
const URL_RE = /^https:\/\/[^\s()<>]+$/;
// eslint-disable-next-line no-control-regex
const UNSAFE_PATH_RE = /[\u0000-\u001F\u007F‪-‮⁦-⁩]/;

/** Reply texts per kind. `unverified` and `unverifiable` are "fixed" claims the file history does not back. */
const REPLY_TEXT = new Map([
  ['fixed', { head: '✅ **Resuelto**', footer: '' }],
  ['obsolete', { head: '🗑️ **Ya no aplica**', footer: '' }],
  [
    'unverified',
    {
      head: '🤔 **Claude cree que está resuelto, pero el archivo no cambió desde el comentario**',
      footer: 'Compruébalo y resuelve el hilo tú si estás de acuerdo.',
    },
  ],
  [
    'unverifiable',
    {
      head: '🤔 **Claude cree que está resuelto, pero no se pudo comprobar que el archivo cambiara**',
      footer: 'Compruébalo y resuelve el hilo tú si estás de acuerdo.',
    },
  ],
  ['not_fixed', { head: '❌ **Sigue pendiente**', footer: '' }],
  ['dismissed', { head: '🙆 **Claude coincide en descartarlo**', footer: 'Si estás de acuerdo, resuelve el hilo tú.' }],
]);

const STATE_QUERY = `
query ($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      baseRefOid
      headRefOid
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          isResolved
          path
          comments(first: 1) {
            nodes { databaseId author { __typename login } body url originalCommit { oid } }
          }
        }
      }
    }
  }
}`;

const RESOLVE_MUTATION = `
mutation ($threadId: ID!) {
  resolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } }
}`;

/**
 * Entry point. Every failure ends with exit code 1, and the label is removed on every path. A run that
 * fails after the commit was identified also sets the commit status to error, so the gate never stays
 * pending.
 * @param {MainDeps} [deps]
 * @returns {Promise<void>}
 */
export async function main(deps = {}) {
  let ctx;
  try {
    ctx = createContext(deps);
  } catch (err) {
    console.error(scrub(errorMessage(err), tokenOf(deps.env ?? process.env)));
    process.exitCode = 1;
    return;
  }
  /** @type {string | null} */
  let sha = null;
  try {
    sha = readReviewedSha(ctx.env);
    await review(ctx, sha);
  } catch (err) {
    console.error(scrub(errorMessage(err), ctx.token));
    process.exitCode = 1;
    if (sha !== null) {
      try {
        await failReview(ctx, sha, 'error interno: mira el log del run');
      } catch (again) {
        logFailure(ctx, 'tampoco se pudo avisar del fallo', again);
      }
    }
  } finally {
    await removeLabel(ctx);
  }
}

/**
 * Parses and validates the model's verdict. Null when it is not JSON or lacks the verdict shape. Every
 * text is sanitized. A finding without a title is dropped; one with an unsafe path or line is kept as
 * not placeable (summary only), so a real problem with a bad location still blocks. The first
 * MAX_FINDINGS findings are kept and the rest are counted in `omitted`.
 * @param {unknown} text
 * @returns {Verdict | null}
 */
export function parseVerdict(text) {
  if (typeof text !== 'string') return null;
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    !isRecord(json) ||
    typeof json.summary !== 'string' ||
    !Array.isArray(json.threads) ||
    !Array.isArray(json.findings)
  ) {
    return null;
  }

  /** @type {ThreadVerdict[]} */
  const threads = [];
  const seen = new Set();
  for (const entry of json.threads) {
    if (!isRecord(entry) || typeof entry.thread_id !== 'string' || !THREAD_STATUSES.has(entry.status)) continue;
    if (seen.has(entry.thread_id)) continue;
    seen.add(entry.thread_id);
    threads.push({
      thread_id: entry.thread_id,
      status: entry.status,
      note: sanitizeModelText(entry.note, LIMITS.note),
    });
  }

  /** @type {Finding[]} */
  const valid = [];
  for (const entry of json.findings) {
    if (!isRecord(entry)) continue;
    const title = collapse(sanitizeModelText(entry.title, LIMITS.title));
    if (title === '') continue;
    const placeable = isSafePath(entry.path) && isLine(entry.line);
    valid.push({
      path: placeable
        ? entry.path
        : collapse(sanitizeModelText(typeof entry.path === 'string' ? entry.path : '', 300)) || '(sin ruta)',
      line: isLine(entry.line) ? entry.line : 0,
      placeable,
      severity: SEVERITIES.has(entry.severity) ? entry.severity : 'medium',
      category: CATEGORIES.has(entry.category) ? entry.category : 'bug',
      title,
      body: sanitizeModelText(entry.body, LIMITS.body),
    });
  }
  const findings = valid.slice(0, MAX_FINDINGS);
  return {
    summary: sanitizeModelText(json.summary, LIMITS.summary),
    threads,
    findings,
    omitted: valid.length - findings.length,
  };
}

/**
 * Lines of the new side of a unified diff that a review comment can point at: added (`+`) and context
 * (` `) lines inside a hunk. Deleted lines and the "\ No newline at end of file" marker are not counted.
 * @param {string | null | undefined} patch
 * @returns {Set<number>}
 */
export function commentableLines(patch) {
  /** @type {Set<number>} */
  const lines = new Set();
  if (typeof patch !== 'string' || patch === '') return lines;
  /** @type {number | null} the new-side line of the next line of the hunk, null outside a hunk */
  let next = null;
  for (const text of patch.split('\n')) {
    if (text.startsWith('@@')) {
      const header = HUNK_RE.exec(text);
      next = header === null ? null : Number(header[1]);
      continue;
    }
    if (next === null) continue;
    const mark = text.charAt(0);
    if (mark === '+' || mark === ' ') {
      lines.add(next);
      next += 1;
    }
  }
  return lines;
}

/**
 * The text of an inline or file-level finding. It starts with FINDING_MARKER, which is how collect
 * recognises the thread later.
 * @param {Finding} finding
 * @returns {string}
 */
export function findingBody(finding) {
  const severity = SEVERITIES.has(finding.severity) ? finding.severity : 'medium';
  const category = CATEGORIES.has(finding.category) ? finding.category : 'bug';
  const title = collapse(sanitizeModelText(finding.title, LIMITS.title));
  const head = `${FINDING_MARKER}\n**${SEVERITY_EMOJI.get(severity)} ${severity.toUpperCase()} · ${CATEGORY_LABEL.get(category)} · ${title}**`;
  const body = sanitizeModelText(finding.body, LIMITS.body);
  return body === '' ? head : `${head}\n\n${body}`;
}

/**
 * The reply posted to a judged thread.
 * @param {'fixed' | 'obsolete' | 'unverified' | 'unverifiable' | 'not_fixed' | 'dismissed'} kind
 * @param {string} note
 * @returns {string}
 */
export function replyBody(kind, note) {
  const entry = REPLY_TEXT.get(kind);
  if (entry === undefined) throw new Error(`replyBody: tipo de respuesta desconocido: ${String(kind)}`);
  const text = sanitizeModelText(note, LIMITS.note);
  const head = text === '' ? entry.head : `${entry.head} · ${text}`;
  return entry.footer === '' ? head : `${head}\n\n${entry.footer}`;
}

/**
 * The commit status for the counts. Blocking items are pending threads, threads without a verdict,
 * new findings and omitted findings. Threads for humans never block: the ruleset already does.
 * @param {Counts | Pick<Counts, 'pending' | 'unjudged' | 'findings' | 'omitted'>} counts
 * @returns {{ state: 'success' | 'failure', description: string }}
 */
export function statusFor(counts) {
  const blocking = blockingOf(counts);
  if (blocking === 0) return { state: 'success', description: 'Revisado: sin hallazgos pendientes' };
  return {
    state: 'failure',
    description: `${blocking} ${plural(blocking, 'pendiente', 'pendientes')}: arregla, haz push y pon la etiqueta claude-review`,
  };
}

/**
 * The summary comment. Its first line is the marker of the reviewed commit; collect reads it.
 * @param {{
 *   reviewedSha: string,
 *   headSha?: string,
 *   summary: string,
 *   counts: Counts,
 *   pending: ThreadRow[],
 *   needsHuman: ThreadRow[],
 *   leftover: Finding[],
 * }} input
 * @returns {string}
 */
export function buildSummary(input) {
  const { reviewedSha, headSha, counts, pending, needsHuman, leftover } = input;
  const summary = sanitizeModelText(input.summary, LIMITS.summary);
  const blocking = blockingOf(counts);
  const lines = [
    summaryMarker(reviewedSha),
    `## 🤖 Review de Claude · ${codeSpan(reviewedSha.slice(0, 7))}`,
    '',
    blocking === 0
      ? '✅ **Listo**: no quedan hallazgos pendientes.'
      : `❌ **${blocking} ${plural(blocking, 'pendiente', 'pendientes')}**: arréglalos, haz push y pon la etiqueta \`claude-review\`.`,
  ];
  if (headSha && headSha !== reviewedSha) {
    lines.push(
      '',
      `⚠️ Se han subido commits después de esta review (${codeSpan(headSha.slice(0, 7))}). Pon la etiqueta \`claude-review\` otra vez para revisarlos.`,
    );
  }
  lines.push(
    '',
    `- Resueltos: ${counts.resolved}`,
    `- Ya no aplican: ${counts.obsolete}`,
    `- Siguen pendientes: ${counts.pending}`,
    `- Para que los resuelvas tú: ${counts.needsHuman}`,
    `- Sin veredicto: ${counts.unjudged}`,
    `- Hallazgos nuevos: ${counts.findings}${
      counts.omitted > 0 ? ` (${counts.omitted} más no se publicaron: máximo ${MAX_FINDINGS} por review)` : ''
    }`,
  );
  if (summary !== '') lines.push('', summary);
  if (pending.length > 0) {
    lines.push('', '### Siguen pendientes', '', ...pending.map((row) => withNote(`- ${threadLink(row)}`, row.note)));
  }
  if (needsHuman.length > 0) {
    lines.push(
      '',
      '### Para que los resuelvas tú',
      '',
      ...needsHuman.map((row) => withNote(`- ${threadLink(row)} — ${row.reason ?? ''}`, row.note)),
    );
  }
  if (leftover.length > 0) {
    lines.push('', LEFTOVER_HEADING, '', ...leftover.map(leftoverLine));
  }
  lines.push('', FOOTER);
  const text = lines.join('\n');
  return text.length <= MAX_COMMENT_CHARS ? text : `${text.slice(0, MAX_COMMENT_CHARS - 80)}\n\n… (resumen recortado)`;
}

/**
 * Reads the PR state from GitHub, not from the verify job.
 * @param {Ctx} ctx
 */
async function fetchPullState(ctx) {
  /** @type {ReviewThread[]} */
  const threads = [];
  let after = null;
  for (let page = 0; ; page += 1) {
    if (page === MAX_THREAD_PAGES) {
      throw new Error(`el PR tiene más de ${MAX_THREAD_PAGES * 100} hilos de revisión`);
    }
    const data = await graphql(ctx, STATE_QUERY, { owner: ctx.owner, name: ctx.repo, number: ctx.number, after });
    const pr = data?.repository?.pullRequest;
    if (!isRecord(pr)) throw new Error(`no se encuentra el PR #${ctx.number}`);
    const connection = isRecord(pr.reviewThreads) ? pr.reviewThreads : {};
    const nodes = Array.isArray(connection.nodes) ? connection.nodes : [];
    threads.push(...nodes.filter(isRecord));
    const next = connection.pageInfo;
    if (next?.hasNextPage !== true) {
      return { baseRefOid: pr.baseRefOid, headRefOid: pr.headRefOid, threads };
    }
    if (typeof next.endCursor !== 'string' || next.endCursor === after) {
      throw new Error('paginación de hilos sin cursor válido');
    }
    after = next.endCursor;
  }
}

/**
 * The whole run after the environment is read. Throws on anything unexpected; main turns that into the
 * error status.
 * @param {Ctx} ctx
 * @param {string} sha the reviewed commit, validated
 */
async function review(ctx, sha) {
  const verify = (ctx.env.VERIFY_RESULT ?? '').trim();
  const verdict = readVerdict(ctx.env);
  if (verify !== 'success' || verdict === null) {
    const reason =
      verify !== 'success' ? `VERIFY_RESULT=${VERIFY_RESULTS.has(verify) ? verify : 'desconocido'}` : 'veredicto inválido';
    await failReview(ctx, sha, reason);
    return;
  }

  const pull = await fetchPullState(ctx);
  const open = pull.threads.filter(isOurOpenThread);
  const openIds = new Set(open.map((thread) => thread.id));
  const ignored = verdict.threads.filter((entry) => !openIds.has(entry.thread_id));
  if (ignored.length > 0) {
    const ids = ignored.slice(0, 5).map((entry) => sanitizeModelText(entry.thread_id, 100));
    ctx.log(
      `ignoro ${ignored.length} veredicto(s) de hilos que no están abiertos o no son de la review: ${ids.join(', ')}`,
    );
  }
  const verdicts = new Map(verdict.threads.map((entry) => [entry.thread_id, entry]));

  const judged = await judgeThreads(ctx, sha, open, verdicts);
  const leftover = await publishFindings(ctx, sha, pull.baseRefOid, verdict.findings);

  /** @type {Counts} */
  const counts = { ...judged.tally, findings: verdict.findings.length, omitted: verdict.omitted };
  const runUrl = runUrlOf(ctx);
  const summaryUrl = await postSummary(ctx, {
    reviewedSha: sha,
    headSha: pull.headRefOid,
    summary: verdict.summary,
    counts,
    pending: judged.pending,
    needsHuman: judged.needsHuman,
    leftover,
  });
  const { state, description } = statusFor(counts);
  await postStatus(ctx, sha, state, description, summaryUrl ?? runUrl);

  ctx.log(
    `claude-review: ${state} · resueltos=${counts.resolved} ya-no-aplican=${counts.obsolete} ` +
      `pendientes=${counts.pending} para-humano=${counts.needsHuman} sin-veredicto=${counts.unjudged} ` +
      `hallazgos=${counts.findings} omitidos=${counts.omitted} sin-linea=${leftover.length}`,
  );
}

/**
 * Replies to and, when the change is verified, resolves each open thread of ours.
 * @param {Ctx} ctx
 * @param {string} sha
 * @param {ReviewThread[]} threads open threads started by our bot
 * @param {Map<string, ThreadVerdict>} verdicts
 */
async function judgeThreads(ctx, sha, threads, verdicts) {
  /** @type {Counts} */
  const tally = { resolved: 0, obsolete: 0, pending: 0, needsHuman: 0, unjudged: 0, findings: 0, omitted: 0 };
  /** @type {ThreadRow[]} */
  const pending = [];
  /** @type {ThreadRow[]} */
  const needsHuman = [];
  /** @type {Map<string, ChangedNames | null>} */
  const cache = new Map();

  for (const thread of threads) {
    const first = /** @type {ThreadComment} */ (thread.comments.nodes[0]);
    const base = { path: thread.path, url: first.url ?? null };
    const verdict = verdicts.get(thread.id);
    if (verdict === undefined) {
      tally.unjudged += 1;
      pending.push({ ...base, note: NO_VERDICT_NOTE });
      continue;
    }
    const note = sanitizeModelText(verdict.note, LIMITS.note);

    if (verdict.status === 'not_fixed') {
      await reply(ctx, first, replyBody('not_fixed', note));
      tally.pending += 1;
      pending.push({ ...base, note });
    } else if (verdict.status === 'dismissed') {
      // Never resolved here: the human who agrees resolves it.
      await reply(ctx, first, replyBody('dismissed', note));
      tally.needsHuman += 1;
      needsHuman.push({ ...base, note, reason: 'Claude coincide en descartarlo' });
    } else {
      const change = await fileChangedSince(ctx, cache, first.originalCommit?.oid ?? null, sha, thread.path);
      if (change !== 'changed') {
        const unknown = change === 'unknown';
        await reply(ctx, first, replyBody(unknown ? 'unverifiable' : 'unverified', note));
        tally.needsHuman += 1;
        needsHuman.push({
          ...base,
          note,
          reason: unknown ? 'no se pudo comprobar que el archivo cambiara' : 'el archivo no cambió desde el comentario',
        });
        continue;
      }
      await reply(ctx, first, replyBody(verdict.status === 'fixed' ? 'fixed' : 'obsolete', note));
      try {
        await resolveThread(ctx, thread.id);
        tally[verdict.status === 'fixed' ? 'resolved' : 'obsolete'] += 1;
      } catch (err) {
        logFailure(ctx, `no se pudo resolver el hilo ${thread.id}`, err);
        tally.needsHuman += 1;
        needsHuman.push({ ...base, note, reason: 'no se pudo resolver el hilo automáticamente' });
      }
    }
  }
  return { tally, pending, needsHuman };
}

/**
 * Whether the file changed between the commit of the comment and the reviewed commit.
 * `unknown` when either side cannot be checked: a missing or malformed commit, a failed compare or a
 * compare list cut at the file limit without the file in it.
 * @param {Ctx} ctx
 * @param {Map<string, ChangedNames | null>} cache per commit, for this run
 * @param {string | null} oid
 * @param {string} sha
 * @param {string} path
 * @returns {Promise<'changed' | 'unchanged' | 'unknown'>}
 */
async function fileChangedSince(ctx, cache, oid, sha, path) {
  if (typeof oid !== 'string' || !SHA_RE.test(oid) || typeof path !== 'string') return 'unknown';
  if (oid === sha) return 'unchanged';
  if (!cache.has(oid)) {
    try {
      const { files, truncated } = await compareFiles(ctx, oid, sha);
      const names = new Set();
      for (const file of files) {
        if (typeof file.filename === 'string') names.add(file.filename);
        if (typeof file.previous_filename === 'string') names.add(file.previous_filename);
      }
      cache.set(oid, { names, truncated });
    } catch (err) {
      logFailure(ctx, 'no se pudo comparar el commit de un hilo', err);
      cache.set(oid, null);
    }
  }
  const entry = cache.get(oid);
  if (entry === null || entry === undefined) return 'unknown';
  if (entry.names.has(path)) return 'changed';
  return entry.truncated ? 'unknown' : 'unchanged';
}

/**
 * Publishes the new findings: inline when the line is in the diff, as file-level comments when only the
 * file is, and in the summary (leftover) when the file is not part of the PR or nothing could be posted.
 * @param {Ctx} ctx
 * @param {string} sha
 * @param {string} baseRefOid
 * @param {Finding[]} findings
 * @returns {Promise<Finding[]>} the findings that could only go to the summary
 */
async function publishFindings(ctx, sha, baseRefOid, findings) {
  if (findings.length === 0) return [];
  /** @type {Map<string, string | undefined> | null} */
  let patches = null;
  try {
    const { files } = await compareFiles(ctx, baseRefOid, sha);
    patches = new Map();
    for (const file of files) {
      if (typeof file.filename === 'string') {
        patches.set(file.filename, typeof file.patch === 'string' ? file.patch : undefined);
      }
    }
  } catch (err) {
    logFailure(ctx, 'no se pudieron leer los archivos del PR; los hallazgos van solo al resumen', err);
  }

  /** @type {Finding[]} */
  const leftover = [];
  /** @type {Array<{ finding: Finding, line: number }>} */
  const inline = [];
  /** @type {Finding[]} */
  const fileLevel = [];
  for (const finding of findings) {
    if (!finding.placeable || patches === null || !patches.has(finding.path)) {
      leftover.push(finding);
    } else if (commentableLines(patches.get(finding.path)).has(finding.line)) {
      inline.push({ finding, line: finding.line });
    } else {
      fileLevel.push(finding);
    }
  }
  await publishInline(ctx, sha, inline, leftover);
  for (const finding of fileLevel) await publishFileLevel(ctx, sha, finding, leftover);
  return leftover;
}

/**
 * One review with all inline comments. A 422 means a line was rejected: the comments are then posted one
 * by one, and the rejected ones as file-level comments.
 * @param {Ctx} ctx
 * @param {string} sha
 * @param {Array<{ finding: Finding, line: number }>} items
 * @param {Finding[]} leftover
 */
async function publishInline(ctx, sha, items, leftover) {
  if (items.length === 0) return;
  const pullPath = `${repoPath(ctx)}/pulls/${ctx.number}`;
  try {
    await send(ctx, 'POST', `${pullPath}/reviews`, {
      commit_id: sha,
      event: 'COMMENT',
      body: `🤖 Review de Claude: ${items.length} ${plural(items.length, 'hallazgo', 'hallazgos')}`,
      comments: items.map(({ finding, line }) => ({
        path: finding.path,
        line,
        side: 'RIGHT',
        body: findingBody(finding),
      })),
    });
    return;
  } catch (err) {
    if (!isStatus(err, 422)) {
      logFailure(ctx, 'no se pudieron publicar los hallazgos en línea', err);
      leftover.push(...items.map((item) => item.finding));
      return;
    }
  }

  for (const { finding, line } of items) {
    try {
      await send(ctx, 'POST', `${pullPath}/comments`, {
        commit_id: sha,
        path: finding.path,
        line,
        side: 'RIGHT',
        body: findingBody(finding),
      });
    } catch (err) {
      if (!isStatus(err, 422)) {
        logFailure(ctx, 'no se pudo publicar un hallazgo en línea', err);
        leftover.push(finding);
        continue;
      }
      await publishFileLevel(ctx, sha, finding, leftover);
    }
  }
}

/**
 * @param {Ctx} ctx
 * @param {string} sha
 * @param {Finding} finding
 * @param {Finding[]} leftover
 */
async function publishFileLevel(ctx, sha, finding, leftover) {
  try {
    await send(ctx, 'POST', `${repoPath(ctx)}/pulls/${ctx.number}/comments`, {
      commit_id: sha,
      path: finding.path,
      subject_type: 'file',
      body: findingBody(finding),
    });
  } catch (err) {
    logFailure(ctx, `no se pudo publicar el hallazgo de ${finding.path} a nivel de archivo`, err);
    leftover.push(finding);
  }
}

/**
 * The files of a compare between two commits, as GitHub lists them.
 * @param {Ctx} ctx
 * @param {string} from
 * @param {string} to
 * @returns {Promise<{ files: Array<Record<string, any>>, truncated: boolean }>}
 */
async function compareFiles(ctx, from, to) {
  if (!SHA_RE.test(from) || !SHA_RE.test(to)) throw new Error('la comparación necesita los SHA completos');
  const json = await send(ctx, 'GET', `${repoPath(ctx)}/compare/${from}...${to}`);
  if (!Array.isArray(json?.files)) throw new Error('GitHub no devolvió la lista de archivos de la comparación');
  return { files: json.files.filter(isRecord), truncated: json.files.length >= COMPARE_FILE_LIMIT };
}

/**
 * @param {Ctx} ctx
 * @param {string} threadId
 */
async function resolveThread(ctx, threadId) {
  const data = await graphql(ctx, RESOLVE_MUTATION, { threadId });
  if (data?.resolveReviewThread?.thread?.isResolved !== true) {
    throw new Error('GitHub no confirmó que el hilo quedara resuelto');
  }
}

/**
 * A reply in a thread. Failures are logged, never fatal.
 * @param {Ctx} ctx
 * @param {ThreadComment} comment the first comment of the thread
 * @param {string} body
 */
async function reply(ctx, comment, body) {
  try {
    const id = comment.databaseId;
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('id de comentario inválido');
    await send(ctx, 'POST', `${repoPath(ctx)}/pulls/${ctx.number}/comments/${id}/replies`, { body });
  } catch (err) {
    logFailure(ctx, 'no se pudo responder a un hilo', err);
  }
}

/**
 * The summary comment. Its failure is logged and the status then points at the run instead.
 * @param {Ctx} ctx
 * @param {Parameters<typeof buildSummary>[0]} input
 * @returns {Promise<string | null>} the comment URL, or null
 */
async function postSummary(ctx, input) {
  try {
    const comment = await send(ctx, 'POST', `${repoPath(ctx)}/issues/${ctx.number}/comments`, {
      body: buildSummary(input),
    });
    return isSafeUrl(comment?.html_url) ? comment.html_url : null;
  } catch (err) {
    logFailure(ctx, 'no se pudo publicar el resumen; el estado apunta al run', err);
    return null;
  }
}

/**
 * The commit status. A failure throws: the gate must not silently stay pending.
 * @param {Ctx} ctx
 * @param {string} sha
 * @param {'success' | 'failure' | 'error'} state
 * @param {string} description
 * @param {string | null} targetUrl
 */
async function postStatus(ctx, sha, state, description, targetUrl) {
  /** @type {Record<string, string>} */
  const body = { state, context: STATUS_CONTEXT, description };
  if (targetUrl) body.target_url = targetUrl;
  await send(ctx, 'POST', `${repoPath(ctx)}/statuses/${sha}`, body);
}

/**
 * The review did not finish: the commit gets an error status and the PR a warning. The warning has no
 * summary marker, so collect does not take this commit as reviewed.
 * @param {Ctx} ctx
 * @param {string} sha
 * @param {string} reason
 */
async function failReview(ctx, sha, reason) {
  const runUrl = runUrlOf(ctx);
  await postStatus(ctx, sha, 'error', 'La review falló: vuelve a poner la etiqueta claude-review', runUrl);
  const lines = [
    `⚠️ La review de Claude no terminó (${reason}). Vuelve a poner la etiqueta \`claude-review\` para reintentarla.`,
  ];
  if (runUrl !== null) lines.push('', `Detalle del run: ${runUrl}`);
  await send(ctx, 'POST', `${repoPath(ctx)}/issues/${ctx.number}/comments`, { body: lines.join('\n') });
  process.exitCode = 1;
}

/**
 * Removes the trigger label. A 404 is fine; other failures are logged.
 * @param {Ctx} ctx
 */
async function removeLabel(ctx) {
  try {
    await send(ctx, 'DELETE', `${repoPath(ctx)}/issues/${ctx.number}/labels/${encodeURIComponent(LABEL)}`);
  } catch (err) {
    if (!isStatus(err, 404)) logFailure(ctx, 'no se pudo quitar la etiqueta', err);
  }
}

/**
 * The verdict to apply. A skipped model with no verdict is an empty, clean review.
 * @param {Record<string, string | undefined>} env
 * @returns {Verdict | null}
 */
function readVerdict(env) {
  const text = env.VERDICT_JSON ?? '';
  if ((env.SKIP_MODEL ?? '').trim() === 'true' && text.trim() === '') {
    return { summary: '', threads: [], findings: [], omitted: 0 };
  }
  return parseVerdict(text);
}

/**
 * @param {Record<string, string | undefined>} env
 * @returns {string} the full SHA of the reviewed commit; throws when it is missing or malformed
 */
function readReviewedSha(env) {
  const sha = requiredEnv(env, 'REVIEWED_SHA');
  if (!SHA_RE.test(sha)) throw new Error('REVIEWED_SHA debe ser el SHA completo (40 caracteres) del commit revisado');
  return sha;
}

/**
 * @param {Ctx} ctx
 * @returns {string | null} the run's URL, or null when the Actions variables do not make one
 */
function runUrlOf(ctx) {
  const server = (ctx.env.GITHUB_SERVER_URL ?? '').trim().replace(/\/+$/, '');
  const runId = (ctx.env.GITHUB_RUN_ID ?? '').trim();
  if (!RUN_ID_RE.test(runId)) return null;
  const url = `${server}/${ctx.owner}/${ctx.repo}/actions/runs/${runId}`;
  return isSafeUrl(url) ? url : null;
}

/**
 * Logs a failure without the token.
 * @param {Ctx} ctx
 * @param {string} message
 * @param {unknown} err
 */
function logFailure(ctx, message, err) {
  console.error(scrub(`${message}: ${errorMessage(err)}`, ctx.token));
}

/**
 * @param {Ctx} ctx
 * @returns {string}
 */
function repoPath(ctx) {
  return `/repos/${ctx.owner}/${ctx.repo}`;
}

/**
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
function tokenOf(env) {
  return (env.GITHUB_TOKEN ?? '').trim();
}

/**
 * @param {Counts | Pick<Counts, 'pending' | 'unjudged' | 'findings' | 'omitted'>} counts
 * @returns {number}
 */
function blockingOf(counts) {
  return counts.pending + counts.unjudged + counts.findings + counts.omitted;
}

/**
 * @param {number} n
 * @param {string} one
 * @param {string} many
 * @returns {string}
 */
function plural(n, one, many) {
  return n === 1 ? one : many;
}

/**
 * @param {unknown} path
 * @returns {boolean} a repo-relative path that stays inside the repo
 */
function isSafePath(path) {
  if (typeof path !== 'string' || path.length < 1 || path.length > 300) return false;
  if (path.startsWith('/') || path.includes('\\') || path.includes('//') || UNSAFE_PATH_RE.test(path)) return false;
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/**
 * @param {unknown} line
 * @returns {boolean}
 */
function isLine(line) {
  return Number.isInteger(line) && /** @type {number} */ (line) >= 1;
}

/**
 * @param {unknown} value
 * @returns {boolean} an https URL with no spaces or brackets, safe to put in a Markdown link
 */
function isSafeUrl(value) {
  return typeof value === 'string' && URL_RE.test(value);
}

/**
 * @param {string} text
 * @returns {string} the text in a code span, with the characters that would end it removed
 */
function codeSpan(text) {
  return `\`${text.replace(/[`\r\n]/g, '')}\``;
}

/**
 * @param {ThreadRow} row
 * @returns {string}
 */
function threadLink(row) {
  const label = codeSpan(row.path);
  return isSafeUrl(row.url) ? `[${label}](${row.url})` : label;
}

/**
 * @param {string} prefix
 * @param {string | undefined} note
 * @returns {string}
 */
function withNote(prefix, note) {
  const text = sanitizeModelText(note ?? '', LIMITS.note);
  return text === '' ? prefix : `${prefix} · ${text}`;
}

/**
 * One line of the summary for a finding that could not be posted in the diff.
 * @param {Finding} finding
 * @returns {string}
 */
function leftoverLine(finding) {
  const severity = SEVERITIES.has(finding.severity) ? finding.severity : 'medium';
  const category = CATEGORIES.has(finding.category) ? finding.category : 'bug';
  const title = collapse(sanitizeModelText(finding.title, LIMITS.title));
  const where = finding.line > 0 ? `${codeSpan(finding.path)}:${finding.line}` : codeSpan(finding.path);
  const head = `- ${SEVERITY_EMOJI.get(severity)} **${severity.toUpperCase()}** · ${CATEGORY_LABEL.get(category)} · ${title} (${where})`;
  const body = collapse(sanitizeModelText(finding.body, LIMITS.body));
  return body === '' ? head : `${head} — ${clip(body, LEFTOVER_CHARS)}`;
}

/**
 * @param {string} text
 * @returns {string} the text on one line
 */
function collapse(text) {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * @param {string} text
 * @param {number} max
 * @returns {string}
 */
function clip(text, max) {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
