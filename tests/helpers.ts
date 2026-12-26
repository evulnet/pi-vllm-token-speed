import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Config } from "../src/config";

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    enabled: true,
    providerId: "vllm",
    modelId: undefined,
    modelName: undefined,
    metricsUrl: undefined,
    pollIntervalMs: 250,
    metricsTimeoutMs: 1000,
    requestUsage: true,
    continuousUsage: false,
    workingMessage: true,
    ...overrides,
  };
}

export function fakeContext(provider = "vllm", model = "model", baseUrl = "") {
  const statuses = new Map<string, string | undefined>();
  const working: (string | undefined)[] = [];
  const ctx = {
    model: { provider, id: model, api: "openai-completions", baseUrl },
    ui: {
      setStatus(key: string, text: string | undefined) {
        statuses.set(key, text);
      },
      setWorkingMessage(message?: string) {
        working.push(message);
      },
    },
  } as unknown as ExtensionContext;
  return { ctx, statuses, working };
}
