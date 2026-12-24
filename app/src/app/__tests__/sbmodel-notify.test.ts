// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { describe, expect, it } from '@rstest/core';
import { sbNotice } from '../notifications';
import { findPublic, sbPlace, applyEmoji, findPerson, HOME, inboxUnread, isMuted, mentionsIn, muteLabel, muteOn, notifies, notifyLevel, parseDay, pingsMe, readableParts, sbInitial, sbReduce, unreadIn, unreadRows, type SbState } from '../sbmodel';
import type { SbChannel, SbMessage, SbNotify } from '../xmpp';

const me = { id: '1', username: 'me' };
const ana = { id: '2', username: 'ana', display_name: 'Ana B' };
const ch = (id: string, over: Partial<SbChannel> = {}): SbChannel => ({ id, guild_id: '7', kind: 0, name: `c${id}`, position: Number(id), recipients: [], ...over });
const settings = (over: Partial<SbNotify> = {}): SbNotify => ({ guild_id: '7', muted: false, until: null, level: 1, suppress_everyone: false, suppress_roles: false, hide_muted: false, channels: [], ...over });
const msg = (over: Partial<SbMessage> = {}): SbMessage => ({ id: '900', channel_id: '10', guild_id: '7', author: ana, content: 'hello', timestamp: 1, edited: false, attachments: [], own: false, mention_everyone: false, mention_roles: [], ...over });

function state(notify?: SbNotify): SbState {
  const s = sbReduce(sbInitial, {
    t: 'event',
    ev: {
      type: 'sb_ready',
      user: me,
      guilds: [
        {
          id: '7',
          name: 'G',
          owner_id: '1',
          roles: [{ id: '7', name: '@everyone', color: 0, position: 0, hoist: false, permissions: '1024' }],
          channels: [ch('30', { kind: 4 }), ch('10', { parent_id: '30' }), ch('11'), ch('12', { kind: 11, parent_id: '10' })],
          emojis: [{ id: '55', name: 'blob', animated: false }, { id: '56', name: 'dance', animated: true }],
        },
      ],
      dms: [ch('20', { guild_id: null, kind: 1, recipients: [ana] })],
      members: [{ guild_id: '7', user: me, roles: ['70'] }],
      notify: notify ? [notify] : [],
    },
  });
  return { ...s, signedIn: true, conn: 'online' };
}
const got = (s: SbState, m: SbMessage) => sbReduce(s, { t: 'event', ev: { type: 'sb_message', message: m } });

describe('muting', () => {
  it('a mute with an end runs out', () => {
    expect(muteOn({ muted: true, until: 100 }, 99)).toBe(true);
    expect(muteOn({ muted: true, until: 100 }, 100)).toBe(false);
    expect(muteOn({ muted: true, until: null }, 1e15)).toBe(true);
    expect(muteLabel({ muted: true, until: 100 }, 200)).toBe('');
    expect(muteLabel({ muted: true })).toContain('until you turn it back on');
  });

  it('channels inherit from their category, threads from their channel', () => {
    const s = state(settings({ channels: [{ id: '30', muted: true, level: 3 }] }));
    expect(isMuted(s, '10', '7')).toBe(true);
    expect(isMuted(s, '12', '7')).toBe(true);
    expect(isMuted(s, '11', '7')).toBe(false);
  });

  it('muted channels show nothing unread, but messages that name you still count', () => {
    let s = got(state(settings({ channels: [{ id: '10', muted: true, level: 3 }] })), msg());
    expect(unreadIn(s, '7')).toBe(0);
    expect(inboxUnread(s)).toHaveLength(0);
    s = got(s, msg({ id: '901', content: '<@1> hi' }));
    expect(mentionsIn(s, '7')).toBe(1);
    expect(inboxUnread(s).map((r) => r.channel.id)).toEqual(['10']);
    // Unmuted again: what arrived meanwhile shows.
    s = sbReduce(s, { t: 'event', ev: { type: 'sb_notify', settings: settings() } });
    expect(unreadIn(s, '7')).toBe(2);
  });

  it('muted conversations are silent and survive signing out', () => {
    let s = sbReduce(state(), { t: 'mutedDms', ids: ['20'] });
    const dm = msg({ channel_id: '20', guild_id: null });
    expect(pingsMe(s, dm)).toBe(false);
    s = got(s, dm);
    expect([unreadIn(s, HOME), mentionsIn(s, HOME), inboxUnread(s).length]).toEqual([0, 0, 0]);
    expect(sbReduce(s, { t: 'signout' }).mutedDms).toEqual(['20']);
  });

  it('mark as read covers a server, a category and one channel', () => {
    let s = state(settings({ muted: true }));
    s = got(got(got(s, msg()), msg({ id: '902', channel_id: '11' })), msg({ id: '903', channel_id: '12' }));
    const ids = (under?: string) => unreadRows(s, '7', under).map((r) => r.channel.id).sort();
    expect(ids()).toEqual(['10', '11', '12']);
    expect(ids('30')).toEqual(['10', '12']);
    expect(ids('11')).toEqual(['11']);
  });
});

