import { useMemo, useState, useEffect } from 'react';
import type { Session } from '../types/session';
import { SessionCard } from './SessionCard';

interface Props {
  sessions: Session[];
}

const PAGE_SIZE = 10;

export function SessionList({ sessions }: Props) {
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
    return sessions.filter((s) => {
      const matchesTopic = selectedTopic ? s.topic === selectedTopic : true;
      const matchesQuery = query
        ? `${s.titleEs} ${s.titleDe}`.toLowerCase().includes(query.toLowerCase())
        : true;
      return matchesTopic && matchesQuery;
    });
  }, [sessions, query, selectedTopic]);

  // Reset to page 1 whenever the filters change.
  useEffect(() => {
    setPage(1);
  }, [query, selectedTopic]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const start = (currentPage - 1) * PAGE_SIZE;
  const pageItems = filtered.slice(start, start + PAGE_SIZE);

  const activeBtn = 'bg-zinc-100 text-zinc-900 light:bg-zinc-900 light:text-white';
  const inactiveBtn = 'bg-zinc-800 text-zinc-300 light:bg-zinc-100 light:text-zinc-600';

  // Compact page-number window around the current page (e.g. 1 … 4 5 [6] 7 8 … 12).
  const pageNumbers = buildPageWindow(currentPage, totalPages);

  return (
    <div>
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar por titulo..."
          className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-4 py-2 text-zinc-100 placeholder-zinc-500 sm:w-72 light:border-zinc-300 light:bg-white light:text-zinc-900 light:placeholder-zinc-400"
        />
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setSelectedTopic(null)}
            className={`rounded-full px-3 py-1.5 text-sm ${selectedTopic === null ? activeBtn : inactiveBtn}`}
          >
            Todos
          </button>
          {topics.map((topic) => (
            <button
              key={topic}
              onClick={() => setSelectedTopic(topic)}
              className={`rounded-full px-3 py-1.5 text-sm ${selectedTopic === topic ? activeBtn : inactiveBtn}`}
            >
              {topic}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <p className="text-zinc-500 light:text-zinc-400">No se encontraron sesiones.</p>
      ) : (
        <>
          <div className="grid gap-4">
            {pageItems.map((session) => (
              <SessionCard key={`${session.date}-${session.topic}`} session={session} />
            ))}
          </div>

          {totalPages > 1 && (
            <nav className="mt-8 flex flex-wrap items-center justify-center gap-2" aria-label="Paginación">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                className="rounded-md px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-30 light:text-zinc-700 light:hover:bg-zinc-100"
              >
                ← Anterior
              </button>

              {pageNumbers.map((n, i) =>
                n === null ? (
                  <span key={`gap-${i}`} className="px-1 text-zinc-600">…</span>
                ) : (
                  <button
                    key={n}
                    onClick={() => setPage(n)}
                    aria-current={n === currentPage ? 'page' : undefined}
                    className={`min-w-[2rem] rounded-md px-2 py-1.5 text-sm ${
                      n === currentPage
                        ? 'bg-indigo-500 font-semibold text-white'
                        : 'text-zinc-300 hover:bg-zinc-800 light:text-zinc-700 light:hover:bg-zinc-100'
                    }`}
                  >
                    {n}
                  </button>
                ),
              )}

              <button
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                className="rounded-md px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-30 light:text-zinc-700 light:hover:bg-zinc-100"
              >
                Siguiente →
              </button>
            </nav>
          )}
        </>
      )}
    </div>
  );
}

/**
 * Build a compact list of page numbers with ellipsis gaps, e.g. for page 6 of 12:
 *   [1, null, 4, 5, 6, 7, 8, null, 12]
 * `null` marks where an ellipsis should render.
 */
function buildPageWindow(current: number, total: number): Array<number | null> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const result: Array<number | null> = [];
  const windowStart = Math.max(2, current - 2);
  const windowEnd = Math.min(total - 1, current + 2);

  result.push(1);
  if (windowStart > 2) result.push(null);
  for (let n = windowStart; n <= windowEnd; n++) result.push(n);
  if (windowEnd < total - 1) result.push(null);
  result.push(total);
  return result;
}
