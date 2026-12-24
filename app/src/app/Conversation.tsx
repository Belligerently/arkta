// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { steady } from './steady';
import { CallBtn } from './calls';
import { useEffect, useMemo, useRef, useState, type MainThreadRef } from '@lynx-js/react';
import { claimProps, type Claim, type GestureProps } from './gestures';
import { viewImage, viewerReady } from './viewer';
import { Avatar, heldTitle, Btn, Checkbox, Chip, Field, Icon, IconBtn, Spinner, ToolBtn, mo, useHover, usePalette, useAppended, useSlow, useStickToBottom, useWindow, useSettled, OPEN_MESSAGES, DragBar, isCompact, IS_MOBILE, isTouch, ActionSheet, type SheetAction } from './ui';
import { copyText, hue, openUrl, timeLabel, type ConnState, type Contact, type Show } from './xmpp';
import { canEdit, findReply, isImage, joinProblem, msgText, reactionList, refId, searchMsgs, timeline, toggleReaction, composerLines, type ChatHistory, type Msg, type Occupant, type Room } from './model';
import { emojiHints, sizeLabel, type EmojiHint } from './sbmodel';
import { emojiQuery, emojiText, withEmoji } from './emoji';
import { EmojiHints } from './EmojiHints';
import { Markdown, type MdCtx } from './Md';
import { OmemoBadge, type OmemoOwn } from './Omemo';
import type { OmemoChat } from './xmpp';

export interface ConvoProps {
  /** Phones: back to the list (shows a back button in the header). */
  onBack?: () => void;
  /** Phones: swipe a bubble to reply (the swipe itself is handled by the panel around this). */
  claim?: MainThreadRef<Claim>;
  replyHook?: { current: ((key: string) => void) | null };
  id: string;
  kind: 'dm' | 'room';
  title: string;
  /** Room: topic. DM: unused. */
  subtitle: string;
  /** DM: presence status text. */
  status?: string | null;
  show?: Show;
  avatar?: string | null;
  avatars: Record<string, string | null>;
  /** Display name for the sender of a DM message (bare JID → name). */
  nameOf: (jid: string) => string;
  myName: string;
  myAvatar?: string | null;
  messages: Msg[];
  room?: Room;
  conn: ConnState;
  defaultNick: string;
  membersOpen: boolean;
  onToggleMembers: () => void;
  /** 1:1 chats: call them, or show the call you're in with them. */
  onCall?: () => void;
  calling?: boolean;
  /** `reply`: the message this answers. */
  onSend: (body: string, reply?: Msg | null) => void;
  /** Correct your last message (XEP-0308). */
  onEdit: (m: Msg, body: string) => void;
  /** The design preview's flags ('' when live). */
  preview?: string;
  /** Phones: waiting off-screen to be swiped in from the list (it then has no entrance of its own). */
  standby?: boolean;
  /** You, as a reactor here (nick in rooms, bare JID in DMs). */
  me: string;
  /** Shared pictures by link. */
  media: Record<string, string | null>;
  /** Whether a message's picture may load without a click. */
  mediaAuto: (m: Msg, url: string) => boolean;
  onMedia: (url: string) => void;
  /** Your full set of reactions to a message (XEP-0444). */
  onReact: (m: Msg, emojis: string[]) => void;
  /** Delete one of your messages for everyone (asks first). */
  onRetract: (m: Msg) => void;
  /** Share a file (XEP-0363); shows the paperclip. */
  onAttach?: (draft: string) => void;
  /** A private conversation with a room occupant. */
  pm?: boolean;
  /** Every change in the box (DMs send typing notices from it). */
  onInput?: (v: string) => void;
  /** A link whose text hides where it goes: ask before opening it. */
  onAskLink: (url: string) => void;
  /** DM: they're typing. */
  typing?: boolean;
  /** Server history state; `canOlder`: an archive to page back in. */
  history?: ChatHistory;
  canOlder?: boolean;
  onOlder?: () => void;
  onJoin: (nick: string, password?: string, savePassword?: boolean) => void;
  /** Stop joining / leave, keeping the room in the list. */
  onLeave: () => void;
  onForget: () => void;
  onE2eeInfo: () => void;
  /** 1:1 chats: OMEMO state (the badge opens the encryption sheet through `onE2eeInfo`). */
  omemo?: OmemoChat;
  omemoOwn?: OmemoOwn;
}

/** Messages that arrive while the view is open animate in; history does not. */
const FRESH_MS = 4000;

function nickColor(nick: string, dark: boolean) {
  return dark ? `hsl(${hue(nick)}, 55%, 72%)` : `hsl(${hue(nick)}, 50%, 36%)`;
}

/** What a bubble needs to show its quote, files, reactions and hover tools. */
interface BubbleCtx {
  /** The quoted message's author and text, or null if it isn't loaded. */
  quote: (m: Msg) => { name: string; text: string; key: string | null } | null;
  canReply: (m: Msg) => boolean;
  canEdit: (m: Msg) => boolean;
  canReact: (m: Msg) => boolean;
  canRetract: (m: Msg) => boolean;
  onReply: (m: Msg) => void;
  onEdit: (m: Msg) => void;
  onReact: (m: Msg, emojis: string[]) => void;
  onRetract: (m: Msg) => void;
  onJump: (key: string) => void;
  /** How message text is drawn and its links opened. */
  md: MdCtx;
  flash: string | null;
  /** You, as a reactor here (nick in rooms, bare JID in DMs). */
  me: string;
  /** Shared pictures by link (see State.media). */
  media: Record<string, string | null>;
  /** Whether this message's picture loads without a click. */
  mediaAuto: (m: Msg, url: string) => boolean;
  onMedia: (url: string) => void;
  /** The bubble whose tools show without hover: phones (after a long press) and the design preview. */
  toolsFor?: string | null;
  /** Phones: long-press a bubble for its action sheet (`null` closes it). */
  onHold?: (key: string | null) => void;
  /** Phones: lets a swipe left on a bubble reply to it (see gestures.tsx). */
  claim?: MainThreadRef<Claim>;
  /** Phones: the bubble whose action sheet is open. */
  held?: string | null;
  pickFor?: string | null;
}

/** Quick reactions offered on hover. */
const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🎉', '👀', '✅'];

