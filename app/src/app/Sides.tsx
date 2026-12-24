// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// The buttons that take you to another platform's screens. Which platform an account belongs to
// is in accounts.ts.

import { Icon, mo, useHover, usePalette } from './ui';
import type { IconName } from './icons';
import { SIDE_NAME } from './accounts';
import type { Platform } from './xmpp';

export const SIDE_ICON: Record<Platform, IconName> = { xmpp: 'at', spacebar: 'hash', harmony: 'music' };

export interface SideLink {
  id: Platform;
  /** Something there mentions you. */
  unread: boolean;
}

/** The other two, for a menu. */
export const otherSides = (here: Platform): Platform[] => (['xmpp', 'spacebar', 'harmony'] as const).filter((p) => p !== here);

export function SideButton({ to, className, onGo }: { to: SideLink; className?: string; onGo: (p: Platform) => void }) {
  const p = usePalette();
  const { hover, pressed, bind } = useHover();
  const name = SIDE_NAME[to.id];
  return (
    <view
      {...bind}
      className={`RailSwitch ${className ?? ''} ${hover ? 'RailSwitch-hover' : ''} ${pressed ? 'Pressed-icon' : ''}`}
      bindtap={() => onGo(to.id)}
      accessibility-element
      accessibility-label={`Switch to ${name}${to.unread ? ', new mentions' : ''}`}
    >
      <Icon name={SIDE_ICON[to.id]} color={hover ? p.text : p.text2} size={15} />
      <text className="RailSwitchText">{name.toUpperCase()}</text>
      {to.unread ? <view className={`SideSwitchDot ${mo('enter-badge')}`} /> : null}
    </view>
  );
}
