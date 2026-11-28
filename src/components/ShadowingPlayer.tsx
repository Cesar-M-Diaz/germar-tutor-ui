import { useEffect, useRef, useState, useCallback } from 'react';
import type { Cue } from '../types/session';
import { useSession } from './SessionContext';
import { t } from '../lib/i18n';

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

/** Barra de tiempo mono con dos dígitos (01:12 / 02:34). */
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

/** LED de estado: encendido (vermilion) o apagado (aro de 1 px). */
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
    setError(false);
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
      const time = audio.currentTime;
      setCurrentTime(time);

      // AB-loop: al llegar a B, volver a A. Se exige a < b como red de
      // seguridad: un loop invertido (a >= b) saltaría a A en cada timeupdate
      // y congelaría el audio en un bucle infinito.
      if (loopRef.current && loopRef.current.a < loopRef.current.b && time >= loopRef.current.b) {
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
        time >= prevEnd &&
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
        if (time >= cue.offset && time < cue.offset + cue.duration) {
          idx = i;
          break;
        }
      }
      // Si estamos en el hueco final tras la última oración, mantenla activa.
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
        setError(true);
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

  const jumpToCue = useCallback(
    (cue: Cue, index: number) => {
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
    },
    [isPlaying],
  );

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

  // Sin partes de audio no hay nada que reproducir ni transcribir (evita
  // "Parte 1 de 0" y el fetch de 'undefined/cues'). Tras todos los hooks.
  if (urls.length === 0) return null;

  const cues = cuesByPart[currentIndex]?.cues ?? [];
  const transcription = cuesByPart[currentIndex]?.text ?? null;

  return (
    <div
      ref={rootRef}
      data-testid="shadowing-player"
      className="fixed inset-x-0 bottom-0 top-12 z-40 flex flex-col bg-[var(--bh-bg)]"
    >
      {/* Transcripción con highlight sincronizado */}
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

      {/* Dock de instrumento: superficie sólida, borde superior de 1 px, safe-area en iOS. */}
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

          {/* Partes P1 / P2 / P3 */}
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

          {/* Seek + indicador del tramo A-B (el ancho lo fija React tras hidratar). */}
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
                // Seek manual: reinicia el seguimiento de la pausa por frase.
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

          {/* Velocidades 0.5× · 0.75× · 1× */}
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

          {/* LOOP A-B con LED de estado */}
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

          {/* AUTO-PAUSE con LED de estado */}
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