describe('notification levels', () => {
  const all = (over: Partial<SbNotify>, m: Partial<SbMessage> = {}) => notifies(state(settings(over)), msg(m));
  it('follows the server, unless the channel says otherwise', () => {
    expect(all({})).toBe(false);
    expect(all({ level: 0 })).toBe(true);
    expect(all({ level: 0, channels: [{ id: '10', muted: false, level: 1 }] })).toBe(false);
    expect(all({ level: 0, channels: [{ id: '10', muted: false, level: 3 }] })).toBe(true);
    expect(notifyLevel(state(settings({ level: 2, channels: [{ id: '30', muted: false, level: 0 }] })), '12', '7')).toBe(0);
  });
  it('mutes, mentions and "nothing"', () => {
    expect(all({ level: 0, muted: true })).toBe(false);
    expect(all({ muted: true }, { content: '<@1>' })).toBe(true);
    expect(all({ level: 2 }, { content: '<@1>' })).toBe(false);
    expect(all({ level: 0 }, { author: me })).toBe(false);
  });
  it('@everyone and roles can be left out; being named cannot', () => {
    expect(all({}, { mention_everyone: true })).toBe(true);
    expect(all({ suppress_everyone: true }, { mention_everyone: true })).toBe(false);
    expect(all({}, { mention_roles: ['70'] })).toBe(true);
    expect(all({ suppress_roles: true }, { mention_roles: ['70'] })).toBe(false);
    expect(all({ suppress_everyone: true, suppress_roles: true }, { mention_everyone: true, content: '<@1>' })).toBe(true);
  });
  it('people you blocked never notify', () => {
    const s = { ...state(settings({ level: 0 })), relationships: { '2': { id: '2', kind: 2 } } };
    expect(notifies(s, msg({ content: '<@1>' }))).toBe(false);
  });
  it('names mode does not call an ordinary message a mention', () => {
    const s = state(settings({ level: 0 }));
    expect(sbNotice(s, { type: 'sb_message', message: msg() }, 'names')?.body).toBe('New message');
    expect(sbNotice(s, { type: 'sb_message', message: msg({ content: '<@1>' }) }, 'names')?.body).toBe('Mentioned you');
  });
});

describe('emoji, dates and people', () => {
  it('turns :name: into the server emoji, except in code and links', () => {
    const g = state().guilds;
    expect(applyEmoji('hi :blob: :dance: :nope:', g)).toBe('hi <:blob:55> <a:dance:56> :nope:');
    expect(applyEmoji('`:blob:` <:blob:9> https://x.test/:blob: 10:30:15', g)).toBe('`:blob:` <:blob:9> https://x.test/:blob: 10:30:15');
    const other = { id: '8', name: 'H', emojis: [{ id: '77', name: 'blob', animated: false }] };
    expect(applyEmoji(':blob:', [...g, other], '8')).toBe('<:blob:77>');
  });
  it('custom emoji are their own pieces of text', () => {
    expect(readableParts('a <:blob:55> b @everyone', state())).toEqual([{ text: 'a ' }, { text: ':blob:', kind: 'emoji', id: '55' }, { text: ' b ' }, { text: '@everyone', kind: 'all', me: true }]);
  });
  it('reads days and refuses impossible ones', () => {
    expect(parseDay('2026-12-23')).toBe(new Date(2026, 11, 23).getTime());
    expect(parseDay('2026/1/2')).toBe(new Date(2026, 0, 2).getTime());
    expect(parseDay('2026-02-31')).toBeNull();
    expect(parseDay('yesterday')).toBeNull();
  });
  it('finds people by any of their names', () => {
    const s = { users: { '2': ana, '3': { id: '3', username: 'anabel' } }, members: { '7': { '4': { guild_id: '7', user: { id: '4', username: 'zed' }, nick: 'Chief', roles: [] } } } };
    expect(findPerson(s, '7', '@ana')?.id).toBe('2');
    expect(findPerson(s, '7', 'chief')?.id).toBe('4');
    expect(findPerson(s, '7', 'anab')?.id).toBe('3');
    expect(findPerson(s, '7', 'nobody')).toBeNull();
  });
});

