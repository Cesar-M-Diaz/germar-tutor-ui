import { useState, useEffect, useCallback, useRef } from 'react';
import type React from 'react';
import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { ModelSelector } from './ModelSelector';
import { useSession } from './SessionContext';
import { type ReasoningEffort } from '../types/provider';
import { Markdown } from './Markdown';
import { t } from '../lib/i18n';
import type { BaseLanguage } from '../lib/preferences';

export interface DrawerSeed {
  text: string;
  mode: 'translate' | 'grammar';
  rect: DOMRect;
}

/** Window event: the vocabulary changed outside this drawer (e.g. saved from the reader). */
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

/**
 * Instructions sent to the tutor when Traducir / Gramática is pressed in the
 * reader. They are not UI copy (they are never shown); they are written in the
 * base language so the model answers in that same language.
 */
const SEED_PROMPTS: Record<BaseLanguage, { translate: (text: string) => string; grammar: (text: string) => string }> = {
  es: {
    translate: (text) => `Traduce esta frase o palabra del alemán: "${text}"`,
    grammar: (text) => `Explica la gramática de esta frase o palabra del alemán: "${text}"`,
  },
  en: {
    translate: (text) => `Translate this German sentence or word: "${text}"`,
    grammar: (text) => `Explain the grammar of this German sentence or word: "${text}"`,
  },
};

