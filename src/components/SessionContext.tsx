import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';
import { type DrawerSeed } from './StudyDrawer';
import { REASONING_EFFORTS, type ReasoningEffort } from '../types/provider';
import { t } from '../lib/i18n';
import type { BaseLanguage } from '../lib/preferences';

/**
 * Possible reference languages. German is ALWAYS the language being studied;
 * the "reference" is the translation (Spanish or English) that accompanies the text.
 */
export const REFERENCE_LANGUAGES: readonly BaseLanguage[] = ['es', 'en'];

/** Response from POST /api/sessions/:date/:topic/translate. */
interface TranslatePayload {
  language: BaseLanguage;
  title: string;
  html: string;
}

interface SessionContextValue {
  /** The user's base language ('es' | 'en'): decides all the interface texts. */
  lang: BaseLanguage;
  drawerOpen: boolean;
  activeProvider: string;
  activeModel: string;
  reasoningEffort: ReasoningEffort | null;
  seed: DrawerSeed | null;
  shadowing: boolean;
  /** Language of the active reference column. */
  reference: BaseLanguage;
  /** HTML of the reference column (the feed's original or an on-the-fly translation). */
  referenceHtml: string | null;
  /** Reference languages with HTML available right now. */
  availableReferences: BaseLanguage[];
  /** Language being translated right now (null = none). */
  translating: BaseLanguage | null;
  /** Error from the last on-demand translation (already localized); null if there was none. */
  translateError: string | null;
  setReference: (language: BaseLanguage) => void;
  translate: (target: BaseLanguage) => void;
  toggleDrawer: () => void;
  closeDrawer: () => void;
  setProviderModel: (providerId: string, modelId: string) => void;
  setReasoningEffort: (v: ReasoningEffort | null) => void;
  triggerTranslate: (text: string, rect: DOMRect) => void;
  triggerGrammar: (text: string, rect: DOMRect) => void;
  setShadowing: (v: boolean) => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

// localStorage can throw (private mode, disabled storage, quota). Persistence is a
// convenience, so a failure must not break the in-memory state.
export function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* not persisted: the current session keeps working */
  }
}

/**
 * Initial reference column: the user's base language if the session has it,
 * otherwise the first one that exists (never an empty column by preference).
 */
function initialReference(
  lang: BaseLanguage,
  htmlEs: string | null,
  htmlEn: string | null,
): BaseLanguage {
  const available: Record<BaseLanguage, boolean> = {
    es: Boolean(htmlEs),
    en: Boolean(htmlEn),
  };
  if (available[lang]) return lang;
  return REFERENCE_LANGUAGES.find((language) => available[language]) ?? lang;
}

/** Validates the translation API response without trusting its shape. */
function parseTranslatePayload(value: unknown): TranslatePayload | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const language = record.language;
  if (language !== 'es' && language !== 'en') return null;
  if (typeof record.html !== 'string') return null;
  return {
    language,
    html: record.html,
    title: typeof record.title === 'string' ? record.title : '',
  };
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) {
    throw new Error('useSession must be used within a SessionProvider');
  }
  return ctx;
}

export interface SessionProviderProps {
  /** Base language resolved on the server (resolveRequestLanguage). */
  lang: BaseLanguage;
  sessionDate: string;
  sessionTopic: string;
  /** Reference text exactly as it arrives from the feed (null if it does not exist). */
  htmlEs: string | null;
  htmlEn: string | null;
  children: ReactNode;
}

