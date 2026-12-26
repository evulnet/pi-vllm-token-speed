import test from "node:test";
import assert from "node:assert/strict";
import {
  createRequestState,
  estimateTokens,
  observeMessageUsage,
  observeRawData,
  recordOutputDelta,
  summarizeRequest,
  withUsageRequest,
} from "../src/request";
import { formatFinalStatus } from "../src/status";

test("estimates fallback tokens and tracks output deltas", () => {
  assert.equal(estimateTokens("hello, world!"), 4);
  const state = createRequestState(1, "vllm", "model", "provider", 0);
  recordOutputDelta(state, "hello world", 1000);
  recordOutputDelta(state, "!", 2000);

  assert.equal(state.phase, "decode");
  assert.equal(state.firstOutputAt, 1000);
  assert.equal(state.fallbackOutputTokens, 3);
  assert.equal(state.liveDecodeRate, 1);
});

test("adds usage options without overriding explicit choices", () => {
  const payload = {
    stream: true,
    temperature: 0,
    stream_options: { include_usage: false },
  };
  const result = withUsageRequest(payload, true) as typeof payload & {
    stream_options: { include_usage: boolean; continuous_usage_stats: boolean };
  };

  assert.equal(result.stream_options.include_usage, false);
  assert.equal(result.stream_options.continuous_usage_stats, undefined);
  assert.equal(result.temperature, 0);
  assert.equal(result, payload);

  const withUsage = withUsageRequest({ stream: true }, true) as {
    stream_options: { include_usage: boolean; continuous_usage_stats: boolean };
  };
  assert.equal(withUsage.stream_options.include_usage, true);
  assert.equal(withUsage.stream_options.continuous_usage_stats, true);

  const nonStreaming = { stream: false };
  assert.equal(withUsageRequest(nonStreaming, true), nonStreaming);
});

test("uses vLLM request metrics for final prefill and decode rates", () => {
  const state = createRequestState(1, "vllm", "model", "provider", 0);
  state.phase = "decode";
  state.firstOutputAt = 1000;
  state.lastOutputAt = 2000;
  observeRawData(state, {
    usage: {
      prompt_tokens: 100,
      completion_tokens: 4,
      prompt_tokens_details: { cached_tokens: 20 },
    },
    metrics: {
      time_to_first_token_ms: 2000,
      generation_time_ms: 1000,
      mean_itl_ms: 500,
    },
  }, 2000);
  observeMessageUsage(state, {
    usage: { input: 80, output: 4, cacheRead: 20, cacheWrite: 0 },
  }, true);

  const summary = summarizeRequest(state);
  assert.equal(summary.prefillRate, 40);
  assert.equal(summary.decodeRate, 2);
  assert.equal(summary.prefillBasis, "vllm");
  assert.equal(summary.decodeBasis, "vllm");
  assert.equal(summary.prefillTokens, 80);
  assert.equal(summary.promptTokens, 100);
  assert.equal(summary.cachedPromptTokens, 20);
  assert.match(formatFinalStatus(summary), /40\.0 prefill tok\/s \(vLLM\)/);
  assert.match(formatFinalStatus(summary), /2\.0 decode tok\/s \(vLLM\)/);
  assert.match(formatFinalStatus(summary), /cache hit 20\/100 prompt tok \(20\.0%\)/);
});

test("marks client-derived final rates as estimates", () => {
  const state = createRequestState(1, "vllm", "model", "provider", 0);
  state.phase = "decode";
  state.firstOutputAt = 2000;
  state.lastOutputAt = 3000;
  state.providerOutputTokens = 4;
  state.promptTokens = 100;
  state.cachedPromptTokens = 20;

  const summary = summarizeRequest(state);
  assert.equal(summary.prefillRate, 40);
  assert.equal(summary.decodeRate, 3);
  assert.equal(summary.prefillBasis, "client");
  assert.equal(summary.decodeBasis, "client");
  assert.match(formatFinalStatus(summary), /^~/);
});

test("does not treat missing vLLM cache details as a cache miss", () => {
  const state = createRequestState(1, "vllm", "model", "provider", 0);
  state.phase = "decode";
  state.firstOutputAt = 1000;
  state.lastOutputAt = 2000;
  state.providerOutputTokens = 1;
  observeRawData(state, { usage: { prompt_tokens: 100, completion_tokens: 1 } }, 1000);
  observeMessageUsage(state, {
    usage: { input: 100, output: 1, cacheRead: 0, cacheWrite: 0 },
  }, true);

  const summary = summarizeRequest(state);
  assert.equal(summary.cachedPromptTokens, undefined);
  assert.match(formatFinalStatus(summary), /cache unknown/);
});

test("distinguishes explicit cache misses and fully cached requests", () => {
  const miss = createRequestState(1, "vllm", "model", "provider", 0);
  observeRawData(miss, {
    usage: {
      prompt_tokens: 100,
      completion_tokens: 1,
      prompt_tokens_details: { cached_tokens: 0 },
    },
  }, 1000);
  observeMessageUsage(miss, {
    usage: { input: 100, output: 1, cacheRead: 0, cacheWrite: 0 },
  }, true);
  const missSummary = summarizeRequest(miss);
  assert.equal(missSummary.cachedPromptTokens, 0);
  assert.match(formatFinalStatus(missSummary), /cache miss \(0\/100 prompt tok\)/);

  const hit = createRequestState(2, "vllm", "model", "provider", 0);
  observeRawData(hit, {
    usage: {
      prompt_tokens: 100,
      completion_tokens: 1,
      prompt_tokens_details: { cached_tokens: 100 },
    },
  }, 1000);
  observeMessageUsage(hit, {
    usage: { input: 0, output: 1, cacheRead: 100, cacheWrite: 0 },
  }, true);
  const hitSummary = summarizeRequest(hit);
  assert.equal(hitSummary.prefillRate, undefined);
  assert.equal(hitSummary.cachedPromptTokens, 100);
  assert.match(formatFinalStatus(hitSummary), /cache hit 100\/100 prompt tok \(100\.0%\)/);
});

test("preserves explicit raw cache counts when normalized usage has zero", () => {
  const state = createRequestState(1, "vllm", "model", "provider", 0);
  observeRawData(state, {
    usage: {
      prompt_tokens: 100,
      completion_tokens: 1,
      prompt_tokens_details: { cached_tokens: 20 },
    },
  }, 1000);
  observeMessageUsage(state, {
    usage: { input: 80, output: 1, cacheRead: 0, cacheWrite: 0 },
  }, true);

  const summary = summarizeRequest(state);
  assert.equal(summary.promptTokens, 100);
  assert.equal(summary.cachedPromptTokens, 20);
  assert.match(formatFinalStatus(summary), /cache hit 20\/100 prompt tok \(20\.0%\)/);
});
