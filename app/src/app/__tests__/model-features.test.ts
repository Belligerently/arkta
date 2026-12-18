// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { expect, test } from '@rstest/core';
import { KEEP_XMPP, initialState, mergeHistory, reduce, rows, type Msg, type State } from '../model.js';
import { xmppNotice } from '../notifications.js';
import type { BackendEvent } from '../xmpp.js';

const ev = (s: State, e: BackendEvent) => reduce(s, { t: 'event', ev: e });
const ANA = 'ana@example.org';
const ROOM = 'lounge@conference.example.org';
const signedIn: State = { ...initialState, signedIn: true, conn: 'online', myJid: 'me@example.org/arkta' };

test('a sent carbon shows as your own message and never counts or notifies', () => {
  let s = ev(signedIn, { type: 'message_received', id: 'm1', from: ANA, body: 'from my phone', timestamp: 5, own: true, carbon: true });
  const m = s.chats[ANA].messages[0];
  expect(m.own).toBe(true);
  expect(m.sender).toBe('me@example.org');
  expect(s.chats[ANA].unread).toBe(0);
  expect(xmppNotice(s, { type: 'message_received', id: 'm1', from: ANA, body: 'from my phone', timestamp: 5, own: true, carbon: true }, 'text')).toBeNull();
  // The same carbon again is not a second message.
  s = ev(s, { type: 'message_received', id: 'm1', from: ANA, body: 'from my phone', timestamp: 5, own: true, carbon: true });
  expect(s.chats[ANA].messages).toHaveLength(1);
});

test('a received carbon counts like any incoming message', () => {
  const s = ev(signedIn, { type: 'message_received', id: 'r1', from: ANA, body: 'hi', timestamp: 5, carbon: true });
  expect(s.chats[ANA].unread).toBe(1);
  expect(xmppNotice(s, { type: 'message_received', id: 'r1', from: ANA, body: 'hi', timestamp: 5, carbon: true }, 'text')).not.toBeNull();
});

test('typing shows until paused, a message arrives, or it expires', () => {
  let s = ev(signedIn, { type: 'contacts', items: [{ jid: ANA, subscription: 'both' }] });
  s = ev(s, { type: 'chat_state', from: `${ANA}/phone`, state: 'composing' });
  expect(s.typing[ANA]).toBeGreaterThan(Date.now());
  expect(rows(s, 'dm', '').find((r) => r.id === ANA)?.preview).toBe('typing…');
  s = ev(s, { type: 'chat_state', from: ANA, state: 'paused' });
  expect(s.typing[ANA]).toBeUndefined();
  s = ev(s, { type: 'chat_state', from: ANA, state: 'composing' });
  s = ev(s, { type: 'message_received', from: ANA, body: 'done', timestamp: 9 });
  expect(s.typing[ANA]).toBeUndefined();
  s = ev(s, { type: 'chat_state', from: ANA, state: 'composing' });
  s = reduce(s, { t: 'tick', now: Date.now() + 31_000 });
  expect(s.typing[ANA]).toBeUndefined();
  // Disconnecting forgets who was typing.
  s = ev(s, { type: 'chat_state', from: ANA, state: 'composing' });
  s = ev(s, { type: 'connection_state', state: 'disconnected' });
  expect(s.typing).toEqual({});
});

test('a receipt marks your message delivered, not someone else’s', () => {
  let s = reduce(signedIn, { t: 'outgoing', chat: ANA, msg: { key: 'c1', sender: 'me@example.org', own: true, body: 'hey', ts: 1, status: 'pending' } });
  s = ev(s, { type: 'message_sent', id: 's1', client_id: 'c1', to: ANA, body: 'hey', timestamp: 2 });
  s = ev(s, { type: 'message_received', id: 's1', from: ANA, body: 'same id, theirs', timestamp: 3 });
  s = ev(s, { type: 'message_delivered', from: `${ANA}/phone`, id: 's1' });
  const [mine, theirs] = s.chats[ANA].messages;
  expect(mine.status).toBe('delivered');
  expect(theirs.status).toBe('received');
  // Unknown ids change nothing.
  expect(ev(s, { type: 'message_delivered', from: ANA, id: 'nope' })).toBe(s);
});

test('own presence is remembered as the backend reports it', () => {
  const s = ev(signedIn, { type: 'own_presence', show: 'dnd', status: 'In a meeting' });
  expect(s.myShow).toBe('dnd');
  expect(s.myStatus).toBe('In a meeting');
});

