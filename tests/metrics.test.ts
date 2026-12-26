import test from "node:test";
import assert from "node:assert/strict";
import {
  CounterRate,
  ServerMetrics,
  parsePrometheus,
  sumMetric,
} from "../src/metrics";

test("parses Prometheus samples, labels, escapes, and timestamps", () => {
  const samples = parsePrometheus(String.raw`# HELP vllm:prompt_tokens_total Number of prompt tokens
vllm:prompt_tokens_by_source_total{model_name="model/a",source="local_compute",note="a,b \"quoted\""} 12.5
vllm:prompt_tokens_total{model_name="model/a"} 20 1700000000000
vllm:generation_tokens_total 4
vllm:prompt_tokens_total NaN
not a metric`);

  assert.equal(samples.length, 3);
  assert.equal(samples[0].labels.note, 'a,b "quoted"');
  assert.equal(samples[0].labels.source, "local_compute");
  assert.equal(samples[1].value, 20);
  assert.equal(samples[2].name, "vllm:generation_tokens_total");
});

test("sums matching counters and filters by model and source", () => {
  const samples = parsePrometheus(String.raw`vllm:prompt_tokens_by_source_total{model_name="a",source="local_compute"} 10
vllm:prompt_tokens_by_source_total{model_name="a",source="local_compute",engine="1"} 5
vllm:prompt_tokens_by_source_total{model_name="a",source="local_cache_hit"} 100
vllm:prompt_tokens_total{model_name="b"} 50`);

  assert.equal(sumMetric(samples, "vllm:prompt_tokens_by_source_total", (labels) =>
    labels.model_name === "a" && labels.source === "local_compute"), 15);
  assert.equal(sumMetric(samples, "vllm:prompt_tokens_total", (labels) => labels.model_name === "b"), 50);
});

test("CounterRate uses a sliding window and handles counter resets", () => {
  const rate = new CounterRate(1000);
  assert.equal(rate.update(100, 0), undefined);
  assert.equal(rate.update(200, 500), 200);
  assert.equal(rate.update(200, 1500), 0);

  rate.reset();
  assert.equal(rate.update(50, 2000), undefined);
  assert.equal(rate.update(100, 2500), 100);

  rate.reset();
  assert.equal(rate.update(500, 3000), undefined);
  assert.equal(rate.update(20, 3500), undefined);
  assert.equal(rate.update(70, 4000), 100);
});

test("ServerMetrics prefers computed prefill tokens and resets on source changes", () => {
  const server = new ServerMetrics();
  const first = parsePrometheus(String.raw`vllm:prompt_tokens_by_source_total{model_name="a",source="local_compute"} 100
vllm:prompt_tokens_total{model_name="a"} 150
vllm:generation_tokens_total{model_name="a"} 10`);
  const second = parsePrometheus(String.raw`vllm:prompt_tokens_by_source_total{model_name="a",source="local_compute"} 200
vllm:prompt_tokens_total{model_name="a"} 300
vllm:generation_tokens_total{model_name="a"} 30`);

  assert.equal(server.update(first, 0, "a").prefill, undefined);
  const rates = server.update(second, 1000, "a");
  assert.equal(rates.prefill, 100);
  assert.equal(rates.generation, 20);
  assert.equal(rates.prefillSource, "computed");

  const totalOnly = parsePrometheus("vllm:prompt_tokens_total{model_name=\"a\"} 400");
  assert.equal(server.update(totalOnly, 2000, "a").prefillSource, "total");
  assert.equal(server.update(totalOnly, 2000, "a").prefill, undefined);
});
