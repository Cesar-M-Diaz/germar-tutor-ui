import { useEffect, useRef, useState, useCallback } from 'react';
import type { Cue } from '../types/session';

interface Props {
  /** URLs de audio: /api/audio/<date>/<topic>/partN */
  urls: string[];
  /** Reporta la altura del reproductor al layout (vía ResizeObserver). */
  onHeightChange?: (height: number) => void;
}

const SPEEDS = [0.5, 0.75, 1];

/** Longitud mínima de un AB-loop para que sea válido (a < b). */
const MIN_LOOP = 0.05;

interface PartCues {
  cues: Cue[];
  text: string | null;
  loaded: boolean;
}

export function ShadowingPlayer({ urls, onHeightChange }: Props) {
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
  const [error, setError] = useState<string | null>(null);
  const [cuesByPart, setCuesByPart] = useState<Record<number, PartCues>>({});

  // Los listeners del <audio> se registran una vez por parte (deps cortas:
  // re-ejecutarlos haría audio.load() y resetearía la reproducción), pero
  // onTime necesita los cues y el loop MÁS RECIENTES: los cues llegan por
  // fetch asíncrono y el loop lo cambia el usuario. Refes espejo que siempre
  // apuntan al último render; sin ellos el highlight y el AB-loop usan
  // closures obsoletos (vacíos) y nunca funcionan.
  const cuesByPartRef = useRef(cuesByPart);
  useEffect(() => {
    cuesByPartRef.current = cuesByPart;
  }, [cuesByPart]);

  const loopRef = useRef(loop);
  useEffect(() => {
    loopRef.current = loop;
  }, [loop]);

  const currentUrl = urls[currentIndex];

  // Reportar altura al layout (igual que AudioPlayer).
  useEffect(() => {
    const el = rootRef.current;
    if (!el || !onHeightChange) return;
    const update = () => onHeightChange(el.offsetHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [onHeightChange, cuesByPart, currentIndex]);

  // Cargar cues de la parte actual on-demand.
  useEffect(() => {
    if (cuesByPart[currentIndex]?.loaded) return;
    // La URL de cues coincide con la de audio añadiendo /cues.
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

  // Listeners del <audio>.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    setCurrentTime(0);
    setDuration(0);
    setError(null);
    setActiveCueIndex(-1);
    audio.load();

    const onTime = () => {
      const t = audio.currentTime;
      setCurrentTime(t);

      // AB-loop: al llegar a B, volver a A. Se exige a < b como red de
      // seguridad: un loop invertido (a >= b) saltaría a A en cada timeupdate
      // y congelaría el audio en un bucle infinito.
      if (loopRef.current && loopRef.current.a < loopRef.current.b && t >= loopRef.current.b) {
        audio.currentTime = loopRef.current.a;
        return;
      }

      // Resolver la oración activa.
      const cues = cuesByPartRef.current[currentIndex]?.cues ?? [];
      if (cues.length === 0) return;
      let idx = -1;
      for (let i = 0; i < cues.length; i++) {
        const cue = cues[i];
        if (t >= cue.offset && t < cue.offset + cue.duration) {
          idx = i;
          break;
        }
      }
      // Si estamos en el hueco final tras la última oración, mantenla activa.
      if (idx === -1 && cues.length > 0 && t >= cues[cues.length - 1].offset) {
        idx = cues.length - 1;
      }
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
      setError('Error al cargar el audio.');
      setIsPlaying(false);
    };

    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('durationchange', onDuration);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);
    if (isPlaying) {
      audio.play().catch(() => {
        setIsPlaying(false);
        setError('No se pudo reproducir.');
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

  // Velocidad.
  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = playbackRate;
  }, [playbackRate]);

  // Play/pause.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isPlaying) {
      audio.play().catch(() => {
        setIsPlaying(false);
        setError('No se pudo reproducir.');
      });
    } else {
      audio.pause();
    }
  }, [isPlaying]);

  // Auto-scroll a la oración activa.
  useEffect(() => {
    if (activeRef.current) {
      activeRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeCueIndex]);

  const handleSetLoopStart = useCallback(() => {
    setLoop((prev) => {
      const a = currentTime;
      const b = prev ? prev.b : Math.min(a + 5, duration || a + 5);
      // Si A se fija en o después de B (a >= b), el loop quedaría invertido y
      // el audio saltaría a A en cada timeupdate (congelado). Se empuja B a un
      // mínimo por detrás de A para mantener a < b.
      return { a, b: Math.max(b, a + MIN_LOOP) };
    });
  }, [currentTime, duration]);

  const handleSetLoopEnd = useCallback(() => {
    setLoop((prev) => {
      const a = prev ? prev.a : 0;
      const b = currentTime;
      // Si B se fija en o antes de A (b <= a), se arrastra A a un mínimo por
      // delante de B para mantener a < b (loop válido, sin salto congelado).
      return { a: b > a ? a : Math.max(0, b - MIN_LOOP), b };
    });
  }, [currentTime]);

  const handleClearLoop = useCallback(() => setLoop(null), []);

  const jumpToCue = useCallback((cue: Cue) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = cue.offset + 0.001;
    setCurrentTime(audio.currentTime);
    if (!isPlaying) setIsPlaying(true);
  }, [isPlaying]);

  const formatTime = (t: number) => {
    if (!isFinite(t) || isNaN(t)) return '0:00';
    const m = Math.floor(t / 60);
    const s = Math.floor(t % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  // Sin partes de audio no hay nada que reproducir ni transcribir (evita
  // "Parte 1 de 0" y el fetch de 'undefined/cues'). Tras todos los hooks.
  if (urls.length === 0) return null;

  const cues = cuesByPart[currentIndex]?.cues ?? [];
  const transcription = cuesByPart[currentIndex]?.text ?? null;

  return (
    <div
      ref={rootRef}
      className="fixed bottom-0 left-0 right-0 top-[64px] z-40 flex flex-col border-t border-zinc-800 bg-zinc-950 shadow-lg sm:top-[72px] light:border-zinc-200 light:bg-white"
      data-testid="shadowing-player"
    >
      {/* Transcripción con highlight */}
      <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-8">
        <div className="mx-auto max-w-3xl">
          <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-indigo-400">
            Shadowing · parte {currentIndex + 1} / {urls.length}
          </div>
          {cues.length === 0 ? (
            <p className="text-sm text-zinc-500">
              Esta parte no tiene cues de alineación. Reproducción normal disponible abajo.
            </p>
          ) : (
            <div className="space-y-2">
              {cues.map((cue, i) => {
                const isActive = i === activeCueIndex;
                const inLoop =
                  loop && cue.offset >= loop.a && cue.offset + cue.duration <= loop.b;
                return (
                  <p
                    key={i}
                    ref={isActive ? activeRef : undefined}
                    onClick={() => jumpToCue(cue)}
                    className={`cursor-pointer rounded-md px-2 py-1 text-lg leading-relaxed transition-colors ${
                      isActive
                        ? 'bg-indigo-500/20 font-semibold text-white light:text-zinc-900'
                        : inLoop
                          ? 'text-zinc-300 light:text-zinc-700'
                          : 'text-zinc-500 hover:text-zinc-300 light:text-zinc-400 light:hover:text-zinc-700'
                    }`}
                  >
                    {cue.text}
                  </p>
                );
              })}
              {transcription && cues.length === 0 && (
                <p className="whitespace-pre-wrap text-zinc-400">{transcription}</p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Controles */}
      <div className="border-t border-zinc-800 px-4 py-3 sm:px-8 light:border-zinc-200">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-3">
          <button
            onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
            disabled={currentIndex === 0}
            aria-label="Parte anterior"
            className="rounded-md bg-zinc-800 px-3 py-2 text-sm text-zinc-200 disabled:opacity-40 light:bg-zinc-100 light:text-zinc-700"
          >
            ◀
          </button>
          <button
            onClick={() => setIsPlaying((p) => !p)}
            className="rounded-md bg-indigo-500 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-600"
          >
            {isPlaying ? 'Pausa' : 'Reproducir'}
          </button>
          <button
            onClick={() => setCurrentIndex((i) => Math.min(urls.length - 1, i + 1))}
            disabled={currentIndex === urls.length - 1}
            aria-label="Parte siguiente"
            className="rounded-md bg-zinc-800 px-3 py-2 text-sm text-zinc-200 disabled:opacity-40 light:bg-zinc-100 light:text-zinc-700"
          >
            ▶
          </button>

          <div className="mx-1 flex-1">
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
              className="w-full accent-indigo-500"
            />
            {loop && (
              <div className="mt-0.5 h-0.5 w-full">
                <div
                  className="h-full bg-emerald-500"
                  style={{
                    marginLeft: `${(loop.a / (duration || 1)) * 100}%`,
                    width: `${((loop.b - loop.a) / (duration || 1)) * 100}%`,
                  }}
                />
              </div>
            )}
          </div>

          <span className="w-24 text-right text-xs text-zinc-400 light:text-zinc-500">
            {formatTime(currentTime)} / {formatTime(duration)}
          </span>

          <div className="flex items-center gap-1">
            <button
              onClick={handleSetLoopStart}
              className="rounded-md border border-zinc-700 px-2 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 light:border-zinc-300 light:text-zinc-700 light:hover:bg-zinc-100"
            >
              A
            </button>
            <button
              onClick={handleSetLoopEnd}
              className="rounded-md border border-zinc-700 px-2 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 light:border-zinc-300 light:text-zinc-700 light:hover:bg-zinc-100"
            >
              B
            </button>
            {loop && (
              <button
                onClick={handleClearLoop}
                className="rounded-md border border-emerald-700 px-2 py-1.5 text-xs text-emerald-400 hover:bg-zinc-800 light:hover:bg-zinc-100"
                title="Quitar loop"
              >
                ✕ loop
              </button>
            )}
          </div>

          <select
            value={playbackRate}
            onChange={(e) => setPlaybackRate(Number(e.target.value))}
            className="rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-xs text-zinc-200 light:border-zinc-300 light:bg-white light:text-zinc-700"
          >
            {SPEEDS.map((s) => (
              <option key={s} value={s}>{s}×</option>
            ))}
          </select>
        </div>
        {error && <p className="mx-auto mt-2 max-w-3xl text-xs text-red-400">{error}</p>}
      </div>

      <audio ref={audioRef} src={currentUrl} preload="metadata" />
    </div>
  );
}
