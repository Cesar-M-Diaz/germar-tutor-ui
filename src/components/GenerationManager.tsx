import { useCallback, useEffect, useRef, useState } from 'react';
import type { GenerationRun, GenerationTopic, Weekday } from '../types/generation';
import type { BaseLanguage } from '../lib/preferences';
import { formatWeekday, t } from '../lib/i18n';
import {
  createTopic,
  deleteTopic,
  errorMessage,
  GenerationApiError,
  listTopics,
  runTopic,
  updateTopic,
  type TopicInput,
} from '../lib/generationClient';
import { GenerationSettingsForm } from './generation/GenerationSettingsForm';
import { RunHistory } from './generation/RunHistory';
import { TopicForm } from './generation/TopicForm';

interface Props {
  /** Idioma base de la interfaz; por defecto español para no romper llamadas antiguas. */
  lang?: BaseLanguage;
}

/** Operación en vuelo sobre un tema; bloquea sus controles mientras dura. */
type PendingKind = 'toggle' | 'delete' | 'run';

/** Formulario abierto: alta, o edición de un tema. Solo uno a la vez. */
type FormState = { mode: 'create' } | { mode: 'edit'; topic: GenerationTopic } | null;

const NEW_TOPIC_BUTTON_ID = 'generation-new-topic';

/**
 * Etiquetas que el diccionario compartido (src/lib/i18n.ts, otro carril) aún no
 * expone. Se mantienen bilingües para no dejar la página a medias.
 */
const COPY: Record<
  BaseLanguage,
  {
    topics: string;
    topicsHint: string;
    empty: string;
    noInstructions: string;
    loadError: string;
    toggleError: string;
    deleteError: string;
    runError: string;
    conflict: string;
  }
> = {
  es: {
    topics: 'Temas',
    topicsHint: 'Cada tema se genera solo en los días marcados; «Generar ahora» lo lanza al momento.',
    empty: 'Aún no hay temas. Crea el primero para empezar a generar sesiones.',
    noInstructions: 'Sin indicaciones',
    loadError: 'No se pudieron cargar los temas',
    toggleError: 'No se pudo cambiar el estado',
    deleteError: 'No se pudo eliminar',
    runError: 'No se pudo lanzar la generación',
    conflict: 'Este tema ya se está generando.',
  },
  en: {
    topics: 'Topics',
    topicsHint: 'Each topic runs only on its marked days; “Run now” launches it immediately.',
    empty: 'There are no topics yet. Create the first one to start generating sessions.',
    noInstructions: 'No instructions',
    loadError: 'Could not load the topics',
    toggleError: 'Could not change the status',
    deleteError: 'Could not delete it',
    runError: 'Could not start the generation',
    conflict: 'This topic is already generating.',
  },
};

/** Iniciales de los días, lunes → domingo. */
const DAY_LETTERS: Record<BaseLanguage, string[]> = {
  es: ['L', 'M', 'X', 'J', 'V', 'S', 'D'],
  en: ['M', 'T', 'W', 'T', 'F', 'S', 'S'],
};

/** Días en orden lunes → domingo, según la convención de Date#getDay. */
const DAY_ORDER: Weekday[] = [1, 2, 3, 4, 5, 6, 0];

const SMALL =
  'inline-flex min-h-10 items-center justify-center rounded-[3px] border border-[var(--bh-border-strong)] bg-[var(--bh-surface-2)] px-3 py-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.09em] text-[var(--bh-text)] transition hover:border-vermilion hover:text-vermilion disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vermilion sm:min-h-0';

const DANGER_GHOST =
  'inline-flex min-h-10 items-center justify-center rounded-[3px] border border-[var(--bh-border-strong)] px-3 py-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.09em] text-[var(--bh-muted)] transition hover:border-red-500 hover:text-red-400 light:hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500 sm:min-h-0';

const DANGER =
  'inline-flex min-h-10 items-center justify-center rounded-[3px] border border-red-500 bg-red-500 px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.09em] text-white transition hover:bg-red-600 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500 sm:min-h-0';

const byName = (a: GenerationTopic, b: GenerationTopic) => a.name.localeCompare(b.name, 'es');

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

