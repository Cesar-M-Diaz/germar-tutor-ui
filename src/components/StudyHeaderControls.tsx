import { ModelSelector } from './ModelSelector';
import { useSession } from './SessionContext';
import { t } from '../lib/i18n';

export function StudyHeaderControls() {
  const {
    lang,
    drawerOpen,
    toggleDrawer,
    activeProvider,
    activeModel,
    reasoningEffort,
    setProviderModel,
    setReasoningEffort,
  } = useSession();

  return (
    <div className="flex items-center gap-1.5 sm:gap-2">
      {/* En móvil, el selector de modelo vive en el drawer para no saturar la barra. */}
      <div className="hidden md:block">
        <ModelSelector
          lang={lang}
          activeProvider={activeProvider}
          activeModel={activeModel}
          onSelect={setProviderModel}
          reasoningEffort={reasoningEffort}
          onReasoningEffortChange={setReasoningEffort}
        />
      </div>
      <button
        data-testid="assistant-toggle"
        type="button"
        onClick={toggleDrawer}
        aria-pressed={drawerOpen}
        title={t(lang, 'session.assistant')}
        className={`${drawerOpen ? 'bh-btn-primary' : 'bh-btn-outline'} gap-1.5 px-1.5 py-2 text-[9px] sm:px-2.5 sm:text-[10px]`}
      >
        <span
          aria-hidden="true"
          className={
            drawerOpen
              ? 'bh-led'
              : 'inline-block h-[7px] w-[7px] shrink-0 rounded-full border border-[var(--bh-border-strong)]'
          }
        />
        <span>{t(lang, 'session.assistant')}</span>
      </button>
    </div>
  );
}
