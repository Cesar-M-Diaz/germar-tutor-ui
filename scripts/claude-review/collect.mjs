/**
 * Collects the context for the Claude PR review (job `verify` in .github/workflows/claude-review.yml).
 *
 * Runs with the read-only token and writes OUT_DIR for the model: threads.json (our open findings from
 * earlier rounds, with the replies that count), meta.json, pr.md (title and description), pr.diff
 * (base → head), since.diff (last reviewed commit → head, capped for context), files.json, and diff/:
 * index.json with one entry per file of the since diff, and the chunks of that diff (at most
 * MAX_CHUNK_CHARS characters each). The chunks are what the model must read in full; apply.mjs checks
 * that every file the review had to read is in files_reviewed. It fills prompt.md and hands the prompt,
 * the skip flag and the files to review to the next steps through GITHUB_OUTPUT. It never writes to GitHub.
 * No dependencies; needs Node 22.
 */

import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_OUT_DIR,
  FINDING_MARKER,
  MAX_REVIEW_FILES,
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
/** A chunk of the since diff holds at most this many characters; a longer file section is split on hunks. */
export const MAX_CHUNK_CHARS = 40000;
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

    const prRaw = await fetchDiff(ctx, `${pr.baseRefOid}...${headSha}`);
    const prDiff = capDiff(prRaw);
    const { raw, source } = await readSinceDiff(ctx, { baseSha: pr.baseRefOid, headSha, last, prRaw });
    const since = capDiff(raw);
    // The chunks cover the whole since diff: the capped copy would leave the files past the cut unlisted.
    const indexed = buildReviewIndex(raw);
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
    ctx.fs.mkdirSync(join(outDir, 'diff'), { recursive: true });
    ctx.fs.writeFileSync(join(outDir, 'diff', 'index.json'), json(indexed.index));
    for (const chunk of indexed.chunks) ctx.fs.writeFileSync(join(outDir, 'diff', chunk.name), chunk.text);

    if (githubOutput !== '') {
      ctx.fs.appendFileSync(
        githubOutput,
        outputLines({
          headSha,
          skipModel,
          threadCount: threads.length,
          prompt,
          reviewFiles: indexed.reviewFiles,
          reviewFilesTruncated: indexed.reviewFilesTruncated,
        }),
      );
    }
    if (indexed.strayText) {
      ctx.log('::warning::The since diff has text before its first file header; that text is not reviewed.');
    }
    if (indexed.reviewFilesTruncated) {
      ctx.log(
        `::warning::The PR changes more than ${MAX_REVIEW_FILES} files; the review lists the first ${MAX_REVIEW_FILES}.`,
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
 * The text is returned whole: the caller caps the copy it writes for context and indexes the rest.
 * @param {{ baseSha: string, headSha: string, last: LastReviewed, prRaw: string }} args
 * @returns {Promise<{ raw: string, source: LastReviewedSource }>}
 */
async function readSinceDiff(ctx, { baseSha, headSha, last, prRaw }) {
  if (last.sha === baseSha) return { raw: prRaw, source: last.source };
  if (last.sha === headSha) return { raw: '', source: last.source };
  try {
    const raw = await fetchDiff(ctx, `${last.sha}...${headSha}`);
    return { raw, source: last.source };
  } catch (err) {
    if (!isStatus(err, 404) && !isStatus(err, 422)) throw err;
    ctx.log(
      `Commit ${last.sha.slice(0, SHORT_SHA_LENGTH)} is no longer in the PR history; since.diff holds the whole PR diff.`,
    );
    return { raw: prRaw, source: 'base-fallback' };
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
 * Splits a unified diff into one section per file. A section starts at its `diff --git` line and runs up
 * to the next one. Text before the first header belongs to no file and is in no section.
 * @param {string} text
 * @returns {string[]}
 */
export function splitFileSections(text) {
  return text.split(/^(?=diff --git )/m).filter((section) => section.startsWith('diff --git '));
}

/** The escapes git uses inside a C-quoted path: \a \b \t \n \v \f \r \" and a backslash. */
const C_ESCAPES = new Map([
  ['a', 7],
  ['b', 8],
  ['t', 9],
  ['n', 10],
  ['v', 11],
  ['f', 12],
  ['r', 13],
  ['"', 34],
  ['\\', 92],
]);

/**
 * A path as git writes it. A name with unusual characters is C-quoted, and its octal escapes are the bytes
 * of its UTF-8 name: `"caf\303\251.md"` is `café.md`. A plain name is returned as it is.
 * @param {string} text
 * @returns {string}
 */
export function unquoteName(text) {
  if (text.length < 2 || !text.startsWith('"') || !text.endsWith('"')) return text;
  const inner = text.slice(1, -1);
  /** @type {number[]} */
  const bytes = [];
  let i = 0;
  while (i < inner.length) {
    if (inner[i] === '\\' && i + 1 < inner.length) {
      const octal = /^[0-7]{3}/.exec(inner.slice(i + 1, i + 4));
      if (octal !== null) {
        bytes.push(Number.parseInt(octal[0], 8));
        i += 4;
        continue;
      }
      const escape = C_ESCAPES.get(inner[i + 1]);
      if (escape !== undefined) {
        bytes.push(escape);
        i += 2;
        continue;
      }
    }
    const symbol = String.fromCodePoint(/** @type {number} */ (inner.codePointAt(i)));
    bytes.push(...Buffer.from(symbol, 'utf8'));
    i += symbol.length;
  }
  return Buffer.from(bytes).toString('utf8');
}

/** The lines of a section before its first hunk. A section without a hunk (binary, mode only) is all header. */
function headerLines(section) {
  const lines = section.split('\n');
  const hunk = lines.findIndex((line) => line.startsWith('@@'));
  return hunk === -1 ? lines : lines.slice(0, hunk);
}

/**
 * A name from a `---` or `+++` line, without its `a/` or `b/` prefix; null for /dev/null. Git ends a name
 * that holds a space with a tab, which is not part of the name.
 * @param {string} text
 * @param {'a/' | 'b/'} prefix
 * @returns {string | null}
 */
function sideName(text, prefix) {
  if (text === '/dev/null') return null;
  const name = unquoteName(text.endsWith('\t') ? text.slice(0, -1) : text);
  return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

/**
 * The new name on a `diff --git a/<old> b/<new>` line, for a section that has no `---` or `+++` line.
 * @param {string} line
 * @returns {string | null}
 */
function gitLineNewName(line) {
  if (!line.startsWith('diff --git ')) return null;
  const rest = line.slice('diff --git '.length);
  const quoted = /^("(?:[^"\\]|\\.)*") ("(?:[^"\\]|\\.)*")$/.exec(rest);
  if (quoted !== null) return sideName(quoted[2], 'b/');
  // The same name on both sides is `a/P b/P`, so the length of the line says where the second name starts.
  const half = (rest.length - 5) / 2;
  if (
    Number.isInteger(half) &&
    half > 0 &&
    rest.startsWith('a/') &&
    rest.slice(2 + half, 5 + half) === ' b/' &&
    rest.slice(2, 2 + half) === rest.slice(5 + half)
  ) {
    return rest.slice(5 + half);
  }
  // Two different names (a rename without content change): the first ` b/` splits them. That is wrong
  // only when the old name itself holds ` b/`.
  const split = rest.indexOf(' b/');
  return split === -1 ? null : rest.slice(split + 3);
}

/**
 * The repo path a file section is about: its new path, or its old path for a deletion. A rename without
 * content change has only `rename to`; a binary or mode-only section has neither `---` nor `+++` and takes
 * its path from the `diff --git` line.
 * @param {string} section
 * @returns {string}
 */
export function sectionPath(section) {
  const lines = headerLines(section);
  let minus;
  let plus;
  let renameTo;
  for (const line of lines) {
    if (line.startsWith('--- ')) minus = sideName(line.slice(4), 'a/');
    else if (line.startsWith('+++ ')) plus = sideName(line.slice(4), 'b/');
    else if (line.startsWith('rename to ')) renameTo = unquoteName(line.slice(10));
  }
  // null is /dev/null: a deletion has no new side, an addition no old one.
  return plus ?? renameTo ?? minus ?? gitLineNewName(lines[0] ?? '') ?? lines[0] ?? '';
}

/** A binary change: git prints no text for it, only a line that says so. */
function isBinarySection(section) {
  return headerLines(section).some((line) => line === 'GIT binary patch' || /^Binary files .* differ$/.test(line));
}

/**
 * Why a file is not sent to the model, or undefined. Lockfiles, generated output and binary diffs carry no
 * text worth reading line by line; every other file is read.
 * @param {string} path
 * @param {boolean} binary
 * @returns {'binary' | 'lockfile' | 'generated' | undefined}
 */
export function skipReason(path, binary) {
  if (binary) return 'binary';
  const base = path.slice(path.lastIndexOf('/') + 1);
  if (base === 'package-lock.json' || base === 'pnpm-lock.yaml' || base.endsWith('.lock')) return 'lockfile';
  if (path.startsWith('.astro/') || path.startsWith('dist/') || base.endsWith('.min.js') || base.endsWith('.map')) {
    return 'generated';
  }
  return undefined;
}

/** @param {string} text */
function countLines(text) {
  if (text === '') return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

/**
 * The chunks of one file section, each at most `max` characters. A section within the limit is one chunk.
 * A longer one is split on its hunks, and each chunk repeats the file header (the lines before the first
 * hunk), so that every chunk names its file. A hunk longer than a chunk is split on lines, and a line longer
 * than a chunk is cut.
 * @param {string} section
 * @param {number} [max]
 * @returns {string[]}
 */
export function chunkSection(section, max = MAX_CHUNK_CHARS) {
  if (section.length <= max) return [section];
  const lines = section.split(/(?<=\n)/);
  const firstHunk = lines.findIndex((line) => line.startsWith('@@'));
  const header = firstHunk === -1 ? '' : lines.slice(0, firstHunk).join('');
  // A header longer than half a chunk is not repeated: it then starts the body of the first chunk.
  const repeated = header.length <= max / 2 ? header : '';
  const body = repeated === '' ? lines : lines.slice(firstHunk);
  const room = max - repeated.length;
  /** @type {string[]} */
  const chunks = [];
  let current = '';
  for (const unit of hunkUnits(body, room)) {
    if (current !== '' && current.length + unit.length > room) {
      chunks.push(repeated + current);
      current = '';
    }
    current += unit;
  }
  if (current !== '') chunks.push(repeated + current);
  return chunks;
}

/**
 * The hunks of a section, one unit each (the header lines are the first unit). A unit longer than `room`
 * is split, so that every unit fits.
 * @param {string[]} lines the lines, each with its line end
 * @param {number} room
 * @returns {string[]}
 */
function hunkUnits(lines, room) {
  /** @type {string[]} */
  const units = [];
  let unit = '';
  for (const line of lines) {
    if (unit !== '' && line.startsWith('@@')) {
      units.push(unit);
      unit = '';
    }
    unit += line;
  }
  if (unit !== '') units.push(unit);
  return units.flatMap((text) => (text.length <= room ? [text] : splitLong(text, room)));
}

/**
 * Pieces of at most `room` characters: whole lines where they fit, and cut by characters where one line
 * does not fit.
 * @param {string} text
 * @param {number} room
 * @returns {string[]}
 */
function splitLong(text, room) {
  /** @type {string[]} */
  const pieces = [];
  let piece = '';
  for (const line of text.split(/(?<=\n)/)) {
    if (line.length > room) {
      if (piece !== '') pieces.push(piece);
      piece = '';
      pieces.push(...cutPieces(line, room));
      continue;
    }
    if (piece.length + line.length > room) {
      pieces.push(piece);
      piece = '';
    }
    piece += line;
  }
  if (piece !== '') pieces.push(piece);
  return pieces;
}

/**
 * Cuts text into pieces of at most `room` characters, never between the two halves of a surrogate pair.
 * @param {string} text
 * @param {number} room
 * @returns {string[]}
 */
function cutPieces(text, room) {
  /** @type {string[]} */
  const pieces = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + room);
    const code = text.charCodeAt(end - 1);
    if (end < text.length && code >= 0xd800 && code <= 0xdbff) end -= 1;
    end = Math.max(end, start + 1);
    pieces.push(text.slice(start, end));
    start = end;
  }
  return pieces;
}

/**
 * The index the model reads first (diff/index.json) and the chunk files, built from the whole since diff.
 * Every file section gets an entry: a skipped file has no chunks, and every other file has one or more.
 * `reviewFiles` lists the files the review must account for, at most MAX_REVIEW_FILES of them.
 * @param {string} text the since diff, whole
 * @param {number} [max]
 * @returns {{
 *   index: { files: Array<{ path: string, chunks: string[], lines: number, chars: number, skipped?: string }> },
 *   chunks: Array<{ name: string, text: string }>,
 *   reviewFiles: string[],
 *   reviewFilesTruncated: boolean,
 *   strayText: boolean,
 * }}
 */
export function buildReviewIndex(text, max = MAX_CHUNK_CHARS) {
  /** @type {Array<{ path: string, chunks: string[], lines: number, chars: number, skipped?: string }>} */
  const files = [];
  /** @type {Array<{ name: string, text: string }>} */
  const chunks = [];
  /** @type {Set<string>} */
  const reviewed = new Set();
  const sections = splitFileSections(text);
  for (let n = 0; n < sections.length; n += 1) {
    const section = sections[n];
    const path = sectionPath(section);
    /** @type {{ path: string, chunks: string[], lines: number, chars: number, skipped?: string }} */
    const entry = { path, chunks: [], lines: countLines(section), chars: section.length };
    const reason = skipReason(path, isBinarySection(section));
    if (reason !== undefined) {
      entry.skipped = reason;
    } else {
      const prefix = String(n + 1).padStart(3, '0');
      chunkSection(section, max).forEach((part, k) => {
        const name = `${prefix}-${k + 1}.diff`;
        chunks.push({ name, text: part });
        entry.chunks.push(`diff/${name}`);
      });
      reviewed.add(path);
    }
    files.push(entry);
  }
  const paths = [...reviewed];
  return {
    index: { files },
    chunks,
    reviewFiles: paths.slice(0, MAX_REVIEW_FILES),
    reviewFilesTruncated: paths.length > MAX_REVIEW_FILES,
    strayText: text.trim() !== '' && !text.trimStart().startsWith('diff --git '),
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
 * The GITHUB_OUTPUT lines. The multiline values (the file list and the prompt) are closed by random
 * delimiters that their text cannot contain. The prompt comes last, so its block closes the file.
 * @param {{
 *   headSha: string,
 *   skipModel: boolean,
 *   threadCount: number,
 *   prompt: string,
 *   reviewFiles: string[],
 *   reviewFilesTruncated: boolean,
 * }} values
 * @returns {string}
 */
function outputLines({ headSha, skipModel, threadCount, prompt, reviewFiles, reviewFilesTruncated }) {
  return [
    `head_sha=${headSha}`,
    `skip_model=${skipModel}`,
    `thread_count=${threadCount}`,
    `review_files_truncated=${reviewFilesTruncated}`,
    heredoc('review_files', JSON.stringify(reviewFiles)),
    heredoc('prompt', prompt),
    '',
  ].join('\n');
}

/**
 * One multiline GITHUB_OUTPUT value: `name<<DELIMITER`, the value, then the delimiter on its own line.
 * @param {string} name
 * @param {string} value
 * @returns {string}
 */
function heredoc(name, value) {
  let delimiter;
  do {
    delimiter = `${DELIMITER_PREFIX}${randomBytes(8).toString('hex')}`;
  } while (value.includes(delimiter));
  return `${name}<<${delimiter}\n${value}\n${delimiter}`;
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
