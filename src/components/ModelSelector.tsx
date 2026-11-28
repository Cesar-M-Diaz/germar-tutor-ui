import { useState, useEffect, useRef } from 'react';
import { t } from '../lib/i18n';
import type { BaseLanguage } from '../lib/preferences';
import { REASONING_EFFORTS, type ReasoningEffort } from '../types/provider';

interface AvailableProvider {
  id: string;
  name: string;
}

interface ModelInfo {
  id: string;
  name?: string;
}

interface Props {
  activeProvider: string;
  activeModel: string;
  onSelect: (providerId: string, modelId: string) => void;
  /** Idioma base: los textos del desplegable. */
  lang?: BaseLanguage;
  /** Alineación del panel desplegable (útil cuando el control vive en el borde izquierdo). */
  align?: 'left' | 'right';
  /** Esfuerzo de razonamiento activo; si se pasa el handler, se pintan las píldoras. */
  reasoningEffort?: ReasoningEffort | null;
  onReasoningEffortChange?: (v: ReasoningEffort | null) => void;
}

/** Etiquetas cortas (mono) del esfuerzo de razonamiento: AUTO deja decidir al proveedor. */
const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  low: 'LOW',
  medium: 'MED',
  high: 'HIGH',
};

const PILL =
  'px-1.5 py-1 font-mono text-[9px] font-semibold uppercase tracking-[0.08em] transition-colors';

