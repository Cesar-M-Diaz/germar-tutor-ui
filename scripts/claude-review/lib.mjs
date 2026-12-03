/**
 * Shared helpers for the Claude PR review pipeline (.github/workflows/claude-review.yml).
 *
 * collect.mjs (job `verify`, read-only token) gathers the PR context for the model; apply.mjs (job
 * `apply`, write token, always the copy from main) validates the model's verdict and does every
 * GitHub write. Both import this module. No dependencies; needs Node 22.
 *
 * Trust model: the model reads text written by other people (code, PR description, replies), so its
 * output is untrusted. Everything it wrote goes through `sanitizeModelText` before it is published,
 * and only comments by our own bot (`isOurBot*`) carrying our markers count as review state.
 */

import * as nodeFs from 'node:fs';

export const API = 'https://api.github.com';
export const LABEL = 'claude-review';
export const STATUS_CONTEXT = 'Claude review';
export const DEFAULT_OUT_DIR = '.review-context';
export const PAGE_SIZE = 100;
/** Findings published per round; the prompt and the JSON schema use the same number. */
export const MAX_FINDINGS = 15;
/** Changed files the review lists (REVIEW_FILES, files_reviewed). A PR with more blocks; the workflow schema uses this number too. */
export const MAX_REVIEW_FILES = 500;
export const MAX_ERROR_BODY = 300;

/** Our bot: GITHUB_TOKEN writes as the GitHub Actions app. */
export const BOT_LOGIN_GRAPHQL = 'github-actions';
export const BOT_LOGIN_REST = 'github-actions[bot]';

/** Hidden marker at the start of every inline finding we post. Model text can never contain `<!--`. */
export const FINDING_MARKER = '<!-- claude-review:finding -->';
const SUMMARY_MARKER_RE = /<!-- claude-review head=([0-9a-f]{40}) -->/;

/** Review-comment authors whose replies reach the model (GraphQL `authorAssociation`). */
export const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

export const SHA_RE = /^[0-9a-f]{40}$/;
const REPO_RE = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;
const PR_NUMBER_RE = /^[1-9][0-9]*$/;

/** Limits for model-written text, in characters. */
export const LIMITS = Object.freeze({
  summary: 3000,
  note: 1000,
  title: 200,
  body: 4000,
});

