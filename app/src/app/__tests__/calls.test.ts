// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { expect, test } from '@rstest/core';
import { incoming, toneNow } from '../calls';
import { callLength } from '../SbVoice';
import { initialState, reduce, type State } from '../model';
import { readVolumes, sbInitial, sbReduce, waitingFor, writeVolumes, type SbState } from '../sbmodel';
import type { BackendEvent, SbVoiceState, XCallState } from '../xmpp';

const ana = { id: '2', username: 'ana' };
const base: SbState = {
  ...sbInitial,
  signedIn: true,
  conn: 'online',
  me: { id: '1', username: 'me' },
  users: { '2': ana, '3': { id: '3', username: 'bo' } },
  dms: [
    { id: '20', kind: 1, position: 0, recipients: [ana] },
    { id: '21', kind: 3, name: 'Crew', position: 0, recipients: [ana, { id: '3', username: 'bo' }] },
  ],
};
const sbEv = (s: SbState, ev: BackendEvent) => sbReduce(s, { t: 'event', ev });
const at = (s: SbState, user_id: string, channel_id: string | null) => sbEv(s, { type: 'sb_voice_state', state: { user_id, channel_id, guild_id: null, muted: false, deafened: false } as SbVoiceState });
const xEv = (s: State, ev: BackendEvent) => reduce(s, { t: 'event', ev });
const x = (s: State, state: XCallState | 'idle', o: { incoming?: boolean; error?: string } = {}) => xEv(s, { type: 'x_call', state, jid: 'ana@example.org', incoming: !!o.incoming, video: false, error: o.error });
const me: State = { ...initialState, signedIn: true, conn: 'online', myJid: 'me@example.org/a', visible: true };

test('someone going into voice in a direct message rings, once', () => {
  let s = at(base, '2', '20');
  expect(s.ring).toMatchObject({ channelId: '20', userId: '2' });
  expect(incoming(initialState, s)).toMatchObject({ platform: 'spacebar', target: '20', name: 'ana' });
  expect(toneNow(initialState, s)).toBe('in');
  // Declined: their muting (or anything else they do there) doesn't ring again.
  s = at(sbReduce(s, { t: 'ringStop' }), '2', '20');
  expect(s.ring).toBeNull();
  // A second person coming into a group's call doesn't either; coming back later does.
  let g = at(base, '2', '21');
  expect(incoming(initialState, g)?.note).toContain('ana started a call');
  g = at(sbReduce(g, { t: 'ringStop' }), '3', '21');
  expect(g.ring).toBeNull();
  s = at(at(s, '2', null), '2', '20');
  expect(s.ring).not.toBeNull();
});

test('what must not ring: servers, blocked people, muted conversations, my own other device', () => {
  expect(at(base, '2', '90').ring).toBeNull();
  expect(at({ ...base, relationships: { '2': { id: '2', kind: 2, user: ana } } }, '2', '20').ring).toBeNull();
  expect(at({ ...base, mutedDms: ['20'] }, '2', '20').ring).toBeNull();
  expect(at(at(base, '1', '20'), '2', '20').ring).toBeNull();
  // Answered on another device.
  expect(at(at(base, '2', '20'), '1', '20').ring).toBeNull();
});

test('a caller who gives up is a missed call', () => {
  const s = at(at(base, '2', '20'), '2', null);
  expect(s.ring).toBeNull();
  expect(s.notices.map((n) => n.message)).toEqual(['Missed call from ana.']);
});

test('calling on Spacebar: waiting, met, alone again', () => {
  let s = sbReduce(base, { t: 'joining', guildId: null, channelId: '20' });
  s = sbEv(at(s, '1', '20'), { type: 'sb_voice', state: 'connected', guild_id: null, channel_id: '20' });
  expect([waitingFor(s), toneNow(initialState, s)]).toEqual(['answer', 'out']);
  s = at(s, '2', '20');
  expect([waitingFor(s), toneNow(initialState, s), s.ring]).toEqual([null, null, null]);
  s = at(s, '2', null);
  expect([waitingFor(s), toneNow(initialState, s)]).toEqual(['others', null]);
  // Answering: they're in it already, so nothing rings there.
  let a = sbReduce(at(base, '2', '20'), { t: 'joining', guildId: null, channelId: '20' });
  a = sbEv(a, { type: 'sb_voice', state: 'connected', guild_id: null, channel_id: '20' });
  expect([a.ring, waitingFor(a), toneNow(initialState, a)]).toEqual([null, null, null]);
});

test('an XMPP call from ringing to the end', () => {
  let s = x(me, 'incoming', { incoming: true });
  expect(incoming(s, sbInitial)).toMatchObject({ platform: 'xmpp', target: 'ana@example.org' });
  s = x(s, 'connecting', { incoming: true });
  expect(toneNow(s, sbInitial)).toBeNull();
  s = x(s, 'connected', { incoming: true });
  const since = s.call!.since!;
  s = xEv(reduce(s, { t: 'callMic', muted: true, deafened: false }), { type: 'x_call_speaking', me: false, on: true });
  s = xEv(s, { type: 'x_call_peer_muted', on: true });
  s = x(x(s, 'reconnecting', { incoming: true }), 'connected', { incoming: true });
  expect(s.call).toMatchObject({ since, peerMuted: true });
  expect([s.callMic.muted, s.callSpeaking.them]).toEqual([true, false]);
  s = x(s, 'idle', { error: 'The call ended.' });
  expect([s.call, s.callMic.muted, s.notices[0].message]).toEqual([null, false, 'The call ended.']);
  // Going offline ends it as well.
  expect(xEv(x(me, 'connected'), { type: 'connection_state', state: 'disconnected' }).call).toBeNull();
  expect(toneNow(x(me, 'ringing'), sbInitial)).toBe('out');
});

test('missed XMPP calls: contacts in the conversation, strangers only as one note', () => {
  let s = xEv(me, { type: 'x_call_missed', jid: 'ana@example.org', timestamp: 5, known: true });
  expect(s.chats['ana@example.org']).toMatchObject({ unread: 1, mentions: 1, messages: [{ missedCall: true, body: 'Missed call', ts: 5 }] });
  for (let i = 0; i < 3; i++) s = xEv(s, { type: 'x_call_missed', jid: 'eve@example.org', timestamp: 6, known: false });
  expect(s.chats['eve@example.org']).toBeUndefined();
  expect(s.notices.length).toBe(1);
});

test('volumes are kept as short text', () => {
  let t: string | undefined;
  t = writeVolumes(t, '99', 50);
  t = writeVolumes(t, '3', 150);
  expect(t).toBe('99:50,3:150');
  expect(readVolumes(t)).toEqual({ '3': 150, '99': 50 });
  expect(writeVolumes(writeVolumes(t, '99', 100), '3', 100)).toBeUndefined();
  for (let i = 0; i < 40; i++) t = writeVolumes(t, `12345678901234567${100 + i}`, 125);
  expect(t!.length).toBeLessThanOrEqual(512);
  expect(Object.keys(readVolumes(t)).length).toBe(20);
  expect(readVolumes('a:5,7:900,8:x,,9:0')).toEqual({ '9': 0 });
});

test('call length', () => {
  expect([callLength(5_000), callLength(65_000), callLength(3_725_000), callLength(-9)]).toEqual(['0:05', '1:05', '1:02:05', '0:00']);
});
