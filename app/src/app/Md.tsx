// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Draws message markdown (markdown.ts) as Lynx text, for both kinds of account. What a plain run
// of text holds (mentions, custom emoji) and what a link does come from the caller.

import { useEffect, useMemo, useState } from '@lynx-js/react';
import { highlight, type Paint } from './highlight';
import { inlinePlain, mayHaveMarkdown, parseInline, parseMd, type Block, type Inline } from './markdown';
import { IS_MOBILE, MONO } from './ui';
import { copyText } from './xmpp';

export interface MdCtx {
  /** Plain text, with mentions and emoji drawn. `size`: its size class inside a heading. */
  leaf: (text: string, size?: string) => any;
  /** The same as text only (under a spoiler). */
  plain: (text: string) => string;
  /** Open a link; `masked` when its text hides where it goes, which is asked first. */
  onLink: (url: string, masked: boolean) => void;
  /** A link to somewhere in the app: its name there, and how to go. */
  place?: (url: string) => { label: string; open: () => void } | null;
}

/** A spoiler: hidden until tapped. */
function Spoiler({ plain, children }: { plain: string; children: any }) {
  const [open, setOpen] = useState(false);
  return open ? (
    <text className="SbSpoiler SbSpoiler-open">{children}</text>
  ) : (
    <text className="SbSpoiler" accessibility-label="Spoiler, tap to show" bindtap={() => setOpen(true)}>
      {plain}
    </text>
  );
}

/** Inline markdown as nested text; plain runs go through `leaf` (mentions, emoji). */
function inlineNodes(kids: Inline[], ctx: MdCtx, k = '', size?: string): any[] {
  return kids.map((n, i) => {
    const key = `${k}${i}`;
    if (n.t === 'text') return ctx.leaf(n.text, size);
    if (n.t === 'code')
      return (
        <text key={key} className="SbCode" style={MONO}>
          {n.text}
        </text>
      );
    if (n.t === 'link') {
      const shown = inlinePlain(n.kids);
      const place = shown === n.url ? ctx.place?.(n.url) : null;
      if (place)
        return (
          <view key={key} className={`SbPill ${size ?? ''} ${IS_MOBILE ? '' : 'SbPill-desk'}`} bindtap={place.open}>
            <text className={`SbPillText ${size ?? ''}`} text-maxline="1">
              {place.label}
            </text>
          </view>
        );
      const masked = shown.trim().replace(/\/$/, '') !== n.url.replace(/\/$/, '');
      return (
        <text key={key} className="SbLink" bindtap={() => ctx.onLink(n.url, masked)}>
          {inlineNodes(n.kids, ctx, `${key}.`, size)}
        </text>
      );
    }
    if (n.t === 'spoiler')
      return (
        <Spoiler key={key} plain={ctx.plain(inlinePlain(n.kids))}>
          {inlineNodes(n.kids, ctx, `${key}.`, size)}
        </Spoiler>
      );
    return (
      <text key={key} className={`SbMd-${n.t}`}>
        {inlineNodes(n.kids, ctx, `${key}.`, size)}
      </text>
    );
  });
}

function CopyCode({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 1600);
    return () => clearTimeout(t);
  }, [done]);
  // The host copies at most 2,000 characters.
  if (text.length > 2000) return null;
  return (
    <text className="SbCodeCopy" bindtap={() => copyText(text).then(setDone)} accessibility-label="Copy this code">
      {done ? 'Copied' : 'Copy'}
    </text>
  );
}

const HL: Record<Paint, string> = { k: 'HlKey', s: 'HlStr', n: 'HlNum', c: 'HlCom', f: 'HlFn', a: 'HlAttr', '+': 'HlStr', '-': 'HlDel' };

/** Code in its language's colours. */
function Code({ text, lang }: { text: string; lang: string }) {
  const pieces = useMemo(() => highlight(text, lang), [text, lang]);
  if (pieces.length < 2) return <>{text}</>;
  return (
    <>
      {pieces.map((x, i) =>
        x.p ? (
          <text key={i} className={HL[x.p]}>
            {x.text}
          </text>
        ) : (
          x.text
        )
      )}
    </>
  );
}

