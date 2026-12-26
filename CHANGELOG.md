# Changelog

## Unreleased

- Add per-request cache hit, cache miss, and cache unknown display using provider usage details.
- Show `Prefill` without a live speed during the prefill phase.

## 0.1.0

- Initial Pi extension with vLLM server-wide live prefill and generation rates.
- Per-request decode and final prefill statistics from Pi usage and optional vLLM request metrics.
- Explicit labels for server, request, estimated, and client-TTFT measurements.
