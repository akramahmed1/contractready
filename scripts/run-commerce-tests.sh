#!/usr/bin/env bash
# Commerce unit tests without a test framework or new dependencies.
# Compiles the pure commerce modules (tiers, stripe helpers) with the
# repo's own TypeScript into a temp dir, then runs node assert tests.
# NODE_PATH lets the compiled stripe helper resolve the stripe package.
set -euo pipefail
cd "$(dirname "$0")/.."

OUT="$(mktemp -d /tmp/bidreceipt-commerce-tests.XXXXXX)"
trap 'rm -rf "$OUT"' EXIT

./node_modules/.bin/tsc \
  src/lib/tiers.ts src/lib/stripe.ts \
  --outDir "$OUT" \
  --module commonjs \
  --target es2022 \
  --moduleResolution node \
  --esModuleInterop \
  --strict \
  --skipLibCheck

NODE_PATH="$PWD/node_modules" node scripts/test-commerce.mjs "$OUT"
