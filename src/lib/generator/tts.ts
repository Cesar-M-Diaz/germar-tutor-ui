/**
 * Síntesis de una parte de audio: lanza scripts/tts_edge.py con el texto por stdin.
 * Reintenta fallos de proceso (código distinto de 0 o timeout) con espera creciente;
 * tras cada intento verifica que existan el audio y un .cues.json con alineación.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isRecord } from '../api';

const DEFAULT_TIMEOUT_MS = 180_000;
const DEFAULT_BACKOFF_MS = [2_000, 5_000];
const STDERR_MESSAGE_CHARS = 500;
const STDERR_KEEP_BYTES = 4_000;

export interface SynthesizePartInput {
  text: string;
  /** Ruta del audio de salida (la extensión .ogg es el contrato del feed; el contenido es MP3). */
  audioPath: string;
  /** Ruta del sidecar de alineación `.cues.json`. */
  cuesPath: string;
  signal?: AbortSignal;
  /** Solo para tests: tiempo máximo por intento. */
  timeoutMs?: number;
  /** Solo para tests: esperas antes de cada reintento (el número de reintentos es su longitud). */
  backoffMs?: number[];
}

/** Error que no se reintenta (ejecutable ausente, salida incompleta tras código 0…). */
class TtsFatalError extends Error {}

function abortError(): Error {
  return new Error('Generación cancelada');
}

export function ttsPython(): string {
  return process.env.TTS_PYTHON?.trim() || 'python3';
}

export function ttsScriptPath(): string {
  return path.resolve(process.cwd(), 'scripts', 'tts_edge.py');
}

interface AttemptResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
  timedOut: boolean;
}

function runOnce(
  text: string,
  audioPath: string,
  cuesPath: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<AttemptResult> {
  return new Promise<AttemptResult>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const child = spawn(ttsPython(), [ttsScriptPath(), audioPath, cuesPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUTF8: '1' },
      windowsHide: true,
    });

    const stderrChunks: Buffer[] = [];
    let stderrBytes = 0;
    let timedOut = false;
    let settled = false;

    const onAbort = (): void => {
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    const cleanup = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout?.resume();
    child.stderr?.on('data', (chunk: Buffer | string) => {
      const buffer = Buffer.from(chunk);
      stderrChunks.push(buffer);
      stderrBytes += buffer.length;
      while (stderrBytes > STDERR_KEEP_BYTES && stderrChunks.length > 1) {
        stderrBytes -= stderrChunks.shift()?.length ?? 0;
      }
    });
    // Python puede terminar antes de leer stdin (EPIPE): el resultado lo dice el código de salida.
    child.stdin?.on('error', () => {});

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new TtsFatalError(`No se pudo ejecutar ${ttsPython()}: ${err.message}`));
    });
    child.on('close', (code, exitSignal) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        code,
        signal: exitSignal,
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
        timedOut,
      });
    });

    child.stdin?.end(text, 'utf-8');
  });
}

function stderrTail(stderr: string): string {
  const trimmed = stderr.trim();
  if (!trimmed) return '(sin mensaje de error)';
  return trimmed.length > STDERR_MESSAGE_CHARS ? `…${trimmed.slice(-STDERR_MESSAGE_CHARS)}` : trimmed;
}

function removeIfExists(file: string): void {
  fs.rmSync(file, { force: true });
}

/** Comprueba que el script dejó el audio y un sidecar con alineación. */
function verifyOutputs(audioPath: string, cuesPath: string): void {
  if (!fs.existsSync(audioPath) || fs.statSync(audioPath).size === 0) {
    throw new TtsFatalError('el script terminó sin escribir el audio');
  }
  if (!fs.existsSync(cuesPath)) {
    throw new TtsFatalError('el script terminó sin escribir el archivo de cues');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(cuesPath, 'utf-8'));
  } catch {
    throw new TtsFatalError('el archivo de cues no es JSON válido');
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.cues) || parsed.cues.length === 0) {
    throw new TtsFatalError('el archivo de cues no tiene alineación (lista "cues" vacía)');
  }
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Genera el audio y el sidecar de cues de un texto. Lanza si, tras los reintentos,
 * el proceso sigue fallando, o si la salida está incompleta.
 */
export async function synthesizePart(input: SynthesizePartInput): Promise<void> {
  const { text, audioPath, cuesPath, signal } = input;
  if (!text.trim()) throw new Error('El texto de la parte está vacío');
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const backoff = input.backoffMs ?? DEFAULT_BACKOFF_MS;

  let lastProblem = '';
  for (let attempt = 0; attempt <= backoff.length; attempt += 1) {
    if (attempt > 0) await sleep(backoff[attempt - 1], signal);
    removeIfExists(audioPath);
    removeIfExists(cuesPath);

    const outcome = await runOnce(text, audioPath, cuesPath, timeoutMs, signal);
    if (signal?.aborted) throw abortError();
    if (outcome.code === 0) {
      verifyOutputs(audioPath, cuesPath);
      return;
    }
    lastProblem = outcome.timedOut
      ? `tiempo de espera agotado (${Math.round(timeoutMs / 1000)} s)`
      : `código de salida ${outcome.code ?? outcome.signal ?? 'desconocido'}: ${stderrTail(outcome.stderr)}`;
  }
  throw new Error(`No se pudo generar el audio tras ${backoff.length + 1} intentos: ${lastProblem}`);
}
