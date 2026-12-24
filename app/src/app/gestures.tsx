// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Phone gestures, the way Discord's app has them: swipe between the list, the chat and the
// member list, swipe a message to reply, drag a sheet down to close it.
//
// The finger is followed on Lynx's main thread (`'main thread'` functions with
// `main-thread:bindtouch*`, moving elements with `setStyleProperty`), so a drag never waits on
// React. Only the outcome (go back, reply, close) crosses to the background thread, through
// `runOnBackground`. All of it is documented ReactLynx API.

import { createContext, runOnBackground, useContext, useMainThreadRef, type MainThreadRef } from '@lynx-js/react';
import type { MainThread } from '@lynx-js/types';

/** Put the keyboard away (the composer is the only text field a swipe leaves behind). */
export function hideKeyboard(field = 'composer') {
  lynx.createSelectorQuery().select(`#${field}`).invoke({ method: 'blur' }).exec();
}

/**
 * Phones: the chat's part of the status and navigation bar strips (App draws them). A swipe on
 * the chat moves them with it, so the bars show the chat over the chat and the list over the list.
 */
export type BarFills = { top: MainThreadRef<MainThread.Element | null>; bottom: MainThreadRef<MainThread.Element | null> };
export const BarFillsCtx = createContext<BarFills | null>(null);
/** Set just before a chat opened by a swipe (already on screen): its bar strips skip their entrance. */
export const barEnter = { skip: false };

/** A message row under the finger, set by its own touchstart (which runs before its container's). */
export type Claim = { el: MainThread.Element; key: string } | null;

/** How far (px) a message slides before letting go starts a reply. */
const REPLY_AT = 56;
/** Movement (px) before a touch counts as a drag in some direction. */
const SLOP = 10;
const EASE = 'cubic-bezier(0.2, 0, 0, 1)';
/**
 * The transition a swiped panel (and the bar strips) carry in their own style. A gesture ends by
 * starting a slide and then changing screens; the re-render then writes the panel's resting
 * position. On Android, a style write that drops the running transition cancels the slide where it
 * is (the chat jumped off-screen; a bar strip stayed stuck halfway). With this in the style too, the
 * write keeps the slide going to the same place.
 */
export const SLIDE = `transform 200ms ${EASE}`;

type DragState = {
  x0: number;
  y0: number;
  x: number;
  y: number;
  t: number;
  /** px/ms along the drag's axis, from the last two moves. */
  v: number;
  /** 0: undecided, 1: ours, 2: not ours (scrolling, or a direction nobody wants). */
  mode: number;
  /** +1 right / down, -1 left. */
  dir: number;
  d: number;
  row: Claim;
};

const fresh = (): DragState => ({ x0: 0, y0: 0, x: 0, y: 0, t: 0, v: 0, mode: 0, dir: 0, d: 0, row: null });

/** Props that put a main-thread touch handler set on an element. */
export type GestureProps = Record<string, unknown>;

/**
 * Horizontal swipes on a full-screen panel.
 *
 * - `onRight` / `onLeft`: what a swipe that way does. With `follows*`, the panel itself slides with
 *   the finger (and off-screen when the swipe counts), showing what is under it; without, it only
 *   gives a little as a hint, and the action brings its own animation.
 * - `claim` + `onReply`: a swipe left that starts on a message slides that message instead, and
 *   past `REPLY_AT` replies to it (Discord's swipe-to-reply).
 * - `catches`: stop these touches here, so a panel inside another swiping panel (the member list
 *   over the chat) doesn't move both.
 */
