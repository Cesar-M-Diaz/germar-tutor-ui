import { useState, useEffect, useCallback } from 'react';

export interface DrawerSeed {
  text: string;
  mode: 'translate' | 'grammar';
  rect: DOMRect;
}

interface StudyHeaderControlsProps {
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  activeProvider: string;
  activeModel: string;
  onProviderModelChange: (providerId: string, modelId: string) => void;
}

function StudyHeaderControlsPlaceholder(_props: StudyHeaderControlsProps) {
  return null;
}

interface StudySessionProps {
  htmlEs: string | null;
  htmlDe: string | null;
  sessionDate: string;
  sessionTopic: string;
  onTranslate: (text: string, rect: DOMRect) => void;
  onGrammar: (text: string, rect: DOMRect) => void;
}

function StudySessionPlaceholder(_props: StudySessionProps) {
  return null;
}

interface StudyDrawerProps {
  open: boolean;
  onClose: () => void;
  sessionDate: string;
  sessionTopic: string;
  seed: DrawerSeed | null;
  activeProvider: string;
  activeModel: string;
  onProviderModelChange: (providerId: string, modelId: string) => void;
}

function StudyDrawerPlaceholder(_props: StudyDrawerProps) {
  return null;
}

interface SessionControllerState {
  drawerOpen: boolean;
  activeProvider: string;
  activeModel: string;
  seed: DrawerSeed | null;
  handleProviderModelChange: (providerId: string, modelId: string) => void;
  toggleDrawer: () => void;
  closeDrawer: () => void;
  triggerTranslate: (text: string, rect: DOMRect) => void;
  triggerGrammar: (text: string, rect: DOMRect) => void;
}

function useSessionController(): SessionControllerState {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeProvider, setActiveProvider] = useState('opencode-go');
  const [activeModel, setActiveModel] = useState('glm-5.1');
  const [seed, setSeed] = useState<DrawerSeed | null>(null);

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

  const handleProviderModelChange = useCallback((providerId: string, modelId: string) => {
    setActiveProvider(providerId);
    setActiveModel(modelId);
    localStorage.setItem('germar-active-model', `${providerId}:${modelId}`);
  }, []);

  const toggleDrawer = useCallback(() => {
    setDrawerOpen((prev) => !prev);
  }, []);

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    setSeed(null);
  }, []);

  const triggerTranslate = useCallback((text: string, rect: DOMRect) => {
    setSeed({ text, mode: 'translate', rect });
    setDrawerOpen(true);
  }, []);

  const triggerGrammar = useCallback((text: string, rect: DOMRect) => {
    setSeed({ text, mode: 'grammar', rect });
    setDrawerOpen(true);
  }, []);

  return {
    drawerOpen,
    activeProvider,
    activeModel,
    seed,
    handleProviderModelChange,
    toggleDrawer,
    closeDrawer,
    triggerTranslate,
    triggerGrammar,
  };
}

export interface Props {
  htmlEs: string | null;
  htmlDe: string | null;
  sessionDate: string;
  sessionTopic: string;
}

export function SessionController({ htmlEs, htmlDe, sessionDate, sessionTopic }: Props) {
  const {
    drawerOpen,
    activeProvider,
    activeModel,
    seed,
    handleProviderModelChange,
    toggleDrawer,
    closeDrawer,
    triggerTranslate,
    triggerGrammar,
  } = useSessionController();

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 border-b border-zinc-800 bg-zinc-950/90 px-6 py-4 backdrop-blur light:border-zinc-200 light:bg-white/90">
        <div className="mx-auto flex max-w-6xl items-center justify-between">
          <a href="/" className="text-xl font-bold">German Learning Feed</a>
          <StudyHeaderControlsPlaceholder
            drawerOpen={drawerOpen}
            onToggleDrawer={toggleDrawer}
            activeProvider={activeProvider}
            activeModel={activeModel}
            onProviderModelChange={handleProviderModelChange}
          />
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-6 py-8 pb-32">
        <div className={`transition-all duration-300 ${drawerOpen ? 'lg:mr-[420px]' : ''}`}>
          <StudySessionPlaceholder
            htmlEs={htmlEs}
            htmlDe={htmlDe}
            sessionDate={sessionDate}
            sessionTopic={sessionTopic}
            onTranslate={triggerTranslate}
            onGrammar={triggerGrammar}
          />
        </div>
        <StudyDrawerPlaceholder
          open={drawerOpen}
          onClose={closeDrawer}
          sessionDate={sessionDate}
          sessionTopic={sessionTopic}
          seed={seed}
          activeProvider={activeProvider}
          activeModel={activeModel}
          onProviderModelChange={handleProviderModelChange}
        />
      </main>
    </div>
  );
}
