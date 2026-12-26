import type { ServerRates } from "./metrics";
import type { RequestState, RequestSummary } from "./request";

export const STATUS_KEY = "vllmTokenSpeed";

export function formatRate(value: number): string {
  if (!Number.isFinite(value)) return "?";
  if (value >= 1000) {
    return Math.round(value).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  if (value >= 100) return value.toFixed(0);
  return value.toFixed(1);
}

function formatCount(value: number): string {
  return Math.round(value).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function formatLiveStatus(
  state: RequestState,
  serverRates: ServerRates | undefined,
  now: number,
): string {
  if (state.phase === "prefill") {
    const rate = serverRates?.prefill;
    if (rate !== undefined) {
      const basis = serverRates?.prefillSource === "computed" ? "server computed" : "server total";
      return `prefill ${formatRate(rate)} tok/s (${basis})`;
    }
    if (state.metricsError) return "prefill: metrics unavailable";
    return `prefill: ${((now - state.startedAt) / 1000).toFixed(1)}s (waiting for metrics)`;
  }

  if (state.phase === "done") return "request complete";

  const requestRate = state.liveDecodeRate;
  const serverRate = serverRates?.generation;
  if (state.liveDecodeFromProvider && requestRate !== undefined) {
    return `decode ${formatRate(requestRate)} tok/s (request)`;
  }
  if (serverRate !== undefined) return `generation ${formatRate(serverRate)} tok/s (server)`;
  if (requestRate !== undefined) {
    return `decode ~${formatRate(requestRate)} tok/s (request est.)`;
  }
  return "decode: measuring";
}

export function formatFinalStatus(summary: RequestSummary): string {
  const parts: string[] = [];
  if (summary.prefillRate !== undefined && summary.prefillBasis) {
    const prefix = summary.prefillBasis === "client" ? "~" : "";
    const basis = summary.prefillBasis === "client" ? "client TTFT" : "vLLM";
    parts.push(`${prefix}${formatRate(summary.prefillRate)} prefill tok/s (${basis})`);
  }
  if (summary.decodeRate !== undefined && summary.decodeBasis) {
    const prefix = summary.decodeBasis === "client" ? "~" : "";
    const basis = summary.decodeBasis === "vllm" ? "vLLM" : "client";
    parts.push(`${prefix}${formatRate(summary.decodeRate)} decode tok/s (${basis})`);
  }
  const cached = summary.cachedPromptTokens;
  if (summary.promptTokens > 0 || cached !== undefined) {
    if (cached === undefined) {
      parts.push("cache unknown");
    } else if (cached > 0) {
      const percentage = summary.promptTokens > 0
        ? (cached / summary.promptTokens) * 100
        : 0;
      parts.push(
        `cache hit ${formatCount(cached)}/${formatCount(summary.promptTokens)} prompt tok (${percentage.toFixed(1)}%)`,
      );
    } else {
      parts.push(`cache miss (0/${formatCount(summary.promptTokens)} prompt tok)`);
    }
  }
  if (parts.length === 0) return "request complete";
  return parts.join(" · ");
}
