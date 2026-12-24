// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { describe, expect, it } from '@rstest/core';
import { mayHaveMarkdown, mdPlain, parseInline, parseMd, type Inline } from '../markdown.js';

/** A compact picture of inline spans: **b** → b(…), text as is. */
const show = (kids: Inline[]): string =>
  kids
    .map((n) => {
      if (n.t === 'text') return n.text;
      if (n.t === 'code') return `code(${n.text})`;
      if (n.t === 'link') return `link(${n.url}|${show(n.kids)})`;
      return `${n.t}(${show(n.kids)})`;
    })
    .join('');
const md = (s: string) => show(parseInline(s));

describe('Inline markdown', () => {
  it('bold, italic, underline, strike, spoiler', () => {
    expect(md('a **b** c')).toBe('a b(b) c');
    expect(md('*i* and _j_')).toBe('i(i) and i(j)');
    expect(md('***both***')).toBe('b(i(both))');
    expect(md('__u__ ~~s~~ ||secret||')).toBe('u(u) s(s) spoiler(secret)');
    expect(md('__*mixed*__')).toBe('u(i(mixed))');
    expect(md('**bold with *italic* inside**')).toBe('b(bold with i(italic) inside)');
  });

  it('leaves lone or spaced markers, and underscores inside words, as text', () => {
    expect(md('2 * 3 * 4')).toBe('2 * 3 * 4');
    expect(md('snake_case_name')).toBe('snake_case_name');
    expect(md('**not closed')).toBe('**not closed');
    expect(md('a || b')).toBe('a || b');
    expect(md('****')).toBe('****');
  });

  it('code spans keep their text as is', () => {
    expect(md('use `**x**` here')).toBe('use code(**x**) here');
    expect(md('``a `b` c``')).toBe('code(a `b` c)');
    expect(md('a ` b')).toBe('a ` b');
  });

  it('escapes', () => {
    expect(md('\\*not italic\\*')).toBe('*not italic*');
    expect(md('\\_x\\_ and \\\\')).toBe('_x_ and \\');
  });

  it('links: masked, angle-bracketed and bare, without trailing punctuation', () => {
    expect(md('[the docs](https://docs.example/a)')).toBe('link(https://docs.example/a|the docs)');
    expect(md('[**bold** link](<https://x.example>)')).toBe('link(https://x.example|b(bold) link)');
    expect(md('see <https://x.example/p?q=1>')).toBe('see link(https://x.example/p?q=1|https://x.example/p?q=1)');
    expect(md('go to https://x.example/a.')).toBe('go to link(https://x.example/a|https://x.example/a).');
    expect(md('(https://en.wikipedia.org/wiki/Lynx_(cat))')).toBe('(link(https://en.wikipedia.org/wiki/Lynx_(cat)|https://en.wikipedia.org/wiki/Lynx_(cat)))');
    expect(md('**https://x.example**')).toBe('b(link(https://x.example|https://x.example))');
    expect(md('[x](javascript:alert(1))')).toBe('[x](javascript:alert(1))');
    expect(md('nothttps://x.example')).toBe('nothttps://x.example');
  });

  it('keeps mentions and emoji for the readable pass', () => {
    expect(md('**<@12>** <:lynx:800> <t:1700000000:R>')).toBe('b(<@12>) <:lynx:800> <t:1700000000:R>');
  });
});

describe('Block markdown', () => {
  it('code blocks with and without a language', () => {
    expect(parseMd('look:\n```js\nconst a = 1;\n```\ndone')).toEqual([
      { t: 'p', kids: [{ t: 'text', text: 'look:' }] },
      { t: 'code', lang: 'js', text: 'const a = 1;' },
      { t: 'p', kids: [{ t: 'text', text: 'done' }] },
    ]);
    expect(parseMd('```one line```')).toEqual([{ t: 'code', lang: '', text: 'one line' }]);
    expect(parseMd('```\n**not bold**\n```')).toEqual([{ t: 'code', lang: '', text: '**not bold**' }]);
  });

  it('quotes, headers, subtext and lists', () => {
    expect(parseMd('> quoted **x**\n> more\nafter').map((b) => b.t)).toEqual(['quote', 'p']);
    const q = parseMd('> a\n> b')[0];
    expect(q.t === 'quote' && q.blocks).toEqual([{ t: 'p', kids: [{ t: 'text', text: 'a\nb' }] }]);
    expect(parseMd('>>> all\nof this')).toEqual([{ t: 'quote', blocks: [{ t: 'p', kids: [{ t: 'text', text: 'all\nof this' }] }] }]);
    expect(parseMd('# Big\n## Mid\n### Small\n-# tiny')).toEqual([
      { t: 'h', level: 1, kids: [{ t: 'text', text: 'Big' }] },
      { t: 'h', level: 2, kids: [{ t: 'text', text: 'Mid' }] },
      { t: 'h', level: 3, kids: [{ t: 'text', text: 'Small' }] },
      { t: 'sub', kids: [{ t: 'text', text: 'tiny' }] },
    ]);
    expect(parseMd('- one\n  - nested\n* two\n1. first')).toEqual([
      {
        t: 'list',
        items: [
          { depth: 0, mark: '•', kids: [{ t: 'text', text: 'one' }] },
          { depth: 1, mark: '•', kids: [{ t: 'text', text: 'nested' }] },
          { depth: 0, mark: '•', kids: [{ t: 'text', text: 'two' }] },
          { depth: 0, mark: '1.', kids: [{ t: 'text', text: 'first' }] },
        ],
      },
    ]);
  });

  it('plain lines stay one paragraph with their line breaks; #hashtags are not headers', () => {
    expect(parseMd('line one\nline two')).toEqual([{ t: 'p', kids: [{ t: 'text', text: 'line one\nline two' }] }]);
    expect(parseMd('#general is quiet')).toEqual([{ t: 'p', kids: [{ t: 'text', text: '#general is quiet' }] }]);
    expect(parseMd('>not a quote')).toEqual([{ t: 'p', kids: [{ t: 'text', text: '>not a quote' }] }]);
  });

  it('plain text for previews hides spoilers and markers', () => {
    expect(mdPlain('**hi** ||the end|| [docs](https://x.example)')).toBe('hi (spoiler) docs');
    expect(mdPlain('> quoted\n- item')).toBe('quoted\n• item');
    expect(mdPlain('just text')).toBe('just text');
    expect(mayHaveMarkdown('just a normal sentence, ok?')).toBe(false);
  });
});

describe('XMPP markdown', () => {
  const x = (s: string) => show(parseInline(s, true));
  it('single markers as other XMPP apps write them, and the doubled ones', () => {
    expect(x('*bold* _italic_ ~gone~')).toBe('b(bold) i(italic) s(gone)');
    expect(x('**bold** __under__ ~~gone~~')).toBe('b(bold) u(under) s(gone)');
    expect(x('2*3*4 and a * b * c, ~/dir and ~/other')).toBe('2*3*4 and a * b * c, ~/dir and ~/other');
    expect(x('*one\ntwo*')).toBe('*one\ntwo*');
    expect(mdPlain('*hi* ||there||', true)).toBe('hi (spoiler)');
  });
  it('a masked link may have a title', () => {
    expect(md('[a](https://b.test "hover")')).toBe('link(https://b.test|a)');
  });
});
