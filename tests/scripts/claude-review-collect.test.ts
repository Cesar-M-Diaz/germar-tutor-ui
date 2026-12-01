import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FINDING_MARKER, summaryMarker } from '../../scripts/claude-review/lib.mjs';
import { main } from '../../scripts/claude-review/collect.mjs';

const TOKEN = 'ghs_TEST_TOKEN_MUST_NEVER_APPEAR_0123';
const BASE = '1'.repeat(40);
const HEAD = '2'.repeat(40);
const OLD = '3'.repeat(40);
const NEWEST = '4'.repeat(40);
const ORIGINAL = '5'.repeat(40);
const MOVED = '6'.repeat(40);
const SPOOFED = '7'.repeat(40);
const OTHER_BOT = '8'.repeat(40);

const API = 'https://api.github.com';
const REPO = `${API}/repos/acme/widgets`;
const GRAPHQL_URL = `${API}/graphql`;
const PROMPT_PATH = '/virtual/prompt.md';
const GITHUB_OUTPUT = '/virtual/github-output';

const ENV: Record<string, string | undefined> = {
  GITHUB_TOKEN: TOKEN,
  GITHUB_REPOSITORY: 'acme/widgets',
  PR_NUMBER: '42',
  HEAD_SHA: HEAD,
  OUT_DIR: 'review',
  GITHUB_OUTPUT,
};

const PR_DIFF = 'diff --git a/src/a.ts b/src/a.ts\n+const a = 1;\n';
const SINCE_DIFF = 'diff --git a/src/a.ts b/src/a.ts\n+const b = 2;\n';
const FILES = [
  { filename: 'src/a.ts', status: 'modified', additions: 1, deletions: 0 },
  { filename: 'src/new.ts', status: 'renamed', additions: 2, deletions: 1, previous_filename: 'src/old.ts' },
];
const TEMPLATE = `<!--
Header for the tests: {{PLACEHOLDERS}} is removed together with this comment.
-->
You are reviewing pull request #{{PR_NUMBER}} of {{REPOSITORY}} at commit {{HEAD_SHA}}. This is {{MODE_TEXT}}

Read .review-context/meta.json; the head is {{HEAD_SHA}}.
`;

const BOT = { __typename: 'Bot', login: 'github-actions' };
const BOT_REST = { type: 'Bot', login: 'github-actions[bot]' };
const DEV = { __typename: 'User', login: 'dev' };

// ---------------------------------------------------------------------------
// Fakes: a fetch that routes on method and URL, and an in-memory fs.
// ---------------------------------------------------------------------------

interface Reply {
  status?: number;
  json?: unknown;
  text?: string;
}

interface Api {
  /** Overrides of the pullRequest fields; null means there is no such PR. */
  pr?: Record<string, unknown> | null;
  threads?: unknown[];
  hasNextPage?: boolean;
  graphqlErrors?: Array<{ message: string }>;
  /** Issue comment pages, page 1 first. */
  commentPages?: unknown[][];
  /** PR file pages, page 1 first. */
  filePages?: unknown[][];
  /** Compare replies keyed by `base...head`. */
  compare?: Record<string, Reply>;
}

interface Call {
  method: string;
  url: string;
  accept: string | undefined;
  body: any;
}

function graphqlData(api: Api) {
  if (api.graphqlErrors !== undefined) return { errors: api.graphqlErrors };
  if (api.pr === null) return { data: { repository: { pullRequest: null } } };
  const pullRequest = {
    baseRefOid: BASE,
    headRefOid: HEAD,
    title: 'Add widget',
    body: 'Describes the widget.',
    ...(api.pr ?? {}),
    reviewThreads: { pageInfo: { hasNextPage: api.hasNextPage ?? false }, nodes: api.threads ?? [] },
  };
  return { data: { repository: { pullRequest } } };
}

function route(api: Api, method: string, url: string): Reply | undefined {
  if (method === 'POST' && url === GRAPHQL_URL) return { json: graphqlData(api) };
  if (method !== 'GET' || !url.startsWith(REPO)) return undefined;
  const { pathname, searchParams } = new URL(url);
  const page = Number(searchParams.get('page') ?? '1');
  const path = pathname.slice('/repos/acme/widgets'.length);
  if (path === '/issues/42/comments') return { json: (api.commentPages ?? [[]])[page - 1] ?? [] };
  if (path === '/pulls/42/files') return { json: (api.filePages ?? [FILES])[page - 1] ?? [] };
  if (path.startsWith('/compare/')) {
    const range = path.slice('/compare/'.length);
    return api.compare?.[range] ?? (range === `${BASE}...${HEAD}` ? { text: PR_DIFF } : undefined);
  }
  return undefined;
}

