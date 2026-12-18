// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Phones: a picture full screen, as in Discord's app. Pinch or double-tap to zoom, drag to look
// around when zoomed, swipe down to close. The finger is followed on Lynx's main thread (see
// gestures.tsx); only "close" crosses back.

import { runOnBackground, useMainThreadRef, useState } from '@lynx-js/react';
import type { MainThread } from '@lynx-js/types';
import { IconBtn, mo } from './ui';
import { openUrl } from './xmpp';

export type Viewing = { src: string; url?: string | null; name?: string };

let show: ((v: Viewing) => void) | null = null;
/** Whether pictures open in the viewer here (phones) rather than in the browser. */
export const viewerReady = () => !!show;
/** Open a picture in the viewer (or, where there is none, its link in the browser). */
export function viewImage(v: Viewing) {
  if (show) show(v);
  else if (v.url) openUrl(v.url);
}
/** The app root registers how to show the viewer (phones only). */
export function setViewer(f: ((v: Viewing) => void) | null) {
  show = f;
}

type Zoom = {
  s: number;
  x: number;
  y: number;
  // At the start of this touch (or pinch).
  s0: number;
  x0: number;
  y0: number;
  d0: number;
  mx0: number;
  my0: number;
  px: number;
  py: number;
  t: number;
  v: number;
  /** 0 none, 1 pan, 2 pinch, 3 swipe-to-close, 4 maybe a tap. */
  mode: number;
  lastTap: number;
  moved: boolean;
};

