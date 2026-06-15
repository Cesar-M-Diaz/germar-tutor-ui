import { useState, useCallback } from 'react';
import { BilingualReader } from './BilingualReader';
import { SelectionPopover, type SelectionData } from './SelectionPopover';

interface Props {
  htmlEs: string | null;
  htmlDe: string | null;
  sessionDate: string;
  sessionTopic: string;
  onTranslate: (text: string, rect: DOMRect) => void;
  onGrammar: (text: string, rect: DOMRect) => void;
}

export function StudySession({ htmlEs, htmlDe, sessionDate, sessionTopic, onTranslate, onGrammar }: Props) {
  const [selection, setSelection] = useState<SelectionData | null>(null);

  const handleSelect = useCallback((sel: SelectionData | null) => {
    setSelection(sel);
  }, []);

  const handleSave = useCallback(async (sel: SelectionData) => {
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
    onTranslate(sel.text, sel.rect);
    setSelection(null);
  }, [onTranslate]);

  const handleGrammar = useCallback((sel: SelectionData) => {
    onGrammar(sel.text, sel.rect);
    setSelection(null);
  }, [onGrammar]);

  return (
    <>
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
    </>
  );
}