export class GitHubError extends Error {
  /**
   * @param {string} message
   * @param {number} status
   */
  constructor(message, status) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

/**
 * @typedef {{ ok: boolean, status: number, text: () => Promise<string> }} FetchResponseLike
 * @typedef {(url: string, init: { method: string, headers: Record<string, string>, body?: string }) => Promise<FetchResponseLike>} FetchLike
 * @typedef {{
 *   readFileSync: (path: string, encoding: 'utf8') => string,
 *   writeFileSync: (path: string, data: string) => void,
 *   mkdirSync: (path: string, options?: { recursive?: boolean }) => unknown,
 *   appendFileSync: (path: string, data: string) => void,
 * }} FsLike
 * @typedef {{
 *   env?: Record<string, string | undefined>,
 *   fetchImpl?: FetchLike,
 *   log?: (line: string) => void,
 *   fs?: FsLike,
 * }} MainDeps
 * @typedef {{
 *   token: string,
 *   owner: string,
 *   repo: string,
 *   number: number,
 *   env: Record<string, string | undefined>,
 *   fetchImpl: FetchLike,
 *   fs: FsLike,
 *   log: (line: string) => void,
 * }} Ctx
 */

/**
 * Builds the context shared by collect and apply from the environment: GITHUB_TOKEN,
 * GITHUB_REPOSITORY (owner/repo) and PR_NUMBER are required. Logs never carry the token.
 * @param {MainDeps} deps
 * @returns {Ctx}
 */
export function createContext(deps = {}) {
  const env = deps.env ?? process.env;
  const token = requiredEnv(env, 'GITHUB_TOKEN');
  const match = REPO_RE.exec(requiredEnv(env, 'GITHUB_REPOSITORY'));
  if (match === null) throw new Error('GITHUB_REPOSITORY must look like owner/repo');
  const prNumber = requiredEnv(env, 'PR_NUMBER');
  if (!PR_NUMBER_RE.test(prNumber)) throw new Error('PR_NUMBER must be a positive integer');
  const emit = deps.log ?? console.log;
  return {
    token,
    owner: match[1],
    repo: match[2],
    number: Number(prNumber),
    env,
    fetchImpl: deps.fetchImpl ?? fetch,
    fs: deps.fs ?? nodeFs,
    log: (line) => emit(scrub(line, token)),
  };
}

/**
 * One GitHub REST or GraphQL call. JSON in and out unless `accept` asks for another media type, in
 * which case the raw text is returned. A non-2xx answer throws a GitHubError whose message holds the
 * method, path, status and the start of the body, with the token redacted.
 * @param {Ctx} ctx
 * @param {string} method
 * @param {string} path path below https://api.github.com
 * @param {unknown} [body]
 * @param {{ accept?: string }} [options]
 * @returns {Promise<any>}
 */
export async function send(ctx, method, path, body, options = {}) {
  const accept = options.accept ?? 'application/vnd.github+json';
  /** @type {Record<string, string>} */
  const headers = {
    Authorization: `Bearer ${ctx.token}`,
    Accept: accept,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'claude-review',
  };
  /** @type {{ method: string, headers: Record<string, string>, body?: string }} */
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await ctx.fetchImpl(`${API}${path}`, init);
  const text = await res.text();
  if (!res.ok) {
    const snippet = scrub(text, ctx.token).slice(0, MAX_ERROR_BODY);
    throw new GitHubError(`GitHub API ${method} ${path} failed with HTTP ${res.status}: ${snippet}`, res.status);
  }
  if (accept !== 'application/vnd.github+json') return text;
  return text === '' ? null : JSON.parse(text);
}

/**
 * @param {Ctx} ctx
 * @param {string} query
 * @param {Record<string, unknown>} variables
 * @returns {Promise<any>} the `data` member of the response
 */
export async function graphql(ctx, query, variables) {
  const json = await send(ctx, 'POST', '/graphql', { query, variables });
  if (Array.isArray(json?.errors) && json.errors.length > 0) {
    const messages = json.errors.map((/** @type {{ message?: string }} */ e) => String(e?.message ?? 'unknown error'));
    throw new Error(`GitHub GraphQL request failed: ${scrub(messages.join('; '), ctx.token).slice(0, MAX_ERROR_BODY)}`);
  }
  return json?.data;
}

/**
 * Whether a GraphQL actor (`author { __typename login }`) is our bot. A user named
 * "github-actions" is not: the type must be Bot.
 * @param {{ __typename?: string, login?: string } | null | undefined} author
 * @returns {boolean}
 */
export function isOurBotGraphql(author) {
  return author?.__typename === 'Bot' && author.login === BOT_LOGIN_GRAPHQL;
}

/**
 * Whether a REST user object (`user { type login }`) is our bot.
 * @param {{ type?: string, login?: string } | null | undefined} user
 * @returns {boolean}
 */
export function isOurBotRest(user) {
  return user?.type === 'Bot' && user.login === BOT_LOGIN_REST;
}

/**
 * Whether a GraphQL review thread is an open thread started by one of our findings: unresolved,
 * first comment by our bot and carrying FINDING_MARKER. Threads from people or other bots never
 * count as review state.
 * @param {{ isResolved?: boolean, comments?: { nodes?: Array<{ author?: { __typename?: string, login?: string } | null, body?: string | null } | null> } } | null | undefined} thread
 * @returns {boolean}
 */
export function isOurOpenThread(thread) {
  if (!thread || thread.isResolved !== false) return false;
  const first = thread.comments?.nodes?.[0];
  return !!first && isOurBotGraphql(first.author) && (first.body ?? '').startsWith(FINDING_MARKER);
}

/**
 * The hidden marker that opens the summary comment of a review of `sha`. The newest one posted by
 * our bot tells collect which commit was reviewed last.
 * @param {string} sha
 * @returns {string}
 */
export function summaryMarker(sha) {
  if (!SHA_RE.test(sha)) throw new Error('summaryMarker needs a 40-character lowercase commit SHA');
  return `<!-- claude-review head=${sha} -->`;
}

/**
 * The SHA in a summary marker, or null.
 * @param {string | null | undefined} body
 * @returns {string | null}
 */
export function readSummaryMarker(body) {
  const match = SUMMARY_MARKER_RE.exec(body ?? '');
  return match === null ? null : match[1];
}

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bsk-ant-[A-Za-z0-9_-]{10,}/g,
  /\bsk-or-[A-Za-z0-9_-]{10,}/g,
  /\bsk-[A-Za-z0-9]{32,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g,
];

/**
 * Replaces anything that looks like a credential with `[redacted]`.
 * @param {string} text
 * @returns {string}
 */
export function redactSecrets(text) {
  let out = text;
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, '[redacted]');
  return out;
}

