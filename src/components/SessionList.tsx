import { useMemo, useState, useEffect } from 'react';
import type { Session } from '../types/session';
import { SessionCard } from './SessionCard';
import { Pagination } from './Pagination';
import { paginate } from '../lib/pagination';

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

  const { items: pageItems, page: currentPage, totalPages } = paginate(filtered, page, PAGE_SIZE);

  const activeBtn = 'bg-zinc-100 text-zinc-900 light:bg-zinc-900 light:text-white';
  const inactiveBtn = 'bg-zinc-800 text-zinc-300 light:bg-zinc-100 light:text-zinc-600';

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

          <Pagination page={currentPage} totalPages={totalPages} onChange={setPage} />
        </>
      )}
    </div>
  );
}

