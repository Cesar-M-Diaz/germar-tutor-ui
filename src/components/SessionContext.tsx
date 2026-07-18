import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from 'react';
import { type DrawerSeed } from './StudyDrawer';

interface SessionContextValue {
  drawerOpen: boolean;
  activeProvider: string;
  activeModel: string;
  seed: DrawerSeed | null;
  shadowing: boolean;
  toggleDrawer: () => void;
  closeDrawer: () => void;
  setProviderModel: (providerId: string, modelId: string) => void;
  triggerTranslate: (text: string, rect: DOMRect) => void;
  triggerGrammar: (text: string, rect: DOMRect) => void;
  setShadowing: (v: boolean) => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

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
  const [seed, setSeed] = useState<DrawerSeed | null>(null);
  const [shadowing, setShadowing] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem('germar-active-model');
    if (saved) {
      const colonIdx = saved.indexOf(':');
      if (colonIdx > 0) {
        setActiveProvider(saved.slice(0, colonIdx));
        setActiveModel(saved.slice(colonIdx + 1));
      }
    }
  }, []);

  const toggleDrawer = useCallback(() => {
    setDrawerOpen((prev) => !prev);
  }, []);

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    setSeed(null);
  }, []);

  const setProviderModel = useCallback((providerId: string, modelId: string) => {
    setActiveProvider(providerId);
    setActiveModel(modelId);
    localStorage.setItem('germar-active-model', `${providerId}:${modelId}`);
  }, []);

  const triggerTranslate = useCallback((text: string, rect: DOMRect) => {
    setSeed({ text, mode: 'translate', rect });
    setDrawerOpen(true);
  }, []);

  const triggerGrammar = useCallback((text: string, rect: DOMRect) => {
    setSeed({ text, mode: 'grammar', rect });
    setDrawerOpen(true);
  }, []);

  return (
    <SessionContext.Provider
      value={{
        drawerOpen,
        activeProvider,
        activeModel,
        seed,
        shadowing,
        toggleDrawer,
        closeDrawer,
        setProviderModel,
        triggerTranslate,
        triggerGrammar,
        setShadowing,
      }}
    >
      {children}
    </SessionContext.Provider>
  );
}