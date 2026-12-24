// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// DEV-ONLY design harness: the Spacebar fixtures (see preview.ts).
// The fixtures use the reserved `.example` domain.

import { HARMONY_HOST } from './accounts';
import placeholder from '@assets/placeholder.png?inline';
import type { BackendEvent, Command, SbChannel, SbGuild, SbListEntry, SbMember, SbRole, SbUser } from './xmpp';
import { HOME, mentionsYou, NOTIFY_DEFAULT, notifyOf, sbInitial, toWire, type SbMsg, type SbState } from './sbmodel';

const MIN = 60000;

/** 160×100, 12 frames: the `sbgif` fixture. */
const SLIDING_GIF = 'data:image/gif;base64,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';

// ---- Spacebar fixtures (instance `chat.example`) ----

/**
 * `sb` (a guild channel), `sbhome` (direct messages), `sblogin`, `sbmfa`.
 * Every Spacebar preview sets the platform to Spacebar.
 */
export function previewSbState(which: string): SbState {
  const now = Date.now();
  const user = (id: string, username: string, display_name?: string, discriminator?: string): SbUser => ({ id, username, display_name, avatar: null, discriminator });
  const me = user('100', 'mara', 'Mara', '0420');
  const theo = user('101', 'theo', 'Theo', '1187');
  const priya = user('102', 'priya', 'Priya', '0042');
  const jun = user('103', 'jun', 'Jun Park', '7310');
  const ana = user('104', 'ana', 'Ana', '2001');
  const bot = { ...user('105', 'ci-bot', 'CI', '0001'), bot: true };
  const rory = user('106', 'rory', '🔥 Rory', '5150');
  const sam = user('107', 'sam', 'Sam', '9001');
  const spam = user('108', 'deals4u', 'Deals', '6666');
  if (which.includes('sblogin') || which.includes('sbmfa')) {
    return {
      ...sbInitial,
      mfa: which.includes('sbmfa'),
      loginSteps: which.includes('sbmfa') ? ['Looking up chat.example', 'Found the API at api.chat.example', 'Signing in as mara@arkta.example', 'Waiting for your authenticator code'] : [],
    };
  }
  const ch = (id: string, kind: number, name: string, position: number, parent_id?: string, topic?: string, overwrites: SbChannel['overwrites'] = []): SbChannel => ({
    id,
    guild_id: '7',
    kind,
    name,
    position,
    parent_id,
    topic,
    recipients: [],
    overwrites,
  });
  const roles: SbRole[] = [
    { id: '900', name: 'Maintainers', color: 0xe67e22, position: 3, hoist: true, permissions: String(1 << 5) },
    { id: '901', name: 'Contributors', color: 0x3498db, blend: [0x1abc9c, 0x9b59b6], position: 2, hoist: true, permissions: '0' },
    { id: '902', name: 'Night shift', color: 0x9b59b6, blend: [0x3498db], emoji: '🌙', position: 1, hoist: false, permissions: '0' },
    // @everyone: view, send, history, invite.
    { id: '7', name: '@everyone', color: 0, position: 0, hoist: false, permissions: String((1 << 10) | (1 << 11) | (1 << 16) | (1 << 15) | (1 << 6) | 1 | (1 << 20) | (1 << 21)) },
  ];
  const noSend = [{ id: '7', kind: 0, allow: '0', deny: String(1 << 11) }];
  const hidden = [{ id: '7', kind: 0, allow: '0', deny: String(1 << 10) }];
  const guilds: SbGuild[] = [
    {
      id: '7',
      name: 'Lynx Makers',
      owner_id: which.includes('sbadmin') ? '100' : '101',
      description: 'People building desktop apps with Lynx.',
      member_count: 7,
      roles,
      emojis: [
        { id: '800', name: 'lynx', animated: false },
        { id: '801', name: 'shipit', animated: true },
        { id: '802', name: 'blobwave', animated: false },
      ],
      channels: [
        ch('20', 4, 'Info', 0),
        ch('21', 5, 'announcements', 1, '20', 'Release notes and meetups', noSend),
        ch('22', 0, 'rules', 2, '20', undefined, noSend),
        ch('25', 4, 'Staff', 8, undefined, undefined, hidden),
        ch('26', 0, 'staff-only', 9, '25', undefined, hidden),
        ch('30', 4, 'Chat', 3),
        ch('31', 0, 'general', 4, '30', 'Anything **Lynx**: layouts, `CSS` quirks, bridges. Rules in <#22>'),
        ch('32', 0, 'show-and-tell', 5, '30'),
        ch('33', 0, 'help', 6, '30'),
        ch('34', 2, 'Voice', 7, '30'),
        ch('38', 2, 'Listening room', 8, '30', undefined, [{ id: '7', kind: 0, allow: '0', deny: String(1 << 21) }]),
        ch('39', 2, 'Core team', 9, '30', undefined, [{ id: '7', kind: 0, allow: '0', deny: String(1 << 20) }]),
        { ...ch('35', 11, 'Small window sizes', 0, '31'), parent_id: '31' },
        { ...ch('36', 11, 'Title bar drag regions', 0, '31'), parent_id: '31' },
        { ...ch('37', 11, 'Release checklist', 0, '31'), parent_id: '31' },
      ],
    },
    { id: '8', name: 'Rust Desk', channels: [ch('40', 0, 'tokio', 0), ch('41', 0, 'async-help', 1)] },
    { id: '9', name: '🦉 Night Owls', channels: [ch('50', 0, 'lobby', 0)] },
    { id: '10', name: 'Book club', channels: [ch('60', 0, 'this-month', 0)] },
  ];
  const dms: SbChannel[] = [
    { id: '70', kind: 1, position: 0, recipients: [priya] },
    { id: '71', kind: 1, position: 0, recipients: [jun] },
    { id: '72', kind: 3, name: 'Release crew', position: 0, recipients: [theo, priya] },
  ];
  // The unread channels' newest message (what "Mark read" marks up to).
  for (const g of guilds) g.channels = g.channels?.map((c) => (['32', '33', '40'].includes(c.id) ? { ...c, last_message_id: '1000000000000000900' } : c));
  dms[1].last_message_id = '1000000000000000900';
  let n = BigInt('1000000000000000000');
  const m = (author: SbUser, content: string, minsAgo: number, extra: Partial<SbMsg> = {}): SbMsg => {
    const id = String(++n);
    return { key: id, id, author, own: author.id === me.id, content, ts: now - minsAgo * MIN, edited: false, attachments: [], status: 'sent', ...extra };
  };
  const general: SbMsg[] = [
    m(theo, 'Morning! Has anyone tried the new Lynxtron build with a custom title bar?', 26 * 60 + 5),
    m(priya, 'Yes, title-bar-view works; you just need the drag region on top of everything else.', 26 * 60 + 2),
    m(theo, 'Nice, thanks', 26 * 60 + 1),
    m(jun, 'Pushed the layout fixes to the shared branch.', 52),
    m(jun, 'Screenshots of the before and after:', 51, {
      attachments: [
        { id: 'a1', filename: 'layout-before-after.png', size: 284_000, url: 'https://cdn.chat.example/attachments/31/1/layout-before-after.png', content_type: 'image/png', width: 1200, height: 750 },
        { id: 'a2', filename: 'notes.md', size: 3_210, url: 'https://cdn.chat.example/attachments/31/1/notes.md', content_type: 'text/markdown' },
      ],
      reactions: [
        { emoji: '🔥', count: 4, me: true },
        { emoji: '👀', count: 1, me: false },
      ],
    }),
    m(me, 'Looks much better. The sidebar spacing finally lines up.', 40),
    m(priya, 'Agreed. <@101> can you check it on the small window size?', 33, { thread: { id: '35', name: 'Small window sizes' }, pinned: true }),
    m(theo, "On it. I'll post in <#33> if anything breaks.", 31, { edited: true }),
    m(theo, '', 30, {
      poll: {
        question: which.includes('sblongpoll') ? 'Which of these long weekends in May works best for everyone who said they want to come to the meetup?' : 'Meetup in May: which day?',
        answers: [
          { id: '1', text: 'Saturday 10th', count: 3, me: true },
          { id: '2', text: 'Sunday 11th', count: 1, me: false },
          { id: '3', text: which.includes('sblongpoll') ? "Can't make either of those, but I could do the weekend after if others can" : "Can't make it", count: 0, me: false },
        ],
        multi: false,
      },
    }),
    m(ana, '', 20, { kind: 7 }),
    m(bot, '', 12, {
      embeds: [
        {
          color: 0x2ecc71,
          author: 'CI',
          title: 'Build #418 passed',
          description: 'lynxtron-desktop · main · 3m 12s',
          fields: [{ name: 'Tests', value: '214 passed' }],
          footer: 'chat.example CI',
          media: false,
        },
      ],
    }),
    m(priya, 'Nice, green again.', 9, { reply: { id: 'x', author: bot, content: 'Build #418 passed' }, reactions: [{ emoji: '🎉', count: 3, me: false }, { emoji: 'lynx', emoji_id: '800', count: 2, me: true }, { emoji: '👍', count: 1, me: true }] }),
    m(theo, '<:lynx:800><a:shipit:801>', 7),
    m(me, 'Thanks both. Release notes going into <#21> tonight.', 4),
  ];
  const gifMsg = which.includes('sbgif')
    ? m(ana, 'https://tenor.com/view/sliding-block', 2, { embeds: [{ url: 'https://tenor.com/view/sliding-block', media: true, image: 'https://cdn.chat.example/proxy/sliding.gif', width: 160, height: 100, fields: [] }] })
    : null;
  if (gifMsg) general.push(gifMsg);
  // Stickers (one drawn from an animation file), and a GIF that can't be loaded.
  if (which.includes('sbpics'))
    general.push(
      m(jun, '', 3, { stickers: [{ id: '900', name: 'Bruh' }] }),
      m(ana, '', 2, { stickers: [{ id: '901', name: 'Waving fox', drawn: true }] }),
      m(ana, 'https://klipy.com/gifs/lost', 2, { embeds: [{ url: 'https://klipy.com/gifs/lost', media: true, image: 'https://static.klipy.com/lost.gif', width: 498, height: 280, fields: [] }] })
    );
  // sbping: someone pings you, and you ping yourself.
  if (which.includes('sbping')) {
    general.push(m(theo, '<@100> could you look at the title bar PR before the release?', 3), m(me, 'Note for <@100>: redo the screenshots after the colour change.', 2), m(jun, 'Merged, thanks!', 1));
  }
  // sbmd: markdown and link previews.
  const mdMsgs: SbMsg[] = which.includes('sbmd')
    ? [
        m(jun, 'https://www.youtube.com/watch?v=dQw4', 9, {
          embeds: [{ kind: 'video', video: true, provider: 'YouTube', color: 0xff0000, author: 'Lynx Conf', title: 'Building desktop apps with Lynx', url: 'https://www.youtube.com/watch?v=dQw4', description: 'A tour of Lynxtron: windows, menus and the bridge.', media: true, image: 'https://i.ytimg.com/vi/dQw4/hqdefault.jpg', width: 480, height: 270, fields: [] }],
        }),
        m(priya, 'Good write-up: https://blog.example/lynx-layout', 8, {
          embeds: [{ kind: 'article', provider: 'Example Blog', title: 'How Lynx lays out text', url: 'https://blog.example/lynx-layout', description: 'Inline text, **nested** spans and why `line-height` matters.', media: true, thumb: 'https://blog.example/t.jpg', fields: [] }],
        }),
        m(jun, `Release window opens <t:${Math.floor(Date.now() / 1000) + 3 * 3600}:R>, at <t:${Math.floor(Date.now() / 1000) + 3 * 3600}:t>. Freeze since <t:${Math.floor(Date.now() / 1000) - 2 * 86400}:D>.`, 7),
        m(priya, '🎉🚀 👍🏽', 6),
        m(theo, '# Release 0.4\nShipping **today**, ~~Friday~~. Notes are *nearly* done; __really__.\n- Title bar drag regions\n  - including `-webkit-app-region` quirks\n- Small window sizes\n1. Tag\n2. Build\n-# posted from the train', 5),
        m(me, '> Can we keep the old flag for one more release?\nYes, behind `--legacy`. See [the migration notes](https://docs.example/migrate) or https://lynxjs.org/guide.\n```ts\nconst win = new Window({ titleBar: "hidden" });\nwin.show();\n```\nEnding: ||Jun wins the sweepstake||', 4),
        m(jun, 'Try </play:901> in <#33>, or pick roles in <id:customize>. From https://chat.example/channels/7/32/5001\n```py\n# greet\ndef hi(name="you"):\n    return f"hi {name}", 42\n```\n```diff\n+ added\n- removed\n```', 3),
      ]
    : [];
  general.push(...mdMsgs);
  // sbicons: channel icons on the Info category and its channels.
  // sbmany: more servers than fit.
  if (which.includes('sbmany')) for (let i = 0; i < 20; i++) guilds.push({ ...guilds[1], id: `${200 + i}`, name: `${'ABCDEFGHIJKLMNOPQRST'[i]} server`, icon: null, channels: [] });
  if (which.includes('sbicons')) guilds[0].channels = guilds[0].channels!.map((c) => (['20', '21', '22'].includes(c.id) ? { ...c, icon: `h${c.id}` } : c));
  // sb04: inline emoji, a covered picture, a blocked person's messages, slow mode, muted channels.
  if (which.includes('sb04')) {
    general.push(
      m(theo, 'Ship it <:lynx:800> and wave <:blobwave:802> at the **night <:lynx:800> shift**', 3),
      m(spam, 'BUY NOW', 3),
      m(spam, 'LAST CHANCE', 3),
      m(ana, 'The ending, careful:', 2, { attachments: [{ id: 'a9', filename: 'SPOILER_ending.png', size: 90_000, url: 'https://cdn.chat.example/attachments/31/9/SPOILER_ending.png', content_type: 'image/png', width: 800, height: 500 }] })
    );
    guilds[0].channels = guilds[0].channels!.map((c) => (c.id === '31' ? { ...c, slowmode: 30 } : c));
  }
  const friends = which.includes('sbfriends');
  const home = which.includes('sbhome') || friends;
  const live = which.includes('sblive');
  const active = friends || live ? null : home ? '70' : which.includes('sbrules') ? '22' : which.includes('sbthread') ? '35' : '31';
  const dmMsgs: SbMsg[] = [
    m(priya, 'Are you around for a quick review later?', 90),
    m(me, 'Sure, after four works.', 85),
    m(priya, 'Perfect. I will send the link.', 84),
  ];
  return {
    ...sbInitial,
    conn: 'online',
    signedIn: true,
    instance: which.includes('harmony') ? HARMONY_HOST : 'chat.example',
    me,
    guilds,
    dms,
    view: home ? HOME : '7',
    active,
    lastIn: live ? {} : { [HOME]: '70', '7': '31' },
    // sbsearch: the search panel showing results for "layout".
    search: which.includes('sbsearch')
      ? {
          guild: '7',
          query: 'the',
          offset: 0,
          total: general.filter((x) => /\bthe\b/i.test(x.content)).length,
          messages: general.filter((x) => /\bthe\b/i.test(x.content)).reverse().map((x) => ({ ...x, key: `search-${x.key}`, channel: '31' })),
          error: null,
        }
      : null,
    chans: live ? { '40': { messages: [], loaded: false, loading: false, complete: false, unread: 4, mentions: 1 } } : {
      // sbnew: the "New" divider before the last two messages.
      '31': { messages: general, loaded: true, loading: false, complete: !which.includes('sbpages'), unread: 0, newAfter: which.includes('sbnew') ? general[general.length - 3]?.id ?? null : null },
      '22': { messages: [m(theo, 'Be kind. Keep threads on topic. Ask in <#33> before DMing people.', 3000)], loaded: true, loading: false, complete: true, unread: 0 },
      '33': { messages: [], loaded: false, loading: false, complete: false, unread: 2 },
      '32': { messages: [], loaded: false, loading: false, complete: false, unread: 3 },
      '70': { messages: dmMsgs, loaded: true, loading: false, complete: true, unread: 0 },
      '35': {
        messages: [m(theo, 'At 760px wide the member list floats over the chat; looks fine.', 28), m(priya, 'And the composer still fits. Closing this one.', 25)],
        loaded: true,
        loading: false,
        complete: true,
        unread: 0,
      },
      '71': { messages: [], loaded: false, loading: false, complete: false, unread: 1, mentions: 1 },
      '40': { messages: [], loaded: false, loading: false, complete: false, unread: 4, mentions: 1 },
    },
    images: {
      'u:102': placeholder,
      'm:a:a1': placeholder,
      'm:a:a9': placeholder,
      'f:p1': placeholder,
      'f:p2': placeholder,
      'e:800': placeholder,
      'e:801': SLIDING_GIF,
      'e:802': placeholder,
      ...(which.includes('sbicons') ? { 'ci:20': placeholder, 'ci:21': placeholder, 'ci:22': placeholder } : {}),
      ...Object.fromEntries(mdMsgs.flatMap((x) => (x.embeds ?? []).flatMap((_, i) => [[`m:e:${x.id}:${i}`, placeholder], [`m:e:${x.id}:${i}:t`, placeholder]]))),
      ...(which.includes('sbbanner') ? { 'gb:7': placeholder } : {}),
      // A small animated GIF (a sliding block) standing in for a Tenor embed.
      ...(gifMsg ? { [`m:e:${gifMsg.id}:0`]: SLIDING_GIF } : {}),
    },
    members: { '7': Object.fromEntries(previewMembers().map((e) => [e.member.user.id, e.member])) },
    lists: which.includes('sbnolist') ? {} : { '7': previewList() },
    presence: Object.fromEntries(previewMembers().map((e) => [e.member.user.id, e.status])),
    settings: {
      status: 'online',
      custom: which.includes('sbcustom') ? { text: 'Mapping the harbour, back around lunch', emoji: '🧭', expires_at: now + 95 * 60000 } : null,
      folders: /sbfold|sbarrange|sbguildpage/.test(which) ? [{ guild_ids: ['7'] }, { id: 11, name: which.includes('sbfoldnoname') ? null : 'Side projects', color: 0xe67e22, guild_ids: ['8', '9'] }] : [],
    },
    // sbvoice: people in voice; sbcall: you among them (sbcallwait: still connecting, sbcalltrouble: no sound).
    voice: /sbvoice|sbcall/.test(which)
      ? Object.fromEntries(
          [
            { user_id: '101', muted: false, deafened: false },
            { user_id: '102', muted: true, deafened: false },
            { user_id: '103', muted: true, deafened: true },
            ...(which.includes('sbcall') ? [{ user_id: '100', muted: false, deafened: false }] : []),
          ].map((v) => [v.user_id, { ...v, guild_id: '7', channel_id: '34' }])
        )
      : {},
    call: which.includes('sbcall') ? { state: which.includes('sbcallwait') ? 'connecting' : 'connected', guildId: '7', channelId: '34', trouble: which.includes('sbcalltrouble') ? 'silent_microphone' : null, since: now - 154_000 } : null,
    // sbring: someone calls in a direct message.
    ring: which.includes('sbring') ? { channelId: '70', userId: '102', at: now } : null,
    speaking: which.includes('sbcall') && !which.includes('sbcallwait') ? { '101': true } : {},
    activity: { '101': 'Shipping 0.4 today', '102': '☕ back in 10', '105': 'Watching main' },
    users: Object.fromEntries([me, theo, priya, jun, ana, bot, rory, sam, spam].map((u) => [u.id, u])),
    relationships: {
      '101': { id: '101', kind: 1, user: theo },
      '102': { id: '102', kind: 1, user: priya },
      '104': { id: '104', kind: 1, user: ana },
      '106': { id: '106', kind: 1, user: rory },
      '103': { id: '103', kind: 3, user: jun },
      '107': { id: '107', kind: 4, user: sam },
      '108': { id: '108', kind: 2, user: spam },
    },
    typing: which.includes('sbtyping') ? { '31': { '102': now + 600_000 } } : {},
    profile: which.includes('sbprofile') ? (({ id }) => ({ userId: id, guildId: '7', data: { ...previewProfile(id), ...(which.includes('sblongbio') ? { bio: LONG_BIO } : {}) } }))({ id: which.includes('sbprofilereq') ? '103' : '102' }) : null,
    invite: which.includes('sbinvite') ? { channelId: '31', code: 'lynx-7Kq2Wd' } : null,
    notify: which.includes('sb04') ? { '7': { guild_id: '7', ...NOTIFY_DEFAULT, channels: [{ id: '32', muted: true, until: null, level: 3 }] } } : {},
    pins: which.includes('sbpins') ? { channel: '31', messages: null, version: 1 } : null,
  };
}

