import { useEffect, useRef, useState } from 'react';

interface Props {
  urls: string[];
  onHeightChange?: (height: number) => void;
}

const SPEEDS = [0.75, 1, 1.25, 1.5];

export function AudioPlayer({ urls, onHeightChange }: Props) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [error, setError] = useState<string | null>(null);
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
    setError(null);
    audio.load();
    // load() restablece playbackRate al defaultPlaybackRate: reaplicar la velocidad elegida.
    audio.playbackRate = playbackRateRef.current;
    if (isPlaying) {
      audio.play().catch((err) => {
        setIsPlaying(false);
        setError('No se pudo reproducir el audio.');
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
      setError('Error al cargar el archivo de audio.');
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
        setError('No se pudo reproducir el audio.');
        console.error(err);
      });
    } else {
      audio.pause();
    }
  }, [isPlaying]);

  // Todos los hooks van arriba: un early return antes de ellos violaría las
  // reglas de React si `urls` cambiara de tamaño entre renders.
  if (urls.length === 0) return null;

  const formatTime = (t: number) => {
    if (!isFinite(t) || isNaN(t)) return '0:00';
    const m = Math.floor(t / 60);
    const s = Math.floor(t % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  return (
    <div ref={rootRef} className="fixed bottom-0 left-0 right-0 z-40 border-t border-zinc-800 bg-zinc-900 px-4 py-3 shadow-lg sm:py-4 light:border-zinc-200 light:bg-white">
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between text-sm">
          <span className="truncate font-medium text-zinc-200 light:text-zinc-700">Reproductor de audio</span>
          <span className="text-zinc-400 light:text-zinc-500">Parte {currentIndex + 1} de {urls.length}</span>
        </div>

        {/* Fila 1: transporte + seek. Seek a su propia línea en móvil. */}
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <div className="flex items-center gap-2">
            <button
              onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
              disabled={currentIndex === 0}
              aria-label="Parte anterior"
              className="rounded-md bg-zinc-800 px-2.5 py-2 text-zinc-200 disabled:opacity-40 light:bg-zinc-100 light:text-zinc-700"
            >
              ◀
            </button>

            <button
              onClick={() => setIsPlaying((p) => !p)}
              className="rounded-md bg-zinc-100 px-4 py-2 font-semibold text-zinc-900 light:bg-zinc-900 light:text-white"
            >
              {isPlaying ? 'Pausa' : 'Reproducir'}
            </button>

            <button
              onClick={() =>
                setCurrentIndex((i) => Math.min(urls.length - 1, i + 1))
              }
              disabled={currentIndex === urls.length - 1}
              aria-label="Parte siguiente"
              className="rounded-md bg-zinc-800 px-2.5 py-2 text-zinc-200 disabled:opacity-40 light:bg-zinc-100 light:text-zinc-700"
            >
              ▶
            </button>
          </div>

          <div className="flex min-w-0 flex-1 items-center gap-2">
            <input
              type="range"
              min={0}
              max={duration || 1}
              step={0.1}
              value={currentTime}
              onChange={(e) => {
                const t = Number(e.target.value);
                if (audioRef.current) audioRef.current.currentTime = t;
                setCurrentTime(t);
              }}
              className="w-full accent-zinc-100"
            />
            <span className="shrink-0 text-right text-xs text-zinc-400 light:text-zinc-500">
              {formatTime(currentTime)} / {formatTime(duration)}
            </span>
          </div>

          <select
            value={playbackRate}
            onChange={(e) => setPlaybackRate(Number(e.target.value))}
            className="rounded-md border border-zinc-700 bg-zinc-950 px-2 py-2 text-sm text-zinc-200 light:border-zinc-300 light:bg-white light:text-zinc-700"
          >
            {SPEEDS.map((s) => (
              <option key={s} value={s}>{s}x</option>
            ))}
          </select>
        </div>

        {error ? <p className="text-sm text-red-400">{error}</p> : null}
      </div>

      <audio ref={audioRef} src={currentUrl} preload="metadata" />
    </div>
  );
}
