import { useEffect, useRef, useState } from 'react';

export interface SelectionData {
  text: string;
  rect: DOMRect;
  language: 'de' | 'es';
}

interface Props {
  selection: SelectionData;
  onSave: (selection: SelectionData) => void;
  onTranslate: (selection: SelectionData) => void;
  onGrammar: (selection: SelectionData) => void;
  onDismiss: () => void;
}

export function SelectionPopover({ selection, onSave, onTranslate, onGrammar, onDismiss }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  useEffect(() => {
    console.log('[SelectionPopover] mounted with selection:', selection.text);
    return () => console.log('[SelectionPopover] unmounted');
  }, [selection]);

  useEffect(() => {
    const popoverHeight = 44;
    const margin = 8;
    const rect = selection.rect;

    let top = rect.top - popoverHeight - margin;
    if (top < window.scrollY + margin) {
      top = rect.bottom + margin;
    }

    const left = Math.max(
      window.scrollX + margin,
      Math.min(
        rect.left + rect.width / 2 - 100,
        window.scrollX + window.innerWidth - 220,
      ),
    );

    console.log('[SelectionPopover] position:', { top, left });
    setPosition({ top, left });
  }, [selection]);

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
      style={{ top: `${position.top}px`, left: `${position.left}px`, minWidth: '200px' }}
    >
      <button
        onClick={(e) => { e.stopPropagation(); onSave(selection); }}
        className="rounded-md px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800 light:text-zinc-700 light:hover:bg-zinc-100"
      >
        Guardar
      </button>
      <button
        onClick={(e) => { e.stopPropagation(); onTranslate(selection); }}
        className="rounded-md bg-indigo-500 px-3 py-1.5 text-sm text-white hover:bg-indigo-600"
      >
        Traducir
      </button>
      <button
        onClick={(e) => { e.stopPropagation(); onGrammar(selection); }}
        className="rounded-md px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800 light:text-zinc-700 light:hover:bg-zinc-100"
      >
        Gramática
      </button>
    </div>
  );
}
