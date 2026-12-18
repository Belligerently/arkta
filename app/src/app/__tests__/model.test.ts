// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { expect, test } from '@rstest/core';
import { initialState, mentionsNick, reduce, rows, timeline, xmppPings, type Msg, type State } from '../model.js';
import type { BackendEvent } from '../xmpp.js';

const ev = (s: State, e: BackendEvent) => reduce(s, { t: 'event', ev: e });
const ROOM = 'lounge@conference.example.org';

test('room join flow builds occupants and marks joined', () => {
  let s = reduce(initialState, { t: 'joining', room: ROOM, nick: 'me' });
  expect(s.rooms[ROOM].status).toBe('joining');
  s = ev(s, { type: 'occupant', room: ROOM, nick: 'ann', role: 'moderator', affiliation: 'owner', available: true, is_self: false });
  s = ev(s, { type: 'occupant', room: ROOM, nick: 'me', role: 'participant', affiliation: 'none', available: true, is_self: true });
  s = ev(s, { type: 'room_state', room: ROOM, state: 'joined', nick: 'me' });
  expect(s.rooms[ROOM].status).toBe('joined');
  expect(Object.keys(s.rooms[ROOM].occupants).sort()).toEqual(['ann', 'me']);
  s = ev(s, { type: 'occupant', room: ROOM, nick: 'ann', role: 'none', affiliation: 'owner', available: false, is_self: false });
  expect(Object.keys(s.rooms[ROOM].occupants)).toEqual(['me']);
});

test('reflected room message confirms the pending local copy', () => {
  let s = reduce(initialState, { t: 'joining', room: ROOM, nick: 'me' });
  const msg: Msg = { key: 'c1', sender: 'me', own: true, body: 'hi', ts: 1, status: 'pending' };
  s = reduce(s, { t: 'outgoing', chat: ROOM, msg });
  s = ev(s, { type: 'room_message', room: ROOM, nick: 'me', body: 'hi', id: 'x1', client_id: 'c1', timestamp: 2, own: true, delayed: false });
  expect(s.chats[ROOM].messages).toHaveLength(1);
  expect(s.chats[ROOM].messages[0].status).toBe('sent');
});

test('history is inserted chronologically and does not count as unread', () => {
  let s = reduce(initialState, { t: 'joining', room: ROOM, nick: 'me' });
  s = ev(s, { type: 'room_message', room: ROOM, nick: 'a', body: 'new', id: '2', timestamp: 200, own: false, delayed: false });
  s = ev(s, { type: 'room_message', room: ROOM, nick: 'b', body: 'old', id: '1', timestamp: 100, own: false, delayed: true });
  expect(s.chats[ROOM].messages.map((m) => m.body)).toEqual(['old', 'new']);
  expect(s.chats[ROOM].unread).toBe(1);
  // Duplicate id from the same nick is ignored (history replay on rejoin).
  s = ev(s, { type: 'room_message', room: ROOM, nick: 'b', body: 'old', id: '1', timestamp: 100, own: false, delayed: true });
  expect(s.chats[ROOM].messages).toHaveLength(2);
});

test('room errors are attached to the room and surfaced', () => {
  let s = { ...initialState, signedIn: true };
  s = ev(s, { type: 'error', code: 'room', room: ROOM, message: 'Nickname already in use' });
  expect(s.rooms[ROOM].error).toBe('Nickname already in use');
  expect(s.notices).toHaveLength(1);
});

test('avatars and bookmarks feed the conversation list', () => {
  let s = { ...initialState, signedIn: true };
  s = ev(s, { type: 'avatar', jid: 'bob@example.org', data: 'data:image/png;base64,AA==' });
  s = ev(s, { type: 'bookmarks', items: [{ room: ROOM, name: 'Lounge', nick: 'me', autojoin: true }] });
  s = ev(s, { type: 'contacts', items: [{ jid: 'bob@example.org', name: 'Bob', subscription: 'both' }] });
  expect(s.avatars['bob@example.org']).toContain('data:image/png');
  const r = rows(s, 'all', '');
  expect(r.map((x) => x.title).sort()).toEqual(['Bob', 'Lounge']);
  expect(rows(s, 'room', '').map((x) => x.id)).toEqual([ROOM]);
  expect(rows(s, 'all', 'lou').map((x) => x.id)).toEqual([ROOM]);
});

test('timeline groups consecutive messages and splits days', () => {
  const base = new Date(2026, 0, 2, 10, 0).getTime();
  const m = (k: string, sender: string, ts: number): Msg => ({ key: k, sender, own: false, body: k, ts, status: 'received' });
  const items = timeline(
    [m('a', 'x', base), m('b', 'x', base + 60000), m('c', 'y', base + 120000), m('d', 'y', base + 86400000)],
    base + 86400000
  );
  expect(items.map((i) => i.t)).toEqual(['day', 'group', 'group', 'day', 'group']);
  const first = items[1];
  expect(first.t === 'group' && first.msgs.length).toBe(2);
});

