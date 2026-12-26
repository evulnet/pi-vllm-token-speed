# AGENTS.md — Pi vLLM Token Speed

## Project mode: REAL

Public GitHub repository `evulnet/pi-vllm-token-speed`, authored through the `nkavassalis` account. Work on `feat/*` branches and open a PR for review. Public-forever rule: no secrets, real hostnames, IPs, home paths, topology, credentials, or live user data in tracked files, commit messages, issues, PRs, or npm metadata.

## Purpose

Provide a Pi terminal extension that reports vLLM prefill and token-generation statistics without confusing server-wide metrics with per-request measurements. The spirit is explicit measurement labels: never invent a live per-request prefill rate when vLLM does not expose one.

## Layout

```
package.json          npm/Pi package manifest and scripts
src/index.ts          Pi extension entry point
src/controller.ts     Pi event lifecycle and UI cleanup
src/config.ts         environment configuration and provider/model filters
src/metrics.ts        Prometheus parser, counter rates, vLLM metric selection
src/metrics-poller.ts bounded asynchronous metrics polling
src/request.ts        request state, usage reconciliation, final statistics
src/status.ts         measurement labels and status formatting
tests/                hermetic Node tests and fake Pi contexts
scripts/gate.sh       REAL test/typecheck/syntax/secret-scan gate
scripts/secret-scan.sh house leak scanner
README.md             installation, configuration, and measurement semantics
AGENTS.md             project memory and unverified list
CHANGELOG.md          release notes
```

## How to run

```bash
npm install --ignore-scripts
pi install ./
```

For a one-off invocation without changing Pi's package settings:

```bash
pi -e ./
```

Set `VLLM_PROVIDER_ID` to the relevant Pi provider ID when other providers are configured. Set `VLLM_METRICS_URL` only when the default derived `/metrics` URL is not correct. Do not put real endpoint values in tracked files.

## How to run the tests

```bash
npm test                 # 23 hermetic tests; no network or browser
npm run typecheck        # strict TypeScript, no emit
scripts/gate.sh          # full REAL gate
```

The browser tier is intentionally not applicable: this is a terminal Pi extension, not a web app. `scripts/gate.sh` prints that skip explicitly. A skipped browser test is not being represented as a browser pass.

## Design decisions (and why — don't undo casually)

- **Server metrics and request metrics are separate.** vLLM's live counters are aggregate; Pi's request events are per-request. Combining them without labels would produce plausible but false attribution. The UI says `server`, `server total`, `server computed`, `request`, `request est.`, `client`, or `vLLM` as appropriate.
- **Computed prefill is preferred over total prompt tokens.** `vllm:prompt_tokens_by_source_total{source="local_compute"}` excludes cached/transferred tokens. Older servers fall back to `vllm:prompt_tokens_total`, which is labelled `server total` rather than being presented as equivalent compute throughput.
- **Cache knowledge is explicit.** Per-request cache display uses Pi `usage.cacheRead` or raw vLLM `prompt_tokens_details.cached_tokens`. Pi normalizes a missing `cacheRead` to zero, so a normalized zero alone is not treated as proof of a miss. Missing details display `cache unknown`; explicit raw zero displays `cache miss`. A high client-TTFT rate is never used as a cache-hit signal.
- **Prefill display is deliberately simple.** During prefill, show only `Prefill`; do not display a live prefill speed, including `0.0 tok/s` or `no counter delta`. Final per-request prefill metrics remain separate. True live per-request prefill still requires instrumentation.
- **Generation is not called pure decode.** vLLM's `vllm:generation_tokens_total` can include the first token emitted during prefill and has no dedicated live decode-only counterpart in the inspected source. It is displayed as `generation ... (server)`. Per-request decode uses output usage and decode timings instead.
- **Continuous usage is opt-in.** `VLLM_CONTINUOUS_USAGE=1` requests cumulative usage on output chunks where supported. It improves live per-request decode accounting but does not provide prefill progress and may be unsupported by older vLLM versions. Explicit caller choices for `include_usage` are preserved.
- **No build step for the extension.** Pi loads `src/index.ts` directly. `tsx` is a development test runner and `tsc` is a development typechecker; host-provided Pi SDKs remain peer dependencies with the `*` range required by Pi package documentation.
- **Polling is bounded and cancellable.** Requests do not overlap, stale callbacks are suppressed after stop, counter resets establish a new baseline, and shutdown restores the working indicator.

