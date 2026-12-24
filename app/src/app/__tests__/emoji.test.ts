// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { describe, expect, it } from '@rstest/core';
import { emojiGroups, emojiNamed, emojiQuery, emojiText, findEmoji, withEmoji } from '../emoji.js';
import { highlight, knownLang } from '../highlight.js';
import { emojiHints } from '../sbmodel.js';

describe('Standard emoji', () => {
  it('has every group, each emoji with a name', () => {
    const g = emojiGroups();
    expect(g.map((x) => x.label)).toEqual(['Smileys', 'People', 'Nature', 'Food', 'Activities', 'Places', 'Objects', 'Symbols', 'Flags']);
    expect(g.flatMap((x) => x.list).every((e) => !!e.emoji && !!e.names[0])).toBe(true);
  });
  it('knows names, and the ones Discord uses', () => {
    expect(emojiNamed('smile')).toBe('😄');
    expect(emojiNamed('+1')).toBe('👍');
    expect(emojiNamed('thumbsup')).toBe('👍');
    expect(emojiNamed('slight_smile')).toBe('🙂');
    expect(emojiNamed('constructor')).toBeUndefined();
  });
  it('turns :names: into emoji, but not times, code, links or unknown names', () => {
    expect(emojiText('hi :smile: :+1: :nope:')).toBe('hi 😄 👍 :nope:');
    expect(emojiText('`:smile:` https://x.test/:smile: 10:30:15 1:100:2 a:b:c <:smile:9>')).toBe('`:smile:` https://x.test/:smile: 10:30:15 1:100:2 a:b:c <:smile:9>');
    expect(emojiText('```\n:smile:\n```')).toBe('```\n:smile:\n```');
    expect(emojiText(':smile::heart:')).toBe('😄❤️');
    expect(emojiText('</play:123> <t:1700000000:R> :fire:')).toBe('</play:123> <t:1700000000:R> 🔥');
  });
  it('finds by name first, then by other words', () => {
    expect(findEmoji('fire', 3)[0].emoji).toBe('🔥');
    expect(findEmoji('thumb', 5).map((e) => e.emoji)).toContain('👍');
    expect(findEmoji('', 5)).toEqual([]);
    expect(findEmoji('zzzz', 5)).toEqual([]);
  });
  it('sees a name being typed, not times or faces', () => {
    expect(emojiQuery('ok :th')).toBe('th');
    expect(emojiQuery(':Smi')).toBe('smi');
    expect(emojiQuery('at 10:30')).toBeNull();
    expect(emojiQuery('at :30')).toBeNull();
    expect(emojiQuery('https://x')).toBeNull();
    expect(emojiQuery('hm :t')).toBeNull();
    expect(withEmoji('ok :th', '👍')).toBe('ok 👍 ');
  });
  it('offers this server\'s emoji first', () => {
    const g = (id: string, name: string, eid: string) => ({ id, name: 'g', emojis: [{ id: eid, name, animated: false }] }) as any;
    expect(emojiHints('fire', [g('1', 'fire', '10'), g('2', 'fire', '20')], '2')[0]).toEqual({ name: 'fire', id: '20' });
    expect(emojiHints('fire', [g('1', 'firefly', '10')], '1').map((h) => h.emoji ?? h.id).slice(0, 2)).toEqual(['🔥', '10']);
  });
});

describe('Code colours', () => {
  const show = (code: string, lang: string) => highlight(code, lang).map((x) => (x.p ? `${x.p}(${x.text})` : x.text)).join('');
  const langs = ['js', 'rust', 'py', 'c', 'kt', 'swift', 'go', 'rb', 'php', 'lua', 'sh', 'sql', 'json', 'css', 'html', 'diff'];
  it('never changes the code itself', () => {
    const odd = 'a "b\n\'c // d /* e\n# f -- g `h` 0x1F 1.5e3 <x y="z"> \\ é 😀 """';
    for (const l of langs) expect(highlight(odd, l).map((x) => x.text).join('')).toBe(odd);
  });
  it('colours keywords, strings, numbers, comments and calls', () => {
    expect(show('const a = f("x", 1); // no', 'ts')).toBe('k(const) a = f(f)(s("x"), n(1)); c(// no)');
    expect(show("fn a<'b>(x: &'b str) {}", 'rust')).toBe("k(fn) a<'b>(x: &'b str) {}");
    expect(show('def a(): # hi', 'py')).toBe('k(def) f(a)(): c(# hi)');
    expect(show('{"a": "b", "c": true}', 'json')).toBe('{a("a"): s("b"), a("c"): k(true)}');
    expect(show('SELECT * FROM t -- x', 'sql')).toBe('k(SELECT) * k(FROM) t c(-- x)');
    expect(show('<a href="x">hi</a>', 'html')).toBe('f(<a) a(href)=s("x")f(>)hif(</a>)');
    expect(show('+new\n-old\n same', 'diff')).toBe('+(+new\n)-(-old\n) same');
  });
  it('leaves unknown languages plain', () => {
    expect(knownLang('constructor')).toBe(false);
    expect(highlight('if x', 'brainfuck')).toEqual([{ text: 'if x' }]);
  });
});
