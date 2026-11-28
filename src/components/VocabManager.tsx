import { useState, useMemo, useCallback } from 'react';
import type { Vocabulary, VocabularyPatch } from '../types/vocabulary';
import type { BaseLanguage } from '../lib/preferences';
import { isLearned, normalizeOptionalText, VOCAB_MAX_LENGTH } from '../lib/vocabulary';
import { t } from '../lib/i18n';

interface Props {
  initialWords: Vocabulary[];
  /** Idioma base de la interfaz; por defecto español. */
  lang?: BaseLanguage;
}

type Filter = 'all' | 'learning' | 'learned';

/** Guarda un cambio; devuelve null si salió bien o el mensaje de error a mostrar. */
type SaveFn = (id: string, patch: VocabularyPatch) => Promise<string | null>;

const FILTERS: { key: Filter; labelKey: 'vocab.filterAll' | 'vocab.filterLearning' | 'vocab.filterLearned' }[] = [
  { key: 'all', labelKey: 'vocab.filterAll' },
  { key: 'learning', labelKey: 'vocab.filterLearning' },
  { key: 'learned', labelKey: 'vocab.filterLearned' },
];

/**
 * Etiquetas de estado y microcopy que el diccionario compartido (src/lib/i18n.ts,
 * otro carril) aún no expone; bilingües para no dejar la tabla a medias.
 */
const COPY: Record<
  BaseLanguage,
  {
    due: string;
    learned: string;
    never: string;
    noTranslation: string;
    translationHint: string;
    noMatch: string;
    translationPlaceholder: string;
    contextPlaceholder: string;
  }
> = {
  es: {
    due: 'Pendiente',
    learned: 'Aprendida',
    never: 'Sin repasar',
    noTranslation: 'Sin traducción',
    translationHint: 'Necesaria para practicar ES→DE y Mezclado.',
    noMatch: 'No hay palabras que coincidan con el filtro.',
    translationPlaceholder: 'Ej.: casa',
    contextPlaceholder: 'Frase de ejemplo',
  },
  en: {
    due: 'Due',
    learned: 'Learned',
    never: 'Not reviewed',
    noTranslation: 'No translation',
    translationHint: 'Needed to practise EN→DE and Mixed.',
    noMatch: 'No words match the filter.',
    translationPlaceholder: 'E.g.: house',
    contextPlaceholder: 'Example sentence',
  },
};

const RTF: Record<BaseLanguage, Intl.RelativeTimeFormat> = {
  es: new Intl.RelativeTimeFormat('es', { numeric: 'auto' }),
  en: new Intl.RelativeTimeFormat('en', { numeric: 'auto' }),
};

const FIELD =
  'min-h-11 w-full rounded-[3px] border border-[var(--bh-border-strong)] bg-[var(--bh-bg)] px-3 py-2 text-base text-[var(--bh-text)] placeholder:text-[var(--bh-muted)] focus:border-vermilion focus:outline-none focus:ring-2 focus:ring-vermilion/25 sm:min-h-0 sm:text-sm';

const SMALL =
  'inline-flex min-h-10 items-center justify-center rounded-[3px] border border-[var(--bh-border-strong)] bg-[var(--bh-surface-2)] px-3 py-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.09em] text-[var(--bh-text)] transition hover:border-vermilion hover:text-vermilion disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vermilion sm:min-h-0';

const DANGER_GHOST =
  'inline-flex min-h-10 items-center justify-center rounded-[3px] border border-[var(--bh-border-strong)] px-3 py-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.09em] text-[var(--bh-muted)] transition hover:border-red-500 hover:text-red-400 light:hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500 sm:min-h-0';

const DANGER =
  'inline-flex min-h-10 items-center justify-center rounded-[3px] border border-red-500 bg-red-500 px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.09em] text-white transition hover:bg-red-600 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500 sm:min-h-0';

