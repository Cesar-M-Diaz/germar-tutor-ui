import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import type { Vocabulary, ReviewGrade } from '../types/vocabulary';
import { Markdown } from './Markdown';
import { renderClozeBlank, extractClozeWord } from '../lib/cloze';

interface Props {
  initialWords: Vocabulary[];
}

type Direction = 'de2es' | 'es2de' | 'mixed';

const GRADES: { grade: ReviewGrade; label: string; className: string }[] = [
  { grade: 'again', label: 'De nuevo', className: 'bg-red-600 hover:bg-red-700' },
  { grade: 'hard', label: 'Difícil', className: 'bg-amber-600 hover:bg-amber-700' },
  { grade: 'good', label: 'Bien', className: 'bg-emerald-600 hover:bg-emerald-700' },
  { grade: 'easy', label: 'Fácil', className: 'bg-indigo-500 hover:bg-indigo-600' },
];

// Keys 1–4 map to GRADES[0..3] (De nuevo, Difícil, Bien, Fácil).
const GRADE_KEYS = ['1', '2', '3', '4'];

const DIRECTIONS: { key: Direction; label: string }[] = [
  { key: 'de2es', label: 'DE → ES' },
  { key: 'es2de', label: 'ES → DE' },
  { key: 'mixed', label: 'Mezclado' },
];

