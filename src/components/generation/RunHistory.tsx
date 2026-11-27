import { useEffect, useRef, useState } from 'react';
import type { GenerationRun, GenerationStep } from '../../types/generation';
import { errorMessage, listRuns } from '../../lib/generationClient';

interface RunHistoryProps {
  /** Cambiar este valor recarga el historial al instante (p. ej. tras «Generar ahora»). */
  refreshToken: number;
  /** Recibe cada lista cargada: el padre la usa para bloquear los temas en curso. */
  onRunsChange?: (runs: GenerationRun[]) => void;
}

const LIMIT = 20;
/** Con algún run en curso se consulta cada 3 s; si no, cada 30 s. */
const POLL_ACTIVE_MS = 3_000;
const POLL_IDLE_MS = 30_000;

const STEP_LABEL: Record<GenerationStep, string> = {
  research: 'Investigando',
  write: 'Escribiendo',
  translate: 'Traduciendo',
  files: 'Guardando archivos',
  audio: 'Generando audio',
  done: 'Finalizando',
};

const GHOST =
  'rounded-md border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 light:border-zinc-300 light:text-zinc-800 light:hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500';

const rtf = new Intl.RelativeTimeFormat('es', { numeric: 'auto' });

interface StatusView {
  label: string;
  className: string;
  pulse: boolean;
}

function statusView(run: GenerationRun): StatusView {
  if (run.status === 'success') {
    return {
      label: 'Completada',
      className: 'bg-emerald-500/15 text-emerald-300 light:bg-emerald-50 light:text-emerald-700',
      pulse: false,
    };
  }
  if (run.status === 'error') {
    return {
      label: 'Error',
      className: 'bg-red-500/15 text-red-300 light:bg-red-50 light:text-red-700',
      pulse: false,
    };
  }
  // running sin step = en cola (aún no ha empezado el pipeline).
  if (run.step === null) {
    return {
      label: 'En cola',
      className: 'bg-zinc-700/40 text-zinc-300 light:bg-zinc-100 light:text-zinc-600',
      pulse: true,
    };
  }
  return {
    label: `En curso · ${STEP_LABEL[run.step] ?? 'Procesando'}`,
    className: 'bg-indigo-500/15 text-indigo-300 light:bg-indigo-50 light:text-indigo-700',
    pulse: true,
  };
}

/** Fecha relativa en español: "hace 5 minutos", "ayer", o "3 mar" si es de hace más de una semana. */
function formatRelative(ts: number, now: number): string {
  const seconds = (ts - now) / 1000;
  const abs = Math.abs(seconds);
  if (abs >= 7 * 86_400) {
    return new Date(ts).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
  }
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['day', 86_400],
    ['hour', 3_600],
    ['minute', 60],
  ];
  for (const [unit, size] of units) {
    if (abs >= size) return rtf.format(Math.round(seconds / size), unit);
  }
  return rtf.format(Math.round(seconds), 'second');
}

/** Duración compacta: "42 s", "3 min 5 s", "1 h 2 min". */
function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return m > 0 ? `${h} h ${m} min` : `${h} h`;
  if (m > 0) return s > 0 ? `${m} min ${s} s` : `${m} min`;
  return `${s} s`;
}