export function ModelSelector({
  activeProvider,
  activeModel,
  onSelect,
  lang = 'es',
  align = 'right',
  reasoningEffort = null,
  onReasoningEffortChange,
}: Props) {
  const [open, setOpen] = useState(false);
  const [providers, setProviders] = useState<AvailableProvider[]>([]);
  const [models, setModels] = useState<Record<string, ModelInfo[]>>({});
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [manualMode, setManualMode] = useState(false);
  const [manualModelId, setManualModelId] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const hasAdjustedRef = useRef(false);
  const loadedRef = useRef<Set<string>>(new Set());

  /** Carga los modelos de los providers dados (una sola vez por provider). */
  const fetchModels = (ids: string[]) => {
    const missing = ids.filter((id) => !loadedRef.current.has(id));
    if (missing.length === 0) return;
    setLoading(true);
    Promise.all(
      missing.map((id) =>
        fetch(`/api/providers/${id}/models`)
          .then((r) => r.json())
          .then((data) => {
            loadedRef.current.add(id);
            return [id, data.models ?? []] as [string, ModelInfo[]];
          })
          .catch(() => {
            loadedRef.current.add(id);
            return [id, []] as [string, ModelInfo[]];
          }),
      ),
    ).then((results) => {
      setModels((prev) => {
        const next = { ...prev };
        for (const [id, list] of results) {
          next[id] = list;
        }
        return next;
      });
      setLoading(false);
    });
  };

  // Eager: solo el proveedor activo (valida el modelo persistido sin disparar
  // requests a providers inalcanzables desde este entorno, p. ej. LM Studio).
  useEffect(() => {
    if (activeProvider) fetchModels([activeProvider]);
  }, [activeProvider]);

  // Lazy: el resto de providers se cargan al abrir el dropdown.
  useEffect(() => {
    if (open) fetchModels(providers.map((p) => p.id));
  }, [open, providers]);

  useEffect(() => {
    fetch('/api/providers')
      .then((r) => r.json())
      .then((data) => setProviders(data.providers ?? []))
      .catch(() => setProviders([]));
  }, []);

  useEffect(() => {
    if (loading || hasAdjustedRef.current) return;
    const currentModels = models[activeProvider] ?? [];
    const isValid = currentModels.some((m) => m.id === activeModel);
    if (isValid) {
      hasAdjustedRef.current = true;
      return;
    }
    for (const p of providers) {
      const list = models[p.id] ?? [];
      if (list.length > 0) {
        onSelect(p.id, list[0].id);
        hasAdjustedRef.current = true;
        return;
      }
    }
  }, [loading, models, activeProvider, activeModel, providers, onSelect]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const filteredProviders = providers.filter((p) => {
    if (!search) return true;
    const providerMatch = p.name.toLowerCase().includes(search.toLowerCase());
    const modelMatch = (models[p.id] ?? []).some((m) =>
      m.id.toLowerCase().includes(search.toLowerCase()),
    );
    return providerMatch || modelMatch;
  });

  const handleManualSubmit = () => {
    if (manualModelId.trim()) {
      onSelect(activeProvider, manualModelId.trim());
      setManualMode(false);
      setManualModelId('');
      setOpen(false);
    }
  };

  return (
    <div ref={ref} className="relative flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex h-10 w-[180px] max-w-full items-center justify-between gap-1 rounded-[3px] border border-[var(--bh-border-strong)] bg-[var(--bh-surface-2)] px-2.5 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--bh-text)] transition-colors hover:border-[var(--bh-accent)] sm:h-8 sm:w-[190px] sm:px-2"
      >
        <span className="truncate">{activeModel || t(lang, 'generation.model')}</span>
        <span aria-hidden="true" className="shrink-0 text-[var(--bh-muted)]">
          ▾
        </span>
      </button>

      {onReasoningEffortChange && (
        <div
          role="group"
          aria-label="reasoning"
          className="hidden shrink-0 overflow-hidden rounded-[3px] border border-[var(--bh-border-strong)] sm:flex"
        >
          <button
            type="button"
            onClick={() => onReasoningEffortChange(null)}
            aria-pressed={reasoningEffort === null}
            className={`${PILL} ${
              reasoningEffort === null
                ? 'bg-[var(--bh-accent)] text-[var(--bh-accent-fg)]'
                : 'bg-[var(--bh-surface-2)] text-[var(--bh-muted)] hover:text-[var(--bh-text)]'
            }`}
          >
            AUTO
          </button>
          {REASONING_EFFORTS.map((effort) => (
            <button
              key={effort}
              type="button"
              onClick={() => onReasoningEffortChange(effort)}
              aria-pressed={reasoningEffort === effort}
              className={`${PILL} border-l border-[var(--bh-border)] ${
                reasoningEffort === effort
                  ? 'bg-[var(--bh-accent)] text-[var(--bh-accent-fg)]'
                  : 'bg-[var(--bh-surface-2)] text-[var(--bh-muted)] hover:text-[var(--bh-text)]'
              }`}
            >
              {EFFORT_LABELS[effort]}
            </button>
          ))}
        </div>
      )}

      {open && (
        <div
          className={`absolute top-full z-50 mt-1 w-[min(20rem,calc(100vw-1.5rem))] overflow-hidden rounded-[3px] border border-[var(--bh-border-strong)] bg-[var(--bh-surface)] shadow-xl ${
            align === 'left' ? 'left-0' : 'right-0'
          }`}
        >
          <div className="border-b border-[var(--bh-border)]">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={`${t(lang, 'common.search')}…`}
              className="w-full bg-transparent px-2.5 py-2.5 font-mono text-base text-[var(--bh-text)] outline-none placeholder:text-[var(--bh-muted)] sm:py-2 sm:text-[11px]"
              autoFocus
            />
          </div>
          <div className="max-h-64 overflow-y-auto">
            {loading && (
              <div className="px-3 py-4 text-center font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--bh-muted)]">
                {t(lang, 'common.loading')}
              </div>
            )}
            {!loading && filteredProviders.length === 0 && (
              <div className="px-3 py-4 text-center font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--bh-muted)]">
                {t(lang, 'common.none')}
              </div>
            )}
            {!loading &&
              filteredProviders.map((provider) => {
                const providerModels = (models[provider.id] ?? []).filter((m) =>
                  !search ? true : m.id.toLowerCase().includes(search.toLowerCase()),
                );
                if (
                  search &&
                  providerModels.length === 0 &&
                  !provider.name.toLowerCase().includes(search.toLowerCase())
                ) {
                  return null;
                }
                return (
                  <div key={provider.id}>
                    <div className="border-y border-[var(--bh-border)] bg-[var(--bh-surface-2)] px-2.5 py-1.5 font-mono text-[9px] font-semibold uppercase tracking-[0.14em] text-[var(--bh-accent)] sm:py-1">
                      {provider.name}
                    </div>
                    {(providerModels.length > 0 ? providerModels : (models[provider.id] ?? [])).map(
                      (model) => {
                        const isActive =
                          provider.id === activeProvider && model.id === activeModel;
                        return (
                          <button
                            key={model.id}
                            type="button"
                            onClick={() => {
                              onSelect(provider.id, model.id);
                              setOpen(false);
                              setSearch('');
                            }}
                            className={`flex w-full items-center justify-between gap-2 px-2.5 py-2.5 text-left font-mono text-xs transition-colors sm:py-1.5 sm:text-[11px] ${
                              isActive
                                ? 'bg-[var(--bh-accent-soft)] text-[var(--bh-accent)]'
                                : 'text-[var(--bh-text)] hover:bg-[var(--bh-surface-2)]'
                            }`}
                          >
                            <span className="truncate">{model.name ?? model.id}</span>
                            {isActive && <span aria-hidden="true">✓</span>}
                          </button>
                        );
                      },
                    )}
                  </div>
                );
              })}
          </div>
          <div className="border-t border-[var(--bh-border)] p-2">
            {manualMode ? (
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={manualModelId}
                  onChange={(e) => setManualModelId(e.target.value)}
                  placeholder="model-id"
                  className="min-w-0 flex-1 rounded-[2px] border border-[var(--bh-border)] bg-[var(--bh-bg)] px-2 py-1.5 font-mono text-base text-[var(--bh-text)] outline-none placeholder:text-[var(--bh-muted)] sm:py-1 sm:text-[11px]"
                  onKeyDown={(e) => e.key === 'Enter' && handleManualSubmit()}
                />
                <button
                  type="button"
                  onClick={handleManualSubmit}
                  className="min-h-9 rounded-[2px] bg-[var(--bh-accent)] px-3 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--bh-accent-fg)] sm:min-h-0 sm:px-2 sm:text-[9px]"
                >
                  OK
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setManualMode(true)}
                className="min-h-8 font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--bh-muted)] transition-colors hover:text-[var(--bh-accent)] sm:min-h-0 sm:text-[9px]"
              >
                + {t(lang, 'generation.model')} ID
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
