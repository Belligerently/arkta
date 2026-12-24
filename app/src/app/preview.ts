// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// DEV-ONLY design harness. Used only when the host is started with
// ARKTA_UI_PREVIEW=chat|room|… ; it renders fixture data so the layout can be
// reviewed without an account. In preview mode the UI sends no commands at all;
// lookups and directory listings below are canned answers.
// The fixtures use the reserved `.example` domain.

import placeholder from '@assets/placeholder.png?inline';
import { initialState, type Msg, type State } from './model';
import type { AddressInfo, BackendEvent, Command, DirectoryItem, SbChannel, SbGuild, SbListEntry, SbMember, SbRole, SbUser, XCallState } from './xmpp';
import { HOME, sbInitial, type SbMsg, type SbState } from './sbmodel';

const MIN = 60000;
const SERVICE = 'conference.arkta.example';

function msgs(base: number, list: [string, boolean, string, number][]): Msg[] {
  return list.map(([sender, own, body, offset], i) => ({
    key: `p-${base}-${i}`,
    sender,
    own,
    body,
    ts: base + offset * MIN,
    status: own ? 'sent' : 'received',
  }));
}

/** Canned `address_info` answers for the join sheet in preview mode. */
export function previewResolve(jid: string, request_id: string): AddressInfo {
  const base = { request_id, jid };
  const flags = { password_protected: false, members_only: false, moderated: false, persistent: true, public: true, nonanonymous: false };
  if (jid === `plan@${SERVICE}`)
    return {
      ...base,
      kind: 'room',
      room: { ...flags, name: 'Planning', description: 'Roadmap, release dates and who is doing what.', occupants: 8, members_only: true, nonanonymous: true },
    };
  if (jid === `ops@${SERVICE}`)
    return { ...base, kind: 'room', room: { ...flags, name: 'Ops', description: 'Pager rotation and incident chatter.', occupants: 3, password_protected: true } };
  if (jid.endsWith(`@${SERVICE}`)) return { ...base, kind: 'new_room', room: null };
  if (jid.endsWith('@arkta.example')) return { ...base, kind: 'account', room: null };
  return { ...base, kind: 'unknown', room: null, note: 'The server did not answer in time.' };
}

export function previewDirectory(service: string): DirectoryItem[] {
  if (service !== SERVICE) return [];
  return [
    { room: `lounge@${SERVICE}`, name: 'Lounge' },
    { room: `plan@${SERVICE}`, name: 'Planning' },
    { room: `ops@${SERVICE}`, name: 'Ops' },
    { room: `design-review@${SERVICE}`, name: 'Design review' },
    { room: `books@${SERVICE}`, name: 'Book club' },
    { room: `random@${SERVICE}`, name: null },
  ];
}

/**
 * XMPP fixtures. Flags in `which`: `login`, `chat`, `room`, `joining`, `joinerr`,
 * `invite`, plus `xtyping` (Theo is typing), `xaway` (your status set to
 * Away with a message), `xreply` / `xedit` (the reply or edit bar open),
 * `xtools` (the hover tools on your last message). Always shown: a reply and
 * an edited message in Theo's chat and the Lounge. Always shown: a delivered tick on your last message to
 * Theo, a pending contact request (Lena), and "Load earlier messages".
 */
/** What calling looks like in the design preview: each event, and after how long. */
export function previewCall(c: Command, s: State): [BackendEvent, number][] {
  const at = (state: XCallState | 'idle', jid: string, ms: number): [BackendEvent, number] => [{ type: 'x_call', state, jid, incoming: false, video: false }, ms];
  if (c.type === 'x_call_start') return [at('calling', c.jid, 50), at('ringing', c.jid, 700), at('connecting', c.jid, 3500), at('connected', c.jid, 4300), [{ type: 'x_call_speaking', me: false, on: true }, 5000]];
  if (c.type === 'x_call_answer' && s.call) return [at('connecting', s.call.jid, 50), at('connected', s.call.jid, 900), [{ type: 'x_call_speaking', me: false, on: true }, 1500]];
  if (c.type === 'x_call_end' && s.call) return [at('idle', s.call.jid, 50)];
  return [];
}

