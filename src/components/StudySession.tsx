import { useState, useCallback, useEffect } from 'react';
import { BilingualReader } from './BilingualReader';
import { SelectionPopover, type SelectionData } from './SelectionPopover';
import { StudyDrawer, type DrawerSeed } from './StudyDrawer';

interface Props {
  htmlEs: string | null;
  htmlDe: string | null;
  sessionDate: string;
  sessionTopic: string;
}

export function StudySession({ htmlEs, htmlDe, sessionDate, sessionTopic }: Props) {
  const [selection, setSelection] = useState<SelectionData | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [seed, setSeed] = useState<DrawerSeed | null>(null);
  const [activeProvider, setActiveProvider] = useState('opencode-go');
  const [activeModel, setActiveModel] = useState('glm-5.1');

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

  const handleSelect = useCallback((sel: SelectionData | null) => {
    console.log('[StudySession] handleSelect', sel);
    setSelection(sel);
  }, []);

  const handleSave = useCallback(async (sel: SelectionData) => {
    console.log('[StudySession] handleSave', sel.text);
    await fetch('/api/vocabulary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        word: sel.text,
        session_date: sessionDate,
        session_topic: sessionTopic,
      }),
    });
    setSelection(null);
  }, [sessionDate, sessionTopic]);

  const handleTranslate = useCallback((sel: SelectionData) => {
    console.log('[StudySession] handleTranslate', sel.text);
    setSeed({ text: sel.text, mode: 'translate', rect: sel.rect });
    setDrawerOpen(true);
    setSelection(null);
  }, []);

  const handleGrammar = useCallback((sel: SelectionData) => {
    console.log('[StudySession] handleGrammar', sel.text);
    setSeed({ text: sel.text, mode: 'grammar', rect: sel.rect });
    setDrawerOpen(true);
    setSelection(null);
  }, []);

  const handleProviderModelChange = useCallback((providerId: string, modelId: string) => {
    setActiveProvider(providerId);
    setActiveModel(modelId);
    localStorage.setItem('germar-active-model', `${providerId}:${modelId}`);
  }, []);

  return (
    <>
      <div className="mb-4 flex justify-end">
        <button
          onClick={() => setDrawerOpen(true)}
          className="rounded-md bg-indigo-500 px-4 py-2 text-sm text-white hover:bg-indigo-600"
        >
          Abrir asistente de estudio
        </button>
      </div>
      <BilingualReader
        htmlEs={htmlEs}
        htmlDe={htmlDe}
        onSelect={handleSelect}
      />
      {selection && (
        <SelectionPopover
          selection={selection}
          onSave={handleSave}
          onTranslate={handleTranslate}
          onGrammar={handleGrammar}
          onDismiss={() => setSelection(null)}
        />
      )}
      <StudyDrawer
        open={drawerOpen}
        onClose={() => {
          setDrawerOpen(false);
          setSeed(null);
        }}
        sessionDate={sessionDate}
        sessionTopic={sessionTopic}
        seed={seed}
        activeProvider={activeProvider}
        activeModel={activeModel}
        onProviderModelChange={handleProviderModelChange}
      />
    </>
  );
}
