import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import type { Session } from '../types/session';
import type { ComprehensionMode, OpenQuestion, MCItem } from '../types/comprehension';
import { generateQuestions, evaluateAnswer } from '../lib/comprehension';
import { ModelSelector } from './ModelSelector';

interface Props {
  sessions: Session[];
}

const MODES: { key: ComprehensionMode; label: string }[] = [
  { key: 'open', label: 'Preguntas' },
  { key: 'mc', label: 'V / F' },
];

const SPEEDS = [0.5, 0.75, 1];

/** Clave de localStorage compartida con SessionContext ("providerId:modelId"). */
const MODEL_STORAGE_KEY = 'germar-active-model';

/** Modelo guardado; null si falta, está mal formado o el storage no está disponible. */
function readSavedModel(): { providerId: string; modelId: string } | null {
  try {
    const saved = localStorage.getItem(MODEL_STORAGE_KEY);
    const idx = saved ? saved.indexOf(':') : -1;
    if (!saved || idx <= 0) return null;
    return { providerId: saved.slice(0, idx), modelId: saved.slice(idx + 1) };
  } catch {
    return null;
  }
}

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
  const [mode, setMode] = useState<ComprehensionMode>('open');

  // Modelo activo: el guardado en localStorage o, si no hay ninguno, el primer
  // proveedor disponible. ModelSelector elige su primer modelo al cargar la lista
  // y reporta la selección con onSelect.
  const [providerId, setProviderId] = useState('');
  const [modelId, setModelId] = useState('');
  useEffect(() => {
    let cancelled = false;
    const saved = readSavedModel();
    if (saved) {
      setProviderId(saved.providerId);
      setModelId(saved.modelId);
    } else {
      fetch('/api/providers')
        .then((r) => r.json())
        .then((data: { providers?: { id: string }[] }) => {
          const first = data.providers?.[0]?.id;
          if (!cancelled && first) setProviderId(first);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSelectModel = useCallback((pid: string, mid: string) => {
    setProviderId(pid);
    setModelId(mid);
    try {
      localStorage.setItem(MODEL_STORAGE_KEY, `${pid}:${mid}`);
    } catch {
      // Sin storage, la selección vale solo para esta vista.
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

  // Texto fuente de la parte actual (leído del sidecar de cues, alimenta los
  // modos de IA: preguntas y V/F).
  const [partText, setPartText] = useState<string>('');
  // Token de secuencia: descarta respuestas de fetches que ya no corresponden
  // a la parte/sesión actual (cambio rápido de parte).
  const cuesTokenRef = useRef(0);
  const loadCues = useCallback(async () => {
    const token = ++cuesTokenRef.current;
    if (!audioUrl) {
      setPartText('');
      return;
    }
    const res = await fetch(`${audioUrl}/cues`);
    if (token !== cuesTokenRef.current) return;
    if (!res.ok) {
      setPartText('');
      return;
    }
    const data = await res.json();
    if (token !== cuesTokenRef.current) return;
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
      {/* Panel de controles: modelo + selectores + modo + reproductor, todo alineado. */}
      <div className="mb-6 rounded-xl border border-zinc-800 bg-zinc-900 p-4 light:border-zinc-200 light:bg-white">
        <div className="mb-3 flex items-center gap-3 text-sm">
          <span className="font-medium text-zinc-400 light:text-zinc-500">Modelo</span>
          <ModelSelector activeProvider={providerId} activeModel={modelId} onSelect={handleSelectModel} />
        </div>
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

        <div className="mt-3 border-t border-zinc-800 pt-3 light:border-zinc-200">
          <MiniPlayer key={audioUrl} url={audioUrl} />
        </div>
      </div>

      <div>
        {mode === 'open' && (
          <OpenMode
            key={`open|${session?.date ?? ''}|${session?.topic ?? ''}|${currentPartLabel}`}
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
            key={`mc|${session?.date ?? ''}|${session?.topic ?? ''}|${currentPartLabel}`}
            date={session?.date ?? ''}
            topic={session?.topic ?? ''}
            part={currentPartLabel}
            germanText={partText}
            providerId={providerId}
            modelId={modelId}
          />
        )}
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

  // La velocidad va en el elemento y también como default: al cargar un src
  // nuevo el navegador reinicia playbackRate a defaultPlaybackRate (1.0), así
  // que se reaplica en cada loadedmetadata para que UI y audio no diverjan.
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    const apply = () => {
      a.defaultPlaybackRate = rate;
      a.playbackRate = rate;
    };
    apply();
    a.addEventListener('loadedmetadata', apply);
    return () => a.removeEventListener('loadedmetadata', apply);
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
        aria-label="Progreso del audio"
        className="min-w-24 flex-1 accent-indigo-500"
      />
      <span className="shrink-0 font-mono text-xs text-zinc-400 tabular-nums light:text-zinc-500">
        {fmt(time)} / {fmt(duration)}
      </span>
      <select
        value={rate}
        onChange={(e) => setRate(Number(e.target.value))}
        aria-label="Velocidad de reproducción"
        className="shrink-0 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-2 text-xs text-zinc-200 light:border-zinc-300 light:bg-white light:text-zinc-700"
      >
        {SPEEDS.map((s) => (
          <option key={s} value={s}>{s}×</option>
        ))}
      </select>
      <audio
        ref={audioRef}
        src={url}
        preload="metadata"
        onEnded={() => {
          setPlaying(false);
          setTime(0);
        }}
      />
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
      setError('Selecciona un modelo arriba.');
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
          date,
          topic,
          part,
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
    [answers, date, topic, part, providerId, modelId],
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
      setError('Selecciona un modelo arriba.');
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

