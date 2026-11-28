import { useState, useEffect, useCallback, useRef, useMemo, type ReactNode } from 'react';
import type { Session } from '../types/session';
import type { BaseLanguage } from '../lib/preferences';
import type { ComprehensionMode, OpenQuestion, MCItem } from '../types/comprehension';
import { generateQuestions, evaluateAnswer } from '../lib/comprehension';
import { t } from '../lib/i18n';
import { ModelSelector } from './ModelSelector';

interface Props {
  sessions: Session[];
  /** Idioma base de la interfaz y de la referencia; por defecto español. */
  lang?: BaseLanguage;
}

const MODES: { key: ComprehensionMode; labelKey: 'comprehension.modeOpen' | 'comprehension.modeTrueFalse' }[] = [
  { key: 'open', labelKey: 'comprehension.modeOpen' },
  { key: 'mc', labelKey: 'comprehension.modeTrueFalse' },
];

const SPEEDS = [0.5, 0.75, 1];

/**
 * Micro-etiquetas que el diccionario compartido (src/lib/i18n.ts, otro carril)
 * todavía no expone; se mantienen bilingües para no dejar huecos.
 */
const COPY: Record<BaseLanguage, { mode: string; audioProgress: string }> = {
  es: { mode: 'Modo', audioProgress: 'Progreso del audio' },
  en: { mode: 'Mode', audioProgress: 'Audio progress' },
};

const FIELD =
  'min-h-11 w-full rounded-[3px] border border-[var(--bh-border-strong)] bg-[var(--bh-bg)] px-3 py-2 text-base text-[var(--bh-text)] placeholder:text-[var(--bh-muted)] focus:border-vermilion focus:outline-none focus:ring-2 focus:ring-vermilion/25 sm:min-h-0 sm:text-sm';

const SELECT_FIELD = `${FIELD} pr-9`;

const LABEL = 'mb-1 block font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--bh-muted)]';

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

/** Verdict/veredicto: caja Bauhaus con borde izquierdo esmeralda o vermilion. */
function Verdict({
  correct,
  label,
  children,
}: {
  correct: boolean;
  label: string;
  children?: ReactNode;
}) {
  return (
    <div
      className={
        correct
          ? 'border-l-2 border-l-emerald-500 bg-emerald-500/5 py-1 pl-3'
          : 'border-l-2 border-l-red-500 bg-red-500/5 py-1 pl-3'
      }
    >
      <p
        className={
          correct
            ? 'font-mono text-[10px] uppercase tracking-[0.16em] text-emerald-400 light:text-emerald-700'
            : 'font-mono text-[10px] uppercase tracking-[0.16em] text-red-400 light:text-red-700'
        }
      >
        {label}
      </p>
      {children}
    </div>
  );
}

