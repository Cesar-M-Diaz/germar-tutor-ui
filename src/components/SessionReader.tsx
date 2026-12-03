import { useState } from 'react';
import { SessionProvider, useSession } from './SessionContext';
import { StudyHeaderControls } from './StudyHeaderControls';
import { SessionAudioActions } from './SessionAudioActions';
import { ThemeToggle } from './ThemeToggle';
import { SessionController } from './SessionController';
import { AudioPlayer } from './AudioPlayer';
import { ShadowingPlayer } from './ShadowingPlayer';
import { t } from '../lib/i18n';
import type { BaseLanguage } from '../lib/preferences';

interface Props {
  /** Base language resolved on the server (es | en). */
  lang: BaseLanguage;
  titleEs: string;
  titleEn: string | null;
  htmlEs: string | null;
  htmlEn: string | null;
  htmlDe: string | null;
  htmlResearch: string | null;
  sessionDate: string;
  sessionTopic: string;
  difficultyLevel?: string | null;
  audioUrls: string[];
}

interface InnerProps extends Omit<Props, 'lang' | 'htmlEs' | 'htmlEn'> {}

function SessionReaderInner({
  titleEs,
  titleEn,
  htmlDe,
  htmlResearch,
  sessionDate,
  sessionTopic,
  difficultyLevel,
  audioUrls,
}: InnerProps) {
  const { lang, drawerOpen, shadowing, setShadowing, reference } = useSession();
  const [audioBarHeight, setAudioBarHeight] = useState(0);
  const title = lang === 'en' && titleEn ? titleEn : titleEs;

  return (
    <div className="min-h-screen bg-[var(--bh-bg)] text-[var(--bh-text)]">
      {/* Bauhaus top bar: 48 px, signal LED and link back to the feed. */}
      <header className="fixed inset-x-0 top-0 z-[60] flex h-12 items-center justify-between gap-2 border-b border-[var(--bh-border)] bg-[var(--bh-bg)] px-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <a href="/" title={t(lang, 'session.back')} className="group flex shrink-0 items-center gap-2">
            <span className="bh-led" aria-hidden="true" />
            <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--bh-muted)] transition-colors group-hover:text-[var(--bh-accent)]">
              <span aria-hidden="true">←</span> {t(lang, 'nav.feed')}
            </span>
          </a>
          <span aria-hidden="true" className="hidden h-4 w-px bg-[var(--bh-border)] sm:block" />
          <span className="hidden truncate font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--bh-muted)] sm:block">
            {sessionDate} · {sessionTopic}
          </span>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2">
          <StudyHeaderControls />
          {audioUrls.length > 0 && (
            <SessionAudioActions lang={lang} sessionDate={sessionDate} sessionTopic={sessionTopic} />
          )}
          <button
            data-testid="shadowing-toggle"
            type="button"
            onClick={() => setShadowing(!shadowing)}
            aria-pressed={shadowing}
            title={t(lang, 'session.shadowing')}
            className={`${shadowing ? 'bh-btn-primary' : 'bh-btn-outline'} min-h-9 gap-1.5 px-2 py-1.5 text-[9px] sm:min-h-0 sm:px-2.5 sm:py-2 sm:text-[10px]`}
          >
            <span
              aria-hidden="true"
              className={
                shadowing
                  ? 'inline-block h-[7px] w-[7px] shrink-0 rounded-full bg-[var(--bh-accent-fg)]'
                  : 'inline-block h-[7px] w-[7px] shrink-0 rounded-full border border-[var(--bh-border-strong)]'
              }
            />
            <span>{t(lang, 'session.shadowing')}</span>
          </button>
          <ThemeToggle
            labels={{
              dark: t(lang, 'nav.dark'),
              light: t(lang, 'nav.light'),
              ariaLabel: `${t(lang, 'nav.dark')} / ${t(lang, 'nav.light')}`,
            }}
          />
        </div>
      </header>

      <main
        className={`pt-12 transition-[margin-right] duration-300 ${drawerOpen ? 'sm:mr-[var(--tutor-width)]' : ''}`}
      >
        <div className="mx-auto max-w-[1440px] px-4 pb-44 pt-4 sm:px-6 sm:pt-8 lg:px-10">
          <div className="mb-4 border-b border-[var(--bh-border)] pb-4 sm:mb-6 sm:pb-5">
            <div className="mb-3 flex flex-wrap items-center gap-1.5">
              <span className="bh-tag">{sessionDate}</span>
              <span className="bh-tag">{sessionTopic}</span>
              {difficultyLevel && <span className="bh-tag-accent">{difficultyLevel}</span>}
              <span className="bh-tag">
                {t(lang, 'session.reference')} · {reference.toUpperCase()}
              </span>
            </div>
            <h1 className="max-w-4xl font-display text-2xl font-semibold leading-tight tracking-tight text-[var(--bh-text)] sm:text-3xl lg:text-4xl">
              {title}
            </h1>
          </div>

          <SessionController
            htmlDe={htmlDe}
            sessionDate={sessionDate}
            sessionTopic={sessionTopic}
            difficultyLevel={difficultyLevel}
            audioBarHeight={audioBarHeight}
          />

          {htmlResearch && (
            <details className="mt-12 border border-[var(--bh-border)] bg-[var(--bh-surface)]">
              <summary className="cursor-pointer px-4 py-3 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--bh-muted)] transition-colors hover:text-[var(--bh-accent)]">
                {t(lang, 'session.research')}
              </summary>
              <div
                className="prose max-w-none break-words border-t border-[var(--bh-border)] px-4 py-4 sm:px-6"
                dangerouslySetInnerHTML={{ __html: htmlResearch }}
              />
            </details>
          )}
        </div>
      </main>

      {shadowing ? (
        <ShadowingPlayer urls={audioUrls} onHeightChange={setAudioBarHeight} />
      ) : (
        <AudioPlayer urls={audioUrls} onHeightChange={setAudioBarHeight} />
      )}
    </div>
  );
}

export function SessionReader({ lang, htmlEs, htmlEn, ...rest }: Props) {
  return (
    <SessionProvider
      lang={lang}
      htmlEs={htmlEs}
      htmlEn={htmlEn}
      sessionDate={rest.sessionDate}
      sessionTopic={rest.sessionTopic}
    >
      <SessionReaderInner {...rest} />
    </SessionProvider>
  );
}
