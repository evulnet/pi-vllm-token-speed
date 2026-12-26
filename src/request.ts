import { CounterRate, type ServerRates } from "./metrics";

export type RequestPhase = "prefill" | "decode" | "done";
export type RequestSource = "turn" | "provider";
export type MeasurementBasis = "vllm" | "client";

export interface RequestState {
  serial: number;
  provider: string;
  model: string;
  source: RequestSource;
  providerHookSeen: boolean;
  startedAt: number;
  phase: RequestPhase;
  firstOutputAt?: number;
  lastOutputAt?: number;
  fallbackOutputTokens: number;
  providerOutputTokens?: number;
  outputRate: CounterRate;
  liveDecodeRate?: number;
  liveDecodeFromProvider: boolean;
  promptTokens?: number;
  cachedPromptTokens?: number;
  serverPrefillMs?: number;
  serverDecodeMs?: number;
  meanItlMs?: number;
  metricsError: boolean;
  serverRates?: ServerRates;
}

export interface RequestSummary {
  prefillRate?: number;
  prefillBasis?: MeasurementBasis;
  decodeRate?: number;
  decodeBasis?: MeasurementBasis;
  outputTokens: number;
  outputFromProvider: boolean;
  prefillTokens: number;
  promptTokens: number;
  cachedPromptTokens?: number;
}

export function createRequestState(
  serial: number,
  provider: string,
  model: string,
  source: RequestSource,
  startedAt: number,
): RequestState {
  return {
    serial,
    provider,
    model,
    source,
    providerHookSeen: source === "provider",
    startedAt,
    phase: "prefill",
    fallbackOutputTokens: 0,
    liveDecodeFromProvider: false,
    metricsError: false,
    outputRate: new CounterRate(),
  };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return text.match(/\w+|[^\s\w]/g)?.length ?? 0;
}

/** Observe vLLM's raw OpenAI-compatible chunk, including optional metrics. */
export function observeRawData(state: RequestState, data: unknown, now: number): void {
  const chunk = record(data);
  if (!chunk) return;

  const usage = record(chunk.usage);
  if (usage) {
    const promptTokens = finiteNumber(usage.prompt_tokens);
    const outputTokens = finiteNumber(usage.completion_tokens);
    const details = record(usage.prompt_tokens_details);
    const cachedTokens = finiteNumber(details?.cached_tokens) ??
      finiteNumber(usage.prompt_cache_hit_tokens) ??
      finiteNumber(usage.cached_tokens);
    if (promptTokens !== undefined) state.promptTokens = promptTokens;
    if (cachedTokens !== undefined) state.cachedPromptTokens = cachedTokens;
    if (outputTokens !== undefined) state.providerOutputTokens = outputTokens;
  }

  const modelExtra = record(chunk.model_extra);
  const metrics = record(chunk.metrics) ?? record(modelExtra?.metrics);
  if (metrics) {
    const prefill = finiteNumber(metrics.time_to_first_token_ms);
    const decode = finiteNumber(metrics.generation_time_ms);
    const meanItl = finiteNumber(metrics.mean_itl_ms);
    if (prefill !== undefined) state.serverPrefillMs = prefill;
    if (decode !== undefined) state.serverDecodeMs = decode;
    if (meanItl !== undefined) state.meanItlMs = meanItl;
  }

  refreshOutputRate(state, now);
}

/** Observe Pi's normalized partial or final assistant usage. */
export function observeMessageUsage(
  state: RequestState,
  message: unknown,
  final = false,
): void {
  const assistant = record(message);
  const usage = record(assistant?.usage);
  if (!usage) return;

  const input = finiteNumber(usage.input);
  const output = finiteNumber(usage.output);
  const cacheRead = finiteNumber(usage.cacheRead);
  const cacheWrite = finiteNumber(usage.cacheWrite);
  if (input !== undefined || cacheRead !== undefined || cacheWrite !== undefined) {
    // Pi normalizes a missing cacheRead to zero. Only a positive normalized
    // value or an explicit raw cached_tokens value establishes cache knowledge.
    const positiveCacheRead = cacheRead !== undefined && cacheRead > 0 ? cacheRead : undefined;
    const knownCached = positiveCacheRead ?? state.cachedPromptTokens;
    state.promptTokens = (input ?? 0) + (knownCached ?? 0) + (cacheWrite ?? 0);
    if (positiveCacheRead !== undefined) state.cachedPromptTokens = positiveCacheRead;
  }
  if (output !== undefined && (final || output > 0)) {
    state.providerOutputTokens = output;
  }
}

