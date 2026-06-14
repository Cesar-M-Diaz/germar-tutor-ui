import type { APIRoute } from 'astro';
import fs from 'node:fs';
import path from 'node:path';
import { getOutputDir, getAllowedAudioDir } from '../../../../../lib/config';

export const GET: APIRoute = async ({ params }) => {
  const { date, topic, part } = params;
  if (!date || !topic || !part) {
    return new Response('Missing params', { status: 400 });
  }

  const fileName = `${date}-${topic}-${part}.ogg`;
  const filePath = path.resolve(getOutputDir(), fileName);
  const allowedDir = getAllowedAudioDir();

  if (!filePath.startsWith(allowedDir + path.sep) && filePath !== allowedDir) {
    return new Response('Forbidden', { status: 403 });
  }

  if (!fs.existsSync(filePath)) {
    return new Response('Not found', { status: 404 });
  }

  const fileBuffer = fs.readFileSync(filePath);
  return new Response(fileBuffer, {
    headers: {
      'Content-Type': 'audio/ogg',
      'Content-Length': String(fileBuffer.length),
    },
  });
};
