import { StudySession } from './StudySession';
import { StudyDrawer } from './StudyDrawer';
import { useSession } from './SessionContext';

export interface Props {
  htmlEs: string | null;
  htmlDe: string | null;
  sessionDate: string;
  sessionTopic: string;
  audioBarHeight: number;
}

export function SessionController({ htmlEs, htmlDe, sessionDate, sessionTopic, audioBarHeight }: Props) {
  const {
    drawerOpen,
    activeProvider,
    activeModel,
    reasoningEffort,
    seed,
    shadowing,
    closeDrawer,
    setProviderModel,
    setReasoningEffort,
    triggerTranslate,
    triggerGrammar,
  } = useSession();

  return (
    <>
      <StudySession
        htmlEs={htmlEs}
        htmlDe={htmlDe}
        germanOnly={shadowing}
        sessionDate={sessionDate}
        sessionTopic={sessionTopic}
        onTranslate={triggerTranslate}
        onGrammar={triggerGrammar}
      />
      {drawerOpen && (
        <div
          className="fixed right-0 top-[64px] z-50 w-full overflow-hidden border-l border-zinc-800 bg-zinc-950 shadow-2xl sm:top-[72px] sm:w-[420px] light:border-zinc-200 light:bg-white"
          style={{ bottom: shadowing ? 0 : `${audioBarHeight}px` }}
        >
          <StudyDrawer
            open={drawerOpen}
            onClose={closeDrawer}
            sessionDate={sessionDate}
            sessionTopic={sessionTopic}
            seed={seed}
            activeProvider={activeProvider}
            activeModel={activeModel}
            reasoningEffort={reasoningEffort}
            onProviderModelChange={setProviderModel}
            onReasoningEffortChange={setReasoningEffort}
          />
        </div>
      )}
    </>
  );
}