export function markOutputStart(state: RequestState, now: number): void {
  if (state.phase === "prefill") {
    state.phase = "decode";
    state.firstOutputAt = now;
  }
  if (state.lastOutputAt === undefined) state.lastOutputAt = now;
}

export function recordOutputDelta(state: RequestState, delta: string, now: number): void {
  if (state.phase === "prefill") markOutputStart(state, now);
  if (!delta) return;
  state.lastOutputAt = now;
  state.fallbackOutputTokens += estimateTokens(delta);
  refreshOutputRate(state, now);
}

export function refreshOutputRate(state: RequestState, now: number): void {
  if (state.phase !== "decode") return;
  const providerTokens = state.providerOutputTokens;
  const useProvider = providerTokens !== undefined && providerTokens > 0;
  const value = useProvider ? providerTokens : state.fallbackOutputTokens;
  state.liveDecodeFromProvider = useProvider;
  state.liveDecodeRate = state.outputRate.update(value, now);
}

/** Add usage options without overriding explicit user choices. */
export function withUsageRequest(payload: unknown, continuousUsage: boolean): unknown {
  const body = record(payload);
  if (!body || body.stream !== true) return payload;

  const existing = record(body.stream_options) ?? {};
  const includeUsage = existing.include_usage ?? true;
  const nextOptions: Record<string, unknown> = {
    ...existing,
    include_usage: includeUsage,
  };
  if (continuousUsage && includeUsage) {
    nextOptions.continuous_usage_stats = existing.continuous_usage_stats ?? true;
  }
  const changed = nextOptions.include_usage !== existing.include_usage ||
    (continuousUsage && includeUsage &&
      nextOptions.continuous_usage_stats !== existing.continuous_usage_stats);
  if (!changed) return payload;

  return { ...body, stream_options: nextOptions };
}

/** Build final per-request statistics from authoritative usage when available. */
export function summarizeRequest(state: RequestState): RequestSummary {
  const outputTokens = state.providerOutputTokens ?? state.fallbackOutputTokens;
  const outputFromProvider = state.providerOutputTokens !== undefined;
  const promptTokens = state.promptTokens ?? 0;
  const cachedPromptTokens = state.cachedPromptTokens ?? 0;
  const computedPromptTokens = Math.max(0, promptTokens - cachedPromptTokens);

  const prefillMs = state.serverPrefillMs ??
    (state.firstOutputAt !== undefined ? state.firstOutputAt - state.startedAt : undefined);
  const prefillRate = prefillMs !== undefined && prefillMs > 0 && computedPromptTokens > 0
    ? (computedPromptTokens * 1000) / prefillMs
    : undefined;

  const decodeMs = state.serverDecodeMs ??
    (state.firstOutputAt !== undefined && state.lastOutputAt !== undefined
      ? state.lastOutputAt - state.firstOutputAt
      : undefined);
  const decodeRate = state.meanItlMs !== undefined && state.meanItlMs > 0
    ? 1000 / state.meanItlMs
    : outputTokens > 1 && decodeMs !== undefined && decodeMs > 0
      ? ((outputTokens - 1) * 1000) / decodeMs
      : undefined;

  return {
    prefillRate,
    prefillBasis: prefillRate === undefined
      ? undefined
      : state.serverPrefillMs !== undefined ? "vllm" : "client",
    decodeRate,
    decodeBasis: decodeRate === undefined
      ? undefined
      : state.serverDecodeMs !== undefined || state.meanItlMs !== undefined
        ? "vllm" : "client",
    outputTokens,
    outputFromProvider,
    prefillTokens: computedPromptTokens,
    promptTokens,
    cachedPromptTokens: state.cachedPromptTokens,
  };
}
