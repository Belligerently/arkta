// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// What deserves a desktop notification. Pure functions, so the rules are testable;
// App.tsx calls them before handing each event to its reducer. The host shows a
// notification only while the window isn't focused.
import { mdPlain } from './markdown';
import { displayName, mentionsNick, roomTitle, type State } from './model';
import { dmTitle, notifies, pingsMe, readable, type SbState } from './sbmodel';
import type { BackendEvent } from './xmpp';

export type NotifyMode = 'off' | 'names' | 'text';

export interface Notice {
  platform: 'xmpp' | 'spacebar';
  /** XMPP: the bare JID or room; Spacebar: the channel id. */
  target: string;
  title: string;
  body: string;
}

const clip = (t: string, n = 180) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/** XMPP: every DM, and room messages that name your nickname. Never history or your own. */
export function xmppNotice(s: State, ev: BackendEvent, mode: NotifyMode): Notice | null {
  if (mode === 'off' || !s.signedIn) return null;
  if (ev.type === 'message_received') {
    // Offline/delayed delivery and your own messages from another device
    // (sent carbons) never notify. Server history arrives as `history`, not here.
    // Corrections of a message you were already told about don't notify again.
    if (ev.delayed || ev.own || ev.replace || !ev.body.trim()) return null;
    // A room occupant's private message is its own conversation (full JID).
    const jid = ev.muc_pm ? ev.from : ev.from.split('/')[0];
    const name = displayName(s, jid);
    const text = ev.attachment && ev.body.trim() === ev.attachment.url ? `Sent ${ev.attachment.name ?? 'a file'}` : mdPlain(ev.body, true);
    return { platform: 'xmpp', target: jid, title: name, body: mode === 'text' ? clip(text) : 'New message' };
  }
  if (ev.type === 'room_message') {
    if (ev.own || ev.delayed || ev.replace) return null;
    const nick = s.rooms[ev.room]?.nick;
    if (!mentionsNick(ev.body, nick)) return null;
    return {
      platform: 'xmpp',
      target: ev.room,
      title: `${ev.nick} in ${roomTitle(s, ev.room)}`,
      body: mode === 'text' ? clip(mdPlain(ev.body, true)) : 'Mentioned you',
    };
  }
  return null;
}

/** Spacebar: pings (DMs, @you, allowed @everyone and role pings), and every message where you turned that on. Mutes apply. */
export function sbNotice(s: SbState, ev: BackendEvent, mode: NotifyMode): Notice | null {
  if (mode === 'off' || !s.signedIn || ev.type !== 'sb_message' || ev.client_id) return null;
  const m = ev.message;
  if (m.own || !notifies(s, m)) return null;
  const who = m.author.display_name || m.author.username;
  const dm = s.dms.find((d) => d.id === m.channel_id);
  let where = '';
  if (dm) where = dm.recipients.length > 1 ? ` in ${dmTitle(dm)}` : '';
  else {
    for (const g of s.guilds) {
      const c = g.channels?.find((x) => x.id === m.channel_id);
      if (c) {
        where = ` in #${c.name ?? 'channel'} (${g.name})`;
        break;
      }
    }
  }
  const text = readable(m.content, s, [m.author, ...(m.mentions ?? [])]).trim() || (m.attachments.length ? 'Sent a file' : 'New message');
  return { platform: 'spacebar', target: m.channel_id, title: `${who}${where}`, body: mode === 'text' ? clip(text) : dm || !pingsMe(s, m) ? 'New message' : 'Mentioned you' };
}