function previewMembers(): SbListEntry[] {
  const u = (id: string, username: string, display_name?: string): SbUser => ({ id, username, display_name, avatar: null });
  const mem = (user: SbUser, roles: string[], status: string, group: string, nick?: string): SbListEntry => ({
    group,
    status,
    member: { guild_id: '7', user, roles, nick, joined_at: '2025-03-14T10:00:00Z' },
  });
  return [
    mem(u('101', 'theo', 'Theo'), ['900'], 'online', '900'),
    mem(u('102', 'priya', 'Priya'), ['901', '902'], 'idle', '901'),
    mem(u('100', 'mara', 'Mara'), ['901'], 'online', '901'),
    mem(u('103', 'jun', 'Jun Park'), [], 'dnd', 'online'),
    mem(u('105', 'ci-bot', 'CI'), [], 'online', 'online'),
    mem(u('104', 'ana', 'Ana'), ['902'], 'offline', 'offline'),
    // Emoji first: initials must not split a surrogate pair.
    mem(u('106', 'rory', '🔥 Rory'), [], 'online', 'online'),
  ];
}

function previewList() {
  const entries = previewMembers();
  return {
    groups: [
      { id: '900', count: 1 },
      { id: '901', count: 2 },
      { id: 'online', count: 2 },
      { id: 'offline', count: 1 },
    ],
    entries,
    memberCount: 7,
    onlineCount: 6,
    next: 300,
  };
}

