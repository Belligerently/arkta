// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { createContext, useContext, useEffect, useMainThreadRef, useRef, useState } from '@lynx-js/react';
import type { MainThread } from '@lynx-js/types';
import { iconSvg, type IconName } from './icons';
import { useSheetDrag } from './gestures';
import { glyphs, hue, initials, type Show } from './xmpp';

export type Mode = 'light' | 'dark';
export type Look = 'arkta' | 'm3';
/** Palette key: Arkta light/dark, or Material 3 Expressive light/dark. */
export type Theme = Mode | 'm3-light' | 'm3-dark';
export const themeKey = (look: Look, mode: Mode): Theme => (look === 'm3' ? (`m3-${mode}` as Theme) : mode);

/**
 * Colours and shapes that must be computed in JS (SVG strokes, avatar tones,
 * bubble corners, the sign-in art). Mirrors the CSS variables in App.css.
 */
const ARKTA_LIGHT = {
  look: 'arkta' as Look,
  dark: false,
  text: '#1e1c19',
  text2: '#6b665e',
  text3: '#a39d93',
  accent: '#327ba5',
  onAccent: '#ffffff',
  ink: '#24221f',
  onInk: '#f7f4ee',
  danger: '#c9362a',
  warn: '#9a5b00',
  ok: '#3a9a5b',
  away: '#d4932a',
  dnd: '#d4473b',
  ring: '#ebe8e2',
  canvas: '#fbfaf7',
  rowActive: '#fbfaf7',
  menuHoverFg: '#ffffff',
  bubbleR: 17,
  bubbler: 5,
  art: { bg: '#ebe8e2', card: '#ffffff', edge: '#ddd8cf', route: '#d3cdc2', dot: '#d9d4ca', bar: '#e4dfd6', inkBar: '#6f6a62' },
};
type PaletteShape = typeof ARKTA_LIGHT;

export const PALETTE: Record<Theme, PaletteShape> = {
  light: ARKTA_LIGHT,
  dark: {
    look: 'arkta',
    dark: true,
    text: '#f1ece4',
    text2: '#a8a197',
    text3: '#6f6a62',
    accent: '#4d9fc0',
    onAccent: '#0b1f30',
    ink: '#ece6db',
    onInk: '#1c1b19',
    danger: '#ff7466',
    warn: '#f0b45a',
    ok: '#55c27a',
    away: '#f0b45a',
    dnd: '#ff7466',
    ring: '#121110',
    canvas: '#1c1b19',
    rowActive: '#1c1b19',
    menuHoverFg: '#0b1f30',
    bubbleR: 17,
    bubbler: 5,
    art: { bg: '#121110', card: '#262421', edge: '#34312d', route: '#3a3632', dot: '#2a2825', bar: '#4a4640', inkBar: '#8f877b' },
  },
  // Material 3 baseline scheme (seed #6750A4), Expressive shapes.
  'm3-light': {
    look: 'm3',
    dark: false,
    text: '#191c1f',
    text2: '#3f484f',
    text3: '#6f7880',
    accent: '#1b6489',
    onAccent: '#ffffff',
    ink: '#1b6489',
    onInk: '#ffffff',
    danger: '#b3261e',
    warn: '#7d5700',
    ok: '#2e7d4f',
    away: '#b8860b',
    dnd: '#b3261e',
    ring: '#eaeef2',
    canvas: '#f5fafe',
    rowActive: '#cfe5f8',
    menuHoverFg: '#191c1f',
    bubbleR: 22,
    bubbler: 6,
    art: { bg: '#eaeef2', card: '#ffffff', edge: '#bec8d0', route: '#c9d3db', dot: '#d9dde1', bar: '#dfe3e7', inkBar: '#92cdf7' },
  },
  'm3-dark': {
    look: 'm3',
    dark: true,
    text: '#dfe3e7',
    text2: '#bec8d0',
    text3: '#89929a',
    accent: '#92cdf7',
    onAccent: '#01344b',
    ink: '#014c6b',
    onInk: '#c8e6ff',
    danger: '#f2b8b5',
    warn: '#f5c26b',
    ok: '#7fd8a1',
    away: '#f5c26b',
    dnd: '#f2b8b5',
    ring: '#1d2023',
    canvas: '#101417',
    rowActive: '#344958',
    menuHoverFg: '#dfe3e7',
    bubbleR: 22,
    bubbler: 6,
    art: { bg: '#1d2023', card: '#272a2d', edge: '#3f484f', route: '#344958', dot: '#292c2f', bar: '#3f484f', inkBar: '#5a97bf' },
  },
};
export type Palette = PaletteShape;

export const ThemeCtx = createContext<Palette>(PALETTE.light);
export const usePalette = (): Palette => useContext(ThemeCtx);

/**
 * Motion tokens. Spatial motion uses spring-like keyframes (a small
 * overshoot, then settle) in App.css; colour and opacity use plain easing.
 *   fast  140 ms  exits, hover
 *   base  280 ms  popovers, sheets, toasts, messages
 *   slow  340 ms  panels
 */
export const MOTION = { fast: 140, base: 280, slow: 340 };
/** `up` while the cover of a change of platform or account hides the screen: what mounts then doesn't fade in as well. */
export const veil = { up: false };
/** How long a phone's page takes to slide away (`exit-page`). */
export const PAGE_OUT = 200;

/** Running on a phone (the Android or iOS Lynx host), not Lynxtron on a desktop. */
export const IS_MOBILE = typeof SystemInfo !== 'undefined' && (SystemInfo.platform === 'Android' || SystemInfo.platform === 'iOS');

/** Where saved passwords and sign-in tokens are kept, in the words the user sees. */
export let VAULT = IS_MOBILE ? 'Android Keystore' : 'macOS Keychain';
/** The same, briefly. */
export let VAULT_SHORT = IS_MOBILE ? 'Keystore' : 'Keychain';
/** This device, in the words the user sees. */
export let DEVICE = IS_MOBILE ? 'this phone' : 'this Mac';
/** The desktop system, as the host names it (`process.platform`). */
export let DESKTOP: 'darwin' | 'win32' | 'linux' = 'darwin';
/** Code's typeface. */
export let MONO = { fontFamily: IS_MOBILE ? 'monospace' : 'Menlo' };
/** Set once, from the host's first answer, before anything that shows these words matters. */
export function setDesktop(os: string | undefined) {
  if (IS_MOBILE || (os !== 'win32' && os !== 'linux')) return;
  DESKTOP = os;
  const win = os === 'win32';
  VAULT = win ? 'Windows Credential Manager' : 'system keyring';
  VAULT_SHORT = win ? 'Credential Manager' : 'system keyring';
  DEVICE = 'this computer';
  MONO = { fontFamily: win ? 'Consolas' : 'DejaVu Sans Mono' };
}
/** The window has the system's own title bar, so no room is left for macOS's window buttons. */
export const framed = () => IS_MOBILE || DESKTOP !== 'darwin';

