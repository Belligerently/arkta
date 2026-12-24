// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Tests only: counts what is allocated, to measure peaks.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

struct Counting;
static NOW: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

#[global_allocator]
static HEAP: Counting = Counting;

// SAFETY: passes everything on to the system's allocator unchanged.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        PEAK.fetch_max(NOW.fetch_add(l.size(), Relaxed) + l.size(), Relaxed);
        unsafe { System.alloc(l) }
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        NOW.fetch_sub(l.size(), Relaxed);
        unsafe { System.dealloc(p, l) }
    }
}

/// Starts measuring; give the result to `peak` and `now`.
pub fn mark() -> usize {
    let n = NOW.load(Relaxed);
    PEAK.store(n, Relaxed);
    n
}

const MB: f64 = 1e6;
pub fn peak(base: usize) -> f64 {
    PEAK.load(Relaxed).saturating_sub(base) as f64 / MB
}
pub fn now(base: usize) -> f64 {
    NOW.load(Relaxed).saturating_sub(base) as f64 / MB
}
