// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@rstest/core';

const root = path.resolve(process.cwd(), '..');
const read = (p: string) => readFileSync(path.join(root, p), 'utf8');

/** The host builds these itself, from a file the user picked. */
const HOST_ONLY = ['send_file', 'set_avatar'];

/** Every command the UI has a type for. */
function commands(): string[] {
  const src = read('app/src/app/xmpp.ts');
  const from = src.indexOf('export type Command =');
  const block = src.slice(from, src.indexOf(';\n\n', from));
  return [...new Set([...block.matchAll(/\{ type: '(\w+)'/g)].map((m) => m[1]))];
}

// A command missing from a host's list is dropped without a word: the button just does nothing.
test('both hosts let every command of the UI through', () => {
  const all = commands();
  expect(all.length).toBeGreaterThan(100);
  const lists = {
    desktop: read('app/src/main/desktop/main.ts').match(/ALLOWED = new Set\(\[([\s\S]*?)\]\)/)![1],
    android: read('android/app/src/main/java/chat/arkta/android/ArktaHost.kt').match(/ALLOWED: Set<String> = setOf\(([\s\S]*?)\n {8}\)/)![1],
  };
  for (const [host, list] of Object.entries(lists)) {
    const names = new Set([...list.matchAll(/^\s*['"](\w+)['"],/gm)].map((m) => m[1]));
    expect({ host, missing: all.filter((c) => !names.has(c) && !HOST_ONLY.includes(c)) }).toEqual({ host, missing: [] });
    // Picking files stays with the host.
    expect(HOST_ONLY.filter((c) => names.has(c))).toEqual([]);
  }
});
