import { useState, useEffect, useCallback, useRef } from 'react';
import type React from 'react';
import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { ModelSelector } from './ModelSelector';
import { REASONING_EFFORTS, type ReasoningEffort } from '../types/provider';
import { Markdown } from './Markdown';

export interface DrawerSeed {
  text: string;
  mode: 'translate' | 'grammar';
  rect: DOMRect;
}

/** Evento de window: el vocabulario cambió fuera de este drawer (p. ej. guardar desde el lector). */
export const VOCAB_CHANGED_EVENT = 'vocab:changed';

interface VocabWord {
  id: string;
  word: string;
  translation: string | null;
  context: string | null;
  ai_note: string | null;
}

interface Props {
  open: boolean;
  onClose: () => void;
  sessionDate: string;
  sessionTopic: string;
  seed: DrawerSeed | null;
  activeProvider: string;
  activeModel: string;
  reasoningEffort: ReasoningEffort | null;
  onProviderModelChange: (providerId: string, modelId: string) => void;
  onReasoningEffortChange: (v: ReasoningEffort | null) => void;
}

function stripThinking(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .replace(/<think>[\s\S]*$/g, '')
    .trim();
}

function getMessageText(msg: { parts: Array<{ type: string; text?: string }> }): string {
  const raw = msg.parts
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('');
  return stripThinking(raw);
}

