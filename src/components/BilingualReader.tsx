import { useState } from 'react';

interface Props {
  htmlEs: string | null;
  htmlDe: string | null;
}

type Mode = 'bilingual' | 'de' | 'es';

const MODES: { key: Mode; label: string }[] = [
  { key: 'bilingual', label: 'Bilingue' },
  { key: 'de', label: 'Solo aleman' },
  { key: 'es', label: 'Solo espanol' },
];

export function BilingualReader({ htmlEs, htmlDe }: Props) {
  const [mode, setMode] = useState<Mode>('bilingual');

  const renderHtml = (html: string) => (
    <div
      className="prose prose-invert max-w-none"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );

  return (
    <div>
      <div className="mb-4 flex gap-2">
        {MODES.map(({ key, label }) => (
          <button
            key={key}
            onClick={() => setMode(key)}
            className={`rounded-md px-3 py-1 text-sm ${
              mode === key
                ? 'bg-zinc-100 text-zinc-900'
                : 'bg-zinc-800 text-zinc-300'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div
        className={`grid gap-6 ${
          mode === 'bilingual' ? 'lg:grid-cols-2' : 'grid-cols-1'
        }`}
      >
        {(mode === 'bilingual' || mode === 'de') && htmlDe && (
          <article className="rounded-lg border border-zinc-800 bg-zinc-900 p-6">
            <h3 className="mb-4 text-sm font-semibold uppercase tracking-wide text-zinc-500">
              Aleman
            </h3>
            {renderHtml(htmlDe)}
          </article>
        )}
        {(mode === 'bilingual' || mode === 'es') && htmlEs && (
          <article className="rounded-lg border border-zinc-800 bg-zinc-900 p-6">
            <h3 className="mb-4 text-sm font-semibold uppercase tracking-wide text-zinc-500">
              Espanol
            </h3>
            {renderHtml(htmlEs)}
          </article>
        )}
      </div>
    </div>
  );
}
