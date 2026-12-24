// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Spacebar (Discord-style) message markdown: parsed into blocks and inline spans here,
// drawn as Lynx text in Md.tsx (XMPP messages too). Mentions, channels, custom emoji and timestamps
// stay in the text leaves and are made readable there (sbmodel's readableParts).
//
// Blocks: ```code```, > quotes and >>> (the rest of the message), # ## ### headers,
// -# subtext, - * and 1. lists. Inline: **bold**, *italic* / _italic_, __underline__,
// ~~strike~~, ||spoiler||, `code`, [masked](https://links), <https://autolinks>, bare
// https:// links, and \escapes.

export type Inline =
  | { t: 'text'; text: string }
  | { t: 'b' | 'i' | 'u' | 's' | 'spoiler'; kids: Inline[] }
  | { t: 'code'; text: string }
  | { t: 'link'; url: string; kids: Inline[] };

export interface ListItem {
  /** Nesting (two spaces each), 0–3. */
  depth: number;
  /** "•", or the number as typed ("3."). */
  mark: string;
  kids: Inline[];
}

export type Block =
  | { t: 'p'; kids: Inline[] }
  | { t: 'h'; level: 1 | 2 | 3; kids: Inline[] }
  | { t: 'sub'; kids: Inline[] }
  | { t: 'code'; lang: string; text: string }
  | { t: 'quote'; blocks: Block[] }
  | { t: 'list'; items: ListItem[] };

const LIST = /^( *)([-*]|\d{1,9}\.) (.*)$/;