export function StudyDrawer({
  open,
  onClose,
  sessionDate,
  sessionTopic,
  seed,
  activeProvider,
  activeModel,
  reasoningEffort,
  onProviderModelChange,
  onReasoningEffortChange,
}: Props) {
  const [tab, setTab] = useState<'chat' | 'vocab'>('chat');
  const [vocab, setVocab] = useState<VocabWord[]>([]);
  const [vocabError, setVocabError] = useState<string | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [saveTarget, setSaveTarget] = useState<{ text: string; mode: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);
  const [input, setInput] = useState('');

  const messagesRef = useRef<HTMLDivElement>(null);
  const flashTimerRef = useRef<number | null>(null);
  // Verdadero tras "Detener": la respuesta queda incompleta y no se puede guardar.
  const stoppedRef = useRef(false);

  const providerRef = useRef(activeProvider);
  const modelRef = useRef(activeModel);
  const reasoningRef = useRef(reasoningEffort);
  const dateRef = useRef(sessionDate);
  const topicRef = useRef(sessionTopic);

  useEffect(() => { providerRef.current = activeProvider; }, [activeProvider]);
  useEffect(() => { modelRef.current = activeModel; }, [activeModel]);
  useEffect(() => { reasoningRef.current = reasoningEffort; }, [reasoningEffort]);
  useEffect(() => { dateRef.current = sessionDate; }, [sessionDate]);
  useEffect(() => { topicRef.current = sessionTopic; }, [sessionTopic]);

  const { messages, sendMessage, error, status, clearError, stop } = useChat({
    transport: new DefaultChatTransport({
      api: '/api/chat',
      prepareSendMessagesRequest: ({ id, messages: currentMessages, trigger, messageId }) => {
        return {
          body: {
            id,
            messages: currentMessages,
            trigger,
            messageId,
            providerId: providerRef.current,
            modelId: modelRef.current,
            ...(reasoningRef.current !== null ? { reasoningEffort: reasoningRef.current } : {}),
            sessionDate: dateRef.current,
            sessionTopic: topicRef.current,
          },
        };
      },
    }),
  });

  const isLoading = status === 'submitted' || status === 'streaming';

  const loadVocab = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/vocabulary?date=${encodeURIComponent(sessionDate)}&topic=${encodeURIComponent(sessionTopic)}`,
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setVocab(data.words ?? []);
      setVocabError(null);
    } catch {
      setVocabError('No se pudieron cargar las palabras.');
    }
  }, [sessionDate, sessionTopic]);

  // Al abrir: carga el vocabulario (así "Palabras (N)" es real sin entrar en la pestaña)
  // y sitúa el chat al final de la conversación que se conserva.
  useEffect(() => {
    if (!open) return;
    loadVocab();
    const el = messagesRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [open, loadVocab]);

  useEffect(() => {
    const refresh = () => {
      loadVocab();
    };
    window.addEventListener(VOCAB_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(VOCAB_CHANGED_EVENT, refresh);
  }, [loadVocab]);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (seed) {
      stoppedRef.current = false;
      setTab('chat');
      const prompt =
        seed.mode === 'translate'
          ? `Traduce esta frase/palabra del alemán: "${seed.text}"`
          : `Explica la gramática de esta frase/palabra del alemán: "${seed.text}"`;
      setSaveTarget({ text: seed.text, mode: seed.mode });
      sendMessage({ text: prompt });
    }
  }, [seed, sendMessage]);

  const handleSaveFromChat = async (aiResponse: string) => {
    const target = saveTarget;
    if (!target || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const res = await fetch('/api/vocabulary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          word: target.text,
          ai_note: aiResponse,
          session_date: sessionDate,
          session_topic: sessionTopic,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // Solo limpia el objetivo si no lo reemplazó otro seed mientras se guardaba.
      setSaveTarget((current) => (current === target ? null : current));
      setSavedFlash(true);
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
      flashTimerRef.current = window.setTimeout(() => setSavedFlash(false), 2000);
      loadVocab();
    } catch (err) {
      // Conserva saveTarget para poder reintentar.
      setSaveError(err instanceof Error ? err.message : 'Error al guardar');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteVocab = async (id: string) => {
    setPendingDeleteId(null);
    setVocabError(null);
    try {
      const res = await fetch(`/api/vocabulary/${id}`, { method: 'DELETE' });
      // 404: la palabra ya no existe; se refresca la lista igualmente.
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      loadVocab();
    } catch {
      setVocabError('No se pudo eliminar la palabra. Inténtalo de nuevo.');
    }
  };

  const handleSubmit = (e: React.SyntheticEvent) => {
    e.preventDefault();
    if (!input.trim() || isLoading) return;
    clearError();
    // Una pregunta libre no es sobre la palabra del seed: su respuesta ya no se guarda como esa palabra.
    setSaveTarget(null);
    sendMessage({ text: input });
    setInput('');
  };

  const handleStop = () => {
    stoppedRef.current = true;
    stop();
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setInput(e.target.value);
    if (error) clearError();
  };

  if (!open) return null;

  const lastAiMessage = [...messages].reverse().find((m) => m.role === 'assistant');
  const lastAiText = lastAiMessage ? getMessageText(lastAiMessage) : '';
  // Solo se ofrece guardar una respuesta completa y de la pregunta más reciente: ni en streaming,
  // ni con error, ni detenida, ni mientras aún se envía un seed nuevo (último mensaje = usuario).
  const lastMessage = messages[messages.length - 1];
  const canSave =
    status === 'ready' &&
    !stoppedRef.current &&
    saveTarget !== null &&
    lastMessage?.role === 'assistant' &&
    lastAiText.length > 0;

  return (
    <aside data-testid="chat-drawer" className="flex h-full w-full flex-col overflow-hidden bg-zinc-950 light:bg-white">
      <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3 light:border-zinc-200">
        <div className="flex gap-1">
          <button
            onClick={() => setTab('chat')}
            className={`rounded-md px-3 py-1.5 text-sm ${
              tab === 'chat'
                ? 'bg-zinc-800 text-zinc-100 light:bg-zinc-100 light:text-zinc-900'
                : 'text-zinc-500'
            }`}
          >
            Chat IA
          </button>
          <button
            onClick={() => setTab('vocab')}
            className={`rounded-md px-3 py-1.5 text-sm ${
              tab === 'vocab'
                ? 'bg-zinc-800 text-zinc-100 light:bg-zinc-100 light:text-zinc-900'
                : 'text-zinc-500'
            }`}
          >
            Palabras ({vocab.length})
          </button>
        </div>
        <button
          onClick={onClose}
          className="text-lg text-zinc-500 hover:text-zinc-300 light:hover:text-zinc-700"
        >
          ✕
        </button>
      </div>

      {tab === 'chat' && (
        <>
          <div className="border-b border-zinc-800 px-4 py-2 light:border-zinc-200">
            <div className="flex items-center gap-2">
              <ModelSelector
                activeProvider={activeProvider}
                activeModel={activeModel}
                onSelect={onProviderModelChange}
              />
              <div
                role="group"
                aria-label="Nivel de razonamiento"
                className="flex shrink-0 overflow-hidden rounded-md border border-zinc-700 light:border-zinc-300"
              >
                <button
                  onClick={() => onReasoningEffortChange(null)}
                  aria-pressed={reasoningEffort === null}
                  className={`px-2 py-2 text-xs ${
                    reasoningEffort === null
                      ? 'bg-indigo-500 text-white'
                      : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200 light:bg-white light:text-zinc-600 light:hover:text-zinc-800'
                  }`}
                  title="Dejar que el proveedor decida si razonar"
                >
                  Auto
                </button>
                {REASONING_EFFORTS.map((effort) => (
                  <button
                    key={effort}
                    onClick={() => onReasoningEffortChange(effort)}
                    aria-pressed={reasoningEffort === effort}
                    className={`border-l border-zinc-700 px-2 py-2 text-xs light:border-zinc-300 ${
                      reasoningEffort === effort
                        ? 'bg-indigo-500 text-white'
                        : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200 light:bg-white light:text-zinc-600 light:hover:text-zinc-800'
                    }`}
                    title={`Razonamiento ${effort === 'low' ? 'bajo' : effort === 'medium' ? 'medio' : 'alto'}`}
                  >
                    {effort === 'low' ? 'Bajo' : effort === 'medium' ? 'Medio' : 'Alto'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div ref={messagesRef} className="flex-1 min-h-0 overflow-y-auto px-5 py-4">
            {messages.length === 0 && (
              <p className="text-sm text-zinc-500">
                Selecciona texto en el lector y pulsa Traducir o Gramática, o escribe una pregunta.
              </p>
            )}
            {messages.map((m) => (
              <div
                key={m.id}
                className={`mb-4 ${m.role === 'user' ? 'text-zinc-400' : ''}`}
              >
                <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-600">
                  {m.role === 'user' ? 'Tú' : 'IA'}
                </div>
                {m.role === 'user' ? (
                  <div className="inline-block rounded-lg bg-zinc-800 px-3 py-2 text-sm text-zinc-200 light:bg-zinc-100 light:text-zinc-800">
                    {getMessageText(m)}
                  </div>
                ) : (
                  <Markdown
                    content={getMessageText(m)}
                    className="prose prose-invert max-w-none text-sm light:prose"
                  />
                )}
              </div>
            ))}
            {isLoading && (
              <div className="mb-4 text-sm text-zinc-500">La IA está escribiendo…</div>
            )}
            {canSave && (
              <button
                onClick={() => handleSaveFromChat(lastAiText)}
                disabled={saving}
                className="mb-4 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {saving ? 'Guardando…' : 'Guardar palabra'}
              </button>
            )}
            {savedFlash && (
              <div role="status" className="mb-4 text-sm font-medium text-emerald-400">
                Guardada ✓
              </div>
            )}
            {saveError && (
              <div className="mb-4 rounded-md border border-red-900/50 bg-red-900/20 px-3 py-2 text-sm text-red-200">
                No se pudo guardar la palabra: {saveError}
              </div>
            )}
            {error && (
              <div data-testid="chat-error" className="rounded-md border border-red-900/50 bg-red-900/20 px-3 py-2 text-sm text-red-200">
                Error: {error.message}
              </div>
            )}
          </div>

          <form
            onSubmit={handleSubmit}
            className="flex gap-2 border-t border-zinc-800 px-5 py-3 light:border-zinc-200"
          >
            <input
              data-testid="chat-input"
              value={input}
              onChange={handleInputChange}
              placeholder="Pregunta algo sobre el texto..."
              className="flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 placeholder:text-zinc-600 light:border-zinc-300 light:bg-white light:text-zinc-800"
            />
            <button
              data-testid="chat-send"
              type="submit"
              disabled={isLoading || !input.trim()}
              className="rounded-lg bg-indigo-500 px-4 py-2 text-sm text-white hover:bg-indigo-600 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Enviar
            </button>
            {status === 'streaming' && (
              <button
                type="button"
                onClick={handleStop}
                className="rounded-lg bg-red-500 px-4 py-2 text-sm text-white hover:bg-red-600"
              >
                Detener
              </button>
            )}
          </form>
        </>
      )}

      {tab === 'vocab' && (
        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4">
          {vocabError && (
            <div role="alert" className="mb-4 rounded-md border border-red-900/50 bg-red-900/20 px-3 py-2 text-sm text-red-200">
              {vocabError}
            </div>
          )}
          {vocab.length === 0 ? (
            <p className="text-sm text-zinc-500">
              No hay palabras guardadas para esta sesión todavía.
            </p>
          ) : (
            vocab.map((w) => (
              <div
                key={w.id}
                className="flex items-start justify-between border-b border-zinc-900 py-3 light:border-zinc-100"
              >
                <div className="flex-1">
                  <div className="font-semibold text-indigo-400">{w.word}</div>
                  {w.translation && (
                    <div className="text-sm text-zinc-400">{w.translation}</div>
                  )}
                  {w.context && (
                    <div className="mt-1 text-xs italic text-zinc-600">{w.context}</div>
                  )}
                </div>
                {pendingDeleteId === w.id ? (
                  <div className="ml-2 flex shrink-0 items-center gap-1 text-sm">
                    <span className="text-zinc-400">¿Eliminar?</span>
                    <button
                      onClick={() => handleDeleteVocab(w.id)}
                      className="rounded px-2 py-1 font-medium text-red-400 hover:bg-red-900/30"
                    >
                      Sí
                    </button>
                    <span className="text-zinc-600">/</span>
                    <button
                      onClick={() => setPendingDeleteId(null)}
                      className="rounded px-2 py-1 text-zinc-400 hover:bg-zinc-800"
                    >
                      No
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => setPendingDeleteId(w.id)}
                    className="ml-2 shrink-0 text-sm text-zinc-600 hover:text-red-400"
                  >
                    Eliminar
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </aside>
  );
}
