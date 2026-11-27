import { useCallback, useEffect, useRef, useState } from 'react';
import type { GenerationRun, GenerationTopic, Weekday } from '../types/generation';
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
import { TopicForm, WEEK_DAYS } from './generation/TopicForm';

/** Operación en vuelo sobre un tema; bloquea sus controles mientras dura. */
type PendingKind = 'toggle' | 'delete' | 'run';

/** Formulario abierto: alta, o edición de un tema. Solo uno a la vez. */
type FormState = { mode: 'create' } | { mode: 'edit'; topic: GenerationTopic } | null;

const NEW_TOPIC_BUTTON_ID = 'generation-new-topic';

const PRIMARY =
  'inline-flex items-center justify-center rounded-md bg-indigo-500 px-4 py-2 text-sm font-semibold text-white transition hover:bg-indigo-600 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500';
const SMALL =
  'rounded-md border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50 light:border-zinc-300 light:text-zinc-700 light:hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500';
const RUN =
  'rounded-md bg-indigo-500 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-600 disabled:cursor-not-allowed disabled:bg-zinc-700 disabled:text-zinc-400 light:disabled:bg-zinc-200 light:disabled:text-zinc-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500';
const DANGER =
  'rounded-md bg-red-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-red-700 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500';

const byName = (a: GenerationTopic, b: GenerationTopic) => a.name.localeCompare(b.name, 'es');

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

