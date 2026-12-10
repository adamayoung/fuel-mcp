#!/usr/bin/env bash
# Builds the collector Function's deployment zip: host.json, package.json and the bundle.
#   collector/package.sh [out.zip]
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="${1:-collector.zip}"
node collector/build.mjs
rm -f "$OUT"
(cd collector && zip -qr "../$OUT" host.json package.json dist)
echo "$OUT"
