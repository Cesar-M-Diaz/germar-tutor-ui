import type { Session } from '../types/session';

interface Props {
  session: Session;
}

export function SessionCard({ session }: Props) {
  const weekday = new Date(session.date).toLocaleDateString('es-ES', { weekday: 'long' });

  return (
    <a
      href={`/session/${session.date}/${session.topic}/`}
      className="block rounded-lg border border-zinc-800 bg-zinc-900 p-5 transition hover:border-zinc-600 light:border-zinc-200 light:bg-white light:hover:border-zinc-400"
    >
      <div className="mb-2 flex items-center justify-between">
        <span className="text-sm font-medium text-zinc-400 capitalize light:text-zinc-500">
          {weekday}, {session.date}
        </span>
        <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-300 light:bg-zinc-100 light:text-zinc-600">
          {session.topic}
        </span>
      </div>
      <h2 className="mb-1 text-lg font-semibold">{session.titleEs}</h2>
      <p className="mb-3 text-zinc-400 light:text-zinc-500">{session.titleDe}</p>
      <div className="flex items-center gap-4 text-sm text-zinc-500 light:text-zinc-400">
        <span>{session.audioFiles.length} parte(s) de audio</span>
        {session.wordCount ? <span>{session.wordCount} palabras</span> : null}
      </div>
    </a>
  );
}
