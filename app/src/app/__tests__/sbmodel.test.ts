// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { describe, expect, it, test } from '@rstest/core';
import { initialState, reduce } from '../model.js';
import { num, isSelfDm, memberTotal, onlineAll, profileBadges, roleInk, rolePaint, HOME, KEEP_BACKGROUND, imageOnly, linkShownAsImage, applyMentions, applyReaction, mentionCandidates, mentionsIn, pingsMe, channelGroups, inVoice, tapDeafen, tapMic, voiceAccess, friendRows, idCmp, inviteCode, parseTag, readable, sbInitial, sbReduce, sbTimeline, setBit, typingLine, unreadIn, userTag, type SbState } from '../sbmodel.js';
import type { BackendEvent, SbChannel, SbGuild, SbMessage, SbUser } from '../xmpp.js';

const ev = (s: SbState, e: BackendEvent) => sbReduce(s, { t: 'event', ev: e });
const me: SbUser = { id: '1', username: 'me' };
const ana: SbUser = { id: '2', username: 'ana', display_name: 'Ana' };
const guild: SbGuild = {
  id: '7',
  name: 'Club',
  channels: [
    { id: '10', guild_id: '7', kind: 0, name: 'general', position: 2, parent_id: '9', recipients: [] },
    { id: '9', guild_id: '7', kind: 4, name: 'Chat', position: 1, recipients: [] },
    { id: '11', guild_id: '7', kind: 0, name: 'rules', position: 0, recipients: [] },
    { id: '12', guild_id: '7', kind: 2, name: 'Voice', position: 3, parent_id: '9', recipients: [] },
  ],
};
const msg = (id: string, author: SbUser, content: string, ts = 1_000_000): SbMessage => ({
  id,
  channel_id: '10',
  guild_id: '7',
  author,
  content,
  timestamp: ts,
  edited: false,
  attachments: [],
  own: author.id === me.id,
});

function online(): SbState {
  let s = sbReduce(sbInitial, { t: 'signin' });
  s = ev(s, { type: 'sb_ready', user: me, guilds: [guild], dms: [{ id: '70', kind: 1, position: 0, recipients: [ana] }] });
  return ev(s, { type: 'sb_state', state: 'online', user: me, instance: 'chat.example' });
}

test('sign-in reaches the shell; a failed one stays on the form', () => {
  const s = online();
  expect(s.signedIn).toBe(true);
  expect(s.busy).toBe(false);
  expect(s.instance).toBe('chat.example');

  let f = sbReduce(sbInitial, { t: 'signin' });
  f = ev(f, { type: 'error', code: 'sb_auth', message: 'The email or password is wrong.' });
  f = ev(f, { type: 'sb_state', state: 'disconnected', instance: 'chat.example' });
  expect(f.signedIn).toBe(false);
  expect(f.loginError).toBe('The email or password is wrong.');
  expect(f.notices).toEqual([]);
});

test('two-factor prompt, a wrong code, then success', () => {
  let s = sbReduce(sbInitial, { t: 'signin' });
  s = ev(s, { type: 'sb_mfa_required' });
  expect(s.mfa).toBe(true);
  s = sbReduce(s, { t: 'mfaSent' });
  s = ev(s, { type: 'error', code: 'sb_mfa', message: "That code didn't work." });
  expect(s.loginError).toBe("That code didn't work.");
  expect(s.busy).toBe(false);
  s = ev(s, { type: 'sb_mfa_required' });
  s = ev(s, { type: 'sb_state', state: 'online', user: me, instance: 'chat.example' });
  expect(s.mfa).toBe(false);
  expect(s.signedIn).toBe(true);
});

test('the XMPP and Spacebar reducers ignore each other', () => {
  const x = reduce(initialState, { t: 'event', ev: { type: 'error', code: 'sb_network', message: 'nope' } });
  expect(x.notices).toEqual([]);
  const y = reduce(initialState, { t: 'event', ev: { type: 'sb_state', state: 'online' } });
  expect(y).toBe(initialState);
  const z = sbReduce(sbInitial, { t: 'event', ev: { type: 'error', code: 'auth', message: 'xmpp' } });
  expect(z).toBe(sbInitial);
});

test('history merges by id, oldest first, and sent messages replace their placeholder', () => {
  let s = sbReduce(online(), { t: 'open', id: '10' });
  s = ev(s, { type: 'sb_history', channel_id: '10', messages: [msg('1000000000000000300', ana, 'b'), msg('1000000000000000200', ana, 'a')], complete: false });
  s = sbReduce(s, {
    t: 'outgoing',
    channel: '10',
    msg: { key: 'c1', author: me, own: true, content: 'hi', ts: 2_000_000, edited: false, attachments: [], status: 'pending' },
  });
  // The gateway copy can arrive before the REST answer.
  s = ev(s, { type: 'sb_message', message: msg('1000000000000000400', me, 'hi', 2_000_001) });
  s = ev(s, { type: 'sb_message', message: msg('1000000000000000400', me, 'hi', 2_000_001), client_id: 'c1' });
  expect(s.chans['10'].messages.map((m) => m.content)).toEqual(['a', 'b', 'hi']);
  expect(s.chans['10'].messages.every((m) => m.status === 'sent')).toBe(true);
  // Older page lands before, without duplicates.
  s = ev(s, { type: 'sb_history', channel_id: '10', before: '1000000000000000200', messages: [msg('999999999999999999', ana, 'old'), msg('1000000000000000200', ana, 'a')], complete: true });
  expect(s.chans['10'].messages.map((m) => m.content)).toEqual(['old', 'a', 'b', 'hi']);
  expect(s.chans['10'].complete).toBe(true);
});

test('the live copy of a sent message takes over its row at once', () => {
  const out = (key: string, content: string) =>
    ({ t: 'outgoing', channel: '10', msg: { key, author: me, own: true, content, ts: 2_000_000, edited: false, attachments: [], status: 'pending' } }) as Parameters<typeof sbReduce>[1];
  const rows = (x: SbState) => x.chans['10'].messages.map((m) => [m.key, m.id, m.status]);
  let s = sbReduce(sbReduce(online(), { t: 'open', id: '10' }), out('c1', 'hi '));
  // Never two rows, and the row keeps its key (so it isn't rebuilt) from sending to edited.
  s = ev(s, { type: 'sb_message', message: msg('400', me, 'hi') });
  expect(rows(s)).toEqual([['c1', '400', 'sent']]);
  s = ev(s, { type: 'sb_message', message: msg('400', me, 'hi'), client_id: 'c1' });
  s = ev(s, { type: 'sb_message_updated', message: { ...msg('400', me, 'hi!'), edited: true } });
  expect(rows(s)).toEqual([['c1', '400', 'sent']]);
  // Two alike on their way: wait for the answers, which say which is which.
  s = sbReduce(sbReduce(s, out('c2', 'a')), out('c3', 'a'));
  s = ev(s, { type: 'sb_message', message: msg('501', me, 'a') });
  s = ev(s, { type: 'sb_message', message: msg('501', me, 'a'), client_id: 'c2' });
  s = ev(s, { type: 'error', code: 'sb_send_failed', message: 'no', client_id: 'c3', room: '10' });
  expect(rows(s).map((r) => r.slice(1))).toEqual([['400', 'sent'], ['501', 'sent'], [undefined, 'failed']]);
  // Someone else saying the same doesn't confirm yours.
  s = sbReduce(s, out('c4', 'yes'));
  s = ev(s, { type: 'sb_message', message: msg('600', ana, 'yes') });
  expect(rows(s).filter((r) => r[2] === 'pending')).toEqual([['c4', undefined, 'pending']]);
});

