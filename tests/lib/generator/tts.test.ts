import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { synthesizePart, ttsScriptPath } from '../../../src/lib/generator/tts';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

interface Behavior {
  /** Código de salida (por defecto 0). */
  code?: number;
  stderr?: string;
  /** Con código 0: escribir (o no) el audio. Por defecto sí. */
  writeAudio?: boolean;
  /** Con código 0: contenido del sidecar. Por defecto una alineación válida. */
  cues?: 'valid' | 'empty' | 'none' | 'invalid';
  /** No termina nunca (solo cierra si se mata). */
  hang?: boolean;
  /** Error de arranque (p. ej. ejecutable inexistente). */
  spawnError?: boolean;
}

interface SpawnRecord {
  command: string;
  args: string[];
  stdin: string;
  kill: Mock<(signal?: string) => void>;
}

let behaviors: Behavior[] = [];
let records: SpawnRecord[] = [];
let dir: string;
let audioPath: string;
let cuesPath: string;
const savedPython = process.env.TTS_PYTHON;

function fakeSpawn(command: string, args: string[]) {
  const behavior = behaviors.shift() ?? { code: 0 };
  const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
  const record: SpawnRecord = { command, args: [...args], stdin: '', kill: vi.fn<(signal?: string) => void>() };
  records.push(record);

  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new Writable({
    write(chunk, _encoding, callback) {
      record.stdin += chunk.toString('utf-8');
      callback();
    },
  });
  child.kill = (signal?: string) => {
    record.kill(signal);
    setImmediate(() => child.emit('close', null, signal ?? 'SIGTERM'));
    return true;
  };

  if (behavior.spawnError) {
    setImmediate(() => child.emit('error', Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' })));
    return child;
  }

  (child.stdin as Writable).on('finish', () => {
    if (behavior.hang) return;
    setImmediate(() => {
      if (behavior.stderr) (child.stderr as PassThrough).write(behavior.stderr);
      const code = behavior.code ?? 0;
      if (code === 0) {
        if (behavior.writeAudio !== false) fs.writeFileSync(args[1], Buffer.from('ID3-fake-mp3'));
        const cues = behavior.cues ?? 'valid';
        if (cues === 'valid') {
          fs.writeFileSync(
            args[2],
            JSON.stringify({ voice: 'de-DE-KatjaNeural', text: record.stdin, cues: [{ offset: 0.1, duration: 1.2, text: 'Hallo.' }] }),
          );
        } else if (cues === 'empty') {
          fs.writeFileSync(args[2], JSON.stringify({ voice: 'de-DE-KatjaNeural', text: record.stdin, cues: [] }));
        } else if (cues === 'invalid') {
          fs.writeFileSync(args[2], '{no es json');
        }
      }
      setImmediate(() => child.emit('close', code, null));
    });
  });
  return child;
}

beforeEach(() => {
  behaviors = [];
  records = [];
  delete process.env.TTS_PYTHON;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-test-'));
  audioPath = path.join(dir, 'x-part1.ogg');
  cuesPath = path.join(dir, 'x-part1.cues.json');
  vi.mocked(spawn).mockReset();
  vi.mocked(spawn).mockImplementation(((command: string, args: string[]) => fakeSpawn(command, args)) as never);
});

afterEach(() => {
  if (savedPython === undefined) delete process.env.TTS_PYTHON;
  else process.env.TTS_PYTHON = savedPython;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('synthesizePart', () => {
  it('pasa el texto por stdin y solo las rutas como argumentos', async () => {
    behaviors = [{ code: 0 }];
    await synthesizePart({ text: 'Hallo Welt. Das ist ein Test.', audioPath, cuesPath, backoffMs: [] });

    expect(records).toHaveLength(1);
    expect(records[0].command).toBe('python3');
    expect(records[0].args).toEqual([ttsScriptPath(), audioPath, cuesPath]);
    expect(ttsScriptPath()).toMatch(/scripts[\\/]tts_edge\.py$/);
    expect(records[0].args.join(' ')).not.toContain('Hallo');
    expect(records[0].stdin).toBe('Hallo Welt. Das ist ein Test.');
    expect(fs.existsSync(audioPath)).toBe(true);
    expect(fs.existsSync(cuesPath)).toBe(true);
  });

  it('usa TTS_PYTHON como intérprete cuando está definido', async () => {
    process.env.TTS_PYTHON = '/opt/hermes/venv/bin/python';
    behaviors = [{ code: 0 }];
    await synthesizePart({ text: 'Hallo.', audioPath, cuesPath, backoffMs: [] });
    expect(records[0].command).toBe('/opt/hermes/venv/bin/python');
  });

  it('reintenta tras un fallo del proceso y acepta el segundo intento', async () => {
    behaviors = [{ code: 1, stderr: 'error de red transitorio' }, { code: 0 }];
    await synthesizePart({ text: 'Hallo.', audioPath, cuesPath, backoffMs: [0, 0] });
    expect(records).toHaveLength(2);
    expect(fs.existsSync(audioPath)).toBe(true);
  });

  it('tras agotar los reintentos informa del último stderr', async () => {
    behaviors = [
      { code: 1, stderr: 'primer fallo' },
      { code: 1, stderr: 'segundo fallo' },
      { code: 1, stderr: 'tercer fallo' },
    ];
    const err = await synthesizePart({ text: 'Hallo.', audioPath, cuesPath, backoffMs: [0, 0] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('3 intentos');
    expect((err as Error).message).toContain('tercer fallo');
    expect(records).toHaveLength(3);
  });

  it('trunca el stderr del mensaje a 500 caracteres conservando el final', async () => {
    behaviors = [{ code: 1, stderr: `${'a'.repeat(1500)}FIN DEL ERROR` }];
    const err = await synthesizePart({ text: 'Hallo.', audioPath, cuesPath, backoffMs: [] }).catch((e: unknown) => e);
    const message = (err as Error).message;
    expect(message).toContain('FIN DEL ERROR');
    const run = message.match(/a+/)?.[0] ?? '';
    expect(run.length).toBeLessThanOrEqual(500);
  });

  it('si el proceso termina con código 0 pero no hay cues, falla sin reintentar', async () => {
    behaviors = [{ code: 0, cues: 'none' }];
    await expect(
      synthesizePart({ text: 'Hallo.', audioPath, cuesPath, backoffMs: [0, 0] }),
    ).rejects.toThrow(/cues/);
    expect(records).toHaveLength(1);
  });

  it('cues con lista vacía o JSON inválido es un error de alineación', async () => {
    behaviors = [{ code: 0, cues: 'empty' }];
    await expect(synthesizePart({ text: 'Hallo.', audioPath, cuesPath, backoffMs: [] })).rejects.toThrow(/alineación/);

    behaviors = [{ code: 0, cues: 'invalid' }];
    await expect(synthesizePart({ text: 'Hallo.', audioPath, cuesPath, backoffMs: [] })).rejects.toThrow(/JSON/);
  });

  it('sin audio tras código 0 falla', async () => {
    behaviors = [{ code: 0, writeAudio: false }];
    await expect(synthesizePart({ text: 'Hallo.', audioPath, cuesPath, backoffMs: [] })).rejects.toThrow(/sin escribir el audio/);
  });

  it('mata el proceso al superar el tiempo máximo y reintenta', async () => {
    behaviors = [{ hang: true }, { code: 0 }];
    await synthesizePart({ text: 'Hallo.', audioPath, cuesPath, timeoutMs: 30, backoffMs: [0] });
    expect(records).toHaveLength(2);
    expect(records[0].kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('con el tiempo agotado en todos los intentos informa del timeout', async () => {
    behaviors = [{ hang: true }];
    await expect(
      synthesizePart({ text: 'Hallo.', audioPath, cuesPath, timeoutMs: 20, backoffMs: [] }),
    ).rejects.toThrow(/tiempo de espera agotado/);
  });

  it('una cancelación mata el proceso, no reintenta y lanza un error de cancelación', async () => {
    behaviors = [{ hang: true }, { code: 0 }];
    const controller = new AbortController();
    const promise = synthesizePart({
      text: 'Hallo.',
      audioPath,
      cuesPath,
      signal: controller.signal,
      timeoutMs: 60_000,
      backoffMs: [0],
    });
    setTimeout(() => controller.abort(), 20);
    await expect(promise).rejects.toThrow('Generación cancelada');
    expect(records).toHaveLength(1);
    expect(records[0].kill).toHaveBeenCalled();
  });

  it('un ejecutable inexistente falla de inmediato con un mensaje claro, sin reintentar', async () => {
    behaviors = [{ spawnError: true }, { code: 0 }];
    await expect(
      synthesizePart({ text: 'Hallo.', audioPath, cuesPath, backoffMs: [0, 0] }),
    ).rejects.toThrow(/No se pudo ejecutar python3/);
    expect(records).toHaveLength(1);
  });

  it('un texto vacío falla sin lanzar el proceso', async () => {
    await expect(synthesizePart({ text: '  \n ', audioPath, cuesPath })).rejects.toThrow(/vacío/);
    expect(records).toHaveLength(0);
  });
});
