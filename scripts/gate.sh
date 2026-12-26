#!/usr/bin/env bash
# REAL-project gate for this non-web TypeScript Pi extension.
set -uo pipefail
cd "$(dirname "$0")/.."
fail=0
step() { printf '\n=== %s ===\n' "$*"; }

step "hermetic tests"
npm test || fail=1

step "browser tier"
echo "SKIP — this is a terminal Pi extension, not a web app; no browser tier applies."

step "typecheck"
npm run typecheck || fail=1

step "shell syntax"
bash -n scripts/*.sh || fail=1

step "secret scan (staged + all commits not yet on origin/main)"
scripts/secret-scan.sh --staged || fail=1
if git rev-parse --verify -q origin/main >/dev/null; then
  scripts/secret-scan.sh --range origin/main..HEAD || fail=1
else
  scripts/secret-scan.sh --range HEAD || fail=1
fi

printf '\n=== gate: %s ===\n' "$([ $fail = 0 ] && echo PASS || echo FAIL)"
exit $fail
