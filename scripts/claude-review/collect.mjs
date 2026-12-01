/**
 * Collects the context for the Claude PR review (job `verify` in .github/workflows/claude-review.yml).
 *
 * Runs with the read-only token and writes OUT_DIR for the model: threads.json (our open findings from
 * earlier rounds, with the replies that count), meta.json, pr.md (title and description), pr.diff
 * (base → head), since.diff (last reviewed commit → head) and files.json. It fills prompt.md and hands
 * the prompt and the skip flag to the next steps through GITHUB_OUTPUT. It never writes to GitHub.
 * No dependencies; needs Node 22.
 */

import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_OUT_DIR,
  FINDING_MARKER,
  PAGE_SIZE,
  SHA_RE,
  TRUSTED_ASSOCIATIONS,
  createContext,
  errorMessage,
  graphql,
  isOurBotGraphql,
  isOurBotRest,
  isOurOpenThread,
  isRecord,
  isStatus,
  readSummaryMarker,
  requiredEnv,
  scrub,
  send,
  timeOf,
} from './lib.mjs';

const DIFF_ACCEPT = 'application/vnd.github.diff';
/** A longer diff is cut; the cut is announced in the text the model reads. */
const MAX_DIFF_CHARS = 400000;
const MAX_REPLY_CHARS = 4000;
const MAX_PR_TEXT_CHARS = 20000;
const MAX_COMMENT_PAGES = 50;
const MAX_FILE_PAGES = 30;
const DELIMITER_PREFIX = 'CLAUDE_REVIEW_EOF_';
const SHORT_SHA_LENGTH = 7;

/** The PR, its review threads, the first comment of each and the last 20 replies, in one request. */
const PR_QUERY = `query ($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      baseRefOid
      headRefOid
      title
      body
      reviewThreads(first: 100) {
        pageInfo { hasNextPage }
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          originalLine
          comments(first: 1) {
            nodes {
              databaseId
              author { __typename login }
              body
              diffHunk
              url
              createdAt
              originalCommit { oid }
            }
          }
          replies: comments(last: 20) {
            nodes {
              databaseId
              author { __typename login }
              authorAssociation
              body
              createdAt
            }
          }
        }
      }
    }
  }
}`;

/**
 * @typedef {import('./lib.mjs').Ctx} Ctx
 * @typedef {{ text: string, truncated: boolean }} CappedDiff
 * @typedef {{ sha: string, source: 'marker' | 'base', mode: 'initial' | 're-review' }} LastReviewed
 * @typedef {'marker' | 'base' | 'base-fallback'} LastReviewedSource
 */

/**
 * Collects the review context and prints one summary line. Any error is printed with console.error
 * (token redacted) and sets process.exitCode, so the job fails before the model runs.
 * @param {import('./lib.mjs').MainDeps & { promptPath?: string }} [deps]
 * @returns {Promise<void>}
 */
export async function main(deps = {}) {
  const token = ((deps.env ?? process.env).GITHUB_TOKEN ?? '').trim();
  try {
    const ctx = createContext(deps);
    const headSha = requiredEnv(ctx.env, 'HEAD_SHA');
    if (!SHA_RE.test(headSha)) {
      throw new Error('HEAD_SHA must be the 40-character lowercase commit SHA that was checked out');
    }
    const outDir = (ctx.env.OUT_DIR ?? '').trim() || DEFAULT_OUT_DIR;
    const githubOutput = (ctx.env.GITHUB_OUTPUT ?? '').trim();
    const promptPath = deps.promptPath ?? fileURLToPath(new URL('./prompt.md', import.meta.url));

    const pr = await readPullRequest(ctx);
    const issueComments = await listAll(
      ctx,
      `/repos/${ctx.owner}/${ctx.repo}/issues/${ctx.number}/comments`,
      MAX_COMMENT_PAGES,
    );
    const last = pickLastReviewed(issueComments, pr.baseRefOid);
    const threads = (pr.reviewThreads?.nodes ?? []).filter(isOurOpenThread).map(toThreadRecord);

    const prDiff = capDiff(await fetchDiff(ctx, `${pr.baseRefOid}...${headSha}`));
    const { since, source } = await readSinceDiff(ctx, { baseSha: pr.baseRefOid, headSha, last, prDiff });
    const files = (
      await listAll(ctx, `/repos/${ctx.owner}/${ctx.repo}/pulls/${ctx.number}/files`, MAX_FILE_PAGES)
    ).map(toFileRecord);

    const meta = {
      pr_number: ctx.number,
      head_sha: headSha,
      base_sha: pr.baseRefOid,
      last_reviewed_sha: last.sha,
      last_reviewed_source: source,
      mode: last.mode,
      thread_count: threads.length,
      dropped_replies: threads.reduce((sum, thread) => sum + thread.dropped_replies, 0),
      pr_diff_truncated: prDiff.truncated,
      since_diff_truncated: since.truncated,
      head_moved: pr.headRefOid !== headSha,
    };
    const prMd = cutText(`# ${pr.title ?? ''}\n\n${pr.body ?? ''}`, MAX_PR_TEXT_CHARS);
    // Rendered before anything is written, so a broken template leaves no half-collected context.
    const prompt = renderPrompt(ctx.fs.readFileSync(promptPath, 'utf8'), {
      PR_NUMBER: String(ctx.number),
      REPOSITORY: `${ctx.owner}/${ctx.repo}`,
      HEAD_SHA: headSha,
      MODE_TEXT: modeText(last, source),
    });
    const skipModel = threads.length === 0 && last.sha === headSha;

    ctx.fs.mkdirSync(outDir, { recursive: true });
    ctx.fs.writeFileSync(join(outDir, 'threads.json'), json(threads));
    ctx.fs.writeFileSync(join(outDir, 'meta.json'), json(meta));
    ctx.fs.writeFileSync(join(outDir, 'pr.md'), prMd);
    ctx.fs.writeFileSync(join(outDir, 'pr.diff'), prDiff.text);
    ctx.fs.writeFileSync(join(outDir, 'since.diff'), since.text);
    ctx.fs.writeFileSync(join(outDir, 'files.json'), json(files));

    if (githubOutput !== '') {
      ctx.fs.appendFileSync(
        githubOutput,
        outputLines({ headSha, skipModel, threadCount: threads.length, prompt }),
      );
    }
    ctx.log(
      `PR #${ctx.number} mode=${last.mode} threads=${threads.length} ` +
        `last_reviewed=${last.sha.slice(0, SHORT_SHA_LENGTH)} (${source}) skip_model=${skipModel}`,
    );
  } catch (err) {
    console.error(scrub(errorMessage(err), token));
    process.exitCode = 1;
  }
}

