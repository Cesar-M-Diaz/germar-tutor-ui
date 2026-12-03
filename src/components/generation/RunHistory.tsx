import { useEffect, useRef, useState } from 'react';
import type { GenerationRun, GenerationStep } from '../../types/generation';
import type { BaseLanguage } from '../../lib/preferences';
import { t } from '../../lib/i18n';
import { cancelRun, errorMessage, listRuns } from '../../lib/generationClient';

interface RunHistoryProps {
  /** Changing this value reloads the history immediately (e.g. after «Generar ahora»). */
  refreshToken: number;
  /** Receives each loaded list: the parent uses it to lock the topics in progress. */
  onRunsChange?: (runs: GenerationRun[]) => void;
  /** Base language of the UI; defaults to Spanish. */
  lang?: BaseLanguage;
}

const LIMIT = 20;
/** While any run is in progress it polls every 3 s; otherwise every 30 s. */
const POLL_ACTIVE_MS = 3_000;
const POLL_IDLE_MS = 30_000;

const STEP_LABEL_KEYS = {
  research: 'generation.stepResearch',
  write: 'generation.stepWrite',
  translate: 'generation.stepTranslate',
  files: 'generation.stepFiles',
  audio: 'generation.stepAudio',
  done: 'generation.stepDone',
} as const satisfies Record<GenerationStep, string>;

/**
 * Labels that the shared dictionary (src/lib/i18n.ts, another workstream) does
 * not expose yet; bilingual so the history is not left half-done.
 */
const COPY: Record<
  BaseLanguage,
  {
    scheduled: string;
    manual: string;
    audio: string;
    duration: string;
    refreshError: string;
    queued: string;
    cancel: string;
    canceling: string;
    cancelError: string;
  }
> = {
  es: {
    scheduled: 'Programada',
    manual: 'Manual',
    audio: 'Audio regenerado',
    duration: 'Duración',
    refreshError: 'No se pudo actualizar el historial',
    queued: 'En cola',
    cancel: 'Cancelar',
    canceling: 'Cancelando…',
    cancelError: 'No se pudo cancelar',
  },
  en: {
    scheduled: 'Scheduled',
    manual: 'Manual',
    audio: 'Audio regenerated',
    duration: 'Duration',
    refreshError: 'Could not refresh the history',
    queued: 'Queued',
    cancel: 'Cancel',
    canceling: 'Cancelling…',
    cancelError: 'Could not cancel',
  },
};

/** Label of how a run was requested: scheduled, manual or an audio regeneration. */
function runLabel(trigger: GenerationRun['trigger'], lang: BaseLanguage): string {
  if (trigger === 'schedule') return COPY[lang].scheduled;
  return trigger === 'audio' ? COPY[lang].audio : COPY[lang].manual;
}

const RTF: Record<BaseLanguage, Intl.RelativeTimeFormat> = {
  es: new Intl.RelativeTimeFormat('es', { numeric: 'auto' }),
  en: new Intl.RelativeTimeFormat('en', { numeric: 'auto' }),
};

const GHOST =
  'inline-flex items-center justify-center rounded-[3px] border border-[var(--bh-border-strong)] bg-[var(--bh-surface-2)] px-3 py-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.09em] text-[var(--bh-text)] transition hover:border-vermilion hover:text-vermilion focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vermilion';

/** Relative date in the base language: "hace 5 minutos", "ayer", or "3 mar". */
function formatRelative(ts: number, now: number, lang: BaseLanguage): string {
  const seconds = (ts - now) / 1000;
  const abs = Math.abs(seconds);
  if (abs >= 7 * 86_400) {
    return new Date(ts).toLocaleDateString(lang === 'en' ? 'en-US' : 'es-ES', {
      day: 'numeric',
      month: 'short',
    });
  }
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['day', 86_400],
    ['hour', 3_600],
    ['minute', 60],
  ];
  for (const [unit, size] of units) {
    if (abs >= size) return RTF[lang].format(Math.round(seconds / size), unit);
  }
  return RTF[lang].format(Math.round(seconds), 'second');
}

