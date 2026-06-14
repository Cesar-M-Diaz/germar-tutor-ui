export interface ProviderConfig {
  id: string;
  name: string;
  baseURL: string;
  apiKeyEnv: string;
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
