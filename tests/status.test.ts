import test from "node:test";
import assert from "node:assert/strict";
import { createRequestState } from "../src/request";
import { formatLiveStatus } from "../src/status";

test("shows only Prefill during prefill without a live speed", () => {
  const state = createRequestState(1, "vllm", "model", "provider", 0);
  const status = formatLiveStatus(state, { prefill: 123, prefillSource: "computed" }, 1000);
  assert.equal(status, "Prefill");
});