let touchMode = IS_MOBILE;
/** Touch screens: long-press a message for its actions in a bottom sheet (the phone design preview sets it too). */
export function isTouch(): boolean {
  return touchMode;
}
export function setTouch(v: boolean) {
  touchMode = v || IS_MOBILE;
}

let compactMode = false;
/**
 * Phone-sized layout: one screen at a time (list, then chat, then details).
 * Set by App from the root's width before each render.
 */
let screenW = 0;
/** The window's width in px, as the root last measured it. */
export function screenWidth() {
  return screenW;
}
export function setCompact(v: boolean, width = 0) {
  compactMode = v;
  screenW = width;
}
export function isCompact(): boolean {
  return compactMode;
}

/**
 * The draggable title-bar area of a desktop window. Lynxtron's own element;
 * the phone hosts have no window to drag, so nothing renders there.
 */
export function DragBar({ className }: { className: string }) {
  if (IS_MOBILE) return null;
  return <title-bar-view moveable className={className} />;
}

let reducedMotion = false;
/** Set from the Motion setting, for movement made in code. */
export function setReducedMotion(v: boolean) {
  reducedMotion = v;
}
/**
 * Marks an animation class. The same one with reduced motion: `Calm` on the root takes the
 * movement out of it (App.css), so changing the setting doesn't play everything again.
 */
export function mo(cls: string): string {
  return cls;
}

/**
 * What drawing depends on besides props and state: the layout, the animations, the day (for dates)
 * and the system's words. Parts that skip needless drawing (steady.tsx) draw again when it changes.
 */
export function lookKey(): string {
  return `${touchMode}|${compactMode}|${screenW}|${reducedMotion}|${DEVICE}|${DESKTOP}|${previewHoverLabel}|${new Date().getDate()}`;
}

/**
 * Keep an element mounted long enough to play its exit animation.
 * `state` is 'enter' while shown and 'exit' while leaving.
 */
export function usePresence(open: boolean, exitMs = MOTION.fast) {
  const [mounted, setMounted] = useState(open);
  const [state, setState] = useState<'enter' | 'exit'>('enter');
  useEffect(() => {
    if (open) {
      setMounted(true);
      setState('enter');
      return;
    }
    if (!mounted) return;
    setState('exit');
    const t = setTimeout(() => setMounted(false), exitMs);
    return () => clearTimeout(t);
  }, [open]);
  return { mounted, state };
}

// ---- The dimmed background under sheets ----
//
// One backdrop per layer, shared by every sheet in it, so going from one sheet to another keeps it
// steady (two of them fading across each other flickered). A sheet over another one dims that itself.

type ScrimEntry = { id: number; layer: string };
let scrims: ScrimEntry[] = [];
let scrimSeq = 0;
const scrimSubs = new Set<() => void>();
const setScrims = (next: ScrimEntry[]) => {
  scrims = next;
  scrimSubs.forEach((f) => f());
};
function useScrims(): ScrimEntry[] {
  const [list, setList] = useState(scrims);
  useEffect(() => {
    const f = () => setList(scrims);
    f();
    scrimSubs.add(f);
    return () => {
      scrimSubs.delete(f);
    };
  }, []);
  return list;
}
/** Counts as an open sheet while `on` (dims its layer's backdrop, and the system bars' strips). */
function useScrimOn(layer: string, on: boolean): number {
  const id = useRef(0);
  if (!id.current) id.current = ++scrimSeq;
  useEffect(() => {
    if (!on) return;
    setScrims([...scrims, { id: id.current, layer }]);
    return () => setScrims(scrims.filter((x) => x.id !== id.current));
  }, [on, layer]);
  return id.current;
}
/** Which backdrop a sheet uses: the app's, or the Spacebar screen's (under its own sheets). */
export const ScrimLayer = createContext('app');

/** Goes just before a layer's sheets. Without `layer`: dims with any of them (the bars' strips). */
export function Backdrop({ layer }: { layer?: string }) {
  const list = useScrims();
  const { mounted, state } = usePresence(layer ? list.some((x) => x.layer === layer) : list.length > 0);
  return mounted ? <view className={`Backdrop ${mo(state === 'exit' ? 'exit-fade' : 'enter-fade')}`} /> : null;
}

// ---- Phones: the strip behind the system's navigation bar, under a bottom sheet ----
//
// The app's content ends above that bar, and so does the sheet. The strip takes the sheet's colour, so
// the sheet looks as if it went on to the edge of the screen. As it would, the strip fills in first and
// clears last.

type BarSheetState = 'enter' | 'exit' | 'dragged';
let barSheets: { id: number; state: BarSheetState }[] = [];
const barSubs = new Set<() => void>();
const setBarSheets = (next: typeof barSheets) => {
  barSheets = next;
  barSubs.forEach((f) => f());
};
function useBarSheet(state: BarSheetState | null) {
  const id = useRef(0);
  if (!id.current) id.current = ++scrimSeq;
  useEffect(() => {
    const at = barSheets.findIndex((x) => x.id === id.current);
    if (state) setBarSheets(at < 0 ? [...barSheets, { id: id.current, state }] : barSheets.map((x, i) => (i === at ? { ...x, state } : x)));
    else if (at >= 0) setBarSheets(barSheets.filter((x) => x.id !== id.current));
  }, [state]);
  useEffect(() => () => setBarSheets(barSheets.filter((x) => x.id !== id.current)), []);
}
/** Goes last in the bottom strip. */
export function BarSheets() {
  const [list, setList] = useState(barSheets);
  useEffect(() => {
    const f = () => setList(barSheets);
    f();
    barSubs.add(f);
    return () => {
      barSubs.delete(f);
    };
  }, []);
  return (
    <>
      {list.map((x) => (
        <view key={x.id} className={`SysBarFill SysBarSheet ${mo(x.state === 'enter' ? 'enter-bar' : x.state === 'exit' ? 'exit-bar' : 'exit-bar-q')}`} />
      ))}
    </>
  );
}

// ---- Phones: what Back closes first ----
//
// Menus and panels that live inside a screen, which the app itself doesn't know about.

