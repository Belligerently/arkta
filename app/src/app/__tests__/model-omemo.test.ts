// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { expect, test } from '@rstest/core';
import { initialState, mergeCached, reduce, type State } from '../model.js';
import { omemoLabel } from '../Omemo.js';
import type { BackendEvent, OmemoChat } from '../xmpp.js';

const ev = (s: State, e: BackendEvent) => reduce(s, { t: 'event', ev: e });
const ANA = 'ana@example.org';
const signedIn: State = { ...initialState, signedIn: true, conn: 'online', myJid: 'me@example.org/arkta' };

const chat = (o: Partial<OmemoChat> = {}): OmemoChat => ({ jid: ANA, enabled: true, choice: null, available: true, devices: [], ...o });

test('the encryption mark travels with live, sent and archived messages', () => {
  let s = ev(signedIn, { type: 'message_received', id: 'm1', from: `${ANA}/phone`, body: 'hi', timestamp: 5, e2ee: 'omemo' });
  s = ev(s, { type: 'message_received', id: 'm2', from: `${ANA}/phone`, body: 'new key', timestamp: 6, e2ee: 'omemo_untrusted' });
  s = ev(s, { type: 'history', jid: ANA, messages: [{ id: 'a0', msg_id: 'm0', sender: ANA, own: false, body: 'old', timestamp: 1, e2ee: 'omemo' }], complete: true });
  const m = s.chats[ANA].messages;
  expect(m.map((x) => [x.body, x.e2ee])).toEqual([
    ['old', 'omemo'],
    ['hi', 'omemo'],
    ['new key', 'omemo_untrusted'],
  ]);
  s = reduce(s, { t: 'outgoing', chat: ANA, msg: { key: 'c1', sender: 'me@example.org', own: true, body: 'yo', ts: 8, status: 'pending' } });
  s = ev(s, { type: 'message_sent', id: 's1', client_id: 'c1', to: ANA, body: 'yo', timestamp: 9, e2ee: 'omemo' });
  expect(s.chats[ANA].messages.find((x) => x.id === 's1')?.e2ee).toBe('omemo');
});

test('a plain message stays unmarked', () => {
  const s = ev(signedIn, { type: 'message_received', id: 'p1', from: ANA, body: 'plain', timestamp: 5 });
  expect(s.chats[ANA].messages[0].e2ee ?? null).toBe(null);
});

test('saved history keeps the mark', () => {
  const out = mergeCached([], [{ sender: ANA, own: false, body: 'kept', ts: 3, e2ee: 'omemo' }], false);
  expect(out[0].e2ee).toBe('omemo');
});

test('chat state is kept per contact, case-insensitively', () => {
  let s = ev(signedIn, { type: 'omemo_own', device_id: 7, fingerprint: 'aaaa bbbb', error: null });
  s = ev(s, { type: 'omemo_chat', ...chat({ jid: 'Ana@Example.org' }) });
  expect(s.omemoOwn).toEqual({ deviceId: 7, fingerprint: 'aaaa bbbb', error: null });
  expect(s.omemo[ANA].enabled).toBe(true);
  expect((s.omemo[ANA] as unknown as { type?: string }).type).toBeUndefined();
});

test('the header never claims encryption it does not have', () => {
  expect(omemoLabel(chat(), null).on).toBe(true);
  expect(omemoLabel(chat({ enabled: false, available: false }), null)).toMatchObject({ on: false, text: 'Not end-to-end encrypted' });
  expect(omemoLabel(chat({ enabled: false, choice: false }), null)).toMatchObject({ on: false, text: 'Encryption off' });
  expect(omemoLabel(chat(), { deviceId: null, fingerprint: null, error: 'no key', locked: true }).on).toBe(false);
  expect(omemoLabel(undefined, null).on).toBe(false);
  expect(omemoLabel(chat({ enabled: false }), { deviceId: null, fingerprint: null, error: 'no key' }).on).toBe(false);
});
