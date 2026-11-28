import { useId, useRef, useState, type KeyboardEvent, type SyntheticEvent } from 'react';
import type { GenerationTopic, Weekday } from '../../types/generation';
import type { BaseLanguage } from '../../lib/preferences';
import { formatWeekday, t } from '../../lib/i18n';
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

/** Iniciales de los días, lunes → domingo (en inglés cambian M/T/W…). */
const DAY_LETTERS: Record<BaseLanguage, readonly string[]> = {
  es: ['L', 'M', 'X', 'J', 'V', 'S', 'D'],
  en: ['M', 'T', 'W', 'T', 'F', 'S', 'S'],
};

/**
 * Microcopy del formulario que el diccionario compartido (src/lib/i18n.ts, otro
 * carril) aún no expone. Bilingüe para no dejar huecos.
 */
const COPY: Record<
  BaseLanguage,
  {
    namePlaceholder: string;
    nameRequired: string;
    slugHint: string;
    instructionsPlaceholder: string;
    instructionsHint: string;
    daysHint: string;
    noDays: string;
    enabledHint: string;
    escapeHint: string;
  }
> = {
  es: {
    namePlaceholder: 'Ej.: Inteligencia Artificial',
    nameRequired: 'Escribe un nombre para el tema.',
    slugHint: 'Slug de los archivos:',
    instructionsPlaceholder: 'Ej.: Enfócate en IA open source y chips; fuentes en alemán o español',
    instructionsHint: 'Enfoque, fuentes o país. La app las usa al investigar y redactar.',
    daysHint: 'Los días marcados se generan solos a la hora de los ajustes.',
    noDays: 'Sin días seleccionados: solo se generará manualmente',
    enabledHint: 'Los temas desactivados no se generan automáticamente.',
    escapeHint: 'para cancelar',
  },
  en: {
    namePlaceholder: 'E.g.: Artificial Intelligence',
    nameRequired: 'Write a name for the topic.',
    slugHint: 'File slug:',
    instructionsPlaceholder: 'E.g.: Focus on open-source AI and chips; German or English sources',
    instructionsHint: 'Focus, sources or country. Used when researching and writing.',
    daysHint: 'Marked days run automatically at the configured time.',
    noDays: 'No days selected: it will only run manually',
    enabledHint: 'Disabled topics never run automatically.',
    escapeHint: 'to cancel',
  },
};

interface TopicFormProps {
  /** Tema a editar. Sin valor, el formulario da de alta uno nuevo. */
  topic?: GenerationTopic;
  /** Guarda el tema. Devuelve null si salió bien, o el mensaje de error a mostrar. */
  onSubmit: (input: TopicInput) => Promise<string | null>;
  onCancel: () => void;
  /** Idioma base de la interfaz; por defecto español. */
  lang?: BaseLanguage;
}

const FIELD =
  'min-h-11 w-full rounded-[3px] border border-[var(--bh-border-strong)] bg-[var(--bh-bg)] px-3 py-2 text-base text-[var(--bh-text)] placeholder:text-[var(--bh-muted)] focus:border-vermilion focus:outline-none focus:ring-2 focus:ring-vermilion/25 sm:min-h-0 sm:text-sm';

const LABEL = 'mb-1 block font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--bh-muted)]';
const HINT = 'mt-1 text-xs text-[var(--bh-muted)]';
const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vermilion';

const PRIMARY = `bh-btn-primary min-h-10 sm:min-h-0 ${FOCUS}`;
const GHOST = `bh-btn-outline min-h-10 sm:min-h-0 ${FOCUS}`;

