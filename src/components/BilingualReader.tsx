import { useState, useRef, useEffect, useCallback, memo } from 'react';
import { t } from '../lib/i18n';
import type { BaseLanguage } from '../lib/preferences';
import { REFERENCE_LANGUAGES } from './SessionContext';

interface Props {
  /** Idioma base del usuario: decide los textos (pestañas, botón de traducir…). */
  lang: BaseLanguage;
  htmlDe: string | null;
  /** Columna de referencia activa. */
  reference: BaseLanguage;
  /** HTML de esa columna (original del feed o traducido al vuelo). */
  referenceHtml: string | null;
  /** Idiomas de referencia con texto disponible ahora mismo. */
  availableReferences: BaseLanguage[];
  onReferenceChange: (language: BaseLanguage) => void;
  onTranslate: (target: BaseLanguage) => void;
  translating: BaseLanguage | null;
  translateError: string | null;
  difficultyLevel?: string | null;
  germanOnly?: boolean;
  onSelect?: (selection: {
    text: string;
    rect: DOMRect;
    language: 'de' | 'es';
    range: Range;
  } | null) => void;
}

type Mode = 'bilingual' | 'de' | 'reference';

const HIGHLIGHT_NAME = 'reader-selection';

// Espera tras el último cambio de selección antes de anunciarla. En móvil la selección
// por pulsación larga no dispara pointerup de forma fiable, así que selectionchange es el respaldo.
const SELECTION_DEBOUNCE_MS = 300;