export function ImageViewer({ v, width, height, leaving, onClose }: { v: Viewing; width: number; height: number; leaving: boolean; onClose: () => void }) {
  const pic = useMainThreadRef<MainThread.Element | null>(null);
  const bg = useMainThreadRef<MainThread.Element | null>(null);
  const z = useMainThreadRef<Zoom>({ s: 1, x: 0, y: 0, s0: 1, x0: 0, y0: 0, d0: 1, mx0: 0, my0: 0, px: 0, py: 0, t: 0, v: 0, mode: 0, lastTap: 0, moved: false });
  const [swiped, setSwiped] = useState(false);
  const W = width;
  const H = height;
  const close = () => {
    setSwiped(true);
    onClose();
  };

  const apply = (ms: number) => {
    'main thread';
    const el = pic.current;
    const q = z.current;
    if (!el) return;
    el.setStyleProperties({
      transition: ms ? `transform ${ms}ms cubic-bezier(0.2, 0, 0, 1)` : 'none',
      transform: `translate(${q.x}px, ${q.y}px) scale(${q.s})`,
    });
  };
  const shade = (o: number, ms: number) => {
    'main thread';
    const el = bg.current;
    if (el) el.setStyleProperties({ transition: ms ? `opacity ${ms}ms linear` : 'none', opacity: String(o) });
  };
  // Keep a zoomed picture covering the screen: no panning past its edges.
  const clamp = () => {
    'main thread';
    const q = z.current;
    const mx = (W * (q.s - 1)) / 2;
    const my = (H * (q.s - 1)) / 2;
    q.x = Math.max(-mx, Math.min(mx, q.x));
    q.y = Math.max(-my, Math.min(my, q.y));
  };
  const begin = (e: MainThread.TouchEvent) => {
    'main thread';
    const q = z.current;
    const ts = e.touches;
    q.x0 = q.x;
    q.y0 = q.y;
    q.s0 = q.s;
    q.t = Date.now();
    q.v = 0;
    if (ts.length >= 2) {
      const a = ts[0];
      const b = ts[1];
      q.d0 = Math.max(1, Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY));
      q.mx0 = (a.pageX + b.pageX) / 2;
      q.my0 = (a.pageY + b.pageY) / 2;
      q.mode = 2;
      q.moved = true;
    } else if (ts.length === 1) {
      q.px = ts[0].pageX;
      q.py = ts[0].pageY;
      q.mx0 = ts[0].pageX;
      q.my0 = ts[0].pageY;
      q.mode = 4;
      q.moved = false;
    }
  };
  const move = (e: MainThread.TouchEvent) => {
    'main thread';
    const q = z.current;
    const ts = e.touches;
    if (q.mode === 2 && ts.length >= 2) {
      const a = ts[0];
      const b = ts[1];
      const d = Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY);
      q.s = Math.max(1, Math.min(5, (q.s0 * d) / q.d0));
      q.x = q.x0 + ((a.pageX + b.pageX) / 2 - q.mx0);
      q.y = q.y0 + ((a.pageY + b.pageY) / 2 - q.my0);
      clamp();
      apply(0);
      return;
    }
    const t = ts[0];
    if (!t) return;
    const dx = t.pageX - q.mx0;
    const dy = t.pageY - q.my0;
    if (q.mode === 4) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      q.moved = true;
      q.mode = q.s > 1.01 ? 1 : dy > Math.abs(dx) ? 3 : 0;
    }
    const now = Date.now();
    q.v = (t.pageY - q.py) / Math.max(1, now - q.t);
    q.py = t.pageY;
    q.t = now;
    if (q.mode === 1) {
      q.x = q.x0 + dx;
      q.y = q.y0 + dy;
      clamp();
      apply(0);
    } else if (q.mode === 3) {
      q.x = 0;
      q.y = Math.max(0, dy);
      apply(0);
      shade(Math.max(0.2, 1 - q.y / 500), 0);
    }
  };
  const end = (e: MainThread.TouchEvent) => {
    'main thread';
    const q = z.current;
    // Lynx still lists the lifted finger in `touches` here: count the ones still down.
    const gone = e.changedTouches.map((c) => c.identifier);
    const down = e.touches.filter((t) => gone.indexOf(t.identifier) < 0);
    // One finger left after a pinch: carry on as a pan from here.
    if (down.length === 1 && q.mode === 2) {
      q.x0 = q.x;
      q.y0 = q.y;
      q.mx0 = down[0].pageX;
      q.my0 = down[0].pageY;
      q.mode = q.s > 1.01 ? 1 : 0;
      return;
    }
    if (down.length && e.type !== 'touchcancel') return;
    const mode = q.mode;
    q.mode = 0;
    if (mode === 3) {
      if (q.y > 120 || (q.v > 0.6 && q.y > 30)) {
        q.y = H;
        apply(200);
        shade(0, 200);
        runOnBackground(close)();
      } else {
        q.y = 0;
        apply(220);
        shade(1, 220);
      }
      return;
    }
    if (mode === 4 && !q.moved) {
      const now = Date.now();
      if (now - q.lastTap < 300) {
        // Double tap: zoom in on that spot, or back out.
        q.lastTap = 0;
        if (q.s > 1.01) {
          q.s = 1;
          q.x = 0;
          q.y = 0;
        } else {
          q.s = 2.5;
          q.x = (W / 2 - q.mx0) * 1.5;
          q.y = (H / 2 - q.my0) * 1.5;
          clamp();
        }
        apply(240);
      } else q.lastTap = now;
      return;
    }
    if (q.s < 1.02) {
      q.s = 1;
      q.x = 0;
      q.y = 0;
      apply(200);
    }
  };

  const out = leaving && swiped;
  return (
    <view className="Viewer">
      <view main-thread:ref={bg} className={`ViewerBg ${out ? '' : mo(leaving ? 'exit-fade' : 'enter-fade')}`} />
      <view
        className="ViewerStage"
        consume-slide-event={[[-180, 180]]}
        flatten={false}
        main-thread:catchtouchstart={begin}
        main-thread:catchtouchmove={move}
        main-thread:catchtouchend={end}
        main-thread:catchtouchcancel={end}
      >
        <view main-thread:ref={pic} className={`ViewerPic ${out ? '' : mo(leaving ? 'exit-fade' : 'enter-pop')}`}>
          <image src={v.src} mode="aspectFit" className="ViewerImg" />
        </view>
      </view>
      <view className={`ViewerBar ${out ? '' : mo(leaving ? 'exit-fade' : 'enter-fade')}`}>
        <IconBtn icon="x" onTap={onClose} size={40} color="#ffffff" title="Close" />
        <view className="FootGap" />
        {v.url ? <IconBtn icon="external" onTap={() => openUrl(v.url!)} size={40} color="#ffffff" title="Open in browser" /> : null}
      </view>
    </view>
  );
}