test('failed sends are marked; unread counts only for other channels', () => {
  let s = sbReduce(online(), { t: 'open', id: '10' });
  s = sbReduce(s, {
    t: 'outgoing',
    channel: '10',
    msg: { key: 'c2', author: me, own: true, content: 'x', ts: 1, edited: false, attachments: [], status: 'pending' },
  });
  s = ev(s, { type: 'error', code: 'sb_send_failed', message: 'Missing Permissions', client_id: 'c2', room: '10' });
  expect(s.chans['10'].messages[0].status).toBe('failed');
  expect(s.notices.length).toBe(1);
  s = ev(s, { type: 'sb_message', message: { ...msg('5', ana, 'dm'), channel_id: '70', guild_id: null } });
  s = ev(s, { type: 'sb_message', message: msg('6', ana, 'here') });
  expect(s.chans['70'].unread).toBe(1);
  expect(s.chans['10'].unread).toBe(0);
  expect(unreadIn(s, HOME)).toBe(1);
  expect(unreadIn(s, '7')).toBe(0);
});

test('switching guilds returns to the channel last open there', () => {
  let s = sbReduce(online(), { t: 'view', id: '7' });
  s = sbReduce(s, { t: 'open', id: '10' });
  s = sbReduce(s, { t: 'view', id: HOME });
  expect(s.active).toBe(null);
  s = sbReduce(s, { t: 'view', id: '7' });
  expect(s.active).toBe('10');
  s = ev(s, { type: 'sb_guild_removed', guild_id: '7' });
  expect(s.view).toBe(HOME);
  expect(s.active).toBe(null);
});

test('channels group under categories; voice is left out', () => {
  const g = channelGroups(guild);
  expect(g.map((x) => [x.category?.name ?? null, x.channels.map((c) => c.name)])).toEqual([
    [null, ['rules']],
    ['Chat', ['general']],
  ]);
});

test('voice channels come after the text ones when asked for', () => {
  const g: SbGuild = { ...guild, channels: [{ id: '90', guild_id: '7', kind: 2, name: 'Lounge', position: 0, parent_id: null, recipients: [] }, ...guild.channels!] };
  expect(channelGroups(g, undefined, true)[0].channels.map((c) => c.name)).toEqual(['rules', 'Lounge']);
  expect(channelGroups(g)[0].channels.map((c) => c.name)).toEqual(['rules']);
});

test('a voice call: who is in it, who speaks, and how it ends', () => {
  let s = online();
  const at = (user_id: string, channel_id: string | null, more = {}) => ({ user_id, guild_id: channel_id && '7', channel_id, muted: false, deafened: false, ...more });
  s = ev(s, { type: 'sb_voice_states', states: [at('2', '90'), at('99', '90', { muted: true }), at('98', null)] });
  expect(inVoice(s, '7', '90').map((x) => [x.name, x.state.muted])).toEqual([['Ana', false], ['Someone', true]]);
  s = sbReduce(s, { t: 'joining', guildId: '7', channelId: '90' });
  expect(s.call?.state).toBe('joining');
  s = ev(s, { type: 'sb_voice', state: 'connected', guild_id: '7', channel_id: '90' });
  s = ev(s, { type: 'sb_speaking', user_id: '2', on: true });
  expect(s.speaking).toEqual({ '2': true });
  s = ev(s, { type: 'sb_voice_trouble', what: 'silent_microphone' });
  expect(s.call?.trouble).toBe('silent_microphone');
  s = sbReduce(s, { t: 'mic', muted: true, deafened: false });
  expect([s.mic.muted, s.call?.trouble]).toEqual([true, null]);
  // They leave while speaking.
  s = ev(s, { type: 'sb_voice_state', state: at('2', null) });
  expect([s.speaking, inVoice(s, '7', '90').length]).toEqual([{}, 1]);
  const left = ev(s, { type: 'sb_voice', state: 'idle' });
  expect([left.call, left.notices.length]).toEqual([null, s.notices.length]);
  const failed = ev(s, { type: 'sb_voice', state: 'idle', error: 'The voice server went away.' });
  expect([failed.call, failed.notices[failed.notices.length - 1].message]).toEqual([null, 'The voice server went away.']);
  // Late news after hanging up changes nothing.
  expect(ev(left, { type: 'sb_speaking', user_id: '2', on: true }).speaking).toEqual({});
  expect(ev(s, { type: 'sb_state', state: 'disconnected' }).call).toBe(null);
  // Muting is remembered for the next call.
  expect(sbReduce(s, { t: 'signout' }).mic.muted).toBe(true);
});

test('the microphone and headphone buttons', () => {
  expect(tapMic({ muted: false, deafened: false })).toEqual({ muted: true, deafened: false });
  expect(tapMic({ muted: true, deafened: true })).toEqual({ muted: false, deafened: false });
  expect(tapDeafen({ muted: true, deafened: false })).toEqual({ muted: true, deafened: true });
  expect(tapDeafen({ muted: false, deafened: true })).toEqual({ muted: false, deafened: false });
});

test('joining and speaking follow the channel', () => {
  const g = permGuild();
  const voice = (deny: number) => ({ id: '90', guild_id: '7', kind: 2, name: 'Lounge', position: 9, recipients: [], overwrites: [{ id: '7', kind: 0, allow: String((1 << 10) | (((1 << 20) | (1 << 21)) & ~deny)), deny: String(deny) }] }) as SbChannel;
  const s = { me: { ...me, id: '55' }, members: { '7': { '55': { guild_id: '7', user: { ...me, id: '55' }, roles: [] } } } };
  expect(voiceAccess(s, g, voice(0))).toEqual({ join: true, speak: true });
  expect(voiceAccess(s, g, voice(1 << 21))).toEqual({ join: true, speak: false });
  expect(voiceAccess(s, g, voice(1 << 20))).toEqual({ join: false, speak: false });
});

test('mentions and custom emoji read as text', () => {
  const s = online();
  expect(readable('hi <@2> and <@!1>, see <#10> <:wave:123> <@&5> <@99>', s)).toBe('hi @Ana and @me, see #general :wave: @role @someone');
});