/** Nombre propio de cada columna de referencia (endónimo, no se traduce). */
const REFERENCE_TAGS: Record<BaseLanguage, string> = { es: 'Español', en: 'English' };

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
export const BilingualReader = memo(function BilingualReader({
  lang,
  htmlDe,
  reference,
  referenceHtml,
  availableReferences,
  onReferenceChange,
  onTranslate,
  translating,
  translateError,
  difficultyLevel,
  germanOnly,
  onSelect,
}: Props) {
  const [mode, setMode] = useState<Mode>('bilingual');

  // El modo del usuario NO se sobrescribe mientras germanOnly (shadowing) está
  // activo: effectiveMode fuerza 'de' en la vista y, al desactivar el shadowing,
  // vuelve automáticamente al modo previo (bilingual/de/reference) sin side-effects.
  const effectiveMode: Mode = germanOnly ? 'de' : mode;
  const deRef = useRef<HTMLDivElement>(null);
  const refRef = useRef<HTMLDivElement>(null);
  // Clave de la última selección anunciada: pointerup y selectionchange pueden describir la
  // misma selección y solo debe emitirse una vez. Se borra al colapsar la selección.
  const lastKeyRef = useRef<string | null>(null);
  // Ratón con botón pulsado: mientras se arrastra no se anuncia desde selectionchange.
  const mouseDownRef = useRef(false);

  const modes: { key: Mode; label: string }[] = [
    { key: 'bilingual', label: t(lang, 'session.modeBilingual') },
    { key: 'de', label: t(lang, 'session.modeDeOnly') },
    { key: 'reference', label: t(lang, 'session.modeRefOnly') },
  ];

  // Un solo idioma de referencia: la columna no se puede cambiar, solo traducir el que falta.
  const missing: BaseLanguage | null =
    availableReferences.length === 0
      ? (REFERENCE_LANGUAGES.find((language) => language !== lang) ?? REFERENCE_LANGUAGES[0])
      : (REFERENCE_LANGUAGES.find((language) => !availableReferences.includes(language)) ?? null);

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
      // El vocabulario solo conoce dos idiomas ('de' | 'es'): la columna de referencia
      // ocupa siempre el hueco 'es', sea español o la traducción inglesa bajo demanda.
      let language: 'de' | 'es';
      if (refRef.current?.contains(container)) {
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
    // reference entra en las deps para que la selección se etiquete con la columna vigente.
  }, [onSelect, paintHighlight, reference]);

  // Clean up the highlight when the reader unmounts.
  useEffect(() => clearHighlight, [clearHighlight]);

  // Cambiar de idioma o recibir una traducción sustituye los nodos de la columna: el Range
  // guardado apuntaría a nodos muertos, así que el resaltado se descarta con el contenido.
  useEffect(() => {
    lastKeyRef.current = null;
    clearHighlight();
  }, [referenceHtml, htmlDe, reference, clearHighlight]);

  const renderHtml = (html: string) => (
    <div
      className="prose max-w-none break-words font-sans"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );

  const columnTag = (label: string, level?: string | null) => (
    <div className="mb-4 flex flex-wrap items-baseline gap-2">
      <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--bh-accent)]">
        {label}
      </span>
      {level && (
        <>
          <span aria-hidden="true" className="font-mono text-[10px] text-[var(--bh-border-strong)]">
            ·
          </span>
          <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--bh-muted)]">
            {level}
          </span>
        </>
      )}
    </div>
  );

  return (
    <div>
      {/* Barra del lector: en móvil queda fija bajo la cabecera (48 px) para alternar
          DE / Traducción en un toque mientras lees; en escritorio es estática. */}
      <div className="sticky top-12 z-20 -mx-4 mb-5 flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--bh-border)] bg-[var(--bh-bg)]/95 px-4 py-2.5 backdrop-blur sm:static sm:mx-0 sm:mb-6 sm:gap-3 sm:bg-transparent sm:px-0 sm:pb-3 sm:pt-0 sm:backdrop-blur-none">
        {germanOnly ? (
          <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--bh-muted)]">
            {t(lang, 'session.modeDeOnly')}
          </span>
        ) : (
          <div
            role="group"
            className="flex w-full overflow-hidden rounded-[3px] border border-[var(--bh-border-strong)] sm:w-auto"
          >
            {modes.map(({ key, label }, index) => (
              <button
                key={key}
                type="button"
                onClick={() => setMode(key)}
                aria-pressed={effectiveMode === key}
                className={`min-h-10 flex-1 px-2 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] transition-colors sm:min-h-0 sm:flex-initial sm:px-2.5 sm:tracking-[0.1em] ${
                  index > 0 ? 'border-l border-[var(--bh-border)]' : ''
                } ${
                  effectiveMode === key
                    ? 'bg-[var(--bh-surface-2)] text-[var(--bh-text)]'
                    : 'text-[var(--bh-muted)] hover:text-[var(--bh-text)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {availableReferences.length > 1 ? (
            <div
              role="group"
              aria-label={t(lang, 'session.reference')}
              className="flex overflow-hidden rounded-[3px] border border-[var(--bh-border-strong)]"
            >
              {availableReferences.map((language, index) => (
                <button
                  key={language}
                  type="button"
                  onClick={() => onReferenceChange(language)}
                  aria-pressed={reference === language}
                  className={`min-h-9 px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] transition-colors sm:min-h-0 sm:px-2.5 ${
                    index > 0 ? 'border-l border-[var(--bh-border)]' : ''
                  } ${
                    reference === language
                      ? 'bg-[var(--bh-accent)] text-[var(--bh-accent-fg)]'
                      : 'bg-[var(--bh-surface-2)] text-[var(--bh-muted)] hover:text-[var(--bh-text)]'
                  }`}
                >
                  {language.toUpperCase()}
                </button>
              ))}
            </div>
          ) : missing ? (
            <button
              type="button"
              onClick={() => onTranslate(missing)}
              disabled={translating !== null}
              className="bh-btn-outline min-h-9 gap-2 px-3 py-1.5 text-[10px] sm:min-h-0 sm:px-2.5"
            >
              <span
                aria-hidden="true"
                className={`h-[7px] w-[7px] border ${translating === missing ? 'border-[var(--bh-accent)] bg-[var(--bh-accent)]' : 'border-[var(--bh-accent)]'}`}
              />
              {translating === missing
                ? t(lang, 'session.translating')
                : missing === 'en'
                  ? lang === 'en'
                    ? 'Translate to English'
                    : 'Traducir a inglés'
                  : lang === 'en'
                    ? 'Translate to Spanish'
                    : 'Traducir a español'}
            </button>
          ) : null}
          {translateError && (
            <p role="alert" className="font-mono text-[10px] text-[var(--bh-accent)]">
              {translateError}
            </p>
          )}
        </div>
      </div>

      <div
        className={`grid grid-cols-1 ${effectiveMode === 'bilingual' ? 'lg:grid-cols-2' : ''}`}
      >
        {(effectiveMode === 'bilingual' || effectiveMode === 'de') && htmlDe && (
          <div ref={deRef} lang="de" className="min-w-0">
            <article
              className={`${effectiveMode === 'bilingual' ? 'border-b border-[var(--bh-border)] pb-8 lg:border-b-0 lg:border-r lg:pb-0 lg:pr-8' : ''}`}
            >
              {columnTag('Deutsch', difficultyLevel)}
              {renderHtml(htmlDe)}
            </article>
          </div>
        )}

        {effectiveMode !== 'de' && (
          <div ref={refRef} lang={reference} className="min-w-0">
            <article className={effectiveMode === 'bilingual' ? 'pt-8 lg:pt-0 lg:pl-8' : ''}>
              {columnTag(REFERENCE_TAGS[reference])}
              {referenceHtml ? (
                renderHtml(referenceHtml)
              ) : (
                <p className="max-w-prose text-sm text-[var(--bh-muted)]">
                  {availableReferences.length === 0
                    ? t(lang, 'session.noTranslation')
                    : t(lang, 'session.referenceMissing')}
                </p>
              )}
            </article>
          </div>
        )}
      </div>
    </div>
  );
});