/** A bio long enough to make the profile card taller than a phone screen. */
const LONG_BIO = [
  'Hi! I make desktop apps and the odd Spacebar client in my free time.',
  'https://example.org/a/very/long/link/that/has/to/wrap?instance=https%3A%2F%2Fspacebar.chat',
  '',
  'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris.',
  '',
  'Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur.',
  'Last line of the bio.',
].join('\n');

function previewProfile(id: string) {
  const e = previewMembers().find((x) => x.member.user.id === id) ?? previewMembers()[0];
  return {
    user_id: e.member.user.id,
    guild_id: '7',
    user: e.member.user,
    bio: '**Design systems** and desktop apps.\n- Ask me about `title bars`\n- [My site](https://priya.example)',
    pronouns: 'she/her',
    accent_color: 0x6c5ce7,
    member: e.member as SbMember,
    mutual_guilds: ['7', '9', '10'],
    badges: [{ id: 'early', description: 'Early member' }],
    flags: 1 << 22,
  };
}

/** Canned answers to Spacebar commands in the design preview. */
/** The account shown in Settings › Account; `wrong` as a password is refused. */
let account = { username: 'mara', discriminator: '0420', email: 'mara@arkta.example', phone: null as string | null, verified: true, mfa: false, keys: [{ id: '1', name: 'Blue key' }] };
const NO: BackendEvent = { type: 'error', code: 'sb_account', message: "That password isn't right." };
const CODES = ['8f3k-2m9q', 'x7d1-pp04', '5t6y-kk2w', 'b0n8-41zs', 'q2w3-e4r5', 'm9n8-b7v6', 'z1x2-c3v4', 'l0k9-j8h7'];

