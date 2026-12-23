#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 The Arkta contributors
# Builds Arkta for macOS (Apple silicon) and packs it into a DMG:
#   app/dist/Arkta-<version>-mac-arm64.dmg
#
#   scripts/package-mac.sh
#
# Signing: ad-hoc (no Apple Developer ID yet), so the DMG is not notarized and
# macOS asks people to confirm the first launch. With a Developer ID, set
# MAC_SIGN_IDENTITY="Developer ID Application: …" and notarize the DMG.
#
# Lynxtron 0.0.34 workaround: lynxtron-builder assembles the app, then stops
# because the 0.0.34 runtime has no "fuse" wire for it to write (the step that
# turns off Node's run-as-node / NODE_OPTIONS / inspector entry points). This
# script accepts exactly that failure, then signs the assembled app and makes
# the DMG itself. Drop the workaround once a runtime with fuses ships.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
. "$ROOT/scripts/rust-paths.sh"
APPDIR="$ROOT/app"
IDENTITY="${MAC_SIGN_IDENTITY:--}"
die() { echo "package-mac: $*" >&2; exit 1; }
step() { echo; echo "==> $*"; }

VERSION="$(node -p "require('$APPDIR/package.json').version")"
OUT="$APPDIR/dist"
APP="$OUT/mac-arm64/Arkta.app"
DMG="$OUT/Arkta-$VERSION-mac-arm64.dmg"
LOG="$(mktemp -t arkta-pack)"

step "Building the backend (cargo, release)"
(cd "$ROOT/backend" && cargo build --release) || die "backend build failed"

step "Building the UI (npm run build)"
(cd "$APPDIR" && npm run build) || die "UI build failed"

step "Assembling Arkta.app (lynxtron-builder)"
rm -rf "$OUT/mac-arm64" "$DMG"
if (cd "$APPDIR" && npx lynxtron-builder --mac --dir --publish never) >"$LOG" 2>&1; then
  echo "lynxtron-builder finished (fuses written)."
elif grep -q "Unable to locate a Lynxtron fuse wire" "$LOG" && [ -x "$APP/Contents/MacOS/Arkta" ] && [ -x "$APP/Contents/Resources/bin/xmpp-core" ]; then
  echo "lynxtron-builder stopped at the known 0.0.34 fuse step; the app is assembled. Continuing without fuses."
else
  tail -30 "$LOG" >&2
  die "lynxtron-builder failed (log: $LOG)"
fi
rm -f "$APP/Contents/Resources/default_app.asar"

step "Signing (${IDENTITY/-/ad-hoc})"
codesign --force --sign "$IDENTITY" --identifier chat.arkta.xmpp-core "$APP/Contents/Resources/bin/xmpp-core"
codesign --force --deep --sign "$IDENTITY" "$APP"
codesign --verify --deep --strict "$APP" || die "signature check failed"
codesign -dv "$APP" 2>&1 | grep -E "^(Identifier|Signature)"

step "Making the DMG"
STAGE="$(mktemp -d -t arkta-dmg)"
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
hdiutil create -quiet -volname "Arkta $VERSION" -srcfolder "$STAGE" -fs HFS+ -format UDZO -ov "$DMG"
rm -rf "$STAGE" "$LOG"
hdiutil verify -quiet "$DMG" || die "DMG check failed"
codesign --force --sign "$IDENTITY" "$DMG"

echo
echo "DMG: $DMG ($(du -h "$DMG" | cut -f1))"