test('timeline groups one author within seven minutes', () => {
  const t0 = new Date(2026, 11, 16, 10, 0).getTime();
  const m = (id: string, a: SbUser, mins: number) => ({ key: id, id, author: a, own: false, content: id, ts: t0 + mins * 60000, edited: false, attachments: [], status: 'sent' as const });
  const items = sbTimeline([m('1', ana, 0), m('2', ana, 5), m('3', ana, 13), m('4', me, 14)], t0 + 60000);
  expect(items.map((i) => (i.t === 'group' ? i.msgs.map((x) => x.id).join('') : i.t))).toEqual(['day', '12', '3', '4']);
});

test('snowflake order is numeric beyond 2^53', () => {
  expect(idCmp('999', '1000')).toBeLessThan(0);
  expect(['1000000000000000002', '1000000000000000001'].sort(idCmp)).toEqual(['1000000000000000001', '1000000000000000002']);
});

// ---- permissions, roles and members (Spacebar's own rules: the server sends
// every channel and leaves hiding them to the client).

import { P, can, canSend, looksLikeUsername, low32, memberGroups, memberName, onlineCount, permissions, roleColor } from '../sbmodel.js';
import type { SbMember } from '../xmpp.js';

const VIEW = String(P.VIEW_CHANNEL | P.SEND_MESSAGES | P.READ_MESSAGE_HISTORY);
function permGuild(owner = '99'): SbGuild {
  return {
    id: '7',
    name: 'Club',
    owner_id: owner,
    roles: [
      { id: '70', name: 'Mods', color: 0xe74c3c, position: 2, hoist: true, permissions: String(P.MANAGE_GUILD) },
      { id: '71', name: 'Plain', color: 0, position: 1, hoist: false, permissions: '0' },
      { id: '7', name: '@everyone', color: 0, position: 0, hoist: false, permissions: VIEW },
    ],
    channels: [
      { id: '10', guild_id: '7', kind: 0, name: 'general', position: 0, recipients: [], overwrites: [] },
      { id: '11', guild_id: '7', kind: 0, name: 'rules', position: 1, recipients: [], overwrites: [{ id: '7', kind: 0, allow: '0', deny: String(P.SEND_MESSAGES) }] },
      { id: '12', guild_id: '7', kind: 0, name: 'staff', position: 2, recipients: [], overwrites: [{ id: '7', kind: 0, allow: '0', deny: String(P.VIEW_CHANNEL) }, { id: '70', kind: 0, allow: String(P.VIEW_CHANNEL), deny: '0' }] },
      { id: '13', guild_id: '7', kind: 0, name: 'just-me', position: 3, recipients: [], overwrites: [{ id: '7', kind: 0, allow: '0', deny: String(P.VIEW_CHANNEL) }, { id: '1', kind: 1, allow: String(P.VIEW_CHANNEL), deny: '0' }] },
    ],
  };
}
const member = (roles: string[], extra: Partial<SbMember> = {}): SbMember => ({ guild_id: '7', user: me, roles, ...extra });
function withMember(m: SbMember | null, owner?: string): SbState {
  let s = online();
  s = ev(s, { type: 'sb_guild', guild: permGuild(owner) });
  return m ? ev(s, { type: 'sb_member', member: m }) : s;
}
const visible = (s: SbState) => channelGroups(s.guilds[0], s).flatMap((g) => g.channels.map((c) => c.name));

test('low32 reads decimal bitfields, including ones past 2^53', () => {
  expect(low32('3072')).toBe(3072);
  expect(low32('0')).toBe(0);
  expect(low32('')).toBe(0);
  expect(low32('-5')).toBe(0);
  // 2^40 + 1024: only the low bits survive.
  expect(low32('1099511628800')).toBe(1024);
  expect(low32('18446744073709551615')).toBe(0xffffffff);
});

test('channels you cannot view are hidden; overwrites apply in order', () => {
  const plain = withMember(member([]));
  expect(visible(plain)).toEqual(['general', 'rules', 'just-me']);
  const mod = withMember(member(['70']));
  expect(visible(mod)).toEqual(['general', 'rules', 'staff', 'just-me']);
});

test('server badges only count channels the list can show', () => {
  // The instance adds @everyone pings to every member's read state, even in
  // channels they can't see: those must not light up the server.
  const g = permGuild();
  const withLast: SbGuild = {
    ...g,
    channels: [
      ...g.channels!.map((c) => ({ ...c, last_message_id: '900' })),
      { id: '14', guild_id: '7', kind: 2, name: 'voice', position: 4, recipients: [], overwrites: [], last_message_id: '900' },
      { id: '15', guild_id: '7', kind: 11, name: 'a thread', position: 0, parent_id: '10', recipients: [], overwrites: [], last_message_id: '900' },
      { id: '16', guild_id: '7', kind: 11, name: 'staff thread', position: 0, parent_id: '12', recipients: [], overwrites: [], last_message_id: '900' },
    ],
  };
  let s = ev(sbReduce(sbInitial, { t: 'signin' }), {
    type: 'sb_ready',
    user: me,
    guilds: [withLast],
    dms: [],
    members: [member([])],
    read_states: ['12', '14', '16'].map((id) => ({ channel_id: id, last_read: '100', mentions: 3 })),
  });
  // Staff (hidden), its thread and a voice channel had pings: nothing shows.
  expect(mentionsIn(s, '7')).toBe(0);
  expect(unreadIn(s, '7')).toBe(0);
  // A ping in a channel you can see, and in its thread, does.
  s = ev(s, { type: 'sb_ack', channel_id: '10', message_id: '100' });
  s = ev(s, { type: 'sb_ready', user: me, guilds: [withLast], dms: [], members: [member([])], read_states: [{ channel_id: '10', last_read: '100', mentions: 1 }, { channel_id: '15', last_read: '100', mentions: 2 }] });
  expect(mentionsIn(s, '7')).toBe(3);
  // A moderator who can see staff counts it too.
  const mod = ev(sbReduce(sbInitial, { t: 'signin' }), { type: 'sb_ready', user: me, guilds: [withLast], dms: [], members: [member(['70'])], read_states: [{ channel_id: '12', last_read: '100', mentions: 3 }] });
  expect(mentionsIn(mod, '7')).toBe(3);
});

test('no send permission hides the composer, DMs always allow it', () => {
  const s = withMember(member([]));
  expect(canSend(s, '10')).toBe(true);
  expect(canSend(s, '11')).toBe(false);
  expect(canSend(s, '70')).toBe(true);
});

