// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { expect, test } from '@rstest/core';
import { bare, initials, timeLabel } from '../xmpp.js';

test('bare strips resource and lowercases', () => {
  expect(bare('Alice@Example.org/laptop')).toBe('alice@example.org');
});

test('initials from name or local part', () => {
  expect(initials('bob@example.org')).toBe('BO');
  expect(initials('jane.doe@example.org')).toBe('JD');
  expect(initials('x@example.org', 'Ada Lovelace')).toBe('AL');
});

test('timeLabel is HH:MM', () => {
  expect(timeLabel(new Date(2026, 0, 1, 9, 5).getTime())).toBe('09:05');
});

// A lone half of a surrogate pair in any UI text makes Lynx's main thread reject
// the whole update (and every later update to those elements fails).
import { glyphs, initials as initialsOf } from '../xmpp.js';
const whole = (s: string) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

test('initials never split an emoji', () => {
  for (const name of ['🔥 Rory', '🔥🔥', 'Ana 😀', '😀', '𝓜𝓪𝓻𝓪 Lynx', '👩‍💻 dev']) {
    const i = initialsOf('x@y.example', name);
    expect(whole(i)).toBe(true);
  }
  expect(initialsOf('x@y.example', '🔥 Rory')).toBe('🔥R');
  expect(glyphs('😀abc', 2)).toBe('😀a');
});
