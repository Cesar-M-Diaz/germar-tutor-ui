import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FINDING_MARKER, readSummaryMarker, summaryMarker } from '../../scripts/claude-review/lib.mjs';
import {
  buildSummary,
  commentableLines,
  findingBody,
  main,
  parseVerdict,
  replyBody,
  statusFor,
} from '../../scripts/claude-review/apply.mjs';
import type { Finding } from '../../scripts/claude-review/apply.mjs';

const TOKEN = 'ghp_TEST_TOKEN_MUST_NEVER_APPEAR_0123';
const HEAD = '1'.repeat(40);
const BASE = '2'.repeat(40);
const OLD = '3'.repeat(40);
const OTHER = '4'.repeat(40);
const API = 'https://api.github.com';
const REPO = `${API}/repos/acme/widgets`;
const GRAPHQL = `${API}/graphql`;
const SUMMARY_URL = 'https://github.com/acme/widgets/pull/42#issuecomment-9';
const RUN_URL = 'https://github.com/acme/widgets/actions/runs/999';
const LEFTOVER_HEADING = '### Hallazgos que no se pudieron publicar en línea';
const FILE_PATCH = '@@ -1,2 +1,3 @@\n const a = 1;\n+const b = eval(x);\n const c = 3;';

const ENV: Record<string, string | undefined> = {
  GITHUB_TOKEN: TOKEN,
  GITHUB_REPOSITORY: 'acme/widgets',
  GITHUB_SERVER_URL: 'https://github.com',
  GITHUB_RUN_ID: '999',
  PR_NUMBER: '42',
  REVIEWED_SHA: HEAD,
  VERIFY_RESULT: 'success',
  SKIP_MODEL: 'false',
};

// ---------------------------------------------------------------------------
// Fakes: a recording fetch that answers by route, and the routes of a PR.
// ---------------------------------------------------------------------------

interface Call {
  method: string;
  url: string;
  body: any;
}

interface Reply {
  status?: number;
  json?: unknown;
  text?: string;
}

type Route = (call: Call) => Reply | null;

/** Answers with the first route that matches. A call no route answers gets a 599 and is recorded. */
function fakeGitHub(routes: Route[]) {
  const calls: Call[] = [];
  const unmatched: Call[] = [];
  const fetchImpl = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    const call: Call = { method: init.method, url, body: init.body === undefined ? undefined : JSON.parse(init.body) };
    calls.push(call);
    let reply: Reply | null = null;
    for (const route of routes) {
      reply = route(call);
      if (reply !== null) break;
    }
    if (reply === null) {
      unmatched.push(call);
      reply = { status: 599, text: 'unmatched fake route' };
    }
    const status = reply.status ?? 200;
    const text = reply.text ?? (reply.json === undefined ? '' : JSON.stringify(reply.json));
    return { ok: status >= 200 && status < 300, status, text: async () => text };
  };
  return { fetchImpl, calls, unmatched };
}

function on(method: string, pattern: RegExp, reply: Reply | ((call: Call) => Reply)): Route {
  return (call) => {
    if (call.method !== method || !pattern.test(call.url)) return null;
    return typeof reply === 'function' ? reply(call) : reply;
  };
}

interface Options {
  /** Review threads of the first page. */
  threads?: unknown[];
  /** Review threads per page; the cursor of page n is 'c1' for every page after the first. */
  pages?: unknown[][];
  headRefOid?: string;
  /** Files of the compare BASE...HEAD (the PR), or 'error'. Defaults to none. */
  files?: Array<Record<string, unknown>> | 'error';
  /** Files of the compare <commit of a comment>...HEAD, by that commit, or 'error'. */
  ancestor?: Record<string, Array<Record<string, unknown>> | 'error'>;
  resolve?: 'ok' | 'error';
  /** Routes checked before the defaults. A route returns null to let the next one answer. */
  extra?: Route[];
}

function compare(call: Call, opts: Options): Reply {
  const [from] = call.url.slice(`${REPO}/compare/`.length).split('...');
  const entry = from === BASE ? (opts.files ?? []) : opts.ancestor?.[from];
  if (entry === undefined) return { status: 404, text: 'Not Found' };
  if (entry === 'error') return { status: 500, text: 'compare exploded' };
  return { json: { status: 'ahead', files: entry } };
}