function MdBlocks({ blocks, ctx, cls, tail }: { blocks: Block[]; ctx: MdCtx; cls: string; tail?: any }) {
  const last = blocks.length - 1;
  return (
    <>
      {blocks.map((b, i) => {
        if (b.t === 'p')
          return (
            <text key={i} className={cls}>
              {inlineNodes(b.kids, ctx)}
              {i === last && tail ? <>{'  '}{tail}</> : null}
            </text>
          );
        if (b.t === 'h') return <text key={i} className={`${cls} SbH SbH${b.level}`}>{inlineNodes(b.kids, ctx, '', `SbPill-h${b.level}`)}</text>;
        if (b.t === 'sub') return <text key={i} className={`${cls} SbSub`}>{inlineNodes(b.kids, ctx, '', 'SbPill-sub')}</text>;
        if (b.t === 'code')
          return (
            <view key={i} className="SbCodeBlock">
              <view className="SbCodeTop">
                <text className="SbCodeLang" style={MONO}>
                  {b.lang}
                </text>
                <CopyCode text={b.text} />
              </view>
              <text className="SbCodeBlockText" style={MONO}>
                <Code text={b.text} lang={b.lang} />
              </text>
            </view>
          );
        if (b.t === 'quote')
          return (
            <view key={i} className="SbQuote">
              <MdBlocks blocks={b.blocks} ctx={ctx} cls={cls} />
            </view>
          );
        return (
          <view key={i} className="SbList">
            {b.items.map((x, j) => (
              <view key={j} className="SbLi" style={{ paddingLeft: `${x.depth * 18}px` }}>
                <text className={`${cls} SbLiMark`}>{x.mark}</text>
                <text className={`${cls} SbLiText`}>{inlineNodes(x.kids, ctx)}</text>
              </view>
            ))}
          </view>
        );
      })}
      {tail && blocks[last]?.t !== 'p' ? <text className={cls}>{tail}</text> : null}
    </>
  );
}

/** A message's text. `tail` follows its last line (such as "edited"); `xmpp`: see parseMd. */
export function Markdown({ text, ctx, cls, tail, xmpp }: { text: string; ctx: MdCtx; cls: string; tail?: any; xmpp?: boolean }) {
  const blocks = useMemo(() => (mayHaveMarkdown(text) ? parseMd(text, xmpp) : null), [text, xmpp]);
  if (blocks && !blocks.length) return tail ? <text className={cls}>{tail}</text> : null;
  if (!blocks || (blocks.length === 1 && blocks[0].t === 'p'))
    return (
      <text className={cls}>
        {blocks ? inlineNodes((blocks[0] as { kids: Inline[] }).kids, ctx) : ctx.leaf(text)}
        {tail ? <>{'  '}{tail}</> : null}
      </text>
    );
  return (
    <view className="SbMd">
      <MdBlocks blocks={blocks} ctx={ctx} cls={cls} tail={tail} />
    </view>
  );
}

/** One line of text (a link preview's title) with its inline marks, to put inside a text. */
export function mdInline(text: string, ctx: MdCtx): any[] {
  const b = mayHaveMarkdown(text) ? parseMd(text) : [];
  return inlineNodes(b.length === 1 && b[0].t === 'p' ? b[0].kids : [{ t: 'text', text }], ctx);
}

/** Where a link really goes, without a "name@" in front that could pass for the address. */
export function linkHost(url: string): string {
  const at = url.replace(/^https?:\/\//i, '').split(/[/?#]/)[0];
  return at.slice(at.lastIndexOf('@') + 1);
}

/** Text that has only one line (a channel's topic in its header): inline marks only. */
export function MdLine({ text, ctx, cls }: { text: string; ctx: MdCtx; cls: string }) {
  const kids = useMemo(() => parseInline(text.replace(/\s*\n\s*/g, ' ')), [text]);
  return (
    <text className={cls} text-maxline="1">
      {inlineNodes(kids, ctx, '', 'SbPill-sub')}
    </text>
  );
}
