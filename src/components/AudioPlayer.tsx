import { useEffect, useRef, useState } from 'react';
import { useSession } from './SessionContext';
import { t } from '../lib/i18n';

interface Props {
  urls: string[];
  onHeightChange?: (height: number) => void;
}

const SPEEDS = [0.75, 1, 1.25, 1.5];

/** Barra de tiempo mono con dos dígitos (01:12 / 02:34). */
function formatTime(seconds: number): string {
  if (!isFinite(seconds) || isNaN(seconds)) return '00:00';
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60);
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

export function AudioPlayer({ urls, onHeightChange }: Props) {
  const { lang } = useSession();
  const audioRef = useRef<HTMLAudioElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [error, setError] = useState(false);
  // Espejo de la velocidad para el efecto de carga: audio.load() la restablece y
  // playbackRate no puede ir en sus deps (reiniciaría la reproducción).
  const playbackRateRef = useRef(playbackRate);
  useEffect(() => {
    playbackRateRef.current = playbackRate;
  }, [playbackRate]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || !onHeightChange) return;
    const update = () => onHeightChange(el.offsetHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [onHeightChange]);

  const currentUrl = urls[currentIndex];

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    setCurrentTime(0);
    setDuration(0);
    setError(false);
    audio.load();
    // load() restablece playbackRate al defaultPlaybackRate: reaplicar la velocidad elegida.
    audio.playbackRate = playbackRateRef.current;
    if (isPlaying) {
      audio.play().catch((err) => {
        setIsPlaying(false);
        setError(true);
        console.error(err);
      });
    }
  }, [currentIndex]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onTime = () => setCurrentTime(audio.currentTime);
    const onDuration = () => {
      const d = audio.duration;
      if (isFinite(d) && d > 0) {
        setDuration(d);
      }
    };
    const onLoadedMetadata = () => {
      const d = audio.duration;
      if (isFinite(d) && d > 0) {
        setDuration(d);
      } else {
        audio.currentTime = 1e101;
        const fixDuration = () => {
          audio.removeEventListener('timeupdate', fixDuration);
          audio.currentTime = 0;
          if (isFinite(audio.duration) && audio.duration > 0) {
            setDuration(audio.duration);
          }
        };
        audio.addEventListener('timeupdate', fixDuration);
      }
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
    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);

    return () => {
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('durationchange', onDuration);
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
    };
  }, [currentIndex, urls.length]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    // defaultPlaybackRate es lo que audio.load() (cambio de parte) restablece.
    audio.defaultPlaybackRate = playbackRate;
    audio.playbackRate = playbackRate;
  }, [playbackRate]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isPlaying) {
      audio.play().catch((err) => {
        setIsPlaying(false);
        setError(true);
        console.error(err);
      });
    } else {
      audio.pause();
    }
  }, [isPlaying]);

  // Todos los hooks van arriba: un early return antes de ellos violaría las
  // reglas de React si `urls` cambiara de tamaño entre renders.
  if (urls.length === 0) return null;

  return (
    <div
      ref={rootRef}
      data-testid="audio-player"
      className="pb-safe fixed inset-x-0 bottom-0 z-40 border-t border-[var(--bh-border)] bg-[var(--bh-surface)]"
    >
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-2.5 gap-y-2 px-3 py-2.5 sm:gap-x-3 sm:px-6">
        {/* Selector de partes: cuadros mono P1 / P2 / P3, desplazables si hay muchas partes. */}
        <div
          role="group"
          aria-label={t(lang, 'audio.part', { part: currentIndex + 1 })}
          className="no-scrollbar flex max-w-[52vw] items-center gap-1 overflow-x-auto sm:max-w-none"
        >
          {urls.map((_, index) => (
            <button
              key={index}
              type="button"
              onClick={() => setCurrentIndex(index)}
              aria-pressed={index === currentIndex}
              className={`h-9 min-w-9 shrink-0 rounded-[3px] border px-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] transition-colors sm:h-7 sm:min-w-7 sm:px-1 ${
                index === currentIndex
                  ? 'border-[var(--bh-accent)] bg-[var(--bh-accent)] text-[var(--bh-accent-fg)]'
                  : 'border-[var(--bh-border)] bg-[var(--bh-surface-2)] text-[var(--bh-muted)] hover:border-[var(--bh-border-strong)] hover:text-[var(--bh-text)]'
              }`}
            >
              P{index + 1}
            </button>
          ))}
        </div>

        <span aria-hidden="true" className="hidden h-5 w-px bg-[var(--bh-border)] sm:block" />

        {/* Transporte: botón cuadrado vermilion de 3 px de radio. */}
        <button
          type="button"
          onClick={() => setIsPlaying((p) => !p)}
          aria-label={isPlaying ? t(lang, 'audio.pause') : t(lang, 'audio.play')}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[3px] bg-[var(--bh-accent)] text-[var(--bh-accent-fg)] transition-[filter] hover:brightness-110 active:brightness-95 sm:h-9 sm:w-9"
        >
          <span aria-hidden="true" className="text-[11px] leading-none">
            {isPlaying ? '❚❚' : '▶'}
          </span>
        </button>

        <span className="ml-auto shrink-0 font-mono text-[10px] tabular-nums tracking-[0.08em] text-[var(--bh-muted)] sm:ml-0">
          {formatTime(currentTime)} / {formatTime(duration)}
        </span>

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
          }}
          className="h-2 min-w-[110px] flex-1 cursor-pointer accent-[var(--bh-accent)] sm:h-1"
        />

        {/* Velocidades: píldoras mono. */}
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
                  ? 'bg-[var(--bh-surface-2)] text-[var(--bh-text)]'
                  : 'text-[var(--bh-muted)] hover:text-[var(--bh-text)]'
              }`}
            >
              {speed}×
            </button>
          ))}
        </div>
      </div>

      {error && (
        <p role="alert" className="mx-auto max-w-[1440px] px-3 pb-2 font-mono text-[10px] text-[var(--bh-accent)] sm:px-6">
          {t(lang, 'common.error')}
        </p>
      )}

      <audio ref={audioRef} src={currentUrl} preload="metadata" />
    </div>
  );
}
