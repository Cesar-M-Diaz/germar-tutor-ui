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
  MAX_REVIEW_FILES,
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
 * @typedef {{ summary: string, threads: ThreadVerdict[], findings: Finding[], omitted: number, filesReviewed: string[] }} Verdict
 * @typedef {{ databaseId: number, url: string | null, body?: string | null, author: { __typename?: string, login?: string } | null, originalCommit: { oid: string } | null }} ThreadComment
 * @typedef {{ id: string, isResolved: boolean, path: string, comments: { nodes: Array<ThreadComment | null> } }} ReviewThread
 * @typedef {{ resolved: number, obsolete: number, pending: number, needsHuman: number, unjudged: number, findings: number, omitted: number, unreviewed?: number, unreviewedTruncated?: boolean }} Counts
 * @typedef {{ checked: boolean, unreviewed: string[], truncated: boolean }} Coverage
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
const NO_VERDICT_NOTE = 'no verdict in this review';
const FOOTER = '<sub>When you fix it, push and add the `claude-review` label.</sub>';
const LEFTOVER_HEADING = '### Findings that could not be posted inline';
const NOT_REVIEWED_HEADING = '### Not reviewed';
/** Paths listed under "Not reviewed"; the rest is counted. */
const MAX_LISTED_FILES = 50;
const UNCHECKED_NOTE =
  '⚠️ The list of changed files was missing or invalid, so the review did not check that every file was read.';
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
  ['security', 'Security'],
  ['rules', 'Rules'],
]);
const HUNK_RE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const RUN_ID_RE = /^[1-9][0-9]*$/;
const URL_RE = /^https:\/\/[^\s()<>]+$/;
// eslint-disable-next-line no-control-regex
const UNSAFE_PATH_RE = /[\u0000-\u001F\u007F‪-‮⁦-⁩]/;

/** Reply texts per kind. `unverified` and `unverifiable` are "fixed" claims the file history does not back. */
const REPLY_TEXT = new Map([
  ['fixed', { head: '✅ **Resolved**', footer: '' }],
  ['obsolete', { head: '🗑️ **No longer applies**', footer: '' }],
  [
    'unverified',
    {
      head: '🤔 **Claude thinks it is resolved, but the file did not change since the comment**',
      footer: 'Check it and resolve the thread yourself if you agree.',
    },
  ],
  [
    'unverifiable',
    {
      head: '🤔 **Claude thinks it is resolved, but it could not verify that the file changed**',
      footer: 'Check it and resolve the thread yourself if you agree.',
    },
  ],
  ['not_fixed', { head: '❌ **Still open**', footer: '' }],
  ['dismissed', { head: '🙆 **Claude agrees to dismiss it**', footer: 'If you agree, resolve the thread yourself.' }],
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
        await failReview(ctx, sha, 'internal error: check the run log');
      } catch (again) {
        logFailure(ctx, 'could not report the failure either', again);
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
 * MAX_FINDINGS findings are kept and the rest are counted in `omitted`. `files_reviewed` is read as a list
 * of safe paths; a verdict without it, from an older prompt or schema, lists none.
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
        : collapse(sanitizeModelText(typeof entry.path === 'string' ? entry.path : '', 300)) || '(no path)',
      line: isLine(entry.line) ? entry.line : 0,
      placeable,
      severity: SEVERITIES.has(entry.severity) ? entry.severity : 'medium',
      category: CATEGORIES.has(entry.category) ? entry.category : 'bug',
      title,
      body: sanitizeModelText(entry.body, LIMITS.body),
    });
  }
  const findings = valid.slice(0, MAX_FINDINGS);
  const filesReviewed = Array.isArray(json.files_reviewed)
    ? json.files_reviewed.filter((path) => typeof path === 'string' && isSafePath(path)).slice(0, MAX_REVIEW_FILES)
    : [];
  return {
    summary: sanitizeModelText(json.summary, LIMITS.summary),
    threads,
    findings,
    omitted: valid.length - findings.length,
    filesReviewed,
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
  if (entry === undefined) throw new Error(`replyBody: unknown reply kind: ${String(kind)}`);
  const text = sanitizeModelText(note, LIMITS.note);
  const head = text === '' ? entry.head : `${entry.head} · ${text}`;
  return entry.footer === '' ? head : `${head}\n\n${entry.footer}`;
}

