// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Lookups that are kept between redraws, or done for many people at once: they must show changes at once.
import { expect, test } from '@rstest/core';
import { displayName, initialState, reduce, roomTitle, rows, type State } from '../model';
import { readable, sbInitial, sbReduce, type SbState } from '../sbmodel';
import type { BackendEvent, SbGuild, SbMember } from '../xmpp';

const xEv = (s: State, ev: BackendEvent) => reduce(s, { t: 'event', ev });
const sbEv = (s: SbState, ev: BackendEvent) => sbReduce(s, { t: 'event', ev });

test('a renamed contact or bookmark shows its new name at once', () => {
  const contact = { jid: 'ana@example.org', name: 'Ana', groups: [] } as unknown as State['contacts'][number];
  const mark = { room: 'club@rooms.example.org', name: 'Club' } as State['bookmarks'][number];
  const s: State = { ...initialState, contacts: [contact, { ...contact, name: 'Second' }], bookmarks: [mark] };
  expect(displayName(s, 'ana@example.org')).toBe('Ana');
  expect(roomTitle(s, mark.room)).toBe('Club');
  const later = { ...xEv(s, { type: 'contacts', items: [{ ...contact, name: 'Ana B' }] }), bookmarks: [{ ...mark, name: 'Book club' }] };
  expect(displayName(later, 'ana@example.org')).toBe('Ana B');
  expect(roomTitle(later, mark.room)).toBe('Book club');
  expect(rows(later, 'dm', '').map((r) => r.title)).toEqual(['Ana B']);
  expect(displayName(later, 'stranger@example.org')).toBe('stranger');
});

const guild = { id: '7', name: 'Club', owner_id: '9', channels: [{ id: '10', guild_id: '7', kind: 0, name: 'general', position: 0, recipients: [] }], roles: [{ id: '50', name: 'Mods', color: 0, position: 1, hoist: false, permissions: '0' }] } as unknown as SbGuild;
const member = (id: string, name: string, guild_id = '7') => ({ guild_id, user: { id, username: name }, nick: null, roles: [] }) as unknown as SbMember;

test('a renamed channel or role shows its new name in old messages', () => {
  const s: SbState = { ...sbInitial, guilds: [guild] };
  expect(readable('<#10> <@&50>', s)).toBe('#general @Mods');
  const later: SbState = { ...s, guilds: [{ ...guild, channels: [{ ...guild.channels![0], name: 'lounge' }], roles: [{ ...guild.roles![0], name: 'Staff' }] }] };
  expect(readable('<#10> <@&50>', later)).toBe('#lounge @Staff');
});

test('a page of members joins the ones already known, in each server', () => {
  let s: SbState = { ...sbInitial, guilds: [guild], members: { '7': { '2': member('2', 'ana') }, '8': { '2': member('2', 'ana', '8') } } };
  const before = s.members;
  const entry = (m: SbMember) => ({ group: 'online', member: m, status: 'online', activity: null });
  s = sbEv(s, { type: 'sb_member_list', guild_id: '7', start: 0, groups: [], entries: [entry(member('3', 'bo')), entry(member('4', 'cy')), entry(member('3', 'bobby'))], member_count: 3, online_count: 3 } as unknown as BackendEvent);
  expect(Object.keys(s.members['7']).sort()).toEqual(['2', '3', '4']);
  expect(s.members['7']['3'].user.username).toBe('bobby');
  expect(Object.keys(s.members['8'])).toEqual(['2']);
  expect(readable('<@3> <@4> <@99>', s)).toBe('@bobby @cy @someone');
  // The state before it is left alone.
  expect(Object.keys(before['7'])).toEqual(['2']);
});

test('someone who changed their name is mentioned by the latest one', () => {
  const was = { id: '3', username: 'bo' };
  const now = { id: '3', username: 'bobby' };
  expect(readable('<@3>', sbInitial, [was, now])).toBe('@bobby');
  const dm = (id: string, u: typeof was) => ({ id, kind: 1, position: 0, recipients: [u] });
  expect(readable('<@3>', { ...sbInitial, dms: [dm('20', was), dm('21', now)] })).toBe('@bobby');
});
