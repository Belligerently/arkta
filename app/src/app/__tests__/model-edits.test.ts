// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { expect, test } from '@rstest/core';
import { canEdit, findReply, initialState, mergeHistory, reduce, replyTo, type Msg, type State } from '../model.js';
import { xmppNotice } from '../notifications.js';
import type { BackendEvent } from '../xmpp.js';

const ev = (s: State, e: BackendEvent) => reduce(s, { t: 'event', ev: e });
const ANA = 'ana@example.org';
const BEN = 'ben@example.org';
const ROOM = 'lounge@conference.example.org';
const signedIn: State = { ...initialState, signedIn: true, conn: 'online', myJid: 'me@example.org/arkta' };

function joined(): State {
  let s = ev(signedIn, { type: 'room_state', room: ROOM, state: 'joined', nick: 'me' });
  s = ev(s, { type: 'room_message', room: ROOM, nick: 'ana', body: 'helo', id: 'a1', sid: 's-a1', occupant_id: 'occ-ana', timestamp: 10, own: false, delayed: false });
  return s;
}

test('a correction replaces the text of the message it names, without counting again', () => {
  let s = ev(signedIn, { type: 'message_received', id: 'm1', from: ANA, body: 'helo', timestamp: 5 });
  const unread = s.chats[ANA].unread;
  const fix: BackendEvent = { type: 'message_received', id: 'm2', from: `${ANA}/phone`, body: 'hello', timestamp: 6, replace: 'm1' };
  s = ev(s, fix);
  expect(s.chats[ANA].messages).toHaveLength(1);
  expect(s.chats[ANA].messages[0]).toMatchObject({ body: 'hello', edited: true, id: 'm1' });
  expect(s.chats[ANA].unread).toBe(unread);
  expect(xmppNotice(s, fix, 'text')).toBeNull();
});

test('a correction can only change its own sender’s message', () => {
  // Ana can't correct your message; it shows as a message of hers instead.
  let s = reduce(signedIn, { t: 'outgoing', chat: ANA, msg: { key: 'k1', sender: 'me@example.org', own: true, body: 'mine', ts: 1, status: 'pending' } });
  s = ev(s, { type: 'message_sent', id: 'mine-1', client_id: 'k1', to: ANA, body: 'mine', timestamp: 2 });
  s = ev(s, { type: 'message_received', id: 'x', from: ANA, body: 'changed', timestamp: 3, replace: 'mine-1' });
  expect(s.chats[ANA].messages[0].body).toBe('mine');
  expect(s.chats[ANA].messages[1]).toMatchObject({ body: 'changed', own: false, edited: true });
  // Your other device's correction (a sent carbon) can.
  s = ev(s, { type: 'message_received', id: 'y', from: ANA, body: 'mine, fixed', timestamp: 4, own: true, carbon: true, replace: 'mine-1' });
  expect(s.chats[ANA].messages[0]).toMatchObject({ body: 'mine, fixed', edited: true });
});

test('in rooms only the same nick (and occupant, when known) may correct', () => {
  let s = joined();
  // Someone else who took the nick "ana" later.
  s = ev(s, { type: 'room_message', room: ROOM, nick: 'ana', body: 'hijack', id: 'z', occupant_id: 'occ-other', timestamp: 11, own: false, delayed: false, replace: 'a1' });
  expect(s.chats[ROOM].messages[0].body).toBe('helo');
  // Ben can't either.
  s = ev(s, { type: 'room_message', room: ROOM, nick: 'ben', body: 'nope', id: 'z2', timestamp: 12, own: false, delayed: false, replace: 'a1' });
  expect(s.chats[ROOM].messages[0].body).toBe('helo');
  // Ana can.
  const fix: BackendEvent = { type: 'room_message', room: ROOM, nick: 'ana', body: 'hello me', id: 'a2', occupant_id: 'occ-ana', timestamp: 13, own: false, delayed: false, replace: 'a1' };
  s = ev(s, fix);
  expect(s.chats[ROOM].messages[0]).toMatchObject({ body: 'hello me', edited: true });
  expect(s.chats[ROOM].messages).toHaveLength(3);
  // A correction that now names you doesn't notify again.
  expect(xmppNotice(s, fix, 'text')).toBeNull();
});

