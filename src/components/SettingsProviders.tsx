import { useCallback, useEffect, useId, useState } from 'react';
import type { SyntheticEvent } from 'react';
import type { ProviderErrorCategory, ProviderSettingsEntry, ProviderTestResult } from '../types/provider';

const ENDPOINT = '/api/settings/providers';

const FIELD_CLASS =
  'w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none light:border-zinc-300 light:bg-white light:text-zinc-900 light:placeholder:text-zinc-400';

const BUTTON_PRIMARY =
  'rounded-md bg-indigo-500 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-400 disabled:cursor-not-allowed disabled:opacity-50';

const BUTTON_SECONDARY =
  'rounded-md border border-zinc-700 px-3 py-2 text-sm text-zinc-300 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50 light:border-zinc-300 light:text-zinc-700 light:hover:bg-zinc-100';

const BUTTON_DANGER =
  'rounded-md bg-red-600 px-3 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50';

const CARD_CLASS =
  'rounded-xl border border-zinc-800 bg-zinc-900 p-4 light:border-zinc-200 light:bg-white';

const BADGE_BASE = 'rounded-full px-2 py-0.5 text-xs font-medium';

const SECTION_TITLE_CLASS = 'text-sm font-medium uppercase tracking-wide text-zinc-500 light:text-zinc-600';

/** Ayuda de cada servicio, bajo su descripción. */
const SERVICE_HINTS: Readonly<Partial<Record<string, string>>> = {
  tavily: 'Plan gratuito: ~1.000 créditos/mes (≈15 por sesión generada)',
};

const STATUS_BADGE = {
  db: {
    label: 'Configurado (UI)',
    className: 'bg-emerald-900/40 text-emerald-300 light:bg-emerald-100 light:text-emerald-700',
  },
  env: {
    label: 'Desde variable de entorno',
    className: 'bg-indigo-900/40 text-indigo-300 light:bg-indigo-100 light:text-indigo-700',
  },
  none: {
    label: 'Sin configurar',
    className: 'bg-amber-900/40 text-amber-300 light:bg-amber-100 light:text-amber-700',
  },
} as const;

const ERROR_MESSAGES: Record<ProviderErrorCategory, string> = {
  auth: 'Token inválido o caducado',
  rate_limit: 'Límite de uso alcanzado; inténtalo más tarde',
  network: 'Sin conexión',
  no_models: 'El proveedor no devolvió modelos',
  unknown: 'Error inesperado del proveedor',
};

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

function describeTest(result: ProviderTestResult): TestOutcome {
  if (result.ok) {
    // Los servicios no listan modelos: su prueba correcta no trae recuento.
    if (result.models === undefined) return { ok: true, text: 'Conexión correcta' };
    const models = result.models;
    return {
      ok: true,
      text: `Conexión correcta · ${models} ${models === 1 ? 'modelo' : 'modelos'}`,
    };
  }
  return {
    ok: false,
    text: result.error ? ERROR_MESSAGES[result.error] : ERROR_MESSAGES.unknown,
  };
}

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString('es-ES', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

interface CardProps {
  provider: ProviderSettingsEntry;
  onChanged: () => Promise<void>;
  /** Línea de ayuda bajo la descripción (p. ej. el plan gratuito de un servicio). */
  hint?: string;
}

function ConfigurableProviderCard({ provider, onChanged, hint }: CardProps) {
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

  const status = provider.source ?? 'none';
  const hasUiKey = provider.source === 'db';
  const providerPath = `${ENDPOINT}/${encodeURIComponent(provider.id)}`;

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
        setSaveError(await errorMessage(res, 'No se pudo guardar el token.'));
        return;
      }
      // El token nunca vuelve a mostrarse: el campo se vacía tras guardar.
      setDraft('');
      setTestOutcome(null);
      await onChanged();
    } catch {
      setSaveError('No se pudo contactar con el servidor.');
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
        setTestOutcome({ ok: false, text: await errorMessage(res, 'No se pudo probar la conexión.') });
        return;
      }
      setTestOutcome(describeTest((await res.json()) as ProviderTestResult));
    } catch {
      setTestOutcome({ ok: false, text: 'Sin conexión' });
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
        setDeleteError(await errorMessage(res, 'No se pudo eliminar el token.'));
        return;
      }
      setConfirmingDelete(false);
      setTestOutcome(null);
      await onChanged();
    } catch {
      setDeleteError('No se pudo contactar con el servidor.');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <section aria-labelledby={`${inputId}-title`} className={CARD_CLASS}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`${inputId}-title`} className="text-lg font-semibold">
          {provider.name}
        </h3>
        <span className={`${BADGE_BASE} ${STATUS_BADGE[status].className}`}>{STATUS_BADGE[status].label}</span>
      </header>
      {provider.description && (
        <p className="mt-1 text-sm text-zinc-400 light:text-zinc-600">{provider.description}</p>
      )}
      {hint && <p className="mt-1 text-xs text-zinc-500">{hint}</p>}

      {hasUiKey && provider.keyHint && (
        <p className="mt-2 text-sm text-zinc-400 light:text-zinc-600">
          Token guardado: <span className="font-mono text-zinc-200 light:text-zinc-800">{provider.keyHint}</span>
          {provider.updatedAt !== null && <> · actualizado el {formatDate(provider.updatedAt)}</>}
        </p>
      )}
      {status === 'env' && (
        <p className="mt-2 text-sm text-zinc-400 light:text-zinc-600">
          El servidor tiene un token en su entorno. Si guardas uno aquí, tendrá prioridad.
        </p>
      )}

      <form onSubmit={save} className="mt-4 space-y-2">
        <label htmlFor={inputId} className="block text-sm font-medium text-zinc-300 light:text-zinc-700">
          Token de API
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            id={inputId}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={hasUiKey ? 'Nuevo token para reemplazar el actual' : 'Pega aquí tu token'}
            aria-describedby={hintId}
            className={FIELD_CLASS}
          />
          <button type="submit" disabled={saving || draft.trim() === ''} className={BUTTON_PRIMARY}>
            {saving ? 'Guardando…' : hasUiKey ? 'Reemplazar' : 'Guardar'}
          </button>
        </div>
        <p id={hintId} className="text-xs text-zinc-500">
          Se guarda cifrado en el servidor y no se vuelve a mostrar.
        </p>
        {saveError && (
          <p role="alert" className="text-sm text-red-300 light:text-red-700">
            {saveError}
          </p>
        )}
      </form>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={test}
          disabled={testing || !provider.hasKey}
          title={provider.hasKey ? undefined : 'Guarda un token para probar la conexión'}
          className={BUTTON_SECONDARY}
        >
          {testing ? 'Probando…' : 'Probar conexión'}
        </button>
        {testOutcome && (
          <p
            role="status"
            className={`text-sm ${testOutcome.ok ? 'text-emerald-300 light:text-emerald-700' : 'text-red-300 light:text-red-700'}`}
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
            className="ml-auto rounded-md border border-zinc-700 px-3 py-2 text-sm text-zinc-400 hover:border-red-600 hover:text-red-400 light:border-zinc-300 light:text-zinc-500 light:hover:border-red-500 light:hover:text-red-600"
          >
            Eliminar
          </button>
        )}
        {hasUiKey && confirmingDelete && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="text-sm text-zinc-300 light:text-zinc-700">¿Eliminar el token guardado?</span>
            <button type="button" onClick={remove} disabled={deleting} className={BUTTON_DANGER}>
              {deleting ? 'Eliminando…' : 'Sí, eliminar'}
            </button>
            <button
              type="button"
              onClick={() => setConfirmingDelete(false)}
              disabled={deleting}
              className={BUTTON_SECONDARY}
            >
              Cancelar
            </button>
          </div>
        )}
      </div>
      {deleteError && (
        <p role="alert" className="mt-2 text-sm text-red-300 light:text-red-700">
          {deleteError}
        </p>
      )}
    </section>
  );
}

