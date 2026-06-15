import { StudySession } from './StudySession';
import { StudyDrawer } from './StudyDrawer';
import { useSession } from './SessionContext';

export interface Props {
  htmlEs: string | null;
  htmlDe: string | null;
  sessionDate: string;
  sessionTopic: string;
}

export function SessionController({ htmlEs, htmlDe, sessionDate, sessionTopic }: Props) {
  const {
    drawerOpen,
    activeProvider,
    activeModel,
    seed,
    closeDrawer,
    setProviderModel,
    triggerTranslate,
    triggerGrammar,
  } = useSession();

  return (
    <div className="flex">
      <div className="min-w-0 flex-1">
        <StudySession
          htmlEs={htmlEs}
          htmlDe={htmlDe}
          sessionDate={sessionDate}
          sessionTopic={sessionTopic}
          onTranslate={triggerTranslate}
          onGrammar={triggerGrammar}
        />
      </div>
      {drawerOpen && (
        <div className="fixed bottom-[88px] right-0 top-[72px] z-50 w-[420px] max-w-full flex-shrink-0 border-l border-zinc-800 bg-zinc-950 shadow-2xl light:border-zinc-200 light:bg-white">
          <StudyDrawer
            open={drawerOpen}
            onClose={closeDrawer}
            sessionDate={sessionDate}
            sessionTopic={sessionTopic}
            seed={seed}
            activeProvider={activeProvider}
            activeModel={activeModel}
            onProviderModelChange={setProviderModel}
          />
        </div>
      )}
    </div>
  );
}
