#!/usr/bin/env bash
# Stage 2 A1/A2 unit tests (LLM client + matching), no test framework or
# new dependencies. Compiles the pure modules with the repo's own
# TypeScript into a temp dir, then runs node assert tests with a mocked
# fetch. No API key and no network are used.
# Integration: add "node scripts/run-llm-tests.sh" (or this compile plus
# test-llm-matching.mjs) to scripts/run-tests.sh once workstreams merge.
set -euo pipefail
cd "$(dirname "$0")/.."

OUT="$(mktemp -d /tmp/bidreceipt-llm-tests.XXXXXX)"
trap 'rm -rf "$OUT"' EXIT

./node_modules/.bin/tsc \
  src/lib/llm.ts src/lib/matching.ts \
  --outDir "$OUT" \
  --module commonjs \
  --target es2022 \
  --moduleResolution node \
  --esModuleInterop \
  --strict \
  --skipLibCheck

env -u LLM_API_KEY node scripts/test-llm-matching.mjs "$OUT"