function hostLabel(url: string) {
  return url.replace(/^https:\/\//i, '').split(/[/?#]/)[0];
}

/** A shared picture: loads by itself from the conversation's own servers, otherwise on a click. */
function XImage({ url, name, auto, ctx }: { url: string; name: string; auto: boolean; ctx: BubbleCtx }) {
  const p = usePalette();
  const data = ctx.media[url];
  const missing = data === undefined;
  useEffect(() => {
    if (missing && auto) ctx.onMedia(url);
  }, [url, missing, auto]);
  if (missing && !auto) {
    return (
      <view className="SbFile SbFile-link XLoadImg" bindtap={() => ctx.onMedia(url)} accessibility-label={`Load picture from ${hostLabel(url)}`}>
        <Icon name="image" color={p.text2} size={14} />
        <text className="SbFileName L1" text-maxline="1">
          {name}
        </text>
        <text className="XLoadText">Load from {hostLabel(url)}</text>
      </view>
    );
  }
  return (
    <view className="SbMedia XMedia" bindtap={data && viewerReady() ? () => viewImage({ src: data, url, name }) : () => openUrl(url)}>
      {data ? (
        <image src={data} mode="aspectFill" className={`SbMediaImg ${mo('enter-fade')}`} />
      ) : data === '' ? (
        <view className="SbMediaNote">
          <Icon name="alert" color={p.text3} size={14} />
          <text className="SbMediaNoteText">{`${name}: no preview`}</text>
        </view>
      ) : (
        <view className="SbMediaNote">
          <Spinner size={12} />
        </view>
      )}
    </view>
  );
}

/** A shared file: a picture, or a row that opens the link. While uploading, its name and a spinner. */
function XFile({ m, ctx }: { m: Msg; ctx: BubbleCtx }) {
  const p = usePalette();
  const { hover, bind } = useHover();
  const a = m.attachment!;
  const name = a.name || hostLabel(a.url) || 'File';
  if (a.url && m.status !== 'failed' && isImage(a)) return <XImage url={a.url} name={name} auto={ctx.mediaAuto(m, a.url)} ctx={ctx} />;
  const live = !!a.url;
  return (
    <view {...bind} className={`SbFile ${live ? 'SbFile-link' : ''} ${hover && live ? 'SbFile-hover' : ''}`} bindtap={live ? () => openUrl(a.url) : undefined}>
      {m.status === 'pending' ? <Spinner size={11} /> : <Icon name="clip" color={p.text2} size={13} />}
      <text className="SbFileName L1" text-maxline="1">
        {name}
      </text>
      {a.size ? <text className="SbFileSize">{sizeLabel(a.size)}</text> : null}
      {m.status === 'pending' ? <text className="SbFileSize">uploading…</text> : null}
      {live ? <Icon name="download" color={hover ? p.text : p.text3} size={12} /> : null}
    </view>
  );
}

function Reacts({ m, ctx }: { m: Msg; ctx: BubbleCtx }) {
  const list = reactionList(m, ctx.me);
  if (!list.length) return null;
  const can = ctx.canReact(m);
  return (
    <view className="SbReacts">
      {list.map((r) => (
        <view
          key={r.emoji}
          className={`SbReact ${r.mine ? 'SbReact-me' : ''} ${mo('enter-badge')}`}
          accessibility-label={`${r.emoji} ${r.count}${r.mine ? ', yours' : ''}`}
          bindtap={() => can && ctx.onReact(m, toggleReaction(m, ctx.me, r.emoji))}
        >
          <text className="SbReactEmoji">{r.emoji}</text>
          <text className={`SbReactCount ${r.mine ? 'SbReactCount-me' : ''}`}>{r.count}</text>
        </view>
      ))}
    </view>
  );
}

/** How many things can be done with a message. */
const toolCount = (m: Msg, ctx: BubbleCtx) => [ctx.canReply(m), ctx.canReact(m), ctx.canEdit(m), ctx.canRetract(m)].filter(Boolean).length;

/** Phones: a long press here opens this message's menu. */
const holdOf = (m: Msg, ctx: BubbleCtx) => (isTouch() && !m.retracted && toolCount(m, ctx) > 0 ? () => ctx.onHold?.(m.key) : undefined);

function Bubble({ m, own, first, last, ctx }: { m: Msg; own: boolean; first: boolean; last: boolean; ctx: BubbleCtx }) {
  const p = usePalette();
  const hov = useHover();
  const [picking, setPicking] = useState(ctx.pickFor === m.key);
  const q = m.reply && !m.retracted ? ctx.quote(m) : null;
  const reply = ctx.canReply(m);
  const edit = ctx.canEdit(m);
  const react = ctx.canReact(m);
  const del = ctx.canRetract(m);
  const fresh = useRef(Date.now() - m.ts < FRESH_MS && !m.delayed).current;
  const slow = useSlow(m.status === 'pending');
  const side = own ? 'own' : 'in';
  const att = m.retracted ? null : m.attachment;
  // A file's link is its body: show the file, not the link.
  const text = m.retracted ? '' : att && m.body.trim() === att.url ? '' : m.body;
  const bubble = m.retracted || !!text || !!m.reply;
  // Grouped bubbles tuck in on the sender's side: tl tr br bl.
  const R = p.bubbleR;
  const r = p.bubbler;
  const px = (n: number) => `${n}px`;
  const corners = own
    ? { borderTopLeftRadius: px(R), borderTopRightRadius: px(first ? R : r), borderBottomRightRadius: px(last ? R : r), borderBottomLeftRadius: px(R) }
    : { borderTopLeftRadius: px(first ? R : r), borderTopRightRadius: px(R), borderBottomRightRadius: px(R), borderBottomLeftRadius: px(last ? R : r) };
  const tools = toolCount(m, ctx);
  const width = picking ? (QUICK.length + 1) * 30 + 14 : tools * 28 + 14;
  const showTools = (isTouch() ? !IS_MOBILE && ctx.toolsFor === m.key && !ctx.held : hov.hover || picking || ctx.toolsFor === m.key) && tools > 0 && !m.retracted;
  return (
    // The row is the message on a phone: a hold or a swipe beside the bubble counts too.
    <view id={`xm-${m.key}`} className={`XRow XRow-${side} ${isTouch() && ctx.held === m.key ? 'XRow-held' : ''}`} {...claimProps(ctx.claim, m.key, reply)} catchlongpress={holdOf(m, ctx)}>
      {ctx.claim && reply ? (
        <view className="SwipeReply">
          <Icon name="reply" color={p.text2} size={18} />
        </view>
      ) : null}
      <view className={`XBubbleWrap XBubbleWrap-${side}`} {...hov.bind}>
      {bubble ? (
        <view
          className={`Bubble Bubble-${side} ${slow ? 'Bubble-pending' : ''} ${m.status === 'failed' ? 'Bubble-failed' : ''} ${m.retracted ? 'XBubble-deleted' : ''} ${ctx.flash === m.key ? 'XBubble-flash' : ''} ${fresh ? mo(`enter-item-${side}`) : ''}`}
          style={corners}
        >
          {m.reply && !m.retracted ? (
            <view
              className={`XQuote XQuote-${side}`}
              accessibility-label={q ? `Reply to ${q.name}` : 'Reply to a message not loaded here'}
              catchtap={() => q?.key && ctx.onJump(q.key)}
            >
              <text className={`XQuoteName XQuoteName-${side} L1`} text-maxline="1">
                {q ? q.name : 'Reply'}
              </text>
              <text className={`XQuoteText XQuoteText-${side}`} text-maxline="2">
                {q ? q.text : 'to a message not loaded here'}
              </text>
            </view>
          ) : null}
          {m.missedCall ? (
            <view className="XMissed">
              <Icon name="call" color={p.danger} size={14} />
              <text className="XMissedText">Missed call</text>
            </view>
          ) : m.retracted ? (
            <text className={`XDeleted XDeleted-${side}`}>Message deleted</text>
          ) : text ? (
            <view className={`XMd-${side}`}>
              <Markdown
                xmpp
                text={text}
                cls={`BubbleText BubbleText-${side} ${m.e2ee === 'omemo_error' ? 'XUndecrypted' : ''}`}
                ctx={ctx.md}
                tail={
                  m.edited || m.e2ee === 'omemo_untrusted' ? (
                    <text>
                      {m.edited ? <text className={`XEdited XEdited-${side}`}>edited</text> : null}
                      {m.e2ee === 'omemo_untrusted' ? <text className={`XEdited XEdited-${side} XUntrusted`}>{`${m.edited ? '  ' : ''}· from a device you haven't trusted`}</text> : null}
                    </text>
                  ) : null
                }
              />
            </view>
          ) : null}
        </view>
      ) : null}
      {att ? (
        <view className={`XFileWrap ${ctx.flash === m.key ? 'XBubble-flash' : ''} ${fresh ? mo(`enter-item-${side}`) : ''}`}>
          <XFile m={m} ctx={ctx} />
        </view>
      ) : null}
      {!m.retracted ? <Reacts m={m} ctx={ctx} /> : null}
      {showTools ? (
        <view
          className={`XTools ${mo('enter-fade')}`}
          // Lynx needs a definite width for a box placed outside its parent: tools × 28 + pill padding/border + gap.
          // Phones: above the bubble (beside it would run off the screen).
          style={
            isCompact()
              ? { width: `${width}px`, top: '-36px', [own ? 'right' : 'left']: '0px' }
              : { width: `${width}px`, [own ? 'left' : 'right']: `-${width}px` }
          }
          catchtap={() => ctx.onHold?.(null)}
        >
          <view className="XToolsPill">
            {picking ? (
              <>
                {QUICK.map((e) => (
                  <ToolBtn
                    key={e}
                    emoji={e}
                    label={`React ${e}`}
                    onTap={() => {
                      const mine = m.reactions?.[ctx.me] ?? [];
                      if (!mine.includes(e)) ctx.onReact(m, [...mine, e].slice(-20));
                      setPicking(false);
                    }}
                  />
                ))}
                <ToolBtn icon="x" size={14} label="Close" onTap={() => setPicking(false)} />
              </>
            ) : (
              <>
                {react ? (
                  <ToolBtn icon="smile" label="React" onTap={() => setPicking(true)} />
                ) : null}
                {reply ? (
                  <ToolBtn icon="reply" label="Reply" onTap={() => ctx.onReply(m)} />
                ) : null}
                {edit ? (
                  <ToolBtn icon="pencil" size={14} label="Edit" onTap={() => ctx.onEdit(m)} />
                ) : null}
                {del ? (
                  <ToolBtn icon="trash" size={14} label="Delete for everyone" color={p.danger} onTap={() => ctx.onRetract(m)} />
                ) : null}
              </>
            )}
          </view>
        </view>
      ) : null}
      </view>
    </view>
  );
}

const Group = steady(GroupView, { bags: ['ctx'] });
function GroupView({
  sender,
  label,
  own,
  msgs,
  avatar,
  isRoom,
  ctx,
}: {
  sender: string;
  label: string;
  own: boolean;
  msgs: Msg[];
  avatar?: string | null;
  isRoom: boolean;
  ctx: BubbleCtx;
  /** What `ctx` answers about these messages, so a different answer draws them again. */
  sig: string;
}) {
  const p = usePalette();
  const last = msgs[msgs.length - 1];
  const state = own
    ? last.status === 'pending'
      ? 'sending'
      : last.status === 'failed'
        ? 'not delivered'
        : last.status === 'delivered'
          ? 'delivered'
          : last.delayed
            ? ''
            : 'sent'
    : '';
  return (
    <view className="Group">
      {!own ? (
        <view className="GroupAvatar">
          <Avatar id={sender} label={label} src={avatar} size={28} />
        </view>
      ) : null}
        {!own && isRoom ? (
          <text className="Sender" catchlongpress={holdOf(msgs[0], ctx)} style={{ color: nickColor(sender, p.dark) }}>
            {label}
          </text>
        ) : null}
        {msgs.map((m, i) => (
          <Bubble key={m.key} m={m} own={own} first={i === 0} last={i === msgs.length - 1} ctx={ctx} />
        ))}
        <view className={`Stamp ${own ? 'Stamp-own' : ''}`} catchlongpress={holdOf(last, ctx)}>
          {last.status === 'pending' ? <Spinner size={9} /> : null}
          <text className={`StampText ${last.status === 'failed' ? 'StampText-failed' : ''}`}>
            {timeLabel(last.ts)}
            {last.delayed && !last.aid ? ' · earlier' : ''}
            {state ? ` · ${state}` : ''}
          </text>
        </view>
    </view>
  );
}

export function ComposerBar({ icon, label, detail, onCancel }: { icon: 'reply' | 'pencil'; label: string; detail: string; onCancel: () => void }) {
  const p = usePalette();
  return (
    <view className={`SbComposerBar ${mo('enter-rise')}`}>
      <Icon name={icon} color={p.accent} size={13} />
      <text className="SbComposerBarLabel L1" text-maxline="1">
        {label}
      </text>
      <text className="SbComposerBarText L1" text-maxline="1">
        {detail}
      </text>
      <view className="SbComposerBarX" bindtap={onCancel}>
        <Icon name="x" color={p.text2} size={13} />
      </view>
    </view>
  );
}

export function Composer({
  enabled,
  placeholder,
  onSend,
  onInput,
  onAttach,
  above,
  prefill,
  plus,
  right,
  ready,
  held,
}: {
  /** A + button in place of the paperclip (what to add is chosen above the box). */
  plus?: { open: boolean; onTap: () => void };
  /** More buttons before Send, 30 px each. */
  right?: any[];
  /** There is something to send even without text (files). */
  ready?: boolean;
  /** Not yet (slow mode): Send does nothing and the text stays. */
  held?: boolean;
  enabled: boolean;
  placeholder: string;
  onSend: (b: string) => void;
  /** Called on every change (Spacebar sends typing notices from it). */
  onInput?: (v: string) => void;
  /** Shows a paperclip button. */
  onAttach?: (draft: string) => void;
  /** A bar above the box (replying to / editing). */
  above?: any;
  /** Put this text in the box whenever `key` changes (editing a message). */
  prefill?: { key: string; text: string } | null;
}) {
  const p = usePalette();
  const draft = useRef('');
  const [has, setHas] = useState(false);
  // Lynx's textarea doesn't size itself: grow with the lines, typed or wrapped, up to 6.
  // A hidden copy of the text, laid out at the field's width with the field's font, says how
  // many lines it takes. Until that copy has been measured, estimate from letter widths.
  const [rows, setRows] = useState(1);
  const [mirror, setMirror] = useState('');
  // The field's width as it reports it; failing that, worked out from the box around it
  // (border 2, padding 16 + 6, paperclip 34, send button 30).
  const [ownW, setOwnW] = useState(0);
  const [boxW, setBoxW] = useState(0);
  const fieldW = ownW || (boxW ? boxW - 2 - 16 - 6 - (onAttach || plus ? 34 : 0) - 30 * (1 + (right?.length ?? 0)) : 0);
  const measured = useRef(false);
  const fit = (v: string) => {
    setMirror(v);
    if (!measured.current) setRows(Math.min(6, composerLines(v, fieldW)));
  };
  const [focus, setFocus] = useState(false);
  const setBox = (value: string) => {
    lynx.createSelectorQuery().select('#composer').invoke({ method: 'setValue', params: { value } }).exec();
  };
  useEffect(() => {
    if (!prefill) return;
    draft.current = prefill.text;
    setHas(!!prefill.text.trim());
    fit(prefill.text);
    setBox(prefill.text);
    lynx.createSelectorQuery().select('#composer').invoke({ method: 'focus' }).exec();
  }, [prefill?.key]);
  const send = () => {
    const body = draft.current.trim();
    if ((!body && !ready) || !enabled || held) return;
    onSend(body);
    draft.current = '';
    setHas(false);
    setRows(1);
    setMirror('');
    setBox('');
  };
  const attach = () => {
    if (!enabled || !onAttach) return;
    const body = draft.current.trim();
    onAttach(body);
    draft.current = '';
    setHas(false);
    setRows(1);
    setMirror('');
    setBox('');
  };
  const live = (has || !!ready) && enabled && !held;
  // Multi-line: Enter sends, Shift+Enter starts a new line, pasted text keeps its lines.
  const shiftAt = useRef(0);
  const sentAt = useRef(0);
  const lastSent = useRef('');
  const sendOnce = () => {
    if (Date.now() - sentAt.current < 150) return;
    sentAt.current = Date.now();
    lastSent.current = draft.current.trim();
    send();
  };
  const setDraft = (v: string) => {
    draft.current = v;
    fit(v);
    setHas(!!v.trim());
    onInput?.(v);
  };
  const line = {
    bindinput: (e: any) => {
      const raw = String(e?.detail?.value ?? '');
      // The Enter that just sent can still echo back as "<sent text>\n" after the box was
      // cleared: drop it, or the sent text would come back as a draft.
      if (lastSent.current && Date.now() - sentAt.current < 500 && raw.trim() === lastSent.current) {
        setBox('');
        return;
      }
      const prev = draft.current;
      const typedNewline =
        e?.detail?.inputType !== 'paste' && raw.length === prev.length + 1 && (raw.match(/\n/g) ?? []).length > (prev.match(/\n/g) ?? []).length;
      // Phones: a line break that arrives as text (pasted, or a keyboard's own Enter) stays.
      if (typedNewline && !IS_MOBILE && Date.now() - shiftAt.current > 300) {
        // Enter on its own: drop the newline it typed and send.
        const at = Number(e?.detail?.selectionStart ?? raw.length);
        const clean = raw[at - 1] === '\n' ? raw.slice(0, at - 1) + raw.slice(at) : raw.replace(/\n$/, '');
        // Also take it out of the field (it stays there if nothing was sent).
        setBox(clean);
        setDraft(clean);
        sendOnce();
        return;
      }
      setDraft(raw);
    },
    // Phones show this as the keyboard's send key (there is no Enter key with confirm-type
    // "send"), so it sends there too; `confirm-enter` keeps the keyboard up afterwards.
    bindconfirm: () => {
      if (IS_MOBILE || Date.now() - shiftAt.current > 300) sendOnce();
    },
    // This host types a line break on Enter; the documented PC keydown says which key and
    // whether Shift was down. Enter sends here; the line break that follows is removed above.
    bindkeydown: (e: any) => {
      const key = e?.key ?? e?.detail?.key;
      if (key !== 'Enter' || IS_MOBILE) return;
      if (e?.shiftKey ?? e?.detail?.shiftKey) shiftAt.current = Date.now();
      else sendOnce();
    },
  };
  return (
    <view className="Composer">
      {above}
      <view
        className={`ComposerBox ${focus ? 'ComposerBox-focus' : ''} ${enabled ? '' : 'ComposerBox-off'}`}
        bindlayoutchange={(e: any) => {
          const w = Math.floor(Number(e?.detail?.width ?? 0) || 0);
          if (w > 0 && Math.abs(w - boxW) > 1) setBoxW(w);
        }}
      >
        {onAttach ? (
          <view className="AttachBtn" bindtap={attach}>
            <Icon name="clip" color={enabled ? p.text2 : p.text3} size={16} />
          </view>
        ) : null}
        {plus ? (
          <view className={`AttachBtn ${plus.open ? 'AttachBtn-on' : ''}`} bindtap={enabled ? plus.onTap : undefined} accessibility-element accessibility-label="Add files, a GIF or a poll" ignore-focus>
            <view className={`PlusTurn ${plus.open ? 'PlusTurn-on' : ''}`}>
              <Icon name="plus" color={enabled ? p.text2 : p.text3} size={17} />
            </view>
          </view>
        ) : null}
        <textarea
          id="composer"
          className="ComposerInput"
          placeholder={isCompact() && placeholder && placeholder.length > 30 ? `${placeholder.slice(0, 29).trimEnd()}…` : placeholder}
          confirm-type="send"
          confirm-enter={IS_MOBILE}
          maxlines={6}
          maxlength={MAX_MESSAGE}
          style={{ height: `${rows * 19}px` }}
          bindlayoutchange={(e: any) => {
            const w = Math.floor(Number(e?.detail?.width ?? 0) || 0);
            if (w > 0 && Math.abs(w - ownW) > 1) setOwnW(w);
          }}
          disabled={!enabled}
          {...line}
          bindfocus={() => setFocus(true)}
          bindblur={() => setFocus(false)}
        />
        {right}
        {/* `ignore-focus`: a tap here leaves the field focused, so a phone's keyboard stays up. */}
        <view className={`SendBtn ${live ? 'SendBtn-live' : ''}`} bindtap={send} ignore-focus>
          <Icon name="send" color={live ? p.onAccent : p.text3} size={14} stroke={2.2} />
        </view>
      </view>
      {fieldW > 0 ? (
        <view className="ComposerMeasure">
          <text
            className="ComposerMeasureText"
            // A hair narrower than the field, so a line breaks here no later than there.
            style={{ width: `${fieldW - 2}px` }}
            bindlayoutchange={(e: any) => {
              const h = Number(e?.detail?.height ?? 0) || 0;
              if (h <= 0) return;
              measured.current = true;
              setRows(Math.max(1, Math.min(6, Math.round(h / 19))));
            }}
          >
            {/* An empty last line (a typed line break) still takes a row. */}
            {mirror === '' || mirror.endsWith('\n') ? `${mirror}\u200b` : mirror}
          </text>
        </view>
      ) : null}
    </view>
  );
}

/** Longest message the composer takes (Lynx's textarea stops at 140 characters by default). */
const MAX_MESSAGE = 4000;

function JoinBar({
  room,
  conn,
  defaultNick,
  onJoin,
  onLeave,
  onForget,
}: {
  room?: Room;
  conn: ConnState;
  defaultNick: string;
  onJoin: (nick: string, pw?: string, save?: boolean) => void;
  onLeave: () => void;
  onForget: () => void;
}) {
  const p = usePalette();
  const nick = room?.nick || defaultNick;
  const problem = joinProblem(room, nick);
  const form = useRef({ nick: problem?.fix === 'nick' ? `${nick}_` : nick, password: '' });
  const offline = conn !== 'online';
  const [savePw, setSavePw] = useState(false);

  if (room?.status === 'joining') {
    return (
      <view className={`JoinBar ${mo('enter-fade')}`}>
        <Spinner size={13} />
        <text className="JoinText JoinText-quiet">Joining as {nick}…</text>
        <view className="FootGap" />
        <Btn label="Cancel" kind="plain" onTap={onLeave} />
      </view>
    );
  }

  const join = () => onJoin(form.current.nick.trim() || nick, form.current.password || room?.password || undefined, savePw && !!form.current.password);

  return (
    <view className={`JoinPanel ${mo('enter-rise')} ${problem ? 'JoinPanel-error' : ''}`}>
      <view className="JoinRow">
        <Icon name={problem ? 'alert' : 'door'} color={problem ? p.danger : p.text2} size={15} />
        <text className="JoinText">{problem ? problem.text : `You are not in this room. Join as ${nick} to read and send messages.`}</text>
      </view>
      <view className="JoinActions">
        {problem?.fix === 'nick' ? (
          <view className="JoinField">
            <Field icon="user" placeholder="Nickname" defaultValue={form.current.nick} autoFocus onInput={(v) => (form.current.nick = v)} onConfirm={join} />
          </view>
        ) : null}
        {problem?.fix === 'password' ? (
          <view className="JoinField">
            <Field icon="key" type="password" placeholder="Room password" autoFocus onInput={(v) => (form.current.password = v)} onConfirm={join} />
            <Checkbox on={savePw} onChange={setSavePw} label="Save the room password on this device" />
          </view>
        ) : null}
        {problem?.fix === 'forget' ? (
          <Btn label="Remove from list" kind="secondary" disabled={offline} onTap={onForget} />
        ) : (
          <>
            <Btn label="Remove from list" kind="secondary" disabled={offline} onTap={onForget} />
            <view className="FootGap" />
            <Btn label={problem ? (problem.fix === 'retry' ? 'Try again' : 'Join') : 'Join room'} disabled={offline} onTap={join} />
          </>
        )}
      </view>
    </view>
  );
}

/** What you may do to an occupant (XEP-0045 roles and affiliations). */
export type ModAction = 'kick' | 'ban' | 'mute' | 'unmute';

const MemberRow = steady(MemberRowView);
function MemberRowView({
  o,
  avatar,
  open,
  onTap,
  actions,
}: {
  o: Occupant;
  avatar?: string | null;
  open: boolean;
  onTap: () => void;
  /** Shown under the row while it's open. */
  actions: { label: string; danger?: boolean; run: () => void }[];
}) {
  const { hover, bind } = useHover();
  const tag = o.isSelf ? 'you' : o.affiliation === 'owner' ? 'owner' : o.affiliation === 'admin' ? 'admin' : o.role === 'visitor' ? 'muted' : null;
  return (
    <view className="XMemberWrap">
      <view {...bind} className={`Member ${hover || open ? 'Member-hover' : ''}`} bindtap={actions.length ? onTap : undefined}>
        <Avatar id={o.nick} label={o.nick} src={avatar} size={22} />
        <text className="MemberNick L1" text-maxline="1">
          {o.nick}
        </text>
        {tag ? <text className="MemberTag">{tag}</text> : null}
      </view>
      {open && actions.length ? (
        <view className={`XMemberActs ${mo('enter-rise')}`}>
          {actions.map((a) => (
            <text key={a.label} className={`XMemberAct ${a.danger ? 'XMemberAct-danger' : ''}`} bindtap={a.run}>
              {a.label}
            </text>
          ))}
        </view>
      ) : null}
    </view>
  );
}

export const Members = steady(MembersView);
function MembersView({
  id,
  room,
  avatars,
  className,
  offline,
  onLeave,
  onForget,
  onMessage,
  onModerate,
  onInvite,
  onSubject,
  initialOpen,
  onClose,
  gesture,
}: {
  /** Phones: close the panel (shows a back button). */
  onClose?: () => void;
  /** Phones: swipe right to close (see gestures.tsx). */
  gesture?: GestureProps;
  id: string;
  room: Room;
  avatars: Record<string, string | null>;
  className?: string;
  offline?: boolean;
  onLeave: () => void;
  onForget: () => void;
  /** Open a private conversation with an occupant. */
  onMessage?: (nick: string) => void;
  onModerate?: (nick: string, action: ModAction) => void;
  onInvite?: (jid: string) => void;
  onSubject?: (subject: string) => void;
  /** Design preview: a member's actions showing. */
  initialOpen?: string | null;
}) {
  const all = Object.values(room.occupants).sort((a, b) => a.nick.localeCompare(b.nick));
  const self = all.find((o) => o.isSelf);
  const joined = room.status === 'joined' && !offline;
  const isMod = joined && self?.role === 'moderator';
  const isAdmin = joined && (self?.affiliation === 'admin' || self?.affiliation === 'owner');
  const [openNick, setOpenNick] = useState<string | null>(initialOpen ?? null);
  const invite = useRef('');
  const [inviteKey, setInviteKey] = useState(0);
  const topic = useRef(room.subject ?? '');
  const actionsFor = (o: Occupant) => {
    if (o.isSelf || !joined) return [];
    const out: { label: string; danger?: boolean; run: () => void }[] = [];
    if (onMessage) out.push({ label: 'Message privately', run: () => onMessage(o.nick) });
    if (isMod && onModerate && o.affiliation !== 'owner' && o.affiliation !== 'admin') {
      out.push(o.role === 'visitor' ? { label: 'Let speak', run: () => onModerate(o.nick, 'unmute') } : { label: 'Mute', run: () => onModerate(o.nick, 'mute') });
      out.push({ label: 'Remove', danger: true, run: () => onModerate(o.nick, 'kick') });
      // A ban needs their real address, which only some rooms show.
      if (isAdmin && o.jid) out.push({ label: 'Ban', danger: true, run: () => onModerate(o.nick, 'ban') });
    }
    return out;
  };
  const sendInvite = () => {
    const j = invite.current.trim();
    if (!j || !onInvite) return;
    onInvite(j);
    invite.current = '';
    setInviteKey((k) => k + 1);
  };
  const sections: [string, Occupant[]][] = [
    ['Moderators', all.filter((o) => o.role === 'moderator')],
    ['Participants', all.filter((o) => o.role === 'participant')],
    ['Visitors', all.filter((o) => o.role === 'visitor')],
  ];
  const info = room.info;
  const chips: { label: string; tone?: 'warn' }[] = [];
  if (info?.members_only) chips.push({ label: 'Members only' });
  if (info?.password_protected) chips.push({ label: 'Password' });
  if (info?.moderated) chips.push({ label: 'Moderated' });
  if (info?.public) chips.push({ label: 'Listed' });
  if (info?.nonanonymous) chips.push({ label: 'Addresses visible to all', tone: 'warn' });
  return (
    <view {...gesture} className={`Members ${className ?? ''}`}>
      <view className="PanelTop">
        <DragBar className="DragFill" />
        {onClose ? <IconBtn icon="back" onTap={onClose} size={36} title="Back" /> : null}
        <text className="PanelTitle">Details</text>
      </view>
      <scroll-view className="MembersScroll SwipeScroll" scroll-orientation="vertical">
        <view className="About">
          <text className="AboutAddr" text-maxline="2" word-break="break-all">
            {id}
          </text>
          {info?.description ? <text className="AboutDesc">{info.description}</text> : null}
          {room.subject ? (
            <view className="AboutBlock">
              <text className="PanelLabel">TOPIC</text>
              <text className="AboutDesc">{room.subject}</text>
            </view>
          ) : null}
          {chips.length ? (
            <view className="Chips">
              {chips.map((c) => (
                <Chip key={c.label} label={c.label} tone={c.tone} />
              ))}
            </view>
          ) : null}
        </view>
        {joined && (onInvite || (isMod && onSubject)) ? (
          <view className="About">
            {onInvite ? (
              <>
                <text className="PanelLabel">INVITE SOMEONE</text>
                <view className="XPanelRow">
                  <view className="XPanelField">
                    <Field key={`inv-${inviteKey}`} icon="userPlus" placeholder="name@server.org" onInput={(v) => (invite.current = v)} onConfirm={sendInvite} />
                  </view>
                  <Btn label="Invite" kind="secondary" onTap={sendInvite} />
                </view>
              </>
            ) : null}
            {isMod && onSubject ? (
              <>
                <text className="PanelLabel XPanelGap">TOPIC</text>
                <view className="XPanelRow">
                  <view className="XPanelField">
                    <Field placeholder="Set the room's topic" defaultValue={room.subject ?? ''} onInput={(v) => (topic.current = v)} onConfirm={() => onSubject(topic.current)} />
                  </view>
                  <Btn label="Set" kind="secondary" onTap={() => onSubject(topic.current)} />
                </view>
              </>
            ) : null}
          </view>
        ) : null}
        {room.status === 'joined' ? (
          <view className="MembersHead">
            <text className="PanelLabel">MEMBERS</text>
            <text className="PanelCount">{all.length}</text>
          </view>
        ) : (
          <view className="MembersHead">
            <text className="PanelLabel">{room.status === 'joining' ? 'JOINING…' : 'NOT JOINED'}</text>
          </view>
        )}
        {sections
          .filter(([, l]) => l.length > 0)
          .map(([label, list]) => (
            <view key={label} className="MemberSection">
              <text className="MemberSectionLabel">{label}</text>
              {list.map((o) => (
                <MemberRow
                  key={o.nick}
                  o={o}
                  avatar={avatars[`${id}/${o.nick}`]}
                  open={openNick === o.nick}
                  onTap={() => setOpenNick((n) => (n === o.nick ? null : o.nick))}
                  actions={actionsFor(o)}
                />
              ))}
            </view>
          ))}
      </scroll-view>
      <view className="MembersFoot">
        {room.status === 'joined' || room.status === 'joining' ? (
          <>
            <Btn label={room.status === 'joined' ? 'Leave room' : 'Cancel joining'} kind="secondary" full disabled={offline} onTap={onLeave} />
            <view className="FootGap" />
            <Btn label="Leave and remove from list" kind="danger" full disabled={offline} onTap={onForget} />
          </>
        ) : (
          <Btn label="Remove from list" kind="danger" full disabled={offline} onTap={onForget} />
        )}
      </view>
    </view>
  );
}

/** What a roster subscription means, in words. */
export function contactState(c: Contact | undefined): string {
  if (!c) return 'Not in your contacts.';
  if (c.pending) return 'Contact request sent. Waiting for them to accept.';
  switch (c.subscription) {
    case 'both':
      return 'You see each other\u2019s status.';
    case 'to':
      return 'You see their status; they don\u2019t see yours.';
    case 'from':
      return 'They see your status; you don\u2019t see theirs.';
    default:
      return 'In your contacts. Neither of you sees the other\u2019s status.';
  }
}

/** DM details: who this is, and adding, renaming or removing the contact. */
export const ContactPanel = steady(ContactPanelView);
function ContactPanelView({
  id,
  name,
  contact,
  status,
  className,
  offline,
  onAdd,
  onRename,
  onRemove,
  pm,
  onClose,
  gesture,
}: {
  /** Phones: close the panel (shows a back button). */
  onClose?: () => void;
  /** Phones: swipe right to close (see gestures.tsx). */
  gesture?: GestureProps;
  id: string;
  name: string;
  /** A room occupant's private conversation: no contact to add. */
  pm?: boolean;
  contact?: Contact;
  status?: string | null;
  className?: string;
  offline?: boolean;
  onAdd: () => void;
  onRename: (name: string) => void;
  onRemove: () => void;
}) {
  const draft = useRef(contact?.name ?? '');
  const [dirty, setDirty] = useState(false);
  const save = () => {
    const n = draft.current.trim();
    if (!n || n === (contact?.name ?? '')) return;
    onRename(n);
    setDirty(false);
  };
  return (
    <view {...gesture} className={`Members ${className ?? ''}`}>
      <view className="PanelTop">
        <DragBar className="DragFill" />
        {onClose ? <IconBtn icon="back" onTap={onClose} size={36} title="Back" /> : null}
        <text className="PanelTitle">Details</text>
      </view>
      <scroll-view className="MembersScroll SwipeScroll" scroll-orientation="vertical">
        <view className="About">
          <text className="AboutAddr" text-maxline="2" word-break="break-all">
            {id}
          </text>
          {status ? <text className="AboutDesc">{status}</text> : null}
          <view className="AboutBlock">
            <text className="PanelLabel">{pm ? 'PRIVATE CONVERSATION' : 'CONTACT'}</text>
            <text className="AboutDesc">
              {pm
                ? `Through the room ${id.split('/')[0]}. They see your nickname there; the room passes the messages on and can read them.`
                : contactState(contact)}
            </text>
          </view>
        </view>
        {contact ? (
          <view className="About">
            <text className="PanelLabel">NAME IN YOUR CONTACTS</text>
            <view className="XRenameRow">
              <Field
                placeholder={name}
                defaultValue={contact.name ?? ''}
                onInput={(v) => {
                  draft.current = v;
                  setDirty(!!v.trim() && v.trim() !== (contact.name ?? ''));
                }}
                onConfirm={save}
              />
            </view>
            {dirty ? (
              <view className="XRenameSave">
                <Btn label="Save name" kind="secondary" disabled={offline} onTap={save} />
              </view>
            ) : null}
          </view>
        ) : null}
      </scroll-view>
      {pm ? null : (
        <view className="MembersFoot">
          {contact ? (
            <Btn label="Remove contact" kind="danger" full disabled={offline} onTap={onRemove} />
          ) : (
            <Btn label="Add to contacts" full disabled={offline} onTap={onAdd} />
          )}
        </view>
      )}
    </view>
  );
}

export const Conversation = steady(ConversationView);
function ConversationView(props: ConvoProps) {
  const p = usePalette();
  const { id, kind, title, subtitle, show, avatar, avatars, messages, room, conn } = props;
  const keys = useMemo(() => messages.map((m) => m.key), [messages]);
  const win = useWindow(keys);
  const settling = useSettled(messages.length > 0);
  const items = useMemo(() => timeline(win.start ? messages.slice(win.start) : messages), [messages, win.start]);
  const calm = useRef(!!props.standby).current;
  const isRoom = kind === 'room';
  const joined = !isRoom || room?.status === 'joined';
  const canSend = conn === 'online' && joined;

  // Stay at the bottom while reading there, through new messages and resizes.
  // Scrolling (or pulling) up to the top pages back in the archive, as the button does.
  const olderRef = useRef<() => void>(() => {});
  const stick = useStickToBottom('timeline', () => olderRef.current(), messages[win.start]?.key ?? '', messages[messages.length - 1]?.key ?? '');
  const hist = props.history;
  // Asked for by the reader (not the pages that load by themselves): drawn as soon as they're here.
  const wantOlder = useRef(false);
  const mayLoad = !props.standby && !!props.canOlder && !!props.onOlder && conn === 'online' && !!hist && !hist.loading && !hist.error;
  const older = () => {
    if (props.standby) return;
    if (win.start) {
      stick.holdPlace();
      win.more();
      return;
    }
    if (!mayLoad) return;
    wantOlder.current = true;
    props.onOlder?.();
  };
  useEffect(() => {
    if (!wantOlder.current || !win.start) return;
    wantOlder.current = false;
    stick.holdPlace();
    win.more();
  }, [messages.length]);
  olderRef.current = older;
  // Opening a chat shows about three pages (OPEN_MESSAGES, saved history included), then more on demand.
  const autoAt = useRef<Record<string, number>>({});
  useEffect(() => {
    if (!mayLoad || hist?.complete || messages.length >= OPEN_MESSAGES || autoAt.current[id] === messages.length) return;
    autoAt.current[id] = messages.length;
    props.onOlder?.();
  }, [id, messages.length, hist?.loading, hist?.complete, !!props.canOlder, conn, !!props.standby]);
  const last = messages[messages.length - 1];
  const appended = useAppended();
  useEffect(() => {
    const added = appended(id, messages.map((m) => m.key));
    if (!last) return;
    if (stick.pinned() || last.own) added ? stick.arrive() : stick.toBottom(true);
  }, [last?.key]);
  useEffect(() => stick.toBottom(false), [id]);

  // Replying to / correcting a message. Both clear when you change conversation.
  const pv = props.preview ?? '';
  const [replying, setReplying] = useState<Msg | null>(pv.includes('xreply') ? messages.filter((m) => !m.own).slice(-1)[0] ?? null : null);
  const [editing, setEditing] = useState<Msg | null>(pv.includes('xedit') ? [...messages].reverse().find((m) => m.own) ?? null : null);
  const [fill, setFill] = useState<{ key: string; text: string } | null>(editing ? { key: `e-${editing.key}`, text: editing.body } : null);
  const [flash, setFlash] = useState<string | null>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setReplying(null);
    if (editing) setFill({ key: `clear-${Date.now()}`, text: '' });
    setEditing(null);
  }, [id]);
  // A message you were correcting that is no longer your last can't be corrected.
  useEffect(() => {
    if (editing && !canEdit(messages, messages.find((m) => m.key === editing.key) ?? editing)) {
      setEditing(null);
      setFill({ key: `clear-${Date.now()}`, text: '' });
    }
  }, [messages]);

  const nameFor = (m: Msg) => (m.own ? 'You' : isRoom ? m.sender : props.nameOf(m.sender));
  const live = canSend;
  const settled = (m: Msg) => !m.retracted && m.status !== 'pending' && m.status !== 'failed';
  // Phones: the bubble whose tools a long press opened. A tap that arrives
  // right after the long press (the finger lifting) doesn't close them.
  const [held, setHeld] = useState<string | null>(null);
  const heldAt = useRef(0);
  function hold(key: string | null, now = false) {
    if (key) heldAt.current = Date.now();
    else if (!now && Date.now() - heldAt.current < 450) return;
    setHeld(key);
  }

  const ctx: BubbleCtx = {
    claim: props.claim,
    quote: (m) => {
      const t = findReply(messages, m.reply);
      return t ? { name: nameFor(t), text: msgText(t), key: t.key } : null;
    },
    canReply: (m) => live && settled(m) && !!(isRoom ? m.sid ?? m.id : m.id),
    canEdit: (m) => live && !m.retracted && !m.attachment && canEdit(messages, m),
    // Reactions and deletions point at the room's id in rooms (XEP-0359).
    canReact: (m) => live && settled(m) && !!refId(m, isRoom),
    canRetract: (m) => live && settled(m) && m.own && !!refId(m, isRoom),
    onReact: props.onReact,
    onRetract: props.onRetract,
    me: props.me,
    media: props.media,
    mediaAuto: props.mediaAuto,
    onMedia: props.onMedia,
    pickFor: pv.includes('xpick') ? [...messages].reverse().find((m) => !m.own && !m.retracted)?.key ?? null : null,
    onReply: (m) => {
      if (editing) setFill({ key: `clear-${Date.now()}`, text: '' });
      setEditing(null);
      setReplying(m);
      lynx.createSelectorQuery().select('#composer').invoke({ method: 'focus' }).exec();
    },
    onEdit: (m) => {
      setReplying(null);
      setEditing(m);
      setFill({ key: `e-${m.key}-${Date.now()}`, text: m.body });
    },
    onJump: (key) => {
      win.include(key);
      const go = () =>
        lynx
          .createSelectorQuery()
          .select(`#xm-${key}`)
          .invoke({ method: 'scrollIntoView', params: { scrollIntoViewOptions: { block: 'center', behavior: 'smooth' } } })
          .exec();
      // Not drawn yet: once it is.
      if (keys.indexOf(key) < win.start) setTimeout(go, 120);
      else go();
      setFlash(key);
      setTimeout(() => setFlash((f) => (f === key ? null : f)), 2200);
    },
    md: { leaf: (t) => t, plain: (t) => t, onLink: (url, masked) => (masked ? props.onAskLink(url) : openUrl(url)) },
    flash,
    onHold: hold,
    held: held ?? (pv.includes('hold') ? [...messages].reverse().find((m) => !m.own && !m.retracted && m.body)?.key ?? null : null),
    toolsFor: held ?? (pv.includes('xtools') ? [...messages].reverse().find((m) => m.own && !m.retracted)?.key ?? null : pv.includes('xpick') ? [...messages].reverse().find((m) => !m.own && !m.retracted)?.key ?? null : null),
  };
  const sigOf = (list: Msg[]) => {
    let out = live ? '1' : '0';
    for (const m of list) {
      if (m.own && ctx.canEdit(m)) out += `e${m.key}`;
      const q = m.reply ? ctx.quote(m) : null;
      if (q) out += `|${q.key}:${q.name}:${q.text}`;
    }
    return out;
  };
  // A swipe left on a bubble (seen by the panel around this conversation) replies to it.
  if (props.replyHook)
    props.replyHook.current = (key) => {
      const m = messages.find((x) => x.key === key);
      if (m && ctx.canReply(m)) ctx.onReply(m);
    };

  const heldMsg = ctx.held && isTouch() ? messages.find((m) => m.key === ctx.held && !m.retracted) ?? null : null;

  // Find in this conversation (the messages loaded here).
  const [searching, setSearching] = useState(pv.includes('xsearch'));
  const [query, setQuery] = useState(pv.includes('xsearch') ? 'lunch' : '');
  const hits = useMemo(() => searchMsgs(messages, query), [messages, query]);
  const [hit, setHit] = useState(-1);
  const go = (i: number) => {
    if (!hits.length) return;
    const n = (i + hits.length) % hits.length;
    setHit(n);
    ctx.onJump(hits[n]);
  };
  useEffect(() => {
    // A new search starts at the newest match.
    setHit(hits.length ? hits.length - 1 : -1);
    if (hits.length && query.trim()) ctx.onJump(hits[hits.length - 1]);
  }, [query]);
  const closeSearch = () => {
    setSearching(false);
    setQuery('');
  };
  const send = (raw: string) => {
    const body = emojiText(raw);
    setHintQ(null);
    if (editing) {
      if (body !== editing.body) props.onEdit(editing, body);
      setEditing(null);
      return;
    }
    props.onSend(body, replying);
    setReplying(null);
  };
  const cancelEdit = () => {
    setEditing(null);
    setFill({ key: `clear-${Date.now()}`, text: '' });
  };
  // Emoji offered while their name is typed.
  const draft = useRef('');
  const [hintQ, setHintQ] = useState<string | null>(pv.includes('xhint') ? 'heart' : null);
  const hints = useMemo(() => (hintQ === null ? [] : emojiHints(hintQ, [])), [hintQ]);
  const onDraft = (v: string) => {
    draft.current = v;
    setHintQ(emojiQuery(v));
    props.onInput?.(v);
  };
  const pickHint = (h: EmojiHint) => {
    const text = withEmoji(draft.current, h.emoji!);
    draft.current = text;
    setHintQ(null);
    setFill({ key: `h${Date.now()}`, text });
  };
  const bar = hints.length && hintQ ? (
    <EmojiHints q={hintQ} list={hints} onPick={pickHint} />
  ) : editing ? (
    <ComposerBar icon="pencil" label="Editing message" detail={editing.body} onCancel={cancelEdit} />
  ) : replying ? (
    <ComposerBar icon="reply" label={`Replying to ${nameFor(replying)}`} detail={replying.body} onCancel={() => setReplying(null)} />
  ) : null;

  const count = room ? Object.keys(room.occupants).length : 0;
  const h = props.history;
  // Paging back keeps your place: only jump to the bottom for new messages.
  const top =
    h?.loading && (!messages.length || wantOlder.current) ? (
      <view className="SbTopRow">
        <Spinner size={12} />
        <text className="SbTopText">Loading history…</text>
      </view>
    ) : h?.error && !win.start ? (
      <view className="SbTopRow">
        <text className="SbTopText">{h.error}</text>
      </view>
    ) : win.start || (props.canOlder && props.onOlder && conn === 'online') ? (
      <view className="SbTopRow">
        <Btn label="Load earlier messages" kind="secondary" onTap={older} />
      </view>
    ) : null;
  const sub = isRoom
    ? room?.status === 'joined'
      ? `${id} · ${count} ${count === 1 ? 'member' : 'members'}`
      : id
    : props.pm
      ? `Private, through ${id.split('/')[0]}`
      : props.status
        ? `${id} · ${props.status}`
        : id;

  return (
    <view className={`Convo ${calm ? '' : mo('enter-swap')}`}>
      <view className="Header">
        <DragBar className="DragFill DragFill-r260" />
        {props.onBack ? <IconBtn icon="back" onTap={props.onBack} size={36} title="Back" /> : null}
        <Avatar id={id} label={title} src={avatar} size={30} room={isRoom} show={show} ring={p.canvas} />
        <view className="HeaderInfo">
          <text className="HeaderTitle L1" text-maxline="1">
            {title}
          </text>
          <text className="HeaderSub L1" text-maxline="1">
            {sub}
          </text>
        </view>
        {!isRoom && !props.pm ? (
          <OmemoBadge chat={props.omemo} own={props.omemoOwn ?? null} onTap={props.onE2eeInfo} />
        ) : (
          <view className="Transport" bindtap={props.onE2eeInfo}>
            <Icon name="lockOpen" color={p.warn} size={12} />
            <text className="TransportText">{isCompact() ? 'No E2EE' : 'Not end-to-end encrypted'}</text>
          </view>
        )}
        {props.onCall ? <CallBtn on={!!props.calling} onTap={props.onCall} /> : null}
        <IconBtn icon="search" active={searching} onTap={() => (searching ? closeSearch() : setSearching(true))} title="Find in conversation" />
        <IconBtn icon="sidebarRight" active={props.membersOpen} onTap={props.onToggleMembers} title={isRoom ? 'Room details' : 'Contact details'} />
      </view>
      {searching ? (
        <view className={`XSearchBar ${mo('enter-rise')}`}>
          <view className="XSearchField">
            <Field id="xsearch" icon="search" placeholder="Find in this conversation" defaultValue={query} autoFocus quiet onInput={setQuery} onConfirm={() => go(hit - 1)} />
          </view>
          <text className="XSearchCount">{query.trim() ? (hits.length ? `${hit + 1} of ${hits.length}` : 'No matches') : ''}</text>
          <IconBtn icon="chevronUp" onTap={() => go(hit - 1)} title="Older match" />
          <IconBtn icon="chevronDown" onTap={() => go(hit + 1)} title="Newer match" />
          <IconBtn icon="x" onTap={closeSearch} title="Close search" />
        </view>
      ) : null}
      {isRoom && room?.status === 'joined' && subtitle ? (
        <view className="Topic">
          <text className="TopicLabel">TOPIC</text>
          <text className="TopicText L1" text-maxline="1">
            {subtitle}
          </text>
        </view>
      ) : null}

      <scroll-view id="timeline" className="Timeline SwipeScroll" scroll-orientation="vertical" upper-threshold={8} {...stick.view} bindtap={held ? () => hold(null) : undefined}>
        <view className="TimelineContent" style={settling} {...stick.content}>
        {top ? <view className="XHistTop">{top}</view> : null}
        {items.length === 0 && !h?.loading ? (
          <view className={`TimelineEmpty ${mo('enter-fade')}`}>
            <Avatar id={id} label={title} src={avatar} size={48} room={isRoom} />
            <text className="EmptyTitle">{title}</text>
            <text className="EmptyBody">
              {isRoom
                ? joined
                  ? 'No messages yet.'
                  : 'Messages appear here once you join.'
                : props.pm
                  ? `Messages to ${id} travel over TLS to your server. They are not end-to-end encrypted.`
                  : props.omemo?.enabled
                    ? `Messages to ${id} are end-to-end encrypted with OMEMO. Tap the lock above to compare fingerprints.`
                    : `Messages to ${id} travel over TLS to your server. They are end-to-end encrypted only when ${title}'s app supports OMEMO.`}
            </text>
          </view>
        ) : null}
        {items.map((it) =>
          it.t === 'day' ? (
            <view key={it.key} className="Day">
              <view className="DayPill">
                <text className="DayText">{it.label.toUpperCase()}</text>
              </view>
            </view>
          ) : (
            <Group
              key={it.key}
              sender={it.sender}
              own={it.own}
              isRoom={isRoom}
              label={it.own ? (isRoom ? room?.nick || props.myName : props.myName) : isRoom ? it.sender : props.nameOf(it.sender)}
              msgs={it.msgs}
              sig={sigOf(it.msgs)}
              avatar={it.own ? props.myAvatar : isRoom ? avatars[`${id}/${it.sender}`] : avatars[it.sender]}
              ctx={ctx}
            />
          )
        )}
        <view className="TimelinePad" />
        </view>
      </scroll-view>

      {!isRoom ? (
        <view className="SbTyping">
          {props.typing ? (
            <>
              <view className="SbTypingDots">
                <view className="SbTypingDot" />
                <view className="SbTypingDot SbTypingDot-2" />
                <view className="SbTypingDot SbTypingDot-3" />
              </view>
              <text className="SbTypingText L1" text-maxline="1">
                {`${title} is typing…`}
              </text>
            </>
          ) : null}
        </view>
      ) : null}
      {isRoom && !joined ? (
        <JoinBar
          key={`${room?.status}-${room?.errorCondition ?? ''}`}
          room={room}
          conn={conn}
          defaultNick={props.defaultNick}
          onJoin={props.onJoin}
          onLeave={props.onLeave}
          onForget={props.onForget}
        />
      ) : (
        <Composer
          enabled={canSend}
          placeholder={conn !== 'online' ? 'Offline. Reconnect from the account menu to send.' : editing ? 'Edit your message' : props.omemo?.enabled ? `Encrypted message to ${title}` : `Message ${title}`}
          onSend={send}
          onInput={onDraft}
          onAttach={props.onAttach && !editing ? props.onAttach : undefined}
          above={bar}
          prefill={fill}
        />
      )}
      <ActionSheet
        open={!!heldMsg}
        title={heldMsg ? heldTitle(heldMsg.own ? 'You' : heldMsg.sender, heldMsg.body) : undefined}
        reactions={heldMsg && ctx.canReact(heldMsg) ? QUICK.slice(0, 6) : undefined}
        onReact={(e) => heldMsg && ctx.onReact(heldMsg, toggleReaction(heldMsg, ctx.me, e))}
        actions={heldMsg ? xmppActions(heldMsg, ctx) : []}
        onClose={(chosen) => hold(null, chosen)}
      />
    </view>
  );
}

/** Phones: what the long-press sheet offers for a message (the desktop's hover tools, plus Copy). */
function xmppActions(m: Msg, ctx: BubbleCtx): SheetAction[] {
  const out: SheetAction[] = [];
  if (ctx.canReply(m)) out.push({ icon: 'reply', label: 'Reply', onTap: () => ctx.onReply(m) });
  if (ctx.canEdit(m)) out.push({ icon: 'pencil', label: 'Edit message', onTap: () => ctx.onEdit(m) });
  const text = m.retracted ? '' : m.attachment && m.body.trim() === m.attachment.url ? m.attachment.url : m.body;
  if (text) out.push({ icon: 'copy', label: m.attachment && text === m.attachment.url ? 'Copy link' : 'Copy text', onTap: () => void copyText(text) });
  if (ctx.canRetract(m)) out.push({ icon: 'trash', label: 'Delete for everyone', danger: true, onTap: () => ctx.onRetract(m) });
  return out;
}

