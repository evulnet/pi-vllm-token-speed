export interface MetricSample {
  name: string;
  labels: Record<string, string>;
  value: number;
}

export interface ServerRates {
  prefill?: number;
  generation?: number;
  prefillSource?: "computed" | "total";
}

function isNameChar(char: string): boolean {
  return /[a-zA-Z0-9_:]/.test(char);
}

function findClosingBrace(value: string): number {
  let quoted = false;
  let escaped = false;

  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === '"') {
      quoted = !quoted;
      continue;
    }
    if (char === "}" && !quoted) return index;
  }
  return -1;
}

function decodeLabelValue(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw.replace(/\\(.)/g, "$1");
  }
}

/** Parse the label block without splitting quoted commas or escaped quotes. */
function parseLabels(body: string): Record<string, string> | undefined {
  const labels: Record<string, string> = {};
  let cursor = 0;

  while (cursor < body.length) {
    while (cursor < body.length && /[\s,]/.test(body[cursor])) cursor++;
    if (cursor >= body.length) break;

    const keyMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*"/.exec(body.slice(cursor));
    if (!keyMatch) return undefined;

    const key = keyMatch[1];
    const valueStart = cursor + keyMatch[0].length;
    let raw = "";
    let escaped = false;
    let closingQuote = -1;

    for (let index = valueStart; index < body.length; index++) {
      const char = body[index];
      if (escaped) {
        raw += `\\${char}`;
        escaped = false;
        continue;
      }
      if (char === "\\") {
        escaped = true;
        continue;
      }
      if (char === '"') {
        closingQuote = index;
        break;
      }
      raw += char;
    }

    if (closingQuote < 0) return undefined;
    labels[key] = decodeLabelValue(raw);
    cursor = closingQuote + 1;
    if (cursor < body.length && !/[\s,]/.test(body[cursor])) return undefined;
  }

  return labels;
}

/**
 * Parse the Prometheus text exposition format used by vLLM.
 * Comments, timestamps, escaped label values, and non-finite samples are handled.
 */
export function parsePrometheus(text: string): MetricSample[] {
  const samples: MetricSample[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    let nameEnd = 0;
    while (nameEnd < line.length && isNameChar(line[nameEnd])) nameEnd++;
    const name = line.slice(0, nameEnd);
    if (!name) continue;

    let rest = line.slice(nameEnd).trimStart();
    let labels: Record<string, string> = {};
    if (rest.startsWith("{")) {
      const closingBrace = findClosingBrace(rest);
      if (closingBrace < 0) continue;
      const parsedLabels = parseLabels(rest.slice(1, closingBrace));
      if (!parsedLabels) continue;
      labels = parsedLabels;
      rest = rest.slice(closingBrace + 1).trimStart();
    }

    const fields = rest.split(/\s+/);
    const value = Number(fields[0]);
    if (!fields[0] || !Number.isFinite(value)) continue;
    samples.push({ name, labels, value });
  }

  return samples;
}

export function sumMetric(
  samples: MetricSample[],
  name: string,
  predicate?: (labels: Record<string, string>) => boolean,
): number | undefined {
  let total = 0;
  let found = false;

  for (const sample of samples) {
    if (sample.name !== name) continue;
    if (predicate && !predicate(sample.labels)) continue;
    total += sample.value;
    found = true;
  }

  return found ? total : undefined;
}

/**
 * Calculate a rate from a monotonic counter using a bounded sliding window.
 * A counter reset starts a new baseline instead of producing a negative rate.
 */
export class CounterRate {
  private samples: { value: number; time: number }[] = [];

  constructor(
    private readonly windowMs = 1000,
    private readonly maxSamples = 1000,
  ) {}

  update(value: number, time: number): number | undefined {
    if (!Number.isFinite(value) || value < 0) return undefined;

    const previous = this.samples.at(-1);
    if (previous && value < previous.value) this.samples = [];

    this.samples.push({ value, time });
    if (this.samples.length > this.maxSamples) {
      this.samples.splice(0, this.samples.length - this.maxSamples);
    }

    const cutoff = time - this.windowMs;
    while (this.samples.length > 1 && this.samples[0].time < cutoff) {
      this.samples.shift();
    }

    if (this.samples.length < 2) return undefined;
    const first = this.samples[0];
    const elapsed = time - first.time;
    if (elapsed <= 0) return undefined;
    return Math.max(0, ((value - first.value) * 1000) / elapsed);
  }

  reset(): void {
    this.samples = [];
  }
}

/** Combine vLLM's server-wide prefill and generation counters. */
export class ServerMetrics {
  private readonly prefillRate = new CounterRate();
  private readonly decodeRate = new CounterRate();
  private prefillSource?: "computed" | "total";

  update(
    samples: MetricSample[],
    time: number,
    modelName?: string,
  ): ServerRates {
    const matchesModel = (labels: Record<string, string>) =>
      !modelName || labels.model_name === modelName;
    const computed = sumMetric(
      samples,
      "vllm:prompt_tokens_by_source_total",
      (labels) => matchesModel(labels) && labels.source === "local_compute",
    );
    const total = sumMetric(
      samples,
      "vllm:prompt_tokens_total",
      matchesModel,
    );
    const generation = sumMetric(
      samples,
      "vllm:generation_tokens_total",
      matchesModel,
    );

    const source = computed !== undefined ? "computed" : total !== undefined ? "total" : undefined;
    if (source !== this.prefillSource) {
      this.prefillRate.reset();
      this.prefillSource = source;
    }

    const prefillValue = source === "computed" ? computed : total;
    const prefill = prefillValue === undefined
      ? undefined
      : this.prefillRate.update(prefillValue, time);
    const generationRate = generation === undefined
      ? undefined
      : this.decodeRate.update(generation, time);

    return { prefill, generation: generationRate, prefillSource: source };
  }
}
