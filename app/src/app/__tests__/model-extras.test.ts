// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { expect, test } from '@rstest/core';
import { initialState, isImage, mediaAutoload, meIn, msgText, reactionList, reduce, refId, rows, searchMsgs, toggleReaction, type Msg, type State } from '../model.js';
import type { BackendEvent } from '../xmpp.js';

const ev = (s: State, e: BackendEvent) => reduce(s, { t: 'event', ev: e });
const ANA = 'ana@example.org';
const ME = 'me@example.org';
const ROOM = 'lounge@conference.example.org';
const signedIn: State = { ...initialState, signedIn: true, conn: 'online', myJid: `${ME}/arkta` };

function dm(): State {
  let s = ev(signedIn, { type: 'message_received', id: 'a1', from: `${ANA}/phone`, body: 'lunch?', timestamp: 10 });
  s = reduce(s, { t: 'outgoing', chat: ANA, msg: { key: 'k1', sender: ME, own: true, body: 'sure', ts: 11, status: 'pending' } });
  return ev(s, { type: 'message_sent', id: 'm1', client_id: 'k1', to: ANA, body: 'sure', timestamp: 12 });
}

function joined(): State {
  let s = ev(signedIn, { type: 'room_state', room: ROOM, state: 'joined', nick: 'me' });
  s = ev(s, { type: 'room_message', room: ROOM, nick: 'ana', body: 'hello room', id: 'a1', sid: 's-a1', occupant_id: 'occ-ana', timestamp: 10, own: false, delayed: false });
  return ev(s, { type: 'room_message', room: ROOM, nick: 'me', body: 'hi ana', id: 'm1', sid: 's-m1', timestamp: 11, own: true, delayed: false });
}

test('reactions replace the sender’s whole set and group by emoji', () => {
  let s = dm();
  s = ev(s, { type: 'reactions', chat: ANA, sender: ANA, id: 'm1', emojis: ['👍', '🎉'], own: false });
  s = ev(s, { type: 'reactions', chat: ANA, sender: ME, id: 'm1', emojis: ['👍'], own: true });
  const m = s.chats[ANA].messages[1];
  expect(reactionList(m, ME)).toEqual([
    { emoji: '👍', count: 2, mine: true },
    { emoji: '🎉', count: 1, mine: false },
  ]);
  // A new set replaces the old one; an empty one removes it.
  s = ev(s, { type: 'reactions', chat: ANA, sender: ANA, id: 'm1', emojis: [], own: false });
  expect(reactionList(s.chats[ANA].messages[1], ME)).toEqual([{ emoji: '👍', count: 1, mine: true }]);
  // Reactions to a message that isn't loaded change nothing.
  expect(ev(s, { type: 'reactions', chat: ANA, sender: ANA, id: 'nope', emojis: ['👍'], own: false })).toBe(s);
});

test('toggling your reaction sends your full set, and shows at once', () => {
  let s = dm();
  const m = s.chats[ANA].messages[0];
  expect(meIn(s, ANA)).toBe(ME);
  expect(toggleReaction(m, ME, '👍')).toEqual(['👍']);
  s = reduce(s, { t: 'react', chat: ANA, key: m.key, emojis: ['👍', '❤️'] });
  const after = s.chats[ANA].messages[0];
  expect(after.reactions?.[ME]).toEqual(['👍', '❤️']);
  expect(toggleReaction(after, ME, '👍')).toEqual(['❤️']);
  s = reduce(s, { t: 'react', chat: ANA, key: m.key, emojis: [] });
  expect(s.chats[ANA].messages[0].reactions?.[ME]).toBeUndefined();
});

test('room reactions and deletions point at the room’s id, by nickname', () => {
  let s = joined();
  expect(meIn(s, ROOM)).toBe('me');
  const ana = s.chats[ROOM].messages[0];
  expect(refId(ana, true)).toBe('s-a1');
  expect(refId(ana, false)).toBe('a1');
  s = ev(s, { type: 'reactions', chat: ROOM, sender: 'ben', id: 's-a1', emojis: ['😂'], own: false });
  expect(s.chats[ROOM].messages[0].reactions).toEqual({ ben: ['😂'] });
  // The sender's own id doesn't match in a room.
  expect(ev(s, { type: 'reactions', chat: ROOM, sender: 'ben', id: 'a1', emojis: ['👍'], own: false })).toBe(s);
});