test('a pending contact says so in the sidebar', () => {
  const s = ev(signedIn, { type: 'contacts', items: [{ jid: ANA, subscription: 'none', pending: true }] });
  expect(rows(s, 'dm', '').find((r) => r.id === ANA)?.preview).toBe('Contact request sent');
});

test('history merges without duplicates, never counts as unread, and pages back', () => {
  let s = ev(signedIn, { type: 'message_received', id: 'live1', from: ANA, body: 'newest', timestamp: 3_000_000 });
  s = reduce(s, { t: 'open', id: ANA, kind: 'dm' });
  s = reduce(s, { t: 'historyLoading', id: ANA });
  expect(s.chats[ANA].history?.loading).toBe(true);
  s = ev(s, {
    type: 'history',
    jid: ANA,
    before: null,
    complete: false,
    messages: [
      { id: 'A1', msg_id: 'o1', sender: ANA, own: false, body: 'first', timestamp: 1_000_000 },
      { id: 'A2', msg_id: 'o2', sender: 'me@example.org', own: true, body: 'second', timestamp: 2_000_000 },
      // The live message again, from the archive.
      { id: 'A3', msg_id: 'live1', sender: ANA, own: false, body: 'newest', timestamp: 3_000_000 },
    ],
  });
  const c = s.chats[ANA];
  expect(c.messages.map((m) => m.body)).toEqual(['first', 'second', 'newest']);
  expect(c.messages[2].aid).toBe('A3');
  expect(c.unread).toBe(0);
  expect(c.history).toEqual({ loading: false, complete: false, error: null, oldest: 'A1' });
  // An older page: the oldest marker moves back; an empty page means the start.
  s = ev(s, { type: 'history', jid: ANA, before: 'A1', complete: false, messages: [{ id: 'A0', sender: ANA, own: false, body: 'zeroth', timestamp: 500_000 }] });
  expect(s.chats[ANA].history?.oldest).toBe('A0');
  s = ev(s, { type: 'history', jid: ANA, before: 'A0', complete: false, messages: [] });
  expect(s.chats[ANA].history?.complete).toBe(true);
  expect(s.chats[ANA].history?.oldest).toBe('A0');
});

test('a server without an archive ends paging with its reason', () => {
  let s = reduce(signedIn, { t: 'historyLoading', id: ANA });
  s = ev(s, { type: 'history', jid: ANA, before: null, complete: false, messages: [], error: "Your server doesn't keep message history." });
  expect(s.chats[ANA].history?.complete).toBe(true);
  expect(s.chats[ANA].history?.error).toContain('history');
  expect(s.chats[ANA].messages).toEqual([]);
});

test('a history page in flight stops loading when the connection drops', () => {
  let s = reduce(signedIn, { t: 'historyLoading', id: ANA });
  s = ev(s, { type: 'connection_state', state: 'disconnected' });
  expect(s.chats[ANA].history?.loading).toBe(false);
});

test('room history dedupes against join history by sender, body and time', () => {
  const have: Msg[] = [{ key: 'k', sender: 'jonas', own: false, body: 'hello', ts: 100_000, status: 'received', delayed: true }];
  const merged = mergeHistory(have, [
    { id: 'R1', sender: 'jonas', own: false, body: 'hello', timestamp: 101_000 },
    { id: 'R0', sender: 'ana', own: false, body: 'earlier', timestamp: 50_000 },
  ]);
  expect(merged.map((m) => m.body)).toEqual(['earlier', 'hello']);
  expect(merged[1].aid).toBe('R1');
  expect(merged.every((m) => m.delayed)).toBe(true);
  // A room uses the same state.
  let s = reduce(signedIn, { t: 'joining', room: ROOM, nick: 'me' });
  s = ev(s, { type: 'history', jid: ROOM, before: null, complete: true, messages: [{ id: 'R5', sender: 'me', own: true, body: 'mine', timestamp: 7 }] });
  expect(s.chats[ROOM].kind).toBe('room');
  expect(s.chats[ROOM].messages[0].own).toBe(true);
});

test('loaded history is not trimmed straight away', () => {
  const items = Array.from({ length: KEEP_XMPP + 50 }, (_, i) => ({ id: `A${i}`, sender: ANA, own: false, body: `m${i}`, timestamp: 1_000_000 + i * 1000 }));
  const s = ev(signedIn, { type: 'history', jid: ANA, before: 'X', complete: false, messages: items });
  expect(s.chats[ANA].messages).toHaveLength(KEEP_XMPP + 50);
});
