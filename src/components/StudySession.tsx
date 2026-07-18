import { useState, useCallback } from 'react';
import { BilingualReader, clearReaderSelection } from './BilingualReader';
import { SelectionPopover, type SelectionData } from './SelectionPopover';
import { buildCloze } from '../lib/cloze';

interface Props {
  htmlEs: string | null;
  htmlDe: string | null;
  germanOnly?: boolean;
  sessionDate: string;
  sessionTopic: string;
  onTranslate: (text: string, rect: DOMRect) => void;
  onGrammar: (text: string, rect: DOMRect) => void;
}

export function StudySession({ htmlEs, htmlDe, germanOnly, sessionDate, sessionTopic, onTranslate, onGrammar }: Props) {
  const [selection, setSelection] = useState<SelectionData | null>(null);

  const handleSelect = useCallback((sel: SelectionData | null) => {
    setSelection(sel);
  }, []);

  const handleSave = useCallback(async (sel: SelectionData) => {
    const blockText = getBlockText(sel.range);
    const cloze = blockText ? buildCloze(blockText, sel.text) : null;

    await fetch('/api/vocabulary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        word: sel.text,
        cloze_sentence: cloze?.cloze_sentence,
        session_date: sessionDate,
        session_topic: sessionTopic,
      }),
    });
    clearReaderSelection();
    setSelection(null);
  }, [sessionDate, sessionTopic]);

  const handleTranslate = useCallback((sel: SelectionData) => {
    onTranslate(sel.text, sel.rect);
    clearReaderSelection();
    setSelection(null);
  }, [onTranslate]);

  const handleGrammar = useCallback((sel: SelectionData) => {
    onGrammar(sel.text, sel.rect);
    clearReaderSelection();
    setSelection(null);
  }, [onGrammar]);

  return (
    <>
      <BilingualReader
        htmlEs={htmlEs}
        htmlDe={htmlDe}
        germanOnly={germanOnly}
        onSelect={handleSelect}
      />
      {selection && (
        <SelectionPopover
          selection={selection}
          onSave={handleSave}
          onTranslate={handleTranslate}
          onGrammar={handleGrammar}
          onDismiss={() => { clearReaderSelection(); setSelection(null); }}
        />
      )}
    </>
  );
}

const BLOCK_TAGS = new Set(['P', 'LI', 'TD', 'TH', 'DD', 'DT', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'FIGCAPTION']);

/**
 * Walk up from the selection's range to the nearest block element and return
 * its text content — the raw material buildCloze splits into sentences.
 */
function getBlockText(range: Range): string | null {
  let node: Node | null = range.commonAncestorContainer;
  while (node && node !== document.body) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      if (BLOCK_TAGS.has(el.tagName) || getComputedStyle(el).display === 'block') {
        return el.textContent ?? null;
      }
    }
    node = node.parentNode;
  }
  return null;
}
