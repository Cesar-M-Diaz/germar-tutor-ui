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
}

export interface ProvidersConfigFile {
  providers: ProviderConfig[];
  defaultProvider: string;
}

export interface AvailableProvider {
  id: string;
  name: string;
}

export interface ModelInfo {
  id: string;
  name?: string;
}

export const REASONING_EFFORTS = ['low', 'medium', 'high'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];
