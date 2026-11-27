import { buildPageWindow } from '../lib/pagination';

interface Props {
  page: number;
  totalPages: number;
  onChange: (page: number) => void;
}

/**
 * Numbered pagination control. Renders nothing when everything fits on a single
 * page, so callers never have to guard it themselves.
 */
export function Pagination({ page, totalPages, onChange }: Props) {
  if (totalPages <= 1) return null;

  const pageNumbers = buildPageWindow(page, totalPages);

  return (
    <nav
      className="mt-8 flex flex-wrap items-center justify-center gap-2"
      aria-label="Paginación"
    >
      <button
        onClick={() => onChange(page - 1)}
        disabled={page === 1}
        className="rounded-md px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-30 light:text-zinc-700 light:hover:bg-zinc-100"
      >
        ← Anterior
      </button>

      {pageNumbers.map((n, i) =>
        n === null ? (
          <span key={`gap-${i}`} className="px-1 text-zinc-600">
            …
          </span>
        ) : (
          <button
            key={n}
            onClick={() => onChange(n)}
            aria-current={n === page ? 'page' : undefined}
            className={`min-w-[2rem] rounded-md px-2 py-1.5 text-sm ${
              n === page
                ? 'bg-indigo-500 font-semibold text-white'
                : 'text-zinc-300 hover:bg-zinc-800 light:text-zinc-700 light:hover:bg-zinc-100'
            }`}
          >
            {n}
          </button>
        ),
      )}

      <button
        onClick={() => onChange(page + 1)}
        disabled={page === totalPages}
        className="rounded-md px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-30 light:text-zinc-700 light:hover:bg-zinc-100"
      >
        Siguiente →
      </button>
    </nav>
  );
}
