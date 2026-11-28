import { useCallback, useEffect, useId, useState } from 'react';
import type { SyntheticEvent } from 'react';
import type { ProviderErrorCategory, ProviderSettingsEntry, ProviderTestResult } from '../types/provider';
import type { BaseLanguage } from '../lib/preferences';
import { t } from '../lib/i18n';

const ENDPOINT = '/api/settings/providers';

/**
 * Descripciones por proveedor (el catálogo del servidor las envía en español) y
 * microcopy que el diccionario compartido (src/lib/i18n.ts, otro carril) aún no
 * expone. Bilingüe para no dejar Ajustes a medias.
 */
const COPY: Record<
  BaseLanguage,
  {
    apiKey: string;
    keyPlaceholderNew: string;
    keyPlaceholderEmpty: string;
    keyHint: string;
    keySaved: string;
    updatedAt: string;
    envNotice: string;
    deleteConfirm: string;
    modelSingular: string;
    modelPlural: string;
    envBadge: string;
    upcoming: string;
    aiTitle: string;
    webTitle: string;
    othersTitle: string;
    noProviders: string;
    loadError: string;
    tavilyHint: string;
    providerDescriptions: Record<string, string>;
  }
> = {
  es: {
    apiKey: 'Token de API',
    keyPlaceholderNew: 'Nuevo token para reemplazar el actual',
    keyPlaceholderEmpty: 'Pega aquí tu token',
    keyHint: 'Se guarda cifrado en el servidor y no se vuelve a mostrar.',
    keySaved: 'Token guardado:',
    updatedAt: 'actualizado el',
    envNotice: 'El servidor tiene un token en su entorno. Si guardas uno aquí, tendrá prioridad.',
    deleteConfirm: '¿Eliminar el token guardado?',
    modelSingular: 'modelo',
    modelPlural: 'modelos',
    envBadge: 'Desde variable de entorno',
    upcoming: 'Próximamente',
    aiTitle: 'Modelos de IA',
    webTitle: 'Búsqueda web',
    othersTitle: 'Otros proveedores',
    noProviders: 'No hay proveedores configurados.',
    loadError: 'No se pudo cargar la configuración de proveedores.',
    tavilyHint: 'Plan gratuito: ~1.000 créditos/mes (≈15 por sesión generada)',
    providerDescriptions: {
      'opencode-go': 'Modelo de texto del tutor, los ejercicios y la generación.',
      openrouter: 'Se usa para la voz (Gemini TTS) y, opcionalmente, como modelo de texto.',
      google:
        'API directa de Google AI Studio: modelos Gemini, voz (Gemini TTS) y búsqueda web (Google Search).',
      tavily: 'Búsqueda web de noticias para la generación',
    },
  },
  en: {
    apiKey: 'API token',
    keyPlaceholderNew: 'New token to replace the current one',
    keyPlaceholderEmpty: 'Paste your token here',
    keyHint: 'Stored encrypted on the server and never shown again.',
    keySaved: 'Stored token:',
    updatedAt: 'updated on',
    envNotice: 'The server has a token in its environment. A token saved here takes priority.',
    deleteConfirm: 'Delete the stored token?',
    modelSingular: 'model',
    modelPlural: 'models',
    envBadge: 'From environment variable',
    upcoming: 'Coming soon',
    aiTitle: 'AI models',
    webTitle: 'Web search',
    othersTitle: 'Other providers',
    noProviders: 'No providers configured.',
    loadError: 'Could not load the provider configuration.',
    tavilyHint: 'Free plan: ~1,000 credits/month (≈15 per generated session)',
    providerDescriptions: {
      'opencode-go': 'Text model for the tutor, exercises and generation.',
      openrouter: 'Used for voice (Gemini TTS) and, optionally, as a text model.',
      google:
        'Direct Google AI Studio API: Gemini models, voice (Gemini TTS) and web search (Google Search).',
      tavily: 'News web search for generation',
    },
  },
};

const FIELD =
  'min-h-11 w-full rounded-[3px] border border-[var(--bh-border-strong)] bg-[var(--bh-bg)] px-3 py-2 text-base text-[var(--bh-text)] placeholder:text-[var(--bh-muted)] focus:border-vermilion focus:outline-none focus:ring-2 focus:ring-vermilion/25 sm:min-h-0 sm:text-sm';

const BUTTON_PRIMARY =
  'inline-flex min-h-11 items-center justify-center rounded-[3px] border border-vermilion bg-vermilion px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--bh-accent-fg)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vermilion sm:min-h-0';

