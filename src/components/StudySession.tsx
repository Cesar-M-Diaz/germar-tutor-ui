import { useState, useCallback, useEffect, useRef } from 'react';
import { BilingualReader, clearReaderSelection } from './BilingualReader';
import { SelectionPopover, type SelectionData } from './SelectionPopover';
import { VOCAB_CHANGED_EVENT } from './StudyDrawer';
import { useSession } from './SessionContext';
import { t } from '../lib/i18n';
import { buildCloze } from '../lib/cloze';

interface Props {
  htmlDe: string | null;
  germanOnly?: boolean;
  sessionDate: string;
  sessionTopic: string;
  difficultyLevel?: string | null;
  onTranslate: (text: string, rect: DOMRect) => void;
  onGrammar: (text: string, rect: DOMRect) => void;
}

interface Toast {
  kind: 'ok' | 'error';
  message: string;
}

const TOAST_MS = 2500;

export function StudySession({
  htmlDe,
  germanOnly,
  sessionDate,
  sessionTopic,
  difficultyLevel,
  onTranslate,
  onGrammar,
}: Props) {
  const {
    lang,
    reference,
    referenceHtml,
    availableReferences,
    translating,
    translateError,
    setReference,
    translate,
  } = useSession();
  const [selection, setSelection] = useState<SelectionData | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((next: Toast) => {
    setToast(next);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const handleSelect = useCallback((sel: SelectionData | null) => {
    setSelection(sel);
  }, []);

  const dismissSelection = useCallback(() => {
    clearReaderSelection();
    setSelection(null);
  }, []);

  const handleSave = useCallback(
    async (sel: SelectionData) => {
      const blockText = getBlockText(sel.range);
      const cloze = blockText ? buildCloze(blockText, sel.text) : null;

      // Cierra el popover ya: así un segundo toque no guarda la misma palabra dos veces.
      dismissSelection();

      try {
        const res = await fetch('/api/vocabulary', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            word: sel.text,
            language: sel.language,
            cloze_sentence: cloze?.cloze_sentence,
            session_date: sessionDate,
            session_topic: sessionTopic,
          }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        window.dispatchEvent(new Event(VOCAB_CHANGED_EVENT));
        showToast({ kind: 'ok', message: `${t(lang, 'common.saved')} ✓` });
      } catch {
        showToast({ kind: 'error', message: t(lang, 'common.error') });
      }
    },
    [lang, sessionDate, sessionTopic, dismissSelection, showToast],
  );

  const handleTranslate = useCallback(
    (sel: SelectionData) => {
      onTranslate(sel.text, sel.rect);
      dismissSelection();
    },
    [onTranslate, dismissSelection],
  );

  const handleGrammar = useCallback(
    (sel: SelectionData) => {
      onGrammar(sel.text, sel.rect);
      dismissSelection();
    },
    [onGrammar, dismissSelection],
  );

  return (
    <>
      <BilingualReader
        lang={lang}
        htmlDe={htmlDe}
        reference={reference}
        referenceHtml={referenceHtml}
        availableReferences={availableReferences}
        onReferenceChange={setReference}
        onTranslate={translate}
        translating={translating}
        translateError={translateError}
        difficultyLevel={difficultyLevel}
        germanOnly={germanOnly}
        onSelect={handleSelect}
      />
      {selection && (
        <SelectionPopover
          lang={lang}
          selection={selection}
          onSave={handleSave}
          onTranslate={handleTranslate}
          onGrammar={handleGrammar}
          onDismiss={dismissSelection}
        />
      )}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-28 left-1/2 z-[9999] -translate-x-1/2 rounded-[3px] border px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] shadow-xl ${
            toast.kind === 'ok'
              ? 'border-[var(--bh-accent)] bg-[var(--bh-surface)] text-[var(--bh-text)]'
              : 'border-[var(--bh-accent)] bg-[var(--bh-accent)] text-[var(--bh-accent-fg)]'
          }`}
        >
          {toast.kind === 'ok' && (
            <span className="mr-2 inline-block h-[7px] w-[7px] rounded-full bg-[var(--bh-accent)]" aria-hidden="true" />
          )}
          {toast.message}
        </div>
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
