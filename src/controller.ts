import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  isEnabledForModel,
  matchesProviderModel,
  resolveMetricsUrl,
  type Config,
  type ModelLike,
} from "./config";
import { MetricsPoller } from "./metrics-poller";
import { ServerMetrics } from "./metrics";
import {
  createRequestState,
  markOutputStart,
  observeMessageUsage,
  observeRawData,
  recordOutputDelta,
  refreshOutputRate,
  summarizeRequest,
  withUsageRequest,
  type RequestState,
} from "./request";
import { formatFinalStatus, formatLiveStatus, STATUS_KEY } from "./status";

interface ProviderRequestEventLike {
  payload: unknown;
}

interface ProviderStreamEventLike {
  provider?: string;
  model?: string;
  data?: unknown;
}

interface MessageUpdateEventLike {
  message?: { role?: string; usage?: unknown };
  assistantMessageEvent?: { type?: string; delta?: string };
}

interface MessageEndEventLike {
  message?: { role?: string; usage?: unknown };
}

/** Pi event lifecycle for vLLM server metrics and per-request measurements. */
export class VllmTokenSpeedController {
  private active?: RequestState;
  private poller?: MetricsPoller;
  private serial = 0;
  private lastContext?: ExtensionContext;
  private workingMessageActive = false;

  constructor(
    private readonly config: Config,
    private readonly now: () => number = () => Date.now(),
    private readonly fetchImpl?: typeof fetch,
  ) {}

  register(pi: ExtensionAPI): void {
    pi.on("session_start", (_event, ctx) => this.handleSessionStart(ctx));
    pi.on("session_shutdown", (_event, ctx) => this.handleSessionShutdown(ctx));
    pi.on("turn_start", (_event, ctx) => this.handleTurnStart(ctx));
    pi.on("before_provider_request", (event, ctx) =>
      this.handleBeforeProviderRequest(event, ctx),
    );
    pi.on("provider_stream_event", (event, ctx) =>
      this.handleProviderStreamEvent(event, ctx),
    );
    pi.on("message_update", (event, ctx) => this.handleMessageUpdate(event, ctx));
    pi.on("message_end", (event, ctx) => this.handleMessageEnd(event, ctx));
    pi.on("agent_end", (_event, ctx) => this.handleAgentEnd(ctx));
  }

  handleSessionStart(ctx: ExtensionContext): void {
    this.lastContext = ctx;
    this.cleanup(ctx, true);
  }

  handleSessionShutdown(ctx: ExtensionContext): void {
    this.cleanup(ctx, true);
  }

  handleTurnStart(ctx: ExtensionContext): void {
    this.lastContext = ctx;
    if (!this.active || this.active.phase === "done") this.beginRequest(ctx, "turn");
  }

  handleBeforeProviderRequest(
    event: ProviderRequestEventLike,
    ctx: ExtensionContext,
  ): unknown {
    this.lastContext = ctx;
    if (!isEnabledForModel(this.config, ctx.model)) return undefined;
    const model = ctx.model as ModelLike;
    const active = this.active;

    if (
      !active || active.phase === "done" ||
      active.provider !== model.provider || active.model !== model.id ||
      active.providerHookSeen
    ) {
      this.beginRequest(ctx, "provider");
    } else {
      active.providerHookSeen = true;
      this.ensureMetrics(ctx);
      this.render(ctx);
    }

    if (!this.config.requestUsage) return undefined;
    const nextPayload = withUsageRequest(event.payload, this.config.continuousUsage);
    return nextPayload === event.payload ? undefined : nextPayload;
  }

  handleProviderStreamEvent(
    event: ProviderStreamEventLike,
    ctx: ExtensionContext,
  ): void {
    this.lastContext = ctx;
    const active = this.active;
    if (!active || active.phase === "done") return;
    if (event.provider && event.provider !== active.provider) return;
    if (event.model && event.model !== active.model) return;
    if (!matchesProviderModel(this.config, event.provider, event.model)) return;

    observeRawData(active, event.data, this.now());
    this.render(ctx);
  }

