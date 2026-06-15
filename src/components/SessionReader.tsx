import { SessionProvider } from './SessionContext';
import { StudyHeaderControls } from './StudyHeaderControls';
import { ThemeToggle } from './ThemeToggle';
import { SessionController } from './SessionController';
import { AudioPlayer } from './AudioPlayer';

interface Props {
  title: string;
  htmlEs: string | null;
  htmlDe: string | null;
  htmlResearch: string | null;
  sessionDate: string;
  sessionTopic: string;
  audioUrls: string[];
}

export function SessionReader({
  title,
  htmlEs,
  htmlDe,
  htmlResearch,
  sessionDate,
  sessionTopic,
  audioUrls,
}: Props) {
  return (
    <SessionProvider>
      <div className="min-h-screen">
        <header className="sticky top-0 z-10 border-b border-zinc-800 bg-zinc-950/90 px-6 py-4 backdrop-blur light:border-zinc-200 light:bg-white/90">
          <div className="mx-auto flex max-w-6xl items-center justify-between">
            <a href="/" className="text-xl font-bold">German Learning Feed</a>
            <div className="flex items-center gap-2">
              <StudyHeaderControls />
              <ThemeToggle />
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-6xl px-6 py-8 pb-32">
          <div className="mb-6">
            <a href="/" className="text-sm text-zinc-400 hover:text-zinc-200">
              Volver al inicio
            </a>
          </div>

          <header className="mb-8">
            <div className="mb-2 text-sm text-zinc-400">{sessionDate} · {sessionTopic}</div>
            <h1 className="mb-2 text-3xl font-bold">{title}</h1>
          </header>

          <SessionController
            htmlEs={htmlEs}
            htmlDe={htmlDe}
            sessionDate={sessionDate}
            sessionTopic={sessionTopic}
          />

          {htmlResearch && (
            <details className="mt-8 rounded-lg border border-zinc-800 bg-zinc-900 light:border-zinc-200 light:bg-white">
              <summary className="cursor-pointer p-4 font-semibold">Ver research log</summary>
              <div
                className="prose prose-invert max-w-none border-t border-zinc-800 p-4 light:prose light:border-zinc-200"
                dangerouslySetInnerHTML={{ __html: htmlResearch }}
              />
            </details>
          )}

          <AudioPlayer urls={audioUrls} />
        </main>
      </div>
    </SessionProvider>
  );
}