describe('answers', () => {
  it('only the newest GIF search counts', () => {
    let s = sbReduce(state(), { t: 'gifs', query: 'cat' });
    s = sbReduce(s, { t: 'event', ev: { type: 'sb_gifs', query: 'ca', gifs: [] } });
    expect(s.gifs?.gifs).toBeNull();
    s = sbReduce(s, { t: 'event', ev: { type: 'sb_gifs', query: 'cat', gifs: [] } });
    expect(s.gifs?.gifs).toEqual([]);
  });
  it('a refused profile edit goes to its form, not a notice', () => {
    const s = sbReduce(state(), { t: 'event', ev: { type: 'error', code: 'sb_profile_edit', message: 'Wrong password.' } });
    expect(s.failed.sb_profile_edit).toEqual({ n: 1, message: 'Wrong password.' });
    expect(s.notices).toHaveLength(0);
  });
});

describe('Links into the instance', () => {
  const s = { me: null, dms: [{ id: '50', kind: 1, recipients: [{ id: '2', username: 'ana' }] }], guilds: [{ id: '7', name: 'Club', channels: [{ id: '10', kind: 0, name: 'general', recipients: [] }] }] } as any;
  it('channels and messages you can see, nothing else', () => {
    expect(sbPlace(s, 'https://spacebar.chat/channels/7/10/99')).toEqual({ guild: '7', channel: '10', message: '99', label: '#general' });
    expect(sbPlace(s, 'https://spacebar.chat/channels/@me/50')).toEqual({ guild: null, channel: '50', message: null, label: 'ana' });
    expect(sbPlace(s, 'https://spacebar.chat/channels/7/11')).toBeNull();
    expect(sbPlace(s, 'https://spacebar.chat/x/channels/7/10')).toBeNull();
  });
  it('slash commands and server places read as Discord shows them', () => {
    expect(readableParts('use </play song:12> in <id:customize>', s).map((p) => [p.text, p.kind])).toEqual([['use ', undefined], ['/play song', 'command'], [' in ', undefined], ['Channels & Roles', 'place']]);
  });
});


describe('Public servers', () => {
  const g = (id: string, name: string, description?: string) => ({ id, name, description, members: 1, online: 0, open: true });
  const ev = (s: any, offset: number, guilds: any[], more: boolean, error?: string) => sbReduce(s, { t: 'event', ev: { type: 'sb_discover', offset, guilds, more, error } as any });
  it('pages add up without repeats, and a failed page can be asked for again', () => {
    let s = sbReduce(sbInitial, { t: 'discover' });
    expect(s.discover).toEqual({ guilds: null, more: false, loading: true });
    s = ev(s, 0, [g('1', 'A')], true);
    s = sbReduce(s, { t: 'discover', more: true });
    expect(s.discover?.guilds?.length).toBe(1);
    const failed = ev(s, 1, [], false, 'no');
    expect(failed.discover).toMatchObject({ more: true, loading: false, error: 'no' });
    s = ev(s, 1, [g('1', 'A'), g('2', 'B')], false);
    expect(s.discover?.guilds?.map((x) => x.id)).toEqual(['1', '2']);
    expect(sbReduce(s, { t: 'discover', close: true }).discover).toBeNull();
    // An answer after the window closed changes nothing.
    expect(ev(sbInitial, 0, [g('1', 'A')], false)).toBe(sbInitial);
  });
  it('search looks at names, descriptions and categories', () => {
    expect(findPublic([g('1', 'Garden'), g('2', 'Trains', 'night garden')], 'GARD').map((x) => x.id)).toEqual(['1', '2']);
  });
});