test('your own room correction applies at once and its echo changes nothing more', () => {
  let s = joined();
  s = reduce(s, { t: 'outgoing', chat: ROOM, msg: { key: 'k1', sender: 'me', own: true, body: 'teh plan', ts: 20, status: 'pending' } });
  s = ev(s, { type: 'room_message', room: ROOM, nick: 'me', body: 'teh plan', id: 'g1', sid: 's-g1', client_id: 'k1', timestamp: 21, own: true, delayed: false });
  expect(s.chats[ROOM].messages[1]).toMatchObject({ id: 'g1', sid: 's-g1', status: 'sent' });
  s = reduce(s, { t: 'edit', key: 'k1', body: 'the plan' });
  s = ev(s, { type: 'room_message', room: ROOM, nick: 'me', body: 'the plan', id: 'g2', client_id: 'e1', timestamp: 22, own: true, delayed: false, replace: 'g1' });
  expect(s.chats[ROOM].messages).toHaveLength(2);
  expect(s.chats[ROOM].messages[1]).toMatchObject({ body: 'the plan', edited: true, id: 'g1' });
});

test('only your latest sent message can be corrected', () => {
  const m = (key: string, own: boolean, status: Msg['status'], id: string | null = key): Msg => ({ key, sender: own ? 'me' : 'ana', own, body: key, ts: 1, status, id });
  const list = [m('a', true, 'sent'), m('b', false, 'received'), m('c', true, 'delivered')];
  expect(canEdit(list, list[2])).toBe(true);
  expect(canEdit(list, list[0])).toBe(false);
  expect(canEdit(list, list[1])).toBe(false);
  // Still sending (no id yet), or failed: not yet.
  expect(canEdit([m('d', true, 'pending', null)], m('d', true, 'pending', null))).toBe(false);
  expect(canEdit([m('e', true, 'failed')], m('e', true, 'failed'))).toBe(false);
});

test('replies point at the room’s id in rooms and the message id in DMs, and resolve back', () => {
  const s = joined();
  const target = s.chats[ROOM].messages[0];
  expect(replyTo(target, 'room', ROOM, s.myJid)).toEqual({ id: 's-a1', to: `${ROOM}/ana`, quote: 'helo' });
  const dm: Msg = { key: 'k', sender: BEN, own: false, body: 'hey', ts: 1, status: 'received', id: 'b1' };
  expect(replyTo(dm, 'dm', BEN, s.myJid)).toEqual({ id: 'b1', to: BEN, quote: 'hey' });
  expect(replyTo({ ...dm, own: true }, 'dm', BEN, s.myJid)?.to).toBe('me@example.org');
  expect(replyTo({ ...dm, id: null }, 'dm', BEN, s.myJid)).toBeNull();

  const r = ev(s, { type: 'room_message', room: ROOM, nick: 'ben', body: 'same', id: 'b9', timestamp: 30, own: false, delayed: false, reply: { id: 's-a1', to: `${ROOM}/ana` } });
  const reply = r.chats[ROOM].messages[1];
  expect(findReply(r.chats[ROOM].messages, reply.reply)?.body).toBe('helo');
  expect(findReply(r.chats[ROOM].messages, { id: 'gone' })).toBeUndefined();
});

test('history applies corrections to what it loads and keeps reply references', () => {
  const list = mergeHistory(
    [],
    [
      { id: 'A1', msg_id: 'o1', sender: 'ana', own: false, body: 'helo', timestamp: 1 },
      { id: 'A2', msg_id: 'o2', sender: 'ana', own: false, body: 'hello', timestamp: 2, replace: 'o1' },
      { id: 'A3', msg_id: 'o3', sender: 'ben', own: false, body: 'hi', timestamp: 3, reply: { id: 'A1' } },
      // Ben can't correct Ana's message.
      { id: 'A4', msg_id: 'o4', sender: 'ben', own: false, body: 'x', timestamp: 4, replace: 'o1' },
    ],
    true
  );
  expect(list.map((m) => m.body)).toEqual(['hello', 'hi', 'x']);
  expect(list[0]).toMatchObject({ edited: true, sid: 'A1' });
  expect(findReply(list, list[1].reply)?.body).toBe('hello');
});
