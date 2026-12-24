// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Dragging servers and folders on the server bar. With a finger: hold until it lifts, then drag
// (letting go without moving opens its menu). With a mouse: drag. A server held still over another one,
// or over a closed folder, goes together with it. Like the other gestures
// (gestures.tsx) it runs on Lynx's main thread, and React hears about it once, at the end.
// Where things can go: railorder.ts.

import { runOnBackground, useMainThreadRef, useState, type MainThreadRef } from '@lynx-js/react';
import type { MainThread } from '@lynx-js/types';
import type { GestureProps } from './gestures';
import { IS_MOBILE } from './ui';
import { everyFrame, folderBack, gone, hover, makeRoom, placeAt, restAt, ROW } from './railorder' with { runtime: 'shared' };
import type { Place, RailRow } from './railorder';

const EASE = 'cubic-bezier(0.2, 0, 0, 1)';
const DROP_MS = 150;
/** A mouse has to move this far (px), so a click stays a click. */
const MOUSE_SLOP = 5;
/** This close to the ends of the bar (px), it scrolls. */
const SCROLL_AT = 44;

/** Held over another server this long (ms), letting go puts them together. */
const DWELL_MS = 320;

const LAYER = IS_MOBILE ? {} : { zIndex: 0 };

type Drag = {
  /** The row under the finger, or -1. */
  i: number;
  /** 0: only touched, 1: lifted, 2: moved. */
  mode: number;
  y0: number;
  y: number;
  /** How far the bar was scrolled when it was lifted, and is now. */
  from: number;
  scrolled: number;
  /** Where the bar is on screen. */
  top: number;
  bottom: number;
  /** Scrolling by itself: up (-1), down (1) or not. */
  auto: number;
  /** The room the others make for it. */
  to: Place;
  /** How far it was moved. */
  dy: number;
  /** What it is on, or -1, and since when. */
  onto: number;
  since: number;
  /** What it goes together with when let go now, or -1. */
  join: number;
};

export interface RailDrag {
  list: GestureProps;
  row: (i: number) => GestureProps;
  /** Changes at every drop, see `atRest`. */
  turn: number;
}

/**
 * A row's own style. After a drop the rows are in their new order and must lose what the drag did to
 * them in the same instant: the style is written anew because it reads differently every other time.
 */
export const atRest = (turn: number) => ({ transform: turn % 2 ? 'translateY(0px)' : 'translateY(0%)', transition: 'none', opacity: 1, ...LAYER });
/** A folder's box only ever comes to the front. */
export const boxAtRest = (turn: number) => ({ ...LAYER, marginTop: turn % 2 ? '0px' : '0%' });
/** The mark behind a server something is held over. */
export const markAtRest = (turn: number) => ({ transform: turn % 2 ? 'translateY(0px)' : 'translateY(0%)', transition: 'none', opacity: 0 });
export const backAtRest = (turn: number) => ({ top: turn % 2 ? '0px' : '0%', bottom: turn % 2 ? '0px' : '0%', transition: 'none' });

