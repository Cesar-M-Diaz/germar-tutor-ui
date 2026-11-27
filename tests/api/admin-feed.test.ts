import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GET, DELETE, ALL } from '../../src/pages/api/admin/feed';

let tempDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-feed-'));
  process.env.FEED_OUTPUT_DIR = tempDir;
});

afterEach(() => {
  delete process.env.FEED_OUTPUT_DIR;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function write(name: string, content = 'x'): void {
  fs.writeFileSync(path.join(tempDir, name), content);
}

function deleteRequest(body: unknown): Request {
  return new Request('http://localhost/api/admin/feed', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('GET /api/admin/feed', () => {
  it('returns the feed report for the configured directory', async () => {
    write('2026-09-14-ki-es.md');
    write('2026-09-14-ki-part1.ogg.bak');

    const response = await GET({} as any);

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.outputDir).toBe(tempDir);
    expect(body.incomplete.map((s: { topic: string }) => s.topic)).toEqual(['ki']);
    expect(body.leftovers.backups).toEqual(['2026-09-14-ki-part1.ogg.bak']);
  });
});

describe('DELETE /api/admin/feed', () => {
  it('deletes the listed files and reports the result', async () => {
    write('2026-09-14-ki-es.md');
    write('2026-09-14-intelligenz-artificial-research.md');

    const response = await DELETE({
      request: deleteRequest({
        files: ['2026-09-14-ki-es.md', '2026-09-14-intelligenz-artificial-research.md'],
      }),
    } as any);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      deleted: ['2026-09-14-ki-es.md', '2026-09-14-intelligenz-artificial-research.md'],
      skipped: [],
    });
    expect(fs.readdirSync(tempDir)).toEqual([]);
  });

  it('reports skipped files without failing the request', async () => {
    write('keep.md');

    const response = await DELETE({
      request: deleteRequest({ files: ['keep.md', 'fantasma.md'] }),
    } as any);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      deleted: ['keep.md'],
      skipped: [{ file: 'fantasma.md', reason: 'not-found' }],
    });
  });

  it('rejects a body without a usable files array', async () => {
    for (const body of [{}, { files: [] }, { files: 'x.md' }, { files: [1, 2] }]) {
      const response = await DELETE({ request: deleteRequest(body) } as any);
      expect(response.status).toBe(400);
    }
  });

  it('rejects a malformed JSON body', async () => {
    const response = await DELETE({ request: deleteRequest('{') } as any);

    expect(response.status).toBe(400);
  });

  it('never deletes hermes metadata', async () => {
    write('.last-session.json', '{}');

    const response = await DELETE({
      request: deleteRequest({ files: ['.last-session.json'] }),
    } as any);

    expect(await response.json()).toEqual({
      deleted: [],
      skipped: [{ file: '.last-session.json', reason: 'protected' }],
    });
    expect(fs.existsSync(path.join(tempDir, '.last-session.json'))).toBe(true);
  });

  it('rejects unsupported methods', async () => {
    const response = await ALL({} as any);

    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('GET, DELETE');
  });
});