/**
 * The PR with its review threads, in one GraphQL request. Only the first 100 threads are read.
 * @param {Ctx} ctx
 * @returns {Promise<any>}
 */
async function readPullRequest(ctx) {
  const data = await graphql(ctx, PR_QUERY, { owner: ctx.owner, name: ctx.repo, number: ctx.number });
  const pr = data?.repository?.pullRequest;
  if (!isRecord(pr)) throw new Error(`Pull request #${ctx.number} not found in ${ctx.owner}/${ctx.repo}`);
  if (pr.reviewThreads?.pageInfo?.hasNextPage === true) {
    ctx.log('::warning::The PR has more than 100 review threads; only the first 100 are read.');
  }
  return pr;
}

/**
 * Reads a REST list page by page, until a short page. A walk that reaches `maxPages` is reported.
 * @param {Ctx} ctx
 * @param {string} path
 * @param {number} maxPages
 * @returns {Promise<any[]>}
 */
async function listAll(ctx, path, maxPages) {
  /** @type {any[]} */
  const items = [];
  for (let page = 1; page <= maxPages; page++) {
    const batch = await send(ctx, 'GET', `${path}?per_page=${PAGE_SIZE}&page=${page}`);
    if (!Array.isArray(batch)) throw new Error(`GitHub API GET ${path} did not return a list`);
    items.push(...batch);
    if (batch.length < PAGE_SIZE) return items;
  }
  ctx.log(`::warning::${path} has more than ${maxPages * PAGE_SIZE} entries; the rest was not read.`);
  return items;
}

/**
 * The newest summary comment our bot posted names the commit of its last review. Comments by anyone
 * else are not review state, even when they carry a marker. Without one, the review starts at the base.
 * @param {any[]} comments
 * @param {string} baseSha
 * @returns {LastReviewed}
 */
function pickLastReviewed(comments, baseSha) {
  /** @type {{ sha: string, time: number } | null} */
  let newest = null;
  for (const comment of comments) {
    if (!isOurBotRest(comment?.user)) continue;
    const sha = readSummaryMarker(comment.body);
    if (sha === null) continue;
    const time = timeOf(comment.created_at);
    if (newest === null || time >= newest.time) newest = { sha, time };
  }
  if (newest === null) return { sha: baseSha, source: 'base', mode: 'initial' };
  return { sha: newest.sha, source: 'marker', mode: 're-review' };
}

/**
 * The diff since the last reviewed commit. A commit that is no longer in the history (force-push)
 * falls back to the whole PR diff, and the source says so.
 * @param {Ctx} ctx
 * @param {{ baseSha: string, headSha: string, last: LastReviewed, prDiff: CappedDiff }} args
 * @returns {Promise<{ since: CappedDiff, source: LastReviewedSource }>}
 */
async function readSinceDiff(ctx, { baseSha, headSha, last, prDiff }) {
  if (last.sha === baseSha) return { since: prDiff, source: last.source };
  if (last.sha === headSha) return { since: { text: '', truncated: false }, source: last.source };
  try {
    const since = capDiff(await fetchDiff(ctx, `${last.sha}...${headSha}`));
    return { since, source: last.source };
  } catch (err) {
    if (!isStatus(err, 404) && !isStatus(err, 422)) throw err;
    ctx.log(
      `Commit ${last.sha.slice(0, SHORT_SHA_LENGTH)} is no longer in the PR history; since.diff holds the whole PR diff.`,
    );
    return { since: prDiff, source: 'base-fallback' };
  }
}