export function GenerationManager({ lang = 'es' }: Props) {
  const [topics, setTopics] = useState<GenerationTopic[] | null>(null);
  const [topicsError, setTopicsError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [pending, setPending] = useState<Record<string, PendingKind>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  /** Temas con un run en curso, según el historial. */
  const [runningIds, setRunningIds] = useState<ReadonlySet<string>>(() => new Set());
  const [historyToken, setHistoryToken] = useState(0);
  /** Id del elemento que recibe el foco al cerrar el formulario. */
  const focusAfterCloseRef = useRef<string | null>(null);

  const copy = COPY[lang];

  const loadTopics = useCallback(async () => {
    setTopicsError(null);
    try {
      setTopics((await listTopics()).sort(byName));
    } catch (e) {
      setTopicsError(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    void loadTopics();
  }, [loadTopics]);

  // Tras cerrar el formulario, devuelve el foco al control que lo abrió.
  useEffect(() => {
    if (form !== null || focusAfterCloseRef.current === null) return;
    document.getElementById(focusAfterCloseRef.current)?.focus();
    focusAfterCloseRef.current = null;
  }, [form]);

  const setPendingFor = (id: string, kind: PendingKind | null) =>
    setPending((prev) => {
      const next = { ...prev };
      if (kind) next[id] = kind;
      else delete next[id];
      return next;
    });

  const setErrorFor = (id: string, text: string | null) =>
    setErrors((prev) => {
      const next = { ...prev };
      if (text) next[id] = text;
      else delete next[id];
      return next;
    });

  const replaceTopic = (updated: GenerationTopic) =>
    setTopics((prev) =>
      prev ? [...prev.filter((topic) => topic.id !== updated.id), updated].sort(byName) : prev,
    );

  const formReturnId = (state: FormState) =>
    state?.mode === 'edit' ? `topic-edit-${state.topic.id}` : NEW_TOPIC_BUTTON_ID;

  const closeForm = (returnFocusTo: string) => {
    focusAfterCloseRef.current = returnFocusTo;
    setForm(null);
  };

  const submitTopic = async (input: TopicInput): Promise<string | null> => {
    const currentForm = form;
    try {
      if (currentForm?.mode === 'edit') {
        replaceTopic(await updateTopic(currentForm.topic.id, input));
      } else {
        const created = await createTopic(input);
        setTopics((prev) => [...(prev ?? []), created].sort(byName));
      }
      closeForm(formReturnId(currentForm));
      return null;
    } catch (e) {
      return errorMessage(e);
    }
  };

  const toggleEnabled = async (topic: GenerationTopic) => {
    setPendingFor(topic.id, 'toggle');
    setErrorFor(topic.id, null);
    replaceTopic({ ...topic, enabled: !topic.enabled });
    try {
      replaceTopic(await updateTopic(topic.id, { enabled: !topic.enabled }));
    } catch (e) {
      replaceTopic(topic);
      setErrorFor(topic.id, `${copy.toggleError}: ${errorMessage(e)}`);
    } finally {
      setPendingFor(topic.id, null);
    }
  };

  const removeTopic = async (topic: GenerationTopic) => {
    setPendingFor(topic.id, 'delete');
    setErrorFor(topic.id, null);
    try {
      await deleteTopic(topic.id);
      setTopics((prev) => prev?.filter((x) => x.id !== topic.id) ?? prev);
      setConfirmingId(null);
      document.getElementById(NEW_TOPIC_BUTTON_ID)?.focus();
    } catch (e) {
      setConfirmingId(null);
      setErrorFor(topic.id, `${copy.deleteError}: ${errorMessage(e)}`);
    } finally {
      setPendingFor(topic.id, null);
    }
  };

  /** Marca el tema como en curso al instante; el historial lo confirma en cuanto se recarga. */
  const markRunning = (id: string) => {
    setRunningIds((prev) => new Set(prev).add(id));
    setHistoryToken((n) => n + 1);
  };

  const runNow = async (topic: GenerationTopic) => {
    setPendingFor(topic.id, 'run');
    setErrorFor(topic.id, null);
    try {
      await runTopic(topic.id);
      markRunning(topic.id);
    } catch (e) {
      if (e instanceof GenerationApiError && e.status === 409) {
        setErrorFor(topic.id, copy.conflict);
        markRunning(topic.id);
      } else {
        setErrorFor(topic.id, `${copy.runError}: ${errorMessage(e)}`);
      }
    } finally {
      setPendingFor(topic.id, null);
    }
  };

  const handleRunsChange = useCallback((runs: GenerationRun[]) => {
    const next = new Set(
      runs.flatMap((run) => (run.status === 'running' && run.topic_id ? [run.topic_id] : [])),
    );
    setRunningIds((prev) => (sameSet(prev, next) ? prev : next));
  }, []);

  const formOpen = form !== null;

  return (
    <div className="space-y-12">
      <section aria-labelledby="generation-topics-heading">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3 border-b border-[var(--bh-border)] pb-3">
          <div className="max-w-xl">
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-vermilion">01</p>
            <h2
              id="generation-topics-heading"
              className="mt-1 font-display text-xl font-semibold tracking-tight text-[var(--bh-text)]"
            >
              {copy.topics}
            </h2>
            <p className="mt-1 text-xs text-[var(--bh-muted)]">{copy.topicsHint}</p>
          </div>
          <button
            id={NEW_TOPIC_BUTTON_ID}
            type="button"
            onClick={() => {
              setConfirmingId(null);
              setForm({ mode: 'create' });
            }}
            disabled={formOpen || topics === null}
            className="bh-btn-primary min-h-11 w-full sm:min-h-0 sm:w-auto"
          >
            + {t(lang, 'generation.newTopic')}
          </button>
        </div>

        {form?.mode === 'create' && (
          <div className="mb-3">
            <TopicForm
              onSubmit={submitTopic}
              onCancel={() => closeForm(NEW_TOPIC_BUTTON_ID)}
              lang={lang}
            />
          </div>
        )}

        {topicsError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-red-500/50 bg-red-500/10 px-3 py-2 text-sm text-red-400 light:text-red-700"
          >
            <span className="min-w-0 break-words">
              {copy.loadError}: {topicsError}
            </span>
            <button type="button" onClick={() => void loadTopics()} className={SMALL}>
              {t(lang, 'common.retry')}
            </button>
          </div>
        )}

        {topics === null && !topicsError && (
          <p role="status" className="py-10 text-center text-sm text-[var(--bh-muted)]">
            {t(lang, 'common.loading')}
          </p>
        )}

        {topics !== null && topics.length === 0 && !formOpen && (
          <p className="rounded-[4px] border border-dashed border-[var(--bh-border)] px-4 py-10 text-center text-sm text-[var(--bh-muted)]">
            {copy.empty}
          </p>
        )}

        {topics !== null && topics.length > 0 && (
          <ul className="space-y-2">
            {topics.map((topic) =>
              form?.mode === 'edit' && form.topic.id === topic.id ? (
                <li key={topic.id}>
                  <TopicForm
                    topic={topic}
                    onSubmit={submitTopic}
                    onCancel={() => closeForm(`topic-edit-${topic.id}`)}
                    lang={lang}
                  />
                </li>
              ) : (
                <TopicCard
                  key={topic.id}
                  topic={topic}
                  lang={lang}
                  running={runningIds.has(topic.id)}
                  pending={pending[topic.id]}
                  confirming={confirmingId === topic.id}
                  error={errors[topic.id]}
                  editDisabled={formOpen}
                  onToggle={() => void toggleEnabled(topic)}
                  onEdit={() => {
                    setConfirmingId(null);
                    setForm({ mode: 'edit', topic });
                  }}
                  onRun={() => void runNow(topic)}
                  onAskDelete={() => setConfirmingId(topic.id)}
                  onCancelDelete={() => setConfirmingId(null)}
                  onDelete={() => void removeTopic(topic)}
                />
              ),
            )}
          </ul>
        )}
      </section>

      <section aria-labelledby="generation-history-heading">
        <div className="mb-4 border-b border-[var(--bh-border)] pb-3">
          <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-vermilion">02</p>
          <h2
            id="generation-history-heading"
            className="mt-1 font-display text-xl font-semibold tracking-tight text-[var(--bh-text)]"
          >
            {t(lang, 'generation.history')}
          </h2>
        </div>
        <RunHistory refreshToken={historyToken} onRunsChange={handleRunsChange} lang={lang} />
      </section>

      <section aria-labelledby="generation-settings-heading">
        <div className="mb-4 border-b border-[var(--bh-border)] pb-3">
          <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-vermilion">03</p>
          <h2
            id="generation-settings-heading"
            className="mt-1 font-display text-xl font-semibold tracking-tight text-[var(--bh-text)]"
          >
            {t(lang, 'generation.settingsTitle')}
          </h2>
          <p className="mt-1 text-xs text-[var(--bh-muted)]">
            {t(lang, 'generation.settingsSubtitle')}
          </p>
        </div>
        <GenerationSettingsForm lang={lang} />
      </section>
    </div>
  );
}

interface TopicCardProps {
  topic: GenerationTopic;
  lang: BaseLanguage;
  running: boolean;
  pending?: PendingKind;
  confirming: boolean;
  error?: string;
  editDisabled: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onRun: () => void;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onDelete: () => void;
}

function TopicCard({
  topic,
  lang,
  running,
  pending,
  confirming,
  error,
  editDisabled,
  onToggle,
  onEdit,
  onRun,
  onAskDelete,
  onCancelDelete,
  onDelete,
}: TopicCardProps) {
  const busy = pending !== undefined;
  const switchLabelId = `topic-${topic.id}-switch-label`;
  const letters = DAY_LETTERS[lang];

  return (
    <li>
      <article className="bh-card p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="break-words font-display text-lg font-semibold tracking-tight text-[var(--bh-text)]">
              {topic.name}
            </h3>
            <p className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--bh-muted)]">
              #{topic.slug}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span
              id={switchLabelId}
              className="font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--bh-muted)]"
            >
              {topic.enabled ? t(lang, 'generation.active') : t(lang, 'generation.inactive')}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={topic.enabled}
              aria-labelledby={switchLabelId}
              disabled={busy}
              onClick={onToggle}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-[2px] border transition disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vermilion sm:h-5 sm:w-9 ${
                topic.enabled
                  ? 'border-vermilion bg-vermilion'
                  : 'border-[var(--bh-border-strong)] bg-[var(--bh-surface-2)]'
              }`}
            >
              <span
                aria-hidden="true"
                className={`inline-block h-4 w-4 rounded-[1px] bg-[var(--bh-accent-fg)] transition sm:h-3.5 sm:w-3.5 ${
                  topic.enabled ? 'translate-x-5 sm:translate-x-4' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>
        </div>

        <DaySquares days={topic.days} lang={lang} letters={letters} />

        <p
          title={topic.instructions || undefined}
          className="mt-3 line-clamp-2 text-sm text-[var(--bh-muted)]"
        >
          {topic.instructions || <span className="italic opacity-70">{COPY[lang].noInstructions}</span>}
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            id={`topic-edit-${topic.id}`}
            type="button"
            onClick={onEdit}
            disabled={busy || editDisabled}
            className={SMALL}
          >
            {t(lang, 'common.edit')}
          </button>
          <button
            type="button"
            onClick={onRun}
            disabled={busy || running}
            title={
              running
                ? t(lang, 'generation.statusRunning')
                : t(lang, 'generation.runNow')
            }
            className="inline-flex min-h-10 items-center justify-center gap-1 rounded-[3px] border border-vermilion bg-vermilion px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--bh-accent-fg)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vermilion sm:min-h-0"
          >
            <span aria-hidden="true">▶</span>
            <span aria-hidden="true">RUN</span>
            <span className="sr-only">{t(lang, 'generation.runNow')}</span>
          </button>
          {confirming ? (
            <div
              role="group"
              aria-label={t(lang, 'generation.confirmDelete')}
              className="flex flex-wrap items-center gap-2"
            >
              <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-red-400 light:text-red-700">
                {t(lang, 'generation.confirmDelete')}
              </span>
              <button type="button" onClick={onDelete} disabled={busy} className={DANGER}>
                {t(lang, 'common.delete')}
              </button>
              <button
                type="button"
                onClick={onCancelDelete}
                disabled={busy}
                autoFocus
                className={SMALL}
              >
                {t(lang, 'common.cancel')}
              </button>
            </div>
          ) : (
            <button type="button" onClick={onAskDelete} disabled={busy} className={DANGER_GHOST}>
              {t(lang, 'generation.deleteTopic')}
            </button>
          )}
        </div>

        {error && (
          <p role="alert" className="mt-3 text-sm text-red-400 light:text-red-700">
            {error}
          </p>
        )}
      </article>
    </li>
  );
}

/** Días del tema en modo solo lectura, en orden lunes → domingo. */
function DaySquares({
  days,
  lang,
  letters,
}: {
  days: Weekday[];
  lang: BaseLanguage;
  letters: string[];
}) {
  return (
    <div className="mt-3 flex items-center gap-1">
      <span aria-hidden="true" className="flex gap-1">
        {DAY_ORDER.map((value, index) => {
          const active = days.includes(value);
          return (
            <span
              key={value}
              aria-label={formatWeekday(lang, value)}
              title={formatWeekday(lang, value)}
              className={`flex h-6 w-6 items-center justify-center rounded-[2px] font-mono text-[10px] font-semibold ${
                active
                  ? 'bg-vermilion text-[var(--bh-accent-fg)]'
                  : 'border border-[var(--bh-border)] bg-[var(--bh-surface-2)] text-[var(--bh-muted)]'
              }`}
            >
              {letters[index]}
            </span>
          );
        })}
      </span>
      <span className="sr-only">
        {t(lang, 'generation.days')}:{' '}
        {DAY_ORDER.filter((value) => days.includes(value))
          .map((value) => formatWeekday(lang, value))
          .join(', ')}
      </span>
    </div>
  );
}