const BUTTON_SECONDARY =
  'inline-flex min-h-10 items-center justify-center rounded-[3px] border border-[var(--bh-border-strong)] bg-[var(--bh-surface-2)] px-3 py-2 font-mono text-[10px] font-medium uppercase tracking-[0.09em] text-[var(--bh-text)] transition hover:border-vermilion hover:text-vermilion disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vermilion sm:min-h-0';

const BUTTON_DANGER =
  'inline-flex min-h-10 items-center justify-center rounded-[3px] border border-red-500 bg-red-500 px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-[0.09em] text-white transition hover:bg-red-600 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500 sm:min-h-0';

const BUTTON_DANGER_GHOST =
  'inline-flex min-h-10 items-center justify-center rounded-[3px] border border-[var(--bh-border-strong)] px-3 py-2 font-mono text-[10px] font-medium uppercase tracking-[0.09em] text-[var(--bh-muted)] transition hover:border-red-500 hover:text-red-400 light:hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500 sm:min-h-0';

const CARD = 'rounded-[4px] border border-[var(--bh-border)] bg-[var(--bh-surface)] p-4 sm:p-5';

const SECTION_TITLE =
  'font-mono text-[10px] uppercase tracking-[0.2em] text-[var(--bh-muted)]';

interface TestOutcome {
  ok: boolean;
  text: string;
}

/** Mensaje de error del servidor (siempre JSON `{ error }`), con texto de respaldo. */
async function errorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    return typeof body.error === 'string' ? body.error : fallback;
  } catch {
    return fallback;
  }
}

function describeTest(
  result: ProviderTestResult,
  lang: BaseLanguage,
  copy: (typeof COPY)[BaseLanguage],
): TestOutcome {
  if (result.ok) {
    // Los servicios no listan modelos: su prueba correcta no trae recuento.
    if (result.models === undefined) return { ok: true, text: t(lang, 'settings.testOk') };
    const models = result.models;
    return {
      ok: true,
      text: `${t(lang, 'settings.testOk')} · ${models} ${
        models === 1 ? copy.modelSingular : copy.modelPlural
      }`,
    };
  }
  const messages: Record<ProviderErrorCategory, string> = {
    auth: t(lang, 'settings.testErrorAuth'),
    rate_limit: t(lang, 'settings.testErrorRateLimit'),
    network: t(lang, 'settings.testErrorNetwork'),
    no_models: t(lang, 'settings.testErrorUnknown'),
    unknown: t(lang, 'settings.testErrorUnknown'),
  };
  return {
    ok: false,
    text: result.error ? messages[result.error] : messages.unknown,
  };
}