test('only the author can delete a message', () => {
  let s = dm();
  // Ana can't delete your message.
  const t1 = ev(s, { type: 'retracted', chat: ANA, sender: ANA, id: 'm1', own: false });
  expect(t1.chats[ANA].messages[1].retracted).toBeFalsy();
  // She can delete hers; it keeps its place and loses its text, file and reactions.
  s = ev(s, { type: 'reactions', chat: ANA, sender: ME, id: 'a1', emojis: ['👍'], own: true });
  s = ev(s, { type: 'retracted', chat: ANA, sender: ANA, id: 'a1', own: false });
  const gone = s.chats[ANA].messages[0];
  expect(gone).toMatchObject({ retracted: true, body: '' });
  expect(gone.reactions).toBeUndefined();
  expect(msgText(gone)).toBe('Message deleted');
  // Yours, deleted from another device.
  s = ev(s, { type: 'retracted', chat: ANA, sender: ME, id: 'm1', own: true });
  expect(s.chats[ANA].messages[1].retracted).toBe(true);
  // Reactions to a deleted message are ignored.
  expect(ev(s, { type: 'reactions', chat: ANA, sender: ANA, id: 'a1', emojis: ['👍'], own: false })).toBe(s);
});

test('in rooms the nickname and occupant id must match the author', () => {
  let s = joined();
  // Someone else using the nickname later (another occupant id) can't.
  const t1 = ev(s, { type: 'retracted', chat: ROOM, sender: 'ana', id: 's-a1', own: false, occupant_id: 'occ-other' });
  expect(t1.chats[ROOM].messages[0].retracted).toBeFalsy();
  const t2 = ev(s, { type: 'retracted', chat: ROOM, sender: 'ben', id: 's-a1', own: false });
  expect(t2.chats[ROOM].messages[0].retracted).toBeFalsy();
  s = ev(s, { type: 'retracted', chat: ROOM, sender: 'ana', id: 's-a1', own: false, occupant_id: 'occ-ana' });
  expect(s.chats[ROOM].messages[0].retracted).toBe(true);
  // Your own deletion shows at once.
  const mine = s.chats[ROOM].messages[1];
  s = reduce(s, { t: 'retract', key: mine.key });
  expect(s.chats[ROOM].messages[1]).toMatchObject({ retracted: true, body: '' });
});

test('shared files: an upload shows while it runs, then takes its link', () => {
  let s = reduce(signedIn, { t: 'outgoing', chat: ANA, msg: { key: 'f1', sender: ME, own: true, body: '', ts: 1, status: 'pending', attachment: { url: '', name: 'plan.pdf', size: 1200 } } });
  expect(msgText(s.chats[ANA].messages[0])).toBe('📎 plan.pdf');
  const url = 'https://upload.example.org/x/plan.pdf';
  s = ev(s, { type: 'message_sent', id: 'u1', client_id: 'f1', to: ANA, body: url, timestamp: 2, attachment: { url, name: 'plan.pdf', size: 1200, mime: 'application/pdf' } });
  const m = s.chats[ANA].messages[0];
  expect(m).toMatchObject({ status: 'sent', body: url, attachment: { url, name: 'plan.pdf' } });
  expect(msgText(m)).toBe('📎 plan.pdf');
  expect(isImage(m.attachment!)).toBe(false);
  // Incoming, with a caption-less link body.
  s = ev(s, { type: 'message_received', id: 'i1', from: ANA, body: 'https://upload.example.org/y/cat.jpg', timestamp: 3, attachment: { url: 'https://upload.example.org/y/cat.jpg' } });
  const pic = s.chats[ANA].messages[1];
  expect(isImage(pic.attachment!)).toBe(true);
  expect(rows(s, 'dm', '')[0].preview).toContain('📎');
});

test('pictures load by themselves only from the conversation’s own servers', () => {
  const own = 'example.org';
  expect(mediaAutoload('https://upload.example.org/a.png', { own })).toBe(true);
  expect(mediaAutoload('https://upload.ana.net/a.png', { own, sender: 'ana.net' })).toBe(true);
  expect(mediaAutoload('https://share.chat.org/a.png', { own, roomService: 'conference.chat.org' })).toBe(true);
  expect(mediaAutoload('https://tracker.example.com/a.png', { own, sender: 'ana.net' })).toBe(false);
  // Look-alike hosts and plain http don't count.
  expect(mediaAutoload('https://example.org.evil.com/a.png', { own })).toBe(false);
  expect(mediaAutoload('https://notexample.org/a.png', { own })).toBe(false);
  expect(mediaAutoload('http://upload.example.org/a.png', { own })).toBe(false);
  // A two-label service isn't widened to its top-level domain.
  expect(mediaAutoload('https://x.org/a.png', { own, roomService: 'muc.org' })).toBe(false);
});

