#!/bin/sh

set -eu
role=${1:?backend or worker required}
node --experimental-strip-types --import ./tests/register-app-alias.mjs scripts/preflight.ts "$role"

if [ "$role" = worker ]; then
  exec node --experimental-strip-types --import ./tests/register-app-alias.mjs scripts/generation-worker.ts
fi
node --experimental-strip-types scripts/ensure-embedding-index.mjs
exec node node_modules/next/dist/bin/next start --hostname 0.0.0.0
