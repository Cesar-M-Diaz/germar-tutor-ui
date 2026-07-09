import { useState, useEffect, useCallback } from 'react';
import type { Vocabulary, ReviewGrade } from '../types/vocabulary';
import { Markdown } from './Markdown';
import { renderClozeBlank, extractClozeWord } from '../lib/cloze';

interface Props {
  initialWords: Vocabulary[];
}

const GRADES: { grade: ReviewGrade; label: string; className: string }[] = [
  { grade: 'again', label: 'De nuevo', className: 'bg-red-600 hover:bg-red-700' },
  { grade: 'hard', label: 'Difícil', className: 'bg-amber-600 hover:bg-amber-700' },
  { grade: 'good', label: 'Bien', className: 'bg-emerald-600 hover:bg-emerald-700' },
  { grade: 'easy', label: 'Fácil', className: 'bg-indigo-500 hover:bg-indigo-600' },
];

export function PracticeDeck({ initialWords }: Props) {
  const [queue, setQueue] = useState<Vocabulary[]>(initialWords);
  const [revealed, setRevealed] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const loadDue = useCallback(async () => {
    const res = await fetch('/api/vocabulary/due');
    const data = await res.json();
    setQueue(data.words ?? []);
  }, []);

  useEffect(() => {
    if (initialWords.length === 0) loadDue();
  }, [initialWords.length, loadDue]);

  const current = queue[0] ?? null;
  const remaining = queue.length;

  const handleGrade = useCallback(
    async (grade: ReviewGrade) => {
      if (!current || submitting) return;
      setSubmitting(true);
      await fetch(`/api/vocabulary/${current.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grade }),
      });
      setQueue((prev) => prev.slice(1));
      setRevealed(false);
      setSubmitting(false);
    },
    [current, submitting],
  );

  // Empty state — nothing due.
  if (!current) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center">
        <div className="mb-4 text-5xl">🎉</div>
        <p className="mb-6 text-xl text-zinc-300 light:text-zinc-700">
          No hay palabras para repasar ahora mismo.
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

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-6 flex items-center justify-between text-sm text-zinc-400 light:text-zinc-500">
        <span>{remaining} palabra{remaining === 1 ? '' : 's'} restante{remaining === 1 ? '' : 's'}</span>
        <a href="/" className="hover:text-zinc-200 light:hover:text-zinc-700">Salir</a>
      </div>

      <div className="mb-3 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800 light:bg-zinc-200">
        <div
          className="h-full rounded-full bg-indigo-500 transition-all"
          style={{ width: `${Math.round((1 - remaining / (remaining + (revealed ? 0 : 1))) * 100)}%` }}
        />
      </div>

      <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-8 light:border-zinc-200 light:bg-white">
        <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500 light:text-zinc-400">
          {current.session_topic} · {current.session_date}
        </div>
        {(() => {
          const clozeWord = current.cloze_sentence ? extractClozeWord(current.cloze_sentence) : null;
          const isCloze = clozeWord !== null;
          return (
            <div className="mb-2">
              {isCloze && (
                <span className="inline-block rounded-full bg-zinc-800 px-2 py-0.5 text-xs font-medium text-indigo-300 light:bg-zinc-100 light:text-indigo-600">
                  Cloze
                </span>
              )}
            </div>
          );
        })()}
        {current.cloze_sentence ? (
          <p className="mb-6 text-2xl leading-relaxed">
            {!revealed
              ? renderClozeBlank(current.cloze_sentence)
              : current.cloze_sentence.replace(/\{\{([^}]+)\}\}/g, (_, w) => w)}
          </p>
        ) : (
          <h2 className="mb-6 text-3xl font-bold">{current.word}</h2>
        )}

        {!revealed ? (
          <button
            onClick={() => setRevealed(true)}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-800 py-3 font-medium text-zinc-200 transition hover:bg-zinc-700 light:border-zinc-300 light:bg-zinc-100 light:text-zinc-800 light:hover:bg-zinc-200"
          >
            Mostrar respuesta
          </button>
        ) : (
          <div className="space-y-4">
            {current.translation && (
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
            {!current.translation && !current.context && !current.ai_note && (
              <p className="text-sm text-zinc-500">(Sin información adicional guardada.)</p>
            )}
          </div>
        )}
      </div>

      {revealed && (
        <div className="mt-4 grid grid-cols-4 gap-2">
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
      )}
    </div>
  );
}