export function SessionProvider({
  lang,
  sessionDate,
  sessionTopic,
  htmlEs,
  htmlEn,
  children,
}: SessionProviderProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeProvider, setActiveProvider] = useState('opencode-go');
  const [activeModel, setActiveModel] = useState('glm-5.1');
  const [reasoningEffort, setReasoningEffortState] = useState<ReasoningEffort | null>(null);
  const [seed, setSeed] = useState<DrawerSeed | null>(null);
  const [shadowing, setShadowing] = useState(false);

  // Translations generated during this visit (per language). They never replace the feed's
  // HTML: they are stored separately and only fill the gap of the missing language.
  const [translated, setTranslated] = useState<Partial<Record<BaseLanguage, string>>>({});
  const [reference, setReferenceState] = useState<BaseLanguage>(() =>
    initialReference(lang, htmlEs, htmlEn),
  );
  const [translating, setTranslating] = useState<BaseLanguage | null>(null);
  const [translateError, setTranslateError] = useState<string | null>(null);

  const htmlByLanguage = useMemo<Record<BaseLanguage, string | null>>(
    () => ({
      es: htmlEs ?? translated.es ?? null,
      en: htmlEn ?? translated.en ?? null,
    }),
    [htmlEs, htmlEn, translated],
  );

  const availableReferences = useMemo<BaseLanguage[]>(
    () => REFERENCE_LANGUAGES.filter((language) => Boolean(htmlByLanguage[language])),
    [htmlByLanguage],
  );

  // Mirror of the available HTML: keeping `translate` stable (fixed identity) prevents
  // the memoized reader from re-rendering when a translation arrives.
  const htmlByLanguageRef = useRef(htmlByLanguage);
  useEffect(() => {
    htmlByLanguageRef.current = htmlByLanguage;
  }, [htmlByLanguage]);

  // Current model and provider without making them dependencies of translate:
  // the reader always uses the last model chosen, not the one from the first render.
  const providerRef = useRef(activeProvider);
  const modelRef = useRef(activeModel);
  useEffect(() => {
    providerRef.current = activeProvider;
  }, [activeProvider]);
  useEffect(() => {
    modelRef.current = activeModel;
  }, [activeModel]);

  useEffect(() => {
    const saved = readStorage('germar-active-model');
    if (saved) {
      const colonIdx = saved.indexOf(':');
      if (colonIdx > 0) {
        setActiveProvider(saved.slice(0, colonIdx));
        setActiveModel(saved.slice(colonIdx + 1));
      }
    }
  }, []);

  useEffect(() => {
    const saved = readStorage('germar-reasoning-effort');
    if (saved && (REASONING_EFFORTS as readonly string[]).includes(saved)) {
      setReasoningEffortState(saved as ReasoningEffort);
    }
  }, []);

  const toggleDrawer = useCallback(() => {
    setDrawerOpen((prev) => {
      // On close (prev === true) it clears the seed, so reopening the drawer
      // does not resend the same translation/grammar prompt.
      if (prev) setSeed(null);
      return !prev;
    });
  }, []);

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    setSeed(null);
  }, []);

  const setProviderModel = useCallback((providerId: string, modelId: string) => {
    setActiveProvider(providerId);
    setActiveModel(modelId);
    writeStorage('germar-active-model', `${providerId}:${modelId}`);
  }, []);

  const setReasoningEffort = useCallback((v: ReasoningEffort | null) => {
    setReasoningEffortState(v);
    writeStorage('germar-reasoning-effort', v);
  }, []);

  const setReference = useCallback((language: BaseLanguage) => {
    // A language without text cannot be the active column: the translate button
    // is what creates it and, when the response arrives, calls setReference with its result.
    if (!htmlByLanguageRef.current[language]) return;
    setReferenceState(language);
  }, []);

  /**
   * Translates the session into the missing reference language, using the model
   * chosen in the header. If the language is already available, only the column
   * changes: the API also caches on disk, so the same translation is never paid for twice.
   */
  const translate = useCallback(
    async (target: BaseLanguage) => {
      if (htmlByLanguageRef.current[target]) {
        setReferenceState(target);
        return;
      }
      setTranslating((current) => (current === target ? current : target));
      setTranslateError(null);
      try {
        const res = await fetch(
          `/api/sessions/${encodeURIComponent(sessionDate)}/${encodeURIComponent(sessionTopic)}/translate`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              targetLanguage: target,
              providerId: providerRef.current,
              modelId: modelRef.current,
            }),
          },
        );
        const payload = parseTranslatePayload(await res.json().catch(() => null));
        if (!res.ok || !payload) {
          setTranslateError(t(lang, 'session.translateError'));
          return;
        }
        setTranslated((prev) => ({ ...prev, [payload.language]: payload.html }));
        setReferenceState(payload.language);
      } catch {
        setTranslateError(t(lang, 'session.translateError'));
      } finally {
        setTranslating(null);
      }
    },
    [lang, sessionDate, sessionTopic],
  );

  const triggerTranslate = useCallback((text: string, rect: DOMRect) => {
    setSeed({ text, mode: 'translate', rect });
    setDrawerOpen(true);
  }, []);

  const triggerGrammar = useCallback((text: string, rect: DOMRect) => {
    setSeed({ text, mode: 'grammar', rect });
    setDrawerOpen(true);
  }, []);

  // Memoized so consumers only re-render when a field they read actually changes.
  const value = useMemo<SessionContextValue>(
    () => ({
      lang,
      drawerOpen,
      activeProvider,
      activeModel,
      reasoningEffort,
      seed,
      shadowing,
      reference,
      referenceHtml: htmlByLanguage[reference] ?? null,
      availableReferences,
      translating,
      translateError,
      setReference,
      translate,
      toggleDrawer,
      closeDrawer,
      setProviderModel,
      setReasoningEffort,
      triggerTranslate,
      triggerGrammar,
      setShadowing,
    }),
    [
      lang,
      drawerOpen,
      activeProvider,
      activeModel,
      reasoningEffort,
      seed,
      shadowing,
      reference,
      htmlByLanguage,
      availableReferences,
      translating,
      translateError,
      setReference,
      translate,
      toggleDrawer,
      closeDrawer,
      setProviderModel,
      setReasoningEffort,
      triggerTranslate,
      triggerGrammar,
    ],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
