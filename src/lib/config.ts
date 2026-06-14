import path from 'node:path';

const DEFAULT_OUTPUT_DIR = '/home/cesardiaz/.hermes/cron/output/german-news-feed';

export function getOutputDir(): string {
  return process.env.FEED_OUTPUT_DIR ?? DEFAULT_OUTPUT_DIR;
}

export function getAllowedAudioDir(): string {
  return path.resolve(getOutputDir());
}

export function getDataDir(): string {
  const defaultDir = path.join(process.env.HOME ?? '/tmp', '.germar-tutor', 'data');
  return process.env.DATA_DIR ?? defaultDir;
}