let backs: { id: number; close: () => void }[] = [];
const backSubs = new Set<() => void>();
const setBacks = (next: typeof backs) => {
  backs = next;
  backSubs.forEach((f) => f());
};
/** While `on`, Back calls `close` instead of leaving the screen. */
export function useBackClose(on: boolean, close: () => void) {
  const last = useRef(close);
  last.current = close;
  useEffect(() => {
    if (!on || !IS_MOBILE) return;
    const id = ++scrimSeq;
    setBacks([...backs, { id, close: () => last.current() }]);
    return () => setBacks(backs.filter((x) => x.id !== id));
  }, [on]);
}
/** Whether something is open that Back closes. */
export function useBacks(): boolean {
  const [any, setAny] = useState(backs.length > 0);
  useEffect(() => {
    const f = () => setAny(backs.length > 0);
    f();
    backSubs.add(f);
    return () => {
      backSubs.delete(f);
    };
  }, []);
  return any;
}
/** Closes the one opened last; false when there is none. */
export function closeLastBack(): boolean {
  const b = backs[backs.length - 1];
  if (!b) return false;
  b.close();
  return true;
}

/** Holds a centred sheet over the backdrop. A tap outside the sheet closes it. */
export function Scrim({ exiting, onClose, children, full }: { exiting: boolean; onClose: () => void; children: any; /** It fills the screen: dimming what's behind would only flash dark as it fades in and out. */ full?: boolean }) {
  const layer = useContext(ScrimLayer);
  const id = useScrimOn(layer, !exiting && !full);
  const mine = useScrims().filter((x) => x.layer === layer);
  const over = mine.findIndex((x) => x.id === id) > 0;
  const own = usePresence(over);
  return (
    <view className="Scrim" bindtap={onClose}>
      {own.mounted ? <view className={`Backdrop ${mo(own.state === 'exit' ? 'exit-fade' : 'enter-fade')}`} /> : null}
      {children}
    </view>
  );
}

const nextFrame: (cb: () => void) => void =
  typeof requestAnimationFrame === 'function' ? (cb) => requestAnimationFrame(() => cb()) : (cb) => setTimeout(cb, 16);

/** Ease out (opening) and ease in-out (closing), close to the CSS curves used elsewhere. */
const easeOut = (t: number) => 1 - Math.pow(1 - t, 4);
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/**
 * An inline side panel that opens and closes by changing its real width every frame.
 * A CSS width animation only repaints the panel, so the chat beside it jumped to its
 * final width and its text was clipped; here the layout runs each frame and the
 * chat's text rewraps as the panel moves. Close within `MOTION.base` (the exit time
 * callers give `usePresence`).
 */
export function Dock({ open, width = 260, children }: { open: boolean; width?: number; children: any }) {
  const [w, setW] = useState(reducedMotion || !open ? (open ? width : 0) : 0);
  const cur = useRef(w);
  useEffect(() => {
    const target = open ? width : 0;
    if (reducedMotion) {
      cur.current = target;
      setW(target);
      return;
    }
    const from = cur.current;
    if (from === target) return;
    const ms = open ? MOTION.slow - 20 : MOTION.base - 30;
    const ease = open ? easeOut : easeInOut;
    const start = Date.now();
    let live = true;
    const step = () => {
      if (!live) return;
      const t = Math.min(1, (Date.now() - start) / ms);
      const v = Math.round(from + (target - from) * ease(t));
      if (v !== cur.current) {
        cur.current = v;
        setW(v);
      }
      if (t < 1) nextFrame(step);
    };
    nextFrame(step);
    return () => {
      live = false;
    };
  }, [open, width]);
  return (
    <view className="MembersDock" style={{ width: `${w}px` }}>
      {children}
    </view>
  );
}

/** Messages a chat loads when it opens (about three 50-message pages); scrolling up loads more. */
export const OPEN_MESSAGES = 150;

/** Messages drawn when a chat opens, and how many more each time you scroll up to the oldest one shown. */
export const WINDOW = 50;

/**
 * Which messages of a chat are drawn. A chat opens with its newest WINDOW messages; the older ones
 * load meanwhile but stay out of the list until you scroll up. Adding them above while the chat was
 * still opening pushed the newest messages out of view for a moment. It also makes opening lighter.
 * `all`: draw everything (a page around an older message).
 */
export function useWindow(keys: string[], all = false) {
  const anchor = useRef<string | null>(null);
  const [, redraw] = useState(0);
  let start = 0;
  if (!all && keys.length) {
    const at = anchor.current === null ? -1 : keys.indexOf(anchor.current);
    start = Math.max(0, Math.min(at < 0 ? keys.length : at, keys.length - WINDOW));
    anchor.current = keys[start];
  }
  const show = (from: number) => {
    anchor.current = keys[Math.max(0, from)] ?? null;
    redraw((n) => n + 1);
  };
  const lastMore = useRef(0);
  return {
    /** Index of the oldest message drawn. */
    start,
    /** Draw another page of the ones already here. False: there are none (or one was only just added). */
    more: (): boolean => {
      if (!start || Date.now() - lastMore.current < 250) return false;
      lastMore.current = Date.now();
      show(start - WINDOW);
      return true;
    },
    /** Make sure this message is drawn (before scrolling to it). */
    include: (key: string) => {
      const i = keys.indexOf(key);
      if (i >= 0 && i < start) show(i - 10);
    },
  };
}

/**
 * A chat's messages stay invisible until the list has scrolled to the newest one, then fade in:
 * the first frames could show older messages. Returns the style for the list's content.
 */
export function useSettled(any: boolean) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!any || ready) return;
    const t = setTimeout(() => setReady(true), 110);
    return () => clearTimeout(t);
  }, [any]);
  return any && !ready ? { opacity: 0 } : { opacity: 1, transition: reducedMotion ? 'none' : 'opacity 120ms linear' };
}

const layoutHeight = (e: any): number => Number(e?.detail?.height ?? e?.params?.height ?? 0) || 0;

/**
 * Keeps a chat's scroll-view at the bottom while the reader is there: when new
 * messages arrive, and on every layout change of the content or the view (a side
 * panel opening narrows the chat, text rewraps and the content grows; without this
 * the newest messages slid down out of view). Spread `view` on the scroll-view
 * (with the given id) and `content` on its one content wrapper.
 *
 * `onNearTop` runs when the reader scrolls up close to the top (to load older
 * messages). Call `holdPlace()` just before older messages are added above: the
 * messages on screen then stay where they are instead of being pushed down.
 */
/** True once `on` has lasted a while: a message is dimmed only when sending it is slow (most aren't). */
export function useSlow(on: boolean, ms = 900): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!on) return setSlow(false);
    const t = setTimeout(() => setSlow(true), ms);
    return () => clearTimeout(t);
  }, [on]);
  return on && slow;
}

/** How long a new message takes to glide in (Android's own smooth scroll: 250 ms). */
export const GLIDE_MS = 250;

/**
 * Whether the newest message was added to the list you were reading (then it glides in),
 * rather than the list being opened, reloaded or switched. Call it from an effect on the last key.
 */
