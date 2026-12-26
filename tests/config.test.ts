import test from "node:test";
import assert from "node:assert/strict";
import {
  isEnabledForModel,
  loadConfig,
  resolveMetricsUrl,
} from "../src/config";

test("loads and clamps environment configuration", () => {
  const config = loadConfig({
    VLLM_POLL_INTERVAL_MS: "1",
    VLLM_METRICS_TIMEOUT_MS: "999999",
    VLLM_CONTINUOUS_USAGE: "true",
    VLLM_ENABLED: "0",
  } as NodeJS.ProcessEnv);

  assert.equal(config.enabled, false);
  assert.equal(config.pollIntervalMs, 50);
  assert.equal(config.metricsTimeoutMs, 30000);
  assert.equal(config.continuousUsage, true);
});

test("derives a root metrics URL and honors an explicit override", () => {
  const config = loadConfig({} as NodeJS.ProcessEnv);
  assert.equal(
    resolveMetricsUrl(config, { baseUrl: "https://example.com/v1" }),
    "https://example.com/metrics",
  );
  assert.equal(
    resolveMetricsUrl({ ...config, metricsUrl: "https://metrics.example.com/custom" }, { baseUrl: "https://example.com/v1" }),
    "https://metrics.example.com/custom",
  );
});

test("provider and model filters prevent unrelated requests", () => {
  const config = loadConfig({ VLLM_PROVIDER_ID: "vllm" } as NodeJS.ProcessEnv);
  assert.equal(isEnabledForModel(config, { provider: "vllm", api: "openai-completions" }), true);
  assert.equal(isEnabledForModel(config, { provider: "other", api: "openai-completions" }), false);
});