/** Fenced code blocks (closed, or open until the end) and inline code spans. */
const CODE_RE = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|(?![\s\S]))|(`+)[^`\n]+?\2/gm;

/**
 * Applies `fn` to the parts of `text` outside code. Code is published verbatim: a ```suggestion block
 * is committed as is, so it must not get invisible characters, and mentions in code never notify.
 * @param {string} text
 * @param {(prose: string) => string} fn
 * @returns {string}
 */
function mapOutsideCode(text, fn) {
  let out = '';
  let last = 0;
  for (const match of text.matchAll(CODE_RE)) {
    const index = /** @type {number} */ (match.index);
    out += fn(text.slice(last, index)) + match[0];
    last = index + match[0].length;
  }
  return out + fn(text.slice(last));
}

/**
 * Makes model-written text safe to publish: drops control and bidi characters, redacts credentials,
 * breaks `<!--` everywhere (so it can never forge one of our markers or hide text), and outside code
 * drops images, shows the target of every link and breaks `@mentions` (no pings). Cuts the result to
 * `maxLength` characters. Non-strings become ''.
 * @param {unknown} value
 * @param {number} maxLength
 * @returns {string}
 */
export function sanitizeModelText(value, maxLength) {
  if (typeof value !== 'string') return '';
  // Bounded work: nothing past the limit (plus slack for the replacements) is ever published.
  let text = value
    .slice(0, maxLength * 2 + 1000)
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩]/g, '');
  text = redactSecrets(text);
  text = text.replace(/<!--/g, '&lt;!--');
  text = mapOutsideCode(text, (prose) =>
    prose
      .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, '[image removed]')
      .replace(/\[([^\]\n]*)\]\(([^)\s]*)\)/g, '$1 ($2)')
      .replace(/(^|[^A-Za-z0-9_])@(?=[A-Za-z0-9])/g, '$1@​'),
  );
  text = text.trim();
  if (text.length > maxLength) text = `${text.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
  return text;
}

/**
 * Replaces every occurrence of the token. Logs and error messages must never carry it.
 * @param {string} text
 * @param {string} token
 * @returns {string}
 */
export function scrub(text, token) {
  return token === '' ? text : text.split(token).join('[redacted]');
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} name
 * @returns {string} the trimmed value
 */
export function requiredEnv(env, name) {
  const value = (env[name] ?? '').trim();
  if (value === '') throw new Error(`Missing required environment variable ${name}`);
  return value;
}

/**
 * @param {unknown} err
 * @param {number} status
 * @returns {boolean}
 */
export function isStatus(err, status) {
  return err instanceof GitHubError && err.status === status;
}

/**
 * @param {unknown} err
 * @returns {string}
 */
export function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
export function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {string | undefined | null} iso
 * @returns {number} epoch milliseconds, or 0 when missing or invalid
 */
export function timeOf(iso) {
  const time = Date.parse(iso ?? '');
  return Number.isNaN(time) ? 0 : time;
}