export function useAppended() {
  const prev = useRef({ id: '', key: '' });
  return (id: string, keys: string[]): boolean => {
    const was = prev.current;
    prev.current = { id, key: keys[keys.length - 1] ?? '' };
    return was.id === id && !!was.key && was.key !== prev.current.key && keys.lastIndexOf(was.key) >= 0;
  };
}

export function useStickToBottom(id: string, onNearTop: (() => void) | undefined, first: string, last: string) {
  // Older messages go in above what's on screen, which pushes it down. Making up for it from here
  // would come a few frames later, after the wrong messages had shown. So it's done on Lynx's main
  // thread, in two steps: the list is shifted up by what was added as part of that same layout
  // (Android can't scroll there yet: it doesn't know its new length), and the shift comes off in
  // the frame where the scroll lands.
  const box = useMainThreadRef<MainThread.Element | null>(null);
  const list = useMainThreadRef<MainThread.Element | null>(null);
  // `want`: where the scroll belongs. What it's short of that is the shift.
  const seen = useMainThreadRef({ first: '', last: '', h: 0, top: 0, shift: 0, want: 0, until: 0 });
  const setShift = (px: number) => {
    'main thread';
    seen.current.shift = px;
    list.current?.setStyleProperties({ transform: `translateY(${-px}px)` });
  };
  const keepPlace = (e: any) => {
    'main thread';
    const s = seen.current;
    const h = Number(e?.detail?.height ?? e?.params?.height ?? 0);
    const grew = h - s.h;
    const older = s.first !== '' && s.first !== first && s.last === last && grew > 0;
    // Another chat now: nothing to make up for.
    if (s.until && s.first !== first && s.last !== last) {
      s.until = 1;
      setShift(0);
    }
    s.first = first;
    s.last = last;
    s.h = h;
    if (!older) return;
    const running = s.until > 0;
    s.want = s.top + s.shift + grew;
    s.until = Date.now() + 400;
    setShift(s.shift + grew);
    if (running) return;
    // (A plain inner function: a main-thread function can't pass itself on.)
    const catchUp = () => {
      if (Date.now() > s.until) {
        s.until = 0;
        // It never landed: better a jump than a list that stays shifted.
        if (s.shift) setShift(0);
        return;
      }
      if (s.shift) box.current?.invoke('scrollTo', { index: 0, offset: s.want, smooth: false }).catch(() => {});
      requestAnimationFrame(catchUp);
    };
    // (Not on the very next frame: Android still refuses it there.)
    requestAnimationFrame(() => requestAnimationFrame(catchUp));
  };
  const track = (e: any) => {
    'main thread';
    const s = seen.current;
    const t = e?.detail?.scrollTop;
    if (typeof t !== 'number') return;
    const by = t - s.top;
    s.top = t;
    if (!s.until) return;
    // It landed (or part of the way: the rest stays shifted).
    if (s.shift && by > 0) setShift(s.want - t < 2 ? 0 : s.want - t);
    // Android's own layout can still cut a scroll back to the old length, before it's drawn.
    else if (!s.shift && by < -100) setShift(s.want - t);
  };
  const viewH = useRef(0);
  const contentH = useRef(0);
  const atBottom = useRef(true);
  const top = useRef(0);
  const nearTop = useRef(onNearTop);
  nearTop.current = onNearTop;
  // Where the reader was when older messages were asked for (until they arrive).
  const hold = useRef<{ top: number; h: number; until: number } | null>(null);
  // While Arkta's own scroll runs, scroll events don't count as the reader leaving.
  const pinUntil = useRef(0);
  const pinned = () => atBottom.current || Date.now() < pinUntil.current;
  const scroll = (smooth: boolean) =>
    lynx
      .createSelectorQuery()
      .select(`#${id}`)
      .invoke({ method: 'scrollTo', params: { index: 0, offset: contentH.current + viewH.current + 1000, smooth } })
      .exec();
  const retries = useRef<ReturnType<typeof setTimeout>[]>([]);
  // A new message glides up into view. Android's smooth scroll takes 250 ms and becomes a
  // jump if it's asked for again meanwhile, so each glide is one call: `armed` until the
  // message has its size, then `running`; anything that changes size meanwhile waits (`again`).
  const glide = useRef<{ state: 'idle' | 'armed' | 'running'; again: boolean; timer?: ReturnType<typeof setTimeout> }>({ state: 'idle', again: false });
  const after = (ms: number, f: () => void) => {
    if (glide.current.timer !== undefined) clearTimeout(glide.current.timer);
    glide.current.timer = setTimeout(f, ms);
  };
  const startGlide = () => {
    glide.current.state = 'running';
    glide.current.again = false;
    pinUntil.current = Date.now() + 450;
    scroll(true);
    after(GLIDE_MS + 50, () => {
      if (glide.current.again && atBottom.current) return startGlide();
      glide.current.state = 'idle';
      if (atBottom.current) scroll(false);
    });
  };
  /** Something changed size. True: a glide is taking care of it. */
  const gliding = (native: boolean): boolean => {
    const g = glide.current;
    if (g.state === 'idle') return false;
    if (g.state === 'running') g.again = true;
    // The layout event can come before the native view knows its new size (see below).
    else if (native) startGlide();
    else after(IS_MOBILE ? 50 : 0, startGlide);
    return true;
  };
  /** A message was added at the end: glide to it once it's laid out. */
  const arrive = () => {
    if (reducedMotion) return toBottom(true);
    atBottom.current = true;
    pinUntil.current = Date.now() + 600;
    retries.current.forEach((t) => clearTimeout(t));
    if (glide.current.state === 'running') {
      glide.current.again = true;
      return;
    }
    glide.current.state = 'armed';
    after(120, startGlide);
  };
  /** A message was added to a list too short to scroll: leave it alone while the space above closes. */
  const settle = (ms: number) => {
    atBottom.current = true;
    pinUntil.current = Date.now() + ms + 200;
    retries.current.forEach((t) => clearTimeout(t));
    glide.current.state = 'running';
    after(ms, startGlide);
  };
  const toBottom = (smooth: boolean) => {
    atBottom.current = true;
    pinUntil.current = Date.now() + (smooth ? 600 : 450);
    scroll(smooth);
    if (smooth) return;
    // Android: the layout event can arrive before the native scroll view has taken its new
    // size (a reply bar appearing, the keyboard, pictures loading), and a scroll then stops at
    // the old bottom. Scroll again once it has settled.
    // (Lynx's clearTimeout takes exactly one argument.)
    retries.current.forEach((t) => clearTimeout(t));
    retries.current = [90, 280].map((ms) => setTimeout(() => atBottom.current && scroll(false), ms));
  };
  const scrollTo = (offset: number) =>
    lynx.createSelectorQuery().select(`#${id}`).invoke({ method: 'scrollTo', params: { index: 0, offset, smooth: false } }).exec();
  return {
    pinned,
    toBottom,
    arrive,
    settle,
    holdPlace: () => {
      hold.current = { top: top.current, h: contentH.current, until: Date.now() + 15000 };
    },
    view: {
      'main-thread:ref': box,
      'main-thread:bindscroll': track,
      bindlayoutchange: (e: any) => {
        viewH.current = layoutHeight(e);
        if (pinned() && !gliding(false)) toBottom(false);
      },
      // The native size of what scrolls changed: keep the newest message in view.
      bindcontentsizechanged: () => {
        if (pinned() && !gliding(true)) toBottom(false);
      },
      bindscroll: (e: any) => {
        const d = e?.detail ?? {};
        if (typeof d.scrollTop === 'number') {
          const up = d.scrollTop < top.current;
          top.current = d.scrollTop;
          // Scrolling (or pulling) up near the top: older messages.
          if (up && d.scrollTop < Math.max(240, viewH.current * 0.6) && Date.now() >= pinUntil.current) nearTop.current?.();
        }
        if (Date.now() < pinUntil.current || typeof d.scrollTop !== 'number' || typeof d.scrollHeight !== 'number') return;
        atBottom.current = d.scrollTop + viewH.current >= d.scrollHeight - 48;
      },
      // Pulling down at the very top (no scroll event when already there).
      bindscrolltoupper: () => {
        if (!pinned()) nearTop.current?.();
      },
    },
    content: {
      'main-thread:ref': list,
      'main-thread:bindlayoutchange': keepPlace,
      bindlayoutchange: (e: any) => {
        const h = layoutHeight(e);
        if (h === contentH.current) return;
        contentH.current = h;
        if (pinned()) {
          hold.current = null;
          if (!gliding(false)) toBottom(false);
          return;
        }
        const held = hold.current;
        if (held && Date.now() < held.until && h > held.h) {
          // Older messages arrived above: keep what was on screen in place.
          hold.current = null;
          // Phones: `keepPlace` has it, and a second scroll could pull back a moving finger.
          if (IS_MOBILE) return;
          // From where the reader is now (a fling may have carried on since the request).
          const offset = top.current + (h - held.h);
          top.current = offset;
          scrollTo(offset);
          setTimeout(() => scrollTo(offset), 60);
        }
      },
    },
  };
}

