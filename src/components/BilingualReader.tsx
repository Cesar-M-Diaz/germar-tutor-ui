import { useState, useRef, useEffect, useCallback, memo } from 'react';

interface Props {
  htmlEs: string | null;
  htmlDe: string | null;
  germanOnly?: boolean;
  onSelect?: (selection: { text: string; rect: DOMRect; language: 'de' | 'es'; range: Range } | null) => void;
}

type Mode = 'bilingual' | 'de' | 'es';

const MODES: { key: Mode; label: string }[] = [
  { key: 'bilingual', label: 'Bilingüe' },
  { key: 'de', label: 'Solo alemán' },
  { key: 'es', label: 'Solo español' },
];

const HIGHLIGHT_NAME = 'reader-selection';

// Espera tras el último cambio de selección antes de anunciarla. En móvil la selección
// por pulsación larga no dispara pointerup de forma fiable, así que selectionchange es el respaldo.
const SELECTION_DEBOUNCE_MS = 300;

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

// Memoizado a propósito: el resaltado (CSS Custom Highlight) guarda Range sobre los nodos
// del DOM de los artículos, así que el lector no debe re-renderizar al cambiar la selección.
export const BilingualReader = memo(function BilingualReader({ htmlEs, htmlDe, germanOnly, onSelect }: Props) {
  const [mode, setMode] = useState<Mode>('bilingual');

  // El modo del usuario NO se sobrescribe mientras germanOnly (shadowing) está
  // activo: effectiveMode fuerza 'de' en la vista y, al desactivar el shadowing,
  // vuelve automáticamente al modo previo (bilingual/de/es) sin side-effects.
  const effectiveMode = germanOnly ? 'de' : mode;
  const deRef = useRef<HTMLDivElement>(null);
  const esRef = useRef<HTMLDivElement>(null);
  // Clave de la última selección anunciada: pointerup y selectionchange pueden describir la
  // misma selección y solo debe emitirse una vez. Se borra al colapsar la selección.
  const lastKeyRef = useRef<string | null>(null);
  // Ratón con botón pulsado: mientras se arrastra no se anuncia desde selectionchange.
  const mouseDownRef = useRef(false);

  // Track the highlight lifecycle. We bind a copy of the native selection's Range to a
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
    let debounceTimer: number | undefined;

    const emitSelection = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) return;

      const text = sel.toString().trim();
      if (text.length === 0) return;

      const liveRange = sel.getRangeAt(0);
      const container = liveRange.commonAncestorContainer;
      let language: 'de' | 'es';
      if (esRef.current?.contains(container)) {
        language = 'es';
      } else if (deRef.current?.contains(container)) {
        language = 'de';
      } else {
        // Fuera de los artículos del lector (chat, cabecera...): no es una selección del lector.
        return;
      }

      const rect = liveRange.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      const key = `${language}|${text}|${Math.round(rect.left)},${Math.round(rect.top)},${Math.round(rect.width)},${Math.round(rect.height)}`;
      if (key === lastKeyRef.current) return;
      lastKeyRef.current = key;

      // Copia estática: el Range vivo de la selección nativa cambia cuando la selección cambia.
      const range = liveRange.cloneRange();
      paintHighlight(range);
      onSelect?.({ text, rect, language, range });
    };

    const handleSelectionChange = () => {
      window.clearTimeout(debounceTimer);
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        // Colapsada: una selección idéntica posterior debe poder anunciarse de nuevo.
        lastKeyRef.current = null;
        return;
      }
      debounceTimer = window.setTimeout(() => {
        // Con ratón, la selección se anuncia al soltar el botón (pointerup), no mientras se arrastra.
        if (!mouseDownRef.current) emitSelection();
      }, SELECTION_DEBOUNCE_MS);
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') mouseDownRef.current = true;
    };
    const handlePointerUp = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') mouseDownRef.current = false;
      emitSelection();
    };
    const handlePointerCancel = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') mouseDownRef.current = false;
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('pointerup', handlePointerUp);
    document.addEventListener('pointercancel', handlePointerCancel);
    document.addEventListener('selectionchange', handleSelectionChange);
    return () => {
      window.clearTimeout(debounceTimer);
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('pointerup', handlePointerUp);
      document.removeEventListener('pointercancel', handlePointerCancel);
      document.removeEventListener('selectionchange', handleSelectionChange);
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
            lang="de"
            className="rounded-lg border border-zinc-800 bg-zinc-900 p-4 sm:p-6 light:border-zinc-200 light:bg-white"
          >
            <h3 className="mb-4 text-sm font-semibold uppercase tracking-wide text-zinc-500 light:text-zinc-400">
              Alemán
            </h3>
            {renderHtml(htmlDe)}
          </article>
        )}
        {(effectiveMode === 'bilingual' || effectiveMode === 'es') && htmlEs && (
          <article
            ref={esRef}
            lang="es"
            className="rounded-lg border border-zinc-800 bg-zinc-900 p-4 sm:p-6 light:border-zinc-200 light:bg-white"
          >
            <h3 className="mb-4 text-sm font-semibold uppercase tracking-wide text-zinc-500 light:text-zinc-400">
              Español
            </h3>
            {renderHtml(htmlEs)}
          </article>
        )}
      </div>
    </div>
  );
});
