#!/usr/bin/env sh
# Aerie flight sim launcher for macOS / Linux. Starts the local server and opens the browser.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Aerie needs Node.js 18 or newer: https://nodejs.org"
  exit 1
fi
exec node server/serve.mjs --open
