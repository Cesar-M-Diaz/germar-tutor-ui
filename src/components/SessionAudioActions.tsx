import { useEffect, useId, useRef, useState } from 'react';
import { t } from '../lib/i18n';
import type { BaseLanguage } from '../lib/preferences';

interface Props {
  lang: BaseLanguage;
  sessionDate: string;
  sessionTopic: string;
}

/** One part of the answer of POST .../realign (src/lib/generator/realign.ts). */
interface RealignPart {
  part: number;
  status: 'aligned' | 'unchanged' | 'skipped';
  reason?: string;
}

/** What the last action left under the buttons. */
interface Feedback {
  tone: 'ok' | 'error';
  /** Lines of text: the parts of a re-alignment, or an error. */
  lines: string[];
  /** True once a regeneration is queued (the line links to the generation page). */
  queued: boolean;
}

/** The page reloads this long after a re-alignment, so the player reads the new cues. */
const RELOAD_DELAY_MS = 2500;

/** The server's message of a failed call (JSON `{ error }`), or the generic one. */
async function failureText(res: Response, lang: BaseLanguage): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === 'string' && body.error.trim() !== '') return body.error;
  } catch {
    // Not JSON: the generic message below is shown.
  }
  return t(lang, 'session.audioError');
}

function partLine(part: RealignPart, lang: BaseLanguage): string {
  if (part.status === 'aligned') return t(lang, 'session.audioPartAligned', { part: part.part });
  const key = part.status === 'unchanged' ? 'session.audioPartUnchanged' : 'session.audioPartSkipped';
  return t(lang, key, { part: part.part, reason: part.reason ?? '' });
}

/**
 * "Audio" menu of the session header, shown only for sessions with audio: re-aligns the cues
 * (free) or regenerates the audio (paid, queued in the generation queue).
 */
export function SessionAudioActions({ lang, sessionDate, sessionTopic }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<'realign' | 'regenerate' | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const endpoint = `/api/sessions/${encodeURIComponent(sessionDate)}/${encodeURIComponent(sessionTopic)}`;

  // Escape and a click outside close the menu.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const onPointer = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  async function realign(): Promise<void> {
    setBusy('realign');
    setFeedback(null);
    try {
      const res = await fetch(`${endpoint}/realign`, { method: 'POST' });
      if (!res.ok) {
        setFeedback({ tone: 'error', lines: [await failureText(res, lang)], queued: false });
        return;
      }
      const body = (await res.json()) as { parts: RealignPart[] };
      // Reload only when a part got new cues: otherwise the reload would only erase the reasons.
      const changed = body.parts.some((part) => part.status === 'aligned');
      setFeedback({
        tone: 'ok',
        lines: [
          ...body.parts.map((part) => partLine(part, lang)),
          ...(changed ? [t(lang, 'session.audioRealignDone')] : []),
        ],
        queued: false,
      });
      if (changed) window.setTimeout(() => window.location.reload(), RELOAD_DELAY_MS);
    } catch {
      setFeedback({ tone: 'error', lines: [t(lang, 'session.audioError')], queued: false });
    } finally {
      setBusy(null);
    }
  }

  async function regenerate(): Promise<void> {
    if (!window.confirm(t(lang, 'session.audioRegenerateConfirm'))) return;
    setBusy('regenerate');
    setFeedback(null);
    try {
      const res = await fetch(`${endpoint}/regenerate-audio`, { method: 'POST' });
      if (!res.ok) {
        setFeedback({ tone: 'error', lines: [await failureText(res, lang)], queued: false });
        return;
      }
      setFeedback({ tone: 'ok', lines: [], queued: true });
    } catch {
      setFeedback({ tone: 'error', lines: [t(lang, 'session.audioError')], queued: false });
    } finally {
      setBusy(null);
    }
  }

  const actionClass =
    'bh-btn-outline min-h-9 w-full justify-start px-3 py-2 text-left text-[10px] disabled:opacity-50';

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className="bh-btn-outline min-h-9 gap-1.5 px-2 py-1.5 text-[9px] sm:min-h-0 sm:px-2.5 sm:py-2 sm:text-[10px]"
      >
        {t(lang, 'session.audio')}
      </button>
      {open && (
        <div
          id={panelId}
          className="absolute right-0 top-full z-[70] mt-2 flex w-72 max-w-[calc(100vw-2rem)] flex-col gap-2 border border-[var(--bh-border)] bg-[var(--bh-surface)] p-3 shadow-lg"
        >
          <button type="button" onClick={realign} disabled={busy !== null} className={actionClass}>
            {busy === 'realign' ? t(lang, 'session.audioRealigning') : t(lang, 'session.audioRealign')}
          </button>
          <p className="text-[11px] text-[var(--bh-muted)]">{t(lang, 'session.audioRealignHint')}</p>
          <button type="button" onClick={regenerate} disabled={busy !== null} className={actionClass}>
            {t(lang, 'session.audioRegenerate')}
          </button>
          <p className="text-[11px] text-[var(--bh-muted)]">{t(lang, 'session.audioRegenerateHint')}</p>
          <div role="status" aria-live="polite" className="flex flex-col gap-1 text-[11px]">
            {feedback?.queued && (
              <p className="text-[var(--bh-text)]">
                {t(lang, 'session.audioQueued')}{' '}
                <a href="/generation" className="underline underline-offset-2">
                  {t(lang, 'session.audioGeneration')}
                </a>
              </p>
            )}
            {feedback?.lines.map((line, index) => (
              <p
                key={`${index}-${line}`}
                className={feedback.tone === 'error' ? 'text-[var(--bh-accent)]' : 'text-[var(--bh-text)]'}
              >
                {line}
              </p>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
