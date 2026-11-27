import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface SelectionData {
  text: string;
  rect: DOMRect;
  language: 'de' | 'es';
  range: Range;
}

interface Props {
  selection: SelectionData;
  onSave: (selection: SelectionData) => void;
  onTranslate: (selection: SelectionData) => void;
  onGrammar: (selection: SelectionData) => void;
  onDismiss: () => void;
}

const MARGIN = 8;

export function SelectionPopover({ selection, onSave, onTranslate, onGrammar, onDismiss }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);

  // selection.rect viene de getBoundingClientRect() (coordenadas de viewport) y el popover es
  // position: fixed, así que todo se calcula en viewport (sin scrollX/scrollY). El tamaño real
  // se mide tras el render; useLayoutEffect recoloca antes de pintar, sin parpadeo.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    const rect = selection.rect;

    // Encima de la selección; si no cabe, debajo.
    let top = rect.top - height - MARGIN;
    if (top < MARGIN) top = rect.bottom + MARGIN;
    top = Math.max(MARGIN, Math.min(top, window.innerHeight - height - MARGIN));

    // Centrado sobre la selección, sin salirse del viewport.
    const center = rect.left + rect.width / 2;
    const left = Math.max(MARGIN, Math.min(center - width / 2, window.innerWidth - width - MARGIN));

    setPosition({ top, left });
  }, [selection]);

  // Un popover fijo con un rect antiguo se separa del texto al hacer scroll: se cierra.
  useEffect(() => {
    const handleScroll = () => onDismiss();
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, [onDismiss]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onDismiss();
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [onDismiss]);

  return (
    <div
      ref={ref}
      className="fixed z-[9999] flex gap-1 rounded-lg border border-zinc-700 bg-zinc-900 p-1 shadow-2xl light:border-zinc-300 light:bg-white"
      style={{
        top: position ? `${position.top}px` : undefined,
        left: position ? `${position.left}px` : undefined,
        visibility: position ? 'visible' : 'hidden',
        minWidth: '200px',
      }}
    >
      <button
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onSave(selection)}
        className="rounded-md px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800 light:text-zinc-700 light:hover:bg-zinc-100"
      >
        Guardar
      </button>
      <button
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onTranslate(selection)}
        className="rounded-md bg-indigo-500 px-3 py-1.5 text-sm text-white hover:bg-indigo-600"
      >
        Traducir
      </button>
      <button
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onGrammar(selection)}
        className="rounded-md px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800 light:text-zinc-700 light:hover:bg-zinc-100"
      >
        Gramática
      </button>
    </div>
  );
}
