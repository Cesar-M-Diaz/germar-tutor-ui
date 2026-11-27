import { useCallback, useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';
import type { GenerationSettings } from '../../types/generation';
import { errorMessage, getSettings, saveSettings } from '../../lib/generationClient';
import { ModelSelector } from '../ModelSelector';

type Level = GenerationSettings['level'];

const LEVELS: Level[] = ['A2', 'B1', 'B1-B2', 'B2', 'C1'];
const TIMEZONES = ['Europe/Berlin', 'Europe/Madrid', 'America/Bogota', 'America/Mexico_City', 'UTC'];
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

const FIELD =
  'w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 light:border-zinc-300 light:bg-white light:text-zinc-900 light:placeholder:text-zinc-400';
const LABEL = 'mb-1 block text-sm font-medium text-zinc-200 light:text-zinc-800';
const HINT = 'mt-1 text-xs text-zinc-500';
const FOCUS =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500';
const PRIMARY = `inline-flex items-center justify-center rounded-md bg-indigo-500 px-4 py-2 text-sm font-semibold text-white transition hover:bg-indigo-600 disabled:cursor-not-allowed disabled:bg-zinc-700 disabled:text-zinc-400 light:disabled:bg-zinc-200 light:disabled:text-zinc-500 ${FOCUS}`;
const GHOST = `inline-flex items-center justify-center rounded-md border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 light:border-zinc-300 light:text-zinc-800 light:hover:bg-zinc-100 ${FOCUS}`;

interface FieldErrors {
  runAt?: string;
  timezone?: string;
}

/** Comprueba que el navegador reconozca la zona como IANA. */
function isValidTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function validate(settings: GenerationSettings): FieldErrors {
  const errors: FieldErrors = {};
  if (!TIME_PATTERN.test(settings.runAt)) {
    errors.runAt = 'Indica una hora válida (HH:MM).';
  }
  if (!settings.timezone || !isValidTimeZone(settings.timezone)) {
    errors.timezone = 'Zona horaria no válida. Usa un nombre IANA, p. ej. Europe/Berlin.';
  }
  return errors;
}

export function GenerationSettingsForm() {
  const uid = useId();
  const runAtRef = useRef<HTMLInputElement>(null);
  const timezoneRef = useRef<HTMLInputElement>(null);
  const [saved, setSaved] = useState<GenerationSettings | null>(null);
  const [draft, setDraft] = useState<GenerationSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const loadSettings = useCallback(async () => {
    setLoadError(null);
    try {
      const current = await getSettings();
      setSaved(current);
      setDraft(current);
    } catch (e) {
      setLoadError(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const patchDraft = (patch: Partial<GenerationSettings>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
    setStatus(null);
  };

  // ModelSelector también llama a onSelect al validar el modelo guardado; eso cuenta como cambio.
  const handleModel = useCallback((providerId: string, modelId: string) => {
    setDraft((prev) => (prev ? { ...prev, providerId, modelId } : prev));
    setStatus(null);
  }, []);

  const dirty =
    draft !== null &&
    saved !== null &&
    (draft.providerId !== saved.providerId ||
      draft.modelId !== saved.modelId ||
      draft.runAt !== saved.runAt ||
      draft.timezone.trim() !== saved.timezone ||
      draft.level !== saved.level);

  const handleSubmit = async (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!draft || saving) return;
    const next: GenerationSettings = { ...draft, timezone: draft.timezone.trim() };
    const errors = validate(next);
    setFieldErrors(errors);
    if (errors.runAt) {
      runAtRef.current?.focus();
      return;
    }
    if (errors.timezone) {
      timezoneRef.current?.focus();
      return;
    }
    setSaving(true);
    setStatus(null);
    try {
      const stored = await saveSettings(next);
      setSaved(stored);
      setDraft(stored);
      setStatus({ tone: 'ok', text: 'Ajustes guardados.' });
    } catch (err) {
      setStatus({ tone: 'error', text: `No se pudieron guardar los ajustes: ${errorMessage(err)}` });
    } finally {
      setSaving(false);
    }
  };

  if (draft === null) {
    return loadError ? (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-900/50 bg-red-900/20 px-3 py-2 text-sm text-red-300 light:border-red-300 light:bg-red-50 light:text-red-700"
      >
        <span className="min-w-0 break-words">No se pudieron cargar los ajustes: {loadError}</span>
        <button type="button" onClick={() => void loadSettings()} className={GHOST}>
          Reintentar
        </button>
      </div>
    ) : (
      <p role="status" className="py-10 text-center text-sm text-zinc-500">
        Cargando ajustes…
      </p>
    );
  }

  const modelLabelId = `${uid}-model`;
  const runAtId = `${uid}-runAt`;
  const runAtErrorId = `${uid}-runAt-error`;
  const timezoneId = `${uid}-timezone`;
  const timezoneErrorId = `${uid}-timezone-error`;
  const timezoneListId = `${uid}-timezones`;
  const levelId = `${uid}-level`;

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      className="grid gap-5 rounded-xl border border-zinc-800 bg-zinc-900 p-4 sm:grid-cols-2 sm:p-5 light:border-zinc-200 light:bg-white"
    >
      <div role="group" aria-labelledby={modelLabelId} className="sm:col-span-2">
        <span id={modelLabelId} className={`${LABEL} block`}>
          Modelo
        </span>
        <ModelSelector
          activeProvider={draft.providerId}
          activeModel={draft.modelId}
          onSelect={handleModel}
        />
        <p className={HINT}>Proveedor y modelo para investigar, redactar y traducir.</p>
      </div>

      <div>
        <label htmlFor={runAtId} className={LABEL}>
          Hora diaria
        </label>
        <input
          ref={runAtRef}
          id={runAtId}
          type="time"
          required
          value={draft.runAt}
          onChange={(e) => {
            patchDraft({ runAt: e.target.value });
            setFieldErrors((prev) => ({ ...prev, runAt: undefined }));
          }}
          aria-invalid={fieldErrors.runAt ? true : undefined}
          aria-describedby={fieldErrors.runAt ? runAtErrorId : undefined}
          className={FIELD}
        />
        {fieldErrors.runAt && (
          <p id={runAtErrorId} className="mt-1 text-xs text-red-400">
            {fieldErrors.runAt}
          </p>
        )}
      </div>

      <div>
        <label htmlFor={timezoneId} className={LABEL}>
          Zona horaria
        </label>
        <input
          ref={timezoneRef}
          id={timezoneId}
          type="text"
          list={timezoneListId}
          required
          value={draft.timezone}
          onChange={(e) => {
            patchDraft({ timezone: e.target.value });
            setFieldErrors((prev) => ({ ...prev, timezone: undefined }));
          }}
          placeholder="Europe/Berlin"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={fieldErrors.timezone ? true : undefined}
          aria-describedby={fieldErrors.timezone ? timezoneErrorId : undefined}
          className={FIELD}
        />
        <datalist id={timezoneListId}>
          {TIMEZONES.map((zone) => (
            <option key={zone} value={zone} />
          ))}
        </datalist>
        {fieldErrors.timezone && (
          <p id={timezoneErrorId} className="mt-1 text-xs text-red-400">
            {fieldErrors.timezone}
          </p>
        )}
      </div>

      <div>
        <label htmlFor={levelId} className={LABEL}>
          Nivel
        </label>
        <select
          id={levelId}
          value={draft.level}
          onChange={(e) => {
            const level = LEVELS.find((l) => l === e.target.value);
            if (level) patchDraft({ level });
          }}
          className={FIELD}
        >
          {LEVELS.map((level) => (
            <option key={level} value={level}>
              {level}
            </option>
          ))}
        </select>
      </div>

      <p className="rounded-md border border-zinc-800 px-3 py-2 text-sm text-zinc-400 sm:col-span-2 light:border-zinc-200 light:text-zinc-600">
        Cada día, a partir de esta hora, se generan los temas que tengan marcado ese día.
      </p>

      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <button type="submit" disabled={!dirty || saving} className={PRIMARY}>
          {saving ? 'Guardando…' : 'Guardar ajustes'}
        </button>
        {dirty && !status && <p className="text-xs text-amber-400">Cambios sin guardar</p>}
        {status && (
          <p
            role={status.tone === 'error' ? 'alert' : 'status'}
            className={`text-sm ${
              status.tone === 'error'
                ? 'text-red-400 light:text-red-600'
                : 'text-emerald-400 light:text-emerald-600'
            }`}
          >
            {status.text}
          </p>
        )}
      </div>
    </form>
  );
}
