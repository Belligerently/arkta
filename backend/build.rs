// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    // cpal can record what other apps play, with functions macOS only has since 14.2. Arkta
    // doesn't use that, but linked normally their absence would keep the backend from starting
    // at all on an older macOS.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-link-arg-bins=-Wl,-weak_framework,CoreAudio");
    }
}