export function previewState(which: string): State {
  const now = Date.now();
  const today = now - 50 * MIN;
  const yesterday = now - 26 * 60 * MIN;
  const me = 'mara@arkta.example/desktop';
  const theo = 'theo@arkta.example';
  const priya = 'priya@arkta.example';
  const lounge = `lounge@${SERVICE}`;
  const design = `design-review@${SERVICE}`;
  const ops = `ops@${SERVICE}`;

  const s: State = {
    ...initialState,
    conn: 'online',
    myJid: me,
    signedIn: !which.includes('login'),
    backendVersion: 'preview',
    contacts: [
      { jid: theo, name: 'Theo Lindqvist', subscription: 'both' },
      { jid: priya, name: 'Priya Raman', subscription: 'both' },
      { jid: 'jonas@arkta.example', name: 'Jonas Weber', subscription: 'both' },
      { jid: 'ana@arkta.example', name: 'Ana Sousa', subscription: 'both' },
      // Asked to add; she hasn't answered yet.
      { jid: 'lena@arkta.example', name: 'Lena Fischer', subscription: 'none', pending: true },
    ],
    myShow: which.includes('xaway') ? 'away' : 'online',
    myStatus: which.includes('xaway') ? 'Back at 3' : null,
    typing: which.includes('xtyping') ? { [theo]: now + 600_000 } : {},
    presence: {
      [theo]: { show: 'online', status: 'Writing release notes' },
      [priya]: { show: 'away', status: 'Back after lunch' },
      'jonas@arkta.example': { show: 'dnd', status: 'Heads down' },
    },
    avatars: { [priya]: placeholder, [`${lounge}/ana`]: placeholder },
    chats: {
      [theo]: {
        kind: 'dm',
        unread: 0,
        mentions: 0,
        messages: msgs(today, [
          [theo, false, 'Morning. Did the staging deploy go through?', 0],
          [theo, false, 'The health check was flapping a bit last night.', 1],
          [me.split('/')[0], true, 'It did. I bumped the timeout and it has been green since 7.', 6],
          [me.split('/')[0], true, 'I will keep an eye on it this afternoon.', 7],
          [theo, false, 'Thanks. Lunch at the usual place?', 31],
          [me.split('/')[0], true, 'Sounds good, 12:30.\nI will book the table.', 33],
        ])
          .map((m, i) => ({ ...m, id: m.id ?? `p-theo-${i}` }))
          .map((m, i, all) =>
            i === all.length - 1
              ? { ...m, status: 'delivered' as const, id: 'p-delivered', reply: { id: all[4].id!, to: theo } }
              : i === 3
                ? { ...m, edited: true }
                : m
          ),
        // Older messages are on the server: "Load earlier messages" shows.
        history: { loading: false, complete: false, oldest: null },
      },
      [priya]: {
        kind: 'dm',
        unread: 2,
        mentions: 2,
        messages: msgs(yesterday, [
          [priya, false, 'Can you review the onboarding copy when you get a minute?', 0],
          [priya, false, 'No rush, end of week is fine.', 2],
        ]),
      },
      [lounge]: {
        kind: 'room',
        unread: 3,
        // Three new, one naming you.
        mentions: 1,
        messages: [
          ...msgs(yesterday, [
            ['jonas', false, 'Reminder: retro moved to tomorrow, 4pm.', 0],
          ]).map((m) => ({ ...m, delayed: true })),
          ...msgs(today, [
            ['jonas', false, 'Who is around for the retro at 4?', 2],
            ['ana', false, 'Me. I will bring the board.', 4],
          ]).map((m, i) => (i === 0 ? { ...m, id: 'p-retro', sid: 'p-retro-sid' } : { ...m, reply: { id: 'p-retro-sid', to: `${lounge}/jonas` } })),
          ...msgs(today, [
            ['ana', false, 'The digital one, before anyone asks.', 4.5],
            ['mara', true, 'Count me in. I will share the link before we start.', 9],
            ['theo', false, 'Running 5 minutes late, start without me', 20],
          ]).map((m) => ({ ...m, key: `${m.key}b` })),
        ],
      },
      [design]: { kind: 'room', unread: 0, mentions: 0, messages: [] },
      [ops]: { kind: 'room', unread: 0, mentions: 0, messages: [] },
    },
    rooms: {
      [lounge]: {
        status: 'joined',
        nick: 'mara',
        name: 'Lounge',
        subject: 'Team chatter. Retro today at 4pm.',
        info: {
          name: 'Lounge',
          description: 'Everyday chat for the team. Off-topic welcome.',
          occupants: 5,
          password_protected: false,
          members_only: true,
          moderated: false,
          persistent: true,
          public: true,
          nonanonymous: true,
        },
        occupants: {
          mara: { nick: 'mara', role: 'participant', affiliation: 'member', isSelf: true },
          jonas: { nick: 'jonas', role: 'moderator', affiliation: 'owner', isSelf: false },
          ana: { nick: 'ana', role: 'participant', affiliation: 'member', isSelf: false },
          theo: { nick: 'theo', role: 'participant', affiliation: 'admin', isSelf: false },
          guest42: { nick: 'guest42', role: 'visitor', affiliation: 'none', isSelf: false },
        },
      },
      [design]: { status: which.includes('joining') ? 'joining' : 'idle', nick: 'mara', name: 'Design review', occupants: {} },
      [ops]: {
        status: 'error',
        nick: 'mara',
        name: 'Ops',
        occupants: {},
        error: 'Your nickname is already in use in this room. Choose another nickname.',
        errorCondition: 'conflict',
      },
    },
    bookmarks: [
      { room: lounge, name: 'Lounge', nick: 'mara', autojoin: true },
      { room: design, name: 'Design review', nick: 'mara', autojoin: false },
    ],
    roomServices: [SERVICE],
    invites: which.includes('invite') ? [{ room: `plan@${SERVICE}`, from: theo, reason: 'Roadmap sync on Thursday' }] : [],
    active: which.includes('room') ? lounge : which.includes('chat') ? theo : which.includes('joinerr') ? ops : which.includes('joining') ? design : null,
    // OMEMO (sample keys, not real ones): Theo's chat is encrypted, `plain` shows one that isn't.
    omemoOwn: { deviceId: 1873402291, fingerprint: '4f1c09aa 7be2d310 9c44e1f0 25d8b6a1 e03f7c92 61ab0d4e 88f2c615 3d97a0be', error: null },
    omemo: {
      [theo]: {
        jid: theo,
        enabled: !which.includes('plain'),
        choice: which.includes('plain') ? false : null,
        available: true,
        devices: [
          { id: 402118765, fingerprint: 'b83e5a1f 0c6d92e4 7f13a8b0 e2d54c19 96a07fe3 15c8b24d a9e6013f 5b72cd88', trust: 'verified', active: true, own: false },
          { id: 1290553107, fingerprint: '27ad90c4 e1f63b58 0a9d7e21 c4b8f016 6e352da9 f07b14c3 82d9e65a 1c40b7f2', trust: 'undecided', active: true, own: false },
          { id: 655019284, fingerprint: 'e9c21b07 5fa6d384 b02e7c91 4d18a6f5 c37b90e2 1a65d4cf 08e3b72a 96f15d40', trust: 'trusted', active: true, own: true },
        ],
      },
    },
  };
  return withFeatureFixtures(s, which, { now, me: me.split('/')[0], theo, lounge });
}

