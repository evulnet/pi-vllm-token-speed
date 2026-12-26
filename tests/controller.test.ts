import test from "node:test";
import assert from "node:assert/strict";
import { VllmTokenSpeedController } from "../src/controller";
import { STATUS_KEY } from "../src/status";
import { fakeContext, testConfig } from "./helpers";

test("tracks client request statistics and restores the working indicator", () => {
  let now = 0;
  const { ctx, statuses, working } = fakeContext();
  const controller = new VllmTokenSpeedController(testConfig(), () => now);

  controller.handleTurnStart(ctx);
  assert.equal(statuses.get(STATUS_KEY), "prefill: 0.0s (waiting for metrics)");
  now = 1000;
  controller.handleBeforeProviderRequest({ payload: { stream: true } }, ctx);
  now = 2000;
  controller.handleMessageUpdate({
    message: { role: "assistant", usage: { output: 1 } },
    assistantMessageEvent: { type: "text_start" },
  }, ctx);
  now = 2500;
  controller.handleMessageUpdate({
    message: { role: "assistant", usage: { output: 2 } },
    assistantMessageEvent: { type: "text_delta", delta: "hello" },
  }, ctx);
  now = 3000;
  controller.handleMessageEnd({
    message: { role: "assistant", usage: { input: 80, output: 4, cacheRead: 20, cacheWrite: 0 } },
  }, ctx);

  const final = statuses.get(STATUS_KEY);
  assert.match(final ?? "", /prefill tok\/s \(client TTFT\)/);
  assert.match(final ?? "", /decode tok\/s \(client\)/);
  assert.match(final ?? "", /cache hit 20\/100 prompt tok \(20\.0%\)/);
  assert.equal(working.at(-1), undefined);
});

test("uses raw vLLM metrics for final request statistics", () => {
  let now = 0;
  const { ctx, statuses } = fakeContext();
  const controller = new VllmTokenSpeedController(testConfig(), () => now);

  controller.handleTurnStart(ctx);
  now = 1000;
  controller.handleBeforeProviderRequest({ payload: { stream: true } }, ctx);
  now = 2000;
  controller.handleMessageUpdate({
    message: { role: "assistant", usage: {} },
    assistantMessageEvent: { type: "text_start" },
  }, ctx);
  now = 2500;
  controller.handleProviderStreamEvent({
    provider: "vllm",
    model: "model",
    data: {
      usage: { prompt_tokens: 100, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 20 } },
      metrics: { time_to_first_token_ms: 2000, generation_time_ms: 1000, mean_itl_ms: 500 },
    },
  }, ctx);
  now = 3000;
  controller.handleMessageEnd({
    message: { role: "assistant", usage: { input: 80, output: 4, cacheRead: 20, cacheWrite: 0 } },
  }, ctx);

  const final = statuses.get(STATUS_KEY) ?? "";
  assert.match(final, /40\.0 prefill tok\/s \(vLLM\)/);
  assert.match(final, /2\.0 decode tok\/s \(vLLM\)/);
  assert.doesNotMatch(final, /~/);
});

test("does not invent a prefill rate when metrics are unavailable", () => {
  let now = 0;
  const { ctx, statuses } = fakeContext();
  const controller = new VllmTokenSpeedController(testConfig(), () => now);

  controller.handleTurnStart(ctx);
  now = 1234;
  controller.handleBeforeProviderRequest({ payload: { stream: true } }, ctx);
  const status = statuses.get(STATUS_KEY) ?? "";
  assert.match(status, /1\.2s/);
  assert.doesNotMatch(status, /tok\/s/);
});

test("continuous usage is opt-in and explicit options are preserved", () => {
  const { ctx } = fakeContext();
  const controller = new VllmTokenSpeedController(testConfig({ continuousUsage: true }), () => 0);
  controller.handleTurnStart(ctx);
  const result = controller.handleBeforeProviderRequest({
    payload: { stream: true, stream_options: { include_usage: true } },
  }, ctx) as { stream_options: { include_usage: boolean; continuous_usage_stats: boolean } };

  assert.equal(result.stream_options.include_usage, true);
  assert.equal(result.stream_options.continuous_usage_stats, true);
});

test("polls vLLM metrics and renders the server prefill rate", async () => {
  let now = 0;
  let calls = 0;
  const { ctx, statuses } = fakeContext();
  const first = "vllm:prompt_tokens_total 100\nvllm:generation_tokens_total 10\n";
  const second = "vllm:prompt_tokens_total 200\nvllm:generation_tokens_total 30\n";
  const fetchImpl = (async () => {
    calls++;
    if (calls === 2) now = 1000;
    return {
      ok: true,
      status: 200,
      text: async () => calls === 1 ? first : second,
    } as Response;
  }) as typeof fetch;
  const controller = new VllmTokenSpeedController(testConfig({
    metricsUrl: "https://example.com/metrics",
    pollIntervalMs: 10,
  }), () => now, fetchImpl);

  try {
    controller.handleTurnStart(ctx);
    const deadline = Date.now() + 500;
    while (!statuses.get(STATUS_KEY)?.includes("prefill 100 tok/s (server total)")) {
      if (Date.now() > deadline) assert.fail("timed out waiting for server metrics");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.match(statuses.get(STATUS_KEY) ?? "", /prefill 100 tok\/s \(server total\)/);
  } finally {
    controller.handleSessionShutdown(ctx);
  }
});

test("ignores unrelated providers and clears status on shutdown", () => {
  const other = fakeContext("other");
  const controller = new VllmTokenSpeedController(testConfig(), () => 0);
  const result = controller.handleBeforeProviderRequest({ payload: { stream: true } }, other.ctx);
  assert.equal(result, undefined);
  assert.equal(other.statuses.size, 0);

  const { ctx, statuses, working } = fakeContext();
  controller.handleTurnStart(ctx);
  controller.handleSessionShutdown(ctx);
  assert.equal(statuses.get(STATUS_KEY), undefined);
  assert.equal(working.at(-1), undefined);
});