export function useRailDrag(o: { on: boolean; touch: boolean; rows: RailRow[]; onDrop: (i: number, to: Place) => void; /** Let go on row `onto`. */ onJoin: (i: number, onto: number) => void; onHold: (i: number) => void; /** True while something is held: the panel's swipes keep still. */ held?: MainThreadRef<boolean> }): RailDrag {
  const list = useMainThreadRef<MainThread.Element | null>(null);
  const st = useMainThreadRef<Drag>({ i: -1, mode: 0, y0: 0, y: 0, from: 0, scrolled: 0, top: 0, bottom: 0, auto: 0, to: { gap: 0, home: -1 }, dy: 0, onto: -1, since: 0, join: -1 });
  const [turn, setTurn] = useState(0);
  const { on, touch, rows, held } = o;
  if (!on) return { list: {}, row: () => ({}), turn };
  const key = rows.map((r) => r.id).join();
  const hold = o.onHold;
  const drop = (i: number, to: Place, was: string) => {
    // Once it has slid into its place. (Not if a server came or went meanwhile.)
    setTimeout(() => {
      if (was === key) o.onDrop(i, to);
      setTurn((t) => t + 1);
    }, DROP_MS + 10);
  };
  const join = (i: number, onto: number, was: string) => {
    setTimeout(() => {
      if (was === key) o.onJoin(i, onto);
      setTurn((t) => t + 1);
    }, DROP_MS + 10);
  };

  const auto = (way: number) => {
    'main thread';
    const s = st.current;
    if (s.auto === way) return;
    s.auto = way;
    list.current?.invoke('autoScroll', { rate: way * 320, start: way !== 0 })?.catch(() => {});
  };
  // In front of what it passes: a folder's box, or a server's row. Only with a mouse: on Android a
  // changed z-index takes the view out of the scrolling bar, and then it is misplaced, lost or (as a
  // fixed layer on the bar) shows through an open chat. There it passes just behind the next one.
  const raise = (i: number, z: string) => {
    'main thread';
    const el = list.current;
    if (!el || touch) return;
    // The bar is a layer of its own meanwhile, or what is raised is lost once the bar scrolls.
    el.setStyleProperties({ 'z-index': z === '0' ? '0' : '1' });
    const it = rows[i].folder ? el.querySelectorAll('.RailFolder')[rows.filter((r, k) => r.folder && k < i).length] : el.querySelectorAll('.RailRow')[i];
    it?.setStyleProperties({ 'z-index': z });
  };
  const lift = () => {
    'main thread';
    const s = st.current;
    const el = list.current;
    if (!el) return;
    s.mode = 1;
    s.from = s.scrolled;
    s.y0 = s.y;
    s.to = { gap: s.i, home: rows[s.i].home };
    s.dy = 0;
    s.onto = s.join = -1;
    s.top = s.bottom = 0;
    if (held) held.current = true;
    // (A row keeps a mouse to itself anyway, and on the Mac this would also stop `auto`.)
    if (touch) el.setAttribute('enable-scroll', false);
    el.invoke('boundingClientRect', {})
      ?.then((r: any) => {
        s.top = r.top;
        s.bottom = r.bottom;
      })
      .catch(() => {});
    raise(s.i, '3');
    const all = el.querySelectorAll('.RailRow');
    for (let k = s.i; k < s.i + rows[s.i].span; k++) all[k]?.setStyleProperties({ opacity: '0.9', transition: `transform 120ms ${EASE}`, transform: 'translateY(0px) scale(1.1)' });
  };
  // The one it is held over shows that they would go together, or no longer.
  const mark = (k: number, on: boolean) => {
    'main thread';
    const s = st.current;
    const el = list.current;
    if (!el) return;
    s.join = on ? k : -1;
    const room = makeRoom(rows, s.i, s.to);
    el.querySelectorAll('.RailRow')[k]?.setStyleProperties({ transition: `transform 160ms ${EASE}`, transform: `translateY(${room[k]}px)` });
    el.querySelectorAll('.RailMerge')[k]?.setStyleProperties({ transition: `opacity 160ms ${EASE}`, opacity: on ? '1' : '0' });
    el.querySelectorAll('.RailRow')[s.i]?.setStyleProperties({ transition: `transform 160ms ${EASE}`, transform: `translateY(${s.dy}px) scale(${on ? 0.6 : 1.1})` });
  };
  const follow = () => {
    'main thread';
    const s = st.current;
    const el = list.current;
    if (!el || s.mode !== 2) return;
    const me = rows[s.i];
    // It stays on the bar. (A little past the end is how a server leaves a folder there.)
    const dy = Math.max(-s.i * ROW - 8, Math.min((rows.length - s.i - me.span) * ROW + 24, s.y - s.y0 + s.scrolled - s.from));
    s.dy = dy;
    const { to, onto } = hover(rows, s.i, dy, s.to);
    if (onto !== s.onto) {
      if (s.join >= 0) mark(s.join, false);
      s.onto = onto;
      s.since = Date.now();
      if (onto >= 0)
        everyFrame(() => {
          if (s.mode !== 2 || s.onto !== onto || s.join >= 0) return false;
          if (Date.now() - s.since < DWELL_MS) return true;
          mark(onto, true);
          return false;
        });
    } else if (onto >= 0 && s.join < 0 && Date.now() - s.since >= DWELL_MS) mark(onto, true);
    const all = el.querySelectorAll('.RailRow');
    for (let k = s.i; k < s.i + me.span; k++) all[k]?.setStyleProperties({ transition: s.join >= 0 ? `transform 60ms linear` : 'none', transform: `translateY(${dy}px) scale(${s.join >= 0 ? 0.6 : 1.1})` });
    const backs = el.querySelectorAll('.RailFolderBg');
    const open = rows.map((r, k) => (r.open ? k : -1)).filter((k) => k >= 0);
    const own = open.indexOf(s.i);
    if (own >= 0) backs[own]?.setStyleProperties({ transition: 'none', top: `${dy}px`, bottom: `${-dy}px` });
    if (to.gap === s.to.gap && to.home === s.to.home) return;
    s.to = to;
    const room = makeRoom(rows, s.i, to);
    for (let k = 0; k < all.length; k++) {
      if (k >= s.i && k < s.i + me.span) continue;
      all[k].setStyleProperties({ transition: `transform 160ms ${EASE}`, transform: `translateY(${room[k]}px)` });
    }
    open.forEach((f, n) => {
      if (n === own) return;
      const b = folderBack(rows, f, s.i, to);
      backs[n]?.setStyleProperties({ transition: `top 160ms ${EASE}, bottom 160ms ${EASE}`, top: `${b.top}px`, bottom: `${-b.bottom}px` });
    });
  };
  const finish = (keep: boolean) => {
    'main thread';
    const s = st.current;
    const el = list.current;
    const { i, mode } = s;
    if (i < 0) return;
    s.i = -1;
    s.mode = 0;
    if (!mode || !el) return;
    auto(0);
    if (held) held.current = false;
    if (touch) el.setAttribute('enable-scroll', true);
    const home = { gap: i, home: rows[i].home };
    // (Held long enough counts, even if no frame was drawn since.)
    const onto = !keep || mode !== 2 ? -1 : s.join < 0 && s.onto >= 0 && Date.now() - s.since >= DWELL_MS ? s.onto : s.join;
    s.join = s.onto = -1;
    // (What it was only passing over makes way now.)
    const to = onto >= 0 ? gone(rows) : keep && mode === 2 ? placeAt(rows, i, s.dy) : home;
    const move = `transform ${DROP_MS}ms ${EASE}, opacity ${DROP_MS}ms ${EASE}`;
    const all = el.querySelectorAll('.RailRow');
    const room = makeRoom(rows, i, to);
    // Into the other one, or to its place.
    const y = onto >= 0 ? (onto - i) * ROW + room[onto] : restAt(rows, i, to);
    for (let k = 0; k < all.length; k++) {
      const mine = k >= i && k < i + rows[i].span;
      const into = mine && onto >= 0;
      all[k].setStyleProperties({ opacity: into ? '0' : '1', transition: move, transform: `translateY(${mine ? y : room[k]}px) scale(${into ? 0.4 : 1})` });
    }
    // The mark stays until the folder is drawn, which can take a moment with many servers.
    const backs = el.querySelectorAll('.RailFolderBg');
    rows.map((r, k) => (r.open ? k : -1))
      .filter((k) => k >= 0)
      .forEach((f, n) => {
        const b = f === i ? { top: y, bottom: y } : folderBack(rows, f, i, to);
        backs[n]?.setStyleProperties({ transition: `top ${DROP_MS}ms ${EASE}, bottom ${DROP_MS}ms ${EASE}`, top: `${b.top}px`, bottom: `${-b.bottom}px` });
      });
    raise(i, '0');
    if (mode === 1) {
      if (keep && touch) runOnBackground(hold)(i);
      return;
    }
    if (onto >= 0) runOnBackground(join)(i, onto, key);
    else runOnBackground(drop)(i, to, key);
  };

  return {
    turn,
    list: {
      'main-thread:ref': list,
      'main-thread:bindscroll': (e: any) => {
        'main thread';
        st.current.scrolled = e.detail.scrollTop;
        st.current.since = Date.now();
        follow();
      },
    },
    row: (i) => ({
      // A list also scrolls with a pressed mouse, unless the row keeps it.
      ...(touch ? {} : { 'consume-slide-event': [[-180, 180]] as [number, number][], flatten: false }),
      'main-thread:bindtouchstart': (e: MainThread.TouchEvent) => {
        'main thread';
        const t = e.touches[0];
        const s = st.current;
        if (!t || s.mode) return;
        s.i = i;
        s.y0 = s.y = t.pageY;
      },
      'main-thread:bindlongpress': () => {
        'main thread';
        const s = st.current;
        if (s.i !== i || s.mode) return;
        // Held with a mouse: the menu opens by itself.
        if (touch) lift();
        else s.i = -1;
      },
      'main-thread:bindtouchmove': (e: MainThread.TouchEvent) => {
        'main thread';
        const t = e.touches[0];
        const s = st.current;
        if (!t || s.i !== i) return;
        if (!s.mode) {
          if (touch || Math.abs(t.pageY - s.y0) < MOUSE_SLOP) return;
          lift();
        }
        s.y = t.pageY;
        // (A finger that is held still still trembles.)
        if (s.mode === 1 && Math.abs(s.y - s.y0) < MOUSE_SLOP) return;
        s.mode = 2;
        if (s.bottom > s.top) auto(s.y < s.top + SCROLL_AT ? -1 : s.y > s.bottom - SCROLL_AT ? 1 : 0);
        follow();
      },
      'main-thread:bindtouchend': () => {
        'main thread';
        finish(true);
      },
      'main-thread:bindtouchcancel': () => {
        'main thread';
        finish(false);
      },
    }),
  };
}
