// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Your custom status: an emoji, some words, and when it goes away.

import { useRef, useState } from '@lynx-js/react';
import { hideKeyboard } from './gestures';
import { Btn, Field, Fold, Icon, isTouch, usePalette } from './ui';
import { SheetFrame } from './SbSheets';
import { Picks } from './SbExtras';
import type { Command } from './xmpp';
import type { SbAction, SbState } from './sbmodel';

export type ClearAfter = 'keep' | 'never' | '30m' | '1h' | '4h' | 'today';

/** When a status set now goes away (ms), or undefined for never. */
export function clearsAt(after: ClearAfter, now: number, old?: number | null): number | undefined {
  if (after === 'keep') return old ?? undefined;
  if (after === 'never') return undefined;
  if (after === 'today') {
    const d = new Date(now);
    d.setHours(24, 0, 0, 0);
    return d.getTime();
  }
  return now + { '30m': 30, '1h': 60, '4h': 240 }[after] * 60000;
}

/** "at 14:05", "tomorrow at 09:00", or a date. */
export function atLabel(ms: number, now: number): string {
  const d = new Date(ms);
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((day(ms) - day(now)) / 86400000);
  // Midnight tonight reads better as the end of today.
  if (days === 1 && time === '00:00') return 'at the end of today';
  return days <= 0 ? `at ${time}` : days === 1 ? `tomorrow at ${time}` : `on ${d.toLocaleDateString()}`;
}

export function StatusSheet({ s, exiting, onClose, command, act, picker }: { s: SbState; exiting: boolean; onClose: () => void; command: (c: Command) => void; act: (a: SbAction) => void; /** The app's emoji panel. */ picker: (onPick: (emoji: string) => void, onClose: () => void) => any }) {
  const p = usePalette();
  // As it was when the sheet opened: clearing it must not empty the form while it leaves.
  const [old] = useState(s.settings?.custom ?? null);
  const text = useRef(old?.text ?? '');
  const [emoji, setEmoji] = useState(old?.emoji ?? '');
  const [after, setAfter] = useState<ClearAfter>(old?.expires_at ? 'keep' : 'never');
  const [picking, setPicking] = useState(false);
  const set = (t: string, e: string, end?: number) => {
    command({ type: 'sb_set_custom_status', text: t, ...(e ? { emoji: e } : {}), ...(end ? { expires_at: end } : {}) });
    const custom = t || e ? { text: t, emoji: e || null, expires_at: end ?? null } : null;
    // Shown at once. (Before the settings have loaded, the backend's answer brings it.)
    if (s.settings) act({ t: 'event', ev: { type: 'sb_settings', settings: { ...s.settings, custom } } });
    onClose();
  };
  const save = () => {
    const now = Date.now();
    set(text.current.trim(), emoji, clearsAt(after, now, old?.expires_at));
  };
  const options: { value: ClearAfter; label: string }[] = [
    ...(old?.expires_at ? [{ value: 'keep' as const, label: `Clears ${atLabel(old.expires_at, Date.now())}` }] : []),
    { value: 'never', label: "Don't clear" },
    { value: '30m', label: '30 minutes' },
    { value: '1h', label: '1 hour' },
    { value: '4h', label: '4 hours' },
    { value: 'today', label: 'Today' },
  ];
  return (
    <SheetFrame title="Custom status" exiting={exiting} onClose={onClose} tall>
      <scroll-view className="SbFormScroll" scroll-orientation="vertical">
        <view className="SheetBody SbLeaveBody">
          <view className="StatusRow">
            <view className={`StatusEmoji ${picking ? 'StatusEmoji-on' : ''}`} bindtap={() => (hideKeyboard('sb-status'), setPicking((v) => !v))} accessibility-element accessibility-label={emoji ? `Emoji ${emoji}, change` : 'Add an emoji'}>
              {emoji ? <text className="StatusEmojiText">{emoji}</text> : <Icon name="smile" color={p.text2} size={20} />}
            </view>
            <view className="StatusField">
              <Field id="sb-status" placeholder="What's going on?" defaultValue={old?.text} autoFocus={!old && !isTouch()} onInput={(v) => (text.current = v)} onConfirm={save} />
            </view>
          </view>
          <Fold open={picking} height={312}>
            <view className="StatusPicker">
              {picker(
                (e) => (setEmoji(e), setPicking(false)),
                () => setPicking(false)
              )}
            </view>
          </Fold>
          <Fold open={picking && !!emoji} height={34}>
            <view className="LinkBtn StatusNoEmoji" bindtap={() => (setEmoji(''), setPicking(false))}>
              <text className="LinkText">Remove the emoji</text>
            </view>
          </Fold>
          <text className="LoginLabel">Clear after</text>
          <Picks value={after} options={options} onPick={setAfter} />
          <text className="SetHint">Everyone who shares a server with you can see it, and your friends.</text>
        </view>
      </scroll-view>
      <view className="SbFormFoot">
        <view className="SbFormFootRow">
          {old ? <Btn label="Clear status" kind="danger" onTap={() => set('', '')} /> : <Btn label="Cancel" kind="secondary" onTap={onClose} />}
          <view className="FootGap" />
          <Btn label="Save" onTap={save} />
        </view>
      </view>
    </SheetFrame>
  );
}
