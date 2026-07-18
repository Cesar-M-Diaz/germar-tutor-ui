import { useState } from 'react';
import { SessionProvider, useSession } from './SessionContext';
import { StudyHeaderControls } from './StudyHeaderControls';
import { ThemeToggle } from './ThemeToggle';
import { SessionController } from './SessionController';
import { AudioPlayer } from './AudioPlayer';
import { ShadowingPlayer } from './ShadowingPlayer';

interface Props {
  title: string;
  htmlEs: string | null;
  htmlDe: string | null;
  htmlResearch: string | null;
  sessionDate: string;
  sessionTopic: string;
  audioUrls: string[];
}

function SessionReaderInner({
  title,
  htmlEs,
  htmlDe,
  htmlResearch,
  sessionDate,
  sessionTopic,
  audioUrls,
}: Props) {
  const { drawerOpen, shadowing, setShadowing } = useSession();
  const [audioBarHeight, setAudioBarHeight] = useState(0);

  return (
    <div className="min-h-screen">
      <header className="fixed left-0 right-0 top-0 z-60 border-b border-zinc-800 bg-zinc-950/90 px-8 py-4 backdrop-blur light:border-zinc-200 light:bg-white/90">
        <div className="flex items-center justify-between">
          <a href="/" className="text-xl font-bold">German Learning Feed</a>
          <div className="flex items-center gap-2">
            <StudyHeaderControls />
            <button
              data-testid="shadowing-toggle"
              onClick={() => setShadowing(!shadowing)}
              aria-pressed={shadowing}
              className={`shrink-0 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                shadowing
                  ? 'bg-emerald-600 text-white'
                  : 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700 light:bg-zinc-100 light:text-zinc-800 light:hover:bg-zinc-200'
              }`}
            >
              Shadowing
            </button>
            <ThemeToggle />
          </div>
        </div>
      </header>

      <main className={`px-8 pb-32 pt-24 transition-all duration-300 ${drawerOpen ? 'mr-[420px]' : ''}`}>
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
          audioBarHeight={audioBarHeight}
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
      </main>

      {shadowing ? (
        <ShadowingPlayer urls={audioUrls} onHeightChange={setAudioBarHeight} />
      ) : (
        <AudioPlayer urls={audioUrls} onHeightChange={setAudioBarHeight} />
      )}
    </div>
  );
}

export function SessionReader(props: Props) {
  return (
    <SessionProvider>
      <SessionReaderInner {...props} />
    </SessionProvider>
  );
}
