// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// A list whose rows are dragged by their handle to put them in order. The finger is followed on
// Lynx's main thread, like the other gestures (gestures.tsx); React hears about it once, at the end.

import { runOnBackground, useMainThreadRef, useState } from '@lynx-js/react';
import type { MainThread } from '@lynx-js/types';
import { Icon, IconBtn, isTouch, usePalette } from './ui';

const EASE = 'cubic-bezier(0.2, 0, 0, 1)';
const DROP_MS = 150;

type Drag = { i: number; to: number; y0: number; rows: MainThread.Element[] };

/** Every row is `height` tall. The scroll-view around the list needs the class `DragScroll`. */
export function DragList<T>({ items, keyOf, height, render, onMove }: { items: T[]; keyOf: (x: T) => string; height: number; render: (x: T) => any; onMove: (from: number, to: number) => void }) {
  const p = usePalette();
  const box = useMainThreadRef<MainThread.Element | null>(null);
  const st = useMainThreadRef<Drag>({ i: -1, to: -1, y0: 0, rows: [] });
  // A drop changes the keys: new rows, without what the drag did to the old ones.
  const [turn, setTurn] = useState(0);
  const n = items.length;
  const drop = (from: number, to: number) => {
    // After the row has slid into its place.
    setTimeout(() => {
      onMove(from, to);
      setTurn((t) => t + 1);
    }, DROP_MS + 10);
  };
  const handle = (i: number) => ({
    // The list must not scroll with the row.
    'consume-slide-event': [[-180, 180]] as [number, number][],
    flatten: false,
    'main-thread:catchtouchstart': (e: MainThread.TouchEvent) => {
      'main thread';
      const t = e.touches[0];
      if (!t || !box.current) return;
      const s = st.current;
      s.i = i;
      s.to = i;
      s.y0 = t.pageY;
      s.rows = box.current.querySelectorAll('.DragRow');
      s.rows[i]?.setStyleProperties({ 'z-index': '2', opacity: '0.85', transition: 'none' });
    },
    'main-thread:catchtouchmove': (e: MainThread.TouchEvent) => {
      'main thread';
      const t = e.touches[0];
      const s = st.current;
      if (!t || s.i !== i) return;
      const dy = Math.max(-i * height, Math.min((n - 1 - i) * height, t.pageY - s.y0));
      s.rows[i]?.setStyleProperties({ transition: 'none', transform: `translateY(${dy}px)` });
      const to = i + Math.round(dy / height);
      if (to === s.to) return;
      s.to = to;
      // The rows between make room.
      for (let k = 0; k < s.rows.length; k++) {
        if (k === i) continue;
        const y = k > i && k <= to ? -height : k < i && k >= to ? height : 0;
        s.rows[k].setStyleProperties({ transition: `transform 160ms ${EASE}`, transform: `translateY(${y}px)` });
      }
    },
    'main-thread:catchtouchend': () => {
      'main thread';
      const s = st.current;
      if (s.i !== i) return;
      s.i = -1;
      s.rows[i]?.setStyleProperties({ opacity: '1', transition: `transform ${DROP_MS}ms ${EASE}`, transform: `translateY(${(s.to - i) * height}px)` });
      if (s.to !== i) runOnBackground(drop)(i, s.to);
    },
    'main-thread:catchtouchcancel': () => {
      'main thread';
      const s = st.current;
      if (s.i !== i) return;
      s.i = -1;
      for (const r of s.rows) r.setStyleProperties({ opacity: '1', transition: `transform ${DROP_MS}ms ${EASE}`, transform: 'translateY(0px)' });
    },
  });
  return (
    <view main-thread:ref={box} className="DragBox" style={{ height: `${n * height}px` }}>
      {items.map((x, i) => (
        <view key={`${turn}:${keyOf(x)}`} className="DragRow" style={{ height: `${height}px` }}>
          <view {...handle(i)} className="DragGrip" accessibility-element accessibility-label="Drag to move">
            <Icon name="grip" color={p.text2} size={18} />
          </view>
          <view className="DragIn">{render(x)}</view>
          {/* With a mouse, buttons are easier than dragging. */}
          {isTouch() ? null : (
            <view className="DragBtns">
              {i > 0 ? <IconBtn icon="chevronUp" size={24} title="Move up" onTap={() => onMove(i, i - 1)} /> : null}
              {i < n - 1 ? <IconBtn icon="chevronDown" size={24} title="Move down" onTap={() => onMove(i, i + 1)} /> : null}
            </view>
          )}
        </view>
      ))}
    </view>
  );
}
