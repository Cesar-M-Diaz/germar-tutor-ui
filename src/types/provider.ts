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
   * Header the provider requires, with a stable session ID per conversation
   * (e.g. OpenCode Go: `x-opencode-session`). Without it, it responds 400.
   */
  sessionHeader?: string;
}

export interface ProvidersConfigFile {
  providers: ProviderConfig[];
  defaultProvider: string;
}

/** Where the effective key comes from: the one saved from the UI (DB) takes precedence over the environment variable. */
export type KeySource = 'db' | 'env';

export interface AvailableProvider {
  id: string;
  name: string;
  source: KeySource;
}

/** What a Settings catalog entry is: an AI provider or a non-LLM service (e.g. web search). */
export type SettingsEntryKind = 'provider' | 'service';

/** Settings catalog entry. Never includes the key, only its hint (last 4 characters). */
export interface ProviderSettingsEntry {
  id: string;
  name: string;
  kind: SettingsEntryKind;
  /** What it is used for, in one sentence; null if there is nothing to add. */
  description: string | null;
  configurable: boolean;
  hasKey: boolean;
  source: KeySource | null;
  keyHint: string | null;
  updatedAt: number | null;
}

/** A provider_credentials row without the encrypted secret. */
export interface ProviderCredentialSummary {
  provider_id: string;
  key_hint: string | null;
  updated_at: number;
}

/** Sanitized category of a failure when testing a provider (never the raw body). */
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