test('owner and administrator can do everything; timeouts are read-only', () => {
  const owner = withMember(member([]), '1');
  expect(visible(owner)).toEqual(['general', 'rules', 'staff', 'just-me']);
  expect(can(owner, owner.guilds[0], null, P.MANAGE_GUILD)).toBe(true);
  const g = permGuild();
  const admin = withMember(member(['72']));
  const adminGuild = { ...g, roles: [...g.roles!, { id: '72', name: 'Admin', color: 0, position: 3, hoist: false, permissions: String(P.ADMINISTRATOR) }] };
  expect(can(admin, adminGuild, adminGuild.channels![2], P.VIEW_CHANNEL)).toBe(true);
  const timed = withMember(member([], { timed_out_until: Date.now() + 60_000 }));
  expect(canSend(timed, '10')).toBe(false);
  expect(visible(timed)).toContain('general');
});

test('unknown membership hides nothing (never lock people out by guessing)', () => {
  const s = withMember(null);
  expect(permissions(s, s.guilds[0], null)).toBe(null);
  expect(visible(s)).toEqual(['general', 'rules', 'staff', 'just-me']);
  expect(canSend(s, '11')).toBe(true);
});

test('role colour comes from the highest coloured role; nicknames win', () => {
  const s = withMember(member(['71', '70'], { nick: 'Boss' }));
  const g = s.guilds[0];
  expect(roleColor(g, s.members['7']['1'])).toBe('#e74c3c');
  expect(roleColor(g, member(['71']))).toBe(null);
  expect(memberName(s, '7', me)).toBe('Boss');
  expect(memberName(s, null, me)).toBe('me');
});

test('member groups follow hoisted roles and live presence, not the instance grouping', () => {
  const entry = (id: string, group: string, status: string, roles: string[] = []) => ({
    group,
    status,
    member: { guild_id: '7', user: { id, username: id }, roles },
  });
  const list = {
    // As Spacebar sends it: a group for a non-hoisted role, an emptied role group,
    // a repeated group from a second range.
    groups: [{ id: '70', count: 1 }, { id: '71', count: 1 }, { id: '70', count: 0 }, { id: 'offline', count: 1 }],
    entries: [
      entry('zed', '70', 'online', ['70']),
      entry('amy', '71', 'idle', ['71']),
      entry('bob', 'online', 'online'),
      entry('cat', 'offline', 'offline', ['70']),
      entry('zed', '70', 'online', ['70']),
    ],
    memberCount: 4,
    onlineCount: 3,
    next: 300,
  };
  const g = permGuild();
  const shape = (presence: Record<string, string>) =>
    memberGroups(g, list, { presence, members: {} }).map((x) => [x.label, x.entries.map((e) => `${e.member.user.id}:${e.status}`)]);
  expect(shape({})).toEqual([
    ['Mods', ['zed:online']],
    ['Online', ['amy:idle', 'bob:online']],
    ['Offline', ['cat:offline']],
  ]);
  // Live presence moves people (the backend already turns "unknown" into online).
  expect(shape({ zed: 'offline', cat: 'dnd', bob: 'offline' })).toEqual([
    ['Mods', ['cat:dnd']],
    ['Online', ['amy:idle']],
    ['Offline', ['bob:offline', 'zed:offline']],
  ]);
  expect(onlineCount(list, { presence: { zed: 'offline' } })).toBe(2);
});

test('presence updates carry custom statuses, and offline clears them', () => {
  let s = withMember(member([]));
  s = ev(s, { type: 'sb_presence', user_id: '2', status: 'online', activity: '☕ brb' });
  expect(s.activity['2']).toBe('☕ brb');
  s = ev(s, { type: 'sb_presence', user_id: '2', status: 'offline', activity: null });
  expect(s.activity['2']).toBe(undefined);
  expect(s.presence['2']).toBe('offline');
});

test('a member-list event fills the list and presence', () => {
  let s = withMember(member([]));
  s = ev(s, {
    type: 'sb_member_list',
    guild_id: '7',
    groups: [{ id: 'online', count: 1 }],
    entries: [{ group: 'online', status: 'dnd', member: { guild_id: '7', user: ana, roles: [] } }],
    member_count: 1,
    online_count: 1,
  });
  expect(s.lists['7'].entries.length).toBe(1);
  expect(s.presence['2']).toBe('dnd');
});

test('usernames are told apart from emails and phone numbers', () => {
  expect(looksLikeUsername('rory')).toBe(true);
  expect(looksLikeUsername('rory@example.org')).toBe(false);
  expect(looksLikeUsername('+1 555 010 0199')).toBe(false);
  expect(looksLikeUsername('')).toBe(false);
});

test('member-list pages add people; the first page replaces the list', () => {
  const entry = (id: string) => ({ group: 'online', status: 'online', member: { guild_id: '7', user: { id, username: id }, roles: [] } });
  const page = (start: number, ids: string[]): BackendEvent => ({
    type: 'sb_member_list',
    guild_id: '7',
    start,
    groups: [],
    entries: ids.map(entry),
    member_count: 5,
    online_count: 5,
  });
  let s = withMember(member([]));
  s = ev(s, page(0, ['a', 'b', 'c']));
  expect(s.lists['7'].next).toBe(300);
  s = ev(s, page(300, ['c', 'd']));
  expect(s.lists['7'].entries.map((e) => e.member.user.id)).toEqual(['a', 'b', 'c', 'd']);
  expect(s.lists['7'].next).toBe(600);
  s = ev(s, page(0, ['e']));
  expect(s.lists['7'].entries.map((e) => e.member.user.id)).toEqual(['e']);
});