/**
 * The commit status for the counts. Blocking items are pending threads, threads without a verdict, new
 * findings, omitted findings and files the review did not read in full. Threads for humans never block:
 * the ruleset already does.
 * @param {Partial<Counts>} counts
 * @returns {{ state: 'success' | 'failure', description: string }}
 */
export function statusFor(counts) {
  const open = openOf(counts);
  const missed = notReviewedOf(counts);
  if (open + missed === 0) return { state: 'success', description: 'Reviewed: no open findings' };
  const listed = counts.unreviewed ?? 0;
  /** @type {string[]} */
  const parts = [];
  if (open > 0) parts.push(`${open} open`);
  if (listed > 0) parts.push(`${listed} ${plural(listed, 'file', 'files')} not reviewed`);
  else if (missed > 0) parts.push(`more than ${MAX_REVIEW_FILES} changed files`);
  let action = 'split the PR';
  if (open > 0) action = 'fix, push and add the claude-review label';
  else if (listed > 0) action = 'add the claude-review label to retry';
  return { state: 'failure', description: `${parts.join(', ')}: ${action}` };
}

/**
 * The summary comment. Its first line is the marker of the reviewed commit, which collect reads. A review
 * that left files unread gets no marker: the next review then starts from an earlier commit and reads
 * those files again, instead of taking this commit as reviewed.
 * @param {{
 *   reviewedSha: string,
 *   headSha?: string,
 *   summary: string,
 *   counts: Counts,
 *   pending: ThreadRow[],
 *   needsHuman: ThreadRow[],
 *   leftover: Finding[],
 *   coverage?: Coverage,
 * }} input
 * @returns {string}
 */