export function TopicForm({ topic, onSubmit, onCancel, lang = 'es' }: TopicFormProps) {
  const uid = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(topic?.name ?? '');
  const [instructions, setInstructions] = useState(topic?.instructions ?? '');
  const [days, setDays] = useState<Weekday[]>(topic?.days ?? []);
  const [enabled, setEnabled] = useState(topic?.enabled ?? true);
  const [nameError, setNameError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const copy = COPY[lang];
  const letters = DAY_LETTERS[lang];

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
      setNameError(copy.nameRequired);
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
      className="space-y-5 rounded-[4px] border border-vermilion/50 bg-[var(--bh-surface)] p-4 sm:p-5"
    >
      <h3
        id={headingId}
        className="font-display text-lg font-semibold tracking-tight text-[var(--bh-text)]"
      >
        {topic ? t(lang, 'generation.editTopic') : t(lang, 'generation.newTopic')}
      </h3>

      <div>
        <label htmlFor={nameId} className={LABEL}>
          {t(lang, 'generation.topicName')}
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
          placeholder={copy.namePlaceholder}
          autoComplete="off"
          autoFocus
          required
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameDescribedBy}
          className={FIELD}
        />
        {topic && (
          <p id={nameHintId} className={HINT}>
            {copy.slugHint}{' '}
            <code className="font-mono text-[var(--bh-text)]">{topic.slug}</code>
          </p>
        )}
        {nameError && (
          <p id={nameErrorId} className="mt-1 text-xs text-red-400 light:text-red-700">
            {nameError}
          </p>
        )}
      </div>

      <div>
        <label htmlFor={instructionsId} className={LABEL}>
          {t(lang, 'generation.topicInstructions')}{' '}
          <span className="normal-case tracking-normal text-[var(--bh-muted)]">
            ({t(lang, 'common.optional')})
          </span>
        </label>
        <textarea
          id={instructionsId}
          rows={3}
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          placeholder={copy.instructionsPlaceholder}
          aria-describedby={instructionsHintId}
          className={`${FIELD} resize-y`}
        />
        <p id={instructionsHintId} className={HINT}>
          {copy.instructionsHint}
        </p>
      </div>

      <fieldset aria-describedby={daysHintId} className="min-w-0">
        <legend className={LABEL}>{t(lang, 'generation.days')}</legend>
        <div className="grid max-w-sm grid-cols-7 gap-1">
          {WEEK_DAYS.map((day, index) => {
            const on = days.includes(day.value);
            return (
              <button
                key={day.value}
                type="button"
                aria-pressed={on}
                aria-label={formatWeekday(lang, day.value)}
                title={formatWeekday(lang, day.value)}
                onClick={() => toggleDay(day.value)}
                className={`h-10 rounded-[2px] border font-mono text-sm font-semibold transition ${FOCUS} ${
                  on
                    ? 'border-vermilion bg-vermilion text-[var(--bh-accent-fg)]'
                    : 'border-[var(--bh-border)] bg-[var(--bh-surface-2)] text-[var(--bh-muted)] hover:text-[var(--bh-text)]'
                }`}
              >
                {letters[index]}
              </button>
            );
          })}
        </div>
        <p id={daysHintId} className={HINT}>
          {copy.daysHint}
        </p>
        {days.length === 0 && (
          <p className="mt-2 rounded-[3px] border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-xs text-amber-500 light:text-amber-700">
            {copy.noDays}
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
          className={`mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-vermilion ${FOCUS}`}
        />
        <div>
          <label
            htmlFor={enabledId}
            className="block font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--bh-text)]"
          >
            {t(lang, 'generation.active')}
          </label>
          <p id={enabledHintId} className={HINT}>
            {copy.enabledHint}
          </p>
        </div>
      </div>

      {saveError && (
        <p
          role="alert"
          className="rounded-[3px] border border-red-500/50 bg-red-500/10 px-3 py-2 text-sm text-red-400 light:text-red-700"
        >
          {saveError}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--bh-border)] pt-4">
        <p className="hidden font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--bh-muted)] sm:block">
          <kbd className="rounded-[2px] border border-[var(--bh-border)] bg-[var(--bh-surface-2)] px-1.5 py-0.5">
            ESC
          </kbd>{' '}
          {copy.escapeHint}
        </p>
        <div className="flex items-center gap-2">
          <button type="button" onClick={onCancel} disabled={saving} className={GHOST}>
            {t(lang, 'common.cancel')}
          </button>
          <button type="submit" disabled={saving} className={PRIMARY}>
            {saving ? t(lang, 'settings.saving') : t(lang, 'common.save')}
          </button>
        </div>
      </div>
    </form>
  );
}
