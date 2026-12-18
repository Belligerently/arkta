#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 The Arkta contributors
# Builds the Rust backend and launches the Lynxtron app (which supervises it).
#   ./run.sh        release build + launch
#   ./run.sh dev    Lynx hot-reload dev mode (backend still built in release)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
(cd "$ROOT/backend" && cargo build --release)
cd "$ROOT/app"
[ -d node_modules ] || npm install
if [ "${1:-}" = "dev" ]; then npm run dev; else npm start; fi