export function GenerationManager() {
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
      prev ? [...prev.filter((t) => t.id !== updated.id), updated].sort(byName) : prev,
    );

  const formReturnId = (f: FormState) =>
    f?.mode === 'edit' ? `topic-edit-${f.topic.id}` : NEW_TOPIC_BUTTON_ID;

  const closeForm = (returnFocusTo: string) => {
    focusAfterCloseRef.current = returnFocusTo;
    setForm(null);
  };

  const submitTopic = async (input: TopicInput): Promise<string | null> => {
    const current = form;
    try {
      if (current?.mode === 'edit') {
        replaceTopic(await updateTopic(current.topic.id, input));
      } else {
        const created = await createTopic(input);
        setTopics((prev) => [...(prev ?? []), created].sort(byName));
      }
      closeForm(formReturnId(current));
      return null;
    } catch (e) {
      return errorMessage(e);
    }
  };

  const toggleEnabled = async (t: GenerationTopic) => {
    setPendingFor(t.id, 'toggle');
    setErrorFor(t.id, null);
    replaceTopic({ ...t, enabled: !t.enabled });
    try {
      replaceTopic(await updateTopic(t.id, { enabled: !t.enabled }));
    } catch (e) {
      replaceTopic(t);
      setErrorFor(t.id, `No se pudo cambiar el estado: ${errorMessage(e)}`);
    } finally {
      setPendingFor(t.id, null);
    }
  };

  const removeTopic = async (t: GenerationTopic) => {
    setPendingFor(t.id, 'delete');
    setErrorFor(t.id, null);
    try {
      await deleteTopic(t.id);
      setTopics((prev) => prev?.filter((x) => x.id !== t.id) ?? prev);
      setConfirmingId(null);
      document.getElementById(NEW_TOPIC_BUTTON_ID)?.focus();
    } catch (e) {
      setConfirmingId(null);
      setErrorFor(t.id, `No se pudo eliminar: ${errorMessage(e)}`);
    } finally {
      setPendingFor(t.id, null);
    }
  };

  /** Marca el tema como en curso al instante; el historial lo confirma en cuanto se recarga. */
  const markRunning = (id: string) => {
    setRunningIds((prev) => new Set(prev).add(id));
    setHistoryToken((n) => n + 1);
  };

  const runNow = async (t: GenerationTopic) => {
    setPendingFor(t.id, 'run');
    setErrorFor(t.id, null);
    try {
      await runTopic(t.id);
      markRunning(t.id);
    } catch (e) {
      if (e instanceof GenerationApiError && e.status === 409) {
        setErrorFor(t.id, 'Este tema ya se está generando.');
        markRunning(t.id);
      } else {
        setErrorFor(t.id, `No se pudo lanzar la generación: ${errorMessage(e)}`);
      }
    } finally {
      setPendingFor(t.id, null);
    }
  };

  const handleRunsChange = useCallback((runs: GenerationRun[]) => {
    const next = new Set(
      runs.flatMap((r) => (r.status === 'running' && r.topic_id ? [r.topic_id] : [])),
    );
    setRunningIds((prev) => (sameSet(prev, next) ? prev : next));
  }, []);

  const formOpen = form !== null;

  return (
    <div className="mx-auto max-w-3xl space-y-12">
      <section aria-labelledby="generation-topics-heading">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div className="max-w-xl">
            <h2 id="generation-topics-heading" className="text-lg font-semibold">
              Temas
            </h2>
            <p className="mt-1 text-sm text-zinc-400 light:text-zinc-500">
              Cada tema se genera solo en los días marcados. «Generar ahora» lo lanza al momento.
            </p>
          </div>
          <button
            id={NEW_TOPIC_BUTTON_ID}
            type="button"
            onClick={() => {
              setConfirmingId(null);
              setForm({ mode: 'create' });
            }}
            disabled={formOpen || topics === null}
            className={PRIMARY}
          >
            Nuevo tema
          </button>
        </div>

        {form?.mode === 'create' && (
          <div className="mb-3">
            <TopicForm onSubmit={submitTopic} onCancel={() => closeForm(NEW_TOPIC_BUTTON_ID)} />
          </div>
        )}

        {topicsError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-900/50 bg-red-900/20 px-3 py-2 text-sm text-red-300 light:border-red-300 light:bg-red-50 light:text-red-700"
          >
            <span className="min-w-0 break-words">No se pudieron cargar los temas: {topicsError}</span>
            <button type="button" onClick={() => void loadTopics()} className={SMALL}>
              Reintentar
            </button>
          </div>
        )}

        {topics === null && !topicsError && (
          <p role="status" className="py-10 text-center text-sm text-zinc-500">
            Cargando temas…
          </p>
        )}

        {topics !== null && topics.length === 0 && !formOpen && (
          <p className="rounded-xl border border-dashed border-zinc-800 px-4 py-10 text-center text-sm text-zinc-500 light:border-zinc-300 light:text-zinc-400">
            Aún no hay temas. Crea el primero para empezar a generar sesiones.
          </p>
        )}

        {topics !== null && topics.length > 0 && (
          <ul className="space-y-3">
            {topics.map((t) =>
              form?.mode === 'edit' && form.topic.id === t.id ? (
                <li key={t.id}>
                  <TopicForm
                    topic={t}
                    onSubmit={submitTopic}
                    onCancel={() => closeForm(`topic-edit-${t.id}`)}
                  />
                </li>
              ) : (
                <TopicCard
                  key={t.id}
                  topic={t}
                  running={runningIds.has(t.id)}
                  pending={pending[t.id]}
                  confirming={confirmingId === t.id}
                  error={errors[t.id]}
                  editDisabled={formOpen}
                  onToggle={() => void toggleEnabled(t)}
                  onEdit={() => {
                    setConfirmingId(null);
                    setForm({ mode: 'edit', topic: t });
                  }}
                  onRun={() => void runNow(t)}
                  onAskDelete={() => setConfirmingId(t.id)}
                  onCancelDelete={() => setConfirmingId(null)}
                  onDelete={() => void removeTopic(t)}
                />
              ),
            )}
          </ul>
        )}
      </section>

      <section aria-labelledby="generation-history-heading">
        <h2 id="generation-history-heading" className="mb-4 text-lg font-semibold">
          Historial
        </h2>
        <RunHistory refreshToken={historyToken} onRunsChange={handleRunsChange} />
      </section>

      <section aria-labelledby="generation-settings-heading">
        <h2 id="generation-settings-heading" className="mb-4 text-lg font-semibold">
          Ajustes de generación
        </h2>
        <GenerationSettingsForm />
      </section>
    </div>
  );
}

