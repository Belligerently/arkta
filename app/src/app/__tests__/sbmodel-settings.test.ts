// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { expect, test } from '@rstest/core';
import { customLabel, intoFolder, moved, newFolder, railEntries, sbInitial, sbReduce, toFolders, ungroup, type RailEntry, type SbState } from '../sbmodel';
import { atLabel, clearsAt } from '../SbStatus';
import { findSettings } from '../Settings';
import { grouped, maskEmail, maskPhone } from '../SbAccount';
import type { BackendEvent, SbGuild, SbMessage } from '../xmpp';

const g = (id: string): SbGuild => ({ id, name: `g${id}` }) as SbGuild;
const all = ['1', '2', '3', '4', '5'].map(g);
const shape = (e: RailEntry[]) => e.map((x) => (x.kind === 'guild' ? x.guild.id : `[${x.guilds.map((y) => y.id).join('')}]`)).join(' ');
const ev = (s: SbState, e: BackendEvent) => sbReduce(s, { t: 'event', ev: e });

test('the rail follows the saved order; new servers go first', () => {
  const e = railEntries(all, [{ guild_ids: ['3'] }, { id: 9, name: 'Work', guild_ids: ['1', '99', '4'] }, { id: 8, guild_ids: ['98'] }, { guild_ids: ['2', '3'] }]);
  expect(shape(e)).toBe('5 3 [14] 2');
  expect(toFolders(e)).toEqual([{ guild_ids: ['5'] }, { guild_ids: ['3'] }, { id: 9, name: 'Work', guild_ids: ['1', '4'] }, { guild_ids: ['2'] }]);
  expect(shape(railEntries(all, undefined))).toBe('1 2 3 4 5');
});

test('moving servers in and out of folders', () => {
  const e = railEntries(all, [{ guild_ids: ['1'] }, { id: 9, guild_ids: ['2', '3'] }, { guild_ids: ['4'] }, { guild_ids: ['5'] }]);
  expect(shape(moved(e, 0, 2))).toBe('[23] 4 1 5');
  expect(shape(intoFolder(e, g('4'), 9))).toBe('1 [234] 5');
  expect(shape(intoFolder(e, g('2'), null))).toBe('1 [3] 2 4 5');
  // The last one out: the folder is gone.
  expect(shape(intoFolder(intoFolder(e, g('2'), null), g('3'), null))).toBe('1 3 2 4 5');
  expect(shape(newFolder(e, 7, 'New', null, ['5', '2']))).toBe('1 [52] [3] 4');
  expect(shape(ungroup(e, 9))).toBe('1 2 3 4 5');
  // Between two folders.
  const two = newFolder(e, 7, '', null, ['5']);
  expect(shape(intoFolder(two, g('5'), 9))).toBe('1 [235] 4');
});

test('your status and custom status show as your own presence', () => {
  let s: SbState = { ...sbInitial, me: { id: '1', username: 'me' } as SbState['me'] };
  s = ev(s, { type: 'sb_settings', settings: { status: 'invisible', custom: { text: 'at lunch', emoji: '🍜' }, folders: [] } });
  expect([s.presence['1'], s.activity['1']]).toEqual(['offline', '🍜 at lunch']);
  s = ev(s, { type: 'sb_settings', settings: { status: 'dnd', custom: null, folders: [] } });
  expect([s.presence['1'], s.activity['1']]).toEqual(['dnd', undefined]);
  expect(customLabel({ text: '', emoji: '🧭' })).toBe('🧭');
});

test('when a status clears', () => {
  const now = new Date(2026, 11, 23, 22, 30).getTime();
  expect(clearsAt('never', now)).toBeUndefined();
  expect(clearsAt('30m', now)).toBe(now + 1800000);
  expect(clearsAt('today', now)).toBe(new Date(2026, 11, 24).getTime());
  expect(clearsAt('keep', now, 5)).toBe(5);
  expect(atLabel(clearsAt('today', now)!, now)).toBe('at the end of today');
  expect(atLabel(now + 1800000, now)).toBe('at 23:00');
  expect(atLabel(now + 4 * 3600000, now)).toBe('tomorrow at 02:30');
});

