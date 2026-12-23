#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 The Arkta contributors
# Builds the Android app (debug APK): the Lynx UI bundle, the Rust backend for
# aarch64-linux-android, then the Gradle project in android/.
#
#   scripts/build-android.sh            # everything
#   SKIP_UI=1 scripts/build-android.sh  # reuse app/dist/desktop/main.lynx.bundle
#   SKIP_BACKEND=1 ...                  # reuse the last backend build
#   RELEASE=1 scripts/build-android.sh  # signed release APK (key: ~/.arkta-signing, password: Keychain)
#
# Toolchain locations can be overridden with ANDROID_TOOLS (a folder holding
# jdk/, sdk/ and gradle-8.13/), or JAVA_HOME / ANDROID_HOME / GRADLE individually.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[ "${RELEASE:-0}" != "1" ] || . "$ROOT/scripts/rust-paths.sh"
TOOLS="${ANDROID_TOOLS:-/Users/zac/Documents/Codex/2026-12-04/referenced-chatgpt-conversation-this-is-an-3/work/android}"
export JAVA_HOME="${JAVA_HOME_ANDROID:-$TOOLS/jdk/Contents/Home}"
export ANDROID_HOME="${ANDROID_HOME:-$TOOLS/sdk}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
GRADLE="${GRADLE:-$TOOLS/gradle-8.13/bin/gradle}"
NDK="${ANDROID_NDK_HOME:-$ANDROID_HOME/ndk/29.0.14206865}"
TC="$NDK/toolchains/llvm/prebuilt/darwin-x86_64/bin"

die() { echo "build-android: $*" >&2; exit 1; }
step() { echo; echo "==> $*"; }

[ -x "$JAVA_HOME/bin/java" ] || die "JDK 17 not found at $JAVA_HOME (set ANDROID_TOOLS or JAVA_HOME_ANDROID)"
[ -d "$ANDROID_HOME/platforms" ] || die "Android SDK not found at $ANDROID_HOME (set ANDROID_HOME)"
[ -x "$GRADLE" ] || die "Gradle 8.13 not found at $GRADLE (set GRADLE)"

ANDROID_DIR="$ROOT/android"
ASSETS="$ANDROID_DIR/app/src/main/assets"
JNI="$ANDROID_DIR/app/src/main/jniLibs/arm64-v8a"
mkdir -p "$ASSETS" "$JNI"
echo "sdk.dir=$ANDROID_HOME" > "$ANDROID_DIR/local.properties"

# 1. UI bundle.
BUNDLE="$ROOT/app/dist/desktop/main.lynx.bundle"
if [ "${SKIP_UI:-0}" != "1" ]; then
  step "Building the UI bundle (npm run build)"
  command -v npm >/dev/null || die "npm not found"
  (cd "$ROOT/app" && npm run build) || die "UI build failed"
fi
[ -f "$BUNDLE" ] || die "UI bundle missing: $BUNDLE"
cp "$BUNDLE" "$ASSETS/main.lynx.bundle"

# 2. Backend for aarch64-linux-android.
BIN="$ROOT/backend/target/aarch64-linux-android/release/xmpp-core"
if [ "${SKIP_BACKEND:-0}" != "1" ]; then
  step "Building the backend (cargo, aarch64-linux-android)"
  command -v cargo >/dev/null || die "cargo not found"
  [ -x "$TC/aarch64-linux-android26-clang" ] || die "NDK clang not found under $TC"
  (cd "$ROOT/backend" && \
    ANDROID_NDK_HOME="$NDK" \
    CC_aarch64_linux_android="$TC/aarch64-linux-android26-clang" \
    CXX_aarch64_linux_android="$TC/aarch64-linux-android26-clang++" \
    AR_aarch64_linux_android="$TC/llvm-ar" \
    CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$TC/aarch64-linux-android26-clang" \
    cargo build --release --target aarch64-linux-android) || die "backend build failed"
fi
[ -f "$BIN" ] || die "backend binary missing: $BIN"
# Packaged as a "native library" so Android extracts it to nativeLibraryDir,
# the one place an app may exec from.
cp "$BIN" "$JNI/libxmppcore.so"
chmod 755 "$JNI/libxmppcore.so"

# 3. APK.
if [ "${RELEASE:-0}" = "1" ]; then
  # Signed release build. The key is a PKCS12 file outside the repository and
  # its password lives only in the macOS Keychain (see docs/ANDROID.md).
  export ARKTA_KEYSTORE="${ARKTA_KEYSTORE:-$HOME/.arkta-signing/arkta-release.p12}"
  [ -f "$ARKTA_KEYSTORE" ] || die "release key not found: $ARKTA_KEYSTORE"
  ARKTA_KEYSTORE_PASSWORD="$(security find-generic-password -s "Arkta Android release key" -a arkta-release -w)" \
    || die "release key password not found in the Keychain"
  export ARKTA_KEYSTORE_PASSWORD
  step "Building the signed release APK (gradle assembleRelease)"
  (cd "$ANDROID_DIR" && "$GRADLE" --console=plain assembleRelease) || die "gradle build failed"
  unset ARKTA_KEYSTORE_PASSWORD
  APK="$ANDROID_DIR/app/build/outputs/apk/release/app-release.apk"
  [ -f "$APK" ] || die "signed APK not produced"
  "$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)/apksigner" verify --print-certs "$APK" | grep -E "Signer #1 certificate (DN|SHA-256)" || die "APK signature check failed"
else
  step "Building the APK (gradle assembleDebug)"
  (cd "$ANDROID_DIR" && "$GRADLE" --console=plain assembleDebug) || die "gradle build failed"
  APK="$ANDROID_DIR/app/build/outputs/apk/debug/app-debug.apk"
  [ -f "$APK" ] || die "APK not produced"
fi
echo
echo "APK: $APK"
