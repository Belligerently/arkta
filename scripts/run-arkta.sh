#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 The Arkta contributors
# Start Arkta with the Lynxtron runtime directly. `npm start` / `npx lynxtron`
# keep two Node processes alive for as long as the app runs, only to wait for
# it (~100 MB); `exec` here replaces this shell, so nothing waits.
#
#   scripts/run-arkta.sh              # builds first if there is no build yet
#   LYNXTRON_RUNTIME_VARIANT=release scripts/run-arkta.sh   # release runtime, if installed
set -euo pipefail
APP="$(cd "$(dirname "$0")/../app" && pwd)"
VARIANT="${LYNXTRON_RUNTIME_VARIANT:-devtool}"
BIN="$APP/node_modules/@lynx-js/lynxtron/dist/$VARIANT/Lynxtron.app/Contents/MacOS/lynxtron"
cd "$APP"
[ -f dist/desktop/main.js ] || npm run build
if [ ! -x "$BIN" ]; then
  echo "No $VARIANT Lynxtron runtime at $BIN; falling back to npx (keeps Node running)." >&2
  exec npx lynxtron --lynxtron-runtime="$VARIANT" dist/desktop
fi
exec "$BIN" dist/desktop