// ---- room detection, invites, join problems ----
import { joinProblem, normalizeAddress } from '../model.js';

test('normalizeAddress accepts URIs, names on the room service, and rejects junk', () => {
  expect(normalizeAddress('xmpp:Team@Conference.Example.org?join')).toEqual({ jid: 'team@conference.example.org', guessed: false });
  expect(normalizeAddress('#lounge', 'conference.example.org')).toEqual({ jid: 'lounge@conference.example.org', guessed: true });
  expect(normalizeAddress('bob@example.org/phone')).toEqual({ jid: 'bob@example.org', guessed: false });
  expect(normalizeAddress('lounge')).toBeNull();
  expect(normalizeAddress('two words', 'conference.example.org')).toBeNull();
  expect(normalizeAddress('   ')).toBeNull();
});

test('joinProblem maps XMPP conditions to a fix', () => {
  expect(joinProblem({ errorCondition: 'conflict', error: 'x' }, 'me')?.fix).toBe('nick');
  expect(joinProblem({ errorCondition: 'not-authorized', error: 'x' }, 'me')?.fix).toBe('password');
  expect(joinProblem({ errorCondition: 'forbidden', error: 'x' }, 'me')?.fix).toBe('forget');
  expect(joinProblem({ errorCondition: 'registration-required', error: 'x' }, 'me')?.fix).toBe('retry');
  expect(joinProblem({ error: 'Something odd' }, 'me')).toEqual({ text: 'Something odd', fix: 'retry' });
  expect(joinProblem({}, 'me')).toBeNull();
});

test('address lookups only accept answers to requests we made', () => {
  let s = reduce(initialState, { t: 'lookup', id: 'r1', jid: 'alice@example.org' });
  expect(s.lookups.r1).toBeNull();
  s = ev(s, { type: 'address_info', request_id: 'r1', jid: ROOM, kind: 'room', room: null });
  expect(s.lookups.r1?.kind).toBe('room');
  const before = s;
  s = ev(s, { type: 'address_info', request_id: 'nope', jid: ROOM, kind: 'account' });
  expect(s).toBe(before);
});

test('invites are kept once per room and cleared on join', () => {
  let s = { ...initialState, signedIn: true };
  s = ev(s, { type: 'room_invite', room: ROOM, from: 'theo@example.org/phone', reason: 'hi' });
  s = ev(s, { type: 'room_invite', room: ROOM, from: 'ana@example.org' });
  expect(s.invites).toHaveLength(1);
  expect(s.invites[0].from).toBe('ana@example.org');
  s = reduce(s, { t: 'joining', room: ROOM, nick: 'me' });
  expect(s.invites).toHaveLength(0);
  // Invites to a room we are already in are ignored.
  s = ev(s, { type: 'room_invite', room: ROOM, from: 'x@example.org' });
  expect(s.invites).toHaveLength(0);
});

test('room errors in the open room stay inline; elsewhere they toast', () => {
  let s = reduce({ ...initialState, signedIn: true }, { t: 'open', id: ROOM, kind: 'room' });
  s = ev(s, { type: 'error', code: 'room', room: ROOM, condition: 'conflict', message: 'Nickname taken' });
  expect(s.rooms[ROOM].errorCondition).toBe('conflict');
  expect(s.notices).toHaveLength(0);
  s = ev(s, { type: 'error', code: 'room', room: 'other@conference.example.org', message: 'Banned' });
  expect(s.notices).toHaveLength(1);
});

test('room info and services land in state', () => {
  let s = ev(initialState, { type: 'room_services', services: ['conference.example.org'] });
  expect(s.roomServices).toEqual(['conference.example.org']);
  s = ev(s, {
    type: 'room_info',
    room: ROOM,
    info: { name: 'Lounge', description: 'd', occupants: 3, password_protected: false, members_only: true, moderated: false, persistent: true, public: true, nonanonymous: false },
  });
  expect(s.rooms[ROOM].name).toBe('Lounge');
  expect(s.rooms[ROOM].info?.members_only).toBe(true);
});

test('cancelling a join returns the room to not-joined, keeping it listed', () => {
  let s = reduce({ ...initialState, signedIn: true }, { t: 'joining', room: ROOM, nick: 'me' });
  expect(s.rooms[ROOM].status).toBe('joining');
  s = reduce(s, { t: 'leave', room: ROOM, forget: false });
  s = ev(s, { type: 'room_state', room: ROOM, state: 'left' });
  expect(s.rooms[ROOM].status).toBe('left');
  expect(s.chats[ROOM]).toBeDefined();
  s = reduce(s, { t: 'leave', room: ROOM, forget: true });
  expect(s.rooms[ROOM]).toBeUndefined();
  expect(s.chats[ROOM]).toBeUndefined();
});