function UpcomingProviderCard({ provider }: { provider: ProviderSettingsEntry }) {
  return (
    <section aria-labelledby={`upcoming-${provider.id}`} className="rounded-xl border border-zinc-800 p-4 opacity-60 light:border-zinc-200">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h4 id={`upcoming-${provider.id}`} className="text-base font-semibold text-zinc-300 light:text-zinc-700">
          {provider.name}
        </h4>
        <div className="flex flex-wrap gap-2">
          {provider.source === 'env' && (
            <span className={`${BADGE_BASE} ${STATUS_BADGE.env.className}`}>{STATUS_BADGE.env.label}</span>
          )}
          <span className={`${BADGE_BASE} bg-zinc-800 text-zinc-400 light:bg-zinc-200 light:text-zinc-600`}>
            Próximamente
          </span>
        </div>
      </header>
    </section>
  );
}

export function SettingsProviders() {
  const [providers, setProviders] = useState<ProviderSettingsEntry[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(ENDPOINT);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { providers: ProviderSettingsEntry[] };
      setProviders(body.providers);
      setLoadError(null);
    } catch {
      setLoadError('No se pudo cargar la configuración de proveedores.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loadError) {
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-red-300 light:text-red-700">
          {loadError}
        </p>
        <button type="button" onClick={() => void load()} className={BUTTON_SECONDARY}>
          Reintentar
        </button>
      </div>
    );
  }

  if (!providers) {
    return (
      <p role="status" className="text-sm text-zinc-400 light:text-zinc-600">
        Cargando proveedores…
      </p>
    );
  }

  const aiProviders = providers.filter((p) => p.kind === 'provider');
  const configurable = aiProviders.filter((p) => p.configurable);
  const upcoming = aiProviders.filter((p) => !p.configurable);
  const services = providers.filter((p) => p.kind === 'service');

  return (
    <div className="space-y-8">
      <p className="text-sm text-zinc-400 light:text-zinc-600">
        Los tokens se guardan cifrados en el servidor. Un token guardado aquí tiene prioridad sobre la variable de
        entorno correspondiente.
      </p>

      {providers.length === 0 && (
        <p className="rounded-xl border border-zinc-800 px-4 py-8 text-center text-sm text-zinc-500 light:border-zinc-200">
          No hay proveedores configurados.
        </p>
      )}

      {aiProviders.length > 0 && (
        <section aria-labelledby="settings-ai-title" className="space-y-4">
          <h2 id="settings-ai-title" className={SECTION_TITLE_CLASS}>
            Modelos de IA
          </h2>
          {configurable.length > 0 && (
            <div className="grid gap-4">
              {configurable.map((provider) => (
                <ConfigurableProviderCard key={provider.id} provider={provider} onChanged={load} />
              ))}
            </div>
          )}
          {upcoming.length > 0 && (
            <div className="space-y-3">
              <h3 className={SECTION_TITLE_CLASS}>Otros proveedores</h3>
              <div className="grid gap-3">
                {upcoming.map((provider) => (
                  <UpcomingProviderCard key={provider.id} provider={provider} />
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {services.length > 0 && (
        <section aria-labelledby="settings-search-title" className="space-y-4">
          <h2 id="settings-search-title" className={SECTION_TITLE_CLASS}>
            Búsqueda web
          </h2>
          <div className="grid gap-4">
            {services.map((service) => (
              <ConfigurableProviderCard
                key={service.id}
                provider={service}
                onChanged={load}
                hint={SERVICE_HINTS[service.id]}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
