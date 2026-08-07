import { useState, useRef, useEffect, useCallback, memo } from 'react';

interface Props {
  htmlEs: string | null;
  htmlDe: string | null;
  germanOnly?: boolean;
  onSelect?: (selection: { text: string; rect: DOMRect; language: 'de' | 'es'; range: Range } | null) => void;
}

type Mode = 'bilingual' | 'de' | 'es';

const MODES: { key: Mode; label: string }[] = [
  { key: 'bilingual', label: 'Bilingue' },
  { key: 'de', label: 'Solo aleman' },
  { key: 'es', label: 'Solo espanol' },
];

const HIGHLIGHT_NAME = 'reader-selection';

function supportsCustomHighlight(): boolean {
  return typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';
}

/** Clear the persisted reader highlight + native selection. */
export function clearReaderSelection(): void {
  if (supportsCustomHighlight()) {
    CSS.highlights.delete(HIGHLIGHT_NAME);
  }
  const sel = window.getSelection();
  if (sel) sel.removeAllRanges();
}

export const BilingualReader = memo(function BilingualReader({ htmlEs, htmlDe, germanOnly, onSelect }: Props) {
  const [mode, setMode] = useState<Mode>('bilingual');

  // El modo del usuario NO se sobrescribe mientras germanOnly (shadowing) está
  // activo: effectiveMode fuerza 'de' en la vista y, al desactivar el shadowing,
  // vuelve automáticamente al modo previo (bilingual/de/es) sin side-effects.
  const effectiveMode = germanOnly ? 'de' : mode;
  const deRef = useRef<HTMLDivElement>(null);
  const esRef = useRef<HTMLDivElement>(null);

  // Track the highlight lifecycle. We bind the native selection's Range to a
  // CSS Custom Highlight so the visible mark survives even after the browser
  // collapses the native selection (e.g. when a popover button is clicked).
  const paintHighlight = useCallback((range: Range) => {
    if (!supportsCustomHighlight()) return;
    const highlight = new Highlight(range);
    CSS.highlights.set(HIGHLIGHT_NAME, highlight);
  }, []);

  const clearHighlight = useCallback(() => {
    if (supportsCustomHighlight()) {
      CSS.highlights.delete(HIGHLIGHT_NAME);
    }
  }, []);

  useEffect(() => {
    const handleMouseUp = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.toString().trim().length === 0) {
        return;
      }

      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        return;
      }

      let language: 'de' | 'es' = 'de';
      if (esRef.current && esRef.current.contains(range.commonAncestorContainer)) {
        language = 'es';
      }

      const text = sel.toString().trim();
      if (text.length === 0) {
        return;
      }

      paintHighlight(range);
      onSelect?.({ text, rect, language, range });
    };

    document.addEventListener('mouseup', handleMouseUp);
    return () => {
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, [onSelect, paintHighlight]);

  // Clean up the highlight when the reader unmounts.
  useEffect(() => clearHighlight, [clearHighlight]);

  const renderHtml = (html: string) => (
    <div
      className="prose prose-invert max-w-none break-words light:prose"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );

  return (
    <div>
      {!germanOnly && (
        <div className="mb-4 flex gap-2">
          {MODES.map(({ key, label }) => (
            <button
              key={key}
              onClick={() => setMode(key)}
              className={`rounded-md px-3 py-1 text-sm ${
                effectiveMode === key
                  ? 'bg-zinc-100 text-zinc-900 light:bg-zinc-900 light:text-white'
                  : 'bg-zinc-800 text-zinc-300 light:bg-zinc-100 light:text-zinc-600'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      <div
        className={`grid gap-6 ${
          effectiveMode === 'bilingual' ? 'lg:grid-cols-2' : 'grid-cols-1'
        }`}
      >
        {(effectiveMode === 'bilingual' || effectiveMode === 'de') && htmlDe && (
          <article
            ref={deRef}
            className="rounded-lg border border-zinc-800 bg-zinc-900 p-4 sm:p-6 light:border-zinc-200 light:bg-white"
          >
            <h3 className="mb-4 text-sm font-semibold uppercase tracking-wide text-zinc-500 light:text-zinc-400">
              Aleman
            </h3>
            {renderHtml(htmlDe)}
          </article>
        )}
        {(effectiveMode === 'bilingual' || effectiveMode === 'es') && htmlEs && (
          <article
            ref={esRef}
            className="rounded-lg border border-zinc-800 bg-zinc-900 p-4 sm:p-6 light:border-zinc-200 light:bg-white"
          >
            <h3 className="mb-4 text-sm font-semibold uppercase tracking-wide text-zinc-500 light:text-zinc-400">
              Espanol
            </h3>
            {renderHtml(htmlEs)}
          </article>
        )}
      </div>
    </div>
  );
});