function standardRoutes(opts: Options): Route[] {
  const pages = opts.pages ?? [opts.threads ?? []];
  return [
    ...(opts.extra ?? []),
    on('POST', /\/graphql$/, (call) => {
      const query = String(call.body?.query ?? '');
      if (query.includes('resolveReviewThread')) {
        if (opts.resolve === 'error') return { status: 500, text: 'resolve exploded' };
        const threadId = call.body.variables.threadId;
        return { json: { data: { resolveReviewThread: { thread: { id: threadId, isResolved: true } } } } };
      }
      if (query.includes('reviewThreads')) {
        const index = call.body.variables.after === 'c1' ? 1 : 0;
        return {
          json: {
            data: {
              repository: {
                pullRequest: {
                  baseRefOid: BASE,
                  headRefOid: opts.headRefOid ?? HEAD,
                  reviewThreads: {
                    pageInfo: { hasNextPage: index < pages.length - 1, endCursor: 'c1' },
                    nodes: pages[index] ?? [],
                  },
                },
              },
            },
          },
        };
      }
      return { status: 400, text: 'unexpected query' };
    }),
    on('GET', /\/compare\//, (call) => compare(call, opts)),
    on('POST', /\/pulls\/42\/comments\/\d+\/replies$/, { status: 201, json: { id: 900 } }),
    on('POST', /\/pulls\/42\/reviews$/, { status: 200, json: { id: 901 } }),
    on('POST', /\/pulls\/42\/comments$/, { status: 201, json: { id: 902 } }),
    on('POST', /\/issues\/42\/comments$/, { status: 201, json: { html_url: SUMMARY_URL } }),
    on('POST', /\/statuses\/[0-9a-f]{40}$/, { status: 201, json: { id: 903 } }),
    on('DELETE', /\/issues\/42\/labels\/claude-review$/, { status: 200, json: [] }),
  ];
}

async function runApply(
  verdict: unknown,
  opts: Options = {},
  env: Record<string, string | undefined> = {},
) {
  const fake = fakeGitHub(standardRoutes(opts));
  const logs: string[] = [];
  await main({
    env: { ...ENV, VERDICT_JSON: typeof verdict === 'string' ? verdict : JSON.stringify(verdict), ...env },
    fetchImpl: fake.fetchImpl,
    log: (line) => logs.push(line),
  });
  return { ...fake, logs };
}

const callsOf = (calls: Call[], method: string, pattern: RegExp) =>
  calls.filter((call) => call.method === method && pattern.test(call.url));
const statuses = (calls: Call[]) => callsOf(calls, 'POST', /\/statuses\//).map((call) => call.body);
const summaries = (calls: Call[]) =>
  callsOf(calls, 'POST', /\/issues\/42\/comments$/).map((call) => call.body.body as string);
const replies = (calls: Call[]) =>
  callsOf(calls, 'POST', /\/replies$/).map((call) => ({ url: call.url, body: call.body.body as string }));
const resolves = (calls: Call[]) =>
  calls.filter((call) => call.method === 'POST' && String(call.body?.query ?? '').includes('resolveReviewThread'));
const labelDeletes = (calls: Call[]) => callsOf(calls, 'DELETE', /\/labels\/claude-review$/);

function verdict(over: Record<string, unknown> = {}) {
  return { summary: 'Resumen de prueba.', threads: [], findings: [], ...over };
}

function thread(id: string, databaseId: number, over: Record<string, unknown> = {}) {
  return {
    id,
    isResolved: false,
    path: 'src/a.ts',
    comments: {
      nodes: [
        {
          databaseId,
          author: { __typename: 'Bot', login: 'github-actions' },
          body: `${FINDING_MARKER}\n**🟠 MEDIUM · Bug · Algo**`,
          url: `https://github.com/acme/widgets/pull/42#discussion_r${databaseId}`,
          originalCommit: { oid: OLD },
        },
      ],
    },
    ...over,
  };
}

const humanThread = thread('PRRT_HUMAN', 300, {
  comments: {
    nodes: [
      {
        databaseId: 300,
        author: { __typename: 'User', login: 'alice' },
        body: `${FINDING_MARKER}\n**x**`,
        url: 'https://github.com/acme/widgets/pull/42#discussion_r300',
        originalCommit: { oid: OLD },
      },
    ],
  },
});

function finding(over: Record<string, unknown> = {}): Finding {
  return {
    path: 'src/a.ts',
    line: 2,
    severity: 'high',
    category: 'security',
    title: 'eval de entrada',
    body: 'Ejecuta código.',
    ...over,
  } as Finding;
}

function counts(over: Record<string, number> = {}) {
  return { resolved: 0, obsolete: 0, pending: 0, needsHuman: 0, unjudged: 0, findings: 0, omitted: 0, ...over };
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe('parseVerdict', () => {
  it('returns null unless the text is an object with summary, threads and findings', () => {
    for (const input of [
      undefined,
      42,
      'not json',
      '[]',
      'null',
      '{"summary":"x","threads":[]}',
      '{"summary":1,"threads":[],"findings":[]}',
    ]) {
      expect(parseVerdict(input)).toBeNull();
    }
  });

  it('drops malformed thread entries and keeps the first of a duplicated id', () => {
    const out = parseVerdict(
      JSON.stringify(
        verdict({
          threads: [
            { thread_id: 'A', status: 'fixed', note: 'ok' },
            'x',
            null,
            { thread_id: 7, status: 'fixed', note: '' },
            { thread_id: 'B', status: 'maybe', note: '' },
            { thread_id: 'A', status: 'not_fixed', note: 'dup' },
          ],
        }),
      ),
    );
    expect(out?.threads).toEqual([{ thread_id: 'A', status: 'fixed', note: 'ok' }]);
  });

  it('keeps findings whose path escapes the repo or is malformed, but never places them', () => {
    const bad = ['../x', '/etc/passwd', 'a\\b', 'a//b', 'a/../b', 'src/./a.ts', 'a/', 'ok\u0007.ts', '', 'x'.repeat(301)];
    const good = ['src/a.ts', 'a..b.ts', '.github/ci.yml'];
    const findings = [...bad, ...good].map((path) => finding({ path, severity: 'low', category: 'bug', body: '' }));
    const out = parseVerdict(JSON.stringify(verdict({ findings: findings.slice(0, 13) })))!;
    expect(out.findings.filter((f) => f.placeable).map((f) => f.path)).toEqual(good);
    expect(out.findings.filter((f) => !f.placeable)).toHaveLength(bad.length);
    expect(out.findings.find((f) => !f.placeable && f.path === '(sin ruta)')).toBeDefined();
  });

  it('keeps findings whose line is not a positive integer as not placeable, with line 0', () => {
    const findings = [0, -1, 1.5, '3', null, 2].map((line) => finding({ line, body: '' }));
    const out = parseVerdict(JSON.stringify(verdict({ findings })))!;
    expect(out.findings.map((f) => [f.line, f.placeable])).toEqual([
      [0, false],
      [0, false],
      [0, false],
      [0, false],
      [0, false],
      [2, true],
    ]);
  });

  it('defaults an unknown severity to medium and an unknown category to bug', () => {
    const out = parseVerdict(
      JSON.stringify(verdict({ findings: [finding({ severity: 'critical', category: 'style', body: '' })] })),
    );
    expect(out?.findings[0]).toMatchObject({ severity: 'medium', category: 'bug' });
  });

  it('collapses the title to one line and drops an empty title', () => {
    const out = parseVerdict(
      JSON.stringify(
        verdict({
          findings: [finding({ title: 'Línea\nuno\t dos', body: '' }), finding({ line: 3, title: '   ', body: '' })],
        }),
      ),
    );
    expect(out?.findings.map((f) => f.title)).toEqual(['Línea uno dos']);
  });

  it('keeps MAX_FINDINGS findings and counts the further valid ones as omitted', () => {
    const valid = Array.from({ length: 17 }, (_, i) => finding({ line: i + 1, title: `T${i}`, body: '' }));
    const invalid = [finding({ path: '../x', body: '' }), finding({ path: '/x', body: '' })];
    const out = parseVerdict(JSON.stringify(verdict({ findings: [...valid, ...invalid] })));
    expect(out?.findings).toHaveLength(15);
    expect(out?.omitted).toBe(4);
  });

  it('neutralises markers and redacts credentials in model text', () => {
    const secret = `ghp_${'a'.repeat(36)}`;
    const out = parseVerdict(
      JSON.stringify(
        verdict({
          summary: `Hola ${summaryMarker(HEAD)}`,
          threads: [{ thread_id: 'A', status: 'not_fixed', note: `mira ${secret}` }],
          findings: [finding({ body: summaryMarker(OTHER) })],
        }),
      ),
    );
    expect(readSummaryMarker(out?.summary)).toBeNull();
    expect(out?.summary).not.toContain('<!--');
    expect(out?.threads[0].note).toBe('mira [redactado]');
    expect(out?.findings[0].body).not.toContain('<!--');
  });

  it('returns the sanitized verdict with the fields it needs', () => {
    const out = parseVerdict(
      JSON.stringify(
        verdict({
          summary: ' Listo ',
          threads: [{ thread_id: 'A', status: 'dismissed', note: 'ok' }],
          findings: [finding({ title: 'XSS', body: 'mira\n\n```suggestion\nx\n```' })],
        }),
      ),
    );
    expect(out).toEqual({
      summary: 'Listo',
      threads: [{ thread_id: 'A', status: 'dismissed', note: 'ok' }],
      findings: [
        {
          path: 'src/a.ts',
          line: 2,
          severity: 'high',
          category: 'security',
          title: 'XSS',
          body: 'mira\n\n```suggestion\nx\n```',
          placeable: true,
        },
      ],
      omitted: 0,
    });
  });
});

describe('commentableLines', () => {
  it('lists the added and context lines of every hunk, on the new side', () => {
    const patch = [
      '@@ -1,3 +1,4 @@',
      ' a',
      '-b',
      '+c',
      '+d',
      ' e',
      '@@ -10,2 +11,2 @@ function x()',
      ' k',
      '-l',
      '+m',
      '\\ No newline at end of file',
    ].join('\n');
    expect([...commentableLines(patch)].sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 11, 12]);
  });

  it('reads a hunk header whose new side has no count', () => {
    expect([...commentableLines('@@ -4 +7 @@\n-x\n+y\n z')].sort((x, y) => x - y)).toEqual([7, 8]);
  });

  it('ignores the no-newline marker, and gives an empty set for an empty patch', () => {
    expect([...commentableLines('@@ -1 +1 @@\n-a\n+b\n\\ No newline at end of file')]).toEqual([1]);
    expect(commentableLines('').size).toBe(0);
    expect(commentableLines(undefined).size).toBe(0);
  });
});

describe('findingBody', () => {
  it('starts with the finding marker and labels severity and category', () => {
    expect(findingBody(finding({ body: '' }))).toBe(`${FINDING_MARKER}\n**🔴 HIGH · Seguridad · eval de entrada**`);
    const full = findingBody({
      path: 'a.ts',
      line: 1,
      severity: 'low',
      category: 'rules',
      title: 'Regla',
      body: 'Cuerpo',
      placeable: true,
    });
    expect(full).toBe(`${FINDING_MARKER}\n**🟡 LOW · Reglas · Regla**\n\nCuerpo`);
  });
});

describe('replyBody', () => {
  it('builds each reply and leaves the note out when it is empty', () => {
    expect(replyBody('fixed', 'ok')).toBe('✅ **Resuelto** · ok');
    expect(replyBody('obsolete', '')).toBe('🗑️ **Ya no aplica**');
    expect(replyBody('not_fixed', 'falta X')).toBe('❌ **Sigue pendiente** · falta X');
    expect(replyBody('dismissed', 'x')).toBe(
      '🙆 **Claude coincide en descartarlo** · x\n\nSi estás de acuerdo, resuelve el hilo tú.',
    );
    expect(replyBody('unverified', '')).toBe(
      '🤔 **Claude cree que está resuelto, pero el archivo no cambió desde el comentario**\n\nCompruébalo y resuelve el hilo tú si estás de acuerdo.',
    );
    expect(replyBody('unverifiable', '')).toContain('no se pudo comprobar que el archivo cambiara');
    expect(() => replyBody('constructor' as any, '')).toThrow();
  });
});

describe('statusFor', () => {
  it('succeeds when nothing blocks and counts the blocking items otherwise', () => {
    expect(statusFor(counts())).toEqual({ state: 'success', description: 'Revisado: sin hallazgos pendientes' });
    // Threads for humans never block: the ruleset already does.
    expect(statusFor(counts({ needsHuman: 3, resolved: 2 })).state).toBe('success');
    const failing = statusFor(counts({ pending: 1, unjudged: 1, findings: 2, omitted: 1 }));
    expect(failing).toEqual({
      state: 'failure',
      description: '5 pendientes: arregla, haz push y pon la etiqueta claude-review',
    });
    expect(statusFor(counts({ pending: 1 })).description).toBe(
      '1 pendiente: arregla, haz push y pon la etiqueta claude-review',
    );
    expect(failing.description.length).toBeLessThanOrEqual(140);
  });
});

describe('buildSummary', () => {
  it('starts with the marker of the reviewed commit and says it is ready when nothing blocks', () => {
    const text = buildSummary({
      reviewedSha: HEAD,
      headSha: HEAD,
      summary: 'Todo bien.',
      counts: counts({ resolved: 1 }),
      pending: [],
      needsHuman: [],
      leftover: [],
    });
    expect(text.split('\n')[0]).toBe(summaryMarker(HEAD));
    expect(text).toContain(`## 🤖 Review de Claude · \`${HEAD.slice(0, 7)}\``);
    expect(text).toContain('✅ **Listo**');
    expect(text).toContain('- Resueltos: 1');
    expect(text).toContain('Todo bien.');
    expect(text).not.toContain('### ');
  });

  it('adds each section only with rows, links only GitHub URLs and keeps leftovers on one line', () => {
    const text = buildSummary({
      reviewedSha: HEAD,
      summary: '',
      counts: counts({ pending: 1, needsHuman: 1, findings: 1 }),
      pending: [
        { path: 'src/a.ts', url: 'https://github.com/acme/widgets/pull/42#discussion_r1', note: 'sigue igual' },
      ],
      needsHuman: [
        { path: 'docs/`x`.md', url: 'javascript:alert(1)', note: '', reason: 'Claude coincide en descartarlo' },
      ],
      leftover: [
        finding({ path: 'README.md', line: 7, title: 'Fuga', body: 'línea\n# no es título' }),
      ],
    });
    expect(text).toContain('### Siguen pendientes');
    expect(text).toContain('- [`src/a.ts`](https://github.com/acme/widgets/pull/42#discussion_r1) · sigue igual');
    expect(text).toContain('### Para que los resuelvas tú');
    expect(text).toContain('- `docs/x.md` — Claude coincide en descartarlo');
    expect(text).not.toContain('javascript:');
    expect(text).toContain(LEFTOVER_HEADING);
    expect(text).toContain('- 🔴 **HIGH** · Seguridad · Fuga (`README.md`:7) — línea # no es título');
    expect(text).not.toMatch(/^# /m);
  });

  it('warns when commits were pushed after the reviewed one', () => {
    const text = buildSummary({
      reviewedSha: HEAD,
      headSha: OTHER,
      summary: '',
      counts: counts(),
      pending: [],
      needsHuman: [],
      leftover: [],
    });
    expect(text).toContain('Se han subido commits después de esta review');
  });

  it('stays under the GitHub comment limit', () => {
    const row = { path: 'a.ts', url: null, note: 'n'.repeat(1000) };
    const text = buildSummary({
      reviewedSha: HEAD,
      summary: 'x'.repeat(3000),
      counts: counts({ pending: 300 }),
      pending: Array.from({ length: 300 }, () => row),
      needsHuman: [],
      leftover: [],
    });
    expect(text.length).toBeLessThanOrEqual(60000);
    expect(text.startsWith(summaryMarker(HEAD))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The run, against the fake GitHub
// ---------------------------------------------------------------------------

describe('main: verify failed or verdict invalid', () => {
  it('sets the commit to error and warns without the summary marker when verify failed', async () => {
    const { calls, unmatched } = await runApply(verdict(), {}, { VERIFY_RESULT: 'failure' });
    expect(statuses(calls)).toEqual([
      {
        state: 'error',
        context: 'Claude review',
        description: 'La review falló: vuelve a poner la etiqueta claude-review',
        target_url: RUN_URL,
      },
    ]);
    const [warning] = summaries(calls);
    expect(warning).toContain('VERIFY_RESULT=failure');
    expect(warning).toContain(RUN_URL);
    expect(warning).not.toContain('claude-review head=');
    expect(replies(calls)).toEqual([]);
    expect(labelDeletes(calls)).toHaveLength(1);
    expect(process.exitCode).toBe(1);
    expect(unmatched).toEqual([]);
  });

  it('treats an invalid verdict like a failed verify', async () => {
    const { calls } = await runApply('{"summary": 1}');
    expect(statuses(calls)[0]).toMatchObject({ state: 'error', target_url: RUN_URL });
    expect(summaries(calls)[0]).toContain('veredicto inválido');
    expect(labelDeletes(calls)).toHaveLength(1);
    expect(process.exitCode).toBe(1);
  });
});

describe('main: open threads', () => {
  it('replies to and resolves a fixed thread whose file changed since the comment', async () => {
    const { calls, unmatched } = await runApply(
      verdict({ threads: [{ thread_id: 'PRRT_1', status: 'fixed', note: 'Ya no hay SQL.' }] }),
      { threads: [thread('PRRT_1', 101)], ancestor: { [OLD]: [{ filename: 'src/a.ts' }] } },
    );
    expect(replies(calls)).toEqual([
      { url: `${REPO}/pulls/42/comments/101/replies`, body: '✅ **Resuelto** · Ya no hay SQL.' },
    ]);
    expect(resolves(calls).map((call) => call.body.variables)).toEqual([{ threadId: 'PRRT_1' }]);
    expect(statuses(calls)[0]).toMatchObject({ state: 'success' });
    expect(summaries(calls)[0]).toContain('- Resueltos: 1');
    expect(process.exitCode).toBeUndefined();
    expect(unmatched).toEqual([]);
  });

  it('does not resolve a fixed thread whose file did not change, and asks a human', async () => {
    const { calls } = await runApply(
      verdict({ threads: [{ thread_id: 'PRRT_1', status: 'fixed', note: 'Creo que sí.' }] }),
      { threads: [thread('PRRT_1', 101)], ancestor: { [OLD]: [{ filename: 'other.ts' }] } },
    );
    expect(replies(calls)[0].body).toBe(
      '🤔 **Claude cree que está resuelto, pero el archivo no cambió desde el comentario** · Creo que sí.\n\nCompruébalo y resuelve el hilo tú si estás de acuerdo.',
    );
    expect(resolves(calls)).toEqual([]);
    expect(statuses(calls)[0]).toMatchObject({ state: 'success' });
    expect(summaries(calls)[0]).toContain('### Para que los resuelvas tú');
    expect(summaries(calls)[0]).toContain('el archivo no cambió desde el comentario');
  });

  it('treats a failed compare as unverifiable and does not resolve', async () => {
    const { calls } = await runApply(
      verdict({ threads: [{ thread_id: 'PRRT_1', status: 'fixed', note: '' }] }),
      { threads: [thread('PRRT_1', 101)], ancestor: { [OLD]: 'error' } },
    );
    expect(replies(calls)[0].body).toContain('pero no se pudo comprobar que el archivo cambiara');
    expect(resolves(calls)).toEqual([]);
    expect(statuses(calls)[0].state).toBe('success');
  });

  it('resolves an obsolete thread as no longer applicable when its file changed', async () => {
    const { calls } = await runApply(
      verdict({ threads: [{ thread_id: 'PRRT_1', status: 'obsolete', note: 'Se borró.' }] }),
      { threads: [thread('PRRT_1', 101)], ancestor: { [OLD]: [{ filename: 'src/a.ts' }] } },
    );
    expect(replies(calls)[0].body).toBe('🗑️ **Ya no aplica** · Se borró.');
    expect(resolves(calls)).toHaveLength(1);
    expect(summaries(calls)[0]).toContain('- Ya no aplican: 1');
  });

  it('never resolves a dismissed thread, even when its file changed', async () => {
    const { calls } = await runApply(
      verdict({ threads: [{ thread_id: 'PRRT_1', status: 'dismissed', note: 'Es un falso positivo.' }] }),
      { threads: [thread('PRRT_1', 101)], ancestor: { [OLD]: [{ filename: 'src/a.ts' }] } },
    );
    expect(replies(calls)[0].body).toBe(
      '🙆 **Claude coincide en descartarlo** · Es un falso positivo.\n\nSi estás de acuerdo, resuelve el hilo tú.',
    );
    expect(resolves(calls)).toEqual([]);
    expect(statuses(calls)[0]).toMatchObject({ state: 'success' });
  });

  it('blocks with a failure status while a thread is still not fixed', async () => {
    const { calls } = await runApply(
      verdict({ threads: [{ thread_id: 'PRRT_1', status: 'not_fixed', note: 'Falta el escape.' }] }),
      { threads: [thread('PRRT_1', 101)] },
    );
    expect(replies(calls)[0].body).toBe('❌ **Sigue pendiente** · Falta el escape.');
    expect(resolves(calls)).toEqual([]);
    expect(statuses(calls)[0]).toMatchObject({
      state: 'failure',
      description: '1 pendiente: arregla, haz push y pon la etiqueta claude-review',
    });
    expect(summaries(calls)[0]).toContain('### Siguen pendientes');
  });

  it('blocks on an open thread without a verdict and does not reply to it', async () => {
    const { calls } = await runApply(verdict(), { threads: [thread('PRRT_1', 101)] });
    expect(replies(calls)).toEqual([]);
    expect(statuses(calls)[0]).toMatchObject({
      state: 'failure',
      description: '1 pendiente: arregla, haz push y pon la etiqueta claude-review',
    });
    expect(summaries(calls)[0]).toContain('- Sin veredicto: 1');
    expect(summaries(calls)[0]).toContain('sin veredicto en esta review');
  });

  it('ignores verdicts for threads that are not open or not ours', async () => {
    const { calls, logs } = await runApply(
      verdict({
        threads: [
          { thread_id: 'PRRT_HUMAN', status: 'fixed', note: 'x' },
          { thread_id: 'PRRT_GONE', status: 'fixed', note: 'x' },
        ],
      }),
      { threads: [humanThread] },
    );
    expect(replies(calls)).toEqual([]);
    expect(resolves(calls)).toEqual([]);
    expect(statuses(calls)[0]).toMatchObject({ state: 'success' });
    expect(logs.some((line) => line.includes('ignoro 2 veredicto'))).toBe(true);
  });

  it('keeps a thread for a human when the resolve fails, without failing the run', async () => {
    const { calls } = await runApply(
      verdict({ threads: [{ thread_id: 'PRRT_1', status: 'fixed', note: '' }] }),
      { threads: [thread('PRRT_1', 101)], ancestor: { [OLD]: [{ filename: 'src/a.ts' }] }, resolve: 'error' },
    );
    expect(replies(calls)[0].body).toBe('✅ **Resuelto**');
    expect(statuses(calls)[0]).toMatchObject({ state: 'success' });
    expect(summaries(calls)[0]).toContain('no se pudo resolver el hilo automáticamente');
    expect(process.exitCode).toBeUndefined();
  });

  it('reads every page of review threads', async () => {
    const { calls } = await runApply(
      verdict({ threads: [{ thread_id: 'PRRT_2', status: 'not_fixed', note: 'x' }] }),
      { pages: [[thread('PRRT_1', 101)], [thread('PRRT_2', 202)]] },
    );
    const queries = callsOf(calls, 'POST', /\/graphql$/).filter((call) =>
      String(call.body.query).includes('reviewThreads'),
    );
    expect(queries.map((call) => call.body.variables.after)).toEqual([null, 'c1']);
    expect(replies(calls).map((reply) => reply.url)).toEqual([`${REPO}/pulls/42/comments/202/replies`]);
    expect(statuses(calls)[0]).toMatchObject({ state: 'failure' });
  });

  it('says when commits were pushed after the reviewed one, and links the summary from the status', async () => {
    const { calls } = await runApply(verdict(), { headRefOid: OTHER });
    expect(summaries(calls)[0]).toContain('Se han subido commits después de esta review');
    expect(statuses(calls)[0]).toMatchObject({ state: 'success', target_url: SUMMARY_URL });
  });

  it('points the status at the run when the summary cannot be posted', async () => {
    const { calls } = await runApply(verdict(), {
      extra: [on('POST', /\/issues\/42\/comments$/, { status: 500, text: 'nope' })],
    });
    expect(statuses(calls)[0]).toMatchObject({ state: 'success', target_url: RUN_URL });
    expect(process.exitCode).toBeUndefined();
  });
});

describe('main: findings', () => {
  it('publishes inline findings in one review, as a COMMENT on the reviewed commit', async () => {
    const { calls } = await runApply(verdict({ findings: [finding()] }), {
      files: [{ filename: 'src/a.ts', patch: FILE_PATCH }],
    });
    const reviewPosts = callsOf(calls, 'POST', /\/pulls\/42\/reviews$/).map((call) => call.body);
    expect(reviewPosts).toHaveLength(1);
    expect(reviewPosts[0]).toMatchObject({
      commit_id: HEAD,
      event: 'COMMENT',
      body: '🤖 Review de Claude: 1 hallazgo',
    });
    expect(reviewPosts[0].comments).toEqual([
      { path: 'src/a.ts', line: 2, side: 'RIGHT', body: findingBody(finding()) },
    ]);
    expect(reviewPosts[0].comments[0].body.startsWith(FINDING_MARKER)).toBe(true);
    expect(callsOf(calls, 'POST', /\/pulls\/42\/comments$/)).toEqual([]);
    expect(statuses(calls)[0]).toMatchObject({
      state: 'failure',
      description: '1 pendiente: arregla, haz push y pon la etiqueta claude-review',
    });
    expect(summaries(calls)[0]).toContain('- Hallazgos nuevos: 1');
  });

  it('falls back to one comment per finding when the review is rejected, then to a file comment', async () => {
    const { calls } = await runApply(
      verdict({ findings: [finding({ title: 'uno', line: 2 }), finding({ title: 'dos', line: 3 })] }),
      {
        files: [{ filename: 'src/a.ts', patch: FILE_PATCH }],
        extra: [
          on('POST', /\/pulls\/42\/reviews$/, { status: 422, text: 'Unprocessable Entity' }),
          on('POST', /\/pulls\/42\/comments$/, (call) => {
            if (call.body.subject_type === 'file') return { status: 201, json: { id: 1 } };
            return call.body.line === 3 ? { status: 422, text: 'Unprocessable Entity' } : { status: 201, json: { id: 1 } };
          }),
        ],
      },
    );
    const posts = callsOf(calls, 'POST', /\/pulls\/42\/comments$/).map((call) => call.body);
    expect(posts.map((body) => [body.line ?? 'file', body.subject_type ?? 'line'])).toEqual([
      [2, 'line'],
      [3, 'line'],
      ['file', 'file'],
    ]);
    expect(posts[2].path).toBe('src/a.ts');
    expect(summaries(calls)[0]).not.toContain(LEFTOVER_HEADING);
    expect(statuses(calls)[0]).toMatchObject({ state: 'failure', description: expect.stringContaining('2 pendientes') });
  });

  it('keeps findings in the summary when neither the line nor the file can take a comment', async () => {
    const { calls } = await runApply(
      verdict({
        findings: [
          finding({ path: 'docs/otro.md', title: 'fuera del PR' }),
          finding({ line: 40, title: 'línea fuera del diff' }),
        ],
      }),
      {
        files: [{ filename: 'src/a.ts', patch: FILE_PATCH }],
        extra: [on('POST', /\/pulls\/42\/comments$/, { status: 500, text: 'boom' })],
      },
    );
    const summary = summaries(calls)[0];
    expect(summary).toContain(LEFTOVER_HEADING);
    expect(summary).toContain('fuera del PR');
    expect(summary).toContain('línea fuera del diff');
    expect(callsOf(calls, 'POST', /\/pulls\/42\/reviews$/)).toEqual([]);
    expect(statuses(calls)[0]).toMatchObject({
      state: 'failure',
      description: '2 pendientes: arregla, haz push y pon la etiqueta claude-review',
    });
  });

  it('never posts a finding with an unsafe path or line, but lists it and blocks', async () => {
    const { calls } = await runApply(
      verdict({
        findings: [
          finding({ path: '../../etc/passwd', title: 'ruta rara' }),
          finding({ line: 0, title: 'sin línea' }),
        ],
      }),
      { files: [{ filename: 'src/a.ts', patch: FILE_PATCH }] },
    );
    expect(callsOf(calls, 'POST', /\/pulls\/42\/reviews$/)).toEqual([]);
    expect(callsOf(calls, 'POST', /\/pulls\/42\/comments$/)).toEqual([]);
    const summary = summaries(calls)[0];
    expect(summary).toContain('ruta rara (`../../etc/passwd`:');
    expect(summary).toContain('sin línea (`src/a.ts`)');
    expect(statuses(calls)[0]).toMatchObject({ state: 'failure' });
  });

  it('keeps findings in the summary only when the PR files cannot be read', async () => {
    const { calls } = await runApply(verdict({ findings: [finding()] }), { files: 'error' });
    expect(callsOf(calls, 'POST', /\/pulls\/42\/reviews$/)).toEqual([]);
    expect(summaries(calls)[0]).toContain(LEFTOVER_HEADING);
    expect(statuses(calls)[0]).toMatchObject({ state: 'failure' });
  });

  it('counts findings over the limit as blocking', async () => {
    const findings = Array.from({ length: 17 }, (_, i) => finding({ line: i + 1, title: `T${i}`, body: '' }));
    const { calls } = await runApply(verdict({ findings }), { files: [] });
    expect(statuses(calls)[0]).toMatchObject({
      state: 'failure',
      description: '17 pendientes: arregla, haz push y pon la etiqueta claude-review',
    });
    expect(summaries(calls)[0]).toContain('(2 más no se publicaron: máximo 15 por review)');
  });
});

describe('main: clean and skipped reviews', () => {
  it('approves a clean review and starts the summary with the marker', async () => {
    const { calls } = await runApply(verdict());
    expect(statuses(calls)[0]).toMatchObject({
      state: 'success',
      description: 'Revisado: sin hallazgos pendientes',
      target_url: SUMMARY_URL,
    });
    expect(summaries(calls)[0].startsWith(summaryMarker(HEAD))).toBe(true);
    expect(summaries(calls)[0]).toContain('Resumen de prueba.');
    expect(labelDeletes(calls)).toHaveLength(1);
    expect(process.exitCode).toBeUndefined();
  });

  it('applies an empty clean verdict when the model was skipped', async () => {
    const { calls } = await runApply(undefined, {}, { SKIP_MODEL: 'true', VERDICT_JSON: undefined });
    expect(statuses(calls)[0]).toMatchObject({ state: 'success' });
    expect(callsOf(calls, 'POST', /\/reviews$/)).toEqual([]);
    expect(process.exitCode).toBeUndefined();
  });
});

describe('main: label, errors and secrets', () => {
  it('fails the commit, warns and removes the label when a GitHub call throws mid-run', async () => {
    const { calls } = await runApply(verdict({ threads: [{ thread_id: 'PRRT_1', status: 'not_fixed', note: 'x' }] }), {
      extra: [
        (call) =>
          call.url === GRAPHQL && String(call.body?.query ?? '').includes('reviewThreads')
            ? { status: 500, text: 'down' }
            : null,
      ],
    });
    expect(statuses(calls).map((status) => status.state)).toEqual(['error']);
    expect(summaries(calls)[0]).toContain('no terminó');
    expect(labelDeletes(calls)).toHaveLength(1);
    expect(process.exitCode).toBe(1);
  });

  it('fails the run when the final status cannot be posted, and still leaves an error status', async () => {
    let attempts = 0;
    const { calls } = await runApply(verdict(), {
      extra: [
        on('POST', /\/statuses\//, () => {
          attempts += 1;
          return attempts === 1 ? { status: 500, text: 'nope' } : { status: 201, json: { id: 1 } };
        }),
      ],
    });
    expect(statuses(calls).map((status) => status.state)).toEqual(['success', 'error']);
    expect(labelDeletes(calls)).toHaveLength(1);
    expect(process.exitCode).toBe(1);
  });

  it('removes the label on success, ignoring a 404', async () => {
    const { calls } = await runApply(verdict(), {
      extra: [on('DELETE', /\/labels\/claude-review$/, { status: 404, text: 'Not Found' })],
    });
    expect(labelDeletes(calls)).toHaveLength(1);
    expect(process.exitCode).toBeUndefined();
    expect(vi.mocked(console.error)).not.toHaveBeenCalled();
  });

  it('logs a label removal that fails for another reason, without failing the run', async () => {
    await runApply(verdict(), {
      extra: [on('DELETE', /\/labels\/claude-review$/, { status: 500, text: 'nope' })],
    });
    const printed = vi.mocked(console.error).mock.calls.flat().join('\n');
    expect(printed).toContain('no se pudo quitar la etiqueta');
    expect(process.exitCode).toBeUndefined();
  });

  it('never prints the token', async () => {
    const { logs } = await runApply(verdict({ threads: [{ thread_id: 'PRRT_1', status: 'not_fixed', note: 'x' }] }), {
      extra: [
        (call) =>
          call.url === GRAPHQL && String(call.body?.query ?? '').includes('reviewThreads')
            ? { status: 500, text: `bad credentials for ${TOKEN}` }
            : null,
      ],
    });
    const printed = vi.mocked(console.error).mock.calls.flat().join('\n');
    expect(console.error).toHaveBeenCalled();
    expect(printed).not.toContain(TOKEN);
    expect(logs.join('\n')).not.toContain(TOKEN);
  });

  it.each([['main'], [undefined]])(
    'refuses a missing or malformed REVIEWED_SHA (%s) and writes nothing but the label removal',
    async (sha) => {
      const { calls } = await runApply(verdict(), {}, { REVIEWED_SHA: sha });
      expect(process.exitCode).toBe(1);
      expect(calls.map((call) => call.method)).toEqual(['DELETE']);
    },
  );
});
