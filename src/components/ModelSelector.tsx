import { useState, useEffect, useRef } from 'react';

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
}

export function ModelSelector({ activeProvider, activeModel, onSelect }: Props) {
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
    <div ref={ref} className="relative w-40 sm:w-64">
      <button
        onClick={() => setOpen(!open)}
        className="w-full truncate rounded-md border border-zinc-700 bg-zinc-800 px-3 py-2 text-left text-sm text-zinc-200 hover:border-zinc-600 light:border-zinc-300 light:bg-white light:text-zinc-800"
      >
        {activeModel || 'Seleccionar modelo...'}
      </button>

      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 max-h-80 w-72 overflow-hidden rounded-md border border-zinc-700 bg-zinc-900 shadow-xl light:border-zinc-300 light:bg-white">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar modelo..."
            className="w-full border-b border-zinc-700 bg-transparent px-3 py-2 text-sm text-zinc-200 outline-none placeholder:text-zinc-500 light:border-zinc-300 light:text-zinc-800"
            autoFocus
          />
          <div className="max-h-64 overflow-y-auto">
            {loading && (
              <div className="px-3 py-4 text-center text-sm text-zinc-500">Cargando modelos...</div>
            )}
            {!loading && filteredProviders.length === 0 && (
              <div className="px-3 py-4 text-center text-sm text-zinc-500">
                No hay modelos disponibles.
              </div>
            )}
            {!loading &&
              filteredProviders.map((provider) => {
                const providerModels = (models[provider.id] ?? []).filter((m) =>
                  !search ? true : m.id.toLowerCase().includes(search.toLowerCase()),
                );
                if (search && providerModels.length === 0 && !provider.name.toLowerCase().includes(search.toLowerCase())) {
                  return null;
                }
                return (
                  <div key={provider.id}>
                    <div className="bg-zinc-800 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-indigo-400 light:bg-zinc-100">
                      {provider.name}
                    </div>
                    {(providerModels.length > 0 ? providerModels : models[provider.id] ?? []).map((model) => (
                      <button
                        key={model.id}
                        onClick={() => {
                          onSelect(provider.id, model.id);
                          setOpen(false);
                          setSearch('');
                        }}
                        className={`flex w-full items-center justify-between px-3 py-2 text-sm hover:bg-zinc-800 light:hover:bg-zinc-100 ${
                          provider.id === activeProvider && model.id === activeModel
                            ? 'bg-zinc-800 text-indigo-400 light:bg-zinc-100'
                            : 'text-zinc-300 light:text-zinc-700'
                        }`}
                      >
                        <span>{model.name ?? model.id}</span>
                        {provider.id === activeProvider && model.id === activeModel && (
                          <span className="text-indigo-400">✓</span>
                        )}
                      </button>
                    ))}
                  </div>
                );
              })}
          </div>
          <div className="border-t border-zinc-700 p-2 light:border-zinc-300">
            {manualMode ? (
              <div className="flex gap-2">
                <input
                  type="text"
                  value={manualModelId}
                  onChange={(e) => setManualModelId(e.target.value)}
                  placeholder="model-id"
                  className="flex-1 rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-sm text-zinc-200 light:border-zinc-300 light:bg-white light:text-zinc-800"
                  onKeyDown={(e) => e.key === 'Enter' && handleManualSubmit()}
                />
                <button
                  onClick={handleManualSubmit}
                  className="rounded bg-indigo-500 px-3 py-1 text-sm text-white hover:bg-indigo-600"
                >
                  OK
                </button>
              </div>
            ) : (
              <button
                onClick={() => setManualMode(true)}
                className="text-xs text-zinc-500 hover:text-zinc-300 light:hover:text-zinc-700"
              >
                Escribir model ID manualmente
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
