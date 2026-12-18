// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { expect, test } from '@rstest/core';
import { composerLines } from '../model.js';

test('composer lines count typed line breaks', () => {
  expect(composerLines('', 300)).toBe(1);
  expect(composerLines('hi', 300)).toBe(1);
  expect(composerLines('a\nb\nc', 300)).toBe(3);
});

test('composer lines count wrapping from the field width', () => {
  const long = 'the quick brown fox jumps over the lazy dog '.repeat(4);
  expect(composerLines(long, 200)).toBeGreaterThan(3);
  expect(composerLines(long, 2000)).toBe(1);
  // Unknown width (not laid out yet): only typed breaks.
  expect(composerLines(long, 0)).toBe(1);
});