/** Whether the text could hold any markdown at all (most chat lines don't). */
export function mayHaveMarkdown(s: string): boolean {
  return /[*_~`|\\[<>#]|https?:\/\/|^ *(?:[-*]|\d{1,9}\.) |^-# /m.test(s);
}

/** `xmpp`: one marker counts too, as other XMPP apps write it (XEP-0393): *bold*, _italic_, ~strike~. */
export function parseMd(src: string, xmpp = false): Block[] {
  const out: Block[] = [];
  // Code blocks first: they can start or end mid-line, and nothing inside them is markdown.
  const fence = /```(?:([A-Za-z0-9_+#.-]{1,20})\n)?([\s\S]*?)```/g;
  let at = 0;
  for (let m = fence.exec(src); m; m = fence.exec(src)) {
    if (!m[1] && !m[2].trim()) continue;
    out.push(...parseLines(trimNewlines(src.slice(at, m.index)), false, xmpp));
    let text = m[2];
    if (text.startsWith('\n')) text = text.slice(1);
    if (text.endsWith('\n')) text = text.slice(0, -1);
    out.push({ t: 'code', lang: (m[1] ?? '').toLowerCase(), text });
    at = m.index + m[0].length;
  }
  out.push(...parseLines(trimNewlines(src.slice(at)), false, xmpp));
  return out;
}

function trimNewlines(s: string): string {
  return s.replace(/^\n+/, '').replace(/\n+$/, '');
}

function parseLines(text: string, inQuote: boolean, xmpp: boolean): Block[] {
  const out: Block[] = [];
  if (!text) return out;
  const lines = text.split('\n');
  let para: string[] = [];
  const flush = () => {
    while (para.length && !para[para.length - 1].trim()) para.pop();
    while (para.length && !para[0].trim()) para.shift();
    if (para.length) out.push({ t: 'p', kids: parseInline(para.join('\n'), xmpp) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!inQuote && (l.startsWith('>>> ') || l === '>>>')) {
      flush();
      out.push({ t: 'quote', blocks: parseLines([l.slice(4), ...lines.slice(i + 1)].join('\n'), true, xmpp) });
      return out;
    }
    if (!inQuote && (l.startsWith('> ') || l === '>')) {
      flush();
      const q: string[] = [];
      while (i < lines.length && (lines[i].startsWith('> ') || lines[i] === '>')) q.push(lines[i++].slice(2));
      i--;
      out.push({ t: 'quote', blocks: parseLines(q.join('\n'), true, xmpp) });
      continue;
    }
    let m = /^(#{1,3}) +(\S.*)$/.exec(l);
    if (m) {
      flush();
      out.push({ t: 'h', level: m[1].length as 1 | 2 | 3, kids: parseInline(m[2].trim(), xmpp) });
      continue;
    }
    m = /^-# +(\S.*)$/.exec(l);
    if (m) {
      flush();
      out.push({ t: 'sub', kids: parseInline(m[1], xmpp) });
      continue;
    }
    if (LIST.test(l)) {
      flush();
      const items: ListItem[] = [];
      for (let x = LIST.exec(lines[i]); x && i < lines.length; x = LIST.exec(lines[++i] ?? '')) {
        items.push({ depth: Math.min(3, Math.floor(x[1].length / 2)), mark: x[2] === '-' || x[2] === '*' ? '•' : x[2], kids: parseInline(x[3], xmpp) });
      }
      i--;
      out.push({ t: 'list', items });
      continue;
    }
    para.push(l);
  }
  flush();
  return out;
}

/** Where a closing delimiter is: not escaped, not the start of a longer run, content not empty. */
function closer(s: string, from: number, d: string, ok: (p: number) => boolean = () => true): number {
  for (let p = s.indexOf(d, from); p !== -1; p = s.indexOf(d, p + 1)) {
    if (p === from || s[p - 1] === '\\') continue;
    if (s[p + d.length] === d[0]) continue;
    if (ok(p)) return p;
  }
  return -1;
}

// Letters and digits (Lynx's engine has no \p{…} classes): ASCII, Latin, Greek, Cyrillic, CJK.
const WORD = /[A-Za-z0-9_\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/;
/** Characters a bare link doesn't end with (they're usually the sentence's). */
const TRAILING = /[.,:;!?"'*_~|>]$/;

export function parseInline(s: string, xmpp = false): Inline[] {
  const out: Inline[] = [];
  let buf = '';
  const push = (n: Inline) => {
    if (buf) out.push({ t: 'text', text: buf });
    buf = '';
    out.push(n);
  };
  const wrap = (i: number, d: string, t: 'b' | 'i' | 'u' | 's' | 'spoiler', ok?: (p: number) => boolean): number => {
    const p = closer(s, i + d.length, d, ok);
    if (p < 0) return -1;
    push({ t, kids: parseInline(s.slice(i + d.length, p), xmpp) });
    return p + d.length;
  };
  // XMPP's single markers hug the words they mark, and stay on one line.
  const single = (p: number) => (p === 0 || !WORD.test(s[p - 1])) && !/\s/.test(s[p + 1] ?? ' ');
  const singleEnd = (p: number) => !/\s/.test(s[p - 1]) && !WORD.test(s[p + 1] ?? '') && !s.slice(i + 1, p).includes('\n');
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    let next = -1;
    if (c === '\\' && i + 1 < s.length && /[!-/:-@[-`{-~]/.test(s[i + 1])) {
      buf += s[i + 1];
      i += 2;
      continue;
    }
    if (c === '`') {
      let run = 1;
      while (s[i + run] === '`') run++;
      const d = '`'.repeat(run);
      const p = s.indexOf(d, i + run);
      if (p > i + run) {
        const raw = s.slice(i + run, p);
        push({ t: 'code', text: run > 1 ? raw.trim() : raw });
        i = p + run;
      } else {
        buf += d;
        i += run;
      }
      continue;
    }
    if (c === '[') {
      const m = /^\[([^\[\]\n]{1,256}?)\]\(<?(https?:\/\/[^\s)>]+)>?(?: +(?:"[^"\n]*"|'[^'\n]*'))?\)/.exec(s.slice(i));
      if (m) {
        push({ t: 'link', url: m[2], kids: parseInline(m[1], xmpp) });
        i += m[0].length;
        continue;
      }
    }
    if (c === '<') {
      const m = /^<(https?:\/\/[^\s>]+)>/.exec(s.slice(i));
      if (m) {
        push({ t: 'link', url: m[1], kids: [{ t: 'text', text: m[1] }] });
        i += m[0].length;
        continue;
      }
    }
    if (c === 'h' && (i === 0 || !WORD.test(s[i - 1])) && (s.startsWith('https://', i) || s.startsWith('http://', i))) {
      let url = /^https?:\/\/[^\s<]+/.exec(s.slice(i))![0];
      // Leave off sentence punctuation, and a ")" that has no "(" in the link.
      for (;;) {
        if (TRAILING.test(url)) url = url.slice(0, -1);
        else if (url.endsWith(')') && (url.match(/\(/g) ?? []).length < (url.match(/\)/g) ?? []).length) url = url.slice(0, -1);
        else break;
      }
      if (/^https?:\/\/[^/\s]+/.test(url)) {
        push({ t: 'link', url, kids: [{ t: 'text', text: url }] });
        i += url.length;
        continue;
      }
    }
    if (c === '*') {
      if (s[i + 1] === '*') next = wrap(i, '**', 'b');
      if (next < 0 && s[i + 1] !== ' ' && s[i + 1] !== '*' && i + 1 < s.length)
        next = xmpp ? (single(i) ? wrap(i, '*', 'b', singleEnd) : -1) : wrap(i, '*', 'i', (p) => s[p - 1] !== ' ');
    } else if (c === '_') {
      if (s[i + 1] === '_') next = wrap(i, '__', 'u');
      if (next < 0 && (i === 0 || !WORD.test(s[i - 1])) && s[i + 1] !== '_') next = wrap(i, '_', 'i', (p) => !WORD.test(s[p + 1] ?? ''));
    } else if (c === '~' && s[i + 1] === '~') {
      next = wrap(i, '~~', 's');
    } else if (xmpp && c === '~' && single(i)) {
      next = wrap(i, '~', 's', singleEnd);
    } else if (c === '|' && s[i + 1] === '|') {
      next = wrap(i, '||', 'spoiler');
    }
    if (next >= 0) {
      i = next;
      continue;
    }
    buf += c;
    i++;
  }
  if (buf) out.push({ t: 'text', text: buf });
  return out;
}

/** The text only, for previews and notifications: spoilers hidden, links as their text. */
export function inlinePlain(kids: Inline[]): string {
  return kids
    .map((n) => {
      if (n.t === 'text' || n.t === 'code') return n.text;
      if (n.t === 'spoiler') return '(spoiler)';
      return inlinePlain(n.kids);
    })
    .join('');
}

export function mdPlain(src: string, xmpp = false): string {
  if (!mayHaveMarkdown(src)) return src;
  const flat = (blocks: Block[]): string[] =>
    blocks.flatMap((b) => {
      if (b.t === 'code') return [b.text];
      if (b.t === 'quote') return flat(b.blocks);
      if (b.t === 'list') return b.items.map((x) => `${x.mark} ${inlinePlain(x.kids)}`);
      return [inlinePlain(b.kids)];
    });
  return flat(parseMd(src, xmpp)).join('\n');
}