export function useSwipe(o: {
  on: boolean;
  width: number;
  onRight?: () => void;
  onLeft?: () => void;
  followsRight?: boolean;
  followsLeft?: boolean;
  claim?: MainThreadRef<Claim>;
  onReply?: (key: string) => void;
  catches?: boolean;
  /** The panel is the chat: the bar strips' chat part moves with it. */
  bars?: boolean;
  /**
   * A panel waiting off-screen to the right (`translateX(width)`): a swipe left pulls it in under
   * the finger instead of nudging this one, and `onLeft` runs once it has slid all the way in.
   */
  peek?: MainThreadRef<MainThread.Element | null>;
  /** True while something inside is being dragged: not a swipe. */
  held?: MainThreadRef<boolean>;
}): GestureProps {
  const self = useMainThreadRef<MainThread.Element | null>(null);
  const st = useMainThreadRef<DragState>(fresh());
  const fills = useContext(BarFillsCtx);
  if (!o.on) return {};
  const peek = o.peek;
  const topFill = o.bars ? fills?.top : undefined;
  const bottomFill = o.bars ? fills?.bottom : undefined;
  const { width, followsRight, followsLeft, claim, held } = o;
  const right = o.onRight;
  const left = o.onLeft;
  const reply = o.onReply;
  const hasRight = !!right;
  const hasLeft = !!left;
  const hasReply = !!reply;

  const scrolls = (on: boolean) => {
    'main thread';
    const el = self.current;
    if (!el) return;
    for (const s of el.querySelectorAll('.SwipeScroll')) s.setAttribute('enable-scroll', on);
  };
  const place = (el: MainThread.Element, x: number, ms: number) => {
    'main thread';
    el.setStyleProperties({
      transition: ms ? `transform ${ms}ms ${EASE}` : 'none',
      transform: `translateX(${x}px)`,
    });
  };
  const placeFills = (x: number, ms: number) => {
    'main thread';
    const t = topFill?.current;
    if (t) place(t, x, ms);
    const b = bottomFill?.current;
    if (b) place(b, x, ms);
  };
  // The panel, and the bar strips' chat part when the panel is the chat.
  const placeAll = (el: MainThread.Element, x: number, ms: number) => {
    'main thread';
    place(el, x, ms);
    placeFills(x, ms);
  };
  const start = (e: MainThread.TouchEvent) => {
    'main thread';
    const t = e.touches[0];
    if (!t) return;
    const s = st.current;
    s.x0 = s.x = t.pageX;
    s.y0 = s.y = t.pageY;
    s.t = Date.now();
    s.v = 0;
    s.mode = 0;
    s.dir = 0;
    s.d = 0;
    s.row = null;
  };
  const move = (e: MainThread.TouchEvent) => {
    'main thread';
    const t = e.touches[0];
    const s = st.current;
    if (!t || s.mode === 2) return;
    const dx = t.pageX - s.x0;
    const dy = t.pageY - s.y0;
    if (s.mode === 0) {
      if (held?.current) {
        s.mode = 2;
        return;
      }
      if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
      const row = claim?.current ?? null;
      const wanted = dx > 0 ? hasRight : hasLeft || (hasReply && !!row);
      if (Math.abs(dx) < Math.abs(dy) * 1.4 || !wanted) {
        s.mode = 2;
        return;
      }
      s.mode = 1;
      s.dir = dx > 0 ? 1 : -1;
      s.row = s.dir < 0 && hasReply ? row : null;
      scrolls(false);
    }
    const now = Date.now();
    s.v = (t.pageX - s.x) / Math.max(1, now - s.t);
    s.x = t.pageX;
    s.t = now;
    const d = s.dir > 0 ? Math.max(0, dx) : Math.min(0, dx);
    s.d = d;
    if (s.row) {
      // The message follows, then resists past the reply point.
      const r = d > -REPLY_AT ? d : -REPLY_AT + (d + REPLY_AT) * 0.25;
      place(s.row.el, r, 0);
      const icon = s.row.el.querySelector('.SwipeReply');
      if (icon) icon.setStyleProperty('opacity', String(Math.min(1, -d / REPLY_AT)));
      return;
    }
    const pk = s.dir < 0 ? peek?.current : null;
    if (pk) {
      placeFills(Math.max(0, width + d), 0);
      place(pk, Math.max(0, width + d), 0);
      return;
    }
    const el = self.current;
    if (!el) return;
    const follows = s.dir > 0 ? followsRight : followsLeft;
    placeAll(el, follows ? d : Math.max(-36, Math.min(36, d * 0.25)), 0);
  };
  const end = () => {
    'main thread';
    const s = st.current;
    if (claim) claim.current = null;
    if (s.mode !== 1) {
      s.mode = 0;
      return;
    }
    s.mode = 0;
    scrolls(true);
    const d = s.d;
    if (s.row) {
      const row = s.row;
      s.row = null;
      place(row.el, 0, 220);
      const icon = row.el.querySelector('.SwipeReply');
      if (icon) icon.setStyleProperty('opacity', '0');
      if (d <= -REPLY_AT && reply) runOnBackground(reply)(row.key);
      return;
    }
    // Far enough, or a quick flick the right way.
    const fast = Math.abs(s.v) > 0.35 && Math.sign(s.v) === s.dir && Math.abs(d) > 20;
    const go = Math.abs(d) > width * 0.3 || fast;
    const pk = s.dir < 0 ? peek?.current : null;
    if (pk) {
      if (go && left) {
        place(pk, 0, 180);
        placeFills(0, 180);
        runOnBackground(left)();
      } else {
        place(pk, width, 220);
        placeFills(width, 220);
      }
      return;
    }
    const el = self.current;
    if (!el) return;
    const follows = s.dir > 0 ? followsRight : followsLeft;
    // runOnBackground must be given the captured function itself, not a local alias of it.
    if (go && (s.dir > 0 ? hasRight : hasLeft)) {
      if (follows) placeAll(el, s.dir * width, 180);
      else placeAll(el, 0, 200);
      if (s.dir > 0 && right) runOnBackground(right)();
      if (s.dir < 0 && left) runOnBackground(left)();
    } else {
      placeAll(el, 0, 220);
    }
  };
  const p = o.catches ? 'main-thread:catch' : 'main-thread:bind';
  return {
    'main-thread:ref': self,
    [`${p}touchstart`]: start,
    [`${p}touchmove`]: move,
    [`${p}touchend`]: end,
    [`${p}touchcancel`]: end,
  };
}

