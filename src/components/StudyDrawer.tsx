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
  const [saveTarget, setSaveTarget] = useState<{ text: string; mode: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [input, setInput] = useState('');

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
    const res = await fetch(`/api/vocabulary?date=${sessionDate}&topic=${sessionTopic}`);
    const data = await res.json();
    setVocab(data.words ?? []);
  }, [sessionDate, sessionTopic]);

  useEffect(() => {
    if (open && tab === 'vocab') loadVocab();
  }, [open, tab, loadVocab]);

  useEffect(() => {
    if (seed) {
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
    if (!saveTarget || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const res = await fetch('/api/vocabulary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          word: saveTarget.text,
          ai_note: aiResponse,
          session_date: sessionDate,
          session_topic: sessionTopic,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setSaveTarget(null);
      loadVocab();
    } catch (err) {
      // Conserva saveTarget para poder reintentar; no se limpia la selección.
      setSaveError(err instanceof Error ? err.message : 'Error al guardar');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteVocab = async (id: string) => {
    await fetch(`/api/vocabulary/${id}`, { method: 'DELETE' });
    loadVocab();
  };

  const handleSubmit = (e: React.SyntheticEvent) => {
    e.preventDefault();
    if (!input.trim() || isLoading) return;
    clearError();
    sendMessage({ text: input });
    setInput('');
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setInput(e.target.value);
    if (error) clearError();
  };

  if (!open) return null;

  const lastAiMessage = [...messages].reverse().find((m) => m.role === 'assistant');
  const lastAiText = lastAiMessage ? getMessageText(lastAiMessage) : '';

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

          <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4">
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
            {saveTarget && lastAiText && (
              <button
                onClick={() => handleSaveFromChat(lastAiText)}
                disabled={saving}
                className="mb-4 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {saving ? 'Guardando…' : 'Guardar palabra'}
              </button>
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
                onClick={stop}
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
                <button
                  onClick={() => handleDeleteVocab(w.id)}
                  className="ml-2 text-sm text-zinc-600 hover:text-red-400"
                >
                  Eliminar
                </button>
              </div>
            ))
          )}
        </div>
      )}
    </aside>
  );
}
