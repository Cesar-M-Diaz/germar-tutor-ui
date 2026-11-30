import { describe, expect, it } from 'vitest';
import {
  FINDING_MARKER,
  GitHubError,
  createContext,
  graphql,
  isOurBotGraphql,
  isOurBotRest,
  isOurOpenThread,
  readSummaryMarker,
  redactSecrets,
  sanitizeModelText,
  send,
  summaryMarker,
} from '../../scripts/claude-review/lib.mjs';

const SHA = 'a'.repeat(40);
const ENV = { GITHUB_TOKEN: 'tok_secret_123', GITHUB_REPOSITORY: 'owner/repo', PR_NUMBER: '7' };

function fakeFetch(status: number, text: string, calls: Array<{ url: string; init: any }> = []) {
  return async (url: string, init: any) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, text: async () => text };
  };
}

describe('createContext', () => {
  it('reads owner, repo and PR number', () => {
    const ctx = createContext({ env: ENV, log: () => {} });
    expect(ctx).toMatchObject({ owner: 'owner', repo: 'repo', number: 7, token: 'tok_secret_123' });
  });

  it.each([
    [{ ...ENV, GITHUB_TOKEN: '' }, /GITHUB_TOKEN/],
    [{ ...ENV, GITHUB_REPOSITORY: 'nope' }, /owner\/repo/],
    [{ ...ENV, PR_NUMBER: '0' }, /positive integer/],
    [{ ...ENV, PR_NUMBER: '7; rm -rf /' }, /positive integer/],
  ])('rejects bad config %#', (env, message) => {
    expect(() => createContext({ env, log: () => {} })).toThrow(message);
  });

  it('never logs the token', () => {
    const lines: string[] = [];
    const ctx = createContext({ env: ENV, log: (line) => lines.push(line) });
    ctx.log('token is tok_secret_123');
    expect(lines).toEqual(['token is [redacted]']);
  });
});

describe('send / graphql', () => {
  it('sends JSON with auth headers and parses the answer', async () => {
    const calls: Array<{ url: string; init: any }> = [];
    const ctx = createContext({ env: ENV, fetchImpl: fakeFetch(200, '{"x":1}', calls), log: () => {} });
    await expect(send(ctx, 'POST', '/repos/owner/repo/x', { a: 1 })).resolves.toEqual({ x: 1 });
    expect(calls[0].url).toBe('https://api.github.com/repos/owner/repo/x');
    expect(calls[0].init.headers.Authorization).toBe('Bearer tok_secret_123');
    expect(calls[0].init.body).toBe('{"a":1}');
  });

  it('returns raw text for a non-JSON media type', async () => {
    const ctx = createContext({ env: ENV, fetchImpl: fakeFetch(200, 'diff --git a b'), log: () => {} });
    await expect(send(ctx, 'GET', '/x', undefined, { accept: 'application/vnd.github.diff' })).resolves.toBe(
      'diff --git a b',
    );
  });

  it('throws a GitHubError with the status and without the token', async () => {
    const ctx = createContext({ env: ENV, fetchImpl: fakeFetch(422, 'bad tok_secret_123'), log: () => {} });
    const err = await send(ctx, 'GET', '/x').catch((e) => e);
    expect(err).toBeInstanceOf(GitHubError);
    expect(err.status).toBe(422);
    expect(err.message).not.toContain('tok_secret_123');
  });

  it('throws on GraphQL errors', async () => {
    const ctx = createContext({ env: ENV, fetchImpl: fakeFetch(200, '{"errors":[{"message":"nope"}]}'), log: () => {} });
    await expect(graphql(ctx, 'query', {})).rejects.toThrow(/nope/);
  });
});

