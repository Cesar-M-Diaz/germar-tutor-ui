import type { BaseLanguage } from '../lib/preferences';
import type { Session } from '../types/session';
import { t } from '../lib/i18n';

interface Props {
  session: Session;
  /** Idioma de la interfaz; por defecto 'es' (compatibilidad con llamadas antiguas). */
  lang?: BaseLanguage;
}

/** Abreviaturas fijas: evitar toLocaleDateString, que puede diferir entre SSR y cliente. */
const MONTHS: Record<BaseLanguage, readonly string[]> = {
  es: ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'],
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
};

/** dd mmm yyyy determinista (sin depender de la zona horaria del servidor). */
function formatDate(lang: BaseLanguage, iso: string): string {
  const [year, month, day] = iso.split('-').map(Number);
  if (!year || !month || !day) return iso;
  const monthLabel = MONTHS[lang][month - 1] ?? String(month).padStart(2, '0');
  return `${String(day).padStart(2, '0')} ${monthLabel} ${year}`;
}

/** Etiqueta DE·ES / DE·EN / DE·ES/EN según los textos de referencia que existen en disco. */
function languageBadge(session: Session): string {
  const available =
    session.availableBaseLanguages && session.availableBaseLanguages.length > 0
      ? session.availableBaseLanguages
      : (['es', 'en'] as const).filter((code) => Boolean(session.textFiles?.[code]));
  const hasEs = available.includes('es');
  const hasEn = available.includes('en');
  if (hasEs && hasEn) return 'DE·ES/EN';
  return hasEn ? 'DE·EN' : 'DE·ES';
}

/**
 * Tarjeta del feed: tema + fecha en mono, título en el idioma base del usuario,
 * subtítulo alemán y telemetría (idiomas, palabras, audio) en el pie.
 */
export function SessionCard({ session, lang = 'es' }: Props) {
  const primaryTitle =
    lang === 'en'
      ? session.titleEn || session.titleEs
      : session.titleEs || session.titleEn || session.titleDe;
  const audioParts = session.audioFiles.length;

  return (
    <a
      href={`/session/${session.date}/${session.topic}/`}
      className="bh-card group flex flex-col gap-3.5 p-4 transition-colors hover:border-[var(--bh-accent)] active:border-[var(--bh-accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--bh-accent)] sm:gap-4 sm:p-5"
    >
      <div className="flex items-center justify-between gap-3">
        <span className="bh-tag-accent max-w-[70%] truncate">{session.topic}</span>
        <time
          dateTime={session.date}
          className="shrink-0 font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--bh-muted)]"
        >
          {formatDate(lang, session.date)}
        </time>
      </div>

      <div>
        <h2 className="font-display text-lg font-semibold leading-snug tracking-[-0.01em] text-[var(--bh-text)] transition-colors group-hover:text-[var(--bh-accent)]">
          {primaryTitle}
        </h2>
        <p className="mt-1.5 text-sm leading-relaxed text-[var(--bh-muted)]">{session.titleDe}</p>
      </div>

      <div className="mt-auto flex items-end justify-between gap-3 border-t border-[var(--bh-border)] pt-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--bh-accent)]">
            {languageBadge(session)}
          </span>
          <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--bh-muted)]">
            {session.wordCount ? `${t(lang, 'feed.words', { count: session.wordCount })} · ` : ''}
            {t(lang, 'feed.audioParts', { count: audioParts })}
          </span>
        </div>
        <span
          aria-hidden="true"
          className="shrink-0 font-mono text-sm leading-none text-[var(--bh-accent)] transition-transform duration-150 group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
        >
          ↗
        </span>
      </div>
    </a>
  );
}
