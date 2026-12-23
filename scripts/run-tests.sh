#!/usr/bin/env bash
# BidReceipt unit tests without a test framework or new dependencies.
# Compiles the pure modules (eligibility, ledger, email templates,
# ratelimit) with the repo's own TypeScript into a temp dir, then runs
# node assert tests against the compiled output. The awards.json import
# is copied by tsc (resolveJsonModule), so the ledger loads the real
# sample. Email's database imports are stubbed through
# scripts/tsconfig.tests.json paths plus NODE_PATH runtime stubs under
# scripts/test-stubs, so templates are tested with no database.
# DATABASE_URL is unset for the run so the rate limiter exercises its
# documented memory-best-effort backend.
set -euo pipefail
cd "$(dirname "$0")/.."

OUT="$(mktemp -d /tmp/bidreceipt-tests.XXXXXX)"
trap 'rm -rf "$OUT"' EXIT

./node_modules/.bin/tsc -p scripts/tsconfig.tests.json --outDir "$OUT"

NODE_PATH="$PWD/scripts/test-stubs:$PWD/node_modules" \
  env -u DATABASE_URL node scripts/test-bidreceipt.mjs "$OUT"

bash scripts/run-commerce-tests.sh
bash scripts/run-data-mcp-tests.sh
bash scripts/run-llm-tests.sh
