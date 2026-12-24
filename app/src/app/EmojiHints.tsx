// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Emoji offered above the message box while their name is typed (":thu…"), on both kinds of account.

import type { EmojiHint } from './sbmodel';
import { mo } from './ui';

export function EmojiHints({ q, list, onPick, picture }: { q: string; list: EmojiHint[]; onPick: (h: EmojiHint) => void; /** A server's own emoji, drawn. */ picture?: (h: EmojiHint) => any }) {
  return (
    <view className={`SbMentions ${mo('enter-fade')}`}>
      <text className="SbMentionsHead">EMOJI MATCHING :{q.toUpperCase()}</text>
      {list.map((h) => (
        // `ignore-focus`: the box stays focused, so a phone's keyboard stays up.
        <view key={h.id ?? h.emoji} className="SbMention" bindtap={() => onPick(h)} accessibility-element accessibility-label={`Emoji ${h.name}`} ignore-focus>
          <view className="SbHintPic">{h.emoji ? <text className="SbHintEmoji">{h.emoji}</text> : picture?.(h)}</view>
          <text className="SbMentionName L1" text-maxline="1">
            :{h.name}:
          </text>
        </view>
      ))}
    </view>
  );
}
