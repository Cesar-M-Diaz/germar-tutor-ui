import { useState, useEffect, useCallback } from 'react';
import type { Stats, DayActivity } from '../types/stats';

interface Props {
  initialStats: Stats;
}

const WEEKDAYS = ['do', 'lu', 'ma', 'mi', 'ju', 'vi', 'sá'];

/** Mapa de los últimos 7 días (más reciente primero) a celdas, rellenando huecos. */
function buildWeekGrid(last7: DayActivity[], now: number): DayActivity[] {
  const byDay = new Map(last7.map((d) => [d.day, d]));
  const out: DayActivity[] = [];
  const d = new Date(now);
  for (let i = 0; i < 7; i++) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const key = `${y}-${m}-${day}`;
    out.push(byDay.get(key) ?? { day: key, words_added: 0, reviews: 0 });
    d.setDate(d.getDate() - 1);
  }
  return out; // hoy primero
}

export function StatsPanel({ initialStats }: Props) {
  const [stats, setStats] = useState<Stats>(initialStats);

  const refresh = useCallback(async () => {
    const res = await fetch('/api/stats');
    if (res.ok) setStats(await res.json());
  }, []);

  // Refresca cuando el PracticeDeck completa un repaso (evento custom).
  useEffect(() => {
    const handler = () => refresh();
    window.addEventListener('practice:activity', handler);
    return () => window.removeEventListener('practice:activity', handler);
  }, [refresh]);

  const week = buildWeekGrid(stats.last7Days, Date.now()); // hoy a la izquierda

  return (
    <div className="mb-8 grid gap-4 sm:grid-cols-[auto_1fr]">
      {/* Racha */}
      <div className="flex items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-900 px-5 py-4 light:border-zinc-200 light:bg-white">
        <span className="text-3xl" role="img" aria-label="fuego">🔥</span>
        <div>
          <div className="text-2xl font-bold leading-none">{stats.streak}</div>
          <div className="text-xs text-zinc-400 light:text-zinc-500">
            día{stats.streak === 1 ? '' : 's'} de racha
          </div>
        </div>
      </div>

      {/* Totales + mini-calendario */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900 px-5 py-4 light:border-zinc-200 light:bg-white">
        <div className="mb-3 flex gap-6 text-sm">
          <div>
            <span className="text-lg font-bold text-zinc-100 light:text-zinc-900">{stats.totalWords}</span>
            <span className="ml-1 text-zinc-400 light:text-zinc-500">palabras</span>
          </div>
          <div>
            <span className="text-lg font-bold text-zinc-100 light:text-zinc-900">{stats.totalReviews}</span>
            <span className="ml-1 text-zinc-400 light:text-zinc-500">repasos</span>
          </div>
        </div>
        <div className="flex justify-between gap-1">
          {week.map((d) => {
            const active = d.words_added + d.reviews > 0;
            const date = new Date(d.day + 'T00:00:00');
            const wd = WEEKDAYS[date.getDay()];
            return (
              <div key={d.day} className="flex flex-1 flex-col items-center gap-1">
                <div
                  className={`flex h-8 w-full items-center justify-center rounded text-xs font-semibold ${
                    active
                      ? 'bg-emerald-600 text-white'
                      : 'bg-zinc-800 text-zinc-600 light:bg-zinc-100 light:text-zinc-400'
                  }`}
                  title={`${d.day}: ${d.words_added} palabra(s), ${d.reviews} repaso(s)`}
                >
                  {d.words_added + d.reviews}
                </div>
                <span className="text-[10px] text-zinc-500 light:text-zinc-400">{wd}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
