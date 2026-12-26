import { parsePrometheus, type MetricSample } from "./metrics";

export interface MetricsPollerOptions {
  url: string;
  intervalMs: number;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  onSample: (samples: MetricSample[]) => void;
  onError?: (error: unknown) => void;
}

/** Poll metrics without overlapping requests or callbacks after stop(). */
export class MetricsPoller {
  private timer?: NodeJS.Timeout;
  private controller?: AbortController;
  private inFlight = false;
  private active = false;
  private generation = 0;

  constructor(private readonly options: MetricsPollerOptions) {}

  start(): void {
    if (this.active) return;
    this.active = true;
    this.generation++;
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), this.options.intervalMs);
  }

  stop(): void {
    this.active = false;
    this.generation++;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.controller?.abort();
    this.controller = undefined;
  }

  /** Perform one poll; useful for deterministic tests and manual refreshes. */
  async refresh(): Promise<void> {
    if (this.inFlight) return;
    const generation = this.generation;
    this.inFlight = true;
    const controller = new AbortController();
    this.controller = controller;
    const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs);

    try {
      const fetcher = this.options.fetchImpl ?? fetch;
      const response = await fetcher(this.options.url, { signal: controller.signal });
      if (!response.ok) throw new Error(`metrics HTTP ${response.status}`);
      const text = await response.text();
      if (generation !== this.generation) return;
      const samples = parsePrometheus(text);
      if (samples.length === 0) throw new Error("metrics response contained no samples");
      this.options.onSample(samples);
    } catch (error) {
      if (generation === this.generation) this.options.onError?.(error);
    } finally {
      clearTimeout(timeout);
      if (this.controller === controller) this.controller = undefined;
      this.inFlight = false;
    }
  }
}