interface TopicCardProps {
  topic: GenerationTopic;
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
  const runLabel = pending === 'run' ? 'Enviando…' : running ? 'Generando…' : 'Generar ahora';
  const switchLabelId = `topic-${topic.id}-switch-label`;

  return (
    <li>
      <article className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 sm:p-5 light:border-zinc-200 light:bg-white">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="break-words text-base font-semibold text-zinc-100 light:text-zinc-900">
              {topic.name}
            </h3>
            <p className="mt-0.5 text-xs text-zinc-500">
              Slug: <code className="font-mono">{topic.slug}</code>
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span id={switchLabelId} className="text-xs text-zinc-400 light:text-zinc-500">
              {topic.enabled ? 'Activo' : 'Pausado'}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={topic.enabled}
              aria-labelledby={switchLabelId}
              disabled={busy}
              onClick={onToggle}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 ${
                topic.enabled ? 'bg-indigo-500' : 'bg-zinc-700 light:bg-zinc-300'
              }`}
            >
              <span
                aria-hidden="true"
                className={`inline-block h-5 w-5 rounded-full bg-white shadow transition ${
                  topic.enabled ? 'translate-x-5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>
        </div>

        <DayChips days={topic.days} />

        <p
          title={topic.instructions || undefined}
          className="mt-3 line-clamp-2 text-sm text-zinc-400 light:text-zinc-600"
        >
          {topic.instructions || <span className="italic text-zinc-500">Sin indicaciones</span>}
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            id={`topic-edit-${topic.id}`}
            type="button"
            onClick={onEdit}
            disabled={busy || editDisabled}
            className={SMALL}
          >
            Editar
          </button>
          <button
            type="button"
            onClick={onRun}
            disabled={busy || running}
            title={running ? 'Ya hay una generación en curso para este tema.' : undefined}
            className={RUN}
          >
            {runLabel}
          </button>
          {confirming ? (
            <div role="group" aria-label={`Confirmar eliminación de ${topic.name}`} className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-red-400">¿Eliminar este tema?</span>
              <button type="button" onClick={onDelete} disabled={busy} className={DANGER}>
                Sí, eliminar
              </button>
              <button type="button" onClick={onCancelDelete} disabled={busy} autoFocus className={SMALL}>
                No
              </button>
            </div>
          ) : (
            <button type="button" onClick={onAskDelete} disabled={busy} className={SMALL}>
              Eliminar
            </button>
          )}
        </div>

        {error && (
          <p role="alert" className="mt-3 text-sm text-red-400 light:text-red-600">
            {error}
          </p>
        )}
      </article>
    </li>
  );
}

/** Días del tema en modo solo lectura, en orden lunes → domingo. */
function DayChips({ days }: { days: Weekday[] }) {
  const selected = WEEK_DAYS.filter((d) => days.includes(d.value));
  const summary =
    selected.length === 0
      ? 'Sin días programados'
      : `Días: ${selected.map((d) => d.long.toLowerCase()).join(', ')}`;

  return (
    <div className="mt-3 flex items-center gap-2">
      <span className="sr-only">{summary}</span>
      <span aria-hidden="true" className="flex gap-1">
        {WEEK_DAYS.map((d) => (
          <span
            key={d.value}
            title={d.long}
            className={`flex h-6 w-6 items-center justify-center rounded text-xs font-semibold ${
              days.includes(d.value)
                ? 'bg-indigo-500/20 text-indigo-300 light:bg-indigo-100 light:text-indigo-700'
                : 'bg-zinc-800 text-zinc-500 light:bg-zinc-100 light:text-zinc-400'
            }`}
          >
            {d.short}
          </span>
        ))}
      </span>
    </div>
  );
}
