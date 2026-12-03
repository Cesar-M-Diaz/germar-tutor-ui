/**
 * Decoding of existing audio (the feed's `.ogg` parts, which are MP3) to the PCM that the alignment
 * reads: s16le, 24 kHz, mono, the same format as the TTS output. The mirror of encodeMp3 in tts.ts.
 *
 * The input goes through stdin and the output through stdout, so no path or request text reaches
 * the command line: the argv is constant (AGENTS.md security rule 6). Every run has a timeout, a cap
 * on the decoded bytes and the caller's AbortSignal. Errors are fixed Spanish messages.
 */
import { spawn } from 'node:child_process';

const SAMPLE_RATE = 24_000;
const DECODE_TIMEOUT_MS = 60_000;
/** Decoded audio cap: 64 MB of PCM is about 22 minutes, far above one part (about 2.5 minutes). */
export const MAX_DECODED_PCM_BYTES = 64 * 1024 * 1024;
const STDERR_CHARS = 300;
const ABORTED_MESSAGE = 'La decodificación del audio se canceló.';

export interface DecodeOptions {
  signal?: AbortSignal;
  /** Time limit of the process (defaults to 60 s). */
  timeoutMs?: number;
  /** Cap on the decoded bytes (defaults to MAX_DECODED_PCM_BYTES). */
  maxPcmBytes?: number;
}

/** PCM s16le 24 kHz mono of an audio file (MP3 or any format ffmpeg detects from its content). */
export function decodeAudioToPcm(audio: Buffer, options: DecodeOptions = {}): Promise<Buffer> {
  const timeoutMs = options.timeoutMs ?? DECODE_TIMEOUT_MS;
  const maxPcmBytes = options.maxPcmBytes ?? MAX_DECODED_PCM_BYTES;
  return new Promise<Buffer>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error(ABORTED_MESSAGE));
      return;
    }
    const args = [
      '-loglevel', 'error',
      '-i', 'pipe:0',
      '-f', 's16le',
      '-ar', String(SAMPLE_RATE),
      '-ac', '1',
      'pipe:1',
    ];
    const child = spawn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const out: Buffer[] = [];
    let size = 0;
    let stderr = '';
    let settled = false;

    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      action();
    };
    const stop = (error: Error): void => {
      child.kill('SIGKILL');
      finish(() => reject(error));
    };
    const onAbort = (): void => stop(new Error(ABORTED_MESSAGE));
    const timer = setTimeout(() => {
      stop(new Error('ffmpeg tardó demasiado en decodificar el audio.'));
    }, timeoutMs);
    options.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout?.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxPcmBytes) {
        stop(new Error('El audio decodificado es demasiado largo.'));
        return;
      }
      out.push(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf-8')).slice(-STDERR_CHARS);
    });
    // ffmpeg may exit before reading all the input (EPIPE); the exit code tells the result.
    child.stdin?.on('error', () => {});
    child.on('error', (err: NodeJS.ErrnoException) => {
      finish(() =>
        reject(
          err.code === 'ENOENT'
            ? new Error('ffmpeg no está instalado')
            : new Error('ffmpeg no se pudo ejecutar.'),
        ),
      );
    });
    child.on('close', (code) => {
      finish(() => {
        if (code !== 0) {
          const detail = stderr.trim();
          reject(
            new Error(
              `ffmpeg no pudo decodificar el audio (código ${code ?? 'desconocido'})${detail ? `: ${detail}` : '.'}`,
            ),
          );
          return;
        }
        const pcm = Buffer.concat(out, size);
        if (pcm.length === 0 || pcm.length % 2 !== 0) reject(new Error('ffmpeg no produjo audio.'));
        else resolve(pcm);
      });
    });
    child.stdin?.end(audio);
  });
}
