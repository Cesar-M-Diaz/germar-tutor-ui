import type { APIRoute } from 'astro';
import path from 'node:path';
import { getOutputDir, getAllowedAudioDir } from '../../../../../../lib/config';
import { loadAudioCues } from '../../../../../../lib/sessions';

export const GET: APIRoute = async ({ params }) => {
  const { date, topic, part } = params;
  if (!date || !topic || !part) {
    return new Response(JSON.stringify({ error: 'Missing params' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Path-traversal guard: el sidecar debe vivir dentro del sandbox del feed.
  const sidecar = path.resolve(getOutputDir(), `${date}-${topic}-${part}.cues.json`);
  const allowedDir = getAllowedAudioDir();
  if (!sidecar.startsWith(allowedDir + path.sep) && sidecar !== allowedDir) {
    return new Response(JSON.stringify({ error: 'Forbidden' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const cues = loadAudioCues(getOutputDir(), date, topic, part);
  if (!cues) {
    return new Response(JSON.stringify({ error: 'No cues for this part' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  return new Response(JSON.stringify(cues), {
    headers: { 'Content-Type': 'application/json' },
  });
};