/** Fisher–Yates shuffle (non-mutating). */
function shuffle<T>(arr: T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function PracticeDeck({ initialWords }: Props) {
  const [pool, setPool] = useState<Vocabulary[]>(initialWords);
  const [direction, setDirection] = useState<Direction>('mixed');
  const [revealed, setRevealed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Index into the session queue: the (filtered + shuffled) pool followed by
  // cards re-queued after "De nuevo". We advance through it rather than mutating
  // the array so the per-card random direction in "mixed" stays stable for a
  // given card across reveal/grade.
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

  // The usable queue depends on direction: ES→DE needs a translation. We also
  // shuffle so sessions interleave topics (interleaving) rather than arriving
  // grouped as the server returns them. The shuffle runs only after mount so
  // the first client render matches the server HTML.
  const queue = useMemo(() => {
    const eligible = direction === 'es2de'
      ? pool.filter((w) => w.translation && w.translation.trim().length > 0)
      : pool;
    return mounted ? shuffle(eligible) : eligible;
  }, [pool, direction, mounted]);

  // Session queue: the shuffled pool, then the cards re-queued after "De nuevo".
  const sessionQueue = useMemo(() => [...queue, ...requeued], [queue, requeued]);
  const current = sessionQueue[cursor] ?? null;
  const remaining = Math.max(0, sessionQueue.length - cursor);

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
          setError(
            res.status === 404
              ? 'Esta palabra ya no existe en el vocabulario.'
              : 'No se pudo guardar el repaso. Inténtalo de nuevo.',
          );
          return; // no avanzar de tarjeta ni registrar actividad
        }
        window.dispatchEvent(new CustomEvent('practice:activity'));
        // "De nuevo" leaves the card due in 10 min: put it back at the end of the
        // session queue so it reappears before the session ends.
        if (grade === 'again') setRequeued((q) => [...q, card]);
        setCursor((c) => c + 1);
        setRevealed(false);
      } catch {
        setError('Error de red al guardar el repaso. Inténtalo de nuevo.');
      } finally {
        inFlight.current = false;
        setSubmitting(false);
      }
    },
    [current, submitting],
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

  const handleDirectionChange = useCallback((d: Direction) => {
    setDirection(d);
  }, []);

  // Empty state — nothing due (or nothing eligible for the chosen direction).
  if (!current) {
    const nothingEligible = pool.length > 0 && direction === 'es2de';
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center">
        <div className="mb-4 text-5xl">🎉</div>
        <p className="mb-6 text-xl text-zinc-300 light:text-zinc-700">
          {nothingEligible
            ? 'No hay palabras con traducción para el modo ES → DE.'
            : 'No hay palabras para repasar ahora mismo.'}
        </p>
        <a
          href="/"
          className="rounded-md bg-zinc-100 px-6 py-3 font-semibold text-zinc-900 light:bg-zinc-900 light:text-white"
        >
          Volver al inicio
        </a>
      </div>
    );
  }

  // Resolve what shows on each face for this card/direction.
  const clozeWord = current.cloze_sentence ? extractClozeWord(current.cloze_sentence) : null;
  const isCloze = clozeWord !== null && effectiveDirection === 'de2es';
  const inverted = effectiveDirection === 'es2de';

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1 rounded-lg border border-zinc-800 p-1 light:border-zinc-200">
          {DIRECTIONS.map(({ key, label }) => (
            <button
              key={key}
              onClick={() => handleDirectionChange(key)}
              aria-pressed={direction === key}
              className={`rounded-md px-3 py-1 text-xs font-medium transition ${
                direction === key
                  ? 'bg-indigo-500 text-white'
                  : 'text-zinc-400 hover:text-zinc-200 light:text-zinc-500 light:hover:text-zinc-700'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="text-sm text-zinc-400 light:text-zinc-500">
          {remaining} palabra{remaining === 1 ? '' : 's'} restante{remaining === 1 ? '' : 's'}
        </span>
      </div>

      {/* <progress> nativo en vez de un div con style={{width}}: la CSP de producción
          bloquea los atributos style renderizados en el servidor. */}
      <progress
        aria-label="Progreso del repaso"
        value={cursor}
        max={Math.max(1, sessionQueue.length)}
        className="mb-3 block h-1.5 w-full appearance-none overflow-hidden rounded-full bg-zinc-800 light:bg-zinc-200 [&::-moz-progress-bar]:bg-indigo-500 [&::-webkit-progress-bar]:bg-zinc-800 light:[&::-webkit-progress-bar]:bg-zinc-200 [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-indigo-500 [&::-webkit-progress-value]:transition-all"
      />

      <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-8 light:border-zinc-200 light:bg-white">
        <div className="mb-2 flex items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-zinc-500 light:text-zinc-400">
            {current.session_topic} · {current.session_date}
          </span>
          {isCloze && (
            <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs font-medium text-indigo-300 light:bg-zinc-100 light:text-indigo-600">
              Cloze
            </span>
          )}
          {inverted && (
            <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs font-medium text-emerald-300 light:bg-zinc-100 light:text-emerald-600">
              ES → DE
            </span>
          )}
        </div>

        {inverted ? (
          // Inverse: front shows the Spanish translation, back reveals the German word.
          <h2 className="mb-6 text-3xl font-bold">
            {!revealed ? current.translation : current.word}
          </h2>
        ) : isCloze ? (
          <p className="mb-6 text-2xl leading-relaxed">
            {!revealed
              ? renderClozeBlank(current.cloze_sentence!)
              : current.cloze_sentence!.replace(/\{\{([^}]+)\}\}/g, (_, w) => w)}
          </p>
        ) : (
          <h2 className="mb-6 text-3xl font-bold">{current.word}</h2>
        )}

        {!revealed ? (
          <>
            <button
              onClick={() => setRevealed(true)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-800 py-3 font-medium text-zinc-200 transition hover:bg-zinc-700 light:border-zinc-300 light:bg-zinc-100 light:text-zinc-800 light:hover:bg-zinc-200"
            >
              Mostrar respuesta
            </button>
            <p className="mt-2 text-center text-xs text-zinc-500 light:text-zinc-400">
              Atajos: Espacio o Enter para mostrar
            </p>
          </>
        ) : (
          <div className="space-y-4">
            {current.translation && !inverted && (
              <div>
                <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500 light:text-zinc-400">
                  Traducción
                </div>
                <p className="text-lg text-zinc-200 light:text-zinc-800">{current.translation}</p>
              </div>
            )}
            {current.context && (
              <div>
                <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500 light:text-zinc-400">
                  Contexto
                </div>
                <p className="text-sm italic text-zinc-400 light:text-zinc-500">{current.context}</p>
              </div>
            )}
            {current.ai_note && (
              <div>
                <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500 light:text-zinc-400">
                  Nota
                </div>
                <Markdown
                  content={current.ai_note}
                  className="prose prose-invert max-w-none text-sm light:prose"
                />
              </div>
            )}
            {!current.translation && !current.context && !current.ai_note && !inverted && (
              <p className="text-sm text-zinc-500">(Sin información adicional guardada.)</p>
            )}
          </div>
        )}
      </div>

      {revealed && (
        <div className="mt-4">
          {error && (
            <p
              role="alert"
              className="mb-3 rounded-md border border-red-700/60 bg-red-950/40 px-3 py-2 text-sm text-red-400 light:border-red-300 light:bg-red-100 light:text-red-700"
            >
              {error}
            </p>
          )}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {GRADES.map(({ grade, label, className }) => (
              <button
                key={grade}
                data-testid={`grade-${grade}`}
                disabled={submitting}
                onClick={() => handleGrade(grade)}
                className={`rounded-lg ${className} py-2.5 text-sm font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-50`}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="mt-2 text-center text-xs text-zinc-500 light:text-zinc-400">
            Atajos: 1–4 para calificar
          </p>
        </div>
      )}
    </div>
  );
}

function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}
