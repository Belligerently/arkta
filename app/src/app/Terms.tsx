// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// The terms, shown once before anything else (and in Settings › About). The same text is in
// TERMS.md: change both, and raise the version, when it changes.

import { Btn, DragBar, Icon, mo, usePalette } from './ui';
import type { IconName } from './icons';

export const TERMS_VERSION = '1';

export const TERMS: { icon: IconName; title: string; text: string }[] = [
  {
    icon: 'alert',
    title: 'Arkta is experimental',
    text: 'It is alpha software. Things can break, look wrong, lose messages or stop working after an update. Don\'t rely on it for anything important.',
  },
  {
    icon: 'shield',
    title: 'You use it at your own risk',
    text: 'Arkta comes with no warranty of any kind. As far as the law allows, the people who make it are not responsible for any loss or damage that comes from using it. That includes lost data, account problems, and what happens on the servers you connect to.',
  },
  {
    icon: 'users',
    title: 'Other people run the servers',
    text: 'XMPP servers and Spacebar instances have their own rules and privacy policies. The Arkta project doesn\'t run them, and isn\'t responsible for what others send you there.',
  },
  {
    icon: 'info',
    title: 'It is free software',
    text: 'Arkta is licensed under the GNU General Public License, version 3 or later (GPL-3.0). You may use, study, share and change it under that licence. Accepting this doesn\'t limit any of the rights the GPL gives you.',
  },
];

export function TermsText() {
  const p = usePalette();
  return (
    <view className="Col">
      {TERMS.map((t) => (
        <view key={t.title} className="TermRow">
          <view className="TermIcon">
            <Icon name={t.icon} color={p.text2} size={16} />
          </view>
          <view className="TermCopy">
            <text className="TermTitle">{t.title}</text>
            <text className="TermText">{t.text}</text>
          </view>
        </view>
      ))}
    </view>
  );
}

/** The whole window, before signing in. */
export function TermsScreen({ compact, onAccept }: { compact: boolean; onAccept: () => void }) {
  return (
    <view className={`Terms ${mo('enter-fade')}`}>
      <view className="TermsDrag">
        <DragBar className="DragFill" />
      </view>
      <scroll-view className="TermsScroll" scroll-orientation="vertical">
        <view className="TermsMid">
          <view className={`TermsBody ${compact ? 'TermsBody-phone' : ''}`}>
          <text className="TermsHead">Before you start</text>
          <TermsText />
        </view>
        </view>
      </scroll-view>
      <view className="TermsFoot">
        <view className={`TermsFootIn ${compact ? 'TermsBody-phone' : ''}`}>
          <text className="TermsNote">You can read this again in Settings › About. If you don't agree, close Arkta.</text>
          <Btn label="I accept" full={compact} onTap={onAccept} />
        </view>
      </view>
    </view>
  );
}
