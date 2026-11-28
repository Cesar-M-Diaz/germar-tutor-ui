import { StudySession } from './StudySession';
import { StudyDrawer } from './StudyDrawer';
import { useSession } from './SessionContext';

export interface Props {
  htmlDe: string | null;
  sessionDate: string;
  sessionTopic: string;
  difficultyLevel?: string | null;
  audioBarHeight: number;
}

export function SessionController({
  htmlDe,
  sessionDate,
  sessionTopic,
  difficultyLevel,
  audioBarHeight,
}: Props) {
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
        htmlDe={htmlDe}
        germanOnly={shadowing}
        sessionDate={sessionDate}
        sessionTopic={sessionTopic}
        difficultyLevel={difficultyLevel}
        onTranslate={triggerTranslate}
        onGrammar={triggerGrammar}
      />
      {/* StudyDrawer stays mounted while closed so its chat (useChat) and vocab state
          survive close/reopen. The wrapper is hidden instead of unmounted, and StudyDrawer
          renders nothing (no data-testid="chat-drawer") while !open. */}
      <div
        className={
          drawerOpen
            ? 'fixed right-0 top-12 z-50 w-full overflow-hidden border-l border-[var(--bh-border)] bg-[var(--bh-surface)] max-sm:!bottom-0 sm:w-[420px]'
            : 'hidden'
        }
        style={drawerOpen ? { bottom: shadowing ? 0 : `${audioBarHeight}px` } : undefined}
        data-drawer-frame={drawerOpen ? 'open' : 'closed'}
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
    </>
  );
}
