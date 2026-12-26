export interface Config {
  enabled: boolean;
  providerId?: string;
  modelId?: string;
  modelName?: string;
  metricsUrl?: string;
  pollIntervalMs: number;
  metricsTimeoutMs: number;
  requestUsage: boolean;
  continuousUsage: boolean;
  workingMessage: boolean;
}

function booleanEnv(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  return !["0", "false", "no", "off"].includes(value.trim().toLowerCase());
}

function numberEnv(
  value: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, parsed));
}

function optionalEnv(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    enabled: booleanEnv(env.VLLM_ENABLED, true),
    providerId: optionalEnv(env.VLLM_PROVIDER_ID),
    modelId: optionalEnv(env.VLLM_MODEL_ID),
    modelName: optionalEnv(env.VLLM_MODEL_NAME),
    metricsUrl: optionalEnv(env.VLLM_METRICS_URL),
    pollIntervalMs: numberEnv(env.VLLM_POLL_INTERVAL_MS, 250, 50, 5000),
    metricsTimeoutMs: numberEnv(env.VLLM_METRICS_TIMEOUT_MS, 2000, 100, 30000),
    requestUsage: booleanEnv(env.VLLM_REQUEST_USAGE, true),
    continuousUsage: booleanEnv(env.VLLM_CONTINUOUS_USAGE, false),
    workingMessage: booleanEnv(env.VLLM_WORKING_MESSAGE, true),
  };
}

export interface ModelLike {
  provider?: string;
  id?: string;
  api?: string;
  baseUrl?: string;
}

export function isEnabledForModel(config: Config, model?: ModelLike): boolean {
  if (!config.enabled || !model) return false;
  if (config.providerId && model.provider !== config.providerId) return false;
  if (config.modelId && model.id !== config.modelId) return false;
  if (!config.providerId && !config.modelId && model.api !== "openai-completions") {
    return false;
  }
  return true;
}

export function matchesProviderModel(
  config: Config,
  provider?: string,
  model?: string,
): boolean {
  if (!config.enabled) return false;
  if (config.providerId && provider !== config.providerId) return false;
  if (config.modelId && model !== config.modelId) return false;
  return true;
}

/** Use an explicit URL or derive the vLLM root metrics endpoint from the model URL. */
export function resolveMetricsUrl(config: Config, model?: ModelLike): string | undefined {
  if (config.metricsUrl) return config.metricsUrl;
  if (!model?.baseUrl) return undefined;

  try {
    const base = new URL(model.baseUrl);
    if (base.protocol !== "http:" && base.protocol !== "https:") return undefined;
    return new URL("/metrics", base).toString();
  } catch {
    return undefined;
  }
}
