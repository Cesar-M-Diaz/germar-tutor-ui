import { useId, useRef, useState, type KeyboardEvent, type SyntheticEvent } from 'react';
import type { GenerationTopic, Weekday } from '../../types/generation';
import type { TopicInput } from '../../lib/generationClient';

/** Días en orden lunes → domingo. `value` sigue la convención de Date#getDay. */
export const WEEK_DAYS: readonly { value: Weekday; short: string; long: string }[] = [
  { value: 1, short: 'L', long: 'Lunes' },
  { value: 2, short: 'M', long: 'Martes' },
  { value: 3, short: 'X', long: 'Miércoles' },
  { value: 4, short: 'J', long: 'Jueves' },
  { value: 5, short: 'V', long: 'Viernes' },
  { value: 6, short: 'S', long: 'Sábado' },
  { value: 0, short: 'D', long: 'Domingo' },
];

interface TopicFormProps {
  /** Tema a editar. Sin valor, el formulario da de alta uno nuevo. */
  topic?: GenerationTopic;
  /** Guarda el tema. Devuelve null si salió bien, o el mensaje de error a mostrar. */
  onSubmit: (input: TopicInput) => Promise<string | null>;
  onCancel: () => void;
}

const FIELD =
  'w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 light:border-zinc-300 light:bg-white light:text-zinc-900 light:placeholder:text-zinc-400';
const LABEL = 'mb-1 block text-sm font-medium text-zinc-200 light:text-zinc-800';
const HINT = 'mt-1 text-xs text-zinc-500';
const FOCUS =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500';
const PRIMARY = `inline-flex items-center justify-center rounded-md bg-indigo-500 px-4 py-2 text-sm font-semibold text-white transition hover:bg-indigo-600 disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`;
const GHOST = `inline-flex items-center justify-center rounded-md border border-zinc-700 px-4 py-2 text-sm font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50 light:border-zinc-300 light:text-zinc-800 light:hover:bg-zinc-100 ${FOCUS}`;