test('media results are kept by link, with failures as empty', () => {
  let s = reduce(signedIn, { t: 'mediaLoading', key: 'https://a/x.png' });
  expect(s.media['https://a/x.png']).toBeNull();
  s = ev(s, { type: 'media', key: 'https://a/x.png', data: 'data:image/png;base64,AA' });
  expect(s.media['https://a/x.png']).toBe('data:image/png;base64,AA');
  s = ev(s, { type: 'media', key: 'https://a/y.png', data: null });
  expect(s.media['https://a/y.png']).toBe('');
  for (let i = 0; i < 80; i++) s = ev(s, { type: 'media', key: `https://a/${i}.png`, data: null });
  expect(Object.keys(s.media).length).toBeLessThanOrEqual(60);
});

test('saved history merges once, and waits for its room to be listed', () => {
  const saved = [
    { id: 'a1', sender: ANA, own: false, body: 'lunch?', ts: 10 },
    { id: 'old', sender: ANA, own: false, body: 'earlier', ts: 5, reactions: { [ME]: ['👍'] } },
  ];
  let s = ev(dm(), { type: 'cached', jid: ANA, room: false, messages: saved });
  const list = s.chats[ANA].messages;
  // 'lunch?' was already there; 'earlier' goes first.
  expect(list.map((m) => m.body)).toEqual(['earlier', 'lunch?', 'sure']);
  expect(list[0]).toMatchObject({ cached: true, delayed: true, reactions: { [ME]: ['👍'] } });
  // Sent again (every sign-in): nothing doubles.
  s = ev(s, { type: 'cached', jid: ANA, room: false, messages: saved });
  expect(s.chats[ANA].messages).toHaveLength(3);
  // A saved room shows once the room is listed (joining, bookmarks or state).
  let r = ev(signedIn, { type: 'cached', jid: ROOM, room: true, messages: [{ sid: 's-1', sender: 'ana', own: false, body: 'yo', ts: 3 }] });
  expect(r.chats[ROOM]).toBeUndefined();
  expect(r.pendingCache[ROOM]).toHaveLength(1);
  r = ev(r, { type: 'room_state', room: ROOM, state: 'joining', nick: 'me' });
  expect(r.chats[ROOM].messages.map((m) => m.body)).toEqual(['yo']);
  expect(r.pendingCache[ROOM]).toBeUndefined();
  // The archive's copy of the same message doesn't double it.
  r = ev(r, { type: 'room_state', room: ROOM, state: 'joined', nick: 'me' });
  r = ev(r, { type: 'history', jid: ROOM, room: true, messages: [{ id: 's-1', sender: 'ana', body: 'yo (edited later)', timestamp: 3, own: false }], complete: true });
  expect(r.chats[ROOM].messages).toHaveLength(1);
});

test('forgotten rooms ignore their saved history', () => {
  const s: State = { ...signedIn, forgotten: [ROOM] };
  expect(ev(s, { type: 'cached', jid: ROOM, room: true, messages: [{ sender: 'ana', own: false, body: 'yo', ts: 3 }] })).toBe(s);
});

test('a room occupant’s private messages are their own conversation', () => {
  const pm = `${ROOM}/ana`;
  let s = ev(signedIn, { type: 'message_received', id: 'p1', from: pm, body: 'psst', timestamp: 5, muc_pm: true });
  expect(s.chats[pm]).toMatchObject({ kind: 'dm' });
  expect(s.chats[ROOM]).toBeUndefined();
  expect(s.chats[pm].messages[0]).toMatchObject({ body: 'psst', own: false });
  const row = rows(s, 'dm', '').find((r) => r.id === pm)!;
  expect(row.title).toContain('ana');
  // Without the flag, a full address folds into the contact as usual.
  s = ev(s, { type: 'message_received', id: 'p2', from: `${ANA}/phone`, body: 'hi', timestamp: 6 });
  expect(s.chats[ANA]).toBeDefined();
  expect(s.chats[`${ANA}/phone`]).toBeUndefined();
});

test('search finds text and file names, oldest first, skipping deleted', () => {
  const msgs = [
    { key: 'a', body: 'Lunch at noon', attachment: null },
    { key: 'b', body: '', attachment: { url: 'https://x/lunch-menu.pdf', name: 'lunch-menu.pdf' } },
    { key: 'c', body: '', retracted: true },
    { key: 'd', body: 'nothing here' },
  ] as unknown as Msg[];
  expect(searchMsgs(msgs, ' LUNCH ')).toEqual(['a', 'b']);
  expect(searchMsgs(msgs, '')).toEqual([]);
});
