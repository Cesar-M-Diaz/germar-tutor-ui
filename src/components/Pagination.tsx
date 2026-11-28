import type { BaseLanguage } from '../lib/preferences';
import { t } from '../lib/i18n';
import { buildPageWindow } from '../lib/pagination';

interface Props {
  page: number;
  totalPages: number;
  onChange: (page: number) => void;
  /** Idioma de las etiquetas; por defecto 'es' (compatibilidad con /admin). */
  lang?: BaseLanguage;
}

/** Base común: mono, mayúsculas, 3 px de radio y alto fijo (sin saltos entre páginas). */
const BUTTON_BASE =
  'inline-flex h-8 items-center justify-center rounded-[3px] px-2 py-1.5 font-mono text-[10px] font-semibold uppercase leading-none tracking-[0.1em] transition-colors disabled:cursor-not-allowed disabled:opacity-40';

/**
 * Numbered pagination control. Renders nothing when everything fits on a single
 * page, so callers never have to guard it themselves.
 */
export function Pagination({ page, totalPages, onChange, lang = 'es' }: Props) {
  if (totalPages <= 1) return null;

  const pageNumbers = buildPageWindow(page, totalPages);

  return (
    <nav
      className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--bh-border)] pt-4"
      aria-label={t(lang, 'common.page', { page, total: totalPages })}
    >
      <button
        type="button"
        onClick={() => onChange(page - 1)}
        disabled={page === 1}
        className={`${BUTTON_BASE} bh-btn-outline px-3`}
      >
        ← {t(lang, 'common.prev')}
      </button>

      <div className="flex flex-wrap items-center justify-center gap-1.5">
        {pageNumbers.map((number, index) =>
          number === null ? (
            <span
              key={`gap-${index}`}
              aria-hidden="true"
              className="px-1 font-mono text-[11px] text-[var(--bh-muted)]"
            >
              …
            </span>
          ) : (
            <button
              key={number}
              type="button"
              onClick={() => onChange(number)}
              aria-current={number === page ? 'page' : undefined}
              aria-label={t(lang, 'common.page', { page: number, total: totalPages })}
              className={`${BUTTON_BASE} ${number === page ? 'bh-btn-primary' : 'bh-btn-outline'} min-w-8 px-2`}
            >
              {number}
            </button>
          ),
        )}
      </div>

      <button
        type="button"
        onClick={() => onChange(page + 1)}
        disabled={page === totalPages}
        className={`${BUTTON_BASE} bh-btn-outline px-3`}
      >
        {t(lang, 'common.next')} →
      </button>
    </nav>
  );
}
