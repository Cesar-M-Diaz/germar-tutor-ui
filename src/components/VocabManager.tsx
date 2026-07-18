import { useState, useMemo, useCallback } from 'react';
import type { Vocabulary } from '../types/vocabulary';
import { isLearned } from '../lib/vocabulary';

interface Props {
  initialWords: Vocabulary[];
}

type Filter = 'all' | 'learning' | 'learned';

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'Todas' },
  { key: 'learning', label: 'Aprendiendo' },
  { key: 'learned', label: 'Aprendidas' },
];

/** Fecha relativa compacta: "hoy", "en 3d", "hace 2d", o YYYY-MM-DD. */
function relativeDue(dueAt: number | null, now: number): string {
  if (dueAt === null) return 'sin repasar';
  const DAY = 86_400_000;
  const diff = Math.round((dueAt - now) / DAY);
  if (diff === 0) return 'hoy';
  if (diff === 1) return 'mañana';
  if (diff > 1 && diff < 30) return `en ${diff}d`;
  if (diff === -1) return 'ayer';
  if (diff < 0 && diff > -30) return `hace ${-diff}d`;
  return new Date(dueAt).toISOString().slice(0, 10);
}

export function VocabManager({ initialWords }: Props) {
  const [words, setWords] = useState<Vocabulary[]>(initialWords);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const counts = useMemo(() => {
    let learned = 0;
    for (const w of words) if (isLearned(w)) learned++;
    return { total: words.length, learned, learning: words.length - learned };
  }, [words]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return words.filter((w) => {
      if (filter === 'learned' && !isLearned(w)) return false;
      if (filter === 'learning' && isLearned(w)) return false;
      if (!q) return true;
      return (
        w.word.toLowerCase().includes(q) ||
        (w.translation?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [words, query, filter]);

  const handleDelete = useCallback(async (w: Vocabulary) => {
    // Delete optimista: quito la tarjeta y la reintegro si falla.
    setWords((prev) => prev.filter((x) => x.id !== w.id));
    setConfirmingId(null);
    setError(null);
    try {
      const res = await fetch(`/api/vocabulary/${w.id}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 204) throw new Error(`Error ${res.status}`);
    } catch (e) {
      setWords((prev) => {
        // Reintegro en su posición original (created_at DESC).
        const next = [...prev, w].sort((a, b) => b.created_at - a.created_at);
        return next;
      });
      setError(e instanceof Error ? e.message : 'No se pudo eliminar.');
    }
  }, []);

  return (
    <div className="mx-auto max-w-3xl">
      {/* Conteos */}
      <div className="mb-6 flex flex-wrap gap-3 text-sm">
        <span className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2 light:border-zinc-200 light:bg-white">
          <span className="text-lg font-bold text-zinc-100 light:text-zinc-900">{counts.total}</span>
          <span className="ml-1 text-zinc-400 light:text-zinc-500">total</span>
        </span>
        <span className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2 light:border-zinc-200 light:bg-white">
          <span className="text-lg font-bold text-amber-400">{counts.learning}</span>
          <span className="ml-1 text-zinc-400 light:text-zinc-500">aprendiendo</span>
        </span>
        <span className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2 light:border-zinc-200 light:bg-white">
          <span className="text-lg font-bold text-emerald-400">{counts.learned}</span>
          <span className="ml-1 text-zinc-400 light:text-zinc-500">aprendidas</span>
        </span>
      </div>

      {/* Buscador + pestañas */}
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar palabra o traducción…"
          className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-4 py-2 text-zinc-100 placeholder:text-zinc-500 sm:w-72 light:border-zinc-300 light:bg-white light:text-zinc-900 light:placeholder:text-zinc-400"
        />
        <div className="flex gap-1 self-start rounded-lg border border-zinc-800 p-1 light:border-zinc-200">
          {FILTERS.map(({ key, label }) => (
            <button
              key={key}
              onClick={() => setFilter(key)}
              aria-pressed={filter === key}
              className={`rounded-md px-3 py-1.5 text-sm font-medium transition ${
                filter === key
                  ? 'bg-indigo-500 text-white'
                  : 'text-zinc-400 hover:text-zinc-200 light:text-zinc-500 light:hover:text-zinc-700'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <p className="mb-4 rounded-md border border-red-900/50 bg-red-900/20 px-3 py-2 text-sm text-red-300">
          {error}
        </p>
      )}

      {/* Lista */}
      {filtered.length === 0 ? (
        <p className="py-12 text-center text-zinc-500 light:text-zinc-400">
          {words.length === 0
            ? 'Aún no has guardado palabras. Selecciona texto en una sesión y guárdalo desde el asistente.'
            : 'No hay palabras que coincidan con el filtro.'}
        </p>
      ) : (
        <div className="space-y-3">
          {filtered.map((w) => (
            <VocabCard
              key={w.id}
              word={w}
              confirming={confirmingId === w.id}
              onConfirm={() => setConfirmingId(w.id)}
              onCancelConfirm={() => setConfirmingId(null)}
              onDelete={() => handleDelete(w)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function VocabCard({
  word,
  confirming,
  onConfirm,
  onCancelConfirm,
  onDelete,
}: {
  word: Vocabulary;
  confirming: boolean;
  onConfirm: () => void;
  onCancelConfirm: () => void;
  onDelete: () => void;
}) {
  const learned = isLearned(word);
  const now = Date.now();

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 light:border-zinc-200 light:bg-white">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-lg font-semibold text-zinc-100 light:text-zinc-900">{word.word}</span>
            {word.translation && (
              <span className="text-zinc-400 light:text-zinc-500">— {word.translation}</span>
            )}
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                learned
                  ? 'bg-emerald-900/40 text-emerald-300 light:bg-emerald-100 light:text-emerald-700'
                  : 'bg-amber-900/40 text-amber-300 light:bg-amber-100 light:text-amber-700'
              }`}
            >
              {learned ? '✓ Aprendida' : 'Aprendiendo'}
            </span>
          </div>

          {word.context && (
            <p className="mt-1 text-sm italic text-zinc-400 light:text-zinc-500">{word.context}</p>
          )}

          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500 light:text-zinc-400">
            <span>{word.session_date} · {word.session_topic}</span>
            <span>·</span>
            <span>
              {word.due_at === null
                ? 'sin repasar'
                : `intervalo ${word.interval_days}d · ${word.repetitions} rep · próxima ${relativeDue(word.due_at, now)}`}
            </span>
          </div>
        </div>

        <div className="shrink-0">
          {confirming ? (
            <div className="flex items-center gap-1">
              <button
                onClick={onDelete}
                className="rounded-md bg-red-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
              >
                ¿Seguro?
              </button>
              <button
                onClick={onCancelConfirm}
                className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 light:border-zinc-300 light:text-zinc-700 light:hover:bg-zinc-100"
              >
                No
              </button>
            </div>
          ) : (
            <button
              onClick={onConfirm}
              className="rounded-md border border-zinc-700 px-3 py-1.5 text-xs text-zinc-400 hover:border-red-600 hover:text-red-400 light:border-zinc-300 light:text-zinc-500"
            >
              Eliminar
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