/** Compact duration: "42 s", "3 min 5 s", "1 h 2 min". */
function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return m > 0 ? `${h} h ${m} min` : `${h} h`;
  if (m > 0) return s > 0 ? `${m} min ${s} s` : `${m} min`;
  return `${s} s`;
}

interface StatusView {
  tag: string;
  tagClass: string;
  label: string;
  pulse: boolean;
}

function statusView(run: GenerationRun, lang: BaseLanguage): StatusView {
  if (run.status === 'success') {
    return {
      tag: '[OK]',
      tagClass: 'text-emerald-400 light:text-emerald-700',
      label: t(lang, 'generation.statusSuccess'),
      pulse: false,
    };
  }
  if (run.status === 'error') {
    return {
      tag: '[ERR]',
      tagClass: 'text-red-400 light:text-red-700',
      label: t(lang, 'generation.statusError'),
      pulse: false,
    };
  }
  // running with no step = queued (the pipeline has not started yet).
  const label =
    run.step === null
      ? COPY[lang].queued
      : `${t(lang, 'generation.statusRunning')} · ${t(lang, STEP_LABEL_KEYS[run.step] as Parameters<typeof t>[1])}`;
  return {
    tag: '[RUN]',
    tagClass: 'text-vermilion',
    label,
    pulse: true,
  };
}

