#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 The Arkta contributors
# Builds Arkta for Windows (64-bit), from macOS or Linux:
#   app/dist/Arkta-<version>-win-x64-Setup.exe      installer
#   app/dist/Arkta-<version>-win-x64-Portable.exe   one file, nothing to install
# (An .msi can only be made on Windows: WiX doesn't run elsewhere.)
#
#   scripts/package-win.sh
#   SKIP_UI=1 / SKIP_BACKEND=1              # reuse the last builds
#
# Needs: the Rust target x86_64-pc-windows-gnu, protoc, Zig (`zig` on PATH, or
# CARGO_ZIGBUILD_ZIG_PATH) and cargo-zigbuild. Lynxtron's Windows runtime comes from npm.
# They aren't signed: Windows SmartScreen asks people to confirm the first launch.
#
# There is no Linux package: Lynxtron (0.0.35) can't open windows on Linux yet, see
# https://github.com/lynx-family/lynxtron/issues/436 and docs/KNOWN_ISSUES.md.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
. "$ROOT/scripts/rust-paths.sh"
APPDIR="$ROOT/app"
DIR="$APPDIR/dist/win-unpacked"
die() { echo "package-win: $*" >&2; exit 1; }
step() { echo; echo "==> $*"; }
EXE_DIR="backend/target/x86_64-pc-windows-gnu/release"
VERSION="$(node -p "require('$APPDIR/package.json').version")"
OUT="$APPDIR/dist"
FILES=("Arkta-$VERSION-win-x64-Setup.exe" "Arkta-$VERSION-win-x64-Portable.exe")

if [ "${SKIP_BACKEND:-0}" != "1" ]; then
  step "Building the backend (cargo, x86_64-pc-windows-gnu)"
  command -v cargo-zigbuild >/dev/null || die "cargo-zigbuild not found (cargo install cargo-zigbuild)"
  # AWS-LC's assembly for Windows comes ready-made in its crate, so NASM isn't needed.
  (cd "$ROOT/backend" && AWS_LC_SYS_PREBUILT_NASM=1 cargo zigbuild --release --target x86_64-pc-windows-gnu) || die "backend build failed"
fi
if [ "${SKIP_UI:-0}" != "1" ]; then
  step "Building the UI (npm run build)"
  (cd "$APPDIR" && npm run build) || die "UI build failed"
fi

step "Packing (lynxtron-builder)"
# Packed from a copy at a short path: the installer compiler (NSIS) overflows a fixed buffer
# when a file's full path is longer than about 260 characters, which node_modules reaches
# easily. It must not contain spaces either: NODE_OPTIONS splits at them.
WORK="$(mktemp -d /tmp/arkta-win.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT
clone() { cp -cR "$1" "$2" 2>/dev/null || cp -R "$1" "$2"; } # -c: an instant copy on APFS
mkdir -p "$WORK/app/dist" "$WORK/app/src" "$WORK/$EXE_DIR"
for f in package.json electron-builder.yml after-pack.cjs resources node_modules dist/desktop src/assets; do
  [ ! -e "$APPDIR/$f" ] || clone "$APPDIR/$f" "$WORK/app/$f"
done
cp "$ROOT/$EXE_DIR/xmpp-core.exe" "$WORK/$EXE_DIR/"
# What it does: Lynxtron has no "fuses" to set yet (as in package-mac.sh).
cp "$ROOT/scripts/no-fuse-wire.cjs" "$WORK/no-fuse-wire.cjs"
LOG="$(mktemp "${TMPDIR:-/tmp}/arkta-pack.XXXXXX")"
(cd "$WORK/app" && NODE_OPTIONS="--require $WORK/no-fuse-wire.cjs" npx lynxtron-builder --win --x64 --publish never) >"$LOG" 2>&1 || { tail -30 "$LOG" >&2; die "lynxtron-builder failed (log: $LOG)"; }
grep "^\[arkta\]" "$LOG" | sort -u || true
[ -f "$WORK/app/dist/win-unpacked/bin/xmpp-core.exe" ] || { tail -30 "$LOG" >&2; die "the backend isn't in the app (log: $LOG)"; }
for f in "${FILES[@]}"; do
  [ -f "$WORK/app/dist/$f" ] || { tail -30 "$LOG" >&2; die "$f wasn't made (log: $LOG)"; }
done
rm -rf "$DIR"
mv "$WORK/app/dist/win-unpacked" "$DIR"
echo
for f in "${FILES[@]}"; do
  rm -f "$OUT/$f"
  mv "$WORK/app/dist/$f" "$OUT/$f"
  echo "$OUT/$f ($(du -h "$OUT/$f" | cut -f1))"
done
rm -f "$LOG"