const TAB_BASE =
  'min-h-11 border-b-2 px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] transition-colors sm:min-h-0 sm:px-2.5';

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
  const { lang, reference } = useSession();
  const [tab, setTab] = useState<'chat' | 'vocab'>('chat');
  const [vocab, setVocab] = useState<VocabWord[]>([]);
  const [vocabError, setVocabError] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [saveTarget, setSaveTarget] = useState<{ text: string; mode: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);
  const [input, setInput] = useState('');

  const messagesRef = useRef<HTMLDivElement>(null);
  const flashTimerRef = useRef<number | null>(null);
  // True after "Detener": the response is left incomplete and cannot be saved.
  const stoppedRef = useRef(false);

  const providerRef = useRef(activeProvider);
  const modelRef = useRef(activeModel);
  const reasoningRef = useRef(reasoningEffort);
  const dateRef = useRef(sessionDate);
  const topicRef = useRef(sessionTopic);
  // Language of the active reference column: the chat route uses it to pick the
  // context text (contentEs / contentEn) and the tutor's response language.
  const referenceRef = useRef(reference);

  useEffect(() => { providerRef.current = activeProvider; }, [activeProvider]);
  useEffect(() => { modelRef.current = activeModel; }, [activeModel]);
  useEffect(() => { reasoningRef.current = reasoningEffort; }, [reasoningEffort]);
  useEffect(() => { dateRef.current = sessionDate; }, [sessionDate]);
  useEffect(() => { topicRef.current = sessionTopic; }, [sessionTopic]);
  useEffect(() => { referenceRef.current = reference; }, [reference]);

  const { messages, sendMessage, error, status, clearError, stop } = useChat({
    transport: new DefaultChatTransport({
      api: '/api/chat',
      prepareSendMessagesRequest: ({ id, messages: currentMessages, trigger, messageId }) => {
        return {
          body: {
            id,
            // Only the text is sent to the server: the assistant's reasoning and steps are not used there.
            messages: currentMessages.map((message) => ({
              id: message.id,
              role: message.role,
              parts: message.parts.flatMap((part) =>
                part.type === 'text' ? [{ type: 'text' as const, text: part.text }] : [],
              ),
            })),
            trigger,
            messageId,
            providerId: providerRef.current,
            modelId: modelRef.current,
            ...(reasoningRef.current !== null ? { reasoningEffort: reasoningRef.current } : {}),
            sessionDate: dateRef.current,
            sessionTopic: topicRef.current,
            baseLanguage: referenceRef.current,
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
      setVocabError(false);
    } catch {
      setVocabError(true);
    }
  }, [sessionDate, sessionTopic]);

  // On open: loads the vocabulary (so "Palabras (N)" is accurate without entering the tab)
  // and scrolls the chat to the end of the conversation that is kept.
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
      const prompts = SEED_PROMPTS[lang] ?? SEED_PROMPTS.es;
      const prompt =
        seed.mode === 'translate' ? prompts.translate(seed.text) : prompts.grammar(seed.text);
      setSaveTarget({ text: seed.text, mode: seed.mode });
      sendMessage({ text: prompt });
    }
  }, [seed, sendMessage, lang]);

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
      // Only clears the target if another seed did not replace it while it was being saved.
      setSaveTarget((current) => (current === target ? null : current));
      setSavedFlash(true);
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
      flashTimerRef.current = window.setTimeout(() => setSavedFlash(false), 2000);
      loadVocab();
    } catch (err) {
      // Keeps saveTarget so the save can be retried.
      setSaveError(err instanceof Error ? err.message : t(lang, 'common.error'));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteVocab = async (id: string) => {
    setPendingDeleteId(null);
    setVocabError(false);
    try {
      const res = await fetch(`/api/vocabulary/${id}`, { method: 'DELETE' });
      // 404: the word no longer exists; the list is refreshed anyway.
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      loadVocab();
    } catch {
      setVocabError(true);
    }
  };

  const handleSubmit = (e: React.SyntheticEvent) => {
    e.preventDefault();
    if (!input.trim() || isLoading) return;
    clearError();
    // A free-form question is not about the seed's word: its answer is no longer saved as that word.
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
  // Saving is only offered for a complete answer to the most recent question: not while streaming,
  // not on error, not when stopped, and not while a new seed is still being sent (last message = user).
  const lastMessage = messages[messages.length - 1];
  const canSave =
    status === 'ready' &&
    !stoppedRef.current &&
    saveTarget !== null &&
    lastMessage?.role === 'assistant' &&
    lastAiText.length > 0;

  return (
    <aside
      data-testid="chat-drawer"
      className="flex h-full w-full flex-col overflow-hidden bg-[var(--bh-surface)] text-[var(--bh-text)]"
    >
      <div className="flex items-center justify-between border-b border-[var(--bh-border)] px-3">
        <div role="tablist" className="flex">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'chat'}
            onClick={() => setTab('chat')}
            className={`${TAB_BASE} ${
              tab === 'chat'
                ? 'border-[var(--bh-accent)] text-[var(--bh-text)]'
                : 'border-transparent text-[var(--bh-muted)] hover:text-[var(--bh-text)]'
            }`}
          >
            {t(lang, 'session.assistant')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'vocab'}
            onClick={() => setTab('vocab')}
            className={`${TAB_BASE} ${
              tab === 'vocab'
                ? 'border-[var(--bh-accent)] text-[var(--bh-text)]'
                : 'border-transparent text-[var(--bh-muted)] hover:text-[var(--bh-text)]'
            }`}
          >
            {t(lang, 'vocab.title')} ({vocab.length})
          </button>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t(lang, 'common.close')}
          title={t(lang, 'common.close')}
          className="flex h-10 w-10 items-center justify-center rounded-[3px] border border-transparent font-mono text-xs text-[var(--bh-muted)] transition-colors hover:border-[var(--bh-border)] hover:text-[var(--bh-text)] sm:h-7 sm:w-7 sm:text-[11px]"
        >
          ✕
        </button>
      </div>

      {tab === 'chat' && (
        <>
          <div className="border-b border-[var(--bh-border)] px-3 py-2">
            <ModelSelector
              lang={lang}
              align="left"
              activeProvider={activeProvider}
              activeModel={activeModel}
              onSelect={onProviderModelChange}
              reasoningEffort={reasoningEffort}
              onReasoningEffortChange={onReasoningEffortChange}
            />
          </div>

          <div ref={messagesRef} className="min-h-0 flex-1 overflow-y-auto px-3 py-4">
            {messages.length === 0 && (
              <p className="font-mono text-[10px] uppercase leading-relaxed tracking-[0.08em] text-[var(--bh-muted)]">
                {t(lang, 'vocab.emptyHint')}
              </p>
            )}
            {messages.map((m) => (
              <div key={m.id} className="mb-4">
                {m.role === 'user' ? (
                  <div className="ml-auto w-fit max-w-[88%] rounded-[3px] border border-[var(--bh-border)] bg-[var(--bh-surface-2)] px-2.5 py-1.5 text-[13px] leading-relaxed text-[var(--bh-text)]">
                    {getMessageText(m)}
                  </div>
                ) : (
                  <>
                    <div className="mb-1 font-mono text-[9px] font-semibold uppercase tracking-[0.14em] text-[var(--bh-accent)]">
                      {t(lang, 'session.assistant')}
                    </div>
                    <Markdown content={getMessageText(m)} className="prose max-w-none text-[13px]" />
                  </>
                )}
              </div>
            ))}
            {isLoading && (
              <div className="mb-4 font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--bh-muted)]">
                {t(lang, 'common.loading')}
              </div>
            )}
            {canSave && (
              <button
                type="button"
                onClick={() => handleSaveFromChat(lastAiText)}
                disabled={saving}
                className="bh-btn-outline mb-4 gap-2 px-2.5 py-1.5 text-[10px]"
              >
                <span aria-hidden="true" className="h-[7px] w-[7px] border border-[var(--bh-accent)]" />
                {saving ? t(lang, 'common.loading') : t(lang, 'common.save')}
              </button>
            )}
            {savedFlash && (
              <div
                role="status"
                className="mb-4 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--bh-accent)]"
              >
                {t(lang, 'common.saved')} ✓
              </div>
            )}
            {saveError && (
              <div
                role="alert"
                className="mb-4 rounded-[3px] border border-[var(--bh-accent)] bg-[var(--bh-accent-soft)] px-2.5 py-1.5 font-mono text-[10px] text-[var(--bh-text)]"
              >
                {t(lang, 'common.error')} · <span className="text-[var(--bh-muted)]">{saveError}</span>
              </div>
            )}
            {error && (
              <div
                data-testid="chat-error"
                role="alert"
                className="rounded-[3px] border border-[var(--bh-accent)] bg-[var(--bh-accent-soft)] px-2.5 py-1.5 font-mono text-[10px] text-[var(--bh-text)]"
              >
                {t(lang, 'common.error')} · <span className="text-[var(--bh-muted)]">{error.message}</span>
              </div>
            )}
          </div>

          <form
            onSubmit={handleSubmit}
            className="pb-safe-3 flex items-center gap-2 border-t border-[var(--bh-border)] px-3 pt-2 sm:gap-1.5 sm:py-2"
          >
            <input
              data-testid="chat-input"
              value={input}
              onChange={handleInputChange}
              placeholder={t(lang, 'comprehension.enterAnswer')}
              className="h-10 min-w-0 flex-1 rounded-[3px] border border-[var(--bh-border)] bg-[var(--bh-bg)] px-2.5 font-mono text-base text-[var(--bh-text)] outline-none transition-colors placeholder:text-[var(--bh-muted)] focus:border-[var(--bh-accent)] sm:h-8 sm:px-2 sm:text-[11px]"
            />
            <button
              data-testid="chat-send"
              type="submit"
              disabled={isLoading || !input.trim()}
              aria-label={t(lang, 'common.next')}
              title={t(lang, 'common.next')}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[3px] bg-[var(--bh-accent)] font-mono text-sm text-[var(--bh-accent-fg)] transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40 sm:h-8 sm:w-8 sm:text-[11px]"
            >
              →
            </button>
            {status === 'streaming' && (
              <button
                type="button"
                onClick={handleStop}
                className="bh-btn-outline min-h-10 shrink-0 px-2.5 py-1.5 text-[10px] sm:min-h-0 sm:px-2"
              >
                {t(lang, 'audio.pause')}
              </button>
            )}
          </form>
        </>
      )}

      {tab === 'vocab' && (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4">
          {vocabError && (
            <div
              role="alert"
              className="mb-4 rounded-[3px] border border-[var(--bh-accent)] bg-[var(--bh-accent-soft)] px-2.5 py-1.5 font-mono text-[10px] text-[var(--bh-text)]"
            >
              {t(lang, 'common.error')}
            </div>
          )}
          {vocab.length === 0 ? (
            <p className="font-mono text-[10px] uppercase leading-relaxed tracking-[0.08em] text-[var(--bh-muted)]">
              {t(lang, 'vocab.empty')}
            </p>
          ) : (
            vocab.map((w) => (
              <div
                key={w.id}
                className="flex items-start justify-between gap-2 border-b border-[var(--bh-border)] py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="font-display text-[15px] font-semibold text-[var(--bh-accent)]">
                    {w.word}
                  </div>
                  {w.translation && (
                    <div className="text-[12px] text-[var(--bh-text)]">{w.translation}</div>
                  )}
                  {w.context && (
                    <div className="mt-1 text-[11px] italic text-[var(--bh-muted)]">{w.context}</div>
                  )}
                </div>
                {pendingDeleteId === w.id ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleDeleteVocab(w.id)}
                      className="bh-btn-outline px-2 py-1 text-[9px]"
                    >
                      {t(lang, 'common.yes')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingDeleteId(null)}
                      className="px-1.5 py-1 font-mono text-[9px] uppercase tracking-[0.1em] text-[var(--bh-muted)] hover:text-[var(--bh-text)]"
                    >
                      {t(lang, 'common.no')}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setPendingDeleteId(w.id)}
                    className="shrink-0 px-1.5 py-1 font-mono text-[9px] uppercase tracking-[0.1em] text-[var(--bh-muted)] transition-colors hover:text-[var(--bh-accent)]"
                  >
                    {t(lang, 'common.delete')}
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
