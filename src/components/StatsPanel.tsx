import { useState, useEffect, useCallback, useMemo } from 'react';
import type { Stats, DayActivity } from '../types/stats';
import type { BaseLanguage } from '../lib/preferences';
import { formatShortWeekday, formatWeekday, t } from '../lib/i18n';

interface Props {
  initialStats: Stats;
  /** Base language of the UI; defaults to Spanish so older callers keep working. */
  lang?: BaseLanguage;
}

/**
 * Two labels that the shared dictionary (src/lib/i18n.ts, another workstream)
 * does not expose yet. Kept bilingual here so the telemetry is not left half-done.
 */
const COPY: Record<BaseLanguage, { panel: string; reviews: string }> = {
  es: { panel: 'Estadísticas', reviews: 'Repasos' },
  en: { panel: 'Stats', reviews: 'Reviews' },
};

interface WeekCell {
  day: string;
  weekday: number;
  words: number;
  reviews: number;
  future: boolean;
}

function localDayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Current week (Monday → Sunday) crossed with the last 7 days of activity.
 * Future days have no data yet, so they are drawn dimmed.
 */
function buildWeekGrid(last7: DayActivity[], now: number): WeekCell[] {
  const byDay = new Map(last7.map((d) => [d.day, d]));
  const today = new Date(now);
  const todayKey = localDayKey(today);
  const offset = (today.getDay() + 6) % 7; // 0 = Monday
  const monday = new Date(today);
  monday.setDate(today.getDate() - offset);

  const cells: WeekCell[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    const key = localDayKey(d);
    const entry = byDay.get(key);
    cells.push({
      day: key,
      weekday: d.getDay(),
      words: entry?.words_added ?? 0,
      reviews: entry?.reviews ?? 0,
      future: key > todayKey,
    });
  }
  return cells;
}

export function StatsPanel({ initialStats, lang = 'es' }: Props) {
  const [stats, setStats] = useState<Stats>(initialStats);

  const refresh = useCallback(async () => {
    const res = await fetch('/api/stats');
    if (res.ok) setStats(await res.json());
  }, []);

  // Refreshes when the PracticeDeck completes a review (custom event).
  useEffect(() => {
    const handler = () => refresh();
    window.addEventListener('practice:activity', handler);
    return () => window.removeEventListener('practice:activity', handler);
  }, [refresh]);

  const week = useMemo(() => buildWeekGrid(stats.last7Days, Date.now()), [stats.last7Days]);
  const copy = COPY[lang];
  const todayKey = localDayKey(new Date());
  const practicedToday =
    stats.practicedToday ||
    week.some((cell) => cell.day === todayKey && cell.words + cell.reviews > 0);

  return (
    <aside className="bh-card overflow-hidden" aria-label={copy.panel}>
      <header className="flex items-center justify-between gap-2 border-b border-[var(--bh-border)] bg-[var(--bh-surface-2)] px-4 py-2">
        <span className="font-mono text-[10px] font-medium uppercase tracking-[0.2em] text-[var(--bh-muted)]">
          {copy.panel}
        </span>
        <span className={practicedToday ? 'bh-led-green' : 'bh-led opacity-30'} aria-hidden="true" />
      </header>

      <div className="p-4 sm:p-5">
        {/* Streak */}
        <div className="flex items-baseline justify-between gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--bh-muted)]">
            {t(lang, 'practice.streak')}
          </span>
          <span className="font-mono text-[10px] tabular-nums text-[var(--bh-muted)]">
            {t(lang, 'practice.streakDays', { count: stats.streak })}
          </span>
        </div>
        <div className="mt-1 flex items-end gap-3">
          <span className="font-display text-5xl font-semibold leading-none tabular-nums text-[var(--bh-text)]">
            {stats.streak}
          </span>
          <span
            className={practicedToday ? 'bh-led-green mb-2' : 'bh-led mb-2 opacity-25'}
            aria-hidden="true"
          />
          <span className="sr-only">
            {practicedToday ? t(lang, 'common.yes') : t(lang, 'common.no')}
          </span>
        </div>

        {/* LED matrix of the current week (Monday → Sunday). */}
        <div className="mt-6">
          <div className="grid grid-cols-7 gap-1" role="list">
            {week.map((cell) => {
              const active = !cell.future && cell.words + cell.reviews > 0;
              const title = `${cell.day} · ${cell.words} + ${cell.reviews}`;
              return (
                <div
                  key={cell.day}
                  role="listitem"
                  aria-label={`${formatWeekday(lang, cell.weekday)} ${title}`}
                  className="flex flex-col items-center gap-1"
                >
                  <span
                    className={
                      active
                        ? 'flex aspect-square w-full items-center justify-center rounded-[2px] bg-vermilion font-mono text-[10px] font-semibold tabular-nums text-[var(--bh-accent-fg)]'
                        : 'flex aspect-square w-full items-center justify-center rounded-[2px] border border-[var(--bh-border)] bg-[var(--bh-surface-2)] font-mono text-[10px] tabular-nums text-[var(--bh-muted)]'
                    }
                  >
                    {cell.words + cell.reviews > 0 ? cell.words + cell.reviews : '·'}
                  </span>
                  <span
                    aria-hidden="true"
                    className="font-mono text-[9px] uppercase tracking-[0.06em] text-[var(--bh-muted)]"
                  >
                    {formatShortWeekday(lang, cell.weekday)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Totals */}
        <dl className="mt-6 grid grid-cols-2 gap-3 border-t border-[var(--bh-border)] pt-4">
          <div>
            <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--bh-muted)]">
              {t(lang, 'practice.totalWords')}
            </dt>
            <dd className="mt-0.5 font-display text-2xl font-semibold tabular-nums text-[var(--bh-text)]">
              {stats.totalWords}
            </dd>
          </div>
          <div className="border-l border-[var(--bh-border)] pl-3">
            <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--bh-muted)]">
              {copy.reviews}
            </dt>
            <dd className="mt-0.5 font-display text-2xl font-semibold tabular-nums text-[var(--bh-text)]">
              {stats.totalReviews}
            </dd>
          </div>
        </dl>
      </div>
    </aside>
  );
}
