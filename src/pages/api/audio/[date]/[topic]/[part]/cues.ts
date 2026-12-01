import type { APIRoute } from 'astro';
import crypto from 'node:crypto';
import path from 'node:path';
import { requestUser } from '../../../../../../lib/auth/user';
import { getUserOutputDir, getAllowedAudioDir } from '../../../../../../lib/config';
import { loadAudioCues } from '../../../../../../lib/sessions';

// The sidecar belongs to one user's feed: `private` keeps shared caches from storing it.
const CACHE_CONTROL = 'private, max-age=300';

/** Weak entity-tag comparison (RFC 7232 §2.3.2): ignores the W/ prefix. */
function weakEtagEqual(a: string, b: string): boolean {
  const strip = (v: string) => v.trim().replace(/^W\//, '');
  return strip(a) === strip(b);
}

export const GET: APIRoute = async ({ request, params, locals }) => {
  const { date, topic, part } = params;
  if (!date || !topic || !part) {
    return new Response(JSON.stringify({ error: 'Missing params' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const { userId } = requestUser(locals);
  const outputDir = getUserOutputDir(userId);
  // Path-traversal guard: the sidecar must live inside the user's feed sandbox.
  const sidecar = path.resolve(outputDir, `${date}-${topic}-${part}.cues.json`);
  const allowedDir = getAllowedAudioDir(userId);
  if (!sidecar.startsWith(allowedDir + path.sep) && sidecar !== allowedDir) {
    return new Response(JSON.stringify({ error: 'Forbidden' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const cues = loadAudioCues(outputDir, date, topic, part);
  if (!cues) {
    return new Response(JSON.stringify({ error: 'No cues for this part' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const body = JSON.stringify(cues);
  const etag = `"${crypto.createHash('sha1').update(body).digest('hex')}"`;

  const headers = new Headers({
    'Content-Type': 'application/json',
    'Cache-Control': CACHE_CONTROL,
    'ETag': etag,
  });

  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch) {
    const etags = ifNoneMatch.split(',').map((v) => v.trim());
    if (etags.includes('*') || etags.some((v) => weakEtagEqual(v, etag))) {
      return new Response(null, { status: 304, headers });
    }
  }

  return new Response(body, { headers });
};