export function ComprehensionView({ sessions, lang = 'es' }: Props) {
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
    const [d, t0] = sessionKey.split('|');
    return withAudio.find((s) => s.date === d && s.topic === t0) ?? null;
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

  const copy = COPY[lang];

  if (withAudio.length === 0) {
    return (
      <div className="bh-card flex flex-col items-center px-6 py-16 text-center">
        <span className="bh-led mb-4" aria-hidden="true" />
        <p className="max-w-sm text-sm text-[var(--bh-muted)]">{t(lang, 'comprehension.empty')}</p>
        <a href="/" className="bh-btn-outline mt-6">
          {t(lang, 'nav.feed')}
        </a>
      </div>
    );
  }

  const partOptions = parts.map((n) => ({ value: n, label: `${t(lang, 'comprehension.part')} ${n}` }));

  return (
    <div>
      {/* Panel de controles: modelo + selectores + modo + reproductor. */}
      <div className="bh-card mb-6">
        <div className="flex flex-wrap items-center gap-3 border-b border-[var(--bh-border)] bg-[var(--bh-surface-2)] px-4 py-2.5">
          <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--bh-muted)]">
            {t(lang, 'generation.model')}
          </span>
          <ModelSelector
            lang={lang}
            align="left"
            activeProvider={providerId}
            activeModel={modelId}
            onSelect={handleSelectModel}
          />
        </div>

        <div className="grid gap-3 p-4 sm:grid-cols-12">
          <label className="flex flex-col gap-1 sm:col-span-5">
            <span className={LABEL}>{t(lang, 'comprehension.session')}</span>
            <select
              value={sessionKey}
              onChange={(e) => {
                setSessionKey(e.target.value);
                setPartIndex(0);
              }}
              className={SELECT_FIELD}
            >
              {withAudio.map((s) => (
                <option key={`${s.date}-${s.topic}`} value={`${s.date}|${s.topic}`}>
                  {s.date} · {(lang === 'en' && s.titleEn) || s.titleEs || s.topic}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 sm:col-span-3">
            <span className={LABEL}>{t(lang, 'comprehension.part')}</span>
            <select
              value={partIndex}
              onChange={(e) => setPartIndex(Number(e.target.value))}
              className={SELECT_FIELD}
            >
              {partOptions.map((option, i) => (
                <option key={option.value} value={i}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          <div className="flex flex-col gap-1 sm:col-span-4">
            <span className={LABEL}>{copy.mode}</span>
            <div className="flex gap-1 rounded-[3px] border border-[var(--bh-border)] bg-[var(--bh-bg)] p-1">
              {MODES.map(({ key, labelKey }) => {
                const active = mode === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setMode(key)}
                    aria-pressed={active}
                    className={
                      active
                        ? 'min-h-10 flex-1 rounded-[2px] bg-vermilion px-2 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.02em] text-[var(--bh-accent-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vermilion sm:min-h-0 sm:text-[9px]'
                        : 'min-h-10 flex-1 rounded-[2px] px-2 py-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.02em] text-[var(--bh-muted)] transition hover:text-[var(--bh-text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vermilion sm:min-h-0 sm:text-[9px]'
                    }
                  >
                    {t(lang, labelKey)}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="border-t border-[var(--bh-border)] px-4 py-3">
          <MiniPlayer
            key={audioUrl}
            url={audioUrl}
            lang={lang}
            progressLabel={copy.audioProgress}
          />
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
            lang={lang}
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
            lang={lang}
          />
        )}
      </div>
    </div>
  );
}

// --- Reproductor mínimo: play/pausa + seek + velocidad, sin transcripción ---

function MiniPlayer({
  url,
  lang,
  progressLabel,
}: {
  url: string;
  lang: BaseLanguage;
  progressLabel: string;
}) {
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

  const fmt = (value: number) => {
    if (!isFinite(value)) return '0:00';
    return `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}`;
  };

  return (
    <div className="flex flex-wrap items-center gap-2 sm:gap-3">
      <button
        type="button"
        onClick={() => {
          const a = audioRef.current;
          if (!a) return;
          if (playing) {
            a.pause();
            setPlaying(false);
          } else {
            a.play()
              .then(() => setPlaying(true))
              .catch(() => setPlaying(false));
          }
        }}
        className="bh-btn-primary min-h-10 px-2.5 py-2 text-[10px] sm:min-h-0 sm:px-3"
      >
        <span aria-hidden="true">{playing ? '❚❚' : '▶'}</span>
        {playing ? t(lang, 'audio.pause') : t(lang, 'audio.play')}
      </button>
      <input
        type="range"
        min={0}
        max={duration || 1}
        step={0.1}
        value={time}
        onChange={(e) => {
          const next = Number(e.target.value);
          if (audioRef.current) audioRef.current.currentTime = next;
          setTime(next);
        }}
        aria-label={progressLabel}
        className="order-3 h-2 w-full accent-vermilion sm:order-none sm:h-auto sm:min-w-24 sm:flex-1"
      />
      <span className="ml-auto shrink-0 font-mono text-[11px] tabular-nums text-[var(--bh-muted)] sm:ml-0 sm:text-xs">
        {fmt(time)} / {fmt(duration)}
      </span>
      <select
        value={rate}
        onChange={(e) => setRate(Number(e.target.value))}
        aria-label={t(lang, 'audio.speed')}
        className="min-h-10 shrink-0 rounded-[3px] border border-[var(--bh-border-strong)] bg-[var(--bh-bg)] px-1.5 py-1.5 font-mono text-base text-[var(--bh-text)] sm:min-h-0 sm:px-2 sm:text-[11px]"
      >
        {SPEEDS.map((speed) => (
          <option key={speed} value={speed}>
            {speed}×
          </option>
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
  lang,
}: {
  date: string;
  topic: string;
  part: string;
  germanText: string;
  providerId: string;
  modelId: string;
  lang: BaseLanguage;
}) {
  const [questions, setQuestions] = useState<OpenQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [evaluatingId, setEvaluatingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canGenerate = Boolean(germanText) && Boolean(providerId) && Boolean(modelId) && !loading;

  const handleGenerate = useCallback(async () => {
    if (!germanText || !providerId || !modelId) return;
    setLoading(true);
    setError(null);
    setQuestions([]);
    setAnswers({});
    try {
      const res = await generateQuestions({
        date,
        topic,
        part,
        mode: 'open',
        providerId,
        modelId,
        // La API resuelve el idioma de las explicaciones con este campo; el
        // helper cliente aún no lo declara en su tipo.
        baseLanguage: lang,
      } as Parameters<typeof generateQuestions>[0]);
      if (res.mode === 'open') {
        setQuestions(res.questions.map((q, i) => ({ id: `q${i}`, question: q })));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t(lang, 'common.error'));
    } finally {
      setLoading(false);
    }
  }, [germanText, providerId, modelId, date, topic, part, lang]);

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
          baseLanguage: lang,
        } as Parameters<typeof evaluateAnswer>[0]);
        setQuestions((prev) => prev.map((x) => (x.id === q.id ? { ...x, evaluation: res } : x)));
      } catch (e) {
        setError(e instanceof Error ? e.message : t(lang, 'common.error'));
      } finally {
        setEvaluatingId(null);
      }
    },
    [answers, date, topic, part, providerId, modelId, lang],
  );

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={handleGenerate}
          disabled={!canGenerate}
          className="bh-btn-primary min-h-11 w-full sm:min-h-0 sm:w-auto"
        >
          {loading ? t(lang, 'comprehension.generating') : t(lang, 'comprehension.generate')}
        </button>
        {!germanText && (
          <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--bh-muted)]">
            {t(lang, 'audio.noCues')}
          </p>
        )}
      </div>

      {error && (
        <p
          role="alert"
          className="mb-4 rounded-[3px] border border-red-500/50 bg-red-500/10 px-3 py-2 text-sm text-red-400 light:text-red-700"
        >
          {error}
        </p>
      )}

      <ol className="space-y-3">
        {questions.map((q, index) => (
          <li key={q.id} className="bh-card p-4">
            <p className="flex items-start gap-2">
              <span className="mt-0.5 font-mono text-[10px] tabular-nums text-vermilion">
                {String(index + 1).padStart(2, '0')}
              </span>
              <span className="text-sm font-medium text-[var(--bh-text)]">{q.question}</span>
            </p>
            <textarea
              value={answers[q.id] ?? ''}
              onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
              placeholder={t(lang, 'comprehension.enterAnswer')}
              aria-label={t(lang, 'comprehension.enterAnswer')}
              rows={2}
              className={`mt-3 ${FIELD}`}
            />
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => handleEvaluate(q)}
                disabled={evaluatingId === q.id || !(answers[q.id]?.trim())}
                className="bh-btn-outline px-3 py-1.5 text-[10px]"
              >
                {evaluatingId === q.id
                  ? t(lang, 'comprehension.evaluating')
                  : t(lang, 'comprehension.evaluate')}
              </button>
            </div>
            {q.evaluation && (
              <div className="mt-3">
                <Verdict
                  correct={q.evaluation.correct}
                  label={
                    q.evaluation.correct
                      ? t(lang, 'comprehension.correct')
                      : t(lang, 'comprehension.incorrect')
                  }
                >
                  <p className="mt-1 text-sm text-[var(--bh-text)]">
                    <span className="mr-2 font-mono text-[9px] uppercase tracking-[0.14em] text-[var(--bh-muted)]">
                      {t(lang, 'comprehension.feedback')}
                    </span>
                    {q.evaluation.feedback}
                  </p>
                </Verdict>
              </div>
            )}
          </li>
        ))}
      </ol>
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
  lang,
}: {
  date: string;
  topic: string;
  part: string;
  germanText: string;
  providerId: string;
  modelId: string;
  lang: BaseLanguage;
}) {
  const [items, setItems] = useState<MCItem[]>([]);
  const [picks, setPicks] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canGenerate = Boolean(germanText) && Boolean(providerId) && Boolean(modelId) && !loading;

  const handleGenerate = useCallback(async () => {
    if (!germanText || !providerId || !modelId) return;
    setLoading(true);
    setError(null);
    setItems([]);
    setPicks({});
    setChecked(false);
    try {
      const res = await generateQuestions({
        date,
        topic,
        part,
        mode: 'mc',
        providerId,
        modelId,
        baseLanguage: lang,
      } as Parameters<typeof generateQuestions>[0]);
      if (res.mode === 'mc') {
        setItems(res.items.map((item, i) => ({ id: `m${i}`, ...item })));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t(lang, 'common.error'));
    } finally {
      setLoading(false);
    }
  }, [germanText, providerId, modelId, date, topic, part, lang]);

  const score = checked ? items.filter((item) => picks[item.id] === item.answer).length : 0;
  const answered = items.length > 0 && items.every((item) => picks[item.id] !== undefined);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={handleGenerate}
          disabled={!canGenerate}
          className="bh-btn-primary min-h-11 w-full sm:min-h-0 sm:w-auto"
        >
          {loading ? t(lang, 'comprehension.generating') : t(lang, 'comprehension.generate')}
        </button>
        {items.length > 0 && !checked && (
          <button
            type="button"
            onClick={() => setChecked(true)}
            disabled={!answered}
            className="bh-btn-outline"
          >
            {t(lang, 'common.confirm')}
          </button>
        )}
        {checked && (
          <span className="font-mono text-[11px] uppercase tracking-[0.1em] text-[var(--bh-muted)]">
            {t(lang, 'comprehension.score', { correct: score, total: items.length })}
          </span>
        )}
        {!germanText && (
          <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--bh-muted)]">
            {t(lang, 'audio.noCues')}
          </p>
        )}
      </div>

      {error && (
        <p
          role="alert"
          className="mb-4 rounded-[3px] border border-red-500/50 bg-red-500/10 px-3 py-2 text-sm text-red-400 light:text-red-700"
        >
          {error}
        </p>
      )}

      <ol className="space-y-3">
        {items.map((item, index) => {
          const picked = picks[item.id];
          const isCorrect = checked && picked === item.answer;
          return (
            <li
              key={item.id}
              className={
                checked
                  ? isCorrect
                    ? 'border-l-2 border-l-emerald-500 bg-emerald-500/5 py-3 pl-4 pr-4'
                    : 'border-l-2 border-l-red-500 bg-red-500/5 py-3 pl-4 pr-4'
                  : 'bh-card p-4'
              }
            >
              <p className="flex items-start gap-2">
                <span className="mt-0.5 font-mono text-[10px] tabular-nums text-vermilion">
                  {String(index + 1).padStart(2, '0')}
                </span>
                <span className="text-sm font-medium text-[var(--bh-text)]">{item.statement}</span>
              </p>
              <div className="mt-3 flex items-center gap-2">
                {[true, false].map((value) => {
                  const isPicked = picked === value;
                  const stateClass = isPicked
                    ? checked
                      ? value === item.answer
                        ? 'border-emerald-500 bg-emerald-500/15 text-emerald-400 light:text-emerald-700'
                        : 'border-red-500 bg-red-500/15 text-red-400 light:text-red-700'
                      : 'border-vermilion bg-[var(--bh-accent-soft)] text-vermilion'
                    : 'border-[var(--bh-border-strong)] text-[var(--bh-muted)] hover:text-[var(--bh-text)]';
                  return (
                    <button
                      key={String(value)}
                      type="button"
                      onClick={() => !checked && setPicks((prev) => ({ ...prev, [item.id]: value }))}
                      disabled={checked}
                      aria-pressed={isPicked}
                      aria-label={value ? t(lang, 'common.yes') : t(lang, 'common.no')}
                      className={`flex h-11 w-12 items-center justify-center rounded-[3px] border font-mono text-sm transition disabled:cursor-default sm:h-8 sm:w-9 ${stateClass}`}
                    >
                      <span aria-hidden="true">{value ? '✓' : '✗'}</span>
                    </button>
                  );
                })}
                {checked && (
                  <div className="ml-auto">
                    <Verdict
                      correct={isCorrect}
                      label={
                        isCorrect
                          ? t(lang, 'comprehension.correct')
                          : t(lang, 'comprehension.incorrect')
                      }
                    />
                  </div>
                )}
              </div>
              {checked && (
                <p className="mt-2 text-xs text-[var(--bh-muted)]">{item.explanation}</p>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