test('a removed room stays removed when the server confirms the leave', () => {
  let s = reduce({ ...initialState, signedIn: true }, { t: 'joining', room: ROOM, nick: 'me' });
  s = ev(s, { type: 'room_state', room: ROOM, state: 'joined', nick: 'me' });
  s = reduce(s, { t: 'open', id: ROOM, kind: 'room' });
  s = reduce(s, { t: 'leave', room: ROOM, forget: true });
  // What the backend and server send afterwards:
  s = ev(s, { type: 'room_state', room: ROOM, state: 'left' });
  s = ev(s, { type: 'occupant', room: ROOM, nick: 'me', available: false, is_self: true, role: 'none', affiliation: 'none' } as any);
  s = ev(s, { type: 'bookmarks', items: [] });
  expect(s.rooms[ROOM]).toBeUndefined();
  expect(s.chats[ROOM]).toBeUndefined();
  expect(rows(s, 'all', '').some((r) => r.id === ROOM)).toBe(false);
  // Joining again brings it back.
  s = reduce(s, { t: 'joining', room: ROOM, nick: 'me' });
  s = ev(s, { type: 'room_state', room: ROOM, state: 'joined', nick: 'me' });
  expect(s.rooms[ROOM].status).toBe('joined');
});

test('a missing or unreadable saved password shows on the sign-in page, not as a toast', () => {
  for (const code of ['no_saved_password', 'keychain']) {
    let s = reduce(initialState, { t: 'signin' });
    s = reduce(s, { t: 'event', ev: { type: 'error', code, message: 'No saved password.' } as BackendEvent });
    expect(s.busy).toBe(false);
    expect(s.loginError).toBe('No saved password.');
    expect(s.notices.length).toBe(0);
  }
});

// ---- Audit fixes (XMPP side) ----

const PEER = 'ann@example.org';
const online = (s: State) => ev(s, { type: 'connection_state', state: 'online', jid: 'me@example.org/r' });

test('going offline forgets presence, fails pending sends and ends waits', () => {
  let s = online(initialState);
  s = ev(s, { type: 'presence', jid: PEER, show: 'online' });
  s = reduce(s, { t: 'outgoing', chat: PEER, msg: { key: 'c1', sender: 'me', own: true, body: 'hi', ts: 1, status: 'pending' } });
  s = reduce(s, { t: 'lookup', id: 'r1', jid: 'bob@example.org' });
  s = reduce(s, { t: 'browse', service: 'conference.example.org' });
  s = ev(s, { type: 'connection_state', state: 'disconnected' });
  expect(s.presence[PEER]).toBeUndefined();
  expect(s.chats[PEER].messages[0].status).toBe('failed');
  expect(s.lookups.r1).toMatchObject({ jid: 'bob@example.org', kind: 'unknown' });
  expect(s.directory['conference.example.org']).toBeUndefined();
  expect(s.directoryError['conference.example.org']).toBeTruthy();
  // A late echo still confirms the bubble.
  s = ev(s, { type: 'message_sent', id: 'm1', client_id: 'c1', to: PEER, body: 'hi', timestamp: 2 });
  expect(s.chats[PEER].messages[0].status).toBe('sent');
});

test('a refused room message never becomes a join problem', () => {
  let s = reduce(initialState, { t: 'joining', room: ROOM, nick: 'me' });
  s = ev(s, { type: 'room_state', room: ROOM, state: 'joined', nick: 'me' });
  s = ev(s, { type: 'error', code: 'send_failed', message: 'Message not delivered: you may not speak in this room.', room: ROOM, condition: 'forbidden' });
  expect(s.rooms[ROOM].errorCondition ?? null).toBeNull();
  s = ev(s, { type: 'room_state', room: ROOM, state: 'left' });
  expect(joinProblem(s.rooms[ROOM], 'me')).toBeNull();
});

test('leaving clears an old join problem', () => {
  let s = reduce(initialState, { t: 'joining', room: ROOM, nick: 'me' });
  s = ev(s, { type: 'error', code: 'room', message: 'Banned', room: ROOM, condition: 'forbidden' });
  expect(joinProblem(s.rooms[ROOM], 'me')?.fix).toBe('forget');
  s = reduce(s, { t: 'leave', room: ROOM, forget: false });
  expect(joinProblem(s.rooms[ROOM], 'me')).toBeNull();
});