export function RunHistory({ refreshToken, onRunsChange }: RunHistoryProps) {
  const [runs, setRuns] = useState<GenerationRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const onRunsChangeRef = useRef(onRunsChange);

  useEffect(() => {
    onRunsChangeRef.current = onRunsChange;
  }, [onRunsChange]);

  // Un único ciclo de sondeo: se reinicia con refreshToken o con «Reintentar», y se
  // detiene mientras la pestaña está oculta (se reanuda con visibilitychange).
  useEffect(() => {
    let stopped = false;
    let inFlight = false;
    let timer: number | undefined;
    let latest: GenerationRun[] = [];

    const clearTimer = () => {
      window.clearTimeout(timer);
      timer = undefined;
    };

    const schedule = () => {
      clearTimer();
      if (stopped || document.visibilityState === 'hidden') return;
      const active = latest.some((r) => r.status === 'running');
      timer = window.setTimeout(() => void load(), active ? POLL_ACTIVE_MS : POLL_IDLE_MS);
    };

    async function load() {
      clearTimer();
      if (inFlight) return;
      inFlight = true;
      try {
        const next = await listRuns(LIMIT);
        if (stopped) return;
        latest = next;
        setRuns(next);
        setError(null);
        onRunsChangeRef.current?.(next);
      } catch (e) {
        if (!stopped) setError(errorMessage(e));
      } finally {
        inFlight = false;
        if (!stopped) schedule();
      }
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void load();
      else clearTimer();
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    void load();
    return () => {
      stopped = true;
      clearTimer();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [refreshToken, retry]);

  return (
    <div className="space-y-3">
      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-900/50 bg-red-900/20 px-3 py-2 text-sm text-red-300 light:border-red-300 light:bg-red-50 light:text-red-700"
        >
          <span className="min-w-0 break-words">No se pudo actualizar el historial: {error}</span>
          <button type="button" onClick={() => setRetry((n) => n + 1)} className={GHOST}>
            Reintentar
          </button>
        </div>
      )}

      {runs === null ? (
        !error && (
          <p role="status" className="py-10 text-center text-sm text-zinc-500">
            Cargando historial…
          </p>
        )
      ) : runs.length === 0 ? (
        <p className="rounded-xl border border-dashed border-zinc-800 px-4 py-10 text-center text-sm text-zinc-500 light:border-zinc-300 light:text-zinc-400">
          Todavía no hay ejecuciones.
        </p>
      ) : (
        <ul
          aria-label="Ejecuciones recientes"
          className="divide-y divide-zinc-800 overflow-hidden rounded-xl border border-zinc-800 light:divide-zinc-200 light:border-zinc-200"
        >
          {runs.map((run) => (
            <RunRow key={run.id} run={run} now={Date.now()} />
          ))}
        </ul>
      )}
    </div>
  );
}

function RunRow({ run, now }: { run: GenerationRun; now: number }) {
  const status = statusView(run);
  const startedAt = new Date(run.started_at);
  const exact = startedAt.toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' });
  const duration = formatDuration((run.finished_at ?? now) - run.started_at);
  const sessionHref =
    run.status === 'success' && run.session_date && run.session_topic
      ? `/session/${encodeURIComponent(run.session_date)}/${encodeURIComponent(run.session_topic)}`
      : null;

  return (
    <li className="space-y-3 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="break-words font-semibold text-zinc-100 light:text-zinc-900">
            {run.topic_name}
          </p>
          <p className="mt-0.5 text-xs text-zinc-500">
            {run.trigger === 'schedule' ? 'Programada' : 'Manual'} ·{' '}
            <time dateTime={startedAt.toISOString()} title={exact}>
              {formatRelative(run.started_at, now)}
            </time>{' '}
            · Duración {duration}
          </p>
        </div>
        <span
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${status.className}`}
        >
          {status.pulse && (
            <span aria-hidden="true" className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
          )}
          {status.label}
        </span>
      </div>

      {run.status === 'error' && (
        <p className="break-words rounded-md border border-red-900/50 bg-red-900/20 px-3 py-2 text-sm text-red-300 light:border-red-300 light:bg-red-50 light:text-red-700">
          {run.error || 'Error sin detalle.'}
        </p>
      )}

      {sessionHref && (
        <a
          href={sessionHref}
          className="inline-block text-sm font-medium text-indigo-400 transition hover:text-indigo-300 light:text-indigo-600 light:hover:text-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500"
        >
          Abrir sesión →
        </a>
      )}

      <details>
        <summary className="cursor-pointer text-xs text-zinc-400 transition hover:text-zinc-200 light:text-zinc-500 light:hover:text-zinc-800">
          Ver registro
        </summary>
        <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-zinc-950 p-3 font-mono text-xs leading-relaxed text-zinc-300 light:bg-zinc-100 light:text-zinc-700">
          {run.log || 'Sin registro.'}
        </pre>
      </details>
    </li>
  );
}