## Invariants (test-enforced unless noted)

1. Never display a fabricated live per-request prefill rate. `does not invent a prefill rate when metrics are unavailable` covers the fallback path.
2. Counter resets must not produce negative rates. `CounterRate uses a sliding window and handles counter resets` covers reset behavior.
3. Preserve explicit request options. `adds usage options without overriding explicit choices` covers `include_usage` and continuous-usage behavior.
4. Stop late metric callbacks after cleanup. `HTTP errors are reported and stop suppresses late callbacks` covers the poller lifecycle.
5. Restore UI state on shutdown. `ignores unrelated providers and clears status on shutdown` covers status and working-message cleanup.
6. Keep all tests hermetic. The test suite uses fake fetch implementations and fake Pi contexts; no live endpoint is required.
7. Never infer a per-request cache hit from a high TTFT rate. `does not treat missing vLLM cache details as a cache miss` covers the unknown path, and `distinguishes explicit cache misses and fully cached requests` covers explicit zero/full-hit behavior.

## Conventions

- TypeScript is strict; use `unknown` at provider payload boundaries and narrow with type guards.
- Use environment variables for endpoints and options. Commit placeholders only in `.env.example`.
- Keep source imports extensionless, matching the existing Pi TypeScript extension style; `tsx` and Pi's loader handle them.
- Do not add a frontend framework, application server, database, or runtime npm dependency for this terminal extension.
- Keep measurement labels honest. Do not rename server generation to decode, remove `~` from client/estimated values, or turn missing cache details into a cache miss.
- Scan staged changes before every commit and run the full gate before pushing.

## Known issues / TODOs

- True live per-request prefill tok/s requires new vLLM server instrumentation or a provider-specific progress channel; it is deliberately not implemented as a Pi-only estimate.
- Server metrics can include concurrent requests. `VLLM_MODEL_NAME` helps filter models but cannot provide request identity.
- Continuous usage and per-request response metrics depend on the vLLM version and server flags.
- Per-request cached-token details may require `--enable-prompt-tokens-details` on vLLM; the plugin does not change server configuration. Server cache counters are aggregate and are not used for request attribution.
- The working-message API is global. This extension restores Pi's default message and cannot preserve another extension's custom working message.

## Testing limitations / unverified

- The automated tests are mocked and hermetic. Live vLLM `/metrics` responses and interactive Pi TUI behavior still need manual verification.
- Exact metric availability and label names still need a read-only check against the deployed vLLM version.
- npm publication is paused because npm authentication/MFA is pending. The package has not been published.
- No browser tier was run because this is not a web app.

## Do-not-touch list

- Do not add real endpoints, credentials, hostnames, home paths, or live data to tracked files; the repository and npm package are public.
- Do not change labels to imply live per-request prefill or pure server decode without new measurements and vLLM support.
- Do not publish to npm until Nick confirms MFA/authentication is complete and gives the publish go-ahead.
- Do not weaken tests or bypass `scripts/gate.sh` to make a push pass.

## Guardrails in effect

- REAL mode: public `evulnet/pi-vllm-token-speed` through `nkavassalis`; verify `gh auth status` again before any push.
- Branch: `feat/vllm-token-speed`; use a PR for review. Never force-push `main`.
- Before push: full hermetic suite, typecheck, shell syntax, staged and commit-range secret scans, current README/AGENTS/CHANGELOG, and `gh auth status` all must pass.
- npm publishing remains paused pending Nick's MFA/authentication resolution.
