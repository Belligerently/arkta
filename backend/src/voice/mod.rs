// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! What calls share, whichever platform they are on: the sound ([`audio`], [`devices`]), the
//! ringing, and calls straight between two people ([`peer`]).

pub(crate) mod audio;
pub(crate) mod devices;
pub(crate) mod peer;

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use audio::{Choice, Sound, ToEngine, Tone};

/// Take the background noise out of your microphone (Settings).
pub(crate) static NOISE: AtomicBool = AtomicBool::new(true);
/// Small sounds when people come and go, and ringing (Settings).
pub(crate) static SOUNDS: AtomicBool = AtomicBool::new(true);

/// Nobody rings longer than this, whatever the UI forgets.
const RING_AT_MOST: Duration = Duration::from_secs(75);

struct Ringing {
    /// Tells a later ring from this one.
    n: u64,
    _sound: Sound,
}

static RING: Mutex<(u64, Option<Ringing>)> = Mutex::new((0, None));

/// Ring for a call (or play what a caller hears while waiting), or stop. The microphone stays off.
pub(crate) fn ring(tone: Option<Tone>, output: Option<String>) {
    let mut r = RING.lock().unwrap_or_else(|e| e.into_inner());
    r.1 = None;
    let Some(tone) = tone.filter(|_| SOUNDS.load(Ordering::Relaxed)) else { return };
    r.0 += 1;
    let n = r.0;
    // What the engine says while it rings interests nobody.
    let (tx, _) = tokio::sync::mpsc::unbounded_channel();
    let Some(sound) = Sound::start(devices::system, Choice { input: None, output }, true, false, tx) else { return };
    sound.send(ToEngine::Tone(tone));
    r.1 = Some(Ringing { n, _sound: sound });
    drop(r);
    tokio::spawn(async move {
        tokio::time::sleep(RING_AT_MOST).await;
        let mut r = RING.lock().unwrap_or_else(|e| e.into_inner());
        if r.1.as_ref().is_some_and(|r| r.n == n) {
            r.1 = None;
        }
    });
}