function formatDate(timestamp: number, lang: BaseLanguage): string {
  return new Date(timestamp).toLocaleDateString(lang === 'en' ? 'en-US' : 'es-ES', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

interface CardProps {
  provider: ProviderSettingsEntry;
  lang: BaseLanguage;
  onChanged: () => Promise<void>;
  /** Línea de ayuda bajo la descripción (p. ej. el plan gratuito de un servicio). */
  hint?: string;
}

function ConfigurableProviderCard({ provider, lang, onChanged, hint }: CardProps) {
  const inputId = useId();
  const hintId = useId();
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testOutcome, setTestOutcome] = useState<TestOutcome | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const copy = COPY[lang];
  const status = provider.source ?? 'none';
  const hasUiKey = provider.source === 'db';
  const providerPath = `${ENDPOINT}/${encodeURIComponent(provider.id)}`;
  const description = copy.providerDescriptions[provider.id] ?? provider.description;

  async function save(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const apiKey = draft.trim();
    if (!apiKey) return;
    setSaving(true);
    setSaveError(null);
    try {
      const res = await fetch(providerPath, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey }),
      });
      if (!res.ok) {
        setSaveError(await errorMessage(res, t(lang, 'common.error')));
        return;
      }
      // El token nunca vuelve a mostrarse: el campo se vacía tras guardar.
      setDraft('');
      setTestOutcome(null);
      await onChanged();
    } catch {
      setSaveError(t(lang, 'common.error'));
    } finally {
      setSaving(false);
    }
  }

  async function test() {
    setTesting(true);
    setTestOutcome(null);
    try {
      const res = await fetch(`${providerPath}/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (!res.ok) {
        setTestOutcome({
          ok: false,
          text: await errorMessage(res, t(lang, 'common.error')),
        });
        return;
      }
      setTestOutcome(describeTest((await res.json()) as ProviderTestResult, lang, copy));
    } catch {
      setTestOutcome({ ok: false, text: t(lang, 'settings.testErrorNetwork') });
    } finally {
      setTesting(false);
    }
  }

  async function remove() {
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await fetch(providerPath, { method: 'DELETE' });
      if (!res.ok) {
        setDeleteError(await errorMessage(res, t(lang, 'common.error')));
        return;
      }
      setConfirmingDelete(false);
      setTestOutcome(null);
      await onChanged();
    } catch {
      setDeleteError(t(lang, 'common.error'));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <section aria-labelledby={`${inputId}-title`} className={CARD}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3
          id={`${inputId}-title`}
          className="flex min-w-0 items-center gap-2 font-display text-lg font-semibold tracking-tight text-[var(--bh-text)]"
        >
          <span className={provider.hasKey ? 'bh-led-green' : 'bh-led opacity-25'} aria-hidden="true" />
          <span className="truncate">{provider.name}</span>
        </h3>
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <span className="bh-tag">AES-256-GCM</span>
          <span
            className={
              provider.hasKey
                ? 'rounded-[2px] border border-emerald-500/50 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.12em] text-emerald-400 light:text-emerald-700'
                : 'rounded-[2px] border border-amber-500/50 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.12em] text-amber-500 light:text-amber-700'
            }
          >
            {provider.hasKey ? t(lang, 'settings.active') : t(lang, 'settings.missing')}
          </span>
          {status === 'env' && (
            <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-[var(--bh-muted)]">
              {copy.envBadge}
            </span>
          )}
        </div>
      </header>

      {description && <p className="mt-1 text-sm text-[var(--bh-muted)]">{description}</p>}
      {hint && <p className="mt-1 text-xs text-[var(--bh-muted)]">{hint}</p>}

      {hasUiKey && provider.keyHint && (
        <p className="mt-3 font-mono text-[11px] text-[var(--bh-muted)]">
          {copy.keySaved}{' '}
          <span className="text-[var(--bh-text)]">{provider.keyHint}</span>
          {provider.updatedAt !== null && (
            <span>
              {' '}
              · {copy.updatedAt} {formatDate(provider.updatedAt, lang)}
            </span>
          )}
        </p>
      )}
      {status === 'env' && <p className="mt-2 text-sm text-[var(--bh-muted)]">{copy.envNotice}</p>}

      <form onSubmit={save} className="mt-4 space-y-2">
        <label htmlFor={inputId} className={SECTION_TITLE}>
          {copy.apiKey}
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            id={inputId}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={hasUiKey ? copy.keyPlaceholderNew : copy.keyPlaceholderEmpty}
            aria-describedby={hintId}
            className={FIELD}
          />
          <button type="submit" disabled={saving || draft.trim() === ''} className={BUTTON_PRIMARY}>
            {saving ? t(lang, 'settings.saving') : t(lang, 'settings.saveKey')}
          </button>
        </div>
        <p id={hintId} className="text-xs text-[var(--bh-muted)]">
          {copy.keyHint}
        </p>
        {saveError && (
          <p role="alert" className="text-sm text-red-400 light:text-red-700">
            {saveError}
          </p>
        )}
      </form>

      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--bh-border)] pt-4">
        <button
          type="button"
          onClick={test}
          disabled={testing || !provider.hasKey}
          title={provider.hasKey ? undefined : t(lang, 'settings.missing')}
          className={BUTTON_SECONDARY}
        >
          {testing ? t(lang, 'settings.testing') : t(lang, 'settings.testConnection')}
        </button>
        {testOutcome && (
          <p
            role="status"
            className={
              testOutcome.ok
                ? 'font-mono text-[10px] uppercase tracking-[0.08em] text-emerald-400 light:text-emerald-700'
                : 'font-mono text-[10px] uppercase tracking-[0.08em] text-red-400 light:text-red-700'
            }
          >
            {testOutcome.text}
          </p>
        )}

        {hasUiKey && !confirmingDelete && (
          <button
            type="button"
            onClick={() => {
              setDeleteError(null);
              setConfirmingDelete(true);
            }}
            className={`ml-auto ${BUTTON_DANGER_GHOST}`}
          >
            {t(lang, 'settings.deleteKey')}
          </button>
        )}
        {hasUiKey && confirmingDelete && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--bh-text)]">
              {copy.deleteConfirm}
            </span>
            <button type="button" onClick={remove} disabled={deleting} className={BUTTON_DANGER}>
              {t(lang, 'settings.deleteKey')}
            </button>
            <button
              type="button"
              onClick={() => setConfirmingDelete(false)}
              disabled={deleting}
              className={BUTTON_SECONDARY}
            >
              {t(lang, 'common.cancel')}
            </button>
          </div>
        )}
      </div>
      {deleteError && (
        <p role="alert" className="mt-2 text-sm text-red-400 light:text-red-700">
          {deleteError}
        </p>
      )}
    </section>
  );
}

function UpcomingProviderCard({
  provider,
  lang,
}: {
  provider: ProviderSettingsEntry;
  lang: BaseLanguage;
}) {
  const copy = COPY[lang];
  return (
    <section
      aria-labelledby={`upcoming-${provider.id}`}
      className="rounded-[4px] border border-[var(--bh-border)] px-4 py-3 opacity-60"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h4
          id={`upcoming-${provider.id}`}
          className="font-display text-base font-semibold tracking-tight text-[var(--bh-text)]"
        >
          {provider.name}
        </h4>
        <div className="flex flex-wrap gap-1.5">
          {provider.source === 'env' && (
            <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-[var(--bh-muted)]">
              {copy.envBadge}
            </span>
          )}
          <span className="bh-tag">{copy.upcoming}</span>
        </div>
      </header>
    </section>
  );
}

export function SettingsProviders({ lang = 'es' }: { lang?: BaseLanguage }) {
  const [providers, setProviders] = useState<ProviderSettingsEntry[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const copy = COPY[lang];

  const load = useCallback(async () => {
    try {
      const res = await fetch(ENDPOINT);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { providers: ProviderSettingsEntry[] };
      setProviders(body.providers);
      setLoadError(null);
    } catch {
      setLoadError(copy.loadError);
    }
  }, [copy.loadError]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loadError) {
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-red-400 light:text-red-700">
          {loadError}
        </p>
        <button type="button" onClick={() => void load()} className={BUTTON_SECONDARY}>
          {t(lang, 'common.retry')}
        </button>
      </div>
    );
  }

  if (!providers) {
    return (
      <p role="status" className="text-sm text-[var(--bh-muted)]">
        {t(lang, 'common.loading')}
      </p>
    );
  }

  const aiProviders = providers.filter((provider) => provider.kind === 'provider');
  const configurable = aiProviders.filter((provider) => provider.configurable);
  const upcoming = aiProviders.filter((provider) => !provider.configurable);
  const services = providers.filter((provider) => provider.kind === 'service');

  return (
    <div className="space-y-10">
      <section className="rounded-[4px] border border-[var(--bh-border)] border-l-2 border-l-vermilion bg-[var(--bh-surface-2)] px-4 py-3">
        <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-vermilion">BYOK</p>
        <p className="mt-1 max-w-2xl text-sm text-[var(--bh-text)]">
          {t(lang, 'settings.byokNotice')}
        </p>
      </section>

      {providers.length === 0 && (
        <p className="rounded-[4px] border border-dashed border-[var(--bh-border)] px-4 py-8 text-center text-sm text-[var(--bh-muted)]">
          {copy.noProviders}
        </p>
      )}

      {aiProviders.length > 0 && (
        <section aria-labelledby="settings-ai-title" className="space-y-4">
          <div className="border-b border-[var(--bh-border)] pb-2">
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-vermilion">01</p>
            <h2
              id="settings-ai-title"
              className="mt-1 font-display text-xl font-semibold tracking-tight text-[var(--bh-text)]"
            >
              {t(lang, 'settings.providersTitle')}
            </h2>
            <p className="mt-1 text-xs text-[var(--bh-muted)]">
              {t(lang, 'settings.providersSubtitle')}
            </p>
          </div>

          {configurable.length > 0 && (
            <div className="grid gap-4">
              {configurable.map((provider) => (
                <ConfigurableProviderCard
                  key={provider.id}
                  provider={provider}
                  lang={lang}
                  onChanged={load}
                />
              ))}
            </div>
          )}

          {upcoming.length > 0 && (
            <div className="space-y-3">
              <h3 className={SECTION_TITLE}>{copy.othersTitle}</h3>
              <div className="grid gap-2">
                {upcoming.map((provider) => (
                  <UpcomingProviderCard key={provider.id} provider={provider} lang={lang} />
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {services.length > 0 && (
        <section aria-labelledby="settings-search-title" className="space-y-4">
          <div className="border-b border-[var(--bh-border)] pb-2">
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-vermilion">02</p>
            <h2
              id="settings-search-title"
              className="mt-1 font-display text-xl font-semibold tracking-tight text-[var(--bh-text)]"
            >
              {copy.webTitle}
            </h2>
          </div>
          <div className="grid gap-4">
            {services.map((service) => (
              <ConfigurableProviderCard
                key={service.id}
                provider={service}
                lang={lang}
                onChanged={load}
                hint={service.id === 'tavily' ? copy.tavilyHint : undefined}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
