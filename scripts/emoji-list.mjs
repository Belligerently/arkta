// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Writes app/src/app/emojidata.ts from the `gemoji` npm package (MIT; its text is
// LICENSES/third-party/gemoji.txt). Only needed for a newer emoji list:
//     npm pack gemoji && tar xzf gemoji-*.tgz
//     node scripts/emoji-list.mjs package/index.js

import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { gemoji } = await import(pathToFileURL(resolve(process.argv[2])).href);
const LABELS = {
  'Smileys & Emotion': 'Smileys',
  'People & Body': 'People',
  'Animals & Nature': 'Nature',
  'Food & Drink': 'Food',
  Activities: 'Activities',
  'Travel & Places': 'Places',
  Objects: 'Objects',
  Symbols: 'Symbols',
  Flags: 'Flags',
};
const groups = new Map(Object.values(LABELS).map((l) => [l, []]));
for (const e of gemoji) {
  const words = [...e.names, ...e.tags.map((t) => t.replace(/\s+/g, '_')).filter((t) => !e.names.includes(t))];
  if (words.some((w) => /[|,;'\\]/.test(w)) || !groups.has(LABELS[e.category])) throw new Error(`Unexpected entry: ${e.emoji}`);
  groups.get(LABELS[e.category]).push(`${e.emoji} ${e.names.join(',')}${words.length > e.names.length ? `;${words.slice(e.names.length).join(',')}` : ''}`);
}
const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'app', 'src', 'app', 'emojidata.ts');
writeFileSync(
  out,
  `// SPDX-License-Identifier: MIT
// Emoji and their names from gemoji (https://github.com/wooorm/gemoji), copyright (c) 2014 Titus Wormer.
// Written by scripts/emoji-list.mjs; don't edit by hand.
// Each entry: the emoji, its names, then other words people look for it by. Read by emoji.ts.

export const EMOJI_DATA: [label: string, entries: string][] = [
${[...groups].map(([l, list]) => `  ['${l}', '${list.join('|')}'],`).join('\n')}
];
`
);
console.log(`${gemoji.length} emoji written`);
