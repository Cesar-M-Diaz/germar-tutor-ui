import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import type { Vocabulary, ReviewGrade } from '../types/vocabulary';
import type { BaseLanguage } from '../lib/preferences';
import type { I18nKey } from '../lib/i18n';
import { t } from '../lib/i18n';
import { Markdown } from './Markdown';
import { renderClozeBlank, extractClozeWord } from '../lib/cloze';
import { applyReview, type SrsState } from '../lib/srs';

interface Props {
  initialWords: Vocabulary[];
  /** Idioma base de la interfaz; por defecto español para no romper llamadas antiguas. */
  lang?: BaseLanguage;
}

type Direction = 'de2es' | 'es2de' | 'mixed';

const GRADES: { grade: ReviewGrade; key: I18nKey }[] = [
  { grade: 'again', key: 'practice.gradeAgain' },
  { grade: 'hard', key: 'practice.gradeHard' },
  { grade: 'good', key: 'practice.gradeGood' },
  { grade: 'easy', key: 'practice.gradeEasy' },
];

// Keys 1–4 map to GRADES[0..3] (De nuevo, Difícil, Bien, Fácil).
const GRADE_KEYS = ['1', '2', '3', '4'];

const DIRECTION_ORDER: Direction[] = ['de2es', 'es2de', 'mixed'];

