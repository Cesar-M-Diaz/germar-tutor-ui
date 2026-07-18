import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import type { Session, Cue } from '../types/session';
import type { ComprehensionMode, OpenQuestion, MCItem, DictationResult } from '../types/comprehension';
import { generateQuestions, evaluateAnswer, compareTokens } from '../lib/comprehension';

interface Props {
  sessions: Session[];
}

const MODES: { key: ComprehensionMode; label: string }[] = [
  { key: 'open', label: 'Preguntas' },
  { key: 'mc', label: 'V / F' },
  { key: 'dictation', label: 'Dictado' },
];

const SPEEDS = [0.5, 0.75, 1];

function partNumber(file: string): number | null {
  const m = file.match(/-part(\d+)\.ogg$/);
  return m ? Number(m[1]) : null;
}

export function ComprehensionView({ sessions }: Props) {
  // Sesiones con audio, ordenadas por fecha desc.
  const withAudio = useMemo(
    () =>
      sessions
        .filter((s) => s.audioFiles.some((f) => partNumber(f) !== null))
        .slice()
        .sort((a, b) => b.date.localeCompare(a.date)),
    [sessions],
  );

  const [sessionKey, setSessionKey] = useState<string>(() =>
    withAudio.length > 0 ? `${withAudio[0].date}|${withAudio[0].topic}` : '',
  );
  const [partIndex, setPartIndex] = useState(0);
  const [mode, setMode] = useState<ComprehensionMode>('dictation');

  // Modelo activo (leído del localStorage, escrito por SessionContext).
  const [providerId, setProviderId] = useState('');
  const [modelId, setModelId] = useState('');
  useEffect(() => {
    const saved = localStorage.getItem('germar-active-model');
    if (saved) {
      const idx = saved.indexOf(':');
      if (idx > 0) {
        setProviderId(saved.slice(0, idx));
        setModelId(saved.slice(idx + 1));
      }
    }
  }, []);

  const session = useMemo(() => {
    const [d, t] = sessionKey.split('|');
    return withAudio.find((s) => s.date === d && s.topic === t) ?? null;
  }, [sessionKey, withAudio]);

  const parts = useMemo(
    () =>
      (session?.audioFiles ?? [])
        .map(partNumber)
        .filter((n): n is number => n !== null)
        .sort((a, b) => a - b),
    [session],
  );

  const currentPart = parts[partIndex] ?? null;
  const currentPartLabel = currentPart !== null ? `part${currentPart}` : '';

  const audioUrl =
    session && currentPart !== null
      ? `/api/audio/${session.date}/${session.topic}/part${currentPart}`
      : '';

  // Cues de la parte actual (para dictado y como texto fuente para IA).
  const [cues, setCues] = useState<Cue[]>([]);
  const [partText, setPartText] = useState<string>('');
  const loadCues = useCallback(async () => {
    if (!audioUrl) {
      setCues([]);
      setPartText('');
      return;
    }
    const res = await fetch(`${audioUrl}/cues`);
    if (!res.ok) {
      setCues([]);
      setPartText('');
      return;
    }
    const data = await res.json();
    setCues(Array.isArray(data.cues) ? data.cues : []);
    setPartText(typeof data.text === 'string' ? data.text : '');
  }, [audioUrl]);

  useEffect(() => {
    loadCues();
  }, [loadCues]);

  if (withAudio.length === 0) {
    return (
      <div className="py-20 text-center text-zinc-400 light:text-zinc-500">
        No hay sesiones con audio disponibles.
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl">
      {/* Panel de controles: selectores + modo + reproductor, todo alineado. */}
      <div className="mb-6 rounded-xl border border-zinc-800 bg-zinc-900 p-4 light:border-zinc-200 light:bg-white">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <label className="col-span-2 flex flex-col gap-1 text-sm sm:col-span-1">
            <span className="font-medium text-zinc-400 light:text-zinc-500">Sesión</span>
            <select
              value={sessionKey}
              onChange={(e) => {
                setSessionKey(e.target.value);
                setPartIndex(0);
              }}
              className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-100 light:border-zinc-300 light:bg-white light:text-zinc-900"
            >
              {withAudio.map((s) => (
                <option key={`${s.date}-${s.topic}`} value={`${s.date}|${s.topic}`}>
                  {s.date} · {s.titleEs || s.topic}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-zinc-400 light:text-zinc-500">Parte</span>
            <select
              value={partIndex}
              onChange={(e) => setPartIndex(Number(e.target.value))}
              className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-100 light:border-zinc-300 light:bg-white light:text-zinc-900"
            >
              {parts.map((n, i) => (
                <option key={n} value={i}>Parte {n}</option>
              ))}
            </select>
          </label>

          <div className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-zinc-400 light:text-zinc-500">Modo</span>
            <div className="flex gap-1 rounded-md border border-zinc-700 p-1 light:border-zinc-300">
              {MODES.map(({ key, label }) => (
                <button
                  key={key}
                  onClick={() => setMode(key)}
                  aria-pressed={mode === key}
                  className={`flex-1 rounded px-2.5 py-1.5 text-xs font-medium transition ${
                    mode === key
                      ? 'bg-indigo-500 text-white'
                      : 'text-zinc-400 hover:text-zinc-200 light:text-zinc-500 light:hover:text-zinc-700'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {mode !== 'dictation' && (
          <div className="mt-3 border-t border-zinc-800 pt-3 light:border-zinc-200">
            <MiniPlayer key={audioUrl} url={audioUrl} />
          </div>
        )}
      </div>

      <div>
        {mode === 'open' && (
          <OpenMode
            date={session?.date ?? ''}
            topic={session?.topic ?? ''}
            part={currentPartLabel}
            germanText={partText}
            providerId={providerId}
            modelId={modelId}
          />
        )}
        {mode === 'mc' && (
          <MCMode
            date={session?.date ?? ''}
            topic={session?.topic ?? ''}
            part={currentPartLabel}
            germanText={partText}
            providerId={providerId}
            modelId={modelId}
          />
        )}
        {mode === 'dictation' && <DictationMode cues={cues} audioUrl={audioUrl} />}
      </div>
    </div>
  );
}

// --- Reproductor mínimo: play/pausa + seek + velocidad, sin transcripción ---

function MiniPlayer({ url }: { url: string }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [rate, setRate] = useState(0.75);

  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    a.playbackRate = rate;
  }, [rate]);

  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    const onTime = () => setTime(a.currentTime);
    const onDur = () => isFinite(a.duration) && a.duration > 0 && setDuration(a.duration);
    a.addEventListener('timeupdate', onTime);
    a.addEventListener('durationchange', onDur);
    return () => {
      a.removeEventListener('timeupdate', onTime);
      a.removeEventListener('durationchange', onDur);
    };
  }, []);

  const fmt = (t: number) => {
    if (!isFinite(t)) return '0:00';
    return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  };

  return (
    <div className="flex flex-wrap items-center gap-3">
      <button
        onClick={() => {
          const a = audioRef.current;
          if (!a) return;
          if (playing) {
            a.pause();
            setPlaying(false);
          } else {
            a.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
          }
        }}
        className="rounded-md bg-indigo-500 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-600"
      >
        {playing ? 'Pausa' : '▶ Reproducir'}
      </button>
      <input
        type="range"
        min={0}
        max={duration || 1}
        step={0.1}
        value={time}
        onChange={(e) => {
          const t = Number(e.target.value);
          if (audioRef.current) audioRef.current.currentTime = t;
          setTime(t);
        }}
        className="min-w-24 flex-1 accent-indigo-500"
      />
      <span className="shrink-0 font-mono text-xs text-zinc-400 tabular-nums light:text-zinc-500">
        {fmt(time)} / {fmt(duration)}
      </span>
      <select
        value={rate}
        onChange={(e) => setRate(Number(e.target.value))}
        className="shrink-0 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-2 text-xs text-zinc-200 light:border-zinc-300 light:bg-white light:text-zinc-700"
      >
        {SPEEDS.map((s) => (
          <option key={s} value={s}>{s}×</option>
        ))}
      </select>
      <audio ref={audioRef} src={url} preload="metadata" />
    </div>
  );
}

// --- Modo: preguntas abiertas con evaluación IA ---

function OpenMode({
  date,
  topic,
  part,
  germanText,
  providerId,
  modelId,
}: {
  date: string;
  topic: string;
  part: string;
  germanText: string;
  providerId: string;
  modelId: string;
}) {
  const [questions, setQuestions] = useState<OpenQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [evaluatingId, setEvaluatingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleGenerate = useCallback(async () => {
    if (!germanText) {
      setError('Esta parte no tiene texto de alineación.');
      return;
    }
    if (!providerId || !modelId) {
      setError('Selecciona un modelo en una sesión primero (botón Asistente).');
      return;
    }
    setLoading(true);
    setError(null);
    setQuestions([]);
    setAnswers({});
    try {
      const res = await generateQuestions({ date, topic, part, mode: 'open', providerId, modelId });
      if (res.mode === 'open') {
        setQuestions(res.questions.map((q, i) => ({ id: `q${i}`, question: q })));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error generando preguntas.');
    } finally {
      setLoading(false);
    }
  }, [germanText, providerId, modelId, date, topic, part]);

  const handleEvaluate = useCallback(
    async (q: OpenQuestion) => {
      const userAnswer = answers[q.id]?.trim() ?? '';
      if (!userAnswer) return;
      setEvaluatingId(q.id);
      try {
        const res = await evaluateAnswer({
          question: q.question,
          userAnswer,
          germanText,
          providerId,
          modelId,
        });
        setQuestions((prev) =>
          prev.map((x) => (x.id === q.id ? { ...x, evaluation: res } : x)),
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Error evaluando.');
      } finally {
        setEvaluatingId(null);
      }
    },
    [answers, germanText, providerId, modelId],
  );

  return (
    <div>
      <button
        onClick={handleGenerate}
        disabled={loading}
        className="mb-4 rounded-md bg-indigo-500 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-600 disabled:opacity-50"
      >
        {loading ? 'Generando…' : questions.length ? 'Regenerar preguntas' : 'Generar preguntas'}
      </button>
      {error && <p className="mb-4 text-sm text-red-400">{error}</p>}
      <div className="space-y-5">
        {questions.map((q, i) => (
          <div key={q.id} className="rounded-lg border border-zinc-800 bg-zinc-900 p-4 light:border-zinc-200 light:bg-white">
            <p className="mb-2 font-medium text-zinc-100 light:text-zinc-900">{i + 1}. {q.question}</p>
            <textarea
              value={answers[q.id] ?? ''}
              onChange={(e) => setAnswers((p) => ({ ...p, [q.id]: e.target.value }))}
              placeholder="Tu respuesta en español…"
              rows={2}
              className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 light:border-zinc-300 light:bg-white light:text-zinc-900"
            />
            <div className="mt-2 flex items-center gap-3">
              <button
                onClick={() => handleEvaluate(q)}
                disabled={evaluatingId === q.id || !(answers[q.id]?.trim())}
                className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {evaluatingId === q.id ? 'Evaluando…' : 'Evaluar'}
              </button>
              {q.evaluation && (
                <span className={`text-xs font-semibold ${q.evaluation.correct ? 'text-emerald-400' : 'text-amber-400'}`}>
                  {q.evaluation.correct ? '✓ Correcto' : '✗ Revisar'}
                </span>
              )}
            </div>
            {q.evaluation && (
              <p className="mt-2 text-sm text-zinc-300 light:text-zinc-700">{q.evaluation.feedback}</p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// --- Modo: verdadero/falso con corrección ---

function MCMode({
  date,
  topic,
  part,
  germanText,
  providerId,
  modelId,
}: {
  date: string;
  topic: string;
  part: string;
  germanText: string;
  providerId: string;
  modelId: string;
}) {
  const [items, setItems] = useState<MCItem[]>([]);
  const [picks, setPicks] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleGenerate = useCallback(async () => {
    if (!germanText) {
      setError('Esta parte no tiene texto de alineación.');
      return;
    }
    if (!providerId || !modelId) {
      setError('Selecciona un modelo en una sesión primero (botón Asistente).');
      return;
    }
    setLoading(true);
    setError(null);
    setItems([]);
    setPicks({});
    setChecked(false);
    try {
      const res = await generateQuestions({ date, topic, part, mode: 'mc', providerId, modelId });
      if (res.mode === 'mc') {
        setItems(res.items.map((it, i) => ({ id: `m${i}`, ...it })));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error generando afirmaciones.');
    } finally {
      setLoading(false);
    }
  }, [germanText, providerId, modelId, date, topic, part]);

  const score = checked ? items.filter((it) => picks[it.id] === it.answer).length : 0;

  return (
    <div>
      <div className="mb-4 flex items-center gap-3">
        <button
          onClick={handleGenerate}
          disabled={loading}
          className="rounded-md bg-indigo-500 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-600 disabled:opacity-50"
        >
          {loading ? 'Generando…' : items.length ? 'Regenerar' : 'Generar afirmaciones'}
        </button>
        {items.length > 0 && !checked && (
          <button
            onClick={() => setChecked(true)}
            className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            Comprobar
          </button>
        )}
        {checked && (
          <span className="text-sm font-semibold text-zinc-200 light:text-zinc-800">
            {score} / {items.length} correctas
          </span>
        )}
      </div>
      {error && <p className="mb-4 text-sm text-red-400">{error}</p>}
      <div className="space-y-3">
        {items.map((it, i) => {
          const picked = picks[it.id];
          const isCorrect = checked && picked === it.answer;
          return (
            <div
              key={it.id}
              className={`rounded-lg border p-4 ${
                checked
                  ? isCorrect
                    ? 'border-emerald-700 bg-emerald-900/20 light:border-emerald-300 light:bg-emerald-50'
                    : 'border-red-800 bg-red-900/20 light:border-red-300 light:bg-red-50'
                  : 'border-zinc-800 bg-zinc-900 light:border-zinc-200 light:bg-white'
              }`}
            >
              <p className="mb-3 font-medium text-zinc-100 light:text-zinc-900">{i + 1}. {it.statement}</p>
              <div className="flex gap-2">
                {[true, false].map((v) => (
                  <button
                    key={String(v)}
                    onClick={() => !checked && setPicks((p) => ({ ...p, [it.id]: v }))}
                    disabled={checked}
                    className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                      picked === v
                        ? checked
                          ? v === it.answer
                            ? 'bg-emerald-600 text-white'
                            : 'bg-red-600 text-white'
                          : 'bg-indigo-500 text-white'
                        : 'border border-zinc-700 text-zinc-300 light:border-zinc-300 light:text-zinc-700'
                    }`}
                  >
                    {v ? 'Verdadero' : 'Falso'}
                  </button>
                ))}
              </div>
              {checked && (
                <p className="mt-2 text-xs text-zinc-400 light:text-zinc-500">{it.explanation}</p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// --- Modo: dictado por frases (sin IA) ---

function DictationMode({ cues, audioUrl }: { cues: Cue[]; audioUrl: string }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  // [a, b) window que delimita la frase en reproducción. Guardado en ref
  // porque el listener de timeupdate se registra una sola vez y necesita el
  // valor más reciente sin re-suscribirse.
  const phraseWindowRef = useRef<{ a: number; b: number } | null>(null);
  const [order, setOrder] = useState<number[]>([]);
  const [pos, setPos] = useState(0);
  const [input, setInput] = useState('');
  const [result, setResult] = useState<DictationResult | null>(null);
  const [score, setScore] = useState({ correct: 0, total: 0 });
  const [playing, setPlaying] = useState(false);

  // Re-baraja al cambiar de parte.
  useEffect(() => {
    setOrder(cues.length > 0 ? shuffleIndices(cues.length) : []);
    setPos(0);
    setInput('');
    setResult(null);
    setScore({ correct: 0, total: 0 });
  }, [cues]);

  // Listener de fin de frase + sincronizo el estado playing con el <audio>.
  // Se re-registra al cambiar de URL (el <audio> recarga src).
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    const onTime = () => {
      const w = phraseWindowRef.current;
      if (w && a.currentTime >= w.b) {
        // Volvemos al inicio de la frase y pausamos: efecto "sonó una vez".
        a.pause();
        a.currentTime = w.a;
        phraseWindowRef.current = null;
        setPlaying(false);
      }
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onEnded = () => setPlaying(false);
    a.addEventListener('timeupdate', onTime);
    a.addEventListener('play', onPlay);
    a.addEventListener('pause', onPause);
    a.addEventListener('ended', onEnded);
    return () => {
      a.removeEventListener('timeupdate', onTime);
      a.removeEventListener('play', onPlay);
      a.removeEventListener('pause', onPause);
      a.removeEventListener('ended', onEnded);
    };
  }, [audioUrl]);

  if (cues.length === 0) {
    return <p className="text-sm text-zinc-400 light:text-zinc-500">Esta parte no tiene frases para dictar (sin cues de alineación).</p>;
  }

  const currentCue = cues[order[pos]];

  // Reproduce solo la frase actual (offset..offset+duration) y se detiene al
  // final. Si ya está sonando, pausa (toggle).
  const togglePlay = () => {
    const a = audioRef.current;
    if (!a || !currentCue) return;
    if (playing) {
      a.pause();
      return;
    }
    // Si el cursor está fuera de la frase, lo reposicionamos al inicio.
    const a0 = currentCue.offset + 0.01;
    const b0 = currentCue.offset + currentCue.duration;
    if (a.currentTime < currentCue.offset || a.currentTime >= b0) {
      a.currentTime = a0;
    }
    phraseWindowRef.current = { a: currentCue.offset, b: b0 };
    a.play().catch(() => {});
  };

  const handleCheck = () => {
    if (!currentCue || !input.trim()) return;
    const r = compareTokens(input, currentCue.text);
    setResult(r);
    setScore((s) => ({ correct: s.correct + (r.accuracy >= 0.8 ? 1 : 0), total: s.total + 1 }));
  };

  const handleNext = () => {
    setPos((p) => (p + 1) % order.length);
    setInput('');
    setResult(null);
    // Detener cualquier reproducción al cambiar de frase.
    const a = audioRef.current;
    if (a) { a.pause(); }
    phraseWindowRef.current = null;
    setPlaying(false);
  };

  return (
    <div>
      <audio ref={audioRef} src={audioUrl} preload="metadata" />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <button
          onClick={togglePlay}
          className="rounded-md bg-indigo-500 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-600"
        >
          {playing ? '⏸ Pausar' : '▶ Reproducir oración'} {pos + 1}
        </button>
        <span className="text-sm text-zinc-400 light:text-zinc-500">
          Puntaje: {score.correct} / {score.total}
        </span>
      </div>
      <input
        type="text"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && handleCheck()}
        placeholder="Escribe lo que oíste…"
        className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-4 py-2 text-zinc-100 light:border-zinc-300 light:bg-white light:text-zinc-900"
      />
      <div className="mt-3 flex gap-2">
        {!result ? (
          <button
            onClick={handleCheck}
            disabled={!input.trim()}
            className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            Comprobar
          </button>
        ) : (
          <button
            onClick={handleNext}
            className="rounded-md bg-indigo-500 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-600"
          >
            Siguiente oración →
          </button>
        )}
      </div>
      {result && (
        <div className="mt-4 rounded-lg border border-zinc-800 bg-zinc-900 p-4 light:border-zinc-200 light:bg-white">
          <p className="mb-1 text-xs text-zinc-500 light:text-zinc-400">
            Precisión: {Math.round(result.accuracy * 100)}%
          </p>
          <p className="flex flex-wrap gap-1 text-lg leading-relaxed">
            {result.tokens.map((t, i) => (
              <span
                key={i}
                className={
                  t.word === ''
                    ? 'text-zinc-600'
                    : t.correct
                      ? 'text-emerald-400'
                      : 'text-red-400 underline decoration-red-600'
                }
              >
                {t.word === '' ? '…' : t.word}
              </span>
            ))}
          </p>
        </div>
      )}
    </div>
  );
}

function shuffleIndices(n: number): number[] {
  const out = Array.from({ length: n }, (_, i) => i);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
