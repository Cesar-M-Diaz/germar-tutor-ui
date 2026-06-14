import { useState, useRef, useEffect } from 'react';

interface Props {
  htmlEs: string | null;
  htmlDe: string | null;
  onSelect?: (selection: { text: string; rect: DOMRect; language: 'de' | 'es' } | null) => void;
}

type Mode = 'bilingual' | 'de' | 'es';

const MODES: { key: Mode; label: string }[] = [
  { key: 'bilingual', label: 'Bilingue' },
  { key: 'de', label: 'Solo aleman' },
  { key: 'es', label: 'Solo espanol' },
];

export function BilingualReader({ htmlEs, htmlDe, onSelect }: Props) {
  const [mode, setMode] = useState<Mode>('bilingual');
  const deRef = useRef<HTMLDivElement>(null);
  const esRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleMouseUp = () => {
      const sel = window.getSelection();
      console.log('[BilingualReader] mouseup, selection:', sel?.toString());
      if (!sel || sel.isCollapsed || sel.toString().trim().length === 0) {
        // Don't clear immediately on empty mouseup to avoid race with popover
        return;
      }

      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      console.log('[BilingualReader] range rect:', rect);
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

      console.log('[BilingualReader] selected:', text, language);
      onSelect?.({ text, rect, language });
    };

    const handleSelectionChange = () => {
      const sel = window.getSelection();
      console.log('[BilingualReader] selectionchange, collapsed:', sel?.isCollapsed);
      if (!sel || sel.isCollapsed) {
        // Delay clear to allow popover click to register
        window.setTimeout(() => {
          const currentSel = window.getSelection();
          if (!currentSel || currentSel.isCollapsed) {
            onSelect?.(null);
          }
        }, 200);
      }
    };

    document.addEventListener('mouseup', handleMouseUp);
    document.addEventListener('selectionchange', handleSelectionChange);
    return () => {
      document.removeEventListener('mouseup', handleMouseUp);
      document.removeEventListener('selectionchange', handleSelectionChange);
    };
  }, [onSelect]);

  const renderHtml = (html: string) => (
    <div
      className="prose prose-invert max-w-none light:prose"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );

  return (
    <div>
      <div className="mb-4 flex gap-2">
        {MODES.map(({ key, label }) => (
          <button
            key={key}
            onClick={() => setMode(key)}
            className={`rounded-md px-3 py-1 text-sm ${
              mode === key
                ? 'bg-zinc-100 text-zinc-900 light:bg-zinc-900 light:text-white'
                : 'bg-zinc-800 text-zinc-300 light:bg-zinc-100 light:text-zinc-600'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div
        className={`grid gap-6 ${
          mode === 'bilingual' ? 'lg:grid-cols-2' : 'grid-cols-1'
        }`}
      >
        {(mode === 'bilingual' || mode === 'de') && htmlDe && (
          <article
            ref={deRef}
            className="rounded-lg border border-zinc-800 bg-zinc-900 p-6 light:border-zinc-200 light:bg-white"
          >
            <h3 className="mb-4 text-sm font-semibold uppercase tracking-wide text-zinc-500 light:text-zinc-400">
              Aleman
            </h3>
            {renderHtml(htmlDe)}
          </article>
        )}
        {(mode === 'bilingual' || mode === 'es') && htmlEs && (
          <article
            ref={esRef}
            className="rounded-lg border border-zinc-800 bg-zinc-900 p-6 light:border-zinc-200 light:bg-white"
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
}