/** Fisher–Yates shuffle (non-mutating). */
function shuffle<T>(arr: T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

/** Etiquetas de dirección: la traducción de la tarjeta está en el idioma base. */
function directionLabels(lang: BaseLanguage): Record<Direction, string> {
  const forward =
    lang === 'en' ? t(lang, 'practice.directionDeEn') : t(lang, 'practice.directionDeEs');
  const inverse =
    lang === 'en' ? t(lang, 'practice.directionEnDe') : t(lang, 'practice.directionEsDe');
  return { de2es: forward, es2de: inverse, mixed: t(lang, 'practice.directionMixed') };
}

/** Intervalo compacto y neutro para la pista de cada tecla: 10m, 3h, 6d, 2mo. */
function formatInterval(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(ms / 86_400_000);
  if (days < 30) return `${days}d`;
  return `${Math.round(days / 30)}mo`;
}

export function PracticeDeck({ initialWords, lang = 'es' }: Props) {
  const [pool, setPool] = useState<Vocabulary[]>(initialWords);
  const [direction, setDirection] = useState<Direction>('mixed');
  const [revealed, setRevealed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Index into the session queue: the (filtered + shuffled) pool followed by
  // cards re-queued after "De nuevo".
  const [cursor, setCursor] = useState(0);
  // Cards graded "De nuevo" (due again in 10 min): appended after the pool so
  // they come back later in this same session.
  const [requeued, setRequeued] = useState<Vocabulary[]>([]);
  // Synchronous in-flight guard. `submitting` is state, so a fast double
  // keypress could still see it unset and grade the same card twice.
  const inFlight = useRef(false);
  // Evita un hydration mismatch: el server renderiza sin barajar; el cliente
  // baraja solo tras montar (para interleaving) o tras un fetch.
  const [mounted, setMounted] = useState(false);

  const loadDue = useCallback(async () => {
    const res = await fetch('/api/vocabulary/due');
    const data = await res.json();
    setPool(data.words ?? []);
    setCursor(0);
    setRevealed(false);
    setRequeued([]);
  }, []);

  useEffect(() => {
    setMounted(true);
    if (initialWords.length === 0) loadDue();
  }, [initialWords.length, loadDue]);

  // The usable queue depends on direction: the inverse mode needs a translation.
  // We also shuffle so sessions interleave topics rather than arriving grouped as
  // the server returns them. The shuffle runs only after mount so the first
  // client render matches the server HTML.
  const queue = useMemo(() => {
    const eligible =
      direction === 'es2de'
        ? pool.filter((w) => w.translation && w.translation.trim().length > 0)
        : pool;
    return mounted ? shuffle(eligible) : eligible;
  }, [pool, direction, mounted]);

  // Session queue: the shuffled pool, then the cards re-queued after "De nuevo".
  const sessionQueue = useMemo(() => [...queue, ...requeued], [queue, requeued]);
  const current = sessionQueue[cursor] ?? null;
  const remaining = Math.max(0, sessionQueue.length - cursor);
  const finished = sessionQueue.length > 0 && cursor >= sessionQueue.length;
  const nothingEligible = pool.length > 0 && queue.length === 0 && requeued.length === 0;

  // Pre-decide the effective direction for the current card so the front/back
  // don't flip between renders. Mixed cards only invert when a translation exists.
  const effectiveDirection = useMemo<Direction>(() => {
    if (!current) return direction;
    if (direction !== 'mixed') return direction;
    const canInvert = !!current.translation && current.translation.trim().length > 0;
    // Stable per-card pseudo-random based on the card id, so the same card
    // always renders the same way within a session pass.
    if (!canInvert) return 'de2es';
    const hash = hashString(current.id);
    return hash % 2 === 0 ? 'de2es' : 'es2de';
  }, [current, direction]);

  // Reset cursor/reveal/re-queue when the queue identity changes (new pool or direction).
  useEffect(() => {
    setCursor(0);
    setRevealed(false);
    setRequeued([]);
  }, [pool, direction]);

  const labels = directionLabels(lang);

  // Next interval for each grade, from the card's current SM-2 state.
  const intervalHints = useMemo(() => {
    const out: Partial<Record<ReviewGrade, string>> = {};
    if (!current) return out;
    const prev: SrsState = {
      ease_factor: current.ease_factor,
      interval_days: current.interval_days,
      repetitions: current.repetitions,
      due_at: current.due_at,
      last_reviewed: current.last_reviewed,
    };
    const now = Date.now();
    for (const { grade } of GRADES) {
      const next = applyReview(grade, prev, now);
      out[grade] = formatInterval((next.due_at ?? now) - now);
    }
    return out;
  }, [current]);

  const handleGrade = useCallback(
    async (grade: ReviewGrade) => {
      if (!current || submitting || inFlight.current) return;
      const card = current;
      inFlight.current = true;
      setSubmitting(true);
      setError(null);
      try {
        const res = await fetch(`/api/vocabulary/${card.id}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ grade }),
        });
        if (!res.ok) {
          setError(t(lang, 'common.error'));
          return; // no avanzar de tarjeta ni registrar actividad
        }
        window.dispatchEvent(new CustomEvent('practice:activity'));
        // "De nuevo" leaves the card due in 10 min: put it back at the end of the
        // session queue so it reappears before the session ends.
        if (grade === 'again') setRequeued((q) => [...q, card]);
        setCursor((c) => c + 1);
        setRevealed(false);
      } catch {
        setError(t(lang, 'common.error'));
      } finally {
        inFlight.current = false;
        setSubmitting(false);
      }
    },
    [current, submitting, lang],
  );

  // Keyboard shortcuts: Space/Enter reveal the answer, 1–4 grade it. Ignored
  // while typing in a field, with modifier keys, on key auto-repeat, or while a
  // grade is being saved.
  useEffect(() => {
    if (!current) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (submitting || inFlight.current) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
      if (!revealed) {
        // On a focused button Space/Enter already activates it; don't act twice.
        if ((e.key === ' ' || e.key === 'Enter') && !target?.closest('button, a, [role="button"]')) {
          e.preventDefault();
          setRevealed(true);
        }
        return;
      }
      const gradeIndex = GRADE_KEYS.indexOf(e.key);
      if (gradeIndex !== -1) {
        e.preventDefault();
        handleGrade(GRADES[gradeIndex].grade);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [current, revealed, submitting, handleGrade]);

  // Resolve what shows on each face for this card/direction.
  const clozeWord = current?.cloze_sentence ? extractClozeWord(current.cloze_sentence) : null;
  const isCloze = clozeWord !== null && effectiveDirection === 'de2es';
  const inverted = effectiveDirection === 'es2de';

  return (
    <section aria-label={t(lang, 'practice.title')}>
      {/* Direcciones + restantes */}
      <div className="mb-4 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
        <div className="grid w-full grid-cols-3 gap-1 rounded-[3px] border border-[var(--bh-border)] bg-[var(--bh-surface-2)] p-1 sm:flex sm:w-auto sm:flex-wrap">
          {DIRECTION_ORDER.map((key) => {
            const active = direction === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setDirection(key)}
                aria-pressed={active}
                className={
                  active
                    ? 'min-h-10 rounded-[2px] bg-vermilion px-2 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--bh-accent-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vermilion sm:min-h-0 sm:px-3 sm:tracking-[0.08em]'
                    : 'min-h-10 rounded-[2px] px-2 py-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.06em] text-[var(--bh-muted)] transition hover:text-[var(--bh-text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vermilion sm:min-h-0 sm:px-3 sm:tracking-[0.08em]'
                }
              >
                {labels[key]}
              </button>
            );
          })}
        </div>
        <span className="self-end font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--bh-muted)] sm:self-auto">
          {t(lang, 'practice.remaining', { count: remaining })}
        </span>
      </div>

      {/* <progress> nativo en vez de un div con style={{width}}: la CSP de
          producción bloquea los atributos style renderizados en el servidor. */}
      <progress
        aria-label={t(lang, 'practice.progress', {
          done: Math.min(cursor, sessionQueue.length),
          total: sessionQueue.length,
        })}
        value={Math.min(cursor, sessionQueue.length)}
        max={Math.max(1, sessionQueue.length)}
        className="bh-progress mb-4"
      />

      {current ? (
        <>
          <article className="bh-card overflow-hidden">
            <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--bh-border)] bg-[var(--bh-surface-2)] px-4 py-2">
              <span className="min-w-0 truncate font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--bh-muted)]">
                {current.session_topic} · {current.session_date}
              </span>
              <div className="flex flex-wrap gap-1">
                {isCloze && (
                  <span className="bh-tag-accent">{t(lang, 'practice.directionCloze')}</span>
                )}
                {inverted && <span className="bh-tag">{labels.es2de}</span>}
              </div>
            </header>

            <div className="relative p-6 sm:p-8">
              <span
                aria-hidden="true"
                className="absolute inset-y-0 left-0 w-[3px] bg-vermilion"
              />

              {inverted ? (
                <h2 className="font-display text-3xl font-semibold tracking-tight text-[var(--bh-text)] sm:text-4xl">
                  {!revealed ? current.translation : current.word}
                </h2>
              ) : isCloze ? (
                <p className="font-display text-2xl leading-relaxed text-[var(--bh-text)] sm:text-3xl">
                  {!revealed
                    ? renderClozeBlank(current.cloze_sentence!)
                    : current.cloze_sentence!.replace(/\{\{([^}]+)\}\}/g, (_, w: string) => w)}
                </p>
              ) : (
                <h2 className="font-display text-3xl font-semibold tracking-tight text-[var(--bh-text)] sm:text-4xl">
                  {current.word}
                </h2>
              )}

              {!revealed ? (
                <div className="mt-8">
                  <button
                    type="button"
                    onClick={() => setRevealed(true)}
                    className="bh-btn-primary min-h-12 w-full sm:min-h-0"
                  >
                    {t(lang, 'practice.reveal')}
                  </button>
                  <p className="mt-3 hidden items-center justify-center gap-2 font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--bh-muted)] sm:flex">
                    <kbd className="rounded-[2px] border border-[var(--bh-border)] bg-[var(--bh-surface-2)] px-1.5 py-0.5">
                      ␣
                    </kbd>
                    <kbd className="rounded-[2px] border border-[var(--bh-border)] bg-[var(--bh-surface-2)] px-1.5 py-0.5">
                      ↵
                    </kbd>
                    <span aria-hidden="true">·</span>
                    <kbd className="rounded-[2px] border border-[var(--bh-border)] bg-[var(--bh-surface-2)] px-1.5 py-0.5">
                      1–4
                    </kbd>
                  </p>
                </div>
              ) : (
                <div className="mt-6 space-y-4">
                  {current.translation && !inverted && (
                    <div>
                      <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--bh-muted)]">
                        {t(lang, 'vocab.translation')}
                      </p>
                      <p className="mt-1 text-lg text-[var(--bh-text)]">{current.translation}</p>
                    </div>
                  )}
                  {current.context && (
                    <div>
                      <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--bh-muted)]">
                        {t(lang, 'vocab.context')}
                      </p>
                      <p className="mt-1 text-sm italic text-[var(--bh-muted)]">{current.context}</p>
                    </div>
                  )}
                  {current.ai_note && (
                    <div>
                      <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--bh-muted)]">
                        {t(lang, 'session.assistant')}
                      </p>
                      <Markdown content={current.ai_note} className="prose mt-1 max-w-none text-sm" />
                    </div>
                  )}
                  {!current.translation && !current.context && !current.ai_note && !inverted && (
                    <p className="text-sm text-[var(--bh-muted)]">{t(lang, 'common.none')}</p>
                  )}
                </div>
              )}
            </div>
          </article>

          {revealed && (
            <div className="mt-4">
              {error && (
                <p
                  role="alert"
                  className="mb-3 rounded-[3px] border border-red-500/50 bg-red-500/10 px-3 py-2 text-sm text-red-400 light:text-red-700"
                >
                  {error}
                </p>
              )}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {GRADES.map(({ grade, key }, index) => (
                  <button
                    key={grade}
                    type="button"
                    data-testid={`grade-${grade}`}
                    disabled={submitting}
                    onClick={() => handleGrade(grade)}
                    className="group flex min-h-14 flex-col justify-between gap-1 rounded-[3px] border border-[var(--bh-border-strong)] bg-[var(--bh-surface-2)] px-3 py-3 text-left transition hover:border-vermilion hover:bg-[var(--bh-accent-soft)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vermilion disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-0 sm:py-2.5"
                  >
                    <span className="flex w-full items-center justify-between gap-2 font-mono text-[10px] text-[var(--bh-muted)] group-hover:text-vermilion">
                      <span>[{index + 1}]</span>
                      <span className="tabular-nums">{intervalHints[grade] ?? ''}</span>
                    </span>
                    <span className="text-sm font-semibold text-[var(--bh-text)] group-hover:text-vermilion">
                      {t(lang, key)}
                    </span>
                  </button>
                ))}
              </div>
              <p className="mt-3 hidden text-center font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--bh-muted)] sm:block">
                1–4
              </p>
            </div>
          )}
        </>
      ) : (
        <div className="bh-card flex flex-col items-center px-6 py-14 text-center">
          <span className="bh-led mb-4" aria-hidden="true" />
          <p className="font-display text-2xl font-semibold tracking-tight text-[var(--bh-text)]">
            {finished ? t(lang, 'practice.done') : t(lang, 'practice.empty')}
          </p>
          <p className="mt-2 max-w-sm text-sm text-[var(--bh-muted)]">
            {finished
              ? t(lang, 'practice.doneHint')
              : nothingEligible
                ? `${t(lang, 'vocab.translation')}: ${t(lang, 'common.none')}`
                : t(lang, 'practice.emptyHint')}
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            <a href="/" className="bh-btn-primary">
              {t(lang, 'nav.feed')}
            </a>
            <a href="/vocab" className="bh-btn-outline">
              {t(lang, 'nav.vocab')}
            </a>
          </div>
        </div>
      )}
    </section>
  );
}
