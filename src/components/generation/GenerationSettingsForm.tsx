import { useCallback, useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';
import {
  DEFAULT_GENERATION_SETTINGS,
  GEMINI_TTS_VOICES,
  RESEARCH_PROVIDERS,
  TTS_MODELS,
  TTS_PROVIDERS,
  type GenerationSettings,
  type ResearchProvider,
  type TtsModel,
  type TtsProvider,
} from '../../types/generation';
import { errorMessage, getSettings, previewVoice, saveSettings } from '../../lib/generationClient';
import { ModelSelector } from '../ModelSelector';

type Level = GenerationSettings['level'];

const LEVELS: Level[] = ['A2', 'B1', 'B1-B2', 'B2', 'C1'];
const RESEARCH_PROVIDER_LABELS: Record<ResearchProvider, string> = {
  auto: 'Automático (Google Search si hay key, si no Tavily / RSS)',
  google: 'Google Search + URL Context (Gemini directo)',
  standard: 'Estándar (Tavily → SearXNG → Bing / Google News RSS)',
};
const TTS_PROVIDER_LABELS: Record<TtsProvider, string> = {
  openrouter: 'OpenRouter',
  google: 'Google AI (directo · usa tus créditos Gemini)',
};
const TTS_MODEL_LABELS: Record<TtsModel, string> = {
  'google/gemini-3.8-flash-lite-tts': 'Gemini Flash Lite (recomendado · ~$2/mes)',
  'google/gemini-3.8-flash-tts': 'Gemini Flash (algo más natural · ~$3/mes)',
};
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
const SECONDARY = `inline-flex items-center justify-center rounded-md border border-zinc-700 px-4 py-2 text-sm font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50 light:border-zinc-300 light:text-zinc-800 light:hover:bg-zinc-100 ${FOCUS}`;
const LINK = `font-medium text-indigo-400 underline underline-offset-2 transition hover:text-indigo-300 light:text-indigo-600 light:hover:text-indigo-500 ${FOCUS}`;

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
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewRef = useRef<{ audio: HTMLAudioElement; url: string } | null>(null);
  const mountedRef = useRef(false);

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
      draft.level !== saved.level ||
      draft.researchProvider !== saved.researchProvider ||
      draft.ttsProvider !== saved.ttsProvider ||
      draft.ttsModel !== saved.ttsModel ||
      draft.ttsVoice !== saved.ttsVoice);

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

  // Corta la muestra en curso y libera su URL de objeto.
  const stopPreview = useCallback(() => {
    const current = previewRef.current;
    if (!current) return;
    previewRef.current = null;
    current.audio.pause();
    current.audio.removeAttribute('src');
    if (current.url) URL.revokeObjectURL(current.url);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopPreview();
    };
  }, [stopPreview]);

  // El <audio> se crea y arranca DENTRO del clic, apuntando al GET del endpoint (no a una
  // URL blob: tras un fetch). Así iOS Safari lo deja sonar (exige play() en el gesto) y la
  // CSP de producción lo acepta (media-src 'self' no permite blob:).
  const handlePreview = () => {
    if (!draft) return;
    stopPreview();
    setPreviewing(true);
    setPreviewError(null);
    const url = `/api/generation/voice-preview?${new URLSearchParams({
      provider: draft.ttsProvider,
      model: draft.ttsModel,
      voice: draft.ttsVoice,
    })}`;
    const audio = new Audio(url);
    const current = { audio, url: '' };
    previewRef.current = current;
    const isCurrent = () => mountedRef.current && previewRef.current === current;
    audio.addEventListener('playing', () => {
      if (isCurrent()) setPreviewing(false);
    });
    audio.addEventListener('ended', () => {
      if (previewRef.current === current) stopPreview();
    });
    audio.addEventListener('error', async () => {
      if (!isCurrent()) return;
      stopPreview();
      setPreviewing(false);
      // El elemento <audio> no expone el motivo: se pide el detalle al mismo endpoint (ya cacheado
      // si el audio existe; si no, devuelve el JSON de error sin volver a cobrar).
      const detail = await previewVoice({
        provider: draft.ttsProvider,
        model: draft.ttsModel,
        voice: draft.ttsVoice,
      })
        .then(() => 'el navegador no pudo reproducir el audio')
        .catch((err) => errorMessage(err));
      if (mountedRef.current) setPreviewError(`No se pudo generar la muestra: ${detail}`);
    });
    audio.play().catch(() => {
      // El fallo real llega por el evento 'error'; aquí solo se evita un rechazo sin capturar.
    });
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
  const researchProviderId = `${uid}-research-provider`;
  const ttsTitleId = `${uid}-tts-title`;
  const ttsHintId = `${uid}-tts-hint`;
  const ttsProviderId = `${uid}-tts-provider`;
  const ttsModelId = `${uid}-tts-model`;
  const ttsVoiceId = `${uid}-tts-voice`;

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

      <div>
        <label htmlFor={researchProviderId} className={LABEL}>
          Búsqueda web
        </label>
        <select
          id={researchProviderId}
          value={draft.researchProvider}
          onChange={(e) => {
            const provider = RESEARCH_PROVIDERS.find((p) => p === e.target.value);
            if (provider) patchDraft({ researchProvider: provider });
          }}
          className={FIELD}
        >
          {RESEARCH_PROVIDERS.map((provider) => (
            <option key={provider} value={provider}>
              {RESEARCH_PROVIDER_LABELS[provider]}
            </option>
          ))}
        </select>
      </div>

      <p className="rounded-md border border-zinc-800 px-3 py-2 text-sm text-zinc-400 sm:col-span-2 light:border-zinc-200 light:text-zinc-600">
        Cada día, a partir de esta hora, se generan los temas que tengan marcado ese día.
      </p>

      <div
        role="group"
        aria-labelledby={ttsTitleId}
        aria-describedby={ttsHintId}
        className="grid gap-4 border-t border-zinc-800 pt-5 sm:col-span-2 sm:grid-cols-2 light:border-zinc-200"
      >
        <h3 id={ttsTitleId} className="text-sm font-semibold text-zinc-100 sm:col-span-2 light:text-zinc-900">
          Voz
        </h3>

        <div className="sm:col-span-2">
          <label htmlFor={ttsProviderId} className={LABEL}>
            Proveedor de voz
          </label>
          <select
            id={ttsProviderId}
            value={draft.ttsProvider}
            onChange={(e) => {
              const provider = TTS_PROVIDERS.find((p) => p === e.target.value);
              if (provider) {
                patchDraft({ ttsProvider: provider });
                setPreviewError(null);
              }
            }}
            className={FIELD}
          >
            {TTS_PROVIDERS.map((provider) => (
              <option key={provider} value={provider}>
                {TTS_PROVIDER_LABELS[provider]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor={ttsModelId} className={LABEL}>
            Modelo de voz
          </label>
          <select
            id={ttsModelId}
            value={draft.ttsModel}
            onChange={(e) => {
              const model = TTS_MODELS.find((m) => m === e.target.value);
              if (model) {
                patchDraft({ ttsModel: model });
                setPreviewError(null);
              }
            }}
            className={FIELD}
          >
            {TTS_MODELS.map((model) => (
              <option key={model} value={model}>
                {TTS_MODEL_LABELS[model]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor={ttsVoiceId} className={LABEL}>
            Voz
          </label>
          <select
            id={ttsVoiceId}
            value={draft.ttsVoice}
            onChange={(e) => {
              patchDraft({ ttsVoice: e.target.value });
              setPreviewError(null);
            }}
            className={FIELD}
          >
            {GEMINI_TTS_VOICES.map((voice) => (
              <option key={voice} value={voice}>
                {voice === DEFAULT_GENERATION_SETTINGS.ttsVoice ? `${voice} (predeterminada)` : voice}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <button
            type="button"
            onClick={() => void handlePreview()}
            disabled={previewing}
            className={SECONDARY}
          >
            Escuchar muestra
          </button>
          {previewing && (
            <p role="status" className="text-xs text-zinc-400 light:text-zinc-600">
              Generando muestra…
            </p>
          )}
          {previewError && (
            <p role="alert" className="text-sm text-red-400 light:text-red-600">
              {previewError}
            </p>
          )}
        </div>

        <p id={ttsHintId} className={`${HINT} sm:col-span-2`}>
          {draft.ttsProvider === 'google'
            ? 'La voz se genera directamente con tu API key de Google AI Studio (configúrala en '
            : 'La voz se genera con Gemini a través de tu cuenta de OpenRouter (configura la key en '}
          <a href="/settings" className={LINK}>
            Configuración
          </a>
          ).
        </p>
      </div>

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
