// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors
//
// Nothing on screen goes stale: the real screens are given one event after another, and after each
// must look exactly like the same screen drawn from nothing (see steady.tsx).
import { afterEach, beforeEach, describe, expect, rs, test } from '@rstest/core';
import { act, cleanup, render } from '@lynx-js/react/testing-library';
import { useState } from '@lynx-js/react';
import { SbShell } from '../Spacebar';
import { Conversation, Members } from '../Conversation';
import { Sidebar } from '../Sidebar';
import { previewSbState, previewState } from '../preview';
import { sbReduce, type SbAction, type SbState } from '../sbmodel';
import { displayName, reduce, rows as buildRows, type Action, type State } from '../model';

const none = () => {};
const NOW = new Date('2026-12-23T12:00:00Z');

/** What is on screen, without the entrance animations (only new things have those). */
function look(html: string): string {
  return html
    .replace(/ class="([^"]*)"/g, (_, c: string) => ` class="${c.split(/\s+/).filter((x) => x && !/^(enter|exit)-/.test(x)).join(' ')}"`)
    .replace(/animation-delay:[^;"]*;?/g, '')
    .replace(/ (id|key|sig|react-ref-\S*|has-react-\S*)="[^"]*"/g, '')
    .replace(/ style="\s*"/g, '')
    .replace(/></g, '>\n<');
}

function run<S>(Screen: (p: { s: S }) => any, states: [string, S][]) {
  let set: (s: S) => void = none;
  function Top() {
    const [s, put] = useState(states[0][1]);
    set = put;
    return <Screen s={s} />;
  }
  const seen: string[] = [];
  const r = render(<Top />);
  for (const [i, [, s]] of states.entries()) {
    rs.setSystemTime(NOW);
    if (i) act(() => set(s));
    act(() => void rs.advanceTimersByTime(500));
    seen.push(look(r.container.innerHTML));
  }
  cleanup();
  for (const [i, [what, s]] of states.entries()) {
    rs.setSystemTime(NOW);
    const fresh = render(<Screen s={s} />);
    act(() => void rs.advanceTimersByTime(500));
    expect({ what, screen: seen[i] }).toEqual({ what, screen: look(fresh.container.innerHTML) });
    cleanup();
  }
  // The events did change something, so this compared something.
  expect(new Set(seen).size).toBeGreaterThan(states.length / 2);
}

beforeEach(() => {
  // Nothing to scroll here.
  const q: any = new Proxy({}, { get: () => () => q });
  (lynx as any).createSelectorQuery = () => q;
  rs.useFakeTimers();
  rs.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  rs.useRealTimers();
});

describe('screens stay up to date', () => {
  const Sb = ({ s }: { s: SbState }) => (
    <SbShell
      s={s} width={1180} audio={{ input: '', output: '', volumes: {} } as any} onAudio={none} onVolume={none} endOther={none} otherBar={() => null} preview="" menu={false} menuExiting={false}
      act={none} command={none} onView={none} onOpen={none} onSend={none} onOlder={none} onMenu={none} onCloseMenu={none} onSettings={none} onSwitch={none} sides={[{ id: 'xmpp', unread: false }]} onSignOut={none}
      onE2eeInfo={none} onDismiss={none} onUpdate={none} collapsed={[]} onToggleCollapsed={none}
    />
  );

  test('Spacebar, through every kind of event', () => {
    const start = previewSbState('sb');
    const g = start.guilds.find((x) => x.id === '7')!;
    const here = start.chans['31'].messages;
    const theirs = here.filter((x) => !x.own && x.id).slice(-1)[0];
    const who = theirs.author;
    const wire = (id: string, content: string, author = who, channel_id = '31') => ({ id, channel_id, guild_id: '7', author, content, timestamp: Date.now(), edited: false, attachments: [], kind: 0, mentions: [] });
    const ev = (e: any): SbAction => ({ t: 'event', ev: e });
    const list = Object.values(start.lists)[0];
    const other = list?.entries.find((e) => e.member.user.id !== who.id)?.member.user ?? who;
    const text = g.channels!.find((c) => c.id === '33')!;
    const steps: [string, SbAction][] = [
      ['a message here', ev({ type: 'sb_message', message: wire('900000000000000001', 'hello **there**') })],
      ['one from someone else', ev({ type: 'sb_message', message: wire('900000000000000002', `hi <@${who.id}>`, other) })],
      ['a message elsewhere', ev({ type: 'sb_message', message: wire('900000000000000003', 'x', who, '33') })],
      ['a mention elsewhere', ev({ type: 'sb_message', message: { ...wire('900000000000000004', `<@${start.me!.id}>`, who, '32'), mentions: [start.me] } })],
      ['an edit', ev({ type: 'sb_message_edited', channel_id: '31', id: '900000000000000001', content: 'changed' })],
      ['a reaction', ev({ type: 'sb_reaction', channel_id: '31', message_id: '900000000000000001', emoji: '👍', user_id: who.id, add: true, me: false })],
      ['your reaction', ev({ type: 'sb_reaction', channel_id: '31', message_id: '900000000000000001', emoji: '👍', user_id: start.me!.id, add: true, me: true })],
      ['a picture arrives', ev({ type: 'sb_avatar', key: `u:${who.id}`, data: 'data:image/png;base64,AAAA' })],
      ['a server icon arrives', ev({ type: 'sb_avatar', key: 'g:7', data: 'data:image/png;base64,BBBB' })],
      ['a new nickname', ev({ type: 'sb_member', member: { ...start.members['7'][who.id], guild_id: '7', user: who, nick: 'Nicky', roles: start.members['7'][who.id]?.roles ?? [] } })],
      ['a role recoloured', ev({ type: 'sb_role', guild_id: '7', role: { ...g.roles![g.roles!.length - 1], color: 0xff0000, name: 'Reds' } })],
      ['a new name', ev({ type: 'sb_user_updated', user: { ...other, global_name: 'Renamed', username: 'renamed' } })],
      ['someone goes away', ev({ type: 'sb_presence', user_id: who.id, status: 'idle', activity: 'out' })],
      ['someone goes offline', ev({ type: 'sb_presence', user_id: who.id, status: 'offline' })],
      ['typing', ev({ type: 'sb_typing', channel_id: '31', user_id: other.id, user: other })],
      ['into voice', ev({ type: 'sb_voice_state', state: { ...Object.values(start.voice)[0], user_id: who.id, guild_id: '7', channel_id: g.channels!.find((c) => c.kind === 2)!.id } })],
      ['you join voice', ev({ type: 'sb_voice', state: 'connected', guild_id: '7', channel_id: g.channels!.find((c) => c.kind === 2)!.id })],
      ['speaking', ev({ type: 'sb_speaking', user_id: who.id, on: true })],
      ['muted', { t: 'mic', muted: true, deafened: false } as SbAction],
      ['you leave voice', ev({ type: 'sb_voice', state: 'idle' })],
      ['a channel renamed', ev({ type: 'sb_channel', channel: { ...text, name: 'renamed-channel' } })],
      ['this channel renamed', ev({ type: 'sb_channel', channel: { ...g.channels!.find((c) => c.id === '31')!, name: 'plaza', topic: 'New topic' } })],
      ['notifications off here', ev({ type: 'sb_notify', settings: { guild_id: '7', muted: true, hide_muted: false, level: 1, suppress_everyone: false, suppress_roles: false, channels: [] } })],
      ['a deletion', ev({ type: 'sb_message_deleted', channel_id: '31', id: '900000000000000002' })],
      ['a channel gone', ev({ type: 'sb_channel_removed', channel_id: '33', guild_id: '7' })],
      ['connection lost', ev({ type: 'sb_state', state: 'reconnecting' })],
      ['back again', ev({ type: 'sb_state', state: 'online' })],
      ['a friend request', ev({ type: 'sb_relationship', relationship: { id: '4242', kind: 3, user: { ...other, id: '4242' } } })],
      ['a server gone', ev({ type: 'sb_guild_removed', guild_id: start.guilds.find((x) => x.id !== '7')!.id })],
    ];
    const states: [string, SbState][] = [['start', start]];
    for (const [what, a] of steps) states.push([what, sbReduce(states[states.length - 1][1], a)]);
    run(Sb, states);
  });

  const X = ({ s }: { s: State }) => {
    const id = s.active!;
    const room = s.rooms[id];
    return (
      <view>
        <Sidebar
          width={240} rooms={buildRows(s, 'room', '')} people={buildRows(s, 'dm', '')} invites={s.invites} requests={s.requests} onAnswerRequest={none} collapsed={[]} onToggleCollapsed={none}
          active={id} avatars={s.avatars} query="" onSearch={none} onOpen={none} onNewMessage={none} onJoinRoom={none} onInviteJoin={none} onInviteDismiss={none} me="mara@arkta.example" conn={s.conn}
          myShow={s.myShow} myStatus={s.myStatus} onAccount={none} accountOpen={false} onSwitch={none} side={{ id: 'spacebar', unread: false }} callBar={null}
        />
        <Conversation
          {...({
            id, kind: room ? 'room' : 'dm', title: displayName(s, id), subtitle: room?.subject ?? '', status: s.presence[id]?.status, show: s.presence[id]?.show, avatar: s.avatars[id], avatars: s.avatars,
            nameOf: (j: string) => displayName(s, j), myName: 'mara', messages: s.chats[id]?.messages ?? [], room, conn: s.conn, defaultNick: 'mara', membersOpen: true, preview: '', me: 'mara@arkta.example',
            media: s.media, mediaAuto: () => false, typing: !!s.typing[id], history: s.chats[id]?.history, canOlder: false, omemo: s.omemo[id], omemoOwn: s.omemoOwn,
            onToggleMembers: none, onSend: none, onEdit: none, onMedia: none, onReact: none, onRetract: none, onJoin: none, onLeave: none, onForget: none, onE2eeInfo: none,
          } as any)}
        />
        {room ? <Members id={id} room={room} avatars={s.avatars} onLeave={none} onForget={none} /> : null}
      </view>
    );
  };

  for (const which of ['chat', 'room']) {
    test(`XMPP, ${which}`, () => {
      const start = previewState(which);
      const id = start.active!;
      const list = start.chats[id].messages;
      const theirs = list.filter((m) => !m.own)[0];
      const mine = list.filter((m) => m.own).slice(-1)[0];
      const messages = (f: (l: typeof list) => typeof list) => (s: State): State => ({ ...s, chats: { ...s.chats, [id]: { ...s.chats[id], messages: f(s.chats[id].messages) } } });
      const steps: [string, (s: State) => State][] = [
        ['a message', messages((l) => [...l, { ...theirs, key: 'n1', id: 'n1', body: 'new', ts: Date.now() }])],
        ['your message', messages((l) => [...l, { ...mine, key: 'n2', id: 'n2', body: 'mine', ts: Date.now(), status: 'pending' }])],
        ['sent', messages((l) => l.map((m) => (m.key === 'n2' ? { ...m, status: 'sent' } : m)))],
        ['another of yours', messages((l) => [...l, { ...mine, key: 'n3', id: 'n3', body: 'mine too', ts: Date.now() }])],
        ['an edit', messages((l) => l.map((m) => (m.key === 'n1' ? { ...m, body: 'edited', edited: true } : m)))],
        ['a reply', messages((l) => [...l, { ...theirs, key: 'n4', id: 'n4', body: 'yes', ts: Date.now(), reply: { id: 'n1', to: theirs.sender } as any }])],
        ['what it replies to is edited', messages((l) => l.map((m) => (m.key === 'n1' ? { ...m, body: 'edited again' } : m)))],
        ['deleted', messages((l) => l.map((m) => (m.key === 'n3' ? { ...m, retracted: true, body: '' } : m)))],
        ['a picture', (s) => ({ ...s, avatars: { ...s.avatars, [id]: 'data:image/png;base64,AAAA', [`${id}/${theirs.sender}`]: 'data:image/png;base64,CCCC' } })],
        ['away', (s) => ({ ...s, presence: { ...s.presence, [id]: { ...s.presence[id], show: 'away', status: 'lunch' } as any } })],
        ['typing', (s) => ({ ...s, typing: { ...s.typing, [id]: Date.now() + 5000 } as any })],
        ['unread elsewhere', (s) => { const o = Object.keys(s.chats).find((k) => k !== id)!; return { ...s, chats: { ...s.chats, [o]: { ...s.chats[o], unread: 7 } } }; }],
        ['disconnected', (s) => ({ ...s, conn: 'disconnected' })],
        ['online', (s) => ({ ...s, conn: 'online' })],
        ['a notice', (s) => reduce(s, { t: 'notice', code: 'info', message: 'x' } as Action)],
      ];
      const states: [string, State][] = [['start', start]];
      for (const [what, f] of steps) states.push([what, f(states[states.length - 1][1])]);
      run(X, states);
    });
  }
});