test('a failed room list can be retried', () => {
  const svc = 'conference.example.org';
  let s = reduce(initialState, { t: 'browse', service: svc });
  expect(s.directory[svc]).toBeNull();
  s = ev(s, { type: 'room_directory', service: svc, items: [], error: 'No answer.' });
  expect(s.directory[svc]).toBeUndefined();
  expect(s.directoryError[svc]).toBe('No answer.');
  s = reduce(s, { t: 'browse', service: svc });
  expect(s.directory[svc]).toBeNull();
  expect(s.directoryError[svc]).toBeUndefined();
  s = ev(s, { type: 'room_directory', service: svc, items: [{ room: `a@${svc}` }] });
  expect(s.directory[svc]).toHaveLength(1);
});

test('a join that could not be sent goes back to not joined', () => {
  let s = reduce(initialState, { t: 'joining', room: ROOM, nick: 'me' });
  s = ev(s, { type: 'error', code: 'not_connected', message: 'Not connected', room: ROOM });
  expect(s.rooms[ROOM].status).toBe('idle');
  expect(joinProblem(s.rooms[ROOM], 'me')).toBeNull();
});

test('a bounced DM marks its bubble failed', () => {
  let s = online(initialState);
  s = reduce(s, { t: 'outgoing', chat: PEER, msg: { key: 'c1', sender: 'me', own: true, body: 'hi', ts: 1, status: 'pending' } });
  s = ev(s, { type: 'message_sent', id: 'm1', client_id: 'c1', to: PEER, body: 'hi', timestamp: 2 });
  s = ev(s, { type: 'error', code: 'send_failed', message: 'Not delivered', client_id: 'c1' });
  expect(s.chats[PEER].messages[0].status).toBe('failed');
});

test('offline messages keep their send time and order', () => {
  let s = online(initialState);
  s = ev(s, { type: 'message_received', from: `${PEER}/phone`, body: 'later', timestamp: 300 });
  s = ev(s, { type: 'message_received', from: `${PEER}/phone`, body: 'earlier', timestamp: 100, delayed: true });
  expect(s.chats[PEER].messages.map((m) => m.body)).toEqual(['earlier', 'later']);
  expect(s.chats[PEER].messages[0].delayed).toBe(true);
});

test('messages in the open chat count while the Spacebar screens show', () => {
  let s = reduce(online(initialState), { t: 'open', id: PEER, kind: 'dm' });
  s = ev(s, { type: 'message_received', from: PEER, body: 'seen', timestamp: 1 });
  expect(s.chats[PEER].unread).toBe(0);
  s = reduce(s, { t: 'visible', on: false });
  s = ev(s, { type: 'message_received', from: PEER, body: 'unseen', timestamp: 2 });
  expect(s.chats[PEER].unread).toBe(1);
  expect(xmppPings(s)).toBe(1);
  s = reduce(s, { t: 'visible', on: true });
  expect(s.chats[PEER].unread).toBe(0);
  expect(xmppPings(s)).toBe(0);
});

test('room messages are bold; only your nick gets a number', () => {
  let s = reduce(initialState, { t: 'joining', room: ROOM, nick: 'mara' });
  s = ev(s, { type: 'room_state', room: ROOM, state: 'joined', nick: 'mara' });
  s = ev(s, { type: 'room_message', room: ROOM, nick: 'a', body: 'lunch?', id: '1', timestamp: 1, own: false, delayed: false });
  s = ev(s, { type: 'room_message', room: ROOM, nick: 'a', body: 'Mara: you in?', id: '2', timestamp: 2, own: false, delayed: false });
  s = ev(s, { type: 'room_message', room: ROOM, nick: 'a', body: 'ask maralyn', id: '3', timestamp: 3, own: false, delayed: false });
  const r = rows(s, 'room', '').find((x) => x.id === ROOM)!;
  expect(r.unread).toBe(3);
  expect(r.mentions).toBe(1);
  s = reduce(s, { t: 'open', id: ROOM, kind: 'room' });
  expect(s.chats[ROOM].mentions).toBe(0);
});

test('nick mentions need a whole word', () => {
  expect(mentionsNick('hey mara!', 'mara')).toBe(true);
  expect(mentionsNick('@Mara, look', 'mara')).toBe(true);
  expect(mentionsNick('maralyn', 'mara')).toBe(false);
  expect(mentionsNick('a.b+c here', 'a.b+c')).toBe(true);
  expect(mentionsNick('anything', '')).toBe(false);
});

test('contact requests are listed once and cleared when answered', () => {
  let s = online(initialState);
  s = ev(s, { type: 'subscription_request', jid: PEER, status: 'hi, it is Ann' });
  s = ev(s, { type: 'subscription_request', jid: PEER });
  expect(s.requests).toEqual([{ jid: PEER, status: 'hi, it is Ann' }]);
  expect(xmppPings(s)).toBe(1);
  s = reduce(s, { t: 'answerRequest', jid: PEER });
  expect(s.requests).toEqual([]);
});