describe('spacebar social features', () => {
  it('counts reactions up and down and remembers your own', () => {
    let r = applyReaction([], '🔥', null, true, true);
    expect(r).toEqual([{ emoji: '🔥', emoji_id: null, count: 1, me: true }]);
    r = applyReaction(r, '🔥', null, true, false);
    expect(r[0]).toMatchObject({ count: 2, me: true });
    r = applyReaction(r, '🔥', null, false, true);
    expect(r[0]).toMatchObject({ count: 1, me: false });
    expect(applyReaction(r, '🔥', null, false, false)).toEqual([]);
  });

  it('applies reaction events to the right message', () => {
    const base = sbReduce(sbInitial, {
      t: 'event',
      ev: { type: 'sb_message', message: { id: '5', channel_id: '1', author: { id: '2', username: 'b' }, content: 'hi', timestamp: 1, edited: false, attachments: [], own: false } },
    });
    const me = { ...base, me: { id: '9', username: 'me' } };
    const s = sbReduce(me, { t: 'event', ev: { type: 'sb_reaction', channel_id: '1', message_id: '5', user_id: '9', emoji: '👍', emoji_id: null, add: true, me: true } });
    expect(s.chans['1'].messages[0].reactions).toEqual([{ emoji: '👍', emoji_id: null, count: 1, me: true }]);
    const cleared = sbReduce(s, { t: 'event', ev: { type: 'sb_reactions_cleared', channel_id: '1', message_id: '5', emoji: null } });
    expect(cleared.chans['1'].messages[0].reactions ?? []).toEqual([]);
  });

  it('sorts friends into tabs', () => {
    const u = (id: string, username: string) => ({ id, username });
    const s = {
      relationships: {
        a: { id: 'a', kind: 1, user: u('a', 'zed') },
        b: { id: 'b', kind: 1, user: u('b', 'amy') },
        c: { id: 'c', kind: 4, user: u('c', 'out') },
        d: { id: 'd', kind: 3, user: u('d', 'in') },
        e: { id: 'e', kind: 2, user: u('e', 'spam') },
      },
      presence: { a: 'online', b: 'offline' },
      users: {},
    };
    expect(friendRows(s, 'online').map((r) => r.id)).toEqual(['a']);
    expect(friendRows(s, 'all').map((r) => r.id)).toEqual(['b', 'a']);
    expect(friendRows(s, 'pending').map((r) => r.id)).toEqual(['d', 'c']);
    expect(friendRows(s, 'blocked').map((r) => r.id)).toEqual(['e']);
  });

  it('keeps the user when a relationship update leaves it out, and removes on delete', () => {
    let s = sbReduce(sbInitial, { t: 'event', ev: { type: 'sb_relationship', relationship: { id: '3', kind: 3, user: { id: '3', username: 'jo' } } } });
    s = sbReduce(s, { t: 'event', ev: { type: 'sb_relationship', relationship: { id: '3', kind: 1 } } });
    expect(s.relationships['3']).toMatchObject({ kind: 1, user: { username: 'jo' } });
    s = sbReduce(s, { t: 'event', ev: { type: 'sb_relationship_removed', user_id: '3' } });
    expect(s.relationships['3']).toBeUndefined();
  });

  it('reads name#1234 tags', () => {
    expect(parseTag('jo#42')).toEqual({ username: 'jo', discriminator: '0042' });
    expect(parseTag(' @Jo Smith#1234 ')).toEqual({ username: 'Jo Smith', discriminator: '1234' });
    expect(parseTag('jo')).toBeNull();
    expect(parseTag('#1234')).toBeNull();
    expect(userTag({ id: '1', username: 'jo', discriminator: '0042' })).toBe('jo#0042');
    expect(userTag({ id: '1', username: 'jo', discriminator: '0000' })).toBe('jo');
  });

  it('takes the code from an invite link', () => {
    expect(inviteCode('https://chat.example/invite/AbC123')).toBe('AbC123');
    expect(inviteCode('chat.example/invite/AbC123?x=1')).toBe('AbC123');
    expect(inviteCode(' AbC123 ')).toBe('AbC123');
    expect(inviteCode('')).toBe('');
  });

  it('sets permission bits without losing high bits', () => {
    const high = '1099511627776'; // 1 << 40
    expect(setBit(high, 1 << 3, true)).toBe('1099511627784');
    expect(setBit('1099511627784', 1 << 3, false)).toBe(high);
    expect(setBit(null, 1 << 5, true)).toBe('32');
    expect(setBit('junk', 1, true)).toBe('1');
  });

  it('describes who is typing and forgets them after the timeout', () => {
    expect(typingLine([])).toBe('');
    expect(typingLine(['Ana'])).toBe('Ana is typing…');
    expect(typingLine(['Ana', 'Bo'])).toBe('Ana and Bo are typing…');
    let s = sbReduce({ ...sbInitial, me: { id: '9', username: 'me' } }, { t: 'event', ev: { type: 'sb_typing', channel_id: '1', user_id: '2' } });
    const now = Date.now();
    expect(Object.keys(s.typing['1'] ?? {})).toEqual(['2']);
    s = sbReduce(s, { t: 'typingTick', now: now + 11_000 });
    expect(s.typing['1']).toBeUndefined();
  });

  it('marks a failed message image as having no preview', () => {
    const s = sbReduce(sbInitial, { t: 'event', ev: { type: 'sb_avatar', key: 'm:a:1', data: null } });
    expect(s.images['m:a:1']).toBe('');
    const u = sbReduce(sbInitial, { t: 'event', ev: { type: 'sb_avatar', key: 'u:1', data: null } });
    expect(u.images['u:1']).toBeUndefined();
  });
});

describe('notification counts', () => {
  const meU = { id: '9', username: 'me' };
  const g = { id: '7', name: 'G', channels: [{ id: '31', guild_id: '7', kind: 0, name: 'general', position: 0, recipients: [] }] };
  const base = {
    ...sbInitial,
    me: meU,
    guilds: [g],
    dms: [{ id: '70', kind: 1, position: 0, recipients: [{ id: '2', username: 'b' }] }],
    members: { '7': { '9': { guild_id: '7', user: meU, roles: ['500'] } } },
  } as SbState;
  const msg = (id: string, channel_id: string, content: string, extra = {}) => ({
    type: 'sb_message' as const,
    message: { id, channel_id, author: { id: '2', username: 'b' }, content, timestamp: 1, edited: false, attachments: [], own: false, ...extra },
  });

  it('counts only mentions in servers but every DM message', () => {
    let s = base;
    s = sbReduce(s, { t: 'event', ev: msg('1', '31', 'hello all') });
    s = sbReduce(s, { t: 'event', ev: msg('2', '31', 'hey <@9>') });
    s = sbReduce(s, { t: 'event', ev: msg('3', '31', 'ping <@&500>') });
    s = sbReduce(s, { t: 'event', ev: msg('4', '31', '@everyone meeting') });
    s = sbReduce(s, { t: 'event', ev: msg('5', '70', 'just a DM') });
    expect(s.chans['31']).toMatchObject({ unread: 4, mentions: 3 });
    expect(mentionsIn(s, '7')).toBe(3);
    expect(mentionsIn(s, HOME)).toBe(1);
    s = sbReduce(s, { t: 'open', id: '31' });
    expect(s.chans['31']).toMatchObject({ unread: 0, mentions: 0 });
  });

  it('ignores role mentions for roles you lack and mentions in code', () => {
    expect(pingsMe(base, msg('1', '31', '<@&501> hi').message)).toBe(false);
    expect(pingsMe(base, msg('1', '31', '`@everyone`').message)).toBe(false);
    expect(pingsMe(base, msg('1', '31', 'x', { mentions: [meU] }).message)).toBe(true);
  });
});