/**
 * @param {Ctx} ctx
 * @param {string} range `base...head`
 * @returns {Promise<string>} the raw unified diff
 */
function fetchDiff(ctx, range) {
  return send(ctx, 'GET', `/repos/${ctx.owner}/${ctx.repo}/compare/${range}`, undefined, { accept: DIFF_ACCEPT });
}

/**
 * @param {string} text
 * @returns {CappedDiff}
 */
function capDiff(text) {
  if (text.length <= MAX_DIFF_CHARS) return { text, truncated: false };
  const omitted = text.length - MAX_DIFF_CHARS;
  return {
    text: `${text.slice(0, MAX_DIFF_CHARS)}\n[diff truncated: ${omitted} characters omitted; read the files in the checkout]\n`,
    truncated: true,
  };
}

/**
 * Cuts text to `max` characters in total, ending a cut text with an ellipsis.
 * @param {string} text
 * @param {number} max
 * @returns {string}
 */
function cutText(text, max) {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * One open thread for the model: our finding, the replies that count (collaborators and our bot,
 * oldest first) and how many replies were left out.
 * @param {any} node a review thread that isOurOpenThread accepted
 * @returns {object}
 */
function toThreadRecord(node) {
  const first = node.comments.nodes[0];
  const others = (node.replies?.nodes ?? [])
    .filter((reply) => isRecord(reply) && reply.databaseId !== first.databaseId)
    .sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt));
  const kept = others.filter(
    (reply) => isOurBotGraphql(reply.author) || TRUSTED_ASSOCIATIONS.has(reply.authorAssociation),
  );
  return {
    thread_id: node.id,
    path: node.path,
    line: node.line ?? null,
    original_line: node.originalLine ?? null,
    is_outdated: node.isOutdated === true,
    original_commit: first.originalCommit?.oid ?? null,
    body: stripFindingMarker(first.body),
    diff_hunk: first.diffHunk ?? null,
    url: first.url ?? null,
    replies: kept.map((reply) => ({
      author: reply.author?.login ?? null,
      association: reply.authorAssociation ?? null,
      body: cutText(reply.body ?? '', MAX_REPLY_CHARS),
      created_at: reply.createdAt ?? null,
    })),
    dropped_replies: others.length - kept.length,
  };
}

/**
 * @param {string | null | undefined} body
 * @returns {string}
 */
function stripFindingMarker(body) {
  const text = body ?? '';
  const rest = text.startsWith(FINDING_MARKER) ? text.slice(FINDING_MARKER.length) : text;
  return rest.replace(/^\r?\n/, '');
}

/**
 * @param {any} file a REST pull request file
 * @returns {{ path: string, status: string, additions: number, deletions: number, previous_path: string | null }}
 */
function toFileRecord(file) {
  return {
    path: file.filename,
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    previous_path: file.previous_filename ?? null,
  };
}

/**
 * @param {LastReviewed} last
 * @param {LastReviewedSource} source
 * @returns {string}
 */
function modeText(last, source) {
  if (last.mode === 'initial') return 'the first review of this PR.';
  if (source === 'base-fallback') {
    return `a re-review after the author rewrote the PR history: the last reviewed commit ${last.sha} is gone, so since.diff holds the whole PR diff. First verify the open threads, then review the whole diff, without repeating findings an open thread already covers.`;
  }
  return `a re-review after the author pushed changes: first verify the open threads, then review what changed since the last reviewed commit ${last.sha}.`;
}

/**
 * Drops the template's leading HTML comment and fills its placeholders. A placeholder that is still
 * there means the template and this script disagree, so the run fails instead of sending it.
 * @param {string} template
 * @param {Record<string, string>} values
 * @returns {string}
 */
function renderPrompt(template, values) {
  let text = template.replace(/^<!--[\s\S]*?-->\s*/, '');
  for (const [key, value] of Object.entries(values)) text = text.split(`{{${key}}}`).join(value);
  const leftover = /\{\{[^{}]*\}\}/.exec(text);
  if (leftover !== null) throw new Error(`The prompt template has an unfilled placeholder: ${leftover[0]}`);
  return text;
}

/**
 * The GITHUB_OUTPUT lines. The prompt is a multiline value closed by a random delimiter that the
 * prompt cannot contain.
 * @param {{ headSha: string, skipModel: boolean, threadCount: number, prompt: string }} values
 * @returns {string}
 */
function outputLines({ headSha, skipModel, threadCount, prompt }) {
  let delimiter;
  do {
    delimiter = `${DELIMITER_PREFIX}${randomBytes(8).toString('hex')}`;
  } while (prompt.includes(delimiter));
  return [
    `head_sha=${headSha}`,
    `skip_model=${skipModel}`,
    `thread_count=${threadCount}`,
    `prompt<<${delimiter}`,
    prompt,
    delimiter,
    '',
  ].join('\n');
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function json(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