describe('bot identity', () => {
  it('needs the Bot type and the exact login', () => {
    expect(isOurBotGraphql({ __typename: 'Bot', login: 'github-actions' })).toBe(true);
    expect(isOurBotGraphql({ __typename: 'User', login: 'github-actions' })).toBe(false);
    expect(isOurBotGraphql({ __typename: 'Bot', login: 'claude' })).toBe(false);
    expect(isOurBotGraphql(null)).toBe(false);
    expect(isOurBotRest({ type: 'Bot', login: 'github-actions[bot]' })).toBe(true);
    expect(isOurBotRest({ type: 'User', login: 'github-actions[bot]' })).toBe(false);
  });

  it('counts only open threads started by our finding marker', () => {
    const bot = { __typename: 'Bot', login: 'github-actions' };
    const thread = (over: object) => ({
      isResolved: false,
      comments: { nodes: [{ author: bot, body: `${FINDING_MARKER}\n**finding**` }] },
      ...over,
    });
    expect(isOurOpenThread(thread({}))).toBe(true);
    expect(isOurOpenThread(thread({ isResolved: true }))).toBe(false);
    expect(isOurOpenThread(thread({ comments: { nodes: [{ author: bot, body: 'no marker' }] } }))).toBe(false);
    expect(
      isOurOpenThread(
        thread({ comments: { nodes: [{ author: { __typename: 'User', login: 'x' }, body: FINDING_MARKER }] } }),
      ),
    ).toBe(false);
    expect(isOurOpenThread(thread({ comments: { nodes: [] } }))).toBe(false);
    expect(isOurOpenThread(null)).toBe(false);
  });
});

describe('summary marker', () => {
  it('round-trips a SHA', () => {
    expect(readSummaryMarker(`${summaryMarker(SHA)}\n## Review`)).toBe(SHA);
    expect(readSummaryMarker('nothing')).toBeNull();
    expect(readSummaryMarker(null)).toBeNull();
  });

  it('refuses something that is not a SHA', () => {
    expect(() => summaryMarker('main')).toThrow();
  });
});

describe('sanitizeModelText', () => {
  it('breaks HTML comments so the model cannot forge a marker', () => {
    const out = sanitizeModelText(`ok ${summaryMarker(SHA)}`, 500);
    expect(readSummaryMarker(out)).toBeNull();
    expect(out).not.toContain('<!--');
  });

  it('breaks @mentions but leaves emails and code alone', () => {
    const out = sanitizeModelText('ping @octocat and @org/team, mail a@b.com, `@scope/pkg`', 500);
    expect(out).toContain('@​octocat');
    expect(out).toContain('@​org/team');
    expect(out).toContain('a@b.com');
    expect(out).toContain('`@scope/pkg`');
  });

  it('leaves code untouched, so a suggestion is committed exactly as written', () => {
    const suggestion = "```suggestion\n/** @param x */\nimport node from '@astrojs/node';\n```";
    const out = sanitizeModelText(`Arreglo para @octocat:\n\n${suggestion}\n\nfin @dev`, 1000);
    expect(out).toContain(suggestion);
    expect(out).toContain('@​octocat');
    expect(out).toContain('@​dev');
  });

  it('treats an unclosed fence as code until the end', () => {
    const out = sanitizeModelText('hola @a\n```ts\nconst x = "@b";', 1000);
    expect(out).toContain('@​a');
    expect(out).toContain('"@b"');
  });

  it('drops images and shows the target of links', () => {
    const out = sanitizeModelText('mira ![x](https://evil.example/p.png) y [la doc](https://evil.example/login)', 500);
    expect(out).toBe('mira [imagen omitida] y la doc (https://evil.example/login)');
  });

  it('still breaks markers inside code', () => {
    const out = sanitizeModelText(`\`\`\`\n${summaryMarker(SHA)}\n\`\`\``, 500);
    expect(readSummaryMarker(out)).toBeNull();
  });

  it('is idempotent', () => {
    const once = sanitizeModelText('hola @dev [a](https://x.y) <!-- z -->', 500);
    expect(sanitizeModelText(once, 500)).toBe(once);
  });

  it('redacts credentials', () => {
    const out = sanitizeModelText(
      'a ghs_0123456789abcdefghijABCDEFGHIJ b sk-ant-oat01-abcdefghijklmnop c Bearer abcdefghijklmnopqrstuvwxyz0123',
      500,
    );
    expect(out).toBe('a [redactado] b [redactado] c [redactado]');
  });

  it('drops control and bidi characters and cuts to the limit', () => {
    expect(sanitizeModelText('a\u0000b‮c\r\nd', 100)).toBe('abc\nd');
    const out = sanitizeModelText('x'.repeat(50), 10);
    expect(out).toHaveLength(10);
    expect(out.endsWith('…')).toBe(true);
  });

  it('turns non-strings into an empty string', () => {
    expect(sanitizeModelText(undefined, 10)).toBe('');
    expect(sanitizeModelText({ a: 1 }, 10)).toBe('');
  });

  it('redactSecrets handles a private key block', () => {
    expect(redactSecrets('k -----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY----- end')).toBe(
      'k [redactado] end',
    );
  });
});