describe('memory limits', () => {
  const g = { id: '7', name: 'G', channels: [
    { id: '31', guild_id: '7', kind: 0, name: 'a', position: 0, recipients: [] },
    { id: '32', guild_id: '7', kind: 0, name: 'b', position: 1, recipients: [] },
  ] };
  const base = { ...sbInitial, me: { id: '9', username: 'me' }, guilds: [g], view: '7', active: '31' } as SbState;
  const msg = (id: number, channel_id: string) => ({
    type: 'sb_message' as const,
    message: { id: String(1000 + id), channel_id, author: { id: '2', username: 'b' }, content: 'x', timestamp: id, edited: false, attachments: [], own: false },
  });

  it('keeps only the newest messages of channels you are not reading', () => {
    let s = base;
    for (let i = 0; i < KEEP_BACKGROUND + 20; i++) s = sbReduce(s, { t: 'event', ev: msg(i, '32') });
    expect(s.chans['32'].messages.length).toBe(KEEP_BACKGROUND);
    expect(s.chans['32'].messages[0].id).toBe(String(1000 + 20));
    expect(s.chans['32'].complete).toBe(false);
  });

  it('keeps the open channel whole and trims it once you leave', () => {
    let s = base;
    for (let i = 0; i < KEEP_BACKGROUND + 5; i++) s = sbReduce(s, { t: 'event', ev: msg(i, '31') });
    expect(s.chans['31'].messages.length).toBe(KEEP_BACKGROUND + 5);
    s = sbReduce(s, { t: 'open', id: '32' });
    expect(s.chans['31'].messages.length).toBe(KEEP_BACKGROUND);
  });

  it('drops other servers\' member lists and, past a few, message images', () => {
    const list = { groups: [], entries: [], memberCount: 0, onlineCount: 0, next: 300 };
    const images: Record<string, string> = { 'u:1': 'a' };
    for (let i = 0; i < 30; i++) images[`m:a:${i}`] = 'img';
    let s = { ...base, lists: { '7': list, '8': list }, images } as SbState;
    s = sbReduce(s, { t: 'view', id: '8' });
    expect(Object.keys(s.lists)).toEqual(['8']);
    expect(Object.keys(s.images)).toEqual(['u:1']);
  });
});

describe('audit fixes', () => {
  const live = (id: string, content = 'hi', extra = {}) => ({ type: 'sb_message' as const, message: { ...msg(id, ana, content), ...extra } });

  it('an edit to a message Arkta never had is not a new message', () => {
    let s = online();
    s = ev(s, { type: 'sb_message_updated', message: msg('500', ana, 'edited old one') });
    expect(s.chans['10']).toBeUndefined();
    s = ev(s, live('600'));
    s = ev(s, { type: 'sb_message_updated', message: { ...msg('600', ana, 'fixed'), edited: true } });
    expect(s.chans['10'].unread).toBe(1);
    expect(s.chans['10'].messages.map((m) => m.content)).toEqual(['fixed']);
    s = ev(s, { type: 'sb_message_edited', channel_id: '55', id: '1', content: 'x' });
    expect(s.chans['55']).toBeUndefined();
  });

  it('messages in the open channel count while the Spacebar screens are hidden', () => {
    let s = sbReduce(online(), { t: 'open', id: '10' });
    s = ev(s, live('600'));
    expect(s.chans['10'].unread).toBe(0);
    s = sbReduce(s, { t: 'visible', on: false });
    s = ev(s, live('601'));
    expect(s.chans['10'].unread).toBe(1);
    s = sbReduce(s, { t: 'visible', on: true });
    expect(s.chans['10'].unread).toBe(0);
  });

  it('landing on a server clears the channel you land on', () => {
    let s = sbReduce(online(), { t: 'view', id: '7' });
    s = sbReduce(s, { t: 'open', id: '10' });
    s = sbReduce(s, { t: 'view', id: HOME });
    s = ev(s, live('600', 'hey <@1>'));
    expect(s.chans['10']).toMatchObject({ unread: 1, mentions: 1 });
    s = sbReduce(s, { t: 'view', id: '7' });
    expect(s.active).toBe('10');
    expect(s.chans['10']).toMatchObject({ unread: 0, mentions: 0 });
  });

  it('a deleted channel is forgotten, and an unread message deleted unread stops counting', () => {
    let s = sbReduce(online(), { t: 'view', id: '7' });
    s = sbReduce(s, { t: 'open', id: '11' });
    s = sbReduce(s, { t: 'view', id: HOME });
    s = ev(s, live('600', 'hey <@1>'));
    s = ev(s, live('601'));
    s = ev(s, { type: 'sb_message_deleted', channel_id: '10', id: '600' });
    expect(s.chans['10']).toMatchObject({ unread: 1, mentions: 0 });
    s = ev(s, { type: 'sb_channel_removed', channel_id: '11', guild_id: '7' });
    expect(s.lastIn['7']).toBeUndefined();
    s = sbReduce(s, { t: 'view', id: '7' });
    expect(s.active).toBeNull();
  });

  it('only server-approved @everyone and role pings count', () => {
    const s = online();
    expect(pingsMe(s, { ...msg('1', ana, '@everyone hi'), mention_everyone: false })).toBe(false);
    expect(pingsMe(s, { ...msg('1', ana, '@everyone hi'), mention_everyone: true })).toBe(true);
  });

  it('an older page that no longer joins up is dropped; a reconnect gap restarts the channel', () => {
    let s = online();
    const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => msg(String(from + i), ana, 'm'));
    s = ev(s, { type: 'sb_history', channel_id: '10', before: null, messages: page(1000, 50), complete: false });
    // An older page asked from 1000, but the channel was trimmed meanwhile (1000 is gone).
    s = sbReduce(s, { t: 'discard', key: '1000' });
    s = ev(s, { type: 'sb_history', channel_id: '10', before: '1000', messages: page(900, 50), complete: false });
    expect(s.chans['10'].messages[0].id).toBe('1001');
    // Reconnect: newest page starts after what we have, so the old ones go (no hidden gap).
    s = ev(s, { type: 'sb_ready', user: me, guilds: [guild], dms: [] });
    expect(s.chans['10'].loaded).toBe(false);
    s = ev(s, { type: 'sb_history', channel_id: '10', before: null, messages: page(2000, 50), complete: false });
    expect(s.chans['10'].messages[0].id).toBe('2000');
    expect(s.chans['10'].messages).toHaveLength(50);
  });

  it('a failed send can be removed', () => {
    let s = sbReduce(online(), { t: 'outgoing', channel: '10', msg: { key: 'c1', author: me, own: true, content: 'x', ts: 1, edited: false, attachments: [], status: 'pending' } });
    s = sbReduce(s, { t: 'failed', key: 'c1' });
    s = sbReduce(s, { t: 'discard', key: 'c1' });
    expect(s.chans['10'].messages).toHaveLength(0);
  });

  it('member, profile and group DM updates apply', () => {
    let s = ev(online(), { type: 'sb_member', member: { guild_id: '7', user: ana, roles: [] } });
    s = ev(s, { type: 'sb_member_removed', guild_id: '7', user_id: '2' });
    expect(s.members['7']['2']).toBeUndefined();
    s = ev(s, { type: 'sb_user_updated', user: { ...me, display_name: 'New' } });
    expect(s.me?.display_name).toBe('New');
    s = ev(s, { type: 'sb_recipient', channel_id: '70', user: me, add: true });
    expect(s.dms[0].recipients.map((u) => u.id)).toEqual(['2', '1']);
  });
});

