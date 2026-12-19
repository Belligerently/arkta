// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { describe, expect, it } from '@rstest/core';
import { emojiOnly, overwriteBit, overwriteName, sbInitial, sbReduce, withOverwriteBit, type SbState } from '../sbmodel.js';
import type { BackendEvent, SbGuild, SbMessage, SbUser } from '../xmpp.js';

const ev = (s: SbState, e: BackendEvent) => sbReduce(s, { t: 'event', ev: e });
const me: SbUser = { id: '1', username: 'me' };
const ana: SbUser = { id: '2', username: 'ana', display_name: 'Ana' };
const guild: SbGuild = {
  id: '7',
  name: 'Club',
  channels: [
    { id: '10', guild_id: '7', kind: 0, name: 'general', position: 0, recipients: [] },
    { id: '11', guild_id: '7', kind: 0, name: 'rules', position: 1, recipients: [] },
  ],
  roles: [{ id: '50', name: 'Mods', color: 0, position: 2, hoist: false, permissions: '0' }],
  emojis: [{ id: '800', name: 'lynx', animated: false }],
};
const msg = (id: string, channel: string, content: string): SbMessage => ({
  id,
  channel_id: channel,
  author: ana,
  own: false,
  content,
  timestamp: 1_000_000 + Number(id),
  edited: false,
  attachments: [],
});
const base = { ...sbInitial, signedIn: true, me, guilds: [guild], view: '7', active: '10' } as SbState;

describe('Spacebar search', () => {
  it('keeps only the answer to the search that is showing, with each hit’s channel', () => {
    let s = sbReduce(base, { t: 'search', guild: '7', query: 'lunch', offset: 0 });
    expect(s.search?.messages).toBe(null);
    // An answer to an older query is ignored.
    s = ev(s, { type: 'sb_search', guild_id: '7', query: 'brunch', offset: 0, total: 1, messages: [msg('5', '11', 'brunch')] });
    expect(s.search?.messages).toBe(null);
    s = ev(s, { type: 'sb_search', guild_id: '7', query: 'lunch', offset: 0, total: 30, messages: [msg('6', '11', 'lunch?'), msg('4', '10', 'lunch at 1')] });
    expect(s.search?.total).toBe(30);
    expect(s.search?.messages?.map((m) => [m.id, m.channel])).toEqual([
      ['6', '11'],
      ['4', '10'],
    ]);
    // Results don't land in the channels themselves.
    expect(s.chans['11']).toBeUndefined();
    s = ev(sbReduce(s, { t: 'search', guild: '7', query: 'x', offset: 0 }), { type: 'sb_search', guild_id: '7', query: 'x', offset: 0, total: 0, messages: [], error: 'Search is off here' });
    expect(s.search?.error).toBe('Search is off here');
    expect(sbReduce(s, { t: 'search', guild: '7', query: null }).search).toBe(null);
  });

  it('opening a hit switches channel and asks for the page around it', () => {
    const s = sbReduce(base, { t: 'openAt', channel: '11', id: '6', fetch: true });
    expect(s.active).toBe('11');
    expect(s.chans['11']).toMatchObject({ jumpTo: '6', loading: true, loaded: true });
    // The around-page arrives and is shown as a jump.
    const n = ev(s, { type: 'sb_history', channel_id: '11', around: '6', messages: [msg('6', '11', 'lunch?'), msg('5', '11', 'hi')], complete: false });
    expect(n.chans['11'].jumped).toBe(true);
    expect(n.chans['11'].messages.map((m) => m.id)).toContain('6');
  });
});

describe('Spacebar custom emoji', () => {
  it('shows a message of only custom emoji large', () => {
    expect(emojiOnly('<:lynx:800> <a:party:801>')).toEqual([
      { name: 'lynx', id: '800', animated: false },
      { name: 'party', id: '801', animated: true },
    ]);
    expect(emojiOnly('hi <:lynx:800>')).toBe(null);
    expect(emojiOnly('🎉')).toEqual([{ text: '🎉' }]);
    expect(emojiOnly('🎉 <:lynx:800>❤️')).toEqual([{ text: '🎉' }, { name: 'lynx', id: '800', animated: false }, { text: '❤️' }]);
    // Families, skin tones, flags and keycaps are one emoji each.
    expect(emojiOnly('👨‍👩‍👧 👍🏽🇫🇷1️⃣')?.length).toBe(4);
    expect(emojiOnly('🇫🇷🇩🇪')?.length).toBe(2);
    expect(emojiOnly('ok 👍')).toBe(null);
    expect(emojiOnly('123')).toBe(null);
    expect(emojiOnly('#')).toBe(null);
    expect(emojiOnly('')).toBe(null);
    expect(emojiOnly('<:x:1>'.repeat(28))).toBe(null);
  });

  it('keeps a guild’s emoji when an update leaves them out', () => {
    const s = ev(base, { type: 'sb_guild', guild: { id: '7', name: 'Club 2', emojis: null } });
    expect(s.guilds[0].name).toBe('Club 2');
    expect(s.guilds[0].emojis).toEqual([{ id: '800', name: 'lynx', animated: false }]);
  });

  it('an emoji image that fails is remembered, so it is not asked for again', () => {
    const s = ev(base, { type: 'sb_avatar', key: 'e:800', data: null });
    expect(s.images['e:800']).toBe('');
  });
});

describe('Channel permission overwrites', () => {
  it('sets each permission to allow, deny or inherit, including bits above 32', () => {
    let o = { allow: '0', deny: String(1 << 11) };
    expect(overwriteBit(o, 11)).toBe('deny');
    expect(overwriteBit(o, 10)).toBe('inherit');
    o = withOverwriteBit(o, 11, 'allow');
    expect(o).toEqual({ allow: String(1 << 11), deny: '0' });
    o = withOverwriteBit(o, 51, 'deny');
    expect(overwriteBit(o, 51)).toBe('deny');
    expect(o.deny).toBe((BigInt(1) << BigInt(51)).toString());
    o = withOverwriteBit(o, 51, 'inherit');
    expect(o.deny).toBe('0');
    expect(overwriteBit({ allow: 'junk', deny: '' }, 3)).toBe('inherit');
  });

  it('names who an overwrite applies to', () => {
    expect(overwriteName(base, guild, { id: '7', kind: 0, allow: '0', deny: '0' })).toBe('@everyone');
    expect(overwriteName(base, guild, { id: '50', kind: 0, allow: '0', deny: '0' })).toBe('Mods');
    expect(overwriteName({ ...base, users: { '2': ana } }, guild, { id: '2', kind: 1, allow: '0', deny: '0' })).toBe('Ana');
  });
});

describe('Phone navigation', () => {
  it('back from a channel leaves nothing open, and the server stays in view', () => {
    const s = sbReduce(base, { t: 'close' });
    expect(s.active).toBe(null);
    expect(s.view).toBe('7');
    expect(sbReduce(s, { t: 'close' })).toBe(s);
  });
  it('a server tapped on a phone shows its channel list instead of reopening the last channel', () => {
    const opened = sbReduce({ ...base, view: '@me', active: null }, { t: 'open', id: '10' });
    const elsewhere = sbReduce({ ...opened, lastIn: { ...opened.lastIn, '7': '10' }, view: '@me', active: null }, { t: 'view', id: '7', stay: true });
    expect(elsewhere.view).toBe('7');
    expect(elsewhere.active).toBe(null);
    const desktop = sbReduce({ ...opened, lastIn: { ...opened.lastIn, '7': '10' }, view: '@me', active: null }, { t: 'view', id: '7' });
    expect(desktop.active).toBe('10');
  });
});