  handleMessageUpdate(event: MessageUpdateEventLike, ctx: ExtensionContext): void {
    this.lastContext = ctx;
    const active = this.active;
    if (!active || active.phase === "done" || event.message?.role !== "assistant") return;

    observeMessageUsage(active, event.message);
    const type = event.assistantMessageEvent?.type;
    const now = this.now();
    if (type?.endsWith("_start")) markOutputStart(active, now);
    if (type?.endsWith("_delta")) {
      recordOutputDelta(active, event.assistantMessageEvent?.delta ?? "", now);
    } else {
      refreshOutputRate(active, now);
    }
    this.render(ctx);
  }

  handleMessageEnd(event: MessageEndEventLike, ctx: ExtensionContext): void {
    this.lastContext = ctx;
    if (event.message?.role !== "assistant" || !this.active) return;
    this.finishRequest(ctx, event.message);
  }

  handleAgentEnd(ctx: ExtensionContext): void {
    this.lastContext = ctx;
    if (this.active) this.finishRequest(ctx);
    else {
      this.stopMetrics();
      this.restoreWorking(ctx);
    }
  }

  private beginRequest(ctx: ExtensionContext, source: "turn" | "provider"): void {
    if (!isEnabledForModel(this.config, ctx.model)) return;
    const model = ctx.model as ModelLike;
    const active = this.active;

    if (active && active.phase !== "done") {
      if (source === "turn") return;
      if (
        source === "provider" && active.source === "turn" &&
        !active.providerHookSeen && active.provider === model.provider &&
        active.model === model.id
      ) {
        active.providerHookSeen = true;
        this.ensureMetrics(ctx);
        this.render(ctx);
        return;
      }
    }

    this.stopMetrics();
    this.restoreWorking(ctx);
    this.active = createRequestState(
      ++this.serial,
      model.provider ?? "",
      model.id ?? "",
      source,
      this.now(),
    );
    this.ensureMetrics(ctx);
    this.render(ctx);
  }

  private ensureMetrics(ctx: ExtensionContext): void {
    if (this.poller || !this.active) return;
    const url = resolveMetricsUrl(this.config, ctx.model);
    if (!url) return;

    const state = this.active;
    const serverMetrics = new ServerMetrics();
    const poller = new MetricsPoller({
      url,
      intervalMs: this.config.pollIntervalMs,
      timeoutMs: this.config.metricsTimeoutMs,
      fetchImpl: this.fetchImpl,
      onSample: (samples) => {
        if (this.active !== state) return;
        state.serverRates = serverMetrics.update(samples, this.now(), this.config.modelName);
        state.metricsError = false;
        this.render(ctx);
      },
      onError: () => {
        if (this.active !== state) return;
        state.metricsError = true;
        this.render(ctx);
      },
    });
    this.poller = poller;
    poller.start();
  }

  private finishRequest(ctx: ExtensionContext, message?: unknown): void {
    const active = this.active;
    if (!active) return;
    if (message) {
      observeMessageUsage(active, message, true);
      if (
        active.firstOutputAt !== undefined &&
        active.lastOutputAt === active.firstOutputAt
      ) {
        active.lastOutputAt = this.now();
      }
    }
    const summary = summarizeRequest(active);
    active.phase = "done";
    this.stopMetrics();
    this.restoreWorking(ctx);
    ctx.ui.setStatus(STATUS_KEY, formatFinalStatus(summary));
    this.active = undefined;
  }

  private cleanup(ctx: ExtensionContext, clearStatus: boolean): void {
    this.stopMetrics();
    this.active = undefined;
    this.restoreWorking(ctx);
    if (clearStatus) ctx.ui.setStatus(STATUS_KEY, undefined);
  }

  private stopMetrics(): void {
    this.poller?.stop();
    this.poller = undefined;
  }

  private render(ctx: ExtensionContext): void {
    this.lastContext = ctx;
    const active = this.active;
    if (!active) return;
    const text = formatLiveStatus(active, active.serverRates, this.now());
    ctx.ui.setStatus(STATUS_KEY, text);

    if (active.phase === "prefill" && this.config.workingMessage) {
      ctx.ui.setWorkingMessage(text);
      this.workingMessageActive = true;
    } else {
      this.restoreWorking(ctx);
    }
  }

  private restoreWorking(ctx?: ExtensionContext): void {
    const target = ctx ?? this.lastContext;
    if (this.workingMessageActive && target) target.ui.setWorkingMessage();
    this.workingMessageActive = false;
  }
}
