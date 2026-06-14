import { useMemo } from 'react';
import type { Session } from '../types/session';

interface Props {
  session: Session;
}

export function BilingualReader({ session }: Props) {
  const paragraphs = useMemo(() => {
    const esLines = session.textEs.split('\n').filter(Boolean);
    const deLines = session.textDe.split('\n').filter(Boolean);
    const count = Math.min(esLines.length, deLines.length);
    return Array.from({ length: count }, (_, i) => ({
      es: esLines[i].trim(),
      de: deLines[i].trim(),
    }));
  }, [session]);

  return (
    <article className="mx-auto max-w-3xl">
      <header className="mb-8">
        <p className="mb-2 text-sm font-medium text-zinc-400">{session.date} · {session.topic}</p>
        <h1 className="mb-3 text-2xl font-bold sm:text-3xl">{session.titleEs}</h1>
        <h2 className="text-xl text-zinc-400 sm:text-2xl">{session.titleDe}</h2>
      </header>

      <section className="space-y-6">
        {paragraphs.map((p, idx) => (
          <div
            key={idx}
            className="rounded-lg border border-zinc-800 bg-zinc-900 p-4 sm:p-5"
          >
            <p className="mb-2 text-zinc-100">{p.es}</p>
            <p className="text-zinc-400">{p.de}</p>
          </div>
        ))}
      </section>
    </article>
  );
}
