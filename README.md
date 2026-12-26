# Pi vLLM Token Speed

A Pi Coding Agent extension for showing vLLM prefill and generation statistics in the terminal. It combines vLLM's Prometheus counters with Pi's request and streaming events so the display can distinguish server-wide measurements from per-request measurements.

## What it does

- While Pi is waiting for the first output, polls vLLM's `/metrics` endpoint and shows only `Prefill` in the working row and footer.
- During output, shows per-request decode throughput when cumulative provider usage is available. If only delta estimates are available, the value is prefixed with `~` and labelled `request est.`.
- Shows vLLM's server generation counter separately as `generation ... (server)`. It is not labelled as a pure decode-only measurement.
- At the end of an assistant message, shows final per-request prefill and decode rates. vLLM request metrics are used when present; otherwise client-observed timings are marked with `~` and `client`.
- Reports per-request `cache hit`, `cache miss`, or `cache unknown` when prompt usage is available. Cache hits include cached/total prompt tokens and the percentage.
- Restores Pi's normal working message and clears its status on shutdown.

## Measurement semantics

| Measurement | Source | Display meaning |
|---|---|---|
| Live prefill | `vllm:prompt_tokens_by_source_total{source="local_compute"}`, falling back to `vllm:prompt_tokens_total` | `Prefill` label only; no live prefill speed is displayed |
| Live generation | `vllm:generation_tokens_total` | Server-wide generated tokens; vLLM can include the first token produced during prefill |
| Live per-request decode | Pi deltas plus normalized or continuous usage | Request decode rate; estimated when provider usage is unavailable |
| Final per-request prefill | Final prompt usage and vLLM `time_to_first_token_ms`, or client TTFT | Computed prompt tokens per second; client-derived values are estimates |
| Final per-request decode | Final output usage and vLLM `generation_time_ms` / `mean_itl_ms`, or client timestamps | Decode rate; client-derived values are estimates |
| Per-request cache | Pi `usage.cacheRead` or raw `prompt_tokens_details.cached_tokens` | Cache hit/miss/unknown; a high TTFT rate alone is not treated as a hit |

vLLM's live metrics are aggregated across requests. They do not identify an individual request's prefill progress. This extension therefore does **not** claim a live per-request prefill tok/s value. A true live per-request measurement would require additional vLLM instrumentation.

During prefill, the live row shows only `Prefill`; it does not display a live prefill tok/s value. Final per-request prefill rates are shown after completion when available.

Per-request cache detection depends on provider usage details. Current vLLM source may require `--enable-prompt-tokens-details` for `prompt_tokens_details.cached_tokens`; this plugin does not change or restart the server. Missing details are shown as `cache unknown`, not as a cache miss.

## Requirements

- Node.js 22.19 or newer
- Pi Coding Agent 1.12 or newer for the extension APIs used here
- A vLLM server exposing Prometheus metrics at `/metrics`
- Recent vLLM for `vllm:prompt_tokens_by_source_total` and optional per-request response metrics; older servers use the documented fallback

## Install

From a local checkout:

```bash
pi install ./pi-vllm-token-speed
```

Or try it for one invocation:

```bash
pi -e ./pi-vllm-token-speed
```

After the package is published to npm:

```bash
pi install npm:pi-vllm-token-speed
```

## Configuration

Configuration is environment-based so credentials and internal endpoints never need to be committed. Copy `.env.example` to `.env` for local use, or export the variables in the shell that starts Pi.

| Variable | Default | Meaning |
|---|---|---|
| `VLLM_METRICS_URL` | derived from model URL | Full Prometheus URL. When unset, Pi derives the root `/metrics` URL from the model's base URL. |
| `VLLM_PROVIDER_ID` | unset | Pi provider ID to match. Recommended when more than one provider is configured. |
| `VLLM_MODEL_ID` | unset | Pi model ID to match. |
| `VLLM_MODEL_NAME` | unset | vLLM `model_name` label to include in server metric sums. |
| `VLLM_POLL_INTERVAL_MS` | `250` | Metrics polling interval, clamped to 50–5000 ms. |
| `VLLM_METRICS_TIMEOUT_MS` | `2000` | Per-request metrics fetch timeout, clamped to 100–30000 ms. |
| `VLLM_REQUEST_USAGE` | `1` | Add `stream_options.include_usage: true` to matching streaming requests unless the caller explicitly chose otherwise. |
| `VLLM_CONTINUOUS_USAGE` | `0` | Also request `continuous_usage_stats: true` on vLLM versions that support it. This improves live per-request decode usage; it does not provide prefill progress. |
| `VLLM_WORKING_MESSAGE` | `1` | Replace Pi's working row during prefill. Set to `0` to use only the footer status. |

If no provider or model filter is set, the extension considers OpenAI-compatible models. Set `VLLM_PROVIDER_ID` when other providers share the Pi configuration. The metrics endpoint must be reachable from the Pi process; use an explicit URL when a proxy or path prefix requires one.

## Tests

```bash
npm install --ignore-scripts
npm test                 # 23 hermetic tests, no network or browser
npm run typecheck        # strict TypeScript check
scripts/gate.sh          # full project gate
```

There is no browser tier because this is a terminal extension, not a web app. The gate reports that skip explicitly.

## Limitations

- Live server metrics include other clients and requests. Use `VLLM_MODEL_NAME` and avoid concurrent traffic when interpreting them as request-specific.
- Live per-request prefill tok/s is unavailable without vLLM server instrumentation. Client TTFT is shown only as an estimate.
- Per-request cache detection depends on provider usage details; missing details display `cache unknown`.
- The server generation counter is not a dedicated decode-only counter.
- Continuous usage support depends on the vLLM version. Leave `VLLM_CONTINUOUS_USAGE=0` for older servers.
- The working-message API is global to Pi. This extension restores the default message when finished; it does not preserve a custom message set by another extension.

## License

MIT. See `LICENSE.md`.
