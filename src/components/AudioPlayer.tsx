import { useEffect, useRef, useState } from 'react';

interface AudioFile {
  part: string;
  filename: string;
}

interface Props {
  date: string;
  topic: string;
  title: string;
  audioFiles: AudioFile[];
}

const SPEEDS = [0.75, 1, 1.25, 1.5];

export function AudioPlayer({ date, topic, title, audioFiles }: Props) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [error, setError] = useState<string | null>(null);

  if (audioFiles.length === 0) return null;

  const current = audioFiles[currentIndex];
  const src = `/api/audio/${date}/${topic}/${current.part}`;

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    setCurrentTime(0);
    setDuration(0);
    setError(null);
    audio.load();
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
    const onDuration = () => setDuration(audio.duration || 0);
    const onEnded = () => {
      if (currentIndex < audioFiles.length - 1) {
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
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);

    return () => {
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('durationchange', onDuration);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
    };
  }, [currentIndex, audioFiles.length]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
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

  const formatTime = (t: number) => {
    if (!isFinite(t) || isNaN(t)) return '0:00';
    const m = Math.floor(t / 60);
    const s = Math.floor(t % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  return (
    <div className="fixed bottom-0 left-0 right-0 z-50 border-t border-zinc-800 bg-zinc-900 px-4 py-4 shadow-lg">
      <div className="mx-auto flex max-w-6xl flex-col gap-3">
        <div className="flex items-center justify-between text-sm">
          <span className="truncate font-medium text-zinc-200">{title}</span>
          <span className="text-zinc-400">Parte {currentIndex + 1} de {audioFiles.length}</span>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
            disabled={currentIndex === 0}
            className="rounded-md bg-zinc-800 px-3 py-2 text-zinc-200 disabled:opacity-40"
          >
            Prev
          </button>

          <button
            onClick={() => setIsPlaying((p) => !p)}
            className="rounded-md bg-zinc-100 px-5 py-2 font-semibold text-zinc-900"
          >
            {isPlaying ? 'Pause' : 'Play'}
          </button>

          <button
            onClick={() => setCurrentIndex((i) => Math.min(audioFiles.length - 1, i + 1))}
            disabled={currentIndex === audioFiles.length - 1}
            className="rounded-md bg-zinc-800 px-3 py-2 text-zinc-200 disabled:opacity-40"
          >
            Next
          </button>

          <div className="mx-2 flex-1">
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
          </div>

          <span className="w-20 text-right text-sm text-zinc-400">
            {formatTime(currentTime)} / {formatTime(duration)}
          </span>

          <select
            value={playbackRate}
            onChange={(e) => setPlaybackRate(Number(e.target.value))}
            className="rounded-md border border-zinc-700 bg-zinc-950 px-2 py-2 text-sm text-zinc-200"
          >
            {SPEEDS.map((s) => (
              <option key={s} value={s}>{s}x</option>
            ))}
          </select>
        </div>

        {error ? <p className="text-sm text-red-400">{error}</p> : null}
      </div>

      <audio ref={audioRef} src={src} preload="metadata" />
    </div>
  );
}