describe('read state, jumps, pins and mentions', () => {
  const g2: SbGuild = { ...guild, channels: guild.channels!.map((c) => (c.id === '10' ? { ...c, last_message_id: '900' } : c.id === '11' ? { ...c, last_message_id: '50' } : c)) };
  const ready = (rs: { channel_id: string; last_read?: string | null; mentions: number }[]) =>
    ev(sbReduce(sbInitial, { t: 'signin' }), { type: 'sb_ready', user: me, guilds: [g2], dms: [], read_states: rs });

  it('READY read state marks channels behind as unread, with their mention counts', () => {
    const s = ready([
      { channel_id: '10', last_read: '800', mentions: 2 },
      { channel_id: '11', last_read: '50', mentions: 0 },
    ]);
    expect(s.chans['10']).toMatchObject({ unread: 1, mentions: 2, lastRead: '800' });
    expect(s.chans['11']).toMatchObject({ unread: 0, lastRead: '50' });
  });

  it('an ack from another device clears a channel once it covers the newest message', () => {
    let s = ready([{ channel_id: '10', last_read: '800', mentions: 1 }]);
    s = ev(s, { type: 'sb_history', channel_id: '10', before: null, messages: [msg('850', ana, 'a'), msg('900', ana, 'b')], complete: true });
    s = ev(s, { type: 'sb_ack', channel_id: '10', message_id: '850' });
    expect(s.chans['10'].unread).toBe(1);
    s = ev(s, { type: 'sb_ack', channel_id: '10', message_id: '900' });
    expect(s.chans['10']).toMatchObject({ unread: 0, mentions: 0, lastRead: '900' });
  });

  it('opening a channel with unreads puts the New divider after where you left off', () => {
    let s = ready([{ channel_id: '10', last_read: '850', mentions: 0 }]);
    s = sbReduce(s, { t: 'open', id: '10' });
    expect(s.chans['10'].newAfter).toBe('850');
    const items = sbTimeline([msg('850', ana, 'a'), msg('900', ana, 'b')].map((w) => ({ key: w.id, id: w.id, author: w.author, own: false, content: w.content, ts: w.timestamp, edited: false, attachments: [], status: 'sent' as const })), 2_000_000, '850');
    expect(items.map((i) => i.t)).toEqual(['day', 'group', 'new', 'group']);
  });

  it('a jump shows the page around a message, holds live messages, and returns to the present', () => {
    let s = online();
    s = ev(s, { type: 'sb_history', channel_id: '10', before: null, messages: [msg('900', ana, 'new')], complete: false });
    s = ev(s, { type: 'sb_history', channel_id: '10', before: null, around: '100', messages: [msg('99', ana, 'x'), msg('100', ana, 'y')], complete: false });
    expect(s.chans['10']).toMatchObject({ jumped: true, jumpTo: '100' });
    expect(s.chans['10'].messages.map((m) => m.id)).toEqual(['99', '100']);
    s = ev(s, { type: 'sb_message', message: msg('950', ana, 'live') });
    expect(s.chans['10'].messages.map((m) => m.id)).toEqual(['99', '100']);
    s = sbReduce(s, { t: 'jumpDone', channel: '10' });
    expect(s.chans['10'].jumpTo).toBeNull();
    s = ev(s, { type: 'sb_history', channel_id: '10', before: null, messages: [msg('900', ana, 'new'), msg('950', ana, 'live')], complete: false });
    expect(s.chans['10'].jumped).toBe(false);
    expect(s.chans['10'].messages.map((m) => m.id)).toEqual(['900', '950']);
  });

  it('the pins panel fills for its own channel and asks again when pins change', () => {
    let s = sbReduce(online(), { t: 'pins', channel: '10' });
    const v = s.pins!.version;
    s = ev(s, { type: 'sb_pins', channel_id: '11', messages: [msg('5', ana, 'other')] });
    expect(s.pins!.messages).toBeNull();
    s = ev(s, { type: 'sb_pins', channel_id: '10', messages: [{ ...msg('5', ana, 'pinned'), pinned: true }] });
    expect(s.pins!.messages!.map((m) => m.content)).toEqual(['pinned']);
    s = ev(s, { type: 'sb_pins_changed', channel_id: '10' });
    expect(s.pins!.version).toBe(v + 1);
    s = sbReduce(s, { t: 'pins', channel: null });
    expect(s.pins).toBeNull();
  });

  it('suggests people by name and turns picked names into mentions', () => {
    const s = ev(online(), { type: 'sb_member', member: { guild_id: '7', user: ana, roles: [] } });
    expect(mentionCandidates(s, '10', 'an').map((u) => u.id)).toEqual(['2']);
    expect(mentionCandidates(s, '10', 'zz')).toEqual([]);
    expect(applyMentions('hi @ana, and @anabel', { ana: '2' })).toBe('hi <@2>, and @anabel');
  });
});

test('a GIF link shows as its picture alone; other links and text stay', () => {
  const gif = { url: 'https://tenor.com/view/cat-gif-1', media: true, image: 'https://media.tenor.com/x.gif', fields: [] };
  const card = { ...gif, title: 'Cat' };
  expect(imageOnly(gif)).toBe(true);
  expect(imageOnly(card)).toBe(false);
  expect(imageOnly({ ...gif, image: null })).toBe(false);
  expect(linkShownAsImage('https://tenor.com/view/cat-gif-1', [gif])).toBe(true);
  expect(linkShownAsImage(' https://tenor.com/view/cat-gif-1/ ', [gif])).toBe(true);
  // Text around the link, a card embed, or a different link: the text stays.
  expect(linkShownAsImage('look https://tenor.com/view/cat-gif-1', [gif])).toBe(false);
  expect(linkShownAsImage('https://tenor.com/view/cat-gif-1', [card])).toBe(false);
  expect(linkShownAsImage('https://tenor.com/view/dog-gif-2', [gif])).toBe(false);
  expect(linkShownAsImage('https://tenor.com/view/cat-gif-1', [])).toBe(false);
});