/** Hover and press state for a tappable view (desktop mouse events). */
export function useHover() {
  const [hover, setHover] = useState(false);
  const [pressed, setPressed] = useState(false);
  return {
    hover,
    pressed,
    bind: {
      bindmouseenter: () => setHover(true),
      bindmouseleave: () => {
        setHover(false);
        setPressed(false);
      },
      bindmousedown: () => setPressed(true),
      bindmouseup: () => setPressed(false),
    },
  };
}

/** Material 3 Expressive "cookie" shape (a scalloped circle) as SVG. */
export function cookieSvg(color: string, lobes = 9, depth = 0.075): string {
  const pts: string[] = [];
  const n = 144;
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const r = 50 * (1 - depth + depth * Math.cos(lobes * t));
    pts.push(`${(50 + r * Math.cos(t)).toFixed(2)},${(50 + r * Math.sin(t)).toFixed(2)}`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><polygon points="${pts.join(' ')}" fill="${color}"/></svg>`;
}

export function Icon({ name, color, size = 16, stroke }: { name: IconName; color?: string; size?: number; stroke?: number }) {
  const p = usePalette();
  return (
    <svg
      content={iconSvg(name, color ?? p.text2, stroke)}
      style={{ width: `${size}px`, height: `${size}px`, flexShrink: 0 }}
    />
  );
}

export function Spinner({ size = 14, color }: { size?: number; color?: string }) {
  const p = usePalette();
  return (
    <view
      className="Spinner"
      style={{
        width: `${size}px`,
        height: `${size}px`,
        borderRadius: `${size / 2}px`,
        borderColor: p.dark ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.12)',
        borderTopColor: color ?? p.text2,
      }}
    />
  );
}

const SHOW_COLOR = (p: Palette, s?: Show) =>
  s === 'online' || s === 'chat' ? p.ok : s === 'away' || s === 'xa' ? p.away : s === 'dnd' ? p.dnd : null;

/** Flat monogram tone, low saturation so lists stay calm. */
export function tone(id: string, dark: boolean) {
  const h = hue(id);
  return dark
    ? { bg: `hsl(${h}, 18%, 26%)`, fg: `hsl(${h}, 40%, 80%)` }
    : { bg: `hsl(${h}, 30%, 87%)`, fg: `hsl(${h}, 38%, 30%)` };
}

export function Avatar({
  id,
  label,
  src,
  size = 32,
  room,
  show,
  ring,
  halo,
}: {
  id: string;
  label?: string | null;
  src?: string | null;
  size?: number;
  room?: boolean;
  show?: Show;
  /** Colour behind the presence dot (the surface the avatar sits on). */
  ring?: string;
  /**
   * Show presence as a coloured ring around the picture instead of a dot. The
   * picture shrinks to leave room for it, with or without a ring, so rows line up.
   */
  halo?: boolean;
}) {
  const p = usePalette();
  if (halo) {
    const c = SHOW_COLOR(p, show);
    const inner = size - 6;
    return (
      <view className="Avatar AvatarHaloBox" style={{ width: `${size}px`, height: `${size}px` }}>
        <view
          className="AvatarHalo"
          style={{ width: `${size}px`, height: `${size}px`, borderRadius: `${size / 2}px`, borderColor: c ?? 'transparent' }}
        />
        <Avatar id={id} label={label} src={src} size={inner} />
      </view>
    );
  }
  const cookie = room && p.look === 'm3';
  const radius = room ? Math.round(size * 0.3) : size / 2;
  const dot = SHOW_COLOR(p, show);
  const dotSize = Math.max(8, Math.round(size * 0.3));
  const t = tone(id, p.dark);
  const letters = room ? glyphs((label || id).replace(/^[#\s]+/, ''), 1).toUpperCase() : initials(id, label);
  return (
    <view className="Avatar" style={{ width: `${size}px`, height: `${size}px` }}>
      {src ? (
        <image src={src} mode="aspectFill" style={{ width: `${size}px`, height: `${size}px`, borderRadius: `${radius}px` }} />
      ) : (
        <view
          className="AvatarFill"
          style={{ width: `${size}px`, height: `${size}px`, borderRadius: cookie ? '0px' : `${radius}px`, backgroundColor: cookie ? 'transparent' : t.bg }}
        >
          {cookie ? <svg className="AvatarShape" content={cookieSvg(t.bg)} style={{ width: `${size}px`, height: `${size}px` }} /> : null}
          <text className="AvatarText" style={{ fontSize: `${Math.round(size * (room ? 0.46 : 0.4))}px`, color: t.fg }}>
            {letters}
          </text>
        </view>
      )}
      {dot ? (
        <view
          className="PresenceDot"
          style={{
            width: `${dotSize}px`,
            height: `${dotSize}px`,
            borderRadius: `${dotSize / 2}px`,
            backgroundColor: dot,
            borderColor: ring ?? p.ring,
          }}
        />
      ) : null}
    </view>
  );
}

export type BtnKind = 'primary' | 'secondary' | 'plain' | 'danger';

export function Btn({
  label,
  kind = 'primary',
  icon,
  disabled,
  busy,
  full,
  onTap,
}: {
  label: string;
  kind?: BtnKind;
  icon?: IconName;
  disabled?: boolean;
  busy?: boolean;
  full?: boolean;
  onTap: () => void;
}) {
  const p = usePalette();
  const { hover, pressed, bind } = useHover();
  const fg = kind === 'primary' ? p.onAccent : kind === 'danger' ? p.danger : kind === 'plain' ? p.accent : p.text;
  const off = disabled || busy;
  return (
    <view
      {...bind}
      className={`Btn Btn-${kind} ${hover && !off ? `Btn-${kind}-hover` : ''} ${pressed && !off ? 'Pressed' : ''} ${disabled ? 'Btn-disabled' : ''} ${full ? 'Btn-full' : ''}`}
      bindtap={off ? undefined : onTap}
    >
      {busy ? <Spinner size={12} color={fg} /> : icon ? <Icon name={icon} color={fg} size={14} /> : null}
      <text className={`BtnText L1 ${icon || busy ? 'BtnText-icon' : ''}`} text-maxline="1" style={{ color: fg }}>
        {label}
      </text>
    </view>
  );
}

export function IconBtn({
  icon,
  onTap,
  active,
  size = 28,
  color,
  title,
}: {
  icon: IconName;
  onTap: () => void;
  active?: boolean;
  size?: number;
  color?: string;
  title?: string;
}) {
  const p = usePalette();
  const { hover, pressed, bind } = useHover();
  return (
    <view
      {...bind}
      className={`IconBtn ${hover ? 'IconBtn-hover' : ''} ${active ? 'IconBtn-active' : ''} ${pressed ? 'Pressed-icon' : ''}`}
      style={{ width: `${size}px`, height: `${size}px` }}
      bindtap={onTap}
      accessibility-label={title}
    >
      <Icon name={icon} color={active ? p.accent : color ?? p.text2} size={Math.round(size * 0.57)} />
    </view>
  );
}

/** Design preview only (`toolhover`): draw toolbar buttons with this label as hovered. */
let previewHoverLabel = '';
export function setPreviewHover(label: string) {
  previewHoverLabel = label;
}

/**
 * A button in a message's hover toolbar (react, reply, edit…). Highlights and brightens
 * on hover, presses in on click, and names its action in a small label above it.
 */
export function ToolBtn({
  icon,
  label,
  onTap,
  color,
  size = 15,
  emoji,
}: {
  icon?: IconName;
  label: string;
  onTap: () => void;
  color?: string;
  size?: number;
  /** An emoji instead of an icon (quick reactions). */
  emoji?: string;
}) {
  const p = usePalette();
  const h = useHover();
  const { pressed, bind } = h;
  const hover = h.hover || (!!previewHoverLabel && previewHoverLabel === label);
  // Lynx needs a definite width for a box placed outside its parent.
  const tipW = Math.round(label.length * 6.4 + 18);
  return (
    <view
      {...bind}
      className={`SbTool ${emoji ? 'SbToolEmoji' : ''} ${hover ? 'SbTool-hover' : ''} ${pressed ? 'Pressed-icon' : ''}`}
      accessibility-element
      accessibility-label={label}
      bindtap={onTap}
    >
      {emoji ? <text className="SbToolEmojiText">{emoji}</text> : icon ? <Icon name={icon} color={hover && !color ? p.accent : color ?? p.text2} size={size} /> : null}
      {hover ? (
        <view className={`ToolTip ${mo('enter-fade')}`} style={{ width: `${tipW}px`, left: `${Math.round((emoji ? 30 : 28) / 2 - tipW / 2)}px` }}>
          <text className="ToolTipText">{label}</text>
        </view>
      ) : null}
    </view>
  );
}

let fieldSeq = 0;

/** Focus an input by id with the documented `focus` method. */
export function focusField(id: string) {
  lynx.createSelectorQuery().select(`#${id}`).invoke({ method: 'focus' }).exec();
}

/**
 * Single-line behaviour for a Lynx <input>.
 *
 * Lynx documents <input> as single-line, with Enter firing `confirm`. This
 * desktop host instead inserts a line break on Enter and does not move focus
 * on Tab. So: Enter and Tab are read from the documented PC `keydown` event,
 * and as a fallback any line break or tab character that still reaches the
 * value is stripped (through `setValue`) and treated as that key. One key
 * press can arrive by both routes; the second is ignored.
 */
export function useLineInput(
  id: string,
  opts: { onInput: (v: string) => void; onConfirm?: () => void; onTab?: (back: boolean) => void },
) {
  const o = useRef(opts);
  o.current = opts;
  const last = useRef({ key: '', at: 0 });
  const once = (key: string, f: () => void) => {
    const now = Date.now();
    if (last.current.key === key && now - last.current.at < 150) return;
    last.current = { key, at: now };
    f();
  };
  const confirm = () => once('Enter', () => o.current.onConfirm?.());
  const tab = (back: boolean) => once('Tab', () => o.current.onTab?.(back));
  return {
    bindinput: (e: any) => {
      const raw = String(e?.detail?.value ?? '');
      if (!/[\r\n\t]/.test(raw)) return o.current.onInput(raw);
      const clean = raw.replace(/[\r\n\t]/g, '');
      lynx.createSelectorQuery().select(`#${id}`).invoke({ method: 'setValue', params: { value: clean } }).exec();
      o.current.onInput(clean);
      if (/\t/.test(raw)) tab(false);
      else confirm();
    },
    bindconfirm: confirm,
    bindkeydown: (e: any) => {
      const key = e?.key ?? e?.detail?.key;
      if (key === 'Enter') confirm();
      else if (key === 'Tab') tab(!!(e?.shiftKey ?? e?.detail?.shiftKey));
    },
  };
}

export function Field({
  id,
  icon,
  placeholder,
  type,
  defaultValue,
  autoFocus,
  quiet,
  invalid,
  onInput,
  onConfirm,
  next,
  prev,
}: {
  id?: string;
  icon?: IconName;
  placeholder: string;
  type?: 'text' | 'password' | 'email';
  defaultValue?: string;
  /** Focus once after mount (via the input's documented `focus` method). */
  autoFocus?: boolean;
  /** Filled, borderless variant used in the sidebar. */
  quiet?: boolean;
  invalid?: boolean;
  onInput: (v: string) => void;
  onConfirm?: () => void;
  /** Ids of the fields Tab and Shift-Tab move to. */
  next?: string;
  prev?: string;
}) {
  const p = usePalette();
  const [focus, setFocus] = useState(false);
  const ref = useRef(id ?? `field-${++fieldSeq}`);
  const line = useLineInput(ref.current, {
    onInput,
    onConfirm,
    onTab: (back) => {
      const to = back ? prev : next;
      if (to) focusField(to);
    },
  });
  useEffect(() => {
    // `default-value` is not applied by every Lynx host, so seed the value
    // through the input's documented setValue method once it exists.
    const q = () => lynx.createSelectorQuery().select(`#${ref.current}`);
    const t1 = defaultValue ? setTimeout(() => q().invoke({ method: 'setValue', params: { value: defaultValue } }).exec(), 30) : null;
    const t2 = autoFocus ? setTimeout(() => q().invoke({ method: 'focus' }).exec(), MOTION.base) : null;
    return () => {
      if (t1) clearTimeout(t1);
      if (t2) clearTimeout(t2);
    };
  }, []);
  return (
    <view className={`Field ${quiet ? 'Field-quiet' : ''} ${focus ? 'Field-focus' : ''} ${invalid ? 'Field-invalid' : ''}`}>
      {icon ? <Icon name={icon} color={focus ? p.text : p.text3} size={14} /> : null}
      <input
        id={ref.current}
        className={`FieldInput ${icon ? 'FieldInput-icon' : ''}`}
        placeholder={placeholder}
        type={type ?? 'text'}
        default-value={defaultValue}
        confirm-type={onConfirm ? 'go' : 'done'}
        {...line}
        bindfocus={() => setFocus(true)}
        bindblur={() => setFocus(false)}
      />
    </view>
  );
}

/**
 * A tick that grows in when it goes on and shrinks away when it goes off. One that is on from the start
 * is simply there.
 */
export function Tick({ on, round }: { on: boolean; /** In a style card's circle. */ round?: boolean }) {
  const p = usePalette();
  const { mounted } = usePresence(on, MOTION.fast);
  const start = useRef(on);
  if (!on) start.current = false;
  if (!mounted) return null;
  return (
    <view className={`TickFill ${round ? 'TickFill-round' : ''} ${!on ? mo('exit-tick') : start.current ? '' : mo('enter-tick')}`}>
      <Icon name="check" color={p.onAccent} size={11} stroke={3} />
    </view>
  );
}

export function Checkbox({ on, onChange, label, hint }: { on: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  const p = usePalette();
  return (
    <view className="Check" bindtap={() => onChange(!on)}>
      <view className="CheckBox">
        <Tick on={on} />
      </view>
      <view className="CheckCopy">
        <text className="CheckLabel">{label}</text>
        {hint ? (
          <text className="CheckHint" style={{ color: p.text2 }}>
            {hint}
          </text>
        ) : null}
      </view>
    </view>
  );
}

export function Tabs<T extends string>({
  value,
  options,
  onChange,
  className,
}: {
  value: T;
  options: { value: T; label: string; /** A small mark: something is there already. */ dot?: boolean }[];
  onChange: (v: T) => void;
  /** Extra class for the strip (e.g. a fixed width). */
  className?: string;
}) {
  // One highlight slides between the options. It takes each one's measured size, so it always sits
  // exactly behind the label; until they are measured, the chosen option draws its own.
  const [widths, setWidths] = useState<Record<string, number>>({});
  const at = options.findIndex((o) => o.value === value);
  const known = at >= 0 && options.every((o) => widths[o.value] > 0);
  const x = known ? options.slice(0, at).reduce((n, o) => n + widths[o.value], 0) : 0;
  return (
    <view className={`Tabs ${options.length > 3 && isCompact() ? 'Tabs-many' : ''} ${className ?? ''}`}>
      {known ? <view className={`TabThumb ${reducedMotion ? 'TabThumb-still' : ''}`} style={{ width: `${widths[value]}px`, transform: `translateX(${x}px)` }} /> : null}
      {options.map((o) => (
        <view
          key={o.value}
          className={`Tab ${value === o.value && !known ? 'Tab-on' : ''}`}
          bindtap={() => onChange(o.value)}
          bindlayoutchange={(e: any) => {
            const w = e?.detail?.width;
            if (typeof w === 'number' && w > 0) setWidths((all) => (Math.abs((all[o.value] ?? 0) - w) < 0.1 ? all : { ...all, [o.value]: w }));
          }}
        >
          <text className={`TabText L1 ${value === o.value ? 'TabText-on' : ''}`} text-maxline="1">{o.label}</text>
          {o.dot ? <view className="TabDot" /> : null}
        </view>
      ))}
    </view>
  );
}

/** Small attribute label, e.g. "Members only". */
export function Chip({ label, tone: t = 'neutral' }: { label: string; tone?: 'neutral' | 'warn' }) {
  return (
    <view className={`Chip Chip-${t}`}>
      <text className={`ChipText ChipText-${t}`}>{label}</text>
    </view>
  );
}

/** Something of a known height that opens and closes in a form: the rest moves with it. */
export function Fold({ open, height, children }: { open: boolean; height: number; children: any }) {
  const { mounted, state } = usePresence(open, 200);
  const [up, setUp] = useState(false);
  useEffect(() => {
    if (!mounted || state === 'exit') return setUp(false);
    let live = true;
    // Two frames: the first draws it closed, which is what the transition starts from.
    nextFrame(() => nextFrame(() => live && setUp(true)));
    return () => {
      live = false;
    };
  }, [mounted, state]);
  if (!mounted) return null;
  const on = up && state !== 'exit';
  return (
    <view className="Fold" style={{ height: `${on ? height : 0}px`, opacity: on ? 1 : 0, transition: reducedMotion ? 'none' : 'height 200ms cubic-bezier(0.2, 0, 0, 1), opacity 160ms linear' }}>
      {children}
    </view>
  );
}

/** Says how tall its contents want to be. `lifted`: whatever the size of the box around it, which would squeeze them. */
function Measured({ lifted, onHeight, children }: { lifted: boolean; onHeight: (h: number) => void; children: any }) {
  return (
    <view className={lifted ? 'MeasureRoom' : 'MeasureFlow'}>
      <view
        className="MeasureIn"
        bindlayoutchange={(e: any) => {
          const h = e?.detail?.height;
          if (typeof h === 'number' && h > 0) onHeight(h);
        }}
      >
        {children}
      </view>
    </view>
  );
}

/**
 * A row in a list that folds away and comes back, with the rows below moving along. Its height is
 * measured, so it can hold anything. `children` is told whether it is unfolding (no entrance of its
 * own then). At rest it takes no part in the layout.
 */
export function Collapse({ open, children }: { open: boolean; children: (unfolding: boolean) => any }) {
  const { mounted } = usePresence(open, 240);
  // null: as tall as what is in it.
  const [size, setSize] = useState<number | null>(open ? null : 0);
  const tall = useRef(0);
  const was = useRef(open);
  const turned = useRef(false);
  const goal = useRef(open);
  goal.current = open;
  const grow = () => nextFrame(() => nextFrame(() => goal.current && setSize((n) => (n === null ? n : tall.current))));
  useEffect(() => {
    if (was.current === open) return;
    was.current = open;
    turned.current = true;
    if (reducedMotion) return setSize(open ? null : 0);
    if (open) {
      if (tall.current) grow();
      const t = setTimeout(() => setSize(null), 280);
      return () => clearTimeout(t);
    }
    if (tall.current) {
      setSize(tall.current);
      nextFrame(() => nextFrame(() => !goal.current && setSize(0)));
    } else setSize(0);
  }, [open]);
  if (!mounted) return null;
  return (
    <view
      className="Collapse"
      style={size === null ? { opacity: 1 } : { height: `${size}px`, opacity: size ? 1 : 0, transition: reducedMotion ? 'none' : 'height 200ms cubic-bezier(0.2, 0, 0, 1), opacity 160ms linear' }}
    >
      <Measured
        lifted={size !== null}
        onHeight={(h) => {
          if (size !== null && h < tall.current) return;
          const first = !tall.current;
          tall.current = h;
          if (first && turned.current && goal.current) grow();
        }}
      >
        {children(turned.current || was.current !== open || size === 0)}
      </Measured>
    </view>
  );
}

/**
 * Contents that change height smoothly (switching between two forms in a window). `at` names what is
 * showing: each has its own box, so its height is its own and not the old one's.
 */
export function Resizing({ at, children }: { at: string; children: any }) {
  const [h, setH] = useState(0);
  return (
    <view className="Collapse" style={h ? { height: `${h}px`, transition: reducedMotion ? 'none' : 'height 220ms cubic-bezier(0.2, 0, 0, 1)' } : {}}>
      <Measured key={at} lifted={h > 0} onHeight={(n) => setH((x) => (Math.abs(x - n) < 0.5 ? x : n))}>
        {children}
      </Measured>
    </view>
  );
}

/** The heading of a message's menu: who, and how it starts. */
export const heldTitle = (who: string, text?: string | null) => {
  const line = (text ?? '').replace(/\s+/g, ' ').trim();
  return line ? `${who}: ${line}` : who;
};

export type SheetAction = { icon: IconName; label: string; onTap: () => void; danger?: boolean; accent?: boolean };

/**
 * Phones: what a long press on a message opens, as in other chat apps. A row of
 * quick reactions, then the actions, sliding up from the bottom. Tapping outside
 * or choosing anything closes it.
 */
export function ActionSheet({
  open,
  title,
  reactions,
  onReact,
  onMoreEmoji,
  actions,
  onClose,
}: {
  open: boolean;
  /** What it is for: the message, channel or server held down (the sheet may cover it). */
  title?: string;
  reactions?: string[];
  onReact?: (emoji: string) => void;
  onMoreEmoji?: () => void;
  actions: SheetAction[];
  /** `true` when an item was chosen (closes at once); without it, a tap on the dimmed area. */
  onClose: (chosen?: boolean) => void;
}) {
  const p = usePalette();
  const { mounted, state } = usePresence(open, MOTION.base);
  // Drag the sheet down to close it; it then leaves from where the finger let go.
  const [dragged, setDragged] = useState(false);
  useEffect(() => {
    if (open) setDragged(false);
  }, [open]);
  // What it showed stays while it leaves; callers have nothing for it by then.
  const last = useRef({ title, reactions, more: !!onMoreEmoji, actions });
  if (open) last.current = { title, reactions, more: !!onMoreEmoji, actions };
  const shown = last.current;
  const drag = useSheetDrag({
    on: isTouch(),
    onClose: () => {
      setDragged(true);
      onClose();
    },
  });
  useScrimOn('bars', open);
  useBackClose(open, () => onClose());
  const leaving = state === 'exit';
  useBarSheet(!mounted ? null : !leaving ? 'enter' : dragged ? 'dragged' : 'exit');
  if (!mounted) return null;
  const out = leaving && dragged;
  const pick = (f?: () => void) => () => {
    if (!open || !f) return;
    onClose(true);
    f();
  };
  return (
    <view className="ActScrimWrap">
      <view {...drag.scrim} className={`ActScrim ${out ? '' : mo(leaving ? 'exit-fade' : 'enter-fade')}`} bindtap={() => onClose()} />
      <view {...drag.sheet} {...drag.wrap} className={`ActSheet ${out ? '' : mo(leaving ? 'exit-sheet' : 'enter-sheet')}`} catchtap={() => {}}>
        <view className="ActGrab" />
        {shown.title ? (
          <text className="ActTitle L1" text-maxline="1">
            {shown.title}
          </text>
        ) : null}
        {shown.reactions?.length && onReact ? (
          <view className="ActReacts">
            {shown.reactions.map((e) => (
              <view key={e} className="ActReact" accessibility-label={`React ${e}`} bindtap={pick(() => onReact(e))}>
                <text className="ActReactEmoji">{e}</text>
              </view>
            ))}
            {shown.more ? (
              <view className="ActReact" accessibility-label="More emoji" bindtap={pick(onMoreEmoji)}>
                <Icon name="plus" color={p.text2} size={20} />
              </view>
            ) : null}
          </view>
        ) : null}
        <view className="ActList">
          {shown.actions.map((a, i) => (
            <view key={a.label} className={`ActRow ${i ? 'ActRow-sep' : ''}`} accessibility-label={a.label} bindtap={pick(a.onTap)}>
              <text className={`ActLabel ${a.danger ? 'ActLabel-danger' : ''}`}>{a.label}</text>
              <Icon name={a.icon} color={a.danger ? p.danger : a.accent ? p.accent : p.text2} size={20} />
            </view>
          ))}
        </view>
      </view>
    </view>
  );
}