const msg = (id: string): SbMessage => ({ id, channel_id: '10', author: { id: '2', username: 'ana' }, content: `m${id}`, timestamp: Number(id), edited: false, attachments: [], own: false }) as unknown as SbMessage;
const ready = (cached: boolean, last: string): BackendEvent => ({ type: 'sb_ready', cached, user: { id: '1', username: 'me' }, guilds: [{ ...g('7'), channels: [{ id: '10', kind: 0, last_message_id: last, recipients: [] }] }], dms: [], read_states: [{ channel_id: '10', last_read: cached ? '100' : '103', mentions: cached ? 2 : 0 }] }) as unknown as BackendEvent;
const ids = (s: SbState) => s.chans['10'].messages.map((m) => m.id);

test('what was kept shows first, then the instance has the last word', () => {
  let s = ev({ ...sbInitial, conn: 'connecting', busy: true }, ready(true, '103'));
  expect([s.signedIn, s.busy, s.cached, s.conn, s.chans['10'].mentions]).toEqual([true, false, true, 'connecting', 2]);
  s = sbReduce(s, { t: 'open', id: '10' });
  s = sbReduce(s, { t: 'loading', id: '10' });
  s = ev(s, { type: 'sb_history', channel_id: '10', cached: true, messages: [msg('101'), msg('102'), msg('103')], complete: false });
  expect([ids(s).length, s.chans['10'].loading]).toEqual([3, true]);
  s = ev(s, ready(false, '103'));
  // Read elsewhere since: no leftover count. The channel is asked for again.
  expect([s.cached, s.chans['10'].unread, s.chans['10'].mentions, s.chans['10'].loaded]).toEqual([false, 0, 0, false]);
  // 102 was deleted while we were away; 104 is new.
  s = ev(s, { type: 'sb_history', channel_id: '10', messages: [msg('101'), msg('103'), msg('104')], complete: true });
  expect(ids(s)).toEqual(['101', '103', '104']);
  // Kept messages never replace the instance's own.
  s = ev(s, { type: 'sb_history', channel_id: '10', cached: true, messages: [msg('102')], complete: false });
  expect(ids(s)).toEqual(['101', '103', '104']);
});

test('a newest page keeps older messages and ones that arrived meanwhile', () => {
  let s = ev(sbInitial, { type: 'sb_history', channel_id: '10', messages: [msg('101'), msg('102'), msg('103')], complete: false });
  s = ev(s, { type: 'sb_message', message: msg('109') });
  s = ev(s, { type: 'sb_history', channel_id: '10', messages: [msg('102'), msg('104')], complete: false });
  expect(ids(s)).toEqual(['101', '102', '104', '109']);
});

test('account answers go to the form, and leave with the page', () => {
  let s = ev(sbInitial, { type: 'error', code: 'sb_account', message: 'No.' });
  expect([s.failed.sb_account.message, s.notices.length]).toEqual(['No.', 0]);
  s = ev(s, { type: 'sb_mfa_setup', secret: 'ABCD' });
  s = ev(s, { type: 'sb_backup_codes', codes: ['a'] });
  expect([s.mfaSetup, s.backupCodes]).toEqual([null, ['a']]);
  s = sbReduce(s, { t: 'accountDone' });
  expect([s.account, s.backupCodes]).toEqual([null, null]);
});

test('settings search and what the account page hides', () => {
  expect(findSettings('2fa')[0].label).toBe('Two-factor authentication');
  expect(findSettings('password')[0].label).toBe('Saved password');
  expect(findSettings('dark')[0].label).toBe('Light or dark');
  expect(findSettings('zzz')).toEqual([]);
  expect(findSettings(' ')).toEqual([]);
  expect([maskEmail('mara@x.org'), maskEmail('bad'), maskPhone('+351123456'), grouped('ABCDEFGHIJ')]).toEqual(['m•••@x.org', '•••', '•••56', 'ABCD EFGH IJ']);
});
