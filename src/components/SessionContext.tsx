import { createContext, useContext, useState, useEffect, useCallback, useMemo, type ReactNode } from 'react';
import { type DrawerSeed } from './StudyDrawer';
import { REASONING_EFFORTS, type ReasoningEffort } from '../types/provider';

interface SessionContextValue {
  drawerOpen: boolean;
  activeProvider: string;
  activeModel: string;
  reasoningEffort: ReasoningEffort | null;
  seed: DrawerSeed | null;
  shadowing: boolean;
  toggleDrawer: () => void;
  closeDrawer: () => void;
  setProviderModel: (providerId: string, modelId: string) => void;
  setReasoningEffort: (v: ReasoningEffort | null) => void;
  triggerTranslate: (text: string, rect: DOMRect) => void;
  triggerGrammar: (text: string, rect: DOMRect) => void;
  setShadowing: (v: boolean) => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

// localStorage can throw (private mode, disabled storage, quota). Persistence is a
// convenience, so a failure must not break the in-memory state.
function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* not persisted: the current session keeps working */
  }
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) {
    throw new Error('useSession must be used within a SessionProvider');
  }
  return ctx;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeProvider, setActiveProvider] = useState('opencode-go');
  const [activeModel, setActiveModel] = useState('glm-5.1');
  const [reasoningEffort, setReasoningEffortState] = useState<ReasoningEffort | null>(null);
  const [seed, setSeed] = useState<DrawerSeed | null>(null);
  const [shadowing, setShadowing] = useState(false);

  useEffect(() => {
    const saved = readStorage('germar-active-model');
    if (saved) {
      const colonIdx = saved.indexOf(':');
      if (colonIdx > 0) {
        setActiveProvider(saved.slice(0, colonIdx));
        setActiveModel(saved.slice(colonIdx + 1));
      }
    }
  }, []);

  useEffect(() => {
    const saved = readStorage('germar-reasoning-effort');
    if (saved && (REASONING_EFFORTS as readonly string[]).includes(saved)) {
      setReasoningEffortState(saved as ReasoningEffort);
    }
  }, []);

  const toggleDrawer = useCallback(() => {
    setDrawerOpen((prev) => {
      // Al cerrar (prev === true) limpia el seed para que reabrir el drawer
      // no reenvíe el mismo prompt de traducción/gramática.
      if (prev) setSeed(null);
      return !prev;
    });
  }, []);

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    setSeed(null);
  }, []);

  const setProviderModel = useCallback((providerId: string, modelId: string) => {
    setActiveProvider(providerId);
    setActiveModel(modelId);
    writeStorage('germar-active-model', `${providerId}:${modelId}`);
  }, []);

  const setReasoningEffort = useCallback((v: ReasoningEffort | null) => {
    setReasoningEffortState(v);
    writeStorage('germar-reasoning-effort', v);
  }, []);

  const triggerTranslate = useCallback((text: string, rect: DOMRect) => {
    setSeed({ text, mode: 'translate', rect });
    setDrawerOpen(true);
  }, []);

  const triggerGrammar = useCallback((text: string, rect: DOMRect) => {
    setSeed({ text, mode: 'grammar', rect });
    setDrawerOpen(true);
  }, []);

  // Memoized so consumers only re-render when a field they read actually changes.
  const value = useMemo<SessionContextValue>(
    () => ({
      drawerOpen,
      activeProvider,
      activeModel,
      reasoningEffort,
      seed,
      shadowing,
      toggleDrawer,
      closeDrawer,
      setProviderModel,
      setReasoningEffort,
      triggerTranslate,
      triggerGrammar,
      setShadowing,
    }),
    [
      drawerOpen,
      activeProvider,
      activeModel,
      reasoningEffort,
      seed,
      shadowing,
      toggleDrawer,
      closeDrawer,
      setProviderModel,
      setReasoningEffort,
      triggerTranslate,
      triggerGrammar,
    ],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