export function TopicForm({ topic, onSubmit, onCancel }: TopicFormProps) {
  const uid = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(topic?.name ?? '');
  const [instructions, setInstructions] = useState(topic?.instructions ?? '');
  const [days, setDays] = useState<Weekday[]>(topic?.days ?? []);
  const [enabled, setEnabled] = useState(topic?.enabled ?? true);
  const [nameError, setNameError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const headingId = `${uid}-heading`;
  const nameId = `${uid}-name`;
  const nameHintId = `${uid}-name-hint`;
  const nameErrorId = `${uid}-name-error`;
  const instructionsId = `${uid}-instructions`;
  const instructionsHintId = `${uid}-instructions-hint`;
  const daysHintId = `${uid}-days-hint`;
  const enabledId = `${uid}-enabled`;
  const enabledHintId = `${uid}-enabled-hint`;

  const nameDescribedBy =
    [topic ? nameHintId : null, nameError ? nameErrorId : null].filter(Boolean).join(' ') ||
    undefined;

  const toggleDay = (value: Weekday) => {
    setDays((prev) => (prev.includes(value) ? prev.filter((d) => d !== value) : [...prev, value]));
  };

  const handleSubmit = async (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (saving) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError('Escribe un nombre para el tema.');
      nameRef.current?.focus();
      return;
    }
    setNameError(null);
    setSaveError(null);
    setSaving(true);
    const message = await onSubmit({
      name: trimmed,
      instructions: instructions.trim(),
      days: [...days].sort((a, b) => a - b),
      enabled,
    });
    setSaving(false);
    if (message) setSaveError(message);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key === 'Escape' && !saving) {
      e.preventDefault();
      onCancel();
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      onKeyDown={handleKeyDown}
      noValidate
      aria-labelledby={headingId}
      className="space-y-5 rounded-xl border border-indigo-500/40 bg-zinc-900 p-4 sm:p-5 light:border-indigo-300 light:bg-white"
    >
      <h3 id={headingId} className="text-base font-semibold text-zinc-100 light:text-zinc-900">
        {topic ? 'Editar tema' : 'Nuevo tema'}
      </h3>

      <div>
        <label htmlFor={nameId} className={LABEL}>
          Nombre
        </label>
        <input
          ref={nameRef}
          id={nameId}
          type="text"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setNameError(null);
          }}
          placeholder="Ej.: Inteligencia Artificial"
          autoComplete="off"
          autoFocus
          required
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameDescribedBy}
          className={FIELD}
        />
        {topic && (
          <p id={nameHintId} className={HINT}>
            Slug de los archivos:{' '}
            <code className="font-mono text-zinc-400 light:text-zinc-600">{topic.slug}</code>. No
            cambia al renombrar.
          </p>
        )}
        {nameError && (
          <p id={nameErrorId} className="mt-1 text-xs text-red-400">
            {nameError}
          </p>
        )}
      </div>

      <div>
        <label htmlFor={instructionsId} className={LABEL}>
          Indicaciones <span className="font-normal text-zinc-500">(opcional)</span>
        </label>
        <textarea
          id={instructionsId}
          rows={3}
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          placeholder="Ej.: Enfócate en IA open source y chips; fuentes en alemán o español"
          aria-describedby={instructionsHintId}
          className={`${FIELD} resize-y`}
        />
        <p id={instructionsHintId} className={HINT}>
          Enfoque, fuentes o país. La app las usa al investigar y redactar.
        </p>
      </div>

      <fieldset aria-describedby={daysHintId} className="min-w-0">
        <legend className={LABEL}>Días de generación</legend>
        <div className="grid max-w-sm grid-cols-7 gap-1">
          {WEEK_DAYS.map((day) => {
            const on = days.includes(day.value);
            return (
              <button
                key={day.value}
                type="button"
                aria-pressed={on}
                aria-label={day.long}
                title={day.long}
                onClick={() => toggleDay(day.value)}
                className={`h-10 rounded-md text-sm font-semibold transition ${FOCUS} ${
                  on
                    ? 'bg-indigo-500 text-white hover:bg-indigo-600'
                    : 'border border-zinc-700 bg-zinc-900 text-zinc-400 hover:text-zinc-200 light:border-zinc-300 light:bg-white light:text-zinc-500 light:hover:text-zinc-800'
                }`}
              >
                {day.short}
              </button>
            );
          })}
        </div>
        <p id={daysHintId} className={HINT}>
          Los días marcados se generan solos a la hora de los ajustes.
        </p>
        {days.length === 0 && (
          <p className="mt-2 rounded-md border border-amber-900/50 bg-amber-900/20 px-3 py-2 text-xs text-amber-300 light:border-amber-300 light:bg-amber-50 light:text-amber-700">
            Sin días seleccionados: solo se generará manualmente
          </p>
        )}
      </fieldset>

      <div className="flex items-start gap-3">
        <input
          id={enabledId}
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
          aria-describedby={enabledHintId}
          className={`mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-indigo-500 ${FOCUS}`}
        />
        <div>
          <label htmlFor={enabledId} className={`${LABEL} mb-0`}>
            Activo
          </label>
          <p id={enabledHintId} className={HINT}>
            Los temas desactivados no se generan automáticamente.
          </p>
        </div>
      </div>

      {saveError && (
        <p
          role="alert"
          className="rounded-md border border-red-900/50 bg-red-900/20 px-3 py-2 text-sm text-red-300 light:border-red-300 light:bg-red-50 light:text-red-700"
        >
          {saveError}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="hidden text-xs text-zinc-500 sm:block">Esc para cancelar</p>
        <div className="flex items-center gap-2">
          <button type="button" onClick={onCancel} disabled={saving} className={GHOST}>
            Cancelar
          </button>
          <button type="submit" disabled={saving} className={PRIMARY}>
            {saving ? 'Guardando…' : 'Guardar'}
          </button>
        </div>
      </div>
    </form>
  );
}
