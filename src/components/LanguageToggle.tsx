import { useState } from 'react';
import type { BaseLanguage } from '../lib/preferences';

export interface LanguageToggleProps {
  /** Base language the server is rendering right now. */
  currentLang: BaseLanguage;
}

/** Fixed picker order: Spanish first, English second. */
const LANGUAGES: readonly BaseLanguage[] = ['es', 'en'];

/** Short labels (Bauhaus: uppercase monospace) and accessible name. */
const LABELS: Record<BaseLanguage, { short: string; title: string }> = {
  es: { short: 'ES', title: 'Español' },
  en: { short: 'EN', title: 'English' },
};

/**
 * Base-language picker for the UI, the compact sibling of ThemeToggle.
 *
 * Writes the preference to `PUT /api/preferences` (validates it, stores it in
 * `app_settings` and sets the `germar_lang` cookie), then reloads the page: the
 * server resolves the language (SSR) and all islands start already in the new
 * language, with no duplicated client state.
 *
 * While saving, both buttons are disabled and the pressed one gets a very subtle
 * press effect: the width is fixed (min-w), so there is no layout shift.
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
      // SSR + islands re-render in the chosen language.
      window.location.reload();
    } catch {
      // Without a reload there is no new language: the picker is re-enabled.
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