/**
 * Second-round XMPP features, by flag: `xfile` (a shared PDF and your upload in
 * progress), `ximg` (a picture from Theo's server, and one from elsewhere that
 * waits for a click), `xreact` (reactions), `xretract` (a deleted message),
 * `xpm` (a private conversation with a room occupant), `xmod` (you moderate the
 * Lounge; one member's actions open). `xsearch` and `xpick` are read by the
 * conversation itself.
 */
function withFeatureFixtures(s: State, which: string, f: { now: number; me: string; theo: string; lounge: string }): State {
  const theoChat = s.chats[f.theo];
  let theoMsgs = theoChat.messages.slice();
  const extra: Msg[] = [];
  const media: Record<string, string | null> = {};
  if (which.includes('xfile')) {
    extra.push(
      { key: 'p-file-in', sender: f.theo, own: false, body: 'https://upload.arkta.example/f/7Qk/release-notes.pdf', ts: f.now - 6 * MIN, status: 'received', id: 'p-file-in', attachment: { url: 'https://upload.arkta.example/f/7Qk/release-notes.pdf', name: 'release-notes.pdf', mime: 'application/pdf', size: 48213 } },
      { key: 'p-file-up', sender: f.me, own: true, body: '', ts: f.now - 1 * MIN, status: 'pending', attachment: { url: '', name: 'timeline-q3.key', size: 2412000 } }
    );
  }
  if (which.includes('ximg')) {
    const pic = 'https://upload.arkta.example/f/2Hb/whiteboard.png';
    media[pic] = placeholder;
    extra.push(
      { key: 'p-img-in', sender: f.theo, own: false, body: pic, ts: f.now - 5 * MIN, status: 'received', id: 'p-img-in', attachment: { url: pic, name: 'whiteboard.png', mime: 'image/png' } },
      { key: 'p-img-far', sender: f.theo, own: false, body: 'https://media.elsewhere.example/cat.gif', ts: f.now - 4 * MIN, status: 'received', id: 'p-img-far', attachment: { url: 'https://media.elsewhere.example/cat.gif', name: 'cat.gif', mime: 'image/gif' } }
    );
  }
  if (which.includes('xreact')) {
    theoMsgs = theoMsgs.map((m, i) => (i === 4 ? { ...m, reactions: { [f.theo]: ['👍'], [f.me]: ['👍', '🎉'] } } : i === 2 ? { ...m, reactions: { [f.theo]: ['❤️'] } } : m));
  }
  if (which.includes('xmd')) {
    // Formatting, as other XMPP apps write it (*bold*) and as Discord does (**bold**).
    extra.push(
      { key: 'p-md-in', sender: f.theo, own: false, ts: f.now - 5 * MIN, status: 'received', id: 'p-md-in', body: '# Release\n*bold*, **bold**, _italic_, ~struck~, `code` and ||a secret||\n> quoted line\n- one\n- two\n```rust\nfn main() {\n    // greet\n    println!("hi {}", 42);\n}\n```' },
      { key: 'p-md-own', sender: f.me, own: true, ts: f.now - 4 * MIN, status: 'sent', id: 'p-md-own', body: '## Mine\nSee [the notes](https://docs.example/x) or https://lynxjs.org\n> quoted\n1. first\n-# small print', edited: true }
    );
  }
  if (which.includes('xretract')) {
    theoMsgs = theoMsgs.map((m, i) => (i === 1 ? { ...m, retracted: true, body: '' } : m));
  }
  if (which.includes('xmissed')) extra.push({ key: 'p-missed', sender: f.theo, own: false, body: 'Missed call', ts: f.now - 3 * MIN, status: 'received', missedCall: true });
  // xcall: in a call; xcallring: it rings there; xcallin: they call you; xcalltrouble: no sound.
  if (which.includes('xcall')) {
    const state = which.includes('xcallin') ? 'incoming' : which.includes('xcallring') ? 'ringing' : 'connected';
    s = { ...s, call: { state, jid: f.theo, incoming: state === 'incoming', video: which.includes('xcallinvideo'), since: state === 'connected' ? f.now - 154_000 : undefined, trouble: which.includes('xcalltrouble') ? 'silent_microphone' : null }, callSpeaking: { me: false, them: state === 'connected' } };
  }
  let n: State = { ...s, media: { ...s.media, ...media }, chats: { ...s.chats, [f.theo]: { ...theoChat, messages: [...theoMsgs, ...extra].sort((a, b) => a.ts - b.ts) } } };
  if (which.includes('xreact')) {
    const l = n.chats[f.lounge];
    n = { ...n, chats: { ...n.chats, [f.lounge]: { ...l, messages: l.messages.map((m) => (m.sid === 'p-retro-sid' ? { ...m, reactions: { ana: ['🙋'], mara: ['🙋'], theo: ['⏰'] } } : m)) } } };
  }
  if (which.includes('xpm')) {
    const pm = `${f.lounge}/ana`;
    n = {
      ...n,
      chats: {
        ...n.chats,
        [pm]: {
          kind: 'dm',
          unread: 0,
          mentions: 0,
          messages: msgs(f.now - 12 * MIN, [
            [pm, false, 'Quick one before the retro: can I pair with you on the board?', 0],
            [f.me, true, 'Sure, ping me at 3:45.', 2],
          ]).map((m, i) => ({ ...m, id: `p-pm-${i}` })),
        },
      },
      active: pm,
    };
  }
  if (which.includes('xmod')) {
    const r = n.rooms[f.lounge];
    n = {
      ...n,
      rooms: {
        ...n.rooms,
        [f.lounge]: {
          ...r,
          occupants: {
            ...r.occupants,
            mara: { nick: 'mara', role: 'moderator', affiliation: 'admin', isSelf: true },
            guest42: { nick: 'guest42', jid: 'guest42@elsewhere.example', role: 'participant', affiliation: 'none', isSelf: false },
          },
        },
      },
    };
  }
  return n;
}

export { previewHistory, previewSbAnswer, previewSbState } from './sbpreview';