export function previewSbAnswer(c: Command, s: SbState): BackendEvent | BackendEvent[] | null {
  const changed = (p: Partial<typeof account>): BackendEvent[] => {
    account = { ...account, ...p };
    return [{ type: 'sb_done', op: 'sb_account' }, { type: 'sb_account', account }];
  };
  switch (c.type) {
    case 'sb_voice_join':
      return [
        { type: 'sb_voice', state: 'connecting', guild_id: c.guild_id, channel_id: c.channel_id },
        { type: 'sb_voice_state', state: { user_id: s.me!.id, guild_id: c.guild_id, channel_id: c.channel_id, muted: c.muted, deafened: c.deafened } },
        { type: 'sb_voice', state: 'connected', guild_id: c.guild_id, channel_id: c.channel_id },
      ];
    case 'sb_voice_leave':
      return { type: 'sb_voice_state', state: { user_id: s.me!.id, muted: false, deafened: false } };
    case 'sb_voice_mute':
      return { type: 'sb_voice_state', state: { user_id: s.me!.id, guild_id: s.call?.guildId, channel_id: s.call?.channelId, muted: c.muted, deafened: c.deafened } };
    case 'sb_voice_devices':
      return { type: 'sb_voice_devices', inputs: [{ id: 'm1', name: 'MacBook Pro Microphone' }, { id: 'm2', name: 'USB headset' }], outputs: [{ id: 'o1', name: 'MacBook Pro Speakers' }, { id: 'o2', name: 'USB headset' }] };
    case 'sb_account':
      return { type: 'sb_account', account };
    case 'sb_edit_account':
      return c.password === 'wrong' || !c.password ? NO : changed({ ...(c.email ? { email: c.email, verified: false } : {}), ...(c.discriminator ? { discriminator: c.discriminator } : {}) });
    case 'sb_mfa_setup':
      return { type: 'sb_mfa_setup', secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', qr: placeholder };
    case 'sb_mfa_enable':
      return c.password === 'wrong' ? NO : [{ type: 'sb_backup_codes', codes: CODES }, ...changed({ mfa: true })];
    case 'sb_mfa_disable':
      return changed({ mfa: false });
    case 'sb_backup_codes':
      return c.password === 'wrong' ? NO : [{ type: 'sb_backup_codes', codes: CODES }, { type: 'sb_done', op: 'sb_account' }];
    case 'sb_remove_key':
      return changed({ keys: account.keys.filter((k) => k.id !== c.id) });
    case 'sb_close_account':
      return NO;
    case 'sb_cache':
      return { type: 'sb_cache', bytes: c.clear ? 0 : 48_400_000 };
    case 'sb_notify_guild':
    case 'sb_notify_channel': {
      const old = notifyOf(s, c.guild_id);
      const until = c.minutes ? Date.now() + c.minutes * 60000 : null;
      if (c.type === 'sb_notify_channel') {
        const own = { id: c.channel_id, muted: c.muted, until: c.until ?? until, level: c.level };
        return { type: 'sb_notify', settings: { ...old, channels: [...old.channels.filter((x) => x.id !== c.channel_id), own] } };
      }
      const { type: _t, minutes: _m, guild_id: _g, ...set } = c;
      return { type: 'sb_notify', settings: { ...old, ...set, ...(c.muted === undefined ? {} : { until }) } };
    }
    case 'sb_edit_profile':
      return c.password === 'wrong'
        ? { type: 'error', code: 'sb_profile_edit', message: "That password isn't right." }
        : [{ type: 'sb_user_updated', user: { ...s.me!, username: c.username ?? s.me!.username } }, { type: 'sb_done', op: 'sb_profile_edit' }];
    case 'sb_set_nick': {
      const m = s.members[c.guild_id]?.[c.user_id];
      return m ? { type: 'sb_member', member: { ...m, nick: c.nick || null } } : null;
    }
    case 'sb_timeout': {
      const m = s.members[c.guild_id]?.[c.user_id];
      return m ? [{ type: 'sb_member', member: { ...m, timed_out_until: c.minutes ? Date.now() + c.minutes * 60000 : null } }, { type: 'sb_done', op: 'sb_timeout' }] : null;
    }
    case 'sb_get_note':
      return { type: 'sb_note', user_id: c.user_id, note: c.user_id === '101' ? 'Met at the harbour meetup. Ask about the tide charts.' : '' };
    case 'sb_set_note':
      return { type: 'sb_note', user_id: c.user_id, note: c.note };
    case 'sb_discover':
      return {
        type: 'sb_discover',
        offset: c.offset,
        more: c.offset === 0,
        guilds: (c.offset ? [['Tide Tables', 'Harbour times and boats.', 'Places']] : [['Lynx Makers', 'Building with Lynx.', 'Technology'], ['Garden Club', 'Seeds, soil and slow afternoons. Share what you are growing, trade cuttings, and ask what is eating your beans.', 'Hobbies'], ['Pixel Forge', 'Game jams every other weekend.', 'Gaming'], ['Night Trains', undefined, 'Travel'], ['The Reading Room', 'One book a month.', 'Books'], ['Staff lounge', 'Invite only.', undefined]]).map(([name, description, category], i) => ({ id: c.offset ? '930' : i ? `${920 + i}` : '7', name: name!, description, category, members: [18, 1240, 86, 5, 412, 3][i], online: [6, 131, 12, 0, 40, 1][i], open: name !== 'Staff lounge' })),
      };
    case 'sb_gifs':
      return {
        type: 'sb_gifs',
        query: c.query,
        gifs: c.query === 'zzz' ? [] : [[200, 112], [160, 200], [220, 220], [200, 150], [200, 90], [180, 210], [200, 130]].map(([width, height], i) => ({ id: `${i}`, title: `GIF ${i + 1}`, url: `https://gifs.example/${i}`, src: 'https://gifs.example/x.gif', width, height })),
      };
    case 'sb_media':
      if (c.url.endsWith('/lost.gif')) return { type: 'sb_avatar', key: c.key, data: null };
      if (c.key.startsWith('st:')) return { type: 'sb_avatar', key: c.key, data: placeholder };
      return c.key.startsWith('m:g:') ? { type: 'sb_avatar', key: c.key, data: Number(c.key.slice(4)) % 3 ? placeholder : SLIDING_GIF } : null;
    case 'sb_reactors':
      return { type: 'sb_reactors', message_id: c.message_id, emoji: c.emoji, users: ['101', '102', '103'].map((id) => s.users[id]).filter(Boolean) };
    case 'sb_bans':
      return { type: 'sb_bans', guild_id: c.guild_id, bans: [{ user: { id: '108', username: 'deals4u', discriminator: '6666' }, reason: 'Posting the same advert in every channel, three days in a row' }, { user: { id: '109', username: 'loud', discriminator: '0101' } }] };
    case 'sb_unban':
      return { type: 'sb_bans', guild_id: c.guild_id, bans: (s.bans[c.guild_id]?.list ?? []).filter((b) => b.user.id !== c.user_id) };
    case 'sb_invites':
      return { type: 'sb_invites', guild_id: c.guild_id, invites: [{ code: 'lynx-7Kq2Wd', channel_id: '31', inviter: s.users['101'], expires: Date.now() + 86400000 }, { code: 'harbour', channel_id: '31', inviter: s.me }] };
    case 'sb_delete_invite':
      return { type: 'sb_invites', guild_id: c.guild_id, invites: (s.invites[c.guild_id]?.list ?? []).filter((i) => i.code !== c.code) };
    case 'sb_rename_emoji':
    case 'sb_delete_emoji': {
      const list = s.guilds.find((g) => g.id === c.guild_id)?.emojis ?? [];
      const emojis = c.type === 'sb_delete_emoji' ? list.filter((e) => e.id !== c.emoji_id) : list.map((e) => (e.id === c.emoji_id ? { ...e, name: c.name } : e));
      return [{ type: 'sb_emojis', guild_id: c.guild_id, emojis }, { type: 'sb_done', op: 'sb_emoji' }];
    }
    case 'sb_sessions':
      return {
        type: 'sb_sessions',
        sessions: [
          { id: 'a', client: 'Arkta', os: 'macos', current: true },
          { id: 'b', client: 'Arkta', os: 'android', last_used: Date.now() - 3600000, location: 'Lisbon, PT', current: false },
          { id: 'c', client: 'Firefox', os: 'linux', last_used: Date.now() - 9 * 86400000, location: 'San Fernando del Valle de Catamarca, Argentina', current: false },
          { id: 'd', client: 'localhost', os: 'windows', last_used: Date.now() - 86400000 * 1.2, location: 'Canada', current: false },
          { id: 'e', client: 'Unknown client', os: null, current: false },
          // Enough to fill a phone's screen: the sheet's header must not give way.
          ...[1, 2, 3, 4, 5, 6].map((i) => ({ id: `f${i}`, client: 'Arkta', os: 'android', last_used: Date.now() - (9 + i) * 86400000, location: 'Lisbon, PT', current: false })),
        ],
      };
    case 'sb_end_session':
      return { type: 'sb_sessions', sessions: (s.sessions?.list ?? []).filter((d) => d.id !== c.id) };
    case 'sb_friend_request':
      return { type: 'sb_relationship', relationship: { id: '199', kind: 4, user: { id: '199', username: c.username, discriminator: c.discriminator } } };
    case 'sb_set_relationship': {
      const old = s.relationships[c.user_id];
      const kind = c.kind === 'block' ? 2 : old?.kind === 3 ? 1 : 4;
      return { type: 'sb_relationship', relationship: { id: c.user_id, kind, user: old?.user ?? s.users[c.user_id] ?? null } };
    }
    case 'sb_remove_relationship':
      return { type: 'sb_relationship_removed', user_id: c.user_id };
    case 'sb_create_guild':
    case 'sb_join_invite': {
      const id = c.type === 'sb_create_guild' ? '11' : '12';
      const name = c.type === 'sb_create_guild' ? c.name : 'Invited server';
      return [
        { type: 'sb_guild', guild: { id, name, owner_id: c.type === 'sb_create_guild' ? s.me?.id : '101', channels: [{ id: `${id}1`, guild_id: id, kind: 0, name: 'general', position: 0, recipients: [] }], roles: [] } },
        { type: 'sb_guild_joined', guild_id: id },
      ];
    }
    case 'sb_create_channel':
      return { type: 'sb_channel', channel: { id: String(Date.now()), guild_id: c.guild_id, kind: c.kind, name: c.name, parent_id: c.parent_id ?? null, position: 99, recipients: [] } };
    case 'sb_update_channel': {
      const ch = s.guilds.flatMap((g) => g.channels ?? []).find((x) => x.id === c.channel_id);
      return ch ? { type: 'sb_channel', channel: { ...ch, name: c.name ?? ch.name, topic: c.topic ?? ch.topic, slowmode: c.slowmode ?? ch.slowmode, nsfw: c.nsfw ?? ch.nsfw } } : null;
    }
    case 'sb_create_role':
      return { type: 'sb_role', guild_id: c.guild_id, role: { id: String(Date.now()), name: c.name, color: 0, position: 1, hoist: false, permissions: '0' } };
    case 'sb_update_role': {
      const r = s.guilds.find((g) => g.id === c.guild_id)?.roles?.find((x) => x.id === c.role_id);
      return r ? { type: 'sb_role', guild_id: c.guild_id, role: { ...r, name: c.name ?? r.name, color: c.colors?.[0] ?? r.color, blend: c.colors ? c.colors.slice(1) : r.blend, hoist: c.hoist ?? r.hoist, permissions: c.permissions ?? r.permissions } } : null;
    }
    case 'sb_role_counts':
      return { type: 'sb_role_counts', guild_id: c.guild_id, total: 7, counts: { '7': 7, '900': 1, '901': 2, '902': 2 } };
    case 'sb_member_role': {
      const mem = s.members[c.guild_id]?.[c.user_id];
      if (!mem) return null;
      const roles = c.add ? [...mem.roles, c.role_id] : mem.roles.filter((r) => r !== c.role_id);
      return { type: 'sb_member', member: { ...mem, roles } };
    }
    case 'sb_group_dm': {
      const users = c.user_ids.map((id) => s.users[id]).filter(Boolean);
      return { type: 'sb_dm_opened', channel: { id: String(Date.now()), kind: 3, position: 0, recipients: users } };
    }
    case 'sb_members': {
      const l = previewList();
      return { type: 'sb_member_list', guild_id: c.guild_id, start: c.start ?? 0, groups: l.groups, entries: l.entries, member_count: l.memberCount, online_count: l.onlineCount };
    }
    case 'sb_profile':
      return { type: 'sb_profile', ...previewProfile(c.user_id) };
    case 'sb_mentions': {
      const pings = (s.chans['31']?.messages ?? []).filter((x) => x.id && !x.own && mentionsYou(s, x, '7')).reverse();
      return { type: 'sb_mentions', before: c.before ?? null, messages: c.before ? [] : pings.map((x) => toWire(x, '31')) };
    }
    case 'sb_ack_bulk':
      return c.read_states.map((e) => ({ type: 'sb_ack', ...e }));
    case 'sb_create_invite':
      return { type: 'sb_invite', channel_id: c.channel_id, code: 'lynx-7Kq2Wd', expires_at: null };
    case 'sb_open_dm': {
      const u = s.users[c.user_id];
      return u ? { type: 'sb_dm_opened', channel: { id: `9${c.user_id}`, kind: 1, position: 0, recipients: [u] } } : null;
    }
    case 'sb_update_guild': {
      const g = s.guilds.find((x) => x.id === c.guild_id);
      return g ? { type: 'sb_guild', guild: { ...g, name: c.name ?? g.name, description: c.description ?? g.description, channels: null, roles: null } } : null;
    }
    case 'sb_leave_guild':
      return { type: 'sb_guild_removed', guild_id: c.guild_id };
    case 'sb_search': {
      // Matches across every loaded channel of the guild, newest first.
      const g = s.guilds.find((x) => x.id === c.guild_id);
      const q = c.query.toLowerCase();
      const hits = (g?.channels ?? [])
        .filter((ch) => !c.channel_id || ch.id === c.channel_id)
        .flatMap((ch) => (s.chans[ch.id]?.messages ?? []).filter((m) => m.id && m.content.toLowerCase().includes(q)).map((m) => toWire(m, ch.id)))
        .sort((a, b) => b.timestamp - a.timestamp);
      const offset = c.offset ?? 0;
      return { type: 'sb_search', guild_id: c.guild_id, query: c.query, offset, total: hits.length, messages: hits.slice(offset, offset + 25) };
    }
    case 'sb_set_overwrite':
    case 'sb_delete_overwrite': {
      const ch = s.guilds.flatMap((g) => g.channels ?? []).find((x) => x.id === c.channel_id);
      if (!ch) return null;
      const rest = (ch.overwrites ?? []).filter((o) => o.id !== c.id);
      const overwrites = c.type === 'sb_set_overwrite' ? [...rest, { id: c.id, kind: c.kind, allow: c.allow, deny: c.deny }] : rest;
      return { type: 'sb_channel', channel: { ...ch, overwrites } };
    }
  }
  return null;
}

/**
 * `sblive`: history as a real instance sends it, 50 messages at a time, for any channel. Mixed
 * lengths and people, pictures without a known size, four pages deep.
 */
export function previewHistory(channel: string, before: string | null, authors: SbUser[]): BackendEvent {
  const TOP = '1000000000000000500';
  const end = before ? BigInt(before) : BigInt(TOP);
  const left = Number(end - BigInt(TOP)) + 200;
  const n = Math.max(0, Math.min(50, left));
  const words = ['Sounds good to me.', 'I can take a look after lunch, the layout pass is nearly done and I want to see how it behaves on small windows first.', 'ok', 'Has anyone tried this on a phone yet? The list feels fine, but I have not checked long messages with several lines of text in them.', 'Yes', 'Merged.'];
  const messages = Array.from({ length: n }, (_, i) => {
    const id = String(end - BigInt(n - i));
    const k = Number(BigInt(TOP) - BigInt(id));
    const author = authors[Math.floor(k / 3) % authors.length];
    return {
      id,
      channel_id: channel,
      author,
      content: `${words[k % words.length]} (${channel}/${k})`,
      timestamp: Date.now() - k * 7 * MIN,
      edited: false,
      own: false,
      attachments: k % 17 === 4 ? [{ id: `p${id}`, filename: 'photo.png', size: 90_000, url: `https://cdn.chat.example/attachments/${channel}/${id}/photo.png`, content_type: 'image/png', width: 800, height: 500 }] : [],
    };
  });
  return { type: 'sb_history', channel_id: channel, ...(before ? { before } : {}), messages, complete: left <= 50 } as BackendEvent;
}