/** Marks a message row as the target of a swipe left (to reply). Spread on the row. */
export function claimProps(claim: MainThreadRef<Claim> | undefined, key: string, on: boolean): GestureProps {
  if (!claim || !on) return {};
  const mark = (e: MainThread.TouchEvent) => {
    'main thread';
    claim.current = { el: e.currentTarget as unknown as MainThread.Element, key };
  };
  return { 'main-thread:bindtouchstart': mark };
}

/**
 * The first message of a group carries the avatar and name: a swipe on it, or on them, replies to
 * that message and moves the whole group, as in Discord. Spread on the group; its touchstart runs
 * after the message's own.
 */
export function groupClaimProps(claim: MainThreadRef<Claim> | undefined, firstKey: string, on: boolean): GestureProps {
  if (!claim || !on) return {};
  const widen = (e: MainThread.TouchEvent) => {
    'main thread';
    // On the first message, or on the name and avatar (which belong to no message row).
    if (!claim.current || claim.current.key === firstKey) claim.current = { el: e.currentTarget as unknown as MainThread.Element, key: firstKey };
  };
  return { 'main-thread:bindtouchstart': widen };
}

/**
 * Drag a bottom sheet down to close it. Spread the result on the sheet's full-screen wrapper;
 * `sheet` is the part that moves, `scrim` (optional) fades with it. A tap still works: nothing
 * moves until the finger has travelled `SLOP`.
 */
export function useSheetDrag(o: { on: boolean; onClose: () => void }): { wrap: GestureProps; sheet: GestureProps; scrim: GestureProps } {
  const sheet = useMainThreadRef<MainThread.Element | null>(null);
  const scrim = useMainThreadRef<MainThread.Element | null>(null);
  const st = useMainThreadRef<DragState>(fresh());
  if (!o.on) return { wrap: {}, sheet: {}, scrim: {} };
  const close = o.onClose;
  const place = (y: number, ms: number) => {
    'main thread';
    const el = sheet.current;
    if (!el) return;
    el.setStyleProperties({ transition: ms ? `transform ${ms}ms ${EASE}` : 'none', transform: `translateY(${y}px)` });
    const sc = scrim.current;
    if (sc) sc.setStyleProperties({ transition: ms ? `opacity ${ms}ms ${EASE}` : 'none', opacity: String(Math.max(0, 1 - y / 400)) });
  };
  const start = (e: MainThread.TouchEvent) => {
    'main thread';
    const t = e.touches[0];
    if (!t) return;
    const s = st.current;
    s.x0 = s.x = t.pageX;
    s.y0 = s.y = t.pageY;
    s.t = Date.now();
    s.v = 0;
    s.mode = 0;
    s.d = 0;
  };
  const move = (e: MainThread.TouchEvent) => {
    'main thread';
    const t = e.touches[0];
    const s = st.current;
    if (!t || s.mode === 2) return;
    const dx = t.pageX - s.x0;
    const dy = t.pageY - s.y0;
    if (s.mode === 0) {
      if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
      s.mode = dy > 0 && dy > Math.abs(dx) ? 1 : 2;
      if (s.mode === 2) return;
    }
    const now = Date.now();
    s.v = (t.pageY - s.y) / Math.max(1, now - s.t);
    s.y = t.pageY;
    s.t = now;
    s.d = Math.max(0, dy);
    place(s.d, 0);
  };
  const end = () => {
    'main thread';
    const s = st.current;
    if (s.mode !== 1) {
      s.mode = 0;
      return;
    }
    s.mode = 0;
    if (s.d > 90 || (s.v > 0.5 && s.d > 24)) {
      place(900, 200);
      runOnBackground(close)();
    } else {
      place(0, 220);
    }
  };
  return {
    wrap: {
      // Keep the drag from also scrolling what is under the sheet.
      'consume-slide-event': [[-180, 180]],
      flatten: false,
      'main-thread:catchtouchstart': start,
      'main-thread:catchtouchmove': move,
      'main-thread:catchtouchend': end,
      'main-thread:catchtouchcancel': end,
    },
    sheet: { 'main-thread:ref': sheet },
    scrim: { 'main-thread:ref': scrim },
  };
}