function fakeGitHub(api: Api) {
  const calls: Call[] = [];
  const fetchImpl = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({
      method: init.method,
      url,
      accept: init.headers.Accept,
      body: init.body === undefined ? undefined : JSON.parse(init.body),
    });
    // An unrouted call answers 599, so it fails the run and the test notices it.
    const reply = route(api, init.method, url) ?? { status: 599, text: `unrouted ${init.method} ${url}` };
    const status = reply.status ?? 200;
    const text = reply.json !== undefined ? JSON.stringify(reply.json) : (reply.text ?? '');
    return { ok: status >= 200 && status < 300, status, text: async () => text };
  };
  return { calls, fetchImpl };
}

function fakeFs(initial: Record<string, string>) {
  const files = new Map<string, string>(Object.entries(initial));
  const dirs = new Set<string>();
  const fs = {
    readFileSync(path: string): string {
      const text = files.get(path);
      if (text === undefined) throw new Error(`ENOENT: ${path}`);
      return text;
    },
    writeFileSync(path: string, data: string): void {
      files.set(path, data);
    },
    mkdirSync(path: string): void {
      dirs.add(path);
    },
    appendFileSync(path: string, data: string): void {
      files.set(path, (files.get(path) ?? '') + data);
    },
  };
  return { fs, files, dirs };
}

/** Runs main with the fakes and returns what it touched. */
async function run(env: Record<string, string | undefined> = {}, api: Api = {}, template = TEMPLATE) {
  const github = fakeGitHub(api);
  const disk = fakeFs({ [PROMPT_PATH]: template });
  const logs: string[] = [];
  await main({
    env: { ...ENV, ...env },
    fetchImpl: github.fetchImpl,
    fs: disk.fs,
    log: (line) => logs.push(line),
    promptPath: PROMPT_PATH,
  });
  return { calls: github.calls, files: disk.files, dirs: disk.dirs, logs };
}

function out(files: Map<string, string>, name: string): string {
  const text = files.get(`review/${name}`);
  if (text === undefined) throw new Error(`review/${name} was not written`);
  return text;
}

function outJson(files: Map<string, string>, name: string): any {
  return JSON.parse(out(files, name));
}

/** The `prompt` multiline output: the text between its heredoc lines. */
function promptOutput(files: Map<string, string>): string {
  const text = files.get(GITHUB_OUTPUT) ?? '';
  const match = /prompt<<(CLAUDE_REVIEW_EOF_[0-9a-f]{16})\n([\s\S]*)\n\1\n$/.exec(text);
  if (match === null) throw new Error(`no prompt block in ${JSON.stringify(text.slice(0, 200))}`);
  return match[2];
}

/** Lines passed to console.error since the test started. */
function printed(): string {
  return vi
    .mocked(console.error)
    .mock.calls.map((args) => args.map((arg) => String(arg)).join(' '))
    .join('\n');
}

function botComment(body: string, createdAt: string) {
  return { user: BOT_REST, body, created_at: createdAt };
}

function reply(databaseId: number, author: object, authorAssociation: string, body: string, createdAt: string) {
  return { databaseId, author, authorAssociation, body, createdAt };
}

/** A GraphQL review thread. The first comment is repeated among the replies, as GraphQL returns it. */
function finding(id: string, first: Record<string, unknown> = {}, replies: unknown[] = [], over: Record<string, unknown> = {}) {
  const opener = {
    databaseId: 101,
    author: BOT,
    body: `${FINDING_MARKER}\n**Bug**: the filter ignores the empty case.`,
    diffHunk: '@@ -1,2 +1,2 @@',
    url: 'https://github.com/acme/widgets/pull/42#discussion_r101',
    createdAt: '2026-01-01T10:00:00Z',
    originalCommit: { oid: ORIGINAL },
    ...first,
  };
  return {
    id,
    isResolved: false,
    isOutdated: false,
    path: 'src/a.ts',
    line: 12,
    originalLine: 10,
    comments: { nodes: [opener] },
    replies: { nodes: [opener, ...replies] },
    ...over,
  };
}

let savedExitCode: typeof process.exitCode;

beforeEach(() => {
  savedExitCode = process.exitCode;
  process.exitCode = undefined;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = savedExitCode;
});

