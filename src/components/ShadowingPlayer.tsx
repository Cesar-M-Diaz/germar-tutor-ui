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

/** Clave de localStorage de la preferencia "Pausa por frase". */
const AUTOPAUSE_KEY = 'germar-shadowing-autopause';

// localStorage puede lanzar (modo privado, almacenamiento deshabilitado, cuota).
// La preferencia es una comodidad: si falla, el toggle funciona en memoria.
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
    /* no persistido: el toggle sigue funcionando en esta sesión */
  }
}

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
  // "Pausa por frase": pausa automáticamente al terminar cada oración.
  const [autoPause, setAutoPause] = useState(false);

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

  const playbackRateRef = useRef(playbackRate);
  useEffect(() => {
    playbackRateRef.current = playbackRate;
  }, [playbackRate]);

  const autoPauseRef = useRef(autoPause);
  useEffect(() => {
    autoPauseRef.current = autoPause;
  }, [autoPause]);

  // Pausa por frase: oración activa en el último tick (-1 = ninguna) y la última
  // oración que disparó una pausa automática (para no pausar dos veces por la misma).
  const activeCueRef = useRef(-1);
  const lastAutoPauseCueRef = useRef(-1);

  // Preferencia guardada: se lee tras montar. En SSR no hay localStorage, y el estado
  // inicial debe coincidir con el HTML renderizado para no romper la hidratación.
  useEffect(() => {
    setAutoPause(readAutoPause());
  }, []);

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
    // Cambio de parte: el AB-loop y la pausa por frase son de la parte anterior
    // (sus tiempos no valen en el timeline de esta).
    setLoop(null);
    loopRef.current = null;
    activeCueRef.current = -1;
    lastAutoPauseCueRef.current = -1;
    audio.load();
    // load() restablece playbackRate al defaultPlaybackRate: reaplicar la velocidad elegida.
    audio.playbackRate = playbackRateRef.current;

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

      // Tras una pausa por frase, la oración recién terminada sigue marcada (para repetirla
      // con R) hasta reanudar, saltar o cambiar de parte: no recalcular mientras está en pausa.
      if (lastAutoPauseCueRef.current >= 0 && audio.paused) return;

      // Pausa por frase: al cruzar el final de la oración que estaba activa en el tick
      // anterior. Con el AB-loop activo manda el loop, así que no se pausa. Si la parte
      // ya terminó (`ended`), se deja que avance sola.
      const prev = activeCueRef.current;
      const prevEnd =
        prev >= 0 && prev < cues.length ? cues[prev].offset + cues[prev].duration : Infinity;
      if (
        autoPauseRef.current &&
        !loopRef.current &&
        !audio.ended &&
        t >= prevEnd &&
        prev !== lastAutoPauseCueRef.current
      ) {
        lastAutoPauseCueRef.current = prev;
        activeCueRef.current = prev;
        audio.pause();
        // timeupdate llega hasta ~250 ms tarde: se devuelve el audio al final exacto de la
        // oración para que, al reanudar, empiece justo la siguiente.
        audio.currentTime = prevEnd;
        setIsPlaying(false);
        setActiveCueIndex(prev); // la oración recién terminada queda marcada
        return;
      }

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

  // Velocidad. defaultPlaybackRate es lo que audio.load() (cambio de parte) restablece:
  // sin él, la parte siguiente sonaba a 1× con el select aún en la velocidad elegida.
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

  const toggleAutoPause = () => {
    const next = !autoPause;
    setAutoPause(next);
    writeAutoPause(next);
  };

  const jumpToCue = useCallback((cue: Cue, index: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = cue.offset + 0.001;
    setCurrentTime(audio.currentTime);
    // Salto manual: la oración de destino pasa a ser la activa y se reinicia la pausa
    // por frase (si no, el siguiente tick la tomaría como ya pausada o terminada).
    lastAutoPauseCueRef.current = -1;
    activeCueRef.current = index;
    setActiveCueIndex(index);
    if (!isPlaying) setIsPlaying(true);
  }, [isPlaying]);

  // R: repetir la oración activa desde su inicio.
  const replayActiveSentence = useCallback(() => {
    const index = activeCueRef.current;
    const cue = cuesByPart[currentIndex]?.cues[index];
    if (cue) jumpToCue(cue, index);
  }, [cuesByPart, currentIndex, jumpToCue]);

  // Atajos: Espacio = reproducir/pausar, R = repetir la oración activa. No actúan con
  // modificadores, auto-repetición ni con el foco en campos o botones (ahí la tecla es
  // la nativa: escribir, elegir velocidad, activar el botón enfocado).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(el.tagName))) return;
      if (e.key === ' ' || e.code === 'Space') {
        if (!audioRef.current) return;
        e.preventDefault(); // Espacio no debe hacer scroll de la página
        setIsPlaying((p) => !p);
      } else if (e.key.toLowerCase() === 'r') {
        replayActiveSentence();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [replayActiveSentence]);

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
                    onClick={() => jumpToCue(cue, i)}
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
            title="Reproducir / pausar (Espacio)"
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
                // Seek manual: reinicia el seguimiento de la pausa por frase.
                lastAutoPauseCueRef.current = -1;
                activeCueRef.current = -1;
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

          <button
            onClick={toggleAutoPause}
            aria-pressed={autoPause}
            title="Pausa al final de cada oración para repetirla (R repite la oración activa)"
            className={`rounded-md border px-2 py-1.5 text-xs ${
              autoPause
                ? 'border-indigo-500 bg-indigo-500/20 text-indigo-200 light:border-indigo-500 light:bg-indigo-100 light:text-indigo-700'
                : 'border-zinc-700 text-zinc-300 hover:bg-zinc-800 light:border-zinc-300 light:text-zinc-700 light:hover:bg-zinc-100'
            }`}
          >
            Pausa por frase
          </button>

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
