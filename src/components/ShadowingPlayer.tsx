import { useEffect, useRef, useState, useCallback } from 'react';
import type { Cue } from '../types/session';
import { useSession } from './SessionContext';
import { t } from '../lib/i18n';

interface Props {
  /** Audio URLs: /api/audio/<date>/<topic>/partN */
  urls: string[];
  /** Reports the player's height to the layout (via ResizeObserver). */
  onHeightChange?: (height: number) => void;
}

const SPEEDS = [0.5, 0.75, 1];

/** Minimum length of an AB-loop for it to be valid (a < b). */
const MIN_LOOP = 0.05;

/** localStorage key of the "Pausa por frase" preference. */
const AUTOPAUSE_KEY = 'germar-shadowing-autopause';

// localStorage can throw (private mode, disabled storage, quota).
// The preference is a convenience: if it fails, the toggle works in memory.
function readAutoPause(): boolean {
  try {
    return localStorage.getItem(AUTOPAUSE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeAutoPause(on: boolean): void {
  try {
    localStorage.setItem(AUTOPAUSE_KEY, on ? '1' : '0');
  } catch {
    /* not persisted: the toggle keeps working in this session */
  }
}

/** Monospace time readout with two-digit fields (01:12 / 02:34). */
function formatTime(seconds: number): string {
  if (!isFinite(seconds) || isNaN(seconds)) return '00:00';
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60);
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

interface PartCues {
  cues: Cue[];
  text: string | null;
  loaded: boolean;
}

/** Status LED: on (vermilion) or off (1 px ring). */
const LED = 'inline-block h-[7px] w-[7px] shrink-0 rounded-full';
const LED_ON = `${LED} bg-[var(--bh-accent)] shadow-[0_0_8px_var(--bh-accent)]`;
const LED_OFF = `${LED} border border-[var(--bh-border-strong)]`;

const SQUARE =
  'flex h-9 min-w-9 shrink-0 items-center justify-center rounded-[3px] border font-mono text-[10px] font-semibold uppercase tracking-[0.06em] transition-colors sm:h-7 sm:min-w-7';

export function ShadowingPlayer({ urls, onHeightChange }: Props) {
  const { lang } = useSession();
  const audioRef = useRef<HTMLAudioElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLParagraphElement>(null);

  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(0.75);
  const [activeCueIndex, setActiveCueIndex] = useState(-1);
  const [loop, setLoop] = useState<{ a: number; b: number } | null>(null);
  const [error, setError] = useState(false);
  const [cuesByPart, setCuesByPart] = useState<Record<number, PartCues>>({});
  // "Pausa por frase": automatically pauses at the end of each sentence.
  const [autoPause, setAutoPause] = useState(false);

  // The <audio> listeners are registered once per part (short deps:
  // re-running them would call audio.load() and reset playback), but
  // onTime needs the MOST RECENT cues and loop: the cues arrive via an
  // async fetch and the user changes the loop. Mirror refs always point at
  // the latest render; without them the highlight and the AB-loop run on stale
  // (empty) closures and never work.
  const cuesByPartRef = useRef(cuesByPart);
  useEffect(() => {
    cuesByPartRef.current = cuesByPart;
  }, [cuesByPart]);

  const loopRef = useRef(loop);
  useEffect(() => {
    loopRef.current = loop;
  }, [loop]);

  const playbackRateRef = useRef(playbackRate);
  useEffect(() => {
    playbackRateRef.current = playbackRate;
  }, [playbackRate]);

  const autoPauseRef = useRef(autoPause);
  useEffect(() => {
    autoPauseRef.current = autoPause;
  }, [autoPause]);

  // Pause per sentence: the active sentence at the last tick (-1 = none) and the last
  // sentence that triggered an automatic pause (so the same one is not paused twice).
  const activeCueRef = useRef(-1);
  const lastAutoPauseCueRef = useRef(-1);

  // Saved preference: read after mount. There is no localStorage during SSR, and the state
  // must match the rendered HTML so that hydration does not break.
  useEffect(() => {
    setAutoPause(readAutoPause());
  }, []);

  const currentUrl = urls[currentIndex];

  // Report height to the layout (same as AudioPlayer).
  useEffect(() => {
    const el = rootRef.current;
    if (!el || !onHeightChange) return;
    const update = () => onHeightChange(el.offsetHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [onHeightChange, cuesByPart, currentIndex]);

  // Load the current part's cues on demand.
  useEffect(() => {
    if (cuesByPart[currentIndex]?.loaded) return;
    // The cues URL matches the audio URL with /cues appended.
    const cuesUrl = `${currentUrl}/cues`;
    fetch(cuesUrl)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && Array.isArray(data.cues)) {
          setCuesByPart((prev) => ({
            ...prev,
            [currentIndex]: { cues: data.cues, text: data.text ?? null, loaded: true },
          }));
        } else {
          setCuesByPart((prev) => ({
            ...prev,
            [currentIndex]: { cues: [], text: null, loaded: true },
          }));
        }
      })
      .catch(() => {
        setCuesByPart((prev) => ({
          ...prev,
          [currentIndex]: { cues: [], text: null, loaded: true },
        }));
      });
  }, [currentIndex, currentUrl, cuesByPart]);

  // <audio> listeners.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    setCurrentTime(0);
    setDuration(0);
    setError(false);
    setActiveCueIndex(-1);
    // Part change: the AB-loop and the pause per sentence belong to the previous part
    // (their times are meaningless on this part's timeline).
    setLoop(null);
    loopRef.current = null;
    activeCueRef.current = -1;
    lastAutoPauseCueRef.current = -1;
    audio.load();
    // load() resets playbackRate to defaultPlaybackRate: re-apply the chosen speed.
    audio.playbackRate = playbackRateRef.current;

    const onTime = () => {
      const time = audio.currentTime;
      setCurrentTime(time);

      // AB-loop: on reaching B, jump back to A. a < b is required as a safety net:
      // an inverted loop (a >= b) would jump to A on every timeupdate
      // and freeze the audio in an endless loop.
      if (loopRef.current && loopRef.current.a < loopRef.current.b && time >= loopRef.current.b) {
        audio.currentTime = loopRef.current.a;
        return;
      }

      // Resolve the active sentence.
      const cues = cuesByPartRef.current[currentIndex]?.cues ?? [];
      if (cues.length === 0) return;

      // After a pause per sentence, the sentence that just finished stays marked (so it can be repeated
      // with R) until playback resumes, jumps or changes part: do not recalculate while paused.
      if (lastAutoPauseCueRef.current >= 0 && audio.paused) return;

      // Pause per sentence: when crossing the end of the sentence that was active at the
      // previous tick. With the AB-loop active the loop takes precedence, so there is no pause. If the part
      // has already ended (`ended`), let it advance on its own.
      const prev = activeCueRef.current;
      const prevEnd =
        prev >= 0 && prev < cues.length ? cues[prev].offset + cues[prev].duration : Infinity;
      if (
        autoPauseRef.current &&
        !loopRef.current &&
        !audio.ended &&
        time >= prevEnd &&
        prev !== lastAutoPauseCueRef.current
      ) {
        lastAutoPauseCueRef.current = prev;
        activeCueRef.current = prev;
        audio.pause();
        // timeupdate can arrive up to ~250 ms late: the audio is put back at the exact end of the
        // sentence so that, on resume, the next one starts right away.
        audio.currentTime = prevEnd;
        setIsPlaying(false);
        setActiveCueIndex(prev); // the sentence that just ended stays marked
        return;
      }

      let idx = -1;
      for (let i = 0; i < cues.length; i++) {
        const cue = cues[i];
        if (time >= cue.offset && time < cue.offset + cue.duration) {
          idx = i;
          break;
        }
      }
      // If we are in the final gap after the last sentence, keep it active.
      if (idx === -1 && cues.length > 0 && time >= cues[cues.length - 1].offset) {
        idx = cues.length - 1;
      }
      activeCueRef.current = idx;
      setActiveCueIndex(idx);
    };
    const onDuration = () => {
      const d = audio.duration;
      if (isFinite(d) && d > 0) setDuration(d);
    };
    const onEnded = () => {
      if (currentIndex < urls.length - 1) {
        setCurrentIndex((i) => i + 1);
      } else {
        setIsPlaying(false);
      }
    };
    const onError = () => {
      setError(true);
      setIsPlaying(false);
    };

    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('durationchange', onDuration);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);
    if (isPlaying) {
      audio.play().catch(() => {
        setIsPlaying(false);
        setError(true);
      });
    }
    return () => {
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('durationchange', onDuration);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentIndex, urls.length]);

  // Speed. defaultPlaybackRate is what audio.load() (part change) resets to:
  // without it, the next part played at 1× while the select still showed the chosen speed.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.defaultPlaybackRate = playbackRate;
    audio.playbackRate = playbackRate;
  }, [playbackRate]);

  // Play/pause.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isPlaying) {
      audio.play().catch(() => {
        setIsPlaying(false);
        setError(true);
      });
    } else {
      audio.pause();
    }
  }, [isPlaying]);

  // Auto-scroll to the active sentence.
  useEffect(() => {
    if (activeRef.current) {
      activeRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeCueIndex]);

  const handleSetLoopStart = useCallback(() => {
    setLoop((prev) => {
      const a = currentTime;
      const b = prev ? prev.b : Math.min(a + 5, duration || a + 5);
      // If A is set at or after B (a >= b), the loop would be inverted and
      // the audio would jump to A on every timeupdate (frozen). B is pushed to the
      // minimum just after A to keep a < b.
      return { a, b: Math.max(b, a + MIN_LOOP) };
    });
  }, [currentTime, duration]);

  const handleSetLoopEnd = useCallback(() => {
    setLoop((prev) => {
      const a = prev ? prev.a : 0;
      const b = currentTime;
      // If B is set at or before A (b <= a), A is dragged to the minimum just
      // before B to keep a < b (a valid loop, with no frozen jump).
      return { a: b > a ? a : Math.max(0, b - MIN_LOOP), b };
    });
  }, [currentTime]);

  const handleClearLoop = useCallback(() => setLoop(null), []);

  const toggleAutoPause = () => {
    const next = !autoPause;
    setAutoPause(next);
    writeAutoPause(next);
  };

  const jumpToCue = useCallback(
    (cue: Cue, index: number) => {
      const audio = audioRef.current;
      if (!audio) return;
      audio.currentTime = cue.offset + 0.001;
      setCurrentTime(audio.currentTime);
      // Manual jump: the target sentence becomes the active one and the sentence pause is reset
      // (otherwise the next tick would take it as already paused or finished).
      lastAutoPauseCueRef.current = -1;
      activeCueRef.current = index;
      setActiveCueIndex(index);
      if (!isPlaying) setIsPlaying(true);
    },
    [isPlaying],
  );

  // R: repeat the active sentence from its start.
  const replayActiveSentence = useCallback(() => {
    const index = activeCueRef.current;
    const cue = cuesByPart[currentIndex]?.cues[index];
    if (cue) jumpToCue(cue, index);
  }, [cuesByPart, currentIndex, jumpToCue]);

  // Shortcuts: Space = play/pause, R = repeat the active sentence. They do not act with
  // modifiers, key auto-repeat, or focus on fields or buttons (there the key is the
  // native one: typing, choosing a speed, activating the focused button).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(el.tagName))) return;
      if (e.key === ' ' || e.code === 'Space') {
        if (!audioRef.current) return;
        e.preventDefault(); // Space must not scroll the page
        setIsPlaying((p) => !p);
      } else if (e.key.toLowerCase() === 'r') {
        replayActiveSentence();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [replayActiveSentence]);

  // Without audio parts there is nothing to play or transcribe (avoids
  // "Parte 1 de 0" and the fetch of 'undefined/cues'). After all hooks.
  if (urls.length === 0) return null;

  const cues = cuesByPart[currentIndex]?.cues ?? [];
  const transcription = cuesByPart[currentIndex]?.text ?? null;

  return (
    <div
      ref={rootRef}
      data-testid="shadowing-player"
      className="fixed inset-x-0 bottom-0 top-12 z-40 flex flex-col bg-[var(--bh-bg)]"
    >
      {/* Transcript with synced highlight */}
      <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-8">
        <div className="mx-auto max-w-3xl">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--bh-border)] pb-3">
            <span className="flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--bh-muted)]">
              <span className="bh-led" aria-hidden="true" />
              {t(lang, 'session.shadowing')} · {t(lang, 'audio.part', { part: currentIndex + 1 })} /{' '}
              {urls.length}
            </span>
            <span className="hidden font-mono text-[9px] uppercase tracking-[0.1em] text-[var(--bh-muted)] sm:inline">
              {t(lang, 'audio.shortcuts')}
            </span>
          </div>

          {cues.length === 0 ? (
            <div className="space-y-3">
              <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--bh-muted)]">
                {t(lang, 'audio.noCues')}
              </p>
              {transcription && (
                <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-[var(--bh-muted)]">
                  {transcription}
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-0.5">
              {cues.map((cue, index) => {
                const isActive = index === activeCueIndex;
                const inLoop = Boolean(
                  loop && cue.offset >= loop.a && cue.offset + cue.duration <= loop.b,
                );
                return (
                  <p
                    key={index}
                    ref={isActive ? activeRef : undefined}
                    onClick={() => jumpToCue(cue, index)}
                    className={`cursor-pointer border-l-2 py-2 pl-3 pr-2 text-base leading-relaxed transition-colors sm:py-1.5 sm:text-[17px] ${
                      isActive
                        ? 'border-[var(--bh-accent)] bg-[var(--bh-accent-soft)] font-medium text-[var(--bh-text)]'
                        : inLoop
                          ? 'border-[var(--bh-border-strong)] text-[var(--bh-text)]'
                          : 'border-transparent text-[var(--bh-muted)] hover:bg-[var(--bh-surface-2)] hover:text-[var(--bh-text)]'
                    }`}
                  >
                    {cue.text}
                  </p>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Instrument dock: solid surface, 1 px top border, safe area on iOS. */}
      <div className="pb-safe-3 border-t border-[var(--bh-border)] bg-[var(--bh-surface)] px-3 pt-2.5 sm:px-6 sm:py-2.5">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setIsPlaying((p) => !p)}
            aria-label={isPlaying ? t(lang, 'audio.pause') : t(lang, 'audio.play')}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[3px] bg-[var(--bh-accent)] text-[var(--bh-accent-fg)] transition-[filter] hover:brightness-110 active:brightness-95"
          >
            <span aria-hidden="true" className="text-[12px] leading-none">
              {isPlaying ? '❚❚' : '▶'}
            </span>
          </button>

          {/* Parts P1 / P2 / P3 */}
          <div
            role="group"
            aria-label={t(lang, 'audio.part', { part: currentIndex + 1 })}
            className="no-scrollbar flex max-w-[46vw] items-center gap-1 overflow-x-auto sm:max-w-none"
          >
            {urls.map((_, index) => (
              <button
                key={index}
                type="button"
                onClick={() => setCurrentIndex(index)}
                aria-pressed={index === currentIndex}
                className={`${SQUARE} ${
                  index === currentIndex
                    ? 'border-[var(--bh-accent)] bg-[var(--bh-accent)] text-[var(--bh-accent-fg)]'
                    : 'border-[var(--bh-border)] bg-[var(--bh-surface-2)] text-[var(--bh-muted)] hover:border-[var(--bh-border-strong)] hover:text-[var(--bh-text)]'
                }`}
              >
                P{index + 1}
              </button>
            ))}
          </div>

          <span className="ml-auto shrink-0 font-mono text-[10px] tabular-nums tracking-[0.08em] text-[var(--bh-muted)] sm:ml-0">
            {formatTime(currentTime)} / {formatTime(duration)}
          </span>

          {/* Seek + A-B range indicator (React sets the width after hydration). */}
          <div className="flex min-w-[130px] flex-1 flex-col gap-1">
            <input
              type="range"
              min={0}
              max={duration || 1}
              step={0.1}
              value={currentTime}
              aria-label={t(lang, 'audio.play')}
              onChange={(e) => {
                const next = Number(e.target.value);
                if (audioRef.current) audioRef.current.currentTime = next;
                setCurrentTime(next);
                // Manual seek: resets the tracking of the pause per sentence.
                lastAutoPauseCueRef.current = -1;
                activeCueRef.current = -1;
              }}
              className="h-2 w-full cursor-pointer accent-[var(--bh-accent)] sm:h-1"
            />
            {loop && duration > 0 && (
              <div className="relative h-[2px] w-full bg-[var(--bh-surface-2)]">
                <div
                  className="absolute inset-y-0 bg-[var(--bh-accent)]"
                  style={{
                    left: `${(loop.a / duration) * 100}%`,
                    width: `${((loop.b - loop.a) / duration) * 100}%`,
                  }}
                />
              </div>
            )}
          </div>

          {/* Speeds 0.5× · 0.75× · 1× */}
          <div
            role="group"
            aria-label={t(lang, 'audio.speed')}
            className="flex shrink-0 overflow-hidden rounded-[3px] border border-[var(--bh-border)]"
          >
            {SPEEDS.map((speed, index) => (
              <button
                key={speed}
                type="button"
                onClick={() => setPlaybackRate(speed)}
                aria-pressed={playbackRate === speed}
                className={`${index > 0 ? 'border-l border-[var(--bh-border)]' : ''} min-h-9 px-2 py-1 font-mono text-[10px] tabular-nums transition-colors sm:min-h-0 sm:px-1.5 ${
                  playbackRate === speed
                    ? 'bg-[var(--bh-accent)] text-[var(--bh-accent-fg)]'
                    : 'text-[var(--bh-muted)] hover:text-[var(--bh-text)]'
                }`}
              >
                {speed}×
              </button>
            ))}
          </div>

          {/* LOOP A-B with status LED */}
          <div className="flex items-center gap-1 rounded-[3px] border border-[var(--bh-border)] px-1.5 py-1">
            <span className="flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.1em] text-[var(--bh-muted)]">
              <span className={loop ? LED_ON : LED_OFF} aria-hidden="true" />
              {t(lang, 'audio.loopAB')}
            </span>
            <button
              type="button"
              onClick={handleSetLoopStart}
              title={t(lang, 'audio.loopAB')}
              className="h-8 w-8 rounded-[2px] border border-[var(--bh-border)] font-mono text-[10px] font-semibold text-[var(--bh-text)] transition-colors hover:border-[var(--bh-accent)] hover:text-[var(--bh-accent)] sm:h-6 sm:w-6 sm:text-[9px]"
            >
              A
            </button>
            <button
              type="button"
              onClick={handleSetLoopEnd}
              title={t(lang, 'audio.loopAB')}
              className="h-8 w-8 rounded-[2px] border border-[var(--bh-border)] font-mono text-[10px] font-semibold text-[var(--bh-text)] transition-colors hover:border-[var(--bh-accent)] hover:text-[var(--bh-accent)] sm:h-6 sm:w-6 sm:text-[9px]"
            >
              B
            </button>
            {loop && (
              <button
                type="button"
                onClick={handleClearLoop}
                aria-label={t(lang, 'audio.loopABOff')}
                title={t(lang, 'audio.loopABOff')}
                className="h-8 w-8 rounded-[2px] border border-[var(--bh-accent)] font-mono text-[10px] font-semibold text-[var(--bh-accent)] transition-colors hover:bg-[var(--bh-accent-soft)] sm:h-6 sm:w-6 sm:text-[9px]"
              >
                ✕
              </button>
            )}
          </div>

          {/* AUTO-PAUSE with status LED */}
          <button
            type="button"
            onClick={toggleAutoPause}
            aria-pressed={autoPause}
            title={t(lang, 'audio.autoPause')}
            className={`flex min-h-10 items-center gap-1.5 whitespace-nowrap rounded-[3px] border px-2 py-1 font-mono text-[9px] font-semibold uppercase tracking-[0.1em] transition-colors sm:min-h-0 sm:px-1.5 ${
              autoPause
                ? 'border-[var(--bh-accent)] bg-[var(--bh-accent-soft)] text-[var(--bh-accent)]'
                : 'border-[var(--bh-border)] text-[var(--bh-muted)] hover:border-[var(--bh-border-strong)] hover:text-[var(--bh-text)]'
            }`}
          >
            <span className={autoPause ? LED_ON : LED_OFF} aria-hidden="true" />
            {t(lang, 'audio.autoPause')}
          </button>
        </div>

        {error && (
          <p role="alert" className="mx-auto mt-2 max-w-3xl font-mono text-[10px] text-[var(--bh-accent)]">
            {t(lang, 'common.error')}
          </p>
        )}
      </div>

      <audio ref={audioRef} src={currentUrl} preload="metadata" />
    </div>
  );
}