export function buildSummary(input) {
  const { reviewedSha, headSha, counts, pending, needsHuman, leftover } = input;
  const coverage = input.coverage ?? { checked: true, unreviewed: [], truncated: false };
  const summary = sanitizeModelText(input.summary, LIMITS.summary);
  /** @type {string[]} */
  const lines = notReviewedOf(counts) === 0 ? [summaryMarker(reviewedSha)] : [];
  lines.push(`## 🤖 Claude review · ${codeSpan(reviewedSha.slice(0, 7))}`, '', headlineOf(counts));
  if (headSha && headSha !== reviewedSha) {
    lines.push(
      '',
      `⚠️ New commits were pushed after this review (${codeSpan(headSha.slice(0, 7))}). Add the \`claude-review\` label again to review them.`,
    );
  }
  lines.push(
    '',
    `- Resolved: ${counts.resolved}`,
    `- No longer applies: ${counts.obsolete}`,
    `- Still open: ${counts.pending}`,
    `- For you to resolve: ${counts.needsHuman}`,
    `- No verdict: ${counts.unjudged}`,
    ...(coverage.checked ? [`- Not reviewed: ${notReviewedOf(counts)}`] : []),
    `- New findings: ${counts.findings}${
      counts.omitted > 0 ? ` (${counts.omitted} more not posted: at most ${MAX_FINDINGS} per review)` : ''
    }`,
  );
  if (!coverage.checked) lines.push('', UNCHECKED_NOTE);
  if (summary !== '') lines.push('', summary);
  if (coverage.unreviewed.length > 0 || coverage.truncated) {
    lines.push('', NOT_REVIEWED_HEADING, '', ...notReviewedLines(coverage));
  }
  if (pending.length > 0) {
    lines.push('', '### Still open', '', ...pending.map((row) => withNote(`- ${threadLink(row)}`, row.note)));
  }
  if (needsHuman.length > 0) {
    lines.push(
      '',
      '### For you to resolve',
      '',
      ...needsHuman.map((row) => withNote(`- ${threadLink(row)} — ${row.reason ?? ''}`, row.note)),
    );
  }
  if (leftover.length > 0) {
    lines.push('', LEFTOVER_HEADING, '', ...leftover.map(leftoverLine));
  }
  lines.push('', FOOTER);
  const text = lines.join('\n');
  return text.length <= MAX_COMMENT_CHARS ? text : `${text.slice(0, MAX_COMMENT_CHARS - 80)}\n\n… (summary truncated)`;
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
      throw new Error(`The PR has more than ${MAX_THREAD_PAGES * 100} review threads`);
    }
    const data = await graphql(ctx, STATE_QUERY, { owner: ctx.owner, name: ctx.repo, number: ctx.number, after });
    const pr = data?.repository?.pullRequest;
    if (!isRecord(pr)) throw new Error(`Pull request #${ctx.number} not found`);
    const connection = isRecord(pr.reviewThreads) ? pr.reviewThreads : {};
    const nodes = Array.isArray(connection.nodes) ? connection.nodes : [];
    threads.push(...nodes.filter(isRecord));
    const next = connection.pageInfo;
    if (next?.hasNextPage !== true) {
      return { baseRefOid: pr.baseRefOid, headRefOid: pr.headRefOid, threads };
    }
    if (typeof next.endCursor !== 'string' || next.endCursor === after) {
      throw new Error('Review thread pagination without a valid cursor');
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
      verify !== 'success' ? `VERIFY_RESULT=${VERIFY_RESULTS.has(verify) ? verify : 'unknown'}` : 'invalid verdict';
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
      `ignoring ${ignored.length} ${plural(ignored.length, 'verdict', 'verdicts')} for threads that are not open or not from this review: ${ids.join(', ')}`,
    );
  }
  const verdicts = new Map(verdict.threads.map((entry) => [entry.thread_id, entry]));
  // Every file the review had to read must be in files_reviewed. Without the list, the check is skipped.
  const coverage = coverageOf(readReviewFiles(ctx.env), verdict.filesReviewed);
  if (!coverage.checked) {
    ctx.log('claude-review: the list of changed files is missing or invalid, so coverage was not checked');
  }

  const judged = await judgeThreads(ctx, sha, open, verdicts);
  const leftover = await publishFindings(ctx, sha, pull.baseRefOid, verdict.findings);

  /** @type {Counts} */
  const counts = {
    ...judged.tally,
    findings: verdict.findings.length,
    omitted: verdict.omitted,
    unreviewed: coverage.unreviewed.length,
    unreviewedTruncated: coverage.truncated,
  };
  const runUrl = runUrlOf(ctx);
  const summaryUrl = await postSummary(ctx, {
    reviewedSha: sha,
    headSha: pull.headRefOid,
    summary: verdict.summary,
    counts,
    pending: judged.pending,
    needsHuman: judged.needsHuman,
    leftover,
    coverage,
  });
  const { state, description } = statusFor(counts);
  await postStatus(ctx, sha, state, description, summaryUrl ?? runUrl);

  ctx.log(
    `claude-review: ${state} · resolved=${counts.resolved} obsolete=${counts.obsolete} ` +
      `pending=${counts.pending} needs-human=${counts.needsHuman} unjudged=${counts.unjudged} ` +
      `findings=${counts.findings} omitted=${counts.omitted} summary-only=${leftover.length} ` +
      `not-reviewed=${counts.unreviewed}${coverage.truncated ? '+' : ''} ` +
      `coverage=${coverage.checked ? 'checked' : 'unchecked'}`,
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
      needsHuman.push({ ...base, note, reason: 'Claude agrees to dismiss it' });
    } else {
      const change = await fileChangedSince(ctx, cache, first.originalCommit?.oid ?? null, sha, thread.path);
      if (change !== 'changed') {
        const unknown = change === 'unknown';
        await reply(ctx, first, replyBody(unknown ? 'unverifiable' : 'unverified', note));
        tally.needsHuman += 1;
        needsHuman.push({
          ...base,
          note,
          reason: unknown ? 'could not verify that the file changed' : 'the file did not change since the comment',
        });
        continue;
      }
      await reply(ctx, first, replyBody(verdict.status === 'fixed' ? 'fixed' : 'obsolete', note));
      try {
        await resolveThread(ctx, thread.id);
        tally[verdict.status === 'fixed' ? 'resolved' : 'obsolete'] += 1;
      } catch (err) {
        logFailure(ctx, `could not resolve thread ${thread.id}`, err);
        tally.needsHuman += 1;
        needsHuman.push({ ...base, note, reason: 'could not resolve the thread automatically' });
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
      logFailure(ctx, 'could not compare the commit of a thread', err);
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
    logFailure(ctx, 'could not read the files of the PR; the findings go only to the summary', err);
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
      body: `🤖 Claude review: ${items.length} ${plural(items.length, 'finding', 'findings')}`,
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
      logFailure(ctx, 'could not post the findings inline', err);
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
        logFailure(ctx, 'could not post a finding inline', err);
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
    logFailure(ctx, `could not post the finding for ${finding.path} at file level`, err);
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
  if (!SHA_RE.test(from) || !SHA_RE.test(to)) throw new Error('The comparison needs the full SHAs');
  const json = await send(ctx, 'GET', `${repoPath(ctx)}/compare/${from}...${to}`);
  if (!Array.isArray(json?.files)) throw new Error('GitHub did not return the file list of the comparison');
  return { files: json.files.filter(isRecord), truncated: json.files.length >= COMPARE_FILE_LIMIT };
}

/**
 * @param {Ctx} ctx
 * @param {string} threadId
 */
async function resolveThread(ctx, threadId) {
  const data = await graphql(ctx, RESOLVE_MUTATION, { threadId });
  if (data?.resolveReviewThread?.thread?.isResolved !== true) {
    throw new Error('GitHub did not confirm that the thread was resolved');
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
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid comment id');
    await send(ctx, 'POST', `${repoPath(ctx)}/pulls/${ctx.number}/comments/${id}/replies`, { body });
  } catch (err) {
    logFailure(ctx, 'could not reply to a thread', err);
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
    logFailure(ctx, 'could not post the summary; the status points at the run', err);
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
  await postStatus(ctx, sha, 'error', 'The Claude review failed: add the claude-review label again', runUrl);
  const lines = [
    `⚠️ The Claude review did not finish (${reason}). Add the \`claude-review\` label again to retry.`,
  ];
  if (runUrl !== null) lines.push('', `Run details: ${runUrl}`);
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
    if (!isStatus(err, 404)) logFailure(ctx, 'could not remove the label', err);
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
    return { summary: '', threads: [], findings: [], omitted: 0, filesReviewed: [] };
  }
  return parseVerdict(text);
}

/**
 * The files the review had to read, from the collect job: REVIEW_FILES (a JSON array of paths) and
 * REVIEW_FILES_TRUNCATED. Null when the list is missing, or is not a JSON array of at most MAX_REVIEW_FILES
 * strings: the coverage check is then skipped, and the summary says so.
 * @param {Record<string, string | undefined>} env
 * @returns {{ files: string[], truncated: boolean } | null}
 */
export function readReviewFiles(env) {
  let list;
  try {
    list = JSON.parse((env.REVIEW_FILES ?? '').trim());
  } catch {
    return null;
  }
  if (!Array.isArray(list) || list.length > MAX_REVIEW_FILES || !list.every((path) => typeof path === 'string')) {
    return null;
  }
  return { files: list, truncated: (env.REVIEW_FILES_TRUNCATED ?? '').trim() === 'true' };
}

/**
 * Which of the files the review had to read are missing from the list the model says it read in full.
 * Skipped files are not in the list at all, so they never count.
 * @param {{ files: string[], truncated: boolean } | null} expected from readReviewFiles
 * @param {string[]} reviewed the verdict's files_reviewed
 * @returns {Coverage}
 */
export function coverageOf(expected, reviewed) {
  if (expected === null) return { checked: false, unreviewed: [], truncated: false };
  const done = new Set(reviewed);
  const unreviewed = [...new Set(expected.files)].filter((path) => !done.has(path));
  return { checked: true, unreviewed, truncated: expected.truncated };
}

/**
 * @param {Record<string, string | undefined>} env
 * @returns {string} the full SHA of the reviewed commit; throws when it is missing or malformed
 */
function readReviewedSha(env) {
  const sha = requiredEnv(env, 'REVIEWED_SHA');
  if (!SHA_RE.test(sha)) throw new Error('REVIEWED_SHA must be the full SHA (40 characters) of the reviewed commit');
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
 * Blocking items that a fix settles: open threads, threads without a verdict, new findings, omitted ones.
 * @param {Partial<Counts>} counts
 * @returns {number}
 */
function openOf(counts) {
  return (counts.pending ?? 0) + (counts.unjudged ?? 0) + (counts.findings ?? 0) + (counts.omitted ?? 0);
}

/**
 * Blocking items that a retry settles: files the review did not read in full, and a file list that was cut.
 * @param {Partial<Counts>} counts
 * @returns {number}
 */
function notReviewedOf(counts) {
  return (counts.unreviewed ?? 0) + (counts.unreviewedTruncated === true ? 1 : 0);
}

/**
 * The line under the summary heading: what blocks, or that nothing does.
 * @param {Partial<Counts>} counts
 * @returns {string}
 */
function headlineOf(counts) {
  const open = openOf(counts);
  const missed = notReviewedOf(counts);
  if (open + missed === 0) return '✅ **Ready**: no open findings remain.';
  const listed = counts.unreviewed ?? 0;
  /** @type {string[]} */
  const parts = [];
  if (open > 0) parts.push(`${open} open ${plural(open, 'item', 'items')}`);
  if (listed > 0) parts.push(`${listed} ${plural(listed, 'file', 'files')} not reviewed`);
  else if (missed > 0) parts.push(`more than ${MAX_REVIEW_FILES} changed files`);
  let action = 'split the PR.';
  if (open > 0) action = 'fix, push and add the `claude-review` label.';
  else if (listed > 0) action = 'add the `claude-review` label to retry.';
  return `❌ **${parts.join(' and ')}**: ${action}`;
}

/**
 * The rows of the "Not reviewed" section: at most MAX_LISTED_FILES paths, then the count of the rest, and
 * the cut of the file list when there was one.
 * @param {Coverage} coverage
 * @returns {string[]}
 */
function notReviewedLines(coverage) {
  const rows = coverage.unreviewed.slice(0, MAX_LISTED_FILES).map((path) => `- ${codeSpan(path)}`);
  const more = coverage.unreviewed.length - MAX_LISTED_FILES;
  if (more > 0) rows.push(`- and ${more} more`);
  if (coverage.truncated) {
    rows.push(`- The review lists the first ${MAX_REVIEW_FILES} changed files only: the rest were not checked.`);
  }
  return rows;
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
 * @returns {string} the text in a code span, with the characters that would end it removed. `<!--` is cut
 *   too, so a path can never read as one of our markers (readSummaryMarker finds the first one).
 */
function codeSpan(text) {
  return `\`${text.replace(/[`\r\n]/g, '').replace(/<!--/g, '&lt;!--')}\``;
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
