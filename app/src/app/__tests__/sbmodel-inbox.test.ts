// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { describe, expect, it } from '@rstest/core';
import {
  ackTarget,
  inboxUnread,
  stamp,
  memberPerms,
  mentionCandidates,
  mentionsYou,
  readable,
  readableParts,
  sbInitial,
  sbReduce,
  sbTimeline,
  totalMentions,
  type SbMsg,
  type SbState,
} from '../sbmodel.js';
import type { BackendEvent, SbGuild, SbMessage, SbUser } from '../xmpp.js';

const ev = (s: SbState, e: BackendEvent) => sbReduce(s, { t: 'event', ev: e });
const me: SbUser = { id: '1', username: 'me', display_name: 'Me' };
const ana: SbUser = { id: '2', username: 'ana', display_name: 'Ana' };
const guild: SbGuild = {
  id: '7',
  name: 'Club',
  owner_id: '9',
  channels: [
    { id: '10', guild_id: '7', kind: 0, name: 'general', position: 0, recipients: [], last_message_id: '105' },
    { id: '11', guild_id: '7', kind: 0, name: 'rules', position: 1, recipients: [], last_message_id: '300' },
  ],
  roles: [
    { id: '7', name: '@everyone', color: 0, position: 0, hoist: false, permissions: String((1 << 10) | (1 << 11)) },
    { id: '50', name: 'Mods', color: 0, position: 2, hoist: false, permissions: String(1 << 13) },
    // Pin Messages (bit 51) is above 32 bits.
    { id: '51', name: 'Pinners', color: 0, position: 1, hoist: false, permissions: '2251799813685248' },
    { id: '52', name: 'Admins', color: 0, position: 3, hoist: false, permissions: '8' },
  ],
};
const dm = { id: '20', kind: 1, position: 0, recipients: [ana], last_message_id: '210' };
const base = {
  ...sbInitial,
  signedIn: true,
  me,
  guilds: [guild],
  dms: [dm],
  view: '7',
  active: '10',
  members: { '7': { '1': { guild_id: '7', user: me, roles: ['50'] } } },
} as SbState;
const sm = (content: string, extra: Partial<SbMsg> = {}): SbMsg => ({
  key: 'k',
  id: '100',
  author: ana,
  own: false,
  content,
  ts: 0,
  edited: false,
  attachments: [],
  status: 'sent',
  ...extra,
});
const wire = (id: string, channel: string, content: string): SbMessage => ({
  id,
  channel_id: channel,
  author: ana,
  own: false,
  content,
  timestamp: 1_000_000 + Number(id),
  edited: false,
  attachments: [],
});

describe('Pings', () => {
  it('a message mentions you by name, @everyone, or a role you have, even when you wrote it', () => {
    expect(mentionsYou(base, sm('hi <@1>'), '7')).toBe(true);
    expect(mentionsYou(base, sm('hi <@!1>'), '7')).toBe(true);
    expect(mentionsYou(base, sm('note to self <@1>', { author: me, own: true }), '7')).toBe(true);
    expect(mentionsYou(base, sm('hi <@2>'), '7')).toBe(false);
    expect(mentionsYou(base, sm('@here lunch'), '7')).toBe(true);
    // The instance said @everyone didn't ping (no permission): no highlight.
    expect(mentionsYou(base, sm('@everyone lunch', { everyone: false }), '7')).toBe(false);
    expect(mentionsYou(base, sm('mail x@everyone.example'), '7')).toBe(false);
    expect(mentionsYou(base, sm('<@&50> please look'), '7')).toBe(true);
    expect(mentionsYou(base, sm('<@&50> please look', { roles: [] }), '7')).toBe(false);
    expect(mentionsYou(base, sm('<@&51> please look'), '7')).toBe(false);
  });

  it('splits mentions out of the text, readable', () => {
    const s = { ...base, users: { '2': ana } };
    const parts = readableParts('hey <@1> and <@2>, see <#11> <@&50> @everyone <:lynx:800>', s, [], '7');
    expect(parts.map((p) => [p.text, p.kind ?? '', !!p.me])).toEqual([
      ['hey ', '', false],
      ['@Me', 'user', true],
      [' and ', '', false],
      ['@Ana', 'user', false],
      [', see ', '', false],
      ['#rules', 'chan', false],
      [' ', '', false],
      ['@Mods', 'role', true],
      [' ', '', false],
      ['@everyone', 'all', true],
      [' ', '', false],
      [':lynx:', 'emoji', false],
    ]);
    expect(readable('a <@2> b', s)).toBe('a @Ana b');
    expect(readableParts('plain', s)).toEqual([{ text: 'plain' }]);
  });

  it('a message that pings you gets its own group', () => {
    const msgs = [sm('one', { key: 'a', id: '101', ts: 1 }), sm('<@1> two', { key: 'b', id: '102', ts: 2 }), sm('three', { key: 'c', id: '103', ts: 3 })];
    expect(sbTimeline(msgs, 10).filter((x) => x.t === 'group').length).toBe(1);
    const split = sbTimeline(msgs, 10, null, (m) => mentionsYou(base, m, '7')).filter((x) => x.t === 'group');
    expect(split.map((g) => (g.t === 'group' ? g.msgs.map((m) => m.key).join('') : ''))).toEqual(['a', 'b', 'c']);
  });

  it('you can @ yourself, after everyone else', () => {
    const s = { ...base, members: { '7': { '1': { guild_id: '7', user: me, roles: [] }, '2': { guild_id: '7', user: ana, roles: [] } } } } as SbState;
    expect(mentionCandidates(s, '10', '').map((u) => u.id)).toEqual(['2', '1']);
    expect(mentionCandidates(s, '10', 'me').map((u) => u.id)).toEqual(['1']);
  });
});

