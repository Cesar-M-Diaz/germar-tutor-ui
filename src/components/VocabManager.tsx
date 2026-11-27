import { useState, useMemo, useCallback } from 'react';
import type { Vocabulary, VocabularyPatch } from '../types/vocabulary';
import { isLearned, normalizeOptionalText, VOCAB_MAX_LENGTH } from '../lib/vocabulary';

interface Props {
  initialWords: Vocabulary[];
}

type Filter = 'all' | 'learning' | 'learned';

/** Guarda un cambio; devuelve null si salió bien o el mensaje de error a mostrar. */
type SaveFn = (id: string, patch: VocabularyPatch) => Promise<string | null>;

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'Todas' },
  { key: 'learning', label: 'Aprendiendo' },
  { key: 'learned', label: 'Aprendidas' },
];

const HINT_TRANSLATION = 'Necesaria para practicar ES→DE y Mezclado.';

const FIELD_CLASS =
  'w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none light:border-zinc-300 light:bg-white light:text-zinc-900 light:placeholder:text-zinc-400';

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
  const [editingId, setEditingId] = useState<string | null>(null);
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

  // Guardado no optimista: la tarjeta cambia cuando el servidor responde con la palabra.
  const handleSave = useCallback(
    async (id: string, patch: VocabularyPatch): Promise<string | null> => {
      try {
        const res = await fetch(`/api/vocabulary/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        if (res.status === 404) return 'Esta palabra ya no existe.';
        if (!res.ok) return `No se pudo guardar (error ${res.status}).`;
        const updated = (await res.json()) as Vocabulary;
        setWords((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
        setEditingId((cur) => (cur === id ? null : cur));
        return null;
      } catch {
        return 'No se pudo guardar. Revisa la conexión e inténtalo de nuevo.';
      }
    },
    [],
  );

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
              editing={editingId === w.id}
              onConfirm={() => setConfirmingId(w.id)}
              onCancelConfirm={() => setConfirmingId(null)}
              onDelete={() => handleDelete(w)}
              onStartEdit={() => {
                setConfirmingId(null);
                setEditingId(w.id);
              }}
              onCancelEdit={() => setEditingId(null)}
              onSave={handleSave}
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
  editing,
  onConfirm,
  onCancelConfirm,
  onDelete,
  onStartEdit,
  onCancelEdit,
  onSave,
}: {
  word: Vocabulary;
  confirming: boolean;
  editing: boolean;
  onConfirm: () => void;
  onCancelConfirm: () => void;
  onDelete: () => void;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onSave: SaveFn;
}) {
  if (editing) {
    return <VocabEditor word={word} onSave={onSave} onCancel={onCancelEdit} />;
  }

  const learned = isLearned(word);
  const now = Date.now();
  const hasTranslation = Boolean(word.translation?.trim());

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 light:border-zinc-200 light:bg-white">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-lg font-semibold text-zinc-100 light:text-zinc-900">{word.word}</span>
            {hasTranslation ? (
              <span className="text-zinc-400 light:text-zinc-500">— {word.translation}</span>
            ) : (
              <button
                type="button"
                onClick={onStartEdit}
                title={HINT_TRANSLATION}
                className="text-xs italic text-zinc-500 underline decoration-dotted underline-offset-2 hover:text-indigo-400 light:text-zinc-400 light:hover:text-indigo-600"
              >
                sin traducción
              </button>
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

        <div className="flex shrink-0 items-center gap-1.5">
          {confirming ? (
            <>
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
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={onStartEdit}
                aria-label={`Editar ${word.word}`}
                className="rounded-md border border-zinc-700 px-3 py-1.5 text-xs text-zinc-400 hover:border-indigo-500 hover:text-indigo-300 light:border-zinc-300 light:text-zinc-500 light:hover:border-indigo-400 light:hover:text-indigo-600"
              >
                Editar
              </button>
              <button
                onClick={onConfirm}
                className="rounded-md border border-zinc-700 px-3 py-1.5 text-xs text-zinc-400 hover:border-red-600 hover:text-red-400 light:border-zinc-300 light:text-zinc-500"
              >
                Eliminar
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Edición inline de traducción y contexto. Se monta al empezar a editar, así que su borrador nace limpio. */
function VocabEditor({
  word,
  onSave,
  onCancel,
}: {
  word: Vocabulary;
  onSave: SaveFn;
  onCancel: () => void;
}) {
  const [translation, setTranslation] = useState(word.translation ?? '');
  const [context, setContext] = useState(word.context ?? '');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const submit = async () => {
    if (saving) return;

    // Solo envío los campos que cambian; un valor en blanco equivale a borrar.
    const patch: VocabularyPatch = {};
    const nextTranslation = normalizeOptionalText(translation);
    const nextContext = normalizeOptionalText(context);
    if (nextTranslation !== normalizeOptionalText(word.translation)) patch.translation = nextTranslation;
    if (nextContext !== normalizeOptionalText(word.context)) patch.context = nextContext;

    if (Object.keys(patch).length === 0) {
      onCancel();
      return;
    }

    setSaving(true);
    setSaveError(null);
    const message = await onSave(word.id, patch);
    // Si guardó, el padre cierra el formulario (se desmonta); si falló, sigue abierto.
    if (message) {
      setSaveError(message);
      setSaving(false);
    }
  };

  return (
    <form
      aria-label={`Editar ${word.word}`}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel();
      }}
      className="rounded-xl border border-indigo-500/40 bg-zinc-900 p-4 light:border-indigo-300 light:bg-white"
    >
      <p className="text-lg font-semibold text-zinc-100 light:text-zinc-900">{word.word}</p>

      <div className="mt-3 space-y-3">
        <div>
          <label className="block">
            <span className="text-xs font-medium text-zinc-400 light:text-zinc-500">Traducción</span>
            <input
              type="text"
              value={translation}
              onChange={(e) => setTranslation(e.target.value)}
              maxLength={VOCAB_MAX_LENGTH.translation}
              autoFocus
              placeholder="Ej.: casa"
              className={`mt-1 ${FIELD_CLASS}`}
            />
          </label>
          <p className="mt-1 text-xs text-zinc-500 light:text-zinc-400">{HINT_TRANSLATION}</p>
        </div>

        <label className="block">
          <span className="text-xs font-medium text-zinc-400 light:text-zinc-500">Contexto (opcional)</span>
          <textarea
            value={context}
            onChange={(e) => setContext(e.target.value)}
            maxLength={VOCAB_MAX_LENGTH.context}
            rows={2}
            placeholder="Frase de ejemplo"
            className={`mt-1 ${FIELD_CLASS}`}
          />
        </label>
      </div>

      {saveError && (
        <p
          role="alert"
          className="mt-3 rounded-md border border-red-900/50 bg-red-900/20 px-3 py-2 text-sm text-red-300"
        >
          {saveError}
        </p>
      )}

      <div className="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 light:border-zinc-300 light:text-zinc-700 light:hover:bg-zinc-100"
        >
          Cancelar
        </button>
        <button
          type="submit"
          disabled={saving}
          className="rounded-md bg-indigo-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-600 disabled:opacity-50"
        >
          {saving ? 'Guardando…' : 'Guardar'}
        </button>
      </div>
    </form>
  );
}
