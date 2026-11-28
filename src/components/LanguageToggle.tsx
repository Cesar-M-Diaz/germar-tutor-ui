import { useState } from 'react';
import type { BaseLanguage } from '../lib/preferences';

export interface LanguageToggleProps {
  /** Idioma base que está renderizando el servidor ahora mismo. */
  currentLang: BaseLanguage;
}

/** Orden fijo del selector: español primero, inglés después. */
const LANGUAGES: readonly BaseLanguage[] = ['es', 'en'];

/** Etiquetas cortas (Bauhaus: mayúsculas monoespaciadas) y nombre accesible. */
const LABELS: Record<BaseLanguage, { short: string; title: string }> = {
  es: { short: 'ES', title: 'Español' },
  en: { short: 'EN', title: 'English' },
};

/**
 * Selector de idioma base de la interfaz, hermano compacto de ThemeToggle.
 *
 * Escribe la preferencia en `PUT /api/preferences` (valida, guarda en
 * `app_settings` y deja la cookie `germar_lang`) y recarga la página: el
 * idioma lo resuelve el servidor (SSR) y todos los islands arrancan ya en el
 * idioma nuevo, sin estado duplicado en cliente.
 *
 * Mientras guarda, ambos botones quedan deshabilitados y el pulsado pulsa muy
 * suavemente: el ancho es fijo (min-w), así que no hay salto de layout.
 */
export function LanguageToggle({ currentLang }: LanguageToggleProps) {
  const [pending, setPending] = useState<BaseLanguage | null>(null);
  const [failed, setFailed] = useState(false);

  const busy = pending !== null;
  const isSpanish = currentLang === 'es';
  const copy = isSpanish
    ? { group: 'Idioma', error: 'No se pudo cambiar el idioma.' }
    : { group: 'Language', error: 'Could not change the language.' };

  const selectLanguage = async (next: BaseLanguage) => {
    if (next === currentLang || busy) return;

    setPending(next);
    setFailed(false);

    try {
      const response = await fetch('/api/preferences', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseLanguage: next }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      // SSR + islands vuelven a renderizar en el idioma elegido.
      window.location.reload();
    } catch {
      // Sin recarga no hay idioma nuevo: se rehabilita el selector.
      setPending(null);
      setFailed(true);
    }
  };

  return (
    <div
      role="group"
      aria-label={copy.group}
      aria-busy={busy}
      className={`inline-flex shrink-0 items-stretch overflow-hidden rounded-[3px] border bg-[var(--bh-surface-2)] ${
        failed ? 'border-[var(--bh-accent)]' : 'border-[var(--bh-border-strong)]'
      }`}
    >
      {LANGUAGES.map((language) => {
        const isCurrent = language === currentLang;
        return (
          <button
            key={language}
            type="button"
            onClick={() => {
              void selectLanguage(language);
            }}
            disabled={busy || isCurrent}
            aria-pressed={isCurrent}
            aria-label={LABELS[language].title}
            title={LABELS[language].title}
            className={[
              'inline-flex min-h-9 min-w-[2.1rem] items-center justify-center px-2 py-1.5 font-mono text-[10px] font-semibold uppercase leading-none tracking-[0.12em] transition-colors sm:min-h-0 sm:min-w-[1.95rem] sm:py-2',
              language === 'en' ? 'border-l border-[var(--bh-border)]' : '',
              isCurrent
                ? 'bg-[var(--bh-accent)] text-[var(--bh-accent-fg)]'
                : 'text-[var(--bh-muted)] hover:bg-[var(--bh-accent-soft)] hover:text-[var(--bh-accent)] disabled:cursor-wait',
              pending === language ? 'animate-pulse' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            {LABELS[language].short}
          </button>
        );
      })}
      <span role="status" aria-live="polite" className="sr-only">
        {failed ? copy.error : ''}
      </span>
    </div>
  );
}
