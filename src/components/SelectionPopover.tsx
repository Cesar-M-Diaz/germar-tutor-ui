import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../lib/i18n';
import type { BaseLanguage } from '../lib/preferences';

export interface SelectionData {
  text: string;
  rect: DOMRect;
  language: 'de' | 'es';
  range: Range;
}

interface Props {
  lang: BaseLanguage;
  selection: SelectionData;
  onSave: (selection: SelectionData) => void;
  onTranslate: (selection: SelectionData) => void;
  onGrammar: (selection: SelectionData) => void;
  onDismiss: () => void;
}

const MARGIN = 8;

const ACTION =
  'min-h-10 rounded-[2px] px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.09em] transition-colors sm:min-h-0 sm:px-2.5';

export function SelectionPopover({
  lang,
  selection,
  onSave,
  onTranslate,
  onGrammar,
  onDismiss,
}: Props) {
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
      className="fixed z-[9999] flex items-stretch gap-1 whitespace-nowrap rounded-[3px] border border-[var(--bh-border-strong)] bg-[var(--bh-surface)] p-1 shadow-xl"
      style={{
        top: position ? `${position.top}px` : undefined,
        left: position ? `${position.left}px` : undefined,
        visibility: position ? 'visible' : 'hidden',
      }}
    >
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onSave(selection)}
        className={`${ACTION} text-[var(--bh-muted)] hover:bg-[var(--bh-surface-2)] hover:text-[var(--bh-text)]`}
      >
        {t(lang, 'common.save')}
      </button>
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onTranslate(selection)}
        className={`${ACTION} bg-[var(--bh-accent)] text-[var(--bh-accent-fg)] hover:brightness-110`}
      >
        {t(lang, 'session.translateToOther')}
      </button>
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onGrammar(selection)}
        className={`${ACTION} text-[var(--bh-muted)] hover:bg-[var(--bh-surface-2)] hover:text-[var(--bh-text)]`}
      >
        {t(lang, 'session.grammar')}
      </button>
    </div>
  );
}