describe('channels without a read state', () => {
  // The instance keeps one only for channels you opened, wrote in or were named in.
  const at = (iso: string) => String(BigInt(Date.parse(iso) - 1420070400000) << 22n);
  const old = at('2025-01-01T00:00:00Z');
  const recent = at('2026-06-01T00:00:00Z');
  const mine = member([], { joined_at: '2026-03-01T00:00:00Z' });
  const g = permGuild();
  const club: SbGuild = {
    ...g,
    channels: [
      { ...g.channels![0], last_message_id: recent },
      { ...g.channels![1], last_message_id: old },
      { ...g.channels![2], last_message_id: recent },
      { id: '20', guild_id: '7', kind: 0, name: 'empty', position: 6, recipients: [], overwrites: [] },
      { id: '21', guild_id: '7', kind: 11, name: 'a thread', position: 0, parent_id: '10', recipients: [], overwrites: [], last_message_id: recent },
      { id: '22', guild_id: '7', kind: 11, name: 'put away', position: 0, parent_id: '10', recipients: [], overwrites: [], last_message_id: recent, archived: true },
    ],
  };
  const start = (guilds: SbGuild[], read_states: { channel_id: string; last_read?: string | null; mentions: number }[] = [], members = [mine]) =>
    ev(sbReduce(sbInitial, { t: 'signin' }), { type: 'sb_ready', user: me, guilds, dms: [], members, read_states });

  it('are unread when something was written since you joined', () => {
    const s = start([club]);
    expect(s.chans['10']?.unread).toBe(1);
    // A thread too, though you never opened it.
    expect(s.chans['21']?.unread).toBe(1);
    // Older than your joining, empty, or an archived thread: nothing.
    for (const id of ['11', '20', '22']) expect(s.chans[id]?.unread ?? 0).toBe(0);
    // The server shows its dot, without the channel you can't see.
    expect(unreadIn(s, '7')).toBe(2);
    expect(mentionsIn(s, '7')).toBe(0);
  });

  it('stay unread when another device read only part of the way', () => {
    const s = ev(start([club]), { type: 'sb_ack', channel_id: '10', message_id: old });
    expect(s.chans['10']).toMatchObject({ unread: 1, lastRead: old });
  });

  it('stay quiet when it is not known when you joined', () => {
    expect(unreadIn(start([club], [], [member([])]), '7')).toBe(0);
  });

  it('are read once acknowledged, also after a reconnect', () => {
    let s = start([club]);
    for (const id of ['10', '21']) s = ev(s, { type: 'sb_ack', channel_id: id, message_id: recent });
    expect(unreadIn(s, '7')).toBe(0);
    s = ev(s, { type: 'sb_ready', user: me, guilds: [club], dms: [], members: [mine], read_states: [] });
    expect(unreadIn(s, '7')).toBe(0);
  });

  it('are compared when the channel list arrives after READY', () => {
    const rs = [{ channel_id: '11', last_read: '100', mentions: 2 }];
    let s = start([{ ...g, channels: null }], rs);
    expect(unreadIn(s, '7')).toBe(0);
    s = ev(s, { type: 'sb_guild', guild: club });
    expect(unreadIn(s, '7')).toBe(3);
    expect(mentionsIn(s, '7')).toBe(2);
    // The same list again after reading them brings nothing back.
    for (const id of ['10', '11', '21']) s = ev(s, { type: 'sb_ack', channel_id: id, message_id: recent });
    s = ev(s, { type: 'sb_guild', guild: club });
    expect(unreadIn(s, '7')).toBe(0);
  });
});

describe('counts, joins and roles that stand out', () => {
  const entry = (id: string, status = 'online', group = 'online') => ({ group, status, member: { guild_id: '7', user: { id, username: id }, roles: [] as string[] } });
  const page = (start: number, entries: ReturnType<typeof entry>[], count: number): BackendEvent => ({ type: 'sb_member_list', guild_id: '7', start, groups: [], entries, member_count: count, online_count: 2 });
  const loaded = (count = 1200) => ev(withMember(member([])), page(0, [entry('a'), entry('b')], count));

  it('follows joins and leaves, once each', () => {
    let s = loaded();
    const g = () => s.guilds.find((x) => x.id === '7')!;
    expect(memberTotal(s, g())).toBe(1200);
    expect(g().member_count).toBe(1200);
    const cat = entry('cat').member;
    s = ev(s, { type: 'sb_member', member: cat, joined: true });
    s = ev(s, { type: 'sb_member', member: cat, joined: true });
    s = ev(s, { type: 'sb_member', member: cat });
    expect(memberTotal(s, g())).toBe(1201);
    s = ev(s, { type: 'sb_member_removed', guild_id: '7', user_id: 'cat' });
    expect(memberTotal(s, g())).toBe(1201);
    s = ev(s, { type: 'sb_member_removed', guild_id: '7', user_id: 'a', left: true });
    expect(memberTotal(s, g())).toBe(1200);
    expect(s.lists['7'].entries.map((e) => e.member.user.id)).toEqual(['b']);
  });

  it('keeps the list when a page past the end comes back empty', () => {
    const s = ev(loaded(), page(0, [], 1199));
    expect(s.lists['7'].entries.length).toBe(2);
    expect(s.lists['7'].memberCount).toBe(1199);
    expect(s.lists['7'].next > 1199).toBe(true);
  });

  it('knows when everyone online is loaded, and counts the offline ones that are not', () => {
    let s = loaded();
    expect(onlineAll(s.lists['7'])).toBe(false);
    s = ev(s, page(300, [entry('zoe', 'offline', 'offline')], 1200));
    expect(onlineAll(s.lists['7'])).toBe(true);
    const off = memberGroups(s.guilds.find((g) => g.id === '7')!, s.lists['7'], s).find((g) => g.id === 'offline')!;
    expect(off.count).toBe(1198);
    expect(off.entries.length).toBe(1);
  });

  it('writes big numbers readably', () => {
    expect([0, 999, 1234, 1234567].map(num)).toEqual(['0', '999', '1,234', '1,234,567']);
  });

  it("takes the instance's own count of members and roles", () => {
    const s = ev(loaded(), { type: 'sb_role_counts', guild_id: '7', total: 1234, counts: { '7': 1234, '70': 56 } });
    expect(memberTotal(s, s.guilds.find((g) => g.id === '7')!)).toBe(1234);
    expect(s.roleCounts['7']['70']).toBe(56);
  });

  it('draws a gradient and a glow only for roles with more colours', () => {
    expect(roleInk({ color: 0xff0000 })).toEqual({ color: '#ff0000' });
    const ink = roleInk({ color: 0xff0000, blend: [0x0000ff] });
    expect(ink.color).toBe('linear-gradient(90deg, #ff0000, #0000ff)');
    expect(!!ink.textShadow).toBe(true);
    expect(rolePaint({ color: 0x00ff00 })).toEqual({ backgroundColor: '#00ff00' });
  });

  it("lists the instance's badges, then the ones flags stand for", () => {
    const names = (d: Parameters<typeof profileBadges>[0]) => profileBadges(d).map((b) => b.description);
    expect(names({})).toEqual([]);
    expect(names({ badges: [{ id: 'x', description: 'Staff' }], flags: 1 | (1 << 9) | (1 << 22) })).toEqual(['Staff', 'Early Supporter', 'Active Developer']);
  });

  it('learns a name from a profile that is not open, and tells your own chat apart', () => {
    const s = ev(sbInitial, { type: 'sb_profile', user_id: '55', user: { id: '55', username: 'owner' } } as BackendEvent);
    expect(s.profile).toBe(null);
    expect(s.users['55'].username).toBe('owner');
    const dm = (id: string) => ({ id: '1', kind: 1, recipients: [{ id, username: id }] }) as any;
    expect(isSelfDm(dm('1'), '1')).toBe(true);
    expect(isSelfDm(dm('2'), '1')).toBe(false);
  });
});
