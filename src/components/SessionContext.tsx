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
 * Idiomas de referencia posibles. El alemán es SIEMPRE el idioma que se estudia;
 * la "referencia" es la traducción (español o inglés) que acompaña al texto.
 */
export const REFERENCE_LANGUAGES: readonly BaseLanguage[] = ['es', 'en'];

/** Respuesta de POST /api/sessions/:date/:topic/translate. */
interface TranslatePayload {
  language: BaseLanguage;
  title: string;
  html: string;
}

interface SessionContextValue {
  /** Idioma base del usuario ('es' | 'en'): decide todos los textos de la interfaz. */
  lang: BaseLanguage;
  drawerOpen: boolean;
  activeProvider: string;
  activeModel: string;
  reasoningEffort: ReasoningEffort | null;
  seed: DrawerSeed | null;
  shadowing: boolean;
  /** Idioma de la columna de referencia activa. */
  reference: BaseLanguage;
  /** HTML de la columna de referencia (original del feed o traducido al vuelo). */
  referenceHtml: string | null;
  /** Idiomas de referencia con HTML disponible ahora mismo. */
  availableReferences: BaseLanguage[];
  /** Idioma que se está traduciendo en este momento (null = ninguno). */
  translating: BaseLanguage | null;
  /** Error de la última traducción bajo demanda (ya localizado); null si no hubo. */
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
function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* not persisted: the current session keeps working */
  }
}

/**
 * Columna de referencia inicial: el idioma base del usuario si la sesión lo tiene,
 * y si no, el primero que exista (nunca una columna vacía por preferencia).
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

/** Valida la respuesta de la API de traducción sin confiar en su forma. */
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
  /** Idioma base resuelto en el servidor (resolveRequestLanguage). */
  lang: BaseLanguage;
  sessionDate: string;
  sessionTopic: string;
  /** Texto de referencia tal y como llega del feed (null si no existe). */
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

  // Traducciones generadas en esta visita (por idioma). Nunca sustituyen al HTML
  // del feed: se guardan aparte y solo rellenan el hueco del idioma que faltaba.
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

  // Espejo del HTML disponible: mantener `translate` estable (identidad fija) evita
  // que el lector memoizado se re-renderice cuando llega una traducción.
  const htmlByLanguageRef = useRef(htmlByLanguage);
  useEffect(() => {
    htmlByLanguageRef.current = htmlByLanguage;
  }, [htmlByLanguage]);

  // Modelo y proveedor actuales sin convertirlos en dependencias de translate:
  // el lector usa siempre el último modelo elegido, no el del primer render.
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
      // Al cerrar (prev === true) limpia el seed para que reabrir el drawer
      // no reenvíe el mismo prompt de traducción/gramática.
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
    // Un idioma sin texto no puede ser la columna activa: el botón de traducir
    // es el que la crea y, al responder, llama a setReference con su resultado.
    if (!htmlByLanguageRef.current[language]) return;
    setReferenceState(language);
  }, []);

  /**
   * Traduce la sesión al idioma de referencia que falta, con el modelo elegido
   * en la cabecera. Si el idioma ya está disponible solo cambia la columna: la
   * API también cachea en disco, así que nunca se paga dos veces la misma traducción.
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
