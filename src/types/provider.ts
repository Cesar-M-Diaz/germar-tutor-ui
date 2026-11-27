/**
 * How a provider's reasoning effort is serialized into provider options.
 * - `openaiCompatible`: adapter-generic `openaiCompatible: { reasoningEffort }` (default)
 * - `openrouter`: OpenRouter-specific nested `reasoning: { effort }` passthrough
 */
export type ReasoningSerialization = 'openaiCompatible' | 'openrouter';

export interface ProviderConfig {
  id: string;
  name: string;
  baseURL: string;
  apiKeyEnv: string;
  /** Declares the reasoning serialization format; defaults to `openaiCompatible`. */
  reasoningSerialization?: ReasoningSerialization;
  /**
   * Cabecera que exige el proveedor con un ID de sesión estable por conversación
   * (p. ej. OpenCode Go: `x-opencode-session`). Sin ella responde 400.
   */
  sessionHeader?: string;
}

export interface ProvidersConfigFile {
  providers: ProviderConfig[];
  defaultProvider: string;
}

/** De dónde sale la key efectiva: la guardada desde la UI (BD) gana sobre la variable de entorno. */
export type KeySource = 'db' | 'env';

export interface AvailableProvider {
  id: string;
  name: string;
  source: KeySource;
}

/** Qué es una entrada del catálogo de Ajustes: un proveedor de IA o un servicio no LLM (p. ej. búsqueda web). */
export type SettingsEntryKind = 'provider' | 'service';

/** Entrada del catálogo de Ajustes. Nunca incluye la key, solo su pista (últimos 4 caracteres). */
export interface ProviderSettingsEntry {
  id: string;
  name: string;
  kind: SettingsEntryKind;
  /** Para qué se usa, en una frase; null si no hay nada que añadir. */
  description: string | null;
  configurable: boolean;
  hasKey: boolean;
  source: KeySource | null;
  keyHint: string | null;
  updatedAt: number | null;
}

/** Fila de provider_credentials sin el secreto cifrado. */
export interface ProviderCredentialSummary {
  provider_id: string;
  key_hint: string | null;
  updated_at: number;
}

/** Categoría sanitizada de un fallo al probar un proveedor (nunca el cuerpo crudo). */
export type ProviderErrorCategory = 'auth' | 'rate_limit' | 'network' | 'no_models' | 'unknown';

export interface ProviderTestResult {
  ok: boolean;
  models?: number;
  error?: ProviderErrorCategory;
}

export interface ModelInfo {
  id: string;
  name?: string;
}

export const REASONING_EFFORTS = ['low', 'medium', 'high'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];