export function RunHistory({ refreshToken, onRunsChange, lang = 'es' }: RunHistoryProps) {
  const [runs, setRuns] = useState<GenerationRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Bumped to reload the history: by «Reintentar» and after a cancel.
  const [reload, setReload] = useState(0);
  const [cancelingId, setCancelingId] = useState<string | null>(null);
  // Runs whose cancel was accepted: a running one stays listed until its pipeline stops.
  const [cancelRequested, setCancelRequested] = useState<ReadonlySet<string>>(() => new Set());
  const [cancelFailure, setCancelFailure] = useState<{ runId: string; message: string } | null>(null);
  const onRunsChangeRef = useRef(onRunsChange);

  useEffect(() => {
    onRunsChangeRef.current = onRunsChange;
  }, [onRunsChange]);

  // A single polling cycle: it restarts with refreshToken or with reload, and
  // it stops while the tab is hidden (it resumes on visibilitychange).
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
  }, [refreshToken, reload]);

  async function cancel(runId: string) {
    setCancelingId(runId);
    setCancelFailure(null);
    try {
      await cancelRun(runId);
      setCancelRequested((requested) => new Set(requested).add(runId));
    } catch (e) {
      setCancelFailure({ runId, message: errorMessage(e) });
    } finally {
      setCancelingId(null);
      // A queued run closes at once; a running one closes when its pipeline stops, and polling shows it.
      setReload((n) => n + 1);
    }
  }

  return (
    <div className="space-y-3">
      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-red-500/50 bg-red-500/10 px-3 py-2 font-mono text-[11px] text-red-400 light:text-red-700"
        >
          <span className="min-w-0 break-words">
            {COPY[lang].refreshError}: {error}
          </span>
          <button type="button" onClick={() => setReload((n) => n + 1)} className={GHOST}>
            {t(lang, 'common.retry')}
          </button>
        </div>
      )}

      {runs === null ? (
        !error && (
          <p role="status" className="py-10 text-center text-sm text-[var(--bh-muted)]">
            {t(lang, 'common.loading')}
          </p>
        )
      ) : runs.length === 0 ? (
        <p className="rounded-[4px] border border-dashed border-[var(--bh-border)] px-4 py-10 text-center text-sm text-[var(--bh-muted)]">
          {t(lang, 'generation.noRuns')}
        </p>
      ) : (
        <ul
          aria-label={t(lang, 'generation.history')}
          className="divide-y divide-[var(--bh-border)] overflow-hidden rounded-[4px] border border-[var(--bh-border)] bg-[var(--bh-surface)]"
        >
          {runs.map((run) => (
            <RunRow
              key={run.id}
              run={run}
              now={Date.now()}
              lang={lang}
              cancelling={cancelingId === run.id || cancelRequested.has(run.id)}
              cancelDisabled={cancelingId !== null}
              cancelMessage={cancelFailure?.runId === run.id ? cancelFailure.message : null}
              onCancel={() => void cancel(run.id)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

interface RunRowProps {
  run: GenerationRun;
  now: number;
  lang: BaseLanguage;
  /** The cancel of this row is being sent, or was accepted and the run has not stopped yet. */
  cancelling: boolean;
  /** Any cancel request is being sent: the cancel buttons are disabled meanwhile. */
  cancelDisabled: boolean;
  /** Message of the last failed cancel of this row, if any. */
  cancelMessage: string | null;
  onCancel: () => void;
}

function RunRow({ run, now, lang, cancelling, cancelDisabled, cancelMessage, onCancel }: RunRowProps) {
  const status = statusView(run, lang);
  const startedAt = new Date(run.started_at);
  const exact = startedAt.toLocaleString(lang === 'en' ? 'en-US' : 'es-ES', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const duration = formatDuration((run.finished_at ?? now) - run.started_at);
  const sessionHref =
    run.status === 'success' && run.session_date && run.session_topic
      ? `/session/${encodeURIComponent(run.session_date)}/${encodeURIComponent(run.session_topic)}`
      : null;

  return (
    <li className="p-4 font-mono">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2">
            <span className={status.pulse ? 'animate-pulse ' + status.tagClass : status.tagClass}>
              {status.tag}
            </span>
            <span className="break-words text-[12px] font-semibold text-[var(--bh-text)]">
              {run.topic_name}
            </span>
          </p>
          <p className="mt-1 text-[10px] uppercase tracking-[0.06em] text-[var(--bh-muted)]">
            {runLabel(run.trigger, lang)} ·{' '}
            <time dateTime={startedAt.toISOString()} title={exact}>
              {formatRelative(run.started_at, now, lang)}
            </time>{' '}
            · <span aria-hidden="true">⏱</span>{' '}
            <span className="sr-only">{COPY[lang].duration}: </span>
            {duration}
          </p>
          <p className="mt-1 text-[10px] uppercase tracking-[0.06em] text-[var(--bh-muted)]">
            {status.label}
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          {sessionHref && (
            <a
              href={sessionHref}
              className="font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-[var(--bh-text)] underline decoration-vermilion decoration-1 underline-offset-4 transition hover:text-vermilion focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vermilion"
            >
              {t(lang, 'feed.open')} →
            </a>
          )}
          {run.status === 'running' && (
            <button
              type="button"
              onClick={onCancel}
              disabled={cancelDisabled || cancelling}
              aria-label={`${COPY[lang].cancel}: ${run.topic_name}`}
              className={`${GHOST} disabled:cursor-not-allowed disabled:opacity-50`}
            >
              {cancelling ? COPY[lang].canceling : COPY[lang].cancel}
            </button>
          )}
        </div>
      </div>

      {run.status === 'error' && (
        <p className="mt-2 break-words rounded-[2px] border-l-2 border-l-red-500 bg-red-500/10 px-3 py-2 font-mono text-[11px] text-red-400 light:text-red-700">
          {run.error || t(lang, 'common.error')}
        </p>
      )}
      {cancelMessage && (
        <p
          role="alert"
          className="mt-2 break-words rounded-[2px] border-l-2 border-l-red-500 bg-red-500/10 px-3 py-2 font-mono text-[11px] text-red-400 light:text-red-700"
        >
          {COPY[lang].cancelError}: {cancelMessage}
        </p>
      )}

      <details className="mt-2">
        <summary className="cursor-pointer font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--bh-muted)] transition hover:text-vermilion">
          {t(lang, 'generation.log')}
        </summary>
        <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-[3px] border border-[#26262e] bg-[#0b0b0e] p-3 font-mono text-[11px] leading-relaxed text-[#d4d4d8]">
          {run.log || t(lang, 'common.none')}
        </pre>
      </details>
    </li>
  );
}
