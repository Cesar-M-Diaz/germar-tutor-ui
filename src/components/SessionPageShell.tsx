import { type ReactNode, useEffect } from 'react';
import { ThemeToggle } from './ThemeToggle';
import { StudyHeaderControls } from './StudyHeaderControls';
import { SessionProvider } from './SessionContext';

interface Props {
  title: string;
  children: ReactNode;
}

export function SessionPageShell({ title, children }: Props) {
  useEffect(() => {
    document.title = title;
  }, [title]);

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
          {children}
        </main>
      </div>
    </SessionProvider>
  );
}