import { useCallback, useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';
import type { BaseLanguage } from '../../lib/preferences';
import { t } from '../../lib/i18n';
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
const TIMEZONES = ['Europe/Berlin', 'Europe/Madrid', 'America/Bogota', 'America/Mexico_City', 'UTC'];
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Options and microcopy that the shared dictionary (src/lib/i18n.ts, another
 * workstream) does not expose yet; bilingual so the panel is not left half-done.
 */
const COPY: Record<
  BaseLanguage,
  {
    researchProviders: Record<ResearchProvider, string>;
    ttsProviders: Record<TtsProvider, string>;
    ttsModels: Record<TtsModel, string>;
    runAtError: string;
    timezoneError: string;
    modelHint: string;
    scheduleHint: string;
    unsaved: string;
    saveErrorPrefix: string;
    loadErrorPrefix: string;
    previewErrorPrefix: string;
    previewFailed: string;
    defaultVoice: string;
    voiceHintGoogle: string;
    voiceHintOpenRouter: string;
  }
> = {
  es: {
    researchProviders: {
      auto: 'Automático (Google Search si hay key; si no, Tavily / RSS)',
      google: 'Google Search + URL Context (Gemini directo)',
      standard: 'Estándar (Tavily → SearXNG → Bing / Google News RSS)',
    },
    ttsProviders: {
      openrouter: 'OpenRouter',
      google: 'Google AI (directo · usa tus créditos Gemini)',
    },
    ttsModels: {
      'google/gemini-3.8-flash-lite-tts': 'Gemini Flash Lite (recomendado · ~2 USD/mes)',
      'google/gemini-3.8-flash-tts': 'Gemini Flash (algo más natural · ~3 USD/mes)',
    },
    runAtError: 'Indica una hora válida (HH:MM).',
    timezoneError: 'Zona horaria no válida. Usa un nombre IANA, p. ej. Europe/Berlin.',
    modelHint: 'Proveedor y modelo para investigar, redactar y traducir.',
    scheduleHint: 'Cada día, a partir de esta hora, se generan los temas que tengan marcado ese día.',
    unsaved: 'Cambios sin guardar',
    saveErrorPrefix: 'No se pudieron guardar los ajustes',
    loadErrorPrefix: 'No se pudieron cargar los ajustes',
    previewErrorPrefix: 'No se pudo generar la muestra',
    previewFailed: 'el navegador no pudo reproducir el audio',
    defaultVoice: 'predeterminada',
    voiceHintGoogle:
      'La voz se genera directamente con tu API key de Google AI Studio (configúrala en',
    voiceHintOpenRouter:
      'La voz se genera con Gemini a través de tu cuenta de OpenRouter (configura la key en',
  },
  en: {
    researchProviders: {
      auto: 'Automatic (Google Search if a key exists; otherwise Tavily / RSS)',
      google: 'Google Search + URL Context (direct Gemini)',
      standard: 'Standard (Tavily → SearXNG → Bing / Google News RSS)',
    },
    ttsProviders: {
      openrouter: 'OpenRouter',
      google: 'Google AI (direct · uses your Gemini credits)',
    },
    ttsModels: {
      'google/gemini-3.8-flash-lite-tts': 'Gemini Flash Lite (recommended · ~2 USD/month)',
      'google/gemini-3.8-flash-tts': 'Gemini Flash (a little more natural · ~3 USD/month)',
    },
    runAtError: 'Type a valid time (HH:MM).',
    timezoneError: 'Invalid time zone. Use an IANA name, e.g. Europe/Berlin.',
    modelHint: 'Provider and model used to research, write and translate.',
    scheduleHint: 'Each day, from this time on, topics marked for that day are generated.',
    unsaved: 'Unsaved changes',
    saveErrorPrefix: 'Could not save the settings',
    loadErrorPrefix: 'Could not load the settings',
    previewErrorPrefix: 'Could not generate the sample',
    previewFailed: 'the browser could not play the audio',
    defaultVoice: 'default',
    voiceHintGoogle: 'Voice is generated directly with your Google AI Studio API key (set it in',
    voiceHintOpenRouter: 'Voice is generated with Gemini through your OpenRouter account (set the key in',
  },
};

const FIELD =
  'min-h-11 w-full rounded-[3px] border border-[var(--bh-border-strong)] bg-[var(--bh-bg)] px-3 py-2 text-base text-[var(--bh-text)] placeholder:text-[var(--bh-muted)] focus:border-vermilion focus:outline-none focus:ring-2 focus:ring-vermilion/25 sm:min-h-0 sm:text-sm';
const LABEL = 'mb-1 block font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--bh-muted)]';
const HINT = 'mt-1 text-xs text-[var(--bh-muted)]';
const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vermilion';
const PRIMARY = `bh-btn-primary min-h-11 w-full sm:min-h-0 sm:w-auto ${FOCUS}`;
const GHOST = `inline-flex min-h-10 items-center justify-center rounded-[3px] border border-[var(--bh-border-strong)] bg-[var(--bh-surface-2)] px-3 py-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.09em] text-[var(--bh-text)] transition hover:border-vermilion hover:text-vermilion sm:min-h-0 ${FOCUS}`;
const SECONDARY = `bh-btn-outline min-h-10 sm:min-h-0 ${FOCUS}`;
const LINK = `font-medium text-vermilion underline underline-offset-2 transition hover:brightness-110 ${FOCUS}`;

interface FieldErrors {
  runAt?: string;
  timezone?: string;
}

/** Checks that the browser recognizes the zone as IANA. */
function isValidTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function validate(settings: GenerationSettings, copy: (typeof COPY)[BaseLanguage]): FieldErrors {
  const errors: FieldErrors = {};
  if (!TIME_PATTERN.test(settings.runAt)) {
    errors.runAt = copy.runAtError;
  }
  if (!settings.timezone || !isValidTimeZone(settings.timezone)) {
    errors.timezone = copy.timezoneError;
  }
  return errors;
}

interface Props {
  /** Base language of the UI; defaults to Spanish. */
  lang?: BaseLanguage;
}

export function GenerationSettingsForm({ lang = 'es' }: Props) {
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

  const copy = COPY[lang];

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

  // ModelSelector also calls onSelect when it validates the saved model; that counts as a change.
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
    const errors = validate(next, copy);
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
      setStatus({ tone: 'ok', text: t(lang, 'generation.saved') });
    } catch (err) {
      setStatus({
        tone: 'error',
        text: `${copy.saveErrorPrefix}: ${errorMessage(err)}`,
      });
    } finally {
      setSaving(false);
    }
  };

  // Stops the current sample and releases its object URL.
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

  // The <audio> is created and started INSIDE the click, pointing at the endpoint's GET (not at a
  // blob: URL after a fetch). That lets iOS Safari play it (it requires play() within the gesture) and
  // the production CSP accepts it (media-src 'self' does not allow blob:).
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
      // The <audio> element does not expose the reason, so the details are requested from the same endpoint
      // (already cached if the audio exists; otherwise it returns the JSON error without charging again).
      const detail = await previewVoice({
        provider: draft.ttsProvider,
        model: draft.ttsModel,
        voice: draft.ttsVoice,
      })
        .then(() => copy.previewFailed)
        .catch((err) => errorMessage(err));
      if (mountedRef.current) setPreviewError(`${copy.previewErrorPrefix}: ${detail}`);
    });
    audio.play().catch(() => {
      // The real failure arrives via the 'error' event; here we only avoid an unhandled rejection.
    });
  };

  if (draft === null) {
    return loadError ? (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-red-500/50 bg-red-500/10 px-3 py-2 text-sm text-red-400 light:text-red-700"
      >
        <span className="min-w-0 break-words">
          {copy.loadErrorPrefix}: {loadError}
        </span>
        <button type="button" onClick={() => void loadSettings()} className={GHOST}>
          {t(lang, 'common.retry')}
        </button>
      </div>
    ) : (
      <p role="status" className="py-10 text-center text-sm text-[var(--bh-muted)]">
        {t(lang, 'common.loading')}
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
      className="bh-card grid gap-5 p-4 sm:grid-cols-2 sm:p-5"
    >
      <div role="group" aria-labelledby={modelLabelId} className="sm:col-span-2">
        <span id={modelLabelId} className={LABEL}>
          {t(lang, 'generation.model')}
        </span>
        <ModelSelector
          lang={lang}
          align="left"
          activeProvider={draft.providerId}
          activeModel={draft.modelId}
          onSelect={handleModel}
        />
        <p className={HINT}>{copy.modelHint}</p>
      </div>

      <div>
        <label htmlFor={runAtId} className={LABEL}>
          {t(lang, 'generation.runAt')}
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
          <p id={runAtErrorId} className="mt-1 text-xs text-red-400 light:text-red-700">
            {fieldErrors.runAt}
          </p>
        )}
      </div>

      <div>
        <label htmlFor={timezoneId} className={LABEL}>
          {t(lang, 'generation.timezone')}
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
          <p id={timezoneErrorId} className="mt-1 text-xs text-red-400 light:text-red-700">
            {fieldErrors.timezone}
          </p>
        )}
      </div>

      <div>
        <label htmlFor={levelId} className={LABEL}>
          {t(lang, 'generation.level')}
        </label>
        <select
          id={levelId}
          value={draft.level}
          onChange={(e) => {
            const level = LEVELS.find((candidate) => candidate === e.target.value);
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
          {t(lang, 'generation.researchProvider')}
        </label>
        <select
          id={researchProviderId}
          value={draft.researchProvider}
          onChange={(e) => {
            const provider = RESEARCH_PROVIDERS.find((candidate) => candidate === e.target.value);
            if (provider) patchDraft({ researchProvider: provider });
          }}
          className={FIELD}
        >
          {RESEARCH_PROVIDERS.map((provider) => (
            <option key={provider} value={provider}>
              {copy.researchProviders[provider]}
            </option>
          ))}
        </select>
      </div>

      <p className="rounded-[3px] border border-[var(--bh-border)] bg-[var(--bh-surface-2)] px-3 py-2 text-xs text-[var(--bh-muted)] sm:col-span-2">
        {copy.scheduleHint}
      </p>

      <div
        role="group"
        aria-labelledby={ttsTitleId}
        aria-describedby={ttsHintId}
        className="grid gap-4 border-t border-[var(--bh-border)] pt-5 sm:col-span-2 sm:grid-cols-2"
      >
        <h3
          id={ttsTitleId}
          className="font-mono text-[10px] uppercase tracking-[0.18em] text-vermilion sm:col-span-2"
        >
          {t(lang, 'generation.ttsVoice')}
        </h3>

        <div className="sm:col-span-2">
          <label htmlFor={ttsProviderId} className={LABEL}>
            {t(lang, 'generation.ttsProvider')}
          </label>
          <select
            id={ttsProviderId}
            value={draft.ttsProvider}
            onChange={(e) => {
              const provider = TTS_PROVIDERS.find((candidate) => candidate === e.target.value);
              if (provider) {
                patchDraft({ ttsProvider: provider });
                setPreviewError(null);
              }
            }}
            className={FIELD}
          >
            {TTS_PROVIDERS.map((provider) => (
              <option key={provider} value={provider}>
                {copy.ttsProviders[provider]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor={ttsModelId} className={LABEL}>
            {t(lang, 'generation.ttsModel')}
          </label>
          <select
            id={ttsModelId}
            value={draft.ttsModel}
            onChange={(e) => {
              const model = TTS_MODELS.find((candidate) => candidate === e.target.value);
              if (model) {
                patchDraft({ ttsModel: model });
                setPreviewError(null);
              }
            }}
            className={FIELD}
          >
            {TTS_MODELS.map((model) => (
              <option key={model} value={model}>
                {copy.ttsModels[model]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor={ttsVoiceId} className={LABEL}>
            {t(lang, 'generation.ttsVoice')}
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
                {voice === DEFAULT_GENERATION_SETTINGS.ttsVoice
                  ? `${voice} · ${copy.defaultVoice}`
                  : voice}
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
            <span aria-hidden="true">▶</span>
            {t(lang, 'generation.voicePreview')}
          </button>
          {previewing && (
            <p role="status" className="font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--bh-muted)]">
              {t(lang, 'generation.previewing')}
            </p>
          )}
          {previewError && (
            <p role="alert" className="text-sm text-red-400 light:text-red-700">
              {previewError}
            </p>
          )}
        </div>

        <p id={ttsHintId} className={`${HINT} sm:col-span-2`}>
          {draft.ttsProvider === 'google' ? copy.voiceHintGoogle : copy.voiceHintOpenRouter}{' '}
          <a href="/settings" className={LINK}>
            {t(lang, 'settings.title')}
          </a>
          ).
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-[var(--bh-border)] pt-5 sm:col-span-2">
        <button type="submit" disabled={!dirty || saving} className={PRIMARY}>
          {saving ? t(lang, 'settings.saving') : t(lang, 'generation.saveSettings')}
        </button>
        {dirty && !status && (
          <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-amber-500 light:text-amber-700">
            {copy.unsaved}
          </p>
        )}
        {status && (
          <p
            role={status.tone === 'error' ? 'alert' : 'status'}
            className={
              status.tone === 'error'
                ? 'text-sm text-red-400 light:text-red-700'
                : 'text-sm text-emerald-400 light:text-emerald-700'
            }
          >
            {status.text}
          </p>
        )}
      </div>
    </form>
  );
}