export function VocabManager({ initialWords, lang = 'es' }: Props) {
  const [words, setWords] = useState<Vocabulary[]>(initialWords);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const copy = COPY[lang];

  const counts = useMemo(() => {
    let learned = 0;
    for (const word of words) if (isLearned(word)) learned++;
    return { total: words.length, learned, learning: words.length - learned };
  }, [words]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return words.filter((word) => {
      if (filter === 'learned' && !isLearned(word)) return false;
      if (filter === 'learning' && isLearned(word)) return false;
      if (!q) return true;
      return (
        word.word.toLowerCase().includes(q) ||
        (word.translation?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [words, query, filter]);

  const handleDelete = useCallback(async (word: Vocabulary) => {
    // Delete optimista: quito la fila y la reintegro si falla.
    setWords((prev) => prev.filter((x) => x.id !== word.id));
    setConfirmingId(null);
    setError(null);
    try {
      const res = await fetch(`/api/vocabulary/${word.id}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 204) throw new Error(`Error ${res.status}`);
    } catch (e) {
      setWords((prev) => {
        // Reintegro en su posición original (created_at DESC).
        const next = [...prev, word].sort((a, b) => b.created_at - a.created_at);
        return next;
      });
      setError(e instanceof Error ? e.message : t(lang, 'common.error'));
    }
  }, [lang]);

  // Guardado no optimista: la fila cambia cuando el servidor responde con la palabra.
  const handleSave = useCallback(
    async (id: string, patch: VocabularyPatch): Promise<string | null> => {
      try {
        const res = await fetch(`/api/vocabulary/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        if (!res.ok) return t(lang, 'common.error');
        const updated = (await res.json()) as Vocabulary;
        setWords((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
        setEditingId((cur) => (cur === id ? null : cur));
        return null;
      } catch {
        return t(lang, 'common.error');
      }
    },
    [lang],
  );

  return (
    <div>
      {/* Conteos */}
      <dl className="mb-5 grid grid-cols-3 gap-2">
        {[
          { key: 'all', label: t(lang, 'vocab.filterAll'), value: counts.total, accent: false },
          { key: 'learning', label: t(lang, 'vocab.filterLearning'), value: counts.learning, accent: false },
          { key: 'learned', label: t(lang, 'vocab.filterLearned'), value: counts.learned, accent: true },
        ].map((tile) => (
          <div
            key={tile.key}
            className="bh-card px-3 py-2.5"
          >
            <dt className="font-mono text-[9px] uppercase tracking-[0.14em] text-[var(--bh-muted)]">
              {tile.label}
            </dt>
            <dd
              className={
                tile.accent
                  ? 'font-display text-xl font-semibold tabular-nums text-emerald-400 light:text-emerald-700'
                  : 'font-display text-xl font-semibold tabular-nums text-[var(--bh-text)]'
              }
            >
              {tile.value}
            </dd>
          </div>
        ))}
      </dl>

      {/* Buscador + filtros */}
      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <label className="flex w-full items-center gap-2 sm:w-80">
          <span className="sr-only">{t(lang, 'common.search')}</span>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t(lang, 'vocab.searchPlaceholder')}
            className={FIELD}
          />
        </label>
        <div className="grid w-full grid-cols-3 gap-1 rounded-[3px] border border-[var(--bh-border)] bg-[var(--bh-surface-2)] p-1 sm:flex sm:w-auto sm:self-start">
          {FILTERS.map(({ key, labelKey }) => {
            const active = filter === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                aria-pressed={active}
                className={
                  active
                    ? 'min-h-10 rounded-[2px] bg-vermilion px-2 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--bh-accent-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vermilion sm:min-h-0 sm:px-3 sm:tracking-[0.08em]'
                    : 'min-h-10 rounded-[2px] px-2 py-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.06em] text-[var(--bh-muted)] transition hover:text-[var(--bh-text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vermilion sm:min-h-0 sm:px-3 sm:tracking-[0.08em]'
                }
              >
                {t(lang, labelKey)}
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <p
          role="alert"
          className="mb-4 rounded-[3px] border border-red-500/50 bg-red-500/10 px-3 py-2 text-sm text-red-400 light:text-red-700"
        >
          {error}
        </p>
      )}

      {/* Tabla / lista */}
      {filtered.length === 0 ? (
        <div className="bh-card px-4 py-12 text-center">
          <p className="text-sm text-[var(--bh-muted)]">
            {words.length === 0 ? t(lang, 'vocab.empty') : copy.noMatch}
          </p>
          {words.length === 0 && (
            <>
              <p className="mx-auto mt-1 max-w-sm text-xs text-[var(--bh-muted)]">
                {t(lang, 'vocab.emptyHint')}
              </p>
              <a href="/" className="bh-btn-outline mt-5">
                {t(lang, 'nav.feed')}
              </a>
            </>
          )}
        </div>
      ) : (
        <ul className="divide-y divide-[var(--bh-border)] overflow-hidden rounded-[4px] border border-[var(--bh-border)] bg-[var(--bh-surface)]">
          {filtered.map((word) =>
            editingId === word.id ? (
              <li key={word.id}>
                <VocabEditor word={word} onSave={handleSave} onCancel={() => setEditingId(null)} lang={lang} />
              </li>
            ) : (
              <li key={word.id}>
                <VocabRow
                  word={word}
                  lang={lang}
                  confirming={confirmingId === word.id}
                  onConfirm={() => setConfirmingId(word.id)}
                  onCancelConfirm={() => setConfirmingId(null)}
                  onDelete={() => handleDelete(word)}
                  onStartEdit={() => {
                    setConfirmingId(null);
                    setEditingId(word.id);
                  }}
                />
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  );
}

function VocabRow({
  word,
  lang,
  confirming,
  onConfirm,
  onCancelConfirm,
  onDelete,
  onStartEdit,
}: {
  word: Vocabulary;
  lang: BaseLanguage;
  confirming: boolean;
  onConfirm: () => void;
  onCancelConfirm: () => void;
  onDelete: () => void;
  onStartEdit: () => void;
}) {
  const learned = isLearned(word);
  const copy = COPY[lang];
  const hasTranslation = Boolean(word.translation?.trim());
  const dueLabel =
    word.due_at === null
      ? copy.never
      : RTF[lang].format(Math.round((word.due_at - Date.now()) / 86_400_000), 'day');

  return (
    <div className="grid gap-3 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-2">
          <span className="font-display text-lg font-semibold tracking-tight text-[var(--bh-text)]">
            {word.word}
          </span>
          {hasTranslation ? (
            <span className="text-sm text-[var(--bh-muted)]">— {word.translation}</span>
          ) : (
            <button
              type="button"
              onClick={onStartEdit}
              title={copy.translationHint}
              className="font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--bh-muted)] underline decoration-dotted underline-offset-2 transition hover:text-vermilion"
            >
              {copy.noTranslation}
            </button>
          )}
        </div>

        {word.context && (
          <p className="mt-1 text-sm italic text-[var(--bh-muted)]">{word.context}</p>
        )}

        <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--bh-muted)]">
          <span>{word.session_date}</span>
          <span aria-hidden="true">·</span>
          <span>{word.session_topic}</span>
          <span aria-hidden="true">·</span>
          <span title="interval">
            ↻ {word.interval_days}d
          </span>
          <span aria-hidden="true">·</span>
          <span>{word.repetitions}×</span>
        </p>
      </div>

      <div className="flex items-start justify-between gap-3 sm:justify-end">
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <span
            className={
              learned
                ? 'rounded-[2px] border border-emerald-500/50 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.12em] text-emerald-400 light:text-emerald-700'
                : 'rounded-[2px] border border-amber-500/50 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.12em] text-amber-500 light:text-amber-700'
            }
          >
            {learned ? copy.learned : copy.due}
          </span>
          <span className="font-mono text-[9px] uppercase tracking-[0.08em] text-[var(--bh-muted)]">
            {dueLabel}
          </span>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          {confirming ? (
            <>
              <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-red-400 light:text-red-700">
                {t(lang, 'vocab.deleteConfirm')}
              </span>
              <button type="button" onClick={onDelete} className={DANGER}>
                {t(lang, 'common.delete')}
              </button>
              <button type="button" onClick={onCancelConfirm} className={SMALL}>
                {t(lang, 'common.cancel')}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={onStartEdit}
                aria-label={`${t(lang, 'common.edit')} ${word.word}`}
                className={SMALL}
              >
                {t(lang, 'common.edit')}
              </button>
              <button type="button" onClick={onConfirm} className={DANGER_GHOST}>
                {t(lang, 'common.delete')}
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
  lang,
}: {
  word: Vocabulary;
  onSave: SaveFn;
  onCancel: () => void;
  lang: BaseLanguage;
}) {
  const [translation, setTranslation] = useState(word.translation ?? '');
  const [context, setContext] = useState(word.context ?? '');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const copy = COPY[lang];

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
      aria-label={`${t(lang, 'common.edit')} ${word.word}`}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel();
      }}
      className="border-l-2 border-l-vermilion bg-[var(--bh-surface-2)] px-4 py-4"
    >
      <p className="font-display text-lg font-semibold tracking-tight text-[var(--bh-text)]">
        {word.word}
      </p>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div>
          <label className="block">
            <span className="mb-1 block font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--bh-muted)]">
              {t(lang, 'vocab.translation')}
            </span>
            <input
              type="text"
              value={translation}
              onChange={(e) => setTranslation(e.target.value)}
              maxLength={VOCAB_MAX_LENGTH.translation}
              autoFocus
              placeholder={copy.translationPlaceholder}
              className={FIELD}
            />
          </label>
          <p className="mt-1 text-xs text-[var(--bh-muted)]">{copy.translationHint}</p>
        </div>

        <label className="block">
          <span className="mb-1 block font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--bh-muted)]">
            {t(lang, 'vocab.context')}{' '}
            <span className="normal-case tracking-normal">({t(lang, 'common.optional')})</span>
          </span>
          <textarea
            value={context}
            onChange={(e) => setContext(e.target.value)}
            maxLength={VOCAB_MAX_LENGTH.context}
            rows={2}
            placeholder={copy.contextPlaceholder}
            className={FIELD}
          />
        </label>
      </div>

      {saveError && (
        <p
          role="alert"
          className="mt-3 rounded-[3px] border border-red-500/50 bg-red-500/10 px-3 py-2 text-sm text-red-400 light:text-red-700"
        >
          {saveError}
        </p>
      )}

      <div className="mt-4 flex justify-end gap-2">
        <button type="button" onClick={onCancel} className={SMALL}>
          {t(lang, 'common.cancel')}
        </button>
        <button type="submit" disabled={saving} className="bh-btn-primary">
          {saving ? t(lang, 'settings.saving') : t(lang, 'common.save')}
        </button>
      </div>
    </form>
  );
}
