import test from "node:test";
import assert from "node:assert/strict";
import { MetricsPoller } from "../src/metrics-poller";

const metricsText = "vllm:prompt_tokens_total 10\nvllm:generation_tokens_total 2\n";

function response(text: string, ok = true): Response {
  return { ok, status: ok ? 200 : 500, text: async () => text } as Response;
}

test("refresh parses metrics without network access", async () => {
  let received = 0;
  const poller = new MetricsPoller({
    url: "https://example.com/metrics",
    intervalMs: 1000,
    timeoutMs: 1000,
    fetchImpl: async () => response(metricsText),
    onSample: (samples) => { received = samples.length; },
  });

  await poller.refresh();
  assert.equal(received, 2);
  poller.stop();
});

test("HTTP errors are reported and stop suppresses late callbacks", async () => {
  let error: unknown;
  const failing = new MetricsPoller({
    url: "https://example.com/metrics",
    intervalMs: 1000,
    timeoutMs: 1000,
    fetchImpl: async () => response("failure", false),
    onSample: () => assert.fail("must not sample"),
    onError: (caught) => { error = caught; },
  });
  await failing.refresh();
  assert.match(String(error), /metrics HTTP 500/);
  failing.stop();

  let resolveResponse!: (value: Response) => void;
  const late = new MetricsPoller({
    url: "https://example.com/metrics",
    intervalMs: 1000,
    timeoutMs: 1000,
    fetchImpl: () => new Promise<Response>((resolve) => { resolveResponse = resolve; }),
    onSample: () => assert.fail("late sample must be suppressed"),
  });
  const pending = late.refresh();
  late.stop();
  resolveResponse(response(metricsText));
  await pending;
});