describe('Inbox', () => {
  const s = {
    ...base,
    chans: {
      '10': { messages: [], loaded: false, loading: false, complete: false, unread: 2 },
      '11': { messages: [sm('x', { id: '305' })], loaded: true, loading: false, complete: false, unread: 1 },
      '20': { messages: [], loaded: false, loading: false, complete: false, unread: 1, mentions: 1 },
    },
  } as SbState;

  it('lists unread channels, pings first, leaving out the one you are reading', () => {
    expect(inboxUnread(s).map((r) => r.channel.id)).toEqual(['20', '11']);
    expect(inboxUnread({ ...s, hidden: true }).map((r) => r.channel.id)).toEqual(['20', '11', '10']);
    expect(totalMentions(s)).toBe(1);
  });

  it("leaves out channels you can't view, and their pings", () => {
    const secret = { id: '12', guild_id: '7', kind: 0, name: 'staff', position: 2, recipients: [], last_message_id: '400', overwrites: [{ id: '7', kind: 0, allow: '0', deny: String(1 << 10) }] };
    const g = { ...guild, channels: [...guild.channels!, secret] };
    const h = { ...s, guilds: [g], chans: { ...s.chans, '12': { messages: [], loaded: false, loading: false, complete: false, unread: 5, mentions: 1 } } } as SbState;
    expect(inboxUnread(h).map((r) => r.channel.id)).toEqual(['20', '11']);
    expect(totalMentions(h)).toBe(1);
  });

  it('marks read up to the newest message known', () => {
    expect(ackTarget(s, '11', guild.channels![1])).toBe('305');
    expect(ackTarget(s, '10', guild.channels![0])).toBe('105');
    const r = ev(s, { type: 'sb_ack', channel_id: '11', message_id: '305' });
    expect(r.chans['11'].unread).toBe(0);
  });

  it('pages mentions, oldest last, and forgets them when closed', () => {
    let x = sbReduce(base, { t: 'mentions', before: null });
    expect(x.mentionList?.messages).toBe(null);
    const page = Array.from({ length: 25 }, (_, i) => wire(String(500 - i), '10', `<@1> ${i}`));
    x = ev(x, { type: 'sb_mentions', before: null, messages: page });
    expect([x.mentionList?.messages?.length, x.mentionList?.done, x.mentionList?.messages?.[0].channel]).toEqual([25, false, '10']);
    x = sbReduce(x, { t: 'mentions', before: '476' });
    expect(x.mentionList?.more).toBe(true);
    x = ev(x, { type: 'sb_mentions', before: '476', messages: [wire('476', '10', 'dup'), wire('470', '11', '<@1>')] });
    expect([x.mentionList?.messages?.length, x.mentionList?.done, x.mentionList?.more]).toEqual([26, true, false]);
    x = ev(x, { type: 'sb_mentions', before: null, messages: [], error: 'nope' });
    expect(x.mentionList?.error).toBe('nope');
    expect(sbReduce(x, { t: 'mentions', close: true }).mentionList).toBe(null);
    // An answer after closing is dropped.
    expect(ev({ ...x, mentionList: null }, { type: 'sb_mentions', before: null, messages: page }).mentionList).toBe(null);
  });
});

describe('Profile permissions', () => {
  it('names a member’s permissions from their roles, high bits included', () => {
    expect(memberPerms(guild, '1', ['50'])).toEqual({ all: null, names: ['View channels', 'Send messages', 'Manage messages'] });
    expect(memberPerms(guild, '1', ['51'])?.names).toEqual(['View channels', 'Send messages', 'Pin messages']);
    expect(memberPerms(guild, '1', ['52'])?.all).toBe('admin');
    expect(memberPerms(guild, '9', [])).toEqual({ all: 'owner', names: [] });
    expect(memberPerms({ ...guild, roles: undefined }, '1', [])).toBe(null);
  });
});

describe('Timestamps', () => {
  it('shows each <t:…> style', () => {
    const at = new Date(2021, 3, 20, 16, 20, 30).getTime() / 1000;
    expect(stamp(at, 't')).toBe('16:20');
    expect(stamp(at, 'T')).toBe('16:20:30');
    expect(stamp(at, 'd')).toBe('Apr 20, 2021');
    expect(stamp(at, 'D')).toBe('April 20, 2021');
    expect(stamp(at)).toBe('April 20, 2021 at 16:20');
    expect(stamp(at, 'F')).toBe('Tuesday, April 20, 2021 at 16:20');
    const now = at * 1000;
    expect(stamp(at - 3 * 3600, 'R', now)).toBe('3 hours ago');
    expect(stamp(at + 2 * 86400, 'R', now)).toBe('in 2 days');
    expect(stamp(at - 10, 'R', now)).toBe('a few seconds ago');
    expect(stamp(at - 3600, 'R', now)).toBe('an hour ago');
    expect(readable('due <t:' + at + ':D>', base)).toBe('due April 20, 2021');
  });
});

describe('Typed mentions', () => {
  it('turns a fully typed @username into a mention in a DM, any case, and leaves unknown names', async () => {
    const { sbInitial, typedMentions, applyMentions } = await import('../sbmodel.js');
    const s = { ...sbInitial };
    const me = { id: '1', username: 'zaflalo', display_name: null, avatar: null } as any;
    const bo = { id: '2', username: 'bo', display_name: 'Bo B', avatar: null } as any;
    s.me = me;
    s.dms = [{ id: 'd1', recipients: [bo] } as any];
    const body = 'hey @Bo and @zaflalo. also @nobody @everyone';
    const m = typedMentions(s, 'd1', body);
    expect(m).toEqual({ Bo: '2', zaflalo: '1' });
    expect(applyMentions(body, m)).toBe('hey <@2> and <@1>. also @nobody @everyone');
  });
});
