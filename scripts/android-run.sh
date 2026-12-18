#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 The Arkta contributors
# Installs and launches the debug APK on an Android device or emulator, then
# saves a screenshot and the error lines from logcat.
#
#   scripts/android-run.sh                 # sign-in screen, saved as android-run.png
#   scripts/android-run.sh chat chat       # design preview "chat" -> android-chat.png
#   scripts/android-run.sh "sb,dark" sb-dark
#
# With no device attached, boots a headless emulator (AVD "arkta-api36",
# created on first use in $AVD_HOME). Stop it afterwards with:
#   adb emu kill
# Run scripts/build-android.sh first.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLS="${ANDROID_TOOLS:-/Users/zac/Documents/Codex/2026-12-04/referenced-chatgpt-conversation-this-is-an-3/work/android}"
export JAVA_HOME="${JAVA_HOME_ANDROID:-$TOOLS/jdk/Contents/Home}"
export ANDROID_HOME="${ANDROID_HOME:-$TOOLS/sdk}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export ANDROID_AVD_HOME="${AVD_HOME:-/private/tmp/claude-501/s/861489316287/scratchpad/avd}"
OUT="${OUT_DIR:-/private/tmp/claude-501/s/861489316287/scratchpad}"
ADB="$ANDROID_HOME/platform-tools/adb"
EMU="$ANDROID_HOME/emulator/emulator"
AVDMANAGER="$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager"
AVD="${AVD_NAME:-arkta-api36}"
IMAGE="system-images;android-36;google_apis_playstore;arm64-v8a"
PKG="chat.arkta.android"
APK="$ROOT/android/app/build/outputs/apk/debug/app-debug.apk"

PREVIEW="${1:-}"
NAME="${2:-${PREVIEW:-run}}"
NAME="${NAME//,/-}"

die() { echo "android-run: $*" >&2; exit 1; }
[ -f "$APK" ] || die "APK not found: $APK (run scripts/build-android.sh)"
[ -x "$ADB" ] || die "adb not found at $ADB"
mkdir -p "$OUT" "$ANDROID_AVD_HOME"

device_count() { "$ADB" devices | awk 'NR>1 && $2=="device"' | wc -l | tr -d ' '; }

if [ "$(device_count)" = "0" ]; then
  if [ ! -d "$ANDROID_AVD_HOME/$AVD.avd" ]; then
    echo "==> Creating AVD $AVD"
    echo no | "$AVDMANAGER" create avd -n "$AVD" -k "$IMAGE" -d pixel_6 --force >/dev/null
    CFG="$ANDROID_AVD_HOME/$AVD.avd/config.ini"
    # Small and quiet: this Mac has 8 GB.
    sed -i '' -e '/^hw.ramSize/d' -e '/^vm.heapSize/d' -e '/^hw.keyboard/d' -e '/^disk.dataPartition.size/d' "$CFG"
    { echo "hw.ramSize=2048"; echo "vm.heapSize=256"; echo "hw.keyboard=no"; echo "disk.dataPartition.size=4G"; } >> "$CFG"
  fi
  echo "==> Booting emulator $AVD (headless)"
  nohup "$EMU" -avd "$AVD" -no-window -no-audio -no-boot-anim -no-snapshot-save -memory 2048 -gpu swiftshader_indirect \
    > "$OUT/android-emulator.log" 2>&1 &
  "$ADB" wait-for-device
  for _ in $(seq 1 180); do
    [ "$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ] && break
    sleep 2
  done
  [ "$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ] || die "emulator did not finish booting"
  # Keep the screen on and unlocked for screenshots.
  "$ADB" shell svc power stayon true >/dev/null 2>&1 || true
  "$ADB" shell wm dismiss-keyguard >/dev/null 2>&1 || true
fi

echo "==> Installing $APK"
"$ADB" install -r "$APK" >/dev/null

"$ADB" shell am force-stop "$PKG"
"$ADB" logcat -c || true
echo "==> Launching${PREVIEW:+ (preview: $PREVIEW)}"
if [ -n "$PREVIEW" ]; then
  "$ADB" shell am start -n "$PKG/.MainActivity" --es preview "$PREVIEW" >/dev/null
else
  "$ADB" shell am start -n "$PKG/.MainActivity" >/dev/null
fi
sleep "${WAIT:-8}"

PNG="$OUT/android-$NAME.png"
LOG="$OUT/android-$NAME.log"
"$ADB" exec-out screencap -p > "$PNG"
# Errors and warnings only, from Lynx and this app (never payloads: the host logs none).
PID="$("$ADB" shell pidof "$PKG" 2>/dev/null | tr -d '\r' || true)"
"$ADB" logcat -d -v time '*:W' | grep -iE "lynx|arkta|$PKG|AndroidRuntime|FATAL${PID:+|\\( *$PID\\)}" > "$LOG" || true
echo "Screenshot: $PNG"
echo "Log:        $LOG"