describe('main', () => {
  it('collects an initial review: the PR diff is the since diff, the prompt is filled, outputs are written', async () => {
    const { calls, files, dirs, logs } = await run();
    expect(process.exitCode).toBeUndefined();
    expect(dirs.has('review')).toBe(true);

    expect(out(files, 'threads.json')).toBe('[]\n');
    expect(outJson(files, 'meta.json')).toEqual({
      pr_number: 42,
      head_sha: HEAD,
      base_sha: BASE,
      last_reviewed_sha: BASE,
      last_reviewed_source: 'base',
      mode: 'initial',
      thread_count: 0,
      dropped_replies: 0,
      pr_diff_truncated: false,
      since_diff_truncated: false,
      head_moved: false,
    });
    expect(out(files, 'pr.md')).toBe('# Add widget\n\nDescribes the widget.');
    expect(out(files, 'pr.diff')).toBe(PR_DIFF);
    expect(out(files, 'since.diff')).toBe(PR_DIFF);
    expect(outJson(files, 'files.json')).toEqual([
      { path: 'src/a.ts', status: 'modified', additions: 1, deletions: 0, previous_path: null },
      { path: 'src/new.ts', status: 'renamed', additions: 2, deletions: 1, previous_path: 'src/old.ts' },
    ]);

    // Only reads reached GitHub, and the diffs asked for the raw diff media type.
    expect(calls.every((call) => call.method === 'GET' || call.url === GRAPHQL_URL)).toBe(true);
    expect(calls[0]).toMatchObject({
      url: GRAPHQL_URL,
      body: { variables: { owner: 'acme', name: 'widgets', number: 42 } },
    });
    const compares = calls.filter((call) => call.url.includes('/compare/'));
    expect(compares).toHaveLength(1);
    expect(compares[0].accept).toBe('application/vnd.github.diff');

    const prompt = promptOutput(files);
    expect(prompt).toBe(
      `You are reviewing pull request #42 of acme/widgets at commit ${HEAD}. This is the first review of this PR.\n\nRead .review-context/meta.json; the head is ${HEAD}.\n`,
    );
    expect(prompt).not.toContain('Header for the tests');
    expect(prompt).not.toContain('{{');

    const output = files.get(GITHUB_OUTPUT) ?? '';
    expect(output).toMatch(
      new RegExp(`^head_sha=${HEAD}\\nskip_model=false\\nthread_count=0\\nprompt<<CLAUDE_REVIEW_EOF_[0-9a-f]{16}\\n`),
    );
    expect(logs).toEqual([`PR #42 mode=initial threads=0 last_reviewed=${BASE.slice(0, 7)} (base) skip_model=false`]);
  });

  it('takes the newest marker from our bot and ignores the same marker from anyone else', async () => {
    const commentPages = [
      [
        botComment(`${summaryMarker(NEWEST)}\n## Review`, '2026-02-01T00:00:00Z'),
        botComment(`${summaryMarker(OLD)}\n## Review`, '2026-01-01T00:00:00Z'),
        { user: { type: 'User', login: 'github-actions[bot]' }, body: summaryMarker(SPOOFED), created_at: '2026-03-01T00:00:00Z' },
        { user: { type: 'Bot', login: 'dependabot[bot]' }, body: summaryMarker(OTHER_BOT), created_at: '2026-04-01T00:00:00Z' },
      ],
    ];
    const { calls, files } = await run({}, { commentPages, compare: { [`${NEWEST}...${HEAD}`]: { text: SINCE_DIFF } } });
    expect(process.exitCode).toBeUndefined();
    expect(outJson(files, 'meta.json')).toMatchObject({
      last_reviewed_sha: NEWEST,
      last_reviewed_source: 'marker',
      mode: 're-review',
    });
    expect(out(files, 'since.diff')).toBe(SINCE_DIFF);
    expect(calls.some((call) => call.url === `${REPO}/compare/${NEWEST}...${HEAD}`)).toBe(true);
  });

  it('skips the model when the last review was of this head and no thread is open', async () => {
    const commentPages = [[botComment(`${summaryMarker(HEAD)}\n## Review`, '2026-02-01T00:00:00Z')]];
    const { calls, files, logs } = await run({}, { commentPages });
    expect(process.exitCode).toBeUndefined();
    expect(out(files, 'since.diff')).toBe('');
    expect(outJson(files, 'meta.json')).toMatchObject({ last_reviewed_sha: HEAD, mode: 're-review', thread_count: 0 });
    // Only the PR diff was fetched; nothing is compared against the head itself.
    expect(calls.filter((call) => call.url.includes('/compare/'))).toHaveLength(1);
    expect(files.get(GITHUB_OUTPUT)).toContain('skip_model=true\n');
    expect(logs.at(-1)).toContain('skip_model=true');
  });

  it.each([404, 422])('falls back to the whole PR diff when the last reviewed commit is gone (HTTP %i)', async (status) => {
    const commentPages = [[botComment(`${summaryMarker(OLD)}\n## Review`, '2026-01-01T00:00:00Z')]];
    const { files } = await run({}, { commentPages, compare: { [`${OLD}...${HEAD}`]: { status, text: 'No merge base' } } });
    expect(process.exitCode).toBeUndefined();
    expect(outJson(files, 'meta.json')).toMatchObject({
      last_reviewed_sha: OLD,
      last_reviewed_source: 'base-fallback',
      mode: 're-review',
      since_diff_truncated: false,
    });
    expect(out(files, 'since.diff')).toBe(PR_DIFF);
    // The prompt must not claim since.diff only holds the changes after OLD.
    expect(promptOutput(files)).toContain('rewrote the PR history');
  });

  it('fails on a compare error other than 404 or 422, and never prints the token', async () => {
    const commentPages = [[botComment(`${summaryMarker(OLD)}\n## Review`, '2026-01-01T00:00:00Z')]];
    await run({}, { commentPages, compare: { [`${OLD}...${HEAD}`]: { status: 500, text: `boom ${TOKEN}` } } });
    expect(process.exitCode).toBe(1);
    expect(printed()).toContain('HTTP 500');
    expect(printed()).not.toContain(TOKEN);
  });

  it('keeps only our open findings, strips the marker, and keeps the replies that count', async () => {
    const replies = [
      reply(106, { __typename: 'User', login: 'maint' }, 'MEMBER', 'Yes, it fails with the empty case', '2026-01-03T09:00:00Z'),
      reply(102, DEV, 'OWNER', 'I will fix it tomorrow', '2026-01-02T10:00:00Z'),
      reply(103, { __typename: 'User', login: 'drive-by' }, 'NONE', 'pff', '2026-01-02T11:00:00Z'),
      reply(104, BOT, 'NONE', 'Bot reply', '2026-01-02T12:00:00Z'),
      reply(105, { __typename: 'User', login: 'newbie' }, 'FIRST_TIME_CONTRIBUTOR', 'me too', '2026-01-02T13:00:00Z'),
    ];
    const threads = [
      finding('PRRT_open', {}, replies),
      finding('PRRT_resolved', {}, [], { isResolved: true }),
      finding('PRRT_user', { author: { __typename: 'User', login: 'alice' } }),
      finding('PRRT_no_marker', { body: 'Bug without marker' }),
    ];
    const { files } = await run({}, { threads });
    expect(process.exitCode).toBeUndefined();

    const records = outJson(files, 'threads.json');
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      thread_id: 'PRRT_open',
      path: 'src/a.ts',
      line: 12,
      original_line: 10,
      is_outdated: false,
      original_commit: ORIGINAL,
      body: '**Bug**: the filter ignores the empty case.',
      diff_hunk: '@@ -1,2 +1,2 @@',
      url: 'https://github.com/acme/widgets/pull/42#discussion_r101',
      dropped_replies: 2,
      replies: [
        { author: 'dev', association: 'OWNER', body: 'I will fix it tomorrow', created_at: '2026-01-02T10:00:00Z' },
        { author: 'github-actions', association: 'NONE', body: 'Bot reply', created_at: '2026-01-02T12:00:00Z' },
        { author: 'maint', association: 'MEMBER', body: 'Yes, it fails with the empty case', created_at: '2026-01-03T09:00:00Z' },
      ],
    });
    expect(outJson(files, 'meta.json')).toMatchObject({ thread_count: 1, dropped_replies: 2 });
  });

  it('caps a diff at 400000 characters and says how much was left out', async () => {
    const big = `${'x'.repeat(400000)}${'y'.repeat(10)}`;
    const { files } = await run({}, { compare: { [`${BASE}...${HEAD}`]: { text: big } } });
    expect(process.exitCode).toBeUndefined();
    const notice = '\n[diff truncated: 10 characters omitted; read the files in the checkout]\n';
    expect(out(files, 'pr.diff')).toBe(`${'x'.repeat(400000)}${notice}`);
    expect(out(files, 'since.diff')).toBe(`${'x'.repeat(400000)}${notice}`);
    expect(outJson(files, 'meta.json')).toMatchObject({ pr_diff_truncated: true, since_diff_truncated: true });
  });

  it.each(['main', 'A'.repeat(40), 'a'.repeat(39), undefined])('refuses HEAD_SHA %s before any GitHub call', async (headSha) => {
    const { calls } = await run({ HEAD_SHA: headSha });
    expect(process.exitCode).toBe(1);
    expect(printed()).toMatch(/HEAD_SHA/);
    expect(calls).toHaveLength(0);
  });

  it('fails when the PR does not exist', async () => {
    await run({}, { pr: null });
    expect(process.exitCode).toBe(1);
    expect(printed()).toContain('Pull request #42 not found in acme/widgets');
  });

  it('redacts the token from a GraphQL error', async () => {
    await run({}, { graphqlErrors: [{ message: `bad token ${TOKEN}` }] });
    expect(process.exitCode).toBe(1);
    expect(printed()).toContain('[redacted]');
    expect(printed()).not.toContain(TOKEN);
  });

  it('fails without writing anything when the template keeps a placeholder', async () => {
    const { files } = await run({}, {}, `${TEMPLATE}Unknown: {{UNKNOWN}}\n`);
    expect(process.exitCode).toBe(1);
    expect(printed()).toContain('{{UNKNOWN}}');
    expect([...files.keys()].filter((key) => key.startsWith('review/'))).toEqual([]);
    expect(files.has(GITHUB_OUTPUT)).toBe(false);
  });

  it('reads every page of the PR files', async () => {
    const first = Array.from({ length: 100 }, (_, i) => ({ filename: `src/f${i}.ts`, status: 'added', additions: 1, deletions: 0 }));
    const second = [{ filename: 'docs/x.md', status: 'added', additions: 2, deletions: 0 }];
    const { calls, files } = await run({}, { filePages: [first, second] });
    expect(process.exitCode).toBeUndefined();

    const records = outJson(files, 'files.json');
    expect(records).toHaveLength(101);
    expect(records[100]).toEqual({ path: 'docs/x.md', status: 'added', additions: 2, deletions: 0, previous_path: null });
    expect(calls.filter((call) => call.url.startsWith(`${REPO}/pulls/42/files`)).map((call) => call.url)).toEqual([
      `${REPO}/pulls/42/files?per_page=100&page=1`,
      `${REPO}/pulls/42/files?per_page=100&page=2`,
    ]);
  });

  it('reads the next page of issue comments until a short page', async () => {
    const chatter = Array.from({ length: 100 }, (_, i) => ({ user: { type: 'User', login: 'alice' }, body: `comment ${i}`, created_at: '2026-01-01T00:00:00Z' }));
    const commentPages = [chatter, [botComment(`${summaryMarker(OLD)}\n## Review`, '2026-02-01T00:00:00Z')]];
    const { calls, files } = await run({}, { commentPages, compare: { [`${OLD}...${HEAD}`]: { text: SINCE_DIFF } } });
    expect(process.exitCode).toBeUndefined();
    expect(outJson(files, 'meta.json')).toMatchObject({ last_reviewed_sha: OLD, mode: 're-review' });
    expect(calls.some((call) => call.url === `${REPO}/issues/42/comments?per_page=100&page=2`)).toBe(true);
    expect(out(files, 'since.diff')).toBe(SINCE_DIFF);
  });

  it('writes to .review-context and skips GITHUB_OUTPUT when those variables are not set', async () => {
    const { files, logs } = await run({ OUT_DIR: undefined, GITHUB_OUTPUT: undefined });
    expect(process.exitCode).toBeUndefined();
    expect(files.has('.review-context/threads.json')).toBe(true);
    expect(files.has('.review-context/pr.diff')).toBe(true);
    expect(files.has(GITHUB_OUTPUT)).toBe(false);
    expect(logs).toHaveLength(1);
  });

  it('warns when the PR has more review threads than one page holds', async () => {
    const { logs } = await run({}, { hasNextPage: true });
    expect(process.exitCode).toBeUndefined();
    expect(logs.some((line) => line.startsWith('::warning::'))).toBe(true);
  });

  it('reports a head that moved after the checkout', async () => {
    const { files } = await run({}, { pr: { headRefOid: MOVED } });
    expect(outJson(files, 'meta.json')).toMatchObject({ head_sha: HEAD, head_moved: true });
  });
});
