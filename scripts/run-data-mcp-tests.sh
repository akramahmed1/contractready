#!/usr/bin/env bash
# BidReceipt DATA/MCP unit tests (audit B7, B14, D1, D4) without a test
# framework or new dependencies. Compiles the connector, ledger, and MCP
# route modules (plus their local imports) with the repo's own TypeScript
# into a temp dir, then runs node assert tests against the compiled
# output. The awards.json import is copied by tsc (resolveJsonModule), so
# the ledger loads the real sample. No network is used.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"

OUT="$(mktemp -d /tmp/bidreceipt-data-mcp-tests.XXXXXX)"
trap 'rm -rf "$OUT"' EXIT

# A temp tsconfig so the @/ path alias resolves during compilation. The
# emitted CommonJS still requires "@/..." at runtime; the test script
# maps that prefix onto the compiled output directory.
cat > "$OUT/tsconfig.json" <<EOF
{
  "compilerOptions": {
    "module": "commonjs",
    "target": "es2022",
    "lib": ["dom", "es2022"],
    "moduleResolution": "node",
    "resolveJsonModule": true,
    "esModuleInterop": true,
    "strict": true,
    "skipLibCheck": true,
    "baseUrl": "$ROOT",
    "paths": { "@/*": ["src/*"] },
    "rootDir": "$ROOT",
    "outDir": "$OUT/build"
  },
  "files": [
    "$ROOT/src/app/mcp/route.ts",
    "$ROOT/src/lib/connector/types.ts",
    "$ROOT/src/lib/connector/samgov.ts",
    "$ROOT/src/lib/connector/opportunities.ts",
    "$ROOT/src/lib/ledger.ts"
  ]
}
EOF

./node_modules/.bin/tsc -p "$OUT/tsconfig.json"

NODE_PATH="$ROOT/node_modules" node scripts/test-data-mcp.mjs "$OUT/build"
