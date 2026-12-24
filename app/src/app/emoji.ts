// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Standard emoji: by group for the picker, by `:name:` as typed, and by search.

import { EMOJI_DATA } from './emojidata';

export interface StdEmoji {
  emoji: string;
  /** The first is the one shown. */
  names: string[];
  /** Other words to find it by. */
  words: string[];
}

export interface EmojiGroup {
  label: string;
  list: StdEmoji[];
}

/** Names other chat apps use for emoji that this list calls something else. */
const ALSO: Record<string, string> = {
  slight_smile: 'slightly_smiling_face',
  slight_frown: 'slightly_frowning_face',
  upside_down: 'upside_down_face',
  rolling_eyes: 'roll_eyes',
  hugging: 'hugs',
  nerd: 'nerd_face',
  thinking_face: 'thinking',
  money_mouth: 'money_mouth_face',
  zipper_mouth: 'zipper_mouth_face',
  head_bandage: 'face_with_head_bandage',
  thermometer_face: 'face_with_thermometer',
  smiling_face_with_3_hearts: 'smiling_face_with_three_hearts',
  face_with_symbols_over_mouth: 'cursing_face',
  first_place: '1st_place_medal',
  second_place: '2nd_place_medal',
  third_place: '3rd_place_medal',
  medal: 'medal_sports',
  military_medal: 'medal_military',
  fingers_crossed: 'crossed_fingers',
  call_me: 'call_me_hand',
  vulcan: 'vulcan_salute',
  fox: 'fox_face',
  lion_face: 'lion',
  unicorn_face: 'unicorn',
  frame_photo: 'framed_picture',
  speech_left: 'left_speech_bubble',
  question_mark: 'question',
};

let groups: EmojiGroup[] | null = null;
let names: Map<string, string> | null = null;

export function emojiGroups(): EmojiGroup[] {
  groups ??= EMOJI_DATA.map(([label, entries]) => ({
    label,
    list: entries.split('|').map((x) => {
      const at = x.indexOf(' ');
      const [n, w] = x.slice(at + 1).split(';');
      return { emoji: x.slice(0, at), names: n.split(','), words: w ? w.split(',') : [] };
    }),
  }));
  return groups;
}

/** The emoji a name stands for ("smile", "+1"), or undefined. */
export function emojiNamed(name: string): string | undefined {
  if (!names) {
    names = new Map();
    for (const g of emojiGroups()) for (const e of g.list) for (const n of e.names) names.set(n, e.emoji);
    for (const [also, n] of Object.entries(ALSO)) if (!names.has(also) && names.has(n)) names.set(also, names.get(n)!);
  }
  return names.get(name.toLowerCase());
}

/** How well a name or word fits what was typed: lower is better, -1 not at all. */
export function emojiFit(name: string, q: string): number {
  const n = name.toLowerCase();
  if (n === q) return 0;
  if (n.startsWith(q)) return 1;
  if (n.includes(`_${q}`)) return 2;
  return q.length > 2 && n.includes(q) ? 4 : -1;
}

/** Standard emoji by name, best fits first; the list's own order (common ones early) breaks ties. */
export function findEmoji(query: string, limit: number): StdEmoji[] {
  const q = query.trim().toLowerCase().replace(/^:|:$/g, '').replace(/\s+/g, '_');
  if (!q) return [];
  const hits: { e: StdEmoji; fit: number }[] = [];
  const also = ALSO[q] ? emojiNamed(q) : undefined;
  for (const g of emojiGroups())
    for (const e of g.list) {
      let fit = e.emoji === also ? 0 : 9;
      for (const n of e.names) {
        const f = emojiFit(n, q);
        if (f >= 0 && f < fit) fit = f;
      }
      if (fit > 3)
        for (const w of e.words) {
          const f = emojiFit(w, q);
          if (f >= 0 && f < 4 && 3 < fit) fit = 3;
        }
      if (fit < 9) hits.push({ e, fit });
    }
  // Array sort is stable, so equals keep the list's order.
  return hits
    .sort((a, b) => a.fit - b.fit)
    .slice(0, limit)
    .map((h) => h.e);
}

/** What an emoji is being looked up by at the end of a draft (":thu" → "thu"), or null. */
export function emojiQuery(draft: string): string | null {
  const m = /(?:^|[^\w:/]):([A-Za-z0-9_+-]{2,32})$/.exec(draft);
  // ":30" is a time, ":-D" a face.
  return m && /[a-z+]/i.test(m[1]) && !/^-/.test(m[1]) ? m[1].toLowerCase() : null;
}

/** The draft with what was being looked up replaced by the emoji picked. */
export const withEmoji = (draft: string, insert: string) => draft.replace(/:[A-Za-z0-9_+-]{2,32}$/, `${insert} `);

/**
 * `:name:` → its emoji, leaving code, links and emoji already written as <:name:id> alone.
 * `own` finds a server's own emoji first. Short and number names ("a:b:c", "1:100:2") only count
 * when nothing is written right before them.
 */
export function emojiText(text: string, own?: (name: string) => string | undefined): string {
  if (!/:[\w+-]{1,64}:/.test(text)) return text;
  return text.replace(/```[\s\S]*?```|`[^`]*`|<a?:\w+:\d+>|<t:-?\d+(?::\w)?>|<\/[^>\n]+>|https?:\/\/\S+|:([\w+-]{1,64}):/g, (all: string, name: string | undefined, at: number) => {
    if (!name) return all;
    const mine = own?.(name);
    if (mine) return mine;
    if ((name.length < 3 || /^\d+$/.test(name)) && at > 0 && /\w/.test(text[at - 1])) return all;
    return emojiNamed(name) ?? all;
  });
}
