import { useEffect, useMemo, useState } from 'react';
import type { BaseLanguage } from '../lib/preferences';
import type { Session } from '../types/session';
import { t } from '../lib/i18n';
import { paginate } from '../lib/pagination';
import { Pagination } from './Pagination';
import { SessionCard } from './SessionCard';

interface Props {
  sessions: Session[];
  /** Idioma de la interfaz; por defecto 'es' (compatibilidad con llamadas antiguas). */
  lang?: BaseLanguage;
}

const PAGE_SIZE = 10;

/** Filtro activo sin coincidencias: texto local para no inventar claves compartidas. */
const NO_MATCHES: Record<BaseLanguage, string> = {
  es: 'Ninguna sesión coincide con el filtro.',
  en: 'No session matches the filter.',
};

const PILL_ACTIVE = 'bh-btn-primary min-h-9 shrink-0 px-3 py-1.5 text-[10px] sm:min-h-0 sm:px-2.5';
const PILL_IDLE = 'bh-btn-outline min-h-9 shrink-0 px-3 py-1.5 text-[10px] sm:min-h-0 sm:px-2.5';

/**
 * Feed: tira de filtros suiza (búsqueda mono + píldoras de tema) y retícula
 * Bauhaus de 2 columnas (1 en móvil), paginada de 10 en 10.
 */
export function SessionList({ sessions, lang = 'es' }: Props) {
  const [query, setQuery] = useState('');
  const [selectedTopic, setSelectedTopic] = useState<string | null>(null);
  const [page, setPage] = useState(1);

  // Topics derivados de los datos (estables mientras no cambie la lista),
  // ordenados alfabéticamente. Sustituye a una lista hardcoded que se quedaba
  // stale conforme el feed añadía temas nuevos.
  const topics = useMemo(
    () => Array.from(new Set(sessions.map((s) => s.topic))).sort(),
    [sessions],
  );

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return sessions.filter((session) => {
      if (selectedTopic && session.topic !== selectedTopic) return false;
      if (!needle) return true;
      return [session.titleEs, session.titleEn ?? '', session.titleDe, session.topic]
        .join(' ')
        .toLowerCase()
        .includes(needle);
    });
  }, [sessions, query, selectedTopic]);

  // Reset to page 1 whenever the filters change.
  useEffect(() => {
    setPage(1);
  }, [query, selectedTopic]);

  const {
    items: pageItems,
    page: currentPage,
    totalPages,
    from,
    to,
    total,
  } = paginate(filtered, page, PAGE_SIZE);

  return (
    <div>
      <div className="mb-5 flex flex-col gap-3 border-b border-[var(--bh-border)] pb-3 sm:mb-6 lg:flex-row lg:items-center lg:justify-between lg:border-y lg:py-3">
        <div className="flex w-full items-center gap-3 lg:w-auto">
          <label className="relative block w-full lg:w-80">
            <span className="sr-only">{t(lang, 'common.search')}</span>
            <span
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 font-mono text-sm text-[var(--bh-muted)] sm:text-[11px]"
            >
              ⌕
            </span>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t(lang, 'feed.searchPlaceholder')}
              className="h-10 w-full rounded-[3px] border border-[var(--bh-border-strong)] bg-[var(--bh-surface)] py-0 pl-9 pr-3 font-mono text-base tracking-[0.02em] text-[var(--bh-text)] placeholder:text-[var(--bh-muted)] focus:border-[var(--bh-accent)] focus:outline-none sm:h-9 sm:text-[11px] sm:tracking-[0.04em]"
            />
          </label>
          {total > 0 && (
            <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--bh-muted)]">
              {from}–{to} / {total}
            </span>
          )}
        </div>

        {/* En móvil: carrusel horizontal de 1 fila para que las sesiones aparezcan
            inmediatamente arriba del pliegue; desde sm: retícula envuelta completa. */}
        <div className="no-scrollbar -mx-4 flex flex-nowrap items-center gap-1.5 overflow-x-auto px-4 py-0.5 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:py-0">
          <button
            type="button"
            onClick={() => setSelectedTopic(null)}
            aria-pressed={selectedTopic === null}
            className={selectedTopic === null ? PILL_ACTIVE : PILL_IDLE}
          >
            {t(lang, 'feed.filterAll')}
          </button>
          {topics.map((topic) => (
            <button
              key={topic}
              type="button"
              onClick={() => setSelectedTopic(topic)}
              aria-pressed={selectedTopic === topic}
              className={selectedTopic === topic ? PILL_ACTIVE : PILL_IDLE}
            >
              {topic}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="bh-card flex flex-col items-start gap-2 px-5 py-10">
          <span className="bh-led" aria-hidden="true" />
          <p className="font-display text-lg font-semibold text-[var(--bh-text)]">
            {sessions.length === 0 ? t(lang, 'feed.empty') : NO_MATCHES[lang]}
          </p>
          {sessions.length === 0 && (
            <p className="max-w-md text-sm leading-relaxed text-[var(--bh-muted)]">
              {t(lang, 'feed.emptyHint')}
            </p>
          )}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {pageItems.map((session) => (
              <SessionCard
                key={`${session.date}-${session.topic}`}
                session={session}
                lang={lang}
              />
            ))}
          </div>

          <Pagination
            page={currentPage}
            totalPages={totalPages}
            onChange={setPage}
            lang={lang}
          />
        </>
      )}
    </div>
  );
}
