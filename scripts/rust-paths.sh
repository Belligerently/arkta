# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 The Arkta contributors
# Sourced by the packaging scripts: keeps the folders of the computer that builds a release
# (its user name, too) out of the binaries, where panic messages would otherwise carry them.
# Needs $ROOT. The last match wins, so the most specific folders come last.
_cargo="${CARGO_HOME:-$HOME/.cargo}"
_sep=$'\x1f' # CARGO_ENCODED_RUSTFLAGS: paths may contain spaces
export CARGO_ENCODED_RUSTFLAGS="--remap-path-prefix=$HOME=/build${_sep}--remap-path-prefix=$_cargo=/cargo${_sep}--remap-path-prefix=$ROOT=/arkta"
# The same for the C and C++ in crates.
export CFLAGS="${CFLAGS:-} -ffile-prefix-map=$HOME=/build"
export CXXFLAGS="${CXXFLAGS:-} -ffile-prefix-map=$HOME=/build"
