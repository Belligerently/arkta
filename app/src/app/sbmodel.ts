// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Spacebar UI state. A separate pure reducer from the XMPP one: the two
// sessions run side by side and never share state.

import { emojiFit, emojiText, findEmoji } from './emoji';
import { mdPlain } from './markdown';
import { dayLabel, nextSeq, type Notice } from './model';
import type {
  BackendEvent,
  ConnState,
  SbChannel,
  SbEmbed,
  SbEmoji,
  SbEvent,
  SbOverwrite,
  SbGuild,
  SbListEntry,
  SbMember,
  SbAttachment,
  SbPoll,
  SbBadge,
  SbProfile,
  SbReaction,
  SbRelationship,
  SbReply,
  SbSticker,
  SbRole,
  SbUser,
  SbNotify,
  SbNotifyChan,
  SbGif,
  SbPublicGuild,
  SbBanEntry,
  SbInviteEntry,
  SbSession,
  SbAccount,
  SbFolder,
  SbSettings,
  SbCustomStatus,
  SbVoiceState,
  SbCallState,
  SbVoiceTrouble,
  SbVoiceDevice,
} from './xmpp';

export interface SbMsg {
  /** Stable while it's on screen: the client id for one sent from here (also once it has its id), else the message id. */
  key: string;
  id?: string;
  author: SbUser;
  own: boolean;
  content: string;
  ts: number;
  edited: boolean;
  attachments: SbAttachment[];
  status: 'pending' | 'failed' | 'sent';
  /** Message type (0 when unset: plain text). */
  kind?: number;
  embeds?: SbEmbed[];
  stickers?: SbSticker[];
  reply?: SbReply | null;
  forwarded?: boolean;
  poll?: SbPoll | null;
  reactions?: SbReaction[];
  /** The thread started from this message. */
  thread?: { id: string; name: string } | null;
  pinned?: boolean;
  /** Counted as a new message (and `ping`: as a mention) when it arrived; undone if it is deleted unread. */
  counted?: boolean;
  ping?: boolean;
  /** Search results and mentions: the channel it was posted in. */
  channel?: string;
  /** What the instance says it pinged: @everyone/@here, and which roles (absent: read the text). */
  everyone?: boolean;
  roles?: string[];
}

export interface SbMemberList {
  groups: { id: string; count: number }[];
  entries: SbListEntry[];
  memberCount: number;
  onlineCount: number;
  /** Where the next page starts (pages are 300 members). */
  next: number;
}

/** Members per `sb_members` request (three of Spacebar's 100-member ranges). */
export const MEMBER_PAGE = 300;

export interface SbChan {
  messages: SbMsg[];
  /** History has been asked for at least once. */
  loaded: boolean;
  loading: boolean;
  /** Nothing older to load. */
  complete: boolean;
  /** New messages since you last looked (bold name, pip on the server). */
  unread: number;
  /** Of those, the ones that mention you, or any message in a DM (number badge). */
  mentions?: number;
  error?: string | null;
  /** The last message you read here (synced with the instance's read state). */
  lastRead?: string | null;
  /** Where the "New" divider goes: after this message id, set when you open the channel with unreads. */
  newAfter?: string | null;
  /** Showing a page around an older message (a jump); the newest messages aren't loaded. */
  jumped?: boolean;
  /** Scroll to and highlight this message once it shows. */
  jumpTo?: string | null;
  /** What shows came from the last session's copy; the instance's own is on its way. */
  cached?: boolean;
}

/** Which list the channel pane shows: direct messages or one guild. */
export const HOME = '@me';

export interface SbState {
  conn: ConnState;
  signedIn: boolean;
  /** Servers and channels are the last session's copy; the instance hasn't answered yet. */
  cached: boolean;
  busy: boolean;
  loginError: string;
  loginSteps: string[];
  /** Waiting for an authenticator code. */
  mfa: boolean;
  instance: string;
  me: SbUser | null;
  guilds: SbGuild[];
  dms: SbChannel[];
  view: string;
  active: string | null;
  /** Last channel opened per guild, so switching back lands there. */
  lastIn: Record<string, string>;
  chans: Record<string, SbChan>;
  /** `u:<id>` / `g:<id>` / `gb:<id>` / `ub:<id>` → image data URI. */
  images: Record<string, string>;
  notices: Notice[];
  /** guild id → user id → membership (roles, nickname). Yours included. */
  members: Record<string, Record<string, SbMember>>;
  /** guild id → member list from the gateway. */
  lists: Record<string, SbMemberList>;
  /** Members per role id, by server id, as the instance last counted them. */
  roleCounts: Record<string, Record<string, number>>;
  presence: Record<string, string>;
  /** Who is in a voice channel, by user id. */
  voice: Record<string, SbVoiceState>;
  /** The call you're in. */
  call: { state: SbCallState; guildId: string | null; channelId: string; trouble?: SbVoiceTrouble | null; /** Connected since. */ since?: number; /** A direct message: someone else has been in it. */ met?: boolean } | null;
  /** Someone calls you in a direct message (they're in it, and you aren't). */
  ring: { channelId: string; userId: string; at: number } | null;
  /** Who is speaking in it. */
  speaking: Record<string, boolean>;
  /** Your microphone off, and hearing nobody. Kept between calls. */
  mic: { muted: boolean; deafened: boolean };
  /** Microphones and speakers to choose from (null: not asked yet). */
  voiceDevices: { inputs: SbVoiceDevice[]; outputs: SbVoiceDevice[] } | null;
  /** Custom status / activity text by user id (online people only). */
  activity: Record<string, string>;
  /** Everyone seen (authors, mentions, members), for showing `<@id>`. */
  users: Record<string, SbUser>;
  /** The open profile card. */
  profile: { userId: string; guildId?: string; data?: SbProfile; error?: string } | null;
  invite: { channelId: string; code?: string; expiresAt?: string | null; error?: string } | null;
  /** Friends, requests and blocks by the other person's user id. */
  relationships: Record<string, SbRelationship>;
  /** channel id → user id → when their typing indicator expires (ms). */
  typing: Record<string, Record<string, number>>;
  /** Mentions per channel from READY's read state, for channels that arrive after it. */
  pings: Record<string, number>;
  /** The Spacebar screens aren't showing: messages in the open channel still count as unread. */
  hidden: boolean;
  /** A guild just joined or created: switch to it when it arrives. */
  goGuild: string | null;
  /** The pinned-messages panel: which channel, its pins (null while loading), and a counter that asks for a refresh. */
  pins: { channel: string; messages: SbMsg[] | null; error?: string | null; version: number } | null;
  /** Message search in one server: the results page showing (null while loading). */
  search: SbSearch | null;
  /** The inbox's Mentions tab: recent messages that mention you (null while closed). */
  mentionList: SbMentionList | null;
  /** Your notification settings by server (synced; servers left out use the defaults). */
  notify: Record<string, SbNotify>;
  /** Muted conversations. Spacebar has nowhere to keep these, so they stay on this device. */
  mutedDms: string[];
  /** Your private notes by user id (undefined: not loaded). */
  notes: Record<string, string>;
  /** The instance's public servers (guilds null while the first page loads). */
  discover: { guilds: SbPublicGuild[] | null; more: boolean; loading: boolean; error?: string | null } | null;
  /** The GIF picker's results (gifs null while loading). */
  gifs: { query: string; gifs: SbGif[] | null; error?: string | null } | null;
  /** Who reacted, for one emoji on one message (users null while loading). */
  reactors: { channelId: string; messageId: string; emoji: string; users: SbUser[] | null; error?: string | null } | null;
  /** Server settings lists, by server id (list null while loading). */
  bans: Record<string, { list: SbBanEntry[] | null; error?: string | null }>;
  invites: Record<string, { list: SbInviteEntry[] | null; error?: string | null }>;
  sessions: { list: SbSession[] | null; error?: string | null } | null;
  /** Your status, custom status, server order and folders (null: not known yet). */
  settings: SbSettings | null;
  /** Your sign-in details (Settings › Account); null until asked for. */
  account: { data: SbAccount | null; error?: string | null } | null;
  /** Setting up two-factor authentication: the code to scan. */
  mfaSetup: { secret: string; qr?: string | null } | null;
  /** Shown once after they were made. */
  backupCodes: string[] | null;
  /** Bytes kept on this device (null: not asked). */
  cacheBytes: number | null;
  /** Counts finished (or refused) changes, by what they were, so a form knows when to stop waiting. */
  done: Record<string, number>;
  failed: Record<string, { n: number; message: string }>;
}

export interface SbMentionList {
  /** null while the first page loads. */
  messages: SbMsg[] | null;
  /** Nothing older to load. */
  done: boolean;
  /** An older page is loading. */
  more: boolean;
  error?: string | null;
}

/** Mentions per page (what the backend asks the instance for). */
export const MENTION_PAGE = 25;

export const sbInitial: SbState = {
  conn: 'disconnected',
  signedIn: false,
  cached: false,
  pings: {},
  busy: false,
  loginError: '',
  loginSteps: [],
  mfa: false,
  instance: '',
  me: null,
  guilds: [],
  dms: [],
  view: HOME,
  active: null,
  lastIn: {},
  chans: {},
  images: {},
  notices: [],
  members: {},
  lists: {},
  roleCounts: {},
  presence: {},
  voice: {},
  call: null,
  ring: null,
  speaking: {},
  mic: { muted: false, deafened: false },
  voiceDevices: null,
  activity: {},
  users: {},
  profile: null,
  invite: null,
  relationships: {},
  typing: {},
  goGuild: null,
  pins: null,
  search: null,
  mentionList: null,
  hidden: false,
  notify: {},
  mutedDms: [],
  notes: {},
  gifs: null,
  discover: null,
  reactors: null,
  bans: {},
  invites: {},
  sessions: null,
  settings: null,
  account: null,
  mfaSetup: null,
  backupCodes: null,
  cacheBytes: null,
  done: {},
  failed: {},
};

export type SbAction =
  | { t: 'event'; ev: BackendEvent }
  /** Open (channel id) or close (null) the pinned-messages panel. */
  | { t: 'pins'; channel: string | null }
  /** Search a server (offset pages by 25); null query closes the panel. */
  | { t: 'search'; guild: string; query: string | null; offset?: number; filters?: SearchFilters }
  /** Load the inbox's mentions (`before` null: the first page); `close` forgets them. */
  | { t: 'mentions'; before?: string | null; close?: boolean }
  /** Open a channel at a message; `fetch`: its page is being loaded. */
  | { t: 'openAt'; channel: string; id: string; fetch: boolean }
  /** The jump target has been scrolled to. */
  | { t: 'jumpDone'; channel: string }
  | { t: 'signin' }
  | { t: 'mfaSent' }
  | { t: 'loginError'; message: string }
  | { t: 'signout' }
  /** Your microphone and hearing, in calls. */
  | { t: 'mic'; muted: boolean; deafened: boolean }
  /** You asked to join a voice channel: shown at once. */
  /** Stop ringing: declined, or nobody answered (`missed`). */
  | { t: 'ringStop'; missed?: boolean }
  | { t: 'joining'; guildId: string | null; channelId: string }
  /** `stay`: phones show the channel list first instead of reopening the last channel. */
  | { t: 'view'; id: string; stay?: boolean }
  /** Phones: back from a channel to the list (nothing is open). */
  | { t: 'close' }
  /** Whether the Spacebar screens are showing (messages in the open channel count as unread otherwise). */
  | { t: 'visible'; on: boolean }
  /** Remove a message that failed to send. */
  | { t: 'discard'; key: string }
  | { t: 'open'; id: string }
  | { t: 'loading'; id: string }
  | { t: 'outgoing'; channel: string; msg: SbMsg }
  | { t: 'failed'; key: string }
  | { t: 'notice'; code: string; message: string }
  | { t: 'dismiss'; id: number }
  | { t: 'closing'; id: number }
  | { t: 'profile'; userId: string; guildId?: string }
  | { t: 'closeProfile' }
  | { t: 'invite'; channelId: string }
  | { t: 'closeInvite' }
  | { t: 'friends' }
  | { t: 'typingTick'; now: number }
  /** Muted conversations (kept by the host). */
  | { t: 'mutedDms'; ids: string[] }
  /** The GIF picker asked for this (null: closed). */
  | { t: 'gifs'; query: string | null }
  | { t: 'discover'; more?: boolean; close?: boolean }
  | { t: 'reactors'; at: { channelId: string; messageId: string; emoji: string } | null }
  | { t: 'loadList'; what: 'bans' | 'invites' | 'sessions'; guild?: string }
  /** The account page closed: forget what it showed (addresses, setup codes). */
  | { t: 'accountDone' }
  | { t: 'mfaDone' }
  | { t: 'replace'; state: SbState };

/** Error codes that belong on the sign-in page while not signed in. */
const LOGIN_CODES = [
  'sb_auth',
  'sb_tls',
  'sb_network',
  'sb_instance',
  'sb_invalid_input',
  'sb_captcha',
  'sb_rate_limited',
  'sb_remote',
  'sb_protocol',
  'sb_no_saved',
  'sb_keychain',
  'backend',
];

/** Errors the form that caused them shows (not a notice behind it). */
const FORM_CODES = ['sb_profile_edit', 'sb_account'];

export function isSbEvent(ev: BackendEvent): boolean {
  return ev.type.startsWith('sb_') || (ev.type === 'error' && ev.code.startsWith('sb_'));
}

/** Snowflake order without losing precision (ids exceed 2^53). */
export function idCmp(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

function msgCmp(a: SbMsg, b: SbMsg): number {
  // Messages still sending go last, in the order they were written.
  if (!a.id || !b.id) return a.id ? -1 : b.id ? 1 : a.ts - b.ts;
  return idCmp(a.id, b.id);
}

/** A voice channel. */
export const VOICE = 2;
export const chanText = (k: number) => k === 0 || k === 5;
/** 10 announcement thread, 11 public thread, 12 private thread. */
export const isThread = (k: number) => k === 10 || k === 11 || k === 12;
export const isDm = (k: number) => k === 1 || k === 3;

function chan(s: SbState, id: string): SbChan {
  return s.chans[id] ?? emptyChan();
}

const emptyChan = (): SbChan => ({ messages: [], loaded: false, loading: false, complete: false, unread: 0 });

/** You're reading a channel now: its counts clear, and the "New" divider marks where you left off. */
function readNow(c: SbChan): SbChan {
  if (!c.unread && !c.mentions) return { ...c, newAfter: null };
  let after = c.lastRead ?? null;
  if (!after) {
    // No read state: the divider goes before the first message counted as new.
    const i = c.messages.findIndex((m) => m.counted);
    after = i > 0 ? c.messages[i - 1].id ?? null : null;
  }
  return { ...c, unread: 0, mentions: 0, newAfter: after };
}

/** When a message (or anything with an id) was made. */
const idTime = (id: string) => Math.floor(Number(id) / 4194304) + 1420070400000;

/**
 * Mark (in `chans`) the channels whose newest message you haven't read. The instance only keeps a
 * read state for channels you opened, wrote in or were named in. A server's other text channels
 * count as unread when something was written since you joined, and so do its threads until they are
 * archived; DMs without one don't.
 */
function markBehind(chans: Record<string, SbChan>, pings: Record<string, number>, list: SbChannel[], joined?: string | null) {
  const since = joined ? Date.parse(joined) : NaN;
  for (const ch of list) {
    const last = ch.last_message_id;
    if (!last) continue;
    const c = chans[ch.id] ?? emptyChan();
    const known = !!c.lastRead || ch.id in pings;
    const behind = known ? !c.lastRead || idCmp(last, c.lastRead) > 0 : (chanText(ch.kind) || (isThread(ch.kind) && !ch.archived)) && idTime(last) > since;
    if (behind) chans[ch.id] = { ...c, unread: Math.max(c.unread, 1), mentions: Math.max(c.mentions ?? 0, pings[ch.id] ?? 0) };
  }
}

const newer = (a: string | null | undefined, b: string | null | undefined) => (!a ? b ?? null : !b ? a : idCmp(a, b) >= 0 ? a : b);

function withChan(s: SbState, id: string, f: (c: SbChan) => SbChan): SbState {
  return { ...s, chans: { ...s.chans, [id]: f(chan(s, id)) } };
}

function fromWire(m: import('./xmpp').SbMessage): SbMsg {
  return {
    key: m.id,
    id: m.id,
    author: m.author,
    own: m.own,
    content: m.content,
    ts: m.timestamp,
    edited: m.edited,
    attachments: m.attachments,
    status: 'sent',
    kind: m.kind ?? 0,
    embeds: m.embeds ?? [],
    stickers: m.stickers ?? [],
    reply: m.reply ?? null,
    forwarded: !!m.forwarded,
    poll: m.poll ?? null,
    reactions: m.reactions ?? [],
    thread: m.thread ?? null,
    pinned: !!m.pinned,
    ...(m.mention_everyone != null ? { everyone: m.mention_everyone } : {}),
    ...(m.mention_roles ? { roles: m.mention_roles } : {}),
  };
}

/**
 * People to suggest after "@" in the composer: this channel's people (DM recipients, or the
 * guild's known members and recent authors), best matches first. `q` is what follows the "@".
 */
export function mentionCandidates(s: SbState, channelId: string, q: string, recent: SbUser[] = [], limit = 6): SbUser[] {
  const query = q.toLowerCase();
  const seen = new Map<string, SbUser>();
  const add = (u: SbUser | null | undefined) => {
    if (u && !seen.has(u.id)) seen.set(u.id, u);
  };
  const dm = s.dms.find((d) => d.id === channelId);
  const g = dm ? undefined : s.guilds.find((x) => x.channels?.some((c) => c.id === channelId));
  if (dm) dm.recipients.forEach(add);
  for (let i = recent.length - 1; i >= 0; i--) add(recent[i]);
  if (g) {
    for (const m of Object.values(s.members[g.id] ?? {})) add(m.user);
    for (const e of s.lists[g.id]?.entries ?? []) add(e.member.user);
  }
  // You too (pinging yourself works), after everyone else.
  if (s.me && seen.has(s.me.id)) seen.delete(s.me.id);
  add(s.me);
  const scored: { u: SbUser; score: number }[] = [];
  for (const u of seen.values()) {
    const nick = g ? s.members[g.id]?.[u.id]?.nick : null;
    const names = [u.username, u.display_name, nick].filter((n): n is string => !!n).map((n) => n.toLowerCase());
    const score = names.some((n) => n.startsWith(query)) ? 0 : names.some((n) => n.includes(query)) ? 1 : -1;
    if (score >= 0) scored.push({ u, score });
  }
  // Stable: recent authors first within each score.
  return scored.sort((a, b) => a.score - b.score).slice(0, limit).map((x) => x.u);
}

/** Turn the "@name" mentions picked from suggestions into `<@id>` on send. */
export function applyMentions(body: string, picked: Record<string, string>): string {
  let out = body;
  for (const [name, id] of Object.entries(picked)) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`(^|\\s)@${esc}(?=$|\\s|[.,!?:;)])`, 'g'), `$1<@${id}>`);
  }
  return out;
}

/**
 * "@name" typed out in full without picking a suggestion: a mention when exactly one of this
 * channel's people has that username (any case), as Discord does. Picked ones still win.
 */
export function typedMentions(s: SbState, channelId: string, body: string, recent: SbUser[] = []): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /(^|\s)@([A-Za-z0-9_.]{2,32})(?=$|\s|[,!?:;)])/g;
  for (let x = re.exec(body); x; x = re.exec(body)) {
    const name = x[2].replace(/\.+$/, '');
    if (!name || name === 'everyone' || name === 'here' || out[name]) continue;
    const low = name.toLowerCase();
    const hits = mentionCandidates(s, channelId, low, recent, 50).filter((u) => u.username.toLowerCase() === low);
    if (hits.length === 1) out[name] = hits[0].id;
  }
  return out;
}

/** Back to the wire shape (the design preview echoes its own changes as events). */
export function toWire(m: SbMsg, channelId: string): import('./xmpp').SbMessage {
  return {
    id: m.id ?? m.key,
    channel_id: channelId,
    author: m.author,
    content: m.content,
    timestamp: m.ts,
    edited: m.edited,
    attachments: m.attachments,
    own: m.own,
    kind: m.kind,
    embeds: m.embeds,
    stickers: m.stickers,
    reply: m.reply,
    forwarded: m.forwarded,
    poll: m.poll,
    reactions: m.reactions,
    thread: m.thread,
    pinned: m.pinned,
  };
}

/** Same emoji: custom ones by id, unicode ones by the character(s). */
const sameEmoji = (r: SbReaction, emoji: string, id?: string | null) => (id ? r.emoji_id === id : !r.emoji_id && r.emoji === emoji);

/** Apply one reaction add/remove to a message's reaction list. */
export function applyReaction(list: SbReaction[], emoji: string, id: string | null | undefined, add: boolean, me: boolean): SbReaction[] {
  const i = list.findIndex((r) => sameEmoji(r, emoji, id));
  if (add) {
    if (i < 0) return [...list, { emoji, emoji_id: id ?? null, count: 1, me }];
    const r = list[i];
    if (me && r.me) return list;
    const out = list.slice();
    out[i] = { ...r, count: r.count + 1, me: r.me || me };
    return out;
  }
  if (i < 0) return list;
  const r = list[i];
  if (me && !r.me) return list;
  const count = r.count - 1;
  if (count <= 0) return list.filter((_, j) => j !== i);
  const out = list.slice();
  out[i] = { ...r, count, me: me ? false : r.me };
  return out;
}

function patchMsg(s: SbState, channelId: string, id: string, f: (m: SbMsg) => SbMsg): SbState {
  const c = s.chans[channelId];
  if (!c || !c.messages.some((m) => m.id === id)) return s;
  return withChan(s, channelId, (c) => ({ ...c, messages: c.messages.map((m) => (m.id === id ? f(m) : m)) }));
}

function switchGuild(s: SbState, id: string): SbState {
  return landOn({ ...s, view: id, goGuild: null }, s.lastIn[id] ?? null);
}

/** Make `id` the open channel; it is being read, so its counts clear (unless the screens are hidden). */
function without<T>(o: Record<string, T>, key: string): Record<string, T> {
  const n = { ...o };
  delete n[key];
  return n;
}

function landOn(s: SbState, id: string | null): SbState {
  const n = { ...s, active: id };
  return id && !s.hidden && s.chans[id] ? withChan(n, id, readNow) : n;
}

function withUsers(s: SbState, list: (SbUser | null | undefined)[]): SbState {
  let users: Record<string, SbUser> | null = null;
  for (const u of list) {
    if (!u) continue;
    const old = (users ?? s.users)[u.id];
    if (old && old.username === u.username && old.display_name === u.display_name && old.avatar === u.avatar && (old.bot || !u.bot)) continue;
    users = users ?? { ...s.users };
    // Some payloads leave the bot flag out; an account doesn't stop being a bot.
    users[u.id] = old?.bot && !u.bot ? { ...u, bot: true } : u;
  }
  return users ? { ...s, users } : s;
}

function msgUsers(m: import('./xmpp').SbMessage): (SbUser | null | undefined)[] {
  return [m.author, ...(m.mentions ?? []), m.reply?.author];
}

/** Someone joined (`who`) or left: the server's count, and the list when it is loaded. */
function counted(s: SbState, guildId: string, by: 1 | -1, who?: SbMember): SbState {
  const list = s.lists[guildId];
  const known = !!who && !!list?.entries.some((e) => e.member.user.id === who.user.id);
  if (known) return s;
  const add: SbListEntry[] = who ? [{ group: 'joined', member: who, status: s.presence[who.user.id] ?? 'offline' }] : [];
  return {
    ...s,
    lists: list ? { ...s.lists, [guildId]: { ...list, memberCount: Math.max(0, list.memberCount + by), entries: [...list.entries, ...add] } } : s.lists,
    guilds: s.guilds.map((g) => (g.id === guildId && g.member_count != null ? { ...g, member_count: Math.max(0, g.member_count + by) } : g)),
  };
}

function putMember(s: SbState, m: SbMember): SbState {
  const g = s.members[m.guild_id] ?? {};
  return withUsers({ ...s, members: { ...s.members, [m.guild_id]: { ...g, [m.user.id]: m } } }, [m.user]);
}

/** Many at once: each list is copied one time, not once per person. */
function putMembers(s: SbState, list: SbMember[]): SbState {
  if (!list.length) return s;
  const members = { ...s.members };
  const own = new Set<string>();
  for (const m of list) {
    if (!own.has(m.guild_id)) {
      own.add(m.guild_id);
      members[m.guild_id] = { ...members[m.guild_id] };
    }
    members[m.guild_id][m.user.id] = m;
  }
  return withUsers({ ...s, members }, list.map((m) => m.user));
}

function merge(list: SbMsg[], add: SbMsg[]): SbMsg[] {
  const byId = new Map<string, SbMsg>();
  const rest: SbMsg[] = [];
  for (const m of [...list, ...add]) {
    // Same message again: it keeps its key, so its row isn't rebuilt (which would replay its entrance).
    if (m.id) byId.set(m.id, { ...m, key: byId.get(m.id)?.key ?? m.key });
    else rest.push(m);
  }
  return [...byId.values(), ...rest].sort(msgCmp);
}

/**
 * The message being sent that this one confirms. The answer to a send names it; the live
 * copy usually arrives first and doesn't, so it's matched by what it says. With two alike on
 * their way there's no telling which: those wait for their answers.
 */
function sentAs(list: SbMsg[], m: SbMsg, clientId: string | null | undefined): SbMsg | undefined {
  if (clientId) return list.find((x) => !x.id && x.key === clientId);
  if (!m.own || list.some((x) => x.id === m.id)) return undefined;
  const like = list.filter(
    (x) => !x.id && x.status === 'pending' && x.content.trim() === m.content.trim() && (x.reply?.id ?? null) === (m.reply?.id ?? null) && x.attachments.length === m.attachments.length
  );
  return like.length === 1 ? like[0] : undefined;
}

function addNotice(s: SbState, code: string, message: string): SbState {
  return { ...s, notices: [...s.notices.slice(-2), { id: nextSeq(), code, message }] };
}

function sortChannels(c: SbChannel[]): SbChannel[] {
  return c.slice().sort((a, b) => a.position - b.position || idCmp(a.id, b.id));
}

function upsertChannel(s: SbState, c: SbChannel): SbState {
  if (c.guild_id) {
    return {
      ...s,
      guilds: s.guilds.map((g) =>
        g.id === c.guild_id ? { ...g, channels: sortChannels([...(g.channels ?? []).filter((x) => x.id !== c.id), c]) } : g
      ),
    };
  }
  const i = s.dms.findIndex((d) => d.id === c.id);
  const dms = s.dms.slice();
  if (i >= 0) dms[i] = c;
  else dms.unshift(c);
  return { ...s, dms };
}

function onEvent(s: SbState, ev: SbEvent | Extract<BackendEvent, { type: 'error' }>): SbState {
  switch (ev.type) {
    case 'sb_progress':
      return { ...s, loginSteps: [...s.loginSteps.slice(-19), ev.step] };
    case 'sb_state': {
      const n: SbState = { ...s, conn: ev.state, instance: ev.instance ?? s.instance };
      if (ev.state === 'online') return { ...n, signedIn: true, busy: false, mfa: false, loginError: '', me: ev.user ?? s.me };
      // The session is gone (failed sign-in, expired token, or closed).
      if (ev.state === 'disconnected') return { ...n, busy: false, mfa: false, signedIn: false, voice: {}, call: null, speaking: {} };
      return n;
    }
    case 'sb_mfa_required':
      return { ...s, mfa: true, busy: false };
    case 'sb_token_saved':
      return s;
    case 'sb_ready': {
      const view = s.view === HOME || ev.guilds.some((g) => g.id === s.view) ? s.view : HOME;
      const relationships: Record<string, SbRelationship> = {};
      for (const r of ev.relationships ?? []) relationships[r.id] = r;
      // After a reconnect, messages sent while the gateway was down are missing:
      // channels fetch their newest page again the next time they show.
      const chans: Record<string, SbChan> = {};
      for (const [id, old] of Object.entries(s.chans)) {
        // Counts from an old copy say nothing: the read states below do.
        const c = s.cached ? { ...old, unread: 0, mentions: 0 } : old;
        chans[id] = c.loaded ? { ...c, loaded: false, loading: false } : c;
      }
      // Read state from the instance: where you left off in each channel, here or on another device.
      const pings: Record<string, number> = {};
      for (const r of ev.read_states ?? []) {
        const c = chans[r.channel_id] ?? emptyChan();
        chans[r.channel_id] = { ...c, lastRead: newer(c.lastRead, r.last_read) };
        pings[r.channel_id] = r.mentions;
      }
      for (const g of ev.guilds) {
        const mine = (ev.members ?? []).find((m) => m.guild_id === g.id && m.user.id === ev.user.id) ?? s.members[g.id]?.[ev.user.id];
        markBehind(chans, pings, g.channels ?? [], mine?.joined_at);
      }
      markBehind(chans, pings, ev.dms);
      const notify: Record<string, SbNotify> = {};
      for (const x of ev.notify ?? []) notify[x.guild_id] = x;
      // Shown from the last session's copy: the app opens signed in while it still connects.
      const early = ev.cached ? { signedIn: true, busy: false, loginError: '' } : {};
      let n: SbState = { ...s, ...early, cached: !!ev.cached, me: ev.user, guilds: ev.guilds, dms: ev.dms, view, lists: {}, voice: {}, relationships, chans, pings, notify };
      n = putMembers(n, ev.members ?? []);
      return withUsers(n, [ev.user, ...ev.dms.flatMap((d) => d.recipients), ...(ev.relationships ?? []).map((r) => r.user)]);
    }
    case 'sb_settings': {
      const n: SbState = { ...s, settings: ev.settings };
      if (!s.me) return n;
      const activity = { ...s.activity };
      const text = customLabel(ev.settings.custom);
      if (text) activity[s.me.id] = text;
      else delete activity[s.me.id];
      return { ...n, presence: { ...s.presence, [s.me.id]: ev.settings.status === 'invisible' ? 'offline' : ev.settings.status }, activity };
    }
    case 'sb_account':
      return { ...s, account: { data: ev.account ?? s.account?.data ?? null, error: ev.error } };
    case 'sb_mfa_setup':
      return { ...s, mfaSetup: { secret: ev.secret, qr: ev.qr } };
    case 'sb_backup_codes':
      return { ...s, backupCodes: ev.codes, mfaSetup: null };
    case 'sb_cache':
      return { ...s, cacheBytes: ev.bytes };
    case 'sb_relationship': {
      const r = ev.relationship;
      const old = s.relationships[r.id];
      const merged: SbRelationship = { ...r, user: r.user ?? old?.user ?? null };
      return withUsers({ ...s, relationships: { ...s.relationships, [r.id]: merged } }, [r.user]);
    }
    case 'sb_relationship_removed': {
      if (!s.relationships[ev.user_id]) return s;
      const relationships = { ...s.relationships };
      delete relationships[ev.user_id];
      return { ...s, relationships };
    }
    case 'sb_reaction':
      return patchMsg(s, ev.channel_id, ev.message_id, (m) => ({
        ...m,
        reactions: applyReaction(m.reactions ?? [], ev.emoji, ev.emoji_id, ev.add, ev.me),
      }));
    case 'sb_reactions_cleared':
      return patchMsg(s, ev.channel_id, ev.message_id, (m) => ({
        ...m,
        reactions: ev.emoji ? (m.reactions ?? []).filter((r) => r.emoji !== ev.emoji) : [],
      }));
    case 'sb_typing': {
      const here = { ...(s.typing[ev.channel_id] ?? {}), [ev.user_id]: Date.now() + 10000 };
      return withUsers({ ...s, typing: { ...s.typing, [ev.channel_id]: here } }, [ev.user]);
    }
    case 'sb_poll_vote':
      return patchMsg(s, ev.channel_id, ev.message_id, (m) =>
        m.poll
          ? {
              ...m,
              poll: {
                ...m.poll,
                answers: m.poll.answers.map((a) =>
                  a.id !== ev.answer_id ? a : { ...a, count: Math.max(0, a.count + (ev.add ? 1 : -1)), me: ev.me ? ev.add : a.me }
                ),
              },
            }
          : m
      );
    case 'sb_guild_joined':
      return s.guilds.some((g) => g.id === ev.guild_id) ? switchGuild(s, ev.guild_id) : { ...s, goGuild: ev.guild_id };
    case 'sb_thread_opened': {
      const g = s.guilds.find((x) => x.channels?.some((c) => c.id === ev.channel_id));
      const view = g ? g.id : s.view;
      const n = withChan(s, ev.channel_id, readNow);
      return { ...n, view, active: ev.channel_id, lastIn: { ...s.lastIn, [view]: ev.channel_id } };
    }
    case 'sb_guild': {
      const i = s.guilds.findIndex((g) => g.id === ev.guild.id);
      const guilds = s.guilds.slice();
      if (i >= 0) {
        const old = guilds[i];
        guilds[i] = { ...ev.guild, member_count: old.member_count ?? ev.guild.member_count, channels: ev.guild.channels ?? old.channels, roles: ev.guild.roles ?? old.roles, emojis: ev.guild.emojis ?? old.emojis };
      } else guilds.push(ev.guild);
      // Channels that weren't in READY (listed on their own, or the server was away): what is unread there?
      const had = new Set((i >= 0 ? s.guilds[i].channels ?? [] : []).map((c) => c.id));
      const late = (ev.guild.channels ?? []).filter((c) => !had.has(c.id));
      const chans = { ...s.chans };
      if (late.length) markBehind(chans, s.pings, late, s.me ? s.members[ev.guild.id]?.[s.me.id]?.joined_at : null);
      const n: SbState = { ...s, guilds, chans };
      return s.goGuild === ev.guild.id ? switchGuild(n, ev.guild.id) : n;
    }
    case 'sb_member': {
      const n = putMember(s, ev.member);
      return ev.joined ? counted(n, ev.member.guild_id, 1, ev.member) : n;
    }
    case 'sb_role_counts': {
      const list = s.lists[ev.guild_id];
      return {
        ...s,
        roleCounts: { ...s.roleCounts, [ev.guild_id]: ev.counts },
        lists: list ? { ...s.lists, [ev.guild_id]: { ...list, memberCount: ev.total } } : s.lists,
        guilds: s.guilds.map((g) => (g.id === ev.guild_id ? { ...g, member_count: ev.total } : g)),
      };
    }
    case 'sb_notify':
      return { ...s, notify: { ...s.notify, [ev.settings.guild_id]: ev.settings } };
    case 'sb_done':
      return { ...s, done: { ...s.done, [ev.op]: (s.done[ev.op] ?? 0) + 1 } };
    case 'sb_note':
      return { ...s, notes: { ...s.notes, [ev.user_id]: ev.note } };
    case 'sb_emojis':
      return { ...s, guilds: s.guilds.map((g) => (g.id === ev.guild_id ? { ...g, emojis: ev.emojis } : g)) };
    case 'sb_discover': {
      const d = s.discover;
      if (!d) return s;
      const old = ev.offset ? d.guilds ?? [] : [];
      return { ...s, discover: { guilds: [...old, ...ev.guilds.filter((g) => !old.some((x) => x.id === g.id))], more: ev.error && ev.offset ? d.more : ev.more, loading: false, error: ev.error } };
    }
    case 'sb_gifs':
      return s.gifs && s.gifs.query === ev.query ? { ...s, gifs: { query: ev.query, gifs: ev.gifs, error: ev.error } } : s;
    case 'sb_reactors':
      return s.reactors && s.reactors.messageId === ev.message_id && s.reactors.emoji === ev.emoji
        ? withUsers({ ...s, reactors: { ...s.reactors, users: ev.users, error: ev.error } }, ev.users)
        : s;
    case 'sb_bans':
      return { ...s, bans: { ...s.bans, [ev.guild_id]: { list: ev.bans, error: ev.error } } };
    case 'sb_invites':
      return { ...s, invites: { ...s.invites, [ev.guild_id]: { list: ev.invites, error: ev.error } } };
    case 'sb_sessions':
      return { ...s, sessions: { list: ev.sessions, error: ev.error } };
    case 'sb_member_list': {
      let n: SbState = {
        ...s,
        lists: {
          ...s.lists,
          [ev.guild_id]: mergeList(s.lists[ev.guild_id], ev),
        },
        // Counted just now; what servers come with is a tally that drifts.
        guilds: s.guilds.map((g) => (g.id === ev.guild_id && g.member_count !== ev.member_count ? { ...g, member_count: ev.member_count } : g)),
      };
      const presence = { ...n.presence };
      const activity = { ...n.activity };
      n = putMembers(n, ev.entries.map((e) => e.member));
      for (const e of ev.entries) {
        presence[e.member.user.id] = e.status;
        if (e.activity) activity[e.member.user.id] = e.activity;
        else delete activity[e.member.user.id];
      }
      return { ...n, presence, activity };
    }
    case 'sb_voice_states': {
      const voice: Record<string, SbVoiceState> = {};
      for (const v of ev.states) if (v.channel_id) voice[v.user_id] = v;
      return { ...s, voice };
    }
    case 'sb_voice_state': {
      const v = ev.state;
      const voice = { ...s.voice };
      if (v.channel_id) voice[v.user_id] = v;
      else delete voice[v.user_id];
      // Gone from your call: no longer speaking in it.
      const gone = s.speaking[v.user_id] && v.channel_id !== s.call?.channelId;
      const other = v.user_id !== s.me?.id;
      const n: SbState = { ...s, voice, ...(gone ? { speaking: without(s.speaking, v.user_id) } : {}) };
      if (other && v.channel_id && n.call?.channelId === v.channel_id) n.call = { ...n.call, met: true };
      return ringing(n, v, s.voice[v.user_id]?.channel_id ?? null);
    }
    case 'sb_voice': {
      if (ev.state === 'idle' || !ev.channel_id) {
        const n: SbState = { ...s, call: null, speaking: {} };
        return ev.error ? addNotice(n, 'sb_voice', ev.error) : n;
      }
      const same = s.call?.channelId === ev.channel_id;
      return {
        ...s,
        call: { state: ev.state, guildId: ev.guild_id ?? null, channelId: ev.channel_id, trouble: same ? s.call!.trouble : null, met: (same && s.call!.met) || othersIn(s, ev.channel_id), since: (same && s.call!.since) || (ev.state === 'connected' ? Date.now() : undefined) },
        speaking: ev.state === 'connected' ? s.speaking : {},
      };
    }
    case 'sb_speaking':
      if (!!s.speaking[ev.user_id] === ev.on || (ev.on && !s.call)) return s;
      return { ...s, speaking: ev.on ? { ...s.speaking, [ev.user_id]: true } : without(s.speaking, ev.user_id) };
    case 'sb_voice_trouble':
      // Not allowed to use the microphone: it is off, whatever the button said.
      return s.call ? { ...s, call: { ...s.call, trouble: ev.what }, mic: ev.what === 'denied' ? { ...s.mic, muted: true } : s.mic } : s;
    case 'sb_voice_devices':
      return { ...s, voiceDevices: { inputs: ev.inputs, outputs: ev.outputs } };
    case 'sb_presence':
    {
      const activity = { ...s.activity };
      if (ev.activity && ev.status !== 'offline') activity[ev.user_id] = ev.activity;
      else delete activity[ev.user_id];
      return { ...s, presence: { ...s.presence, [ev.user_id]: ev.status }, activity };
    }
    case 'sb_role':
    case 'sb_role_removed': {
      const guilds = s.guilds.map((g) => {
        if (g.id !== ev.guild_id) return g;
        const rid = ev.type === 'sb_role' ? ev.role.id : ev.role_id;
        const rest = (g.roles ?? []).filter((r) => r.id !== rid);
        const roles = ev.type === 'sb_role' ? [...rest, ev.role] : rest;
        return { ...g, roles: roles.sort((a, b) => b.position - a.position) };
      });
      return { ...s, guilds };
    }
    case 'sb_profile': {
      // Also asked for to learn a name (a server's owner).
      if (!s.profile || s.profile.userId !== ev.user_id) return withUsers(s, [ev.user]);
      const { type: _t, ...data } = ev;
      return withUsers({ ...s, profile: { ...s.profile, data } }, [ev.user]);
    }
    case 'sb_invite':
      return s.invite && s.invite.channelId === ev.channel_id
        ? { ...s, invite: { channelId: ev.channel_id, code: ev.code, expiresAt: ev.expires_at } }
        : s;
    case 'sb_dm_opened': {
      const n = withUsers(upsertChannel(s, ev.channel), ev.channel.recipients);
      return { ...withChan(n, ev.channel.id, readNow), view: HOME, active: ev.channel.id, profile: null, lastIn: { ...s.lastIn, [HOME]: ev.channel.id } };
    }
    case 'sb_guild_removed': {
      const gone = s.guilds.find((g) => g.id === ev.guild_id);
      const lost = new Set((gone?.channels ?? []).map((c) => c.id));
      const lastIn = { ...s.lastIn };
      delete lastIn[ev.guild_id];
      const chans = { ...s.chans };
      for (const id of lost) delete chans[id];
      const left = s.view === ev.guild_id;
      return {
        ...s,
        guilds: s.guilds.filter((g) => g.id !== ev.guild_id),
        view: left ? HOME : s.view,
        active: left ? s.lastIn[HOME] ?? null : s.active && lost.has(s.active) ? null : s.active,
        lastIn,
        chans,
      };
    }
    case 'sb_channel':
      return upsertChannel(s, ev.channel);
    case 'sb_channel_removed': {
      const n: SbState = {
        ...s,
        dms: s.dms.filter((d) => d.id !== ev.channel_id),
        guilds: s.guilds.map((g) => (g.channels ? { ...g, channels: g.channels.filter((c) => c.id !== ev.channel_id) } : g)),
      };
      const lastIn: Record<string, string> = {};
      for (const [k, v] of Object.entries(s.lastIn)) if (v !== ev.channel_id) lastIn[k] = v;
      const chans = { ...s.chans };
      delete chans[ev.channel_id];
      return { ...n, lastIn, chans, active: n.active === ev.channel_id ? null : n.active };
    }
    case 'sb_message': {
      const m = fromWire(ev.message);
      const ch = ev.message.channel_id;
      let typed = s;
      if (s.typing[ch]?.[m.author.id]) {
        const here = { ...s.typing[ch] };
        delete here[m.author.id];
        typed = { ...s, typing: { ...s.typing, [ch]: here } };
      }
      return withChan(withUsers(typed, msgUsers(ev.message)), ch, (c) => {
        const known = c.messages.some((x) => x.id === m.id);
        const mine = sentAs(c.messages, m, ev.client_id);
        const kept = mine ? c.messages.filter((x) => x !== mine) : c.messages;
        const fresh = !known && !m.own && (s.active !== ch || s.hidden);
        const ping = fresh && pingsMe(s, ev.message);
        const unread = c.unread + (fresh ? 1 : 0);
        const mentions = (c.mentions ?? 0) + (ping ? 1 : 0);
        const added = fresh ? { ...m, counted: true, ping } : mine ? { ...m, key: mine.key } : m;
        // Looking at older messages (a jump): the live one would sit after a gap. It shows on "Jump to present".
        const next = { ...c, messages: c.jumped && !ev.client_id && !mine ? kept : merge(kept, [added]), unread, mentions };
        // Channels you aren't reading only keep their newest messages.
        return s.active === ch ? next : trimChan(next);
      });
    }
    case 'sb_message_edited':
      return patchMsg(s, ev.channel_id, ev.id, (m) => ({ ...m, content: ev.content, edited: true }));
    case 'sb_message_updated': {
      // A change (edit, new thread, embeds…) to a message we have; never adds one.
      const w = ev.message;
      return patchMsg(withUsers(s, msgUsers(w)), w.channel_id, w.id, (old) => ({ ...fromWire(w), key: old.key, counted: old.counted, ping: old.ping }));
    }
    case 'sb_message_deleted': {
      const c = s.chans[ev.channel_id];
      const gone = c?.messages.find((m) => m.id === ev.id);
      if (!c || !gone) return s;
      // Deleted before it was read: take it back off the counts.
      const recent = c.messages.filter((m) => m.counted).slice(-c.unread);
      const unread = gone.counted && c.unread > 0 && recent.includes(gone);
      return withChan(s, ev.channel_id, (x) => ({
        ...x,
        messages: x.messages.filter((m) => m.id !== ev.id),
        unread: x.unread - (unread ? 1 : 0),
        mentions: Math.max(0, (x.mentions ?? 0) - (unread && gone.ping ? 1 : 0)),
      }));
    }
    case 'sb_history': {
      const n = withUsers(s, ev.messages.flatMap(msgUsers));
      const page = ev.messages.map(fromWire);
      if (ev.cached) {
        // Only where nothing shows yet; the instance's page is still being loaded.
        return withChan(n, ev.channel_id, (c) => (c.messages.some((m) => m.id) ? c : { ...c, messages: merge(c.messages, page), cached: true }));
      }
      return withChan(n, ev.channel_id, (was) => {
        // A newest page says what is there now: what it skips was deleted while we weren't looking.
        const c = !ev.before && !ev.around && !was.jumped ? { ...was, messages: withoutDeleted(was.messages, page, ev.complete) } : was;
        const done = { ...c, loaded: true, loading: false, error: null, cached: false };
        if (ev.around) {
          // A jump: show the page around the message on its own (the newest aren't loaded).
          const pending = c.messages.filter((m) => !m.id);
          return { ...done, messages: merge(pending, page), complete: false, jumped: true, jumpTo: ev.around };
        }
        if (!ev.before && c.jumped) {
          // Back to the present.
          return { ...done, jumped: false, jumpTo: null, complete: ev.complete, messages: merge(c.messages.filter((m) => !m.id), page) };
        }
        // An older page that no longer joins up (the channel was trimmed while it loaded): drop it,
        // or the messages between would be missing for good. "Load older" asks again from the new edge.
        if (ev.before && !c.messages.some((m) => m.id === ev.before)) return done;
        if (!ev.before && c.messages.length && page.length && !ev.complete) {
          const newestHave = c.messages.reduce((a, m) => (m.id && (!a || idCmp(m.id, a) > 0) ? m.id : a), '');
          const oldestGot = page[0].id ?? '';
          // Newest page after a reconnect that doesn't reach what we have: there's a gap, start again from here.
          if (newestHave && oldestGot && idCmp(oldestGot, newestHave) > 0) {
            return { ...done, complete: false, messages: merge(c.messages.filter((m) => !m.id), page) };
          }
        }
        return { ...done, complete: ev.before ? ev.complete : c.complete || ev.complete, messages: merge(c.messages, page) };
      });
    }
    case 'sb_ack': {
      const c = s.chans[ev.channel_id];
      if (!c) return withChan(s, ev.channel_id, (x) => ({ ...x, lastRead: ev.message_id }));
      const lastRead = newer(c.lastRead, ev.message_id);
      // Read up to there: what came after it (a page we hold, or the channel's own last message) is still unread.
      const place = s.dms.find((d) => d.id === ev.channel_id) ?? s.guilds.reduce<SbChannel | undefined>((a, g) => a ?? g.channels?.find((x) => x.id === ev.channel_id), undefined);
      const newest = ackTarget(s, ev.channel_id, place);
      const caughtUp = !newest || idCmp(lastRead!, newest) >= 0;
      return withChan(s, ev.channel_id, (x) => ({ ...x, lastRead, ...(caughtUp ? { unread: 0, mentions: 0 } : {}) }));
    }
    case 'sb_pins':
      if (!s.pins || s.pins.channel !== ev.channel_id) return s;
      return withUsers({ ...s, pins: { ...s.pins, messages: ev.messages.map(fromWire), error: null } }, ev.messages.flatMap(msgUsers));
    case 'sb_pins_changed':
      return s.pins && s.pins.channel === ev.channel_id ? { ...s, pins: { ...s.pins, version: s.pins.version + 1 } } : s;
    case 'sb_user_updated': {
      const n = withUsers(s, [ev.user]);
      return s.me && s.me.id === ev.user.id ? { ...n, me: { ...s.me, ...ev.user } } : n;
    }
    case 'sb_member_removed': {
      const rest = { ...s.members[ev.guild_id] };
      delete rest[ev.user_id];
      const list = s.lists[ev.guild_id];
      const n: SbState = {
        ...s,
        members: { ...s.members, [ev.guild_id]: rest },
        lists: list ? { ...s.lists, [ev.guild_id]: { ...list, entries: list.entries.filter((e) => e.member.user.id !== ev.user_id) } } : s.lists,
      };
      return ev.left ? counted(n, ev.guild_id, -1) : n;
    }
    case 'sb_recipient': {
      const dms = s.dms.map((d) => {
        if (d.id !== ev.channel_id) return d;
        const others = d.recipients.filter((u) => u.id !== ev.user.id);
        return { ...d, recipients: ev.add ? [...others, ev.user] : others };
      });
      return withUsers({ ...s, dms }, [ev.user]);
    }
    case 'sb_avatar':
      // A message image that couldn't be loaded is kept as '' (shows "no preview").
      if (ev.data) return { ...s, images: { ...s.images, [ev.key]: ev.data } };
      // Same for custom emoji, so a missing one isn't asked for again and again.
      return (ev.key.startsWith('m:') || ev.key.startsWith('e:') || ev.key.startsWith('st:')) && s.images[ev.key] === undefined ? { ...s, images: { ...s.images, [ev.key]: '' } } : s;
    case 'sb_mentions': {
      const l = s.mentionList;
      if (!l) return s;
      if (ev.error) return { ...s, mentionList: ev.before ? { ...l, more: false } : { ...l, messages: [], done: true, error: ev.error } };
      const page = ev.messages.map((w) => ({ ...fromWire(w), key: `mention-${w.id}`, channel: w.channel_id }));
      const old = ev.before ? l.messages ?? [] : [];
      const seen = new Set(old.map((m) => m.id));
      const messages = [...old, ...page.filter((m) => !seen.has(m.id))];
      return withUsers({ ...s, mentionList: { messages, done: page.length < MENTION_PAGE, more: false, error: null } }, ev.messages.flatMap(msgUsers));
    }
    case 'sb_search': {
      const q = s.search;
      if (!q || q.guild !== ev.guild_id || q.query !== ev.query || q.offset !== ev.offset) return s;
      if (ev.error) return { ...s, search: { ...q, messages: [], error: ev.error } };
      // Results keep their channel (they come from all over the server).
      const hits = ev.messages.map((w) => ({ ...fromWire(w), key: `search-${w.id}`, channel: w.channel_id }));
      return withUsers({ ...s, search: { ...q, total: ev.total, messages: hits, error: null } }, ev.messages.flatMap(msgUsers));
    }
    case 'error': {
      let n = s;
      // (Not one that already has its id: it was posted.)
      if (ev.client_id && !Object.values(n.chans).some((c) => c.messages.some((m) => m.key === ev.client_id && m.id))) n = patch(n, ev.client_id, { status: 'failed' });
      if (ev.code === 'sb_history' && ev.room) {
        return withChan(n, ev.room, (c) => ({ ...c, loading: false, loaded: true, error: ev.message }));
      }
      if (ev.code === 'sb_mfa') return { ...n, loginError: ev.message, busy: false };
      // A form that waits for an answer shows the reason itself.
      n = { ...n, failed: { ...n.failed, [ev.code]: { n: (n.failed[ev.code]?.n ?? 0) + 1, message: ev.message } } };
      if (FORM_CODES.includes(ev.code)) return n;
      if (ev.code === 'sb_profile' && n.profile && !n.profile.data) return { ...n, profile: { ...n.profile, error: ev.message } };
      if (ev.code === 'sb_profile' && !n.profile) return n;
      if (ev.code === 'sb_invite' && n.invite) return { ...n, invite: { ...n.invite, error: ev.message } };
      if (ev.code === 'sb_pins' && n.pins && !n.pins.messages) return { ...n, pins: { ...n.pins, error: ev.message } };
      if ((!s.signedIn || s.conn !== 'online') && LOGIN_CODES.includes(ev.code)) return { ...n, loginError: ev.message, busy: false };
      return addNotice(n, ev.code, ev.message);
    }
  }
  return s;
}

function patch(s: SbState, key: string, p: Partial<SbMsg>): SbState {
  for (const [id, c] of Object.entries(s.chans)) {
    const i = c.messages.findIndex((m) => m.key === key);
    if (i >= 0) {
      const messages = c.messages.slice();
      messages[i] = { ...messages[i], ...p };
      return { ...s, chans: { ...s.chans, [id]: { ...c, messages } } };
    }
  }
  return s;
}

// ---- Memory: what is kept for places you aren't looking at ----

/** Messages kept for a channel that isn't open; older ones reload on scroll. */
export const KEEP_BACKGROUND = 50;
/** Message images (`m:` keys) kept before they're dropped on the next switch. */
export const KEEP_MEDIA = 24;

/** Keep only the newest messages of a channel that isn't on screen. */
export function trimChan(c: SbChan): SbChan {
  if (c.messages.length <= KEEP_BACKGROUND) return c;
  return { ...c, messages: c.messages.slice(-KEEP_BACKGROUND), complete: false };
}

/**
 * After the open channel or server changes: trim the channel you left, drop member
 * lists of other servers (asked for again when their panel opens) and, past a few,
 * the message images (asked for again when shown).
 */
function release(prev: SbState, s: SbState): SbState {
  let n = s;
  const left = prev.active;
  if (left && left !== s.active && n.chans[left]) {
    const t = trimChan(n.chans[left]);
    if (t !== n.chans[left]) n = { ...n, chans: { ...n.chans, [left]: t } };
  }
  if (prev.view !== s.view) {
    const keep = n.lists[s.view];
    if (Object.keys(n.lists).some((g) => g !== s.view)) n = { ...n, lists: keep ? { [s.view]: keep } : {} };
  }
  const media = Object.keys(n.images).filter((k) => k.startsWith('m:'));
  if (media.length > KEEP_MEDIA) {
    const images = { ...n.images };
    for (const k of media) delete images[k];
    n = { ...n, images };
  }
  return n;
}

export function sbReduce(s: SbState, a: SbAction): SbState {
  const n = reduceInner(s, a);
  return n !== s && (n.active !== s.active || n.view !== s.view) ? release(s, n) : n;
}

function reduceInner(s: SbState, a: SbAction): SbState {
  switch (a.t) {
    case 'event':
      return isSbEvent(a.ev) ? onEvent(s, a.ev as SbEvent) : s;
    case 'signin':
      return { ...s, busy: true, loginError: '', loginSteps: [], mfa: false };
    case 'mfaSent':
      return { ...s, busy: true, loginError: '' };
    case 'loginError':
      return { ...s, busy: false, loginError: a.message };
    case 'signout':
      return { ...sbInitial, mutedDms: s.mutedDms, mic: s.mic, voiceDevices: s.voiceDevices };
    case 'view': {
      const last = a.id === HOME ? s.lastIn[HOME] : s.lastIn[a.id];
      return landOn({ ...s, view: a.id }, a.stay ? null : last ?? null);
    }
    case 'mic':
      // The note about a silent microphone was about the one that is off now.
      return { ...s, mic: { muted: a.muted, deafened: a.deafened }, call: s.call && { ...s.call, trouble: s.call.trouble === 'no_speakers' ? s.call.trouble : null } };
    case 'joining':
      return { ...s, call: { state: 'joining', guildId: a.guildId, channelId: a.channelId, met: othersIn(s, a.channelId) }, speaking: {}, ring: s.ring?.channelId === a.channelId ? null : s.ring };
    case 'ringStop':
      return s.ring ? (a.missed ? missed(s) : { ...s, ring: null }) : s;
    case 'close':
      return s.active ? { ...s, active: null } : s;
    case 'open': {
      const n = withChan(s, a.id, readNow);
      return { ...n, active: a.id, lastIn: { ...s.lastIn, [s.view]: a.id } };
    }
    case 'loading':
      return withChan(s, a.id, (c) => ({ ...c, loading: true, loaded: true, error: null }));
    case 'outgoing':
      return withChan(s, a.channel, (c) => ({ ...c, messages: merge(c.messages, [a.msg]) }));
    case 'failed':
      return patch(s, a.key, { status: 'failed' });
    case 'search':
      if (a.query === null) return { ...s, search: null };
      return {
        ...s,
        // Opened, nothing asked yet: no results rather than "Searching…".
        search: { guild: a.guild, query: a.query, offset: a.offset ?? 0, total: 0, messages: null, error: null, ...(a.filters ? { filters: a.filters } : { idle: true }) },
      };
    case 'openAt': {
      const n = withChan(s, a.channel, (c) => ({ ...readNow(c), jumpTo: a.id, ...(a.fetch ? { loading: true, loaded: true, error: null } : {}) }));
      return { ...n, active: a.channel, lastIn: { ...s.lastIn, [s.view]: a.channel } };
    }
    case 'mentions':
      if (a.close) return s.mentionList ? { ...s, mentionList: null } : s;
      if (a.before && s.mentionList) return { ...s, mentionList: { ...s.mentionList, more: true, error: null } };
      return { ...s, mentionList: { messages: null, done: false, more: false, error: null } };
    case 'pins':
      return { ...s, pins: a.channel ? { channel: a.channel, messages: null, error: null, version: (s.pins?.version ?? 0) + 1 } : null };
    case 'jumpDone':
      return s.chans[a.channel]?.jumpTo ? withChan(s, a.channel, (c) => ({ ...c, jumpTo: null })) : s;
    case 'visible': {
      if (s.hidden === !a.on) return s;
      const n = { ...s, hidden: !a.on };
      // Coming back to the screens: the open channel is being read now.
      return a.on && s.active ? withChan(n, s.active, readNow) : n;
    }
    case 'discard': {
      let chans = s.chans;
      for (const [id, c] of Object.entries(s.chans)) {
        if (c.messages.some((m) => m.key === a.key)) chans = { ...chans, [id]: { ...c, messages: c.messages.filter((m) => m.key !== a.key) } };
      }
      return chans === s.chans ? s : { ...s, chans };
    }
    case 'notice':
      return addNotice(s, a.code, a.message);
    case 'dismiss':
      return { ...s, notices: s.notices.filter((n) => n.id !== a.id) };
    case 'closing':
      return { ...s, notices: s.notices.map((n) => (n.id === a.id ? { ...n, closing: true } : n)) };
    case 'profile':
      return { ...s, profile: { userId: a.userId, guildId: a.guildId } };
    case 'closeProfile':
      return { ...s, profile: null };
    case 'invite':
      return { ...s, invite: { channelId: a.channelId } };
    case 'closeInvite':
      return { ...s, invite: null };
    case 'mutedDms':
      return { ...s, mutedDms: a.ids };
    case 'discover':
      if (a.close) return s.discover ? { ...s, discover: null } : s;
      return { ...s, discover: a.more && s.discover ? { ...s.discover, loading: true, error: null } : { guilds: null, more: false, loading: true } };
    case 'gifs':
      return { ...s, gifs: a.query === null ? null : { query: a.query, gifs: null } };
    case 'reactors':
      return { ...s, reactors: a.at ? { ...a.at, users: null } : null };
    case 'loadList':
      if (a.what === 'sessions') return { ...s, sessions: { list: s.sessions?.list ?? null } };
      return a.guild ? { ...s, [a.what]: { ...s[a.what], [a.guild]: { list: null } } } : s;
    case 'friends': {
      const lastIn = { ...s.lastIn };
      delete lastIn[HOME];
      return { ...s, view: HOME, active: null, lastIn };
    }
    case 'typingTick': {
      let changed = false;
      const typing: SbState['typing'] = {};
      for (const [ch, who] of Object.entries(s.typing)) {
        const keep: Record<string, number> = {};
        for (const [u, until] of Object.entries(who)) {
          if (until > a.now) keep[u] = until;
          else changed = true;
        }
        if (Object.keys(keep).length) typing[ch] = keep;
        else changed = true;
      }
      return changed ? { ...s, typing } : s;
    }
    case 'accountDone':
      return { ...s, account: null, mfaSetup: null, backupCodes: null };
    case 'mfaDone':
      return { ...s, mfaSetup: null, backupCodes: null };
    case 'replace':
      return a.state;
  }
  return s;
}

/** Drop messages the newest page should have had but doesn't. */
export function withoutDeleted(have: SbMsg[], page: SbMsg[], complete: boolean): SbMsg[] {
  const got = new Set(page.map((m) => m.id));
  const from = complete ? null : page[0]?.id;
  const to = page[page.length - 1]?.id;
  if (!complete && !from) return have;
  // Newer than the page: arrived while it was loading.
  return have.filter((m) => !m.id || got.has(m.id) || (!!to && idCmp(m.id, to) > 0) || (!!from && idCmp(m.id, from) < 0));
}

// ---- Selectors (pure, unit tested) ----

/** "🍜 at lunch" */
export const customLabel = (c?: SbCustomStatus | null) => (c ? [c.emoji, c.text].filter(Boolean).join(' ') : '');

/** The server list as it shows: folders and loose servers, in your order. */
export type RailEntry = { kind: 'guild'; guild: SbGuild } | { kind: 'folder'; id: number; name: string; color: number | null; guilds: SbGuild[] };

export function railEntries(guilds: SbGuild[], folders: SbFolder[] | undefined): RailEntry[] {
  const left = new Map(guilds.map((g) => [g.id, g]));
  const out: RailEntry[] = [];
  for (const f of folders ?? []) {
    const own = f.guild_ids.flatMap((id) => {
      const g = left.get(id);
      left.delete(id);
      return g ? [g] : [];
    });
    if (!own.length) continue;
    if (f.id != null) out.push({ kind: 'folder', id: f.id, name: f.name ?? '', color: f.color ?? null, guilds: own });
    else for (const guild of own) out.push({ kind: 'guild', guild });
  }
  // Servers the list doesn't know (just joined) go first, where they're noticed.
  return [...[...left.values()].map((guild) => ({ kind: 'guild' as const, guild })), ...out];
}

/** The same, as the instance keeps it. */
export function toFolders(entries: RailEntry[]): SbFolder[] {
  return entries.flatMap((e): SbFolder[] =>
    e.kind === 'guild'
      ? [{ guild_ids: [e.guild.id] }]
      : e.guilds.length
        ? [{ id: e.id, ...(e.name ? { name: e.name } : {}), ...(e.color != null ? { color: e.color } : {}), guild_ids: e.guilds.map((g) => g.id) }]
        : []
  );
}

export function moved<T>(list: T[], from: number, to: number): T[] {
  const out = list.slice();
  const [x] = out.splice(from, 1);
  if (x !== undefined) out.splice(to, 0, x);
  return out;
}

/** Put a server in a folder (at its end), or take it out (`folder` null: it goes right after the folder). */
export function intoFolder(entries: RailEntry[], guild: SbGuild, folder: number | null): RailEntry[] {
  const out: RailEntry[] = [];
  for (const e of entries) {
    if (e.kind === 'guild') {
      if (e.guild.id !== guild.id) out.push(e);
      else if (folder === null) out.push(e);
      continue;
    }
    const had = e.guilds.some((g) => g.id === guild.id);
    const rest = had && e.id !== folder ? e.guilds.filter((g) => g.id !== guild.id) : e.guilds;
    const guilds = e.id === folder && !had ? [...rest, guild] : rest;
    if (guilds.length) out.push({ ...e, guilds });
    if (had && folder === null) out.push({ kind: 'guild', guild });
  }
  return out;
}

/** A new folder with these servers, where the first of them was. */
export function newFolder(entries: RailEntry[], id: number, name: string, color: number | null, ids: string[]): RailEntry[] {
  const all = entries.flatMap((e) => (e.kind === 'guild' ? [e.guild] : e.guilds));
  const guilds = ids.flatMap((x) => all.find((g) => g.id === x) ?? []);
  if (!guilds.length) return entries;
  const at = entries.findIndex((e) => (e.kind === 'guild' ? ids.includes(e.guild.id) : e.guilds.some((g) => ids.includes(g.id))));
  const folder: RailEntry = { kind: 'folder', id, name, color, guilds };
  return entries.flatMap((e, i): RailEntry[] => {
    const rest: RailEntry[] =
      e.kind === 'guild' ? (ids.includes(e.guild.id) ? [] : [e]) : [{ ...e, guilds: e.guilds.filter((g) => !ids.includes(g.id)) }].filter((f) => f.guilds.length);
    return i === at ? [folder, ...rest] : rest;
  });
}

/** Take a folder apart: its servers stay where it was. */
export const ungroup = (entries: RailEntry[], id: number): RailEntry[] =>
  entries.flatMap((e): RailEntry[] => (e.kind === 'folder' && e.id === id ? e.guilds.map((guild) => ({ kind: 'guild' as const, guild })) : [e]));

export const userName = (u?: SbUser | null) => (u ? u.display_name || u.username : 'Unknown');

export function dmTitle(c: SbChannel): string {
  if (c.name) return c.name;
  if (c.recipients.length === 0) return 'Just you';
  return c.recipients.map(userName).join(', ');
}

export function channelTitle(s: SbState, id: string): { title: string; kind: number; topic?: string | null; guild?: SbGuild } {
  const dm = s.dms.find((d) => d.id === id);
  if (dm) return { title: dmTitle(dm), kind: dm.kind };
  for (const g of s.guilds) {
    const c = g.channels?.find((x) => x.id === id);
    if (c) return { title: c.name ?? 'channel', kind: c.kind, topic: c.topic, guild: g };
  }
  return { title: 'channel', kind: 0 };
}

export interface ChannelGroup {
  category: SbChannel | null;
  channels: SbChannel[];
}

/**
 * Text channels grouped under their categories, Discord-style order.
 * With `s`, channels you can't view are left out (and so are categories
 * that end up empty).
 */
/** `voice`: with voice channels, below the text ones of their category. */
export function channelGroups(g: SbGuild, s?: Pick<SbState, 'me' | 'members'>, voice = false): ChannelGroup[] {
  const all = g.channels ?? [];
  const cats = sortChannels(all.filter((c) => c.kind === 4));
  const seen = (c: SbChannel) => !s || can(s, g, c, P.VIEW_CHANNEL);
  const text = sortChannels(all.filter((c) => chanText(c.kind) && seen(c)));
  if (voice) text.push(...sortChannels(all.filter((c) => c.kind === VOICE && seen(c))));
  const catIds = new Set(cats.map((c) => c.id));
  const out: ChannelGroup[] = [];
  const loose = text.filter((c) => !c.parent_id || !catIds.has(c.parent_id));
  if (loose.length) out.push({ category: null, channels: loose });
  for (const cat of cats) {
    const channels = text.filter((c) => c.parent_id === cat.id);
    if (channels.length) out.push({ category: cat, channels });
  }
  return out;
}

// ---- Permissions (Spacebar's own rules, util/util/Permissions.ts) ----

/** The bits Arkta checks. All below 32, so 32-bit maths is exact for them. */
export const P = {
  CREATE_INSTANT_INVITE: 1 << 0,
  KICK_MEMBERS: 1 << 1,
  ADMINISTRATOR: 1 << 3,
  MANAGE_CHANNELS: 1 << 4,
  MANAGE_GUILD: 1 << 5,
  ADD_REACTIONS: 1 << 6,
  VIEW_CHANNEL: 1 << 10,
  SEND_MESSAGES: 1 << 11,
  CONNECT: 1 << 20,
  SPEAK: 1 << 21,
  MANAGE_MESSAGES: 1 << 13,
  ATTACH_FILES: 1 << 15,
  READ_MESSAGE_HISTORY: 1 << 16,
  MENTION_EVERYONE: 1 << 17,
  CHANGE_NICKNAME: 1 << 26,
  BAN_MEMBERS: 1 << 2,
  MANAGE_NICKNAMES: 1 << 27,
  MANAGE_EMOJI: 1 << 30,
  MANAGE_ROLES: 1 << 28,
};

/** Permissions the role editor offers, with plain names. All below bit 32. */
export const ROLE_PERMS: { bit: number; label: string; hint: string }[] = [
  { bit: P.ADMINISTRATOR, label: 'Administrator', hint: 'Every permission, in every channel' },
  { bit: P.MANAGE_GUILD, label: 'Manage server', hint: 'Change the name and description' },
  { bit: P.MANAGE_ROLES, label: 'Manage roles', hint: 'Create, edit and give roles below their own' },
  { bit: P.MANAGE_CHANNELS, label: 'Manage channels', hint: 'Create, rename and delete channels' },
  { bit: P.KICK_MEMBERS, label: 'Kick members', hint: '' },
  { bit: P.BAN_MEMBERS, label: 'Ban members', hint: '' },
  { bit: P.CREATE_INSTANT_INVITE, label: 'Create invites', hint: '' },
  { bit: P.VIEW_CHANNEL, label: 'View channels', hint: '' },
  { bit: P.SEND_MESSAGES, label: 'Send messages', hint: '' },
  { bit: P.MANAGE_MESSAGES, label: 'Manage messages', hint: "Delete other people's messages" },
  { bit: P.ATTACH_FILES, label: 'Attach files', hint: '' },
  { bit: P.ADD_REACTIONS, label: 'Add reactions', hint: '' },
  { bit: P.MENTION_EVERYONE, label: 'Mention @everyone', hint: '' },
  { bit: P.READ_MESSAGE_HISTORY, label: 'Read message history', hint: '' },
  { bit: P.CHANGE_NICKNAME, label: 'Change nickname', hint: 'Their own' },
  { bit: P.MANAGE_NICKNAMES, label: 'Manage nicknames', hint: "Change other people's" },
  { bit: P.MANAGE_EMOJI, label: 'Manage emoji', hint: 'Add, rename and delete custom emoji' },
];

/** Every permission's plain name, by bit (Discord's numbering, which Spacebar follows). */
export const PERM_NAMES: Record<number, string> = {
  0: 'Create invites',
  1: 'Kick members',
  2: 'Ban members',
  3: 'Administrator',
  4: 'Manage channels',
  5: 'Manage server',
  6: 'Add reactions',
  7: 'View audit log',
  8: 'Priority speaker',
  9: 'Video',
  10: 'View channels',
  11: 'Send messages',
  12: 'Send text-to-speech messages',
  13: 'Manage messages',
  14: 'Embed links',
  15: 'Attach files',
  16: 'Read message history',
  17: 'Mention @everyone',
  18: 'Use external emoji',
  19: 'View server insights',
  20: 'Connect to voice',
  21: 'Speak',
  22: 'Mute members',
  23: 'Deafen members',
  24: 'Move members',
  25: 'Use voice activity',
  26: 'Change nickname',
  27: 'Manage nicknames',
  28: 'Manage roles',
  29: 'Manage webhooks',
  30: 'Manage emoji and stickers',
  31: 'Use application commands',
  32: 'Request to speak',
  33: 'Manage events',
  34: 'Manage threads',
  35: 'Create public threads',
  36: 'Create private threads',
  37: 'Use external stickers',
  38: 'Send messages in threads',
  39: 'Use activities',
  40: 'Time out members',
  42: 'Use soundboard',
  44: 'Create events',
  45: 'Use external sounds',
  46: 'Send voice messages',
  49: 'Send polls',
  51: 'Pin messages',
};

/**
 * Someone's server-wide permissions (roles only, before channel overrides), as names.
 * `all`: the owner or an administrator, who have every permission. null: roles unknown.
 */
export function memberPerms(g: SbGuild, userId: string, roleIds: string[]): { all: 'owner' | 'admin' | null; names: string[] } | null {
  if (g.owner_id && g.owner_id === userId) return { all: 'owner', names: [] };
  if (!g.roles) return null;
  const have = new Set([g.id, ...roleIds]);
  let v = BigInt(0);
  for (const r of g.roles) {
    if (!have.has(r.id) || !r.permissions || !/^\d+$/.test(r.permissions)) continue;
    try {
      v |= BigInt(r.permissions);
    } catch {
      /* skip a malformed field */
    }
  }
  const one = BigInt(1);
  const names: string[] = [];
  for (let bit = 0; bit < 64; bit++) if ((v >> BigInt(bit)) & one) names.push(PERM_NAMES[bit] ?? `Permission ${bit}`);
  if ((v >> BigInt(3)) & one) return { all: 'admin', names };
  return { all: null, names };
}

/** Set or clear one low bit in a decimal bitfield string, keeping the high bits. */
export function setBit(dec: string | null | undefined, bit: number, on: boolean): string {
  // No BigInt literals here: this Lynx engine can't load a 0n constant from the bundle.
  let v = BigInt(0);
  try {
    if (dec && /^\d+$/.test(dec)) v = BigInt(dec);
  } catch {
    /* keep 0 */
  }
  const b = BigInt(bit >>> 0);
  v = on ? v | b : v & ~b;
  return v.toString();
}

/** Whether a role (by its bitfield) has a bit, Administrator aside. */
export const roleHas = (dec: string | null | undefined, bit: number) => (low32(dec) & bit) !== 0;

/** Your highest role position in a guild (owner: above everything). */
export function myTopRole(s: Pick<SbState, 'me' | 'members'>, g: SbGuild): number {
  const me = s.me?.id;
  if (!me) return -1;
  if (g.owner_id === me) return Number.MAX_SAFE_INTEGER;
  const mine = new Set(s.members[g.id]?.[me]?.roles ?? []);
  return Math.max(0, ...(g.roles ?? []).filter((r) => mine.has(r.id)).map((r) => r.position));
}

/** Low 32 bits of a decimal bitfield string (bitwise ops are per bit). */
export function low32(dec: string | null | undefined): number {
  let n = 0;
  for (const ch of dec ?? '') {
    const d = ch.charCodeAt(0) - 48;
    if (d < 0 || d > 9) return 0;
    n = (n * 10 + d) % 4294967296;
  }
  return n >>> 0;
}

/**
 * Your permissions in a guild (and channel). `null` when Arkta doesn't know
 * your roles there yet; callers then don't hide anything.
 */
export function permissions(s: Pick<SbState, 'me' | 'members'>, g: SbGuild, c?: SbChannel | null): number | null {
  // A thread has no overwrites of its own: it follows its parent channel.
  if (c && isThread(c.kind) && c.parent_id) c = g.channels?.find((x) => x.id === c!.parent_id) ?? c;
  const me = s.me?.id;
  if (!me) return null;
  if (g.owner_id && g.owner_id === me) return 0xffffffff >>> 0;
  const mine = s.members[g.id]?.[me];
  if (!mine || !g.roles) return null;
  const roleIds = new Set([g.id, ...mine.roles]);
  let perm = 0;
  for (const r of g.roles) if (roleIds.has(r.id)) perm |= low32(r.permissions);
  for (const o of c?.overwrites ?? []) {
    if ((o.kind === 0 && roleIds.has(o.id)) || (o.kind === 1 && o.id === me)) {
      perm = (perm & ~low32(o.deny)) | low32(o.allow);
    }
  }
  // Timeouts don't apply to administrators (as on the server).
  if (mine.timed_out_until && mine.timed_out_until > Date.now() && !(perm & P.ADMINISTRATOR)) perm &= P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY;
  return perm >>> 0;
}

/** Spacebar's `has`: Administrator grants everything. Unknown → allowed. */
export function can(s: Pick<SbState, 'me' | 'members'>, g: SbGuild, c: SbChannel | null | undefined, bit: number): boolean {
  const p = permissions(s, g, c);
  if (p === null) return true;
  return (p & P.ADMINISTRATOR) !== 0 || (p & bit) !== 0;
}

/** Whether you may write in a channel (DMs always). */
/**
 * Whether you have a permission above bit 31 (e.g. 35, Create Public Threads), which
 * the 32-bit `permissions` can't hold. Same rules: owner and Administrator have all.
 */
export function canHigh(s: Pick<SbState, 'me' | 'members' | 'guilds'>, channelId: string, bitIndex: number): boolean {
  const g = s.guilds.find((x) => x.channels?.some((c) => c.id === channelId));
  if (!g) return true;
  let c: SbChannel | undefined = g.channels?.find((x) => x.id === channelId);
  if (c && isThread(c.kind) && c.parent_id) c = g.channels?.find((x) => x.id === c!.parent_id) ?? c;
  return canHighGuild(g, s, bitIndex, c);
}

/** The same for a whole server (no channel's overwrites). */
export function canHighGuild(g: SbGuild, s: Pick<SbState, 'me' | 'members'>, bitIndex: number, c?: SbChannel): boolean {
  const low = permissions(s, g, c);
  if (low === null) return true;
  if (low & P.ADMINISTRATOR || g.owner_id === s.me?.id) return true;
  const me = s.me!.id;
  const mine = s.members[g.id]?.[me];
  if (!mine || !g.roles) return true;
  if (mine.timed_out_until && mine.timed_out_until > Date.now()) return false;
  const big = (d: string | null | undefined) => {
    try {
      return d && /^\d+$/.test(d) ? BigInt(d) : BigInt(0);
    } catch {
      return BigInt(0);
    }
  };
  const roleIds = new Set([g.id, ...mine.roles]);
  let perm = BigInt(0);
  for (const r of g.roles) if (roleIds.has(r.id)) perm |= big(r.permissions);
  for (const o of c?.overwrites ?? []) {
    if ((o.kind === 0 && roleIds.has(o.id)) || (o.kind === 1 && o.id === me)) perm = (perm & ~big(o.deny)) | big(o.allow);
  }
  return ((perm >> BigInt(bitIndex)) & BigInt(1)) === BigInt(1);
}

/** Bit index of Create Public Threads (above the 32-bit range). */
export const CREATE_PUBLIC_THREADS = 35;
/** Bit index of Pin Messages (Spacebar's pins routes check it). */
export const PIN_MESSAGES = 51;
/** Bit index of Manage Threads (archive anyone's thread). */
export const MANAGE_THREADS = 34;
/** Bit index of Timeout Members. */
export const MODERATE_MEMBERS = 40;

export function canIn(s: SbState, channelId: string, bit: number): boolean {
  for (const g of s.guilds) {
    const c = g.channels?.find((x) => x.id === channelId);
    if (c) return can(s, g, c, bit);
  }
  return true;
}

export function canSend(s: SbState, channelId: string): boolean {
  for (const g of s.guilds) {
    const c = g.channels?.find((x) => x.id === channelId);
    if (c) return can(s, g, c, P.VIEW_CHANNEL) && can(s, g, c, P.SEND_MESSAGES);
  }
  return true;
}

// ---- Roles and members ----

/** A member's roles, highest first. */
export function memberRoles(g: SbGuild | undefined, m: SbMember | undefined): SbRole[] {
  if (!g?.roles || !m) return [];
  const ids = new Set(m.roles);
  return g.roles.filter((r) => ids.has(r.id));
}

/** Your chat with yourself: Spacebar lets you write there, but there is nobody to call. */
export function isSelfDm(d: SbChannel, me: string | undefined): boolean {
  return d.kind === 1 && d.recipients.every((u) => u.id === me);
}

const css = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

/** A role's colour as a background: plain, or its gradient. */
export function rolePaint(r: Pick<SbRole, 'color' | 'blend'>): { backgroundColor: string } | { backgroundImage: string } {
  return r.blend?.length ? { backgroundImage: `linear-gradient(135deg, ${[r.color, ...r.blend].map(css).join(', ')})` } : { backgroundColor: css(r.color) };
}

/** How a name with this role looks: its colour, or a gradient with a soft glow around it. */
export function roleInk(r: Pick<SbRole, 'color' | 'blend'>): NameInk {
  if (!r.blend?.length) return { color: css(r.color) };
  return { color: `linear-gradient(90deg, ${[r.color, ...r.blend].map(css).join(', ')})`, textShadow: `0px 0px 7px ${css(r.color)}80` };
}
export type NameInk = { color: string; textShadow?: string };
/** Room for the glow: Android cuts it off at the edge of the text's box. */
export const inkClass = (i: NameInk | null | undefined) => (i?.textShadow ? ' Glow' : '');

/** The highest coloured role decides a member's name colour. */
const inkRole = (g: SbGuild | undefined, m: SbMember | undefined) => memberRoles(g, m).find((x) => x.color !== 0);

/** The colour of a member's highest coloured role, as `#rrggbb`. */
export function roleColor(g: SbGuild | undefined, m: SbMember | undefined): string | null {
  const r = inkRole(g, m);
  return r ? css(r.color) : null;
}

/** The same with its gradient and glow, for the name itself. */
export function nameInk(g: SbGuild | undefined, m: SbMember | undefined): NameInk | null {
  const r = inkRole(g, m);
  return r ? roleInk(r) : null;
}

/** The highest role with an icon: it goes beside the name. */
export function iconRole(g: SbGuild | undefined, m: SbMember | undefined): SbRole | undefined {
  return memberRoles(g, m).find((x) => x.icon || x.emoji);
}

/** Discord's profile flags, by bit. */
const FLAGS: [bit: number, label: string][] = [
  [0, 'Staff'],
  [1, 'Partner'],
  [2, 'HypeSquad Events'],
  [3, 'Bug Hunter'],
  [6, 'HypeSquad Bravery'],
  [7, 'HypeSquad Brilliance'],
  [8, 'HypeSquad Balance'],
  [9, 'Early Supporter'],
  [14, 'Bug Hunter, gold'],
  [17, 'Early Verified Bot Developer'],
  [18, 'Moderator Programs Alumni'],
  [22, 'Active Developer'],
];

/** A profile's badges: the instance's own, then the ones its flags stand for. */
export function profileBadges(d: Pick<SbProfile, 'badges' | 'flags'>): SbBadge[] {
  const own = d.badges ?? [];
  const said = new Set(own.map((b) => b.description.toLowerCase()));
  const bits = FLAGS.filter(([b, label]) => (d.flags ?? 0) & (1 << b) && !said.has(label.toLowerCase()));
  return [...own, ...bits.map(([b, label]) => ({ id: `flag${b}`, description: label }))];
}

/** 1234 → "1,234" (Android's engine doesn't do it). */
export const num = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, ',');

/** Everyone in a server, as well as it is known (null: not yet). */
export function memberTotal(s: Pick<SbState, 'lists'>, g: SbGuild): number | null {
  return s.lists[g.id]?.memberCount ?? g.member_count ?? null;
}

/**
 * Whether everybody online is loaded. The instance lists them first, so someone offline in the
 * list means they all came before.
 */
export function onlineAll(list: SbMemberList): boolean {
  return list.entries.length >= list.memberCount || list.entries.some((e) => !ONLINE.has(e.status) && e.group !== 'joined');
}

/** Name shown for a user in a guild: nickname, then display name. */
export function memberName(s: Pick<SbState, 'members'>, guildId: string | null | undefined, u: SbUser): string {
  const nick = guildId ? s.members[guildId]?.[u.id]?.nick : null;
  return nick || userName(u);
}

export interface MemberGroup {
  id: string;
  label: string;
  count: number;
  entries: SbListEntry[];
}

const ONLINE = new Set(['online', 'idle', 'dnd']);

/** Live status: presence updates win over the member-list snapshot. */
export function statusOf(s: Pick<SbState, 'presence'>, e: SbListEntry): string {
  const st = s.presence[e.member.user.id] ?? e.status;
  return ONLINE.has(st) ? st : 'offline';
}

/**
 * The member list grouped like Discord does it, worked out here rather than taken
 * from the instance: Spacebar's server makes a group for every role (hoisted or not),
 * keeps groups whose members are all offline, repeats groups per range, and only
 * changes when asked again. Online people go under their highest hoisted role, else
 * Online; everyone offline goes under Offline. Live presence decides who is online.
 */
export function memberGroups(
  g: SbGuild | undefined,
  list: SbMemberList | undefined,
  s: Pick<SbState, 'presence' | 'members'> = { presence: {}, members: {} }
): MemberGroup[] {
  if (!g || !list) return [];
  const roles = (g.roles ?? []).filter((r) => r.id !== g.id).sort((a, b) => b.position - a.position);
  const hoisted = roles.filter((r) => r.hoist);
  const byRole = new Map<string, SbListEntry[]>();
  const online: SbListEntry[] = [];
  const offline: SbListEntry[] = [];
  const seen = new Set<string>();
  for (const e of list.entries) {
    const uid = e.member.user.id;
    if (seen.has(uid)) continue;
    seen.add(uid);
    const st = statusOf(s, e);
    const live = { ...e, member: s.members[g.id]?.[uid] ?? e.member, status: st };
    if (st === 'offline') {
      offline.push(live);
      continue;
    }
    const mine = new Set(live.member.roles);
    const top = hoisted.find((r) => mine.has(r.id));
    if (top) byRole.set(top.id, [...(byRole.get(top.id) ?? []), live]);
    else online.push(live);
  }
  const name = (e: SbListEntry) => (e.member.nick || e.member.user.display_name || e.member.user.username).toLowerCase();
  const sorted = (xs: SbListEntry[]) => xs.sort((a, b) => (name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0));
  const out: MemberGroup[] = [];
  for (const r of hoisted) {
    const xs = byRole.get(r.id);
    if (xs?.length) out.push({ id: r.id, label: r.name, count: xs.length, entries: sorted(xs) });
  }
  if (online.length) out.push({ id: 'online', label: 'Online', count: online.length, entries: sorted(online) });
  // The people not loaded yet are offline too, once somebody offline is.
  const rest = onlineAll(list) ? Math.max(0, list.memberCount - seen.size) : 0;
  if (offline.length) out.push({ id: 'offline', label: 'Offline', count: offline.length + rest, entries: sorted(offline) });
  return out;
}

/** A member-list page: the first replaces the list, later ones add new people. */
function mergeList(old: SbMemberList | undefined, ev: Extract<BackendEvent, { type: 'sb_member_list' }>): SbMemberList {
  const start = ev.start ?? 0;
  const next = start + MEMBER_PAGE;
  // Nobody at all: past the end (you are always in the list yourself). Nothing more to ask for.
  if (old && !ev.entries.length) return { ...old, memberCount: ev.member_count, next: Number.MAX_SAFE_INTEGER };
  if (!old || start === 0) {
    return { groups: ev.groups, entries: ev.entries, memberCount: ev.member_count, onlineCount: ev.online_count, next };
  }
  const fresh = new Map(ev.entries.map((e) => [e.member.user.id, e]));
  const entries = old.entries.map((e) => fresh.get(e.member.user.id) ?? e);
  const have = new Set(entries.map((e) => e.member.user.id));
  for (const e of ev.entries) if (!have.has(e.member.user.id)) entries.push(e);
  return { groups: old.groups, entries, memberCount: ev.member_count, onlineCount: ev.online_count, next: Math.max(old.next, next) };
}

/** Online people in a member list, by live presence. */
export function onlineCount(list: SbMemberList | undefined, s: Pick<SbState, 'presence'>): number {
  return (list?.entries ?? []).filter((e) => statusOf(s, e) !== 'offline').length;
}

/**
 * The channels a server's counts cover: exactly what its channel list can show
 * (text and announcement channels you can view, and their threads). The
 * instance's read states also count pings in channels you can't see (it adds
 * an @everyone to every member's count), so those must not reach the badges.
 */
const listed = new WeakMap<SbGuild, { me: SbUser | null; mine: SbMember | undefined; ids: string[] }>();

function chanIds(s: SbState, view: string): string[] {
  if (view === HOME) return s.dms.map((d) => d.id);
  const g = s.guilds.find((x) => x.id === view);
  if (!g) return [];
  // Same guild, you and your roles there: same list (this runs on every render, for every server).
  const mine = s.me ? s.members[g.id]?.[s.me.id] : undefined;
  const hit = listed.get(g);
  if (hit && hit.me === s.me && hit.mine === mine) return hit.ids;
  const out: string[] = [];
  for (const group of channelGroups(g, s)) {
    for (const c of group.channels) {
      out.push(c.id);
      for (const t of threadsOf(g, c.id)) out.push(t.id);
    }
  }
  listed.set(g, { me: s.me, mine, ids: out });
  return out;
}

/** Unread messages in a guild (or HOME for DMs): drives the pip and bold names. */
export function unreadIn(s: SbState, view: string): number {
  return chanIds(s, view).reduce((n, id) => n + (s.chans[id]?.unread && !isMuted(s, id, view) ? s.chans[id].unread : 0), 0);
}

/** Messages that need you in a guild (or HOME): drives the number badges. */
export function mentionsIn(s: SbState, view: string): number {
  // A muted conversation is quiet. A muted server channel still counts messages that name you.
  return chanIds(s, view).reduce((n, id) => n + (s.chans[id]?.mentions && !(view === HOME && isMuted(s, id, view)) ? s.chans[id].mentions! : 0), 0);
}

/**
 * Whether a new message should count as a notification: anything in a DM or group
 * DM, or a guild message that mentions you, a role you have, or @everyone/@here.
 */
export function pingsMe(s: Pick<SbState, 'me' | 'dms' | 'guilds' | 'members'> & Partial<Pick<SbState, 'notify' | 'mutedDms' | 'relationships'>>, m: import('./xmpp').SbMessage): boolean {
  const me = s.me?.id;
  if (!me || m.author.id === me) return false;
  if (s.relationships?.[m.author.id]?.kind === REL.BLOCKED) return false;
  if (s.dms.some((d) => d.id === m.channel_id)) return !s.mutedDms?.includes(m.channel_id);
  if (m.mentions?.some((u) => u.id === me)) return true;
  const text = m.content ?? '';
  if (text.includes(`<@${me}>`) || text.includes(`<@!${me}>`)) return true;
  // @everyone/@here and role pings count only when the server says they pinged: it checks
  // Mention Everyone and whether the role may be mentioned. (Older data without those fields: read the text.)
  const g = m.guild_id ? s.guilds.find((x) => x.id === m.guild_id) : s.guilds.find((x) => x.channels?.some((c) => c.id === m.channel_id));
  const set = g ? s.notify?.[g.id] : undefined;
  if (!set?.suppress_everyone && (m.mention_everyone ?? /(^|[^\w`])@(everyone|here)\b/.test(text))) return true;
  if (set?.suppress_roles) return false;
  const roles = g ? s.members[g.id]?.[me]?.roles ?? [] : [];
  if (m.mention_roles) return roles.some((r) => m.mention_roles!.includes(r));
  return roles.some((r) => text.includes(`<@&${r}>`));
}

/**
 * Whether a message mentions you: by name, @everyone/@here, or a role you have. Unlike
 * `pingsMe` this counts your own messages too (a message pinging yourself is highlighted).
 */
export function mentionsYou(s: Pick<SbState, 'me' | 'members'>, m: Pick<SbMsg, 'content' | 'everyone' | 'roles'>, guildId?: string | null): boolean {
  const me = s.me?.id;
  const text = m.content ?? '';
  if (!me || (!text && !m.everyone)) return false;
  if (text.includes(`<@${me}>`) || text.includes(`<@!${me}>`)) return true;
  if (m.everyone ?? /(^|[^\w`])@(everyone|here)\b/.test(text)) return true;
  const roles = guildId ? s.members[guildId]?.[me]?.roles ?? [] : [];
  return roles.some((r) => (m.roles ? m.roles.includes(r) : text.includes(`<@&${r}>`)));
}

// ---- Muting and notification levels ----

export const NOTIFY_DEFAULT = { muted: false, until: null, level: 1, suppress_everyone: false, suppress_roles: false, hide_muted: false, channels: [] as SbNotifyChan[] };

export function notifyOf(s: Pick<SbState, 'notify'>, guildId: string): SbNotify {
  return s.notify[guildId] ?? { guild_id: guildId, ...NOTIFY_DEFAULT };
}

/** A mute that hasn't run out. */
export const muteOn = (x: { muted: boolean; until?: number | null } | undefined, now = Date.now()): boolean => !!x?.muted && (x.until == null || x.until > now);

/** A channel's own settings, then its parent channel's (a thread) and its category's. */
function notifyChain(s: Pick<SbState, 'notify' | 'guilds'>, guildId: string, channelId: string): SbNotifyChan[] {
  const set = s.notify[guildId];
  if (!set?.channels.length) return [];
  const chans = s.guilds.find((g) => g.id === guildId)?.channels ?? [];
  const out: SbNotifyChan[] = [];
  for (let id: string | null | undefined = channelId, i = 0; id && i < 3; i++) {
    const own = set.channels.find((c) => c.id === id);
    if (own) out.push(own);
    id = chans.find((c) => c.id === id)?.parent_id;
  }
  return out;
}

/** Whether a channel is muted: itself, the channel or category it is in, or a conversation on this device. */
export function isMuted(s: Pick<SbState, 'notify' | 'guilds' | 'mutedDms'>, channelId: string, view: string, now = Date.now()): boolean {
  if (view === HOME) return s.mutedDms.includes(channelId);
  return muteOn(s.notify[view], now) || notifyChain(s, view, channelId).some((c) => muteOn(c, now));
}

/** What a channel notifies for: 0 every message, 1 only mentions, 2 nothing. */
export function notifyLevel(s: Pick<SbState, 'notify' | 'guilds'>, channelId: string, guildId: string): number {
  return notifyChain(s, guildId, channelId).find((c) => c.level !== 3)?.level ?? notifyOf(s, guildId).level;
}

/** Whether a new message should show a notification: a ping, or any message where you asked for them all. */
export function notifies(s: SbState, m: import('./xmpp').SbMessage, now = Date.now()): boolean {
  if (!s.me || m.author.id === s.me.id) return false;
  const ping = pingsMe(s, m);
  const g = m.guild_id ? s.guilds.find((x) => x.id === m.guild_id) : s.guilds.find((x) => x.channels?.some((c) => c.id === m.channel_id));
  if (!g) return ping;
  const level = notifyLevel(s, m.channel_id, g.id);
  if (ping) return level !== 2;
  return level === 0 && !isMuted(s, m.channel_id, g.id, now) && s.relationships[m.author.id]?.kind !== REL.BLOCKED && chanIds(s, g.id).includes(m.channel_id);
}

/** "Muted", or until when. */
export function muteLabel(x: { muted: boolean; until?: number | null } | undefined, now = Date.now()): string {
  if (!muteOn(x, now)) return '';
  if (x!.until == null) return 'Muted until you turn it back on';
  const d = new Date(x!.until);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `Muted until ${new Date(now).toDateString() === d.toDateString() ? hm : `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}, ${hm}`}`;
}

/** Everything unread in a server, a category or one channel (its threads too), to mark it read. */
export function unreadRows(s: SbState, view: string, under?: string): InboxRow[] {
  const guild = view === HOME ? undefined : s.guilds.find((g) => g.id === view);
  const chans = guild ? guild.channels ?? [] : s.dms;
  const within = (id: string) => {
    for (let at: string | null | undefined = id, i = 0; at && i < 3; i++) {
      if (at === under) return true;
      at = chans.find((c) => c.id === at)?.parent_id;
    }
    return false;
  };
  return chanIds(s, view)
    .filter((id) => s.chans[id]?.unread && (!under || within(id)))
    .map((id) => ({ channel: chans.find((c) => c.id === id)!, guild, unread: s.chans[id].unread, mentions: s.chans[id].mentions ?? 0 }))
    .filter((r) => !!r.channel);
}

/** A piece of message text: plain, or a mention (shown highlighted). */
export interface TextPart {
  text: string;
  /** user / role / channel mention, or @everyone/@here. */
  kind?: 'user' | 'role' | 'chan' | 'all' | 'emoji' | 'command' | 'place';
  id?: string;
  /** A mention of you (or @everyone/@here). */
  me?: boolean;
}

const TOKENS = /<@!?(\d+)>|<#(\d+)>|<@&(\d+)>|<t:(-?\d{1,13})(?::([tTdDfFR]))?>|<a?:(\w+):(\d+)>|@(everyone|here)\b|<\/([^:>\n]{1,100}):\d+>|<id:(customize|browse|guide|home|linked-roles)(?::\d+)?>/g;

/** What Discord calls the parts of a server that `<id:…>` links to. */
const PLACES: Record<string, string> = { customize: 'Channels & Roles', browse: 'Browse Channels', guide: 'Server Guide', home: 'Server Guide', 'linked-roles': 'Linked Roles' };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * A `<t:seconds:style>` timestamp the way Discord-style clients show it: t 16:20, T 16:20:30,
 * d Apr 20, 2021, D April 20, 2021, f (the default) April 20, 2021 at 16:20, F with the weekday,
 * R relative ("3 hours ago", "in 2 days"). Times are in the device's time zone.
 */
export function stamp(seconds: number, style = 'f', now = Date.now()): string {
  const ms = seconds * 1000;
  const d = new Date(ms);
  if (!isFinite(ms) || isNaN(d.getTime())) return 'a time';
  const two = (n: number) => String(n).padStart(2, '0');
  const hm = `${two(d.getHours())}:${two(d.getMinutes())}`;
  const date = `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  switch (style) {
    case 't':
      return hm;
    case 'T':
      return `${hm}:${two(d.getSeconds())}`;
    case 'd':
      return `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}, ${d.getFullYear()}`;
    case 'D':
      return date;
    case 'F':
      return `${WEEKDAYS[d.getDay()]}, ${date} at ${hm}`;
    case 'R':
      return relative(ms - now);
    default:
      return `${date} at ${hm}`;
  }
}

function relative(diff: number): string {
  const s = Math.abs(diff) / 1000;
  const steps: [number, string][] = [
    [60, 'second'],
    [60, 'minute'],
    [24, 'hour'],
    [30, 'day'],
    [12, 'month'],
    [Infinity, 'year'],
  ];
  let n = s;
  let unit = 'second';
  for (const [size, name] of steps) {
    unit = name;
    if (n < size) break;
    n /= size;
  }
  const r = Math.round(n);
  const what = unit === 'second' && r < 45 ? 'a few seconds' : r <= 1 ? (unit === 'hour' ? 'an hour' : `a ${unit}`) : `${r} ${unit}s`;
  return diff >= 0 ? `in ${what}` : `${what} ago`;
}

/** The names of a server's channels and roles, by id. Kept with the server: a changed one is a new object. */
const names = new WeakMap<SbGuild, { chans: Map<string, string>; roles: Map<string, string> }>();
function namesIn(g: SbGuild) {
  let n = names.get(g);
  if (!n) {
    n = { chans: new Map(), roles: new Map() };
    for (const c of g.channels ?? []) if (c.name) n.chans.set(c.id, c.name);
    for (const r of g.roles ?? []) n.roles.set(r.id, r.name);
    names.set(g, n);
  }
  return n;
}

/** Message text in pieces, with `<@id>`, `<#id>`, `<@&id>`, times and custom emoji made readable. */
export function readableParts(
  content: string,
  s: Pick<SbState, 'dms' | 'guilds' | 'me'> & Partial<Pick<SbState, 'users' | 'members'>>,
  authors: SbUser[] = [],
  guildId?: string | null
): TextPart[] {
  // Looked up only for what the text names. This runs for every piece of text on every redraw:
  // tables of everyone and every channel, made each time, took most of the time a channel needed to open.
  const user = (id: string): SbUser | undefined => {
    if (s.me?.id === id) return s.me;
    // From the end: the latest message has someone's latest name.
    const latest = (list: SbUser[]) => {
      for (let i = list.length - 1; i >= 0; i--) if (list[i].id === id) return list[i];
    };
    for (let i = s.dms.length - 1; i >= 0; i--) {
      const u = latest(s.dms[i].recipients);
      if (u) return u;
    }
    return latest(authors) ?? s.users?.[id];
  };
  const named = (id: string, of: 'chans' | 'roles'): string | undefined => {
    for (const g of s.guilds) {
      const name = namesIn(g)[of].get(id);
      if (name) return name;
    }
  };
  const me = s.me?.id;
  const myRoles = guildId && me ? s.members?.[guildId]?.[me]?.roles ?? [] : [];
  const out: TextPart[] = [];
  const plain = (t: string) => {
    if (!t) return;
    const last = out[out.length - 1];
    if (last && !last.kind) last.text += t;
    else out.push({ text: t });
  };
  let at = 0;
  let who: SbUser | undefined;
  TOKENS.lastIndex = 0;
  for (let x = TOKENS.exec(content); x; x = TOKENS.exec(content)) {
    // @everyone inside a word or code (`x@everyone`) stays text.
    if (x[8] && x.index > 0 && /[\w`]/.test(content[x.index - 1])) continue;
    plain(content.slice(at, x.index));
    at = x.index + x[0].length;
    if (x[1]) out.push({ text: `@${(who = user(x[1])) ? userName(who) : 'someone'}`, kind: 'user', id: x[1], me: x[1] === me });
    else if (x[2]) out.push({ text: `#${named(x[2], 'chans') ?? 'channel'}`, kind: 'chan', id: x[2] });
    else if (x[3]) out.push({ text: `@${named(x[3], 'roles') ?? 'role'}`, kind: 'role', id: x[3], me: myRoles.includes(x[3]) });
    else if (x[4]) plain(stamp(Number(x[4]), x[5] || 'f'));
    else if (x[6]) out.push({ text: `:${x[6]}:`, kind: 'emoji', id: x[7] });
    else if (x[9]) out.push({ text: `/${x[9]}`, kind: 'command' });
    else if (x[10]) out.push({ text: PLACES[x[10]], kind: 'place' });
    else out.push({ text: `@${x[8]}`, kind: 'all', me: true });
  }
  plain(content.slice(at));
  return out;
}

/** Show `<@id>`, `<#id>` and custom emoji as readable text, without markdown (for previews and notifications). */
export function readable(
  content: string,
  s: Pick<SbState, 'dms' | 'guilds' | 'me'> & Partial<Pick<SbState, 'users'>>,
  authors: SbUser[] = []
): string {
  return readableParts(mdPlain(content), s, authors)
    .map((p) => p.text)
    .join('');
}

/** Channels with something unread, for the inbox: pings first, then the newest. */
export interface InboxRow {
  channel: SbChannel;
  guild?: SbGuild;
  unread: number;
  mentions: number;
}

export function inboxUnread(s: SbState): InboxRow[] {
  const rows: InboxRow[] = [];
  const add = (c: SbChannel, guild?: SbGuild) => {
    const x = s.chans[c.id];
    if (!x?.unread || (c.id === s.active && !s.hidden)) return;
    // Muted: only what names you in a server, nothing from a conversation.
    if (isMuted(s, c.id, guild?.id ?? HOME) && (!guild || !x.mentions)) return;
    rows.push({ channel: c, guild, unread: x.unread, mentions: x.mentions ?? 0 });
  };
  // Only what the channel lists can show: channels you can't view stay out.
  for (const g of s.guilds) {
    const byId = new Map((g.channels ?? []).map((c) => [c.id, c]));
    for (const id of chanIds(s, g.id)) {
      const c = byId.get(id);
      if (c) add(c, g);
    }
  }
  for (const d of s.dms) add(d);
  const newest = (r: InboxRow) => ackTarget(s, r.channel.id, r.channel) ?? '0';
  return rows.sort((a, b) => (!!b.mentions !== !!a.mentions ? (b.mentions ? 1 : -1) : idCmp(newest(b), newest(a))));
}

/** The message to mark a channel read up to: the newest known there. */
export function ackTarget(s: Pick<SbState, 'chans'>, channelId: string, c?: SbChannel): string | null {
  let best = c?.last_message_id ?? null;
  for (const m of s.chans[channelId]?.messages ?? []) if (m.id) best = newer(best, m.id);
  return best;
}

/** The status you chose, as others see it (`invisible` for offline). */
export function myStatus(s: Pick<SbState, 'settings' | 'me' | 'presence'>): 'online' | 'idle' | 'dnd' | 'invisible' {
  const st = s.settings?.status ?? ((s.me && s.presence[s.me.id]) || 'online');
  return st === 'idle' || st === 'dnd' ? st : st === 'invisible' || st === 'offline' ? 'invisible' : 'online';
}

/** Everything that pings you, across servers and DMs (the bell's badge). */
export function totalMentions(s: SbState): number {
  let n = mentionsIn(s, HOME);
  for (const g of s.guilds) n += mentionsIn(s, g.id);
  return n;
}

export type SbItem =
  | { t: 'day'; key: string; label: string }
  | { t: 'new'; key: string }
  | { t: 'group'; key: string; author: SbUser; own: boolean; msgs: SbMsg[] };

/** Day separators, and runs by one author within 7 minutes. */
export function sbTimeline(msgs: SbMsg[], now = Date.now(), newAfter: string | null = null, ping?: (m: SbMsg) => boolean): SbItem[] {
  const out: SbItem[] = [];
  let lastDay = '';
  let cur: Extract<SbItem, { t: 'group' }> | null = null;
  let divided = !newAfter;
  for (const m of msgs) {
    // The "New" divider: before the first message from someone else after where you left off.
    if (!divided && m.id && !m.own && idCmp(m.id, newAfter!) > 0) {
      out.push({ t: 'new', key: `n-${m.key}` });
      divided = true;
      cur = null;
    }
    const day = dayLabel(m.ts, now);
    if (day !== lastDay) {
      out.push({ t: 'day', key: `d-${m.key}`, label: day });
      lastDay = day;
      cur = null;
    }
    const prev = cur?.msgs[cur.msgs.length - 1];
    const plain = (x: SbMsg) => !x.kind || x.kind === 19 || x.kind === 20;
    // A message that mentions you gets its own (highlighted) group.
    const alone = ping ? ping(m) || ping(prev ?? m) : false;
    if (cur && prev && !alone && plain(m) && plain(prev) && !m.reply && cur.author.id === m.author.id && m.ts - prev.ts < 7 * 60000) {
      cur.msgs.push(m);
    } else {
      cur = { t: 'group', key: `g-${m.key}`, author: m.author, own: m.own, msgs: [m] };
      out.push(cur);
    }
  }
  return out;
}

// ---- Friends ----

export const REL = { FRIEND: 1, BLOCKED: 2, INCOMING: 3, OUTGOING: 4 } as const;

export type FriendTab = 'online' | 'all' | 'pending' | 'blocked';

/** People on one tab of the friends page, by name. */
export function friendRows(s: Pick<SbState, 'relationships' | 'presence' | 'users'>, tab: FriendTab): SbRelationship[] {
  const all = Object.values(s.relationships);
  const pick =
    tab === 'blocked'
      ? all.filter((r) => r.kind === REL.BLOCKED)
      : tab === 'pending'
        ? all.filter((r) => r.kind === REL.INCOMING || r.kind === REL.OUTGOING)
        : all.filter((r) => r.kind === REL.FRIEND && (tab === 'all' || ONLINE.has(s.presence[r.id] ?? 'offline')));
  const name = (r: SbRelationship) => userName(r.user ?? s.users[r.id]).toLowerCase();
  // Incoming requests first on the pending tab.
  return pick.sort((a, b) => (tab === 'pending' && a.kind !== b.kind ? a.kind - b.kind : name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0));
}

export function relationshipWith(s: Pick<SbState, 'relationships'>, userId: string): number {
  return s.relationships[userId]?.kind ?? 0;
}

/** `name#1234`, or just the name when the instance has no discriminators. */
export function userTag(u?: SbUser | null): string {
  if (!u) return '';
  return u.discriminator && /^\d+$/.test(u.discriminator) && Number(u.discriminator) !== 0 ? `${u.username}#${u.discriminator}` : u.username;
}

/** "name#1234" → parts Spacebar's friend request needs. */
export function parseTag(input: string): { username: string; discriminator: string } | null {
  const m = /^\s*@?(.+?)#(\d{1,4})\s*$/.exec(input);
  if (!m || !m[1].trim()) return null;
  return { username: m[1].trim(), discriminator: m[2].padStart(4, '0') };
}

/** Who is typing in a channel right now (names, yourself excluded). */
export function typingNames(s: Pick<SbState, 'typing' | 'users' | 'members' | 'me'>, channelId: string, guildId: string | null | undefined, now: number): string[] {
  const who = s.typing[channelId] ?? {};
  return Object.entries(who)
    .filter(([u, until]) => until > now && u !== s.me?.id)
    .map(([u]) => {
      const user = s.users[u];
      return user ? memberName(s, guildId, user) : 'Someone';
    });
}

export function typingLine(names: string[]): string {
  if (!names.length) return '';
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]} are typing…`;
  return 'Several people are typing…';
}

/** Threads under a channel, newest first. */
export function threadsOf(g: SbGuild, parentId: string): SbChannel[] {
  return (g.channels ?? []).filter((c) => isThread(c.kind) && c.parent_id === parentId).sort((a, b) => idCmp(b.id, a.id));
}

/** An invite link or code → the code. */
export function inviteCode(input: string): string {
  const t = input.trim().replace(/[?#].*$/, '');
  const parts = t.split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

export const isImage = (a: SbAttachment) =>
  !!a.url && (a.content_type ? a.content_type.startsWith('image/') : /\.(png|jpe?g|gif|webp)$/i.test(a.filename));

export function sizeLabel(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** No @ and not a phone number: probably a username, which Spacebar's sign-in doesn't accept. */
export function looksLikeUsername(login: string): boolean {
  const t = login.trim();
  return !!t && !t.includes('@') && !/^\+?[\d\s()-]{5,}$/.test(t);
}

/** An embed that is only a picture (a GIF link, an image link): shown without the card. */
export function imageOnly(e: SbEmbed): boolean {
  return !!e.image && !e.author && !e.title && !e.description && !e.fields.length && !e.footer;
}

/**
 * The message is just the link a picture embed shows (a Tenor or Giphy link,
 * say): the picture stands in for it, as in Discord.
 */
export function linkShownAsImage(content: string, embeds: SbEmbed[] | undefined): boolean {
  const c = content.trim().replace(/\/$/, '');
  if (!c || /\s/.test(c) || !/^https?:\/\//i.test(c)) return false;
  return (embeds ?? []).some((e) => imageOnly(e) && !!e.url && e.url.trim().replace(/\/$/, '').toLowerCase() === c.toLowerCase());
}

// ---- Search ----

export interface SbSearch {
  guild: string;
  query: string;
  offset: number;
  total: number;
  /** null while loading. */
  messages: SbMsg[] | null;
  error?: string | null;
  filters?: SearchFilters;
  /** The panel is open but nothing has been searched for. */
  idle?: boolean;
}

export interface SearchFilters {
  channel?: string | null;
  author?: SbUser | null;
  /** Only messages that mention you. */
  mine?: boolean;
  /** ms since the epoch. */
  after?: number | null;
  before?: number | null;
  oldest?: boolean;
}

/** A day typed as 2026-12-23 (or 2026/12/23): its start in local time, or null. */
export function parseDay(t: string): number | null {
  const m = /^\s*(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\s*$/.exec(t);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // 2026-02-31 would roll over into March.
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d.getTime() : null;
}

/** The person a search filter names: by username, nickname or shown name, exact first, then the start of one. */
export function findPerson(s: Pick<SbState, 'users' | 'members'>, guildId: string, typed: string): SbUser | null {
  const q = typed.trim().replace(/^@/, '').toLowerCase();
  if (!q) return null;
  const all = Object.values(s.members[guildId] ?? {}).map((m) => ({ u: m.user, names: [m.user.username, m.nick, m.user.display_name] }));
  const seen = new Set(all.map((x) => x.u.id));
  for (const u of Object.values(s.users)) if (!seen.has(u.id)) all.push({ u, names: [u.username, u.display_name, null] });
  const match = (f: (n: string) => boolean) => all.find((x) => x.names.some((n) => !!n && f(n.toLowerCase())))?.u;
  return match((n) => n === q) ?? match((n) => n.startsWith(q)) ?? null;
}

/** Results per search page (what the backend asks the instance for). */
export const SEARCH_PAGE = 25;

// ---- Custom emoji ----

/** `:name:` typed in a message → the emoji: a server's own (this server's first), else the standard one. Code is left alone. */
export function applyEmoji(text: string, guilds: SbGuild[], here?: string | null): string {
  let byName: Map<string, SbEmoji> | null = null;
  return emojiText(text, (name) => {
    if (!byName) {
      byName = new Map();
      for (const g of [...guilds].sort((a, b) => Number(b.id === here) - Number(a.id === here))) for (const e of g.emojis ?? []) if (!byName.has(e.name)) byName.set(e.name, e);
    }
    const e = byName.get(name);
    return e && `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>`;
  });
}

/** Public servers a search leaves: by name, description or category. */
export function findPublic(list: SbPublicGuild[], query: string): SbPublicGuild[] {
  const q = query.trim().toLowerCase();
  return q ? list.filter((g) => [g.name, g.description, g.category].some((x) => x?.toLowerCase().includes(q))) : list;
}

/** Where a link into this instance points (`https://…/channels/<server or @me>/<channel>/<message>`), if you can see it here. */
export function sbPlace(s: Pick<SbState, 'guilds' | 'dms'>, url: string): { guild: string | null; channel: string; message: string | null; label: string } | null {
  const m = /^https?:\/\/[^/\s]+\/channels\/(@me|\d+)\/(\d+)(?:\/(\d+))?\/?$/.exec(url);
  if (!m) return null;
  if (m[1] === '@me') {
    const d = s.dms.find((x) => x.id === m[2]);
    return d ? { guild: null, channel: d.id, message: m[3] ?? null, label: dmTitle(d) } : null;
  }
  const c = s.guilds.find((g) => g.id === m[1])?.channels?.find((x) => x.id === m[2]);
  return c ? { guild: m[1], channel: c.id, message: m[3] ?? null, label: `#${c.name ?? 'channel'}` } : null;
}

/** One emoji to offer while its name is typed. */
export interface EmojiHint {
  name: string;
  /** A standard emoji… */
  emoji?: string;
  /** …or a server's own. */
  id?: string;
}

/** What `:thu` could become: this server's emoji, your other servers', then the standard ones, best fits first. */
export function emojiHints(q: string, guilds: SbGuild[], here?: string | null, limit = 6): EmojiHint[] {
  const own: { h: EmojiHint; fit: number }[] = [];
  const seen = new Set<string>();
  for (const g of [...guilds].sort((a, b) => Number(b.id === here) - Number(a.id === here)))
    for (const e of g.emojis ?? []) {
      const fit = emojiFit(e.name, q);
      // Of two with one name, the first is what sending it gives.
      if (fit < 0 || seen.has(e.name)) continue;
      seen.add(e.name);
      own.push({ h: { name: e.name, id: e.id }, fit });
    }
  const std = findEmoji(q, limit).map((e) => ({ h: { name: e.names.find((n) => emojiFit(n, q) >= 0) ?? e.names[0], emoji: e.emoji }, fit: Math.max(0, Math.min(...e.names.map((n) => (emojiFit(n, q) < 0 ? 3 : emojiFit(n, q))))) }));
  return [...own, ...std]
    .sort((a, b) => a.fit - b.fit)
    .slice(0, limit)
    .map((x) => x.h);
}

/** Files named SPOILER_… are covered until tapped. */
export const isSpoiler = (a: SbAttachment) => /^SPOILER_/.test(a.filename);

/** A guild's custom emoji by id (for reactions and emoji-only messages). */
export function guildEmoji(g: SbGuild | undefined, id: string): SbEmoji | undefined {
  return g?.emojis?.find((e) => e.id === id);
}

/** A message that is only custom emoji (up to 27, as Discord shows large), or null. */
/** One emoji of a message shown large: a custom one (an image) or a unicode one (text). */
export type JumboEmoji = { name: string; id: string; animated: boolean } | { text: string };

/** Code points that are emoji by themselves (no `\p{…}` in Lynx's regex engine, so by range). */
function emojiBase(c: number): boolean {
  return (
    (c >= 0x1f000 && c <= 0x1faff) ||
    (c >= 0x2600 && c <= 0x27bf) ||
    (c >= 0x2300 && c <= 0x23ff) ||
    (c >= 0x2b00 && c <= 0x2bff) ||
    (c >= 0x2190 && c <= 0x21ff) ||
    (c >= 0x25a0 && c <= 0x25ff) ||
    (c >= 0x2934 && c <= 0x2935) ||
    c === 0x00a9 || c === 0x00ae || c === 0x203c || c === 0x2049 || c === 0x2122 || c === 0x2139 ||
    c === 0x24c2 || c === 0x3030 || c === 0x303d || c === 0x3297 || c === 0x3299
  );
}

/** Code points that join the emoji before them: ZWJ, variation selectors, skin tones, keycaps, tags. */
function emojiJoin(c: number): boolean {
  return c === 0x200d || c === 0xfe0f || c === 0xfe0e || c === 0x20e3 || (c >= 0x1f3fb && c <= 0x1f3ff) || (c >= 0xe0020 && c <= 0xe007f);
}

/** `text` split into emoji, or null if anything else is in it. */
function unicodeEmoji(text: string): string[] | null {
  const cps = Array.from(text);
  const out: string[] = [];
  for (let i = 0; i < cps.length; i++) {
    const c = cps[i].codePointAt(0) ?? 0;
    const prev = out.length ? out[out.length - 1] : '';
    const afterZwj = prev.endsWith('\u200d');
    const regional = c >= 0x1f1e6 && c <= 0x1f1ff;
    // A keycap: 0-9, # or * followed by (FE0F and) 20E3.
    const keycap = (c >= 0x30 && c <= 0x39) || c === 0x23 || c === 0x2a;
    if (keycap) {
      const n1 = cps[i + 1]?.codePointAt(0);
      const n2 = cps[i + 2]?.codePointAt(0);
      if (n1 === 0x20e3 || (n1 === 0xfe0f && n2 === 0x20e3)) {
        out.push(cps[i]);
        continue;
      }
      return null;
    }
    if (emojiJoin(c)) {
      if (!out.length) return null;
      out[out.length - 1] += cps[i];
    } else if (afterZwj && emojiBase(c)) {
      out[out.length - 1] += cps[i];
    } else if (regional && prev.length === 2 && (prev.codePointAt(0) ?? 0) >= 0x1f1e6 && (prev.codePointAt(0) ?? 0) <= 0x1f1ff) {
      // The second letter of a flag.
      out[out.length - 1] += cps[i];
    } else if (emojiBase(c)) {
      out.push(cps[i]);
    } else {
      return null;
    }
  }
  return out;
}

/**
 * A message of only emoji (custom and unicode, up to 27, spaces between allowed) is shown large,
 * as in Discord. Otherwise null.
 */
export function emojiOnly(content: string): JumboEmoji[] | null {
  const t = content.trim();
  if (!t || t.length > 2000) return null;
  const out: JumboEmoji[] = [];
  const re = /<(a?):(\w{1,64}):(\d{1,20})>/g;
  let at = 0;
  const between = (chunk: string): boolean => {
    for (const word of chunk.split(/\s+/)) {
      if (!word) continue;
      const list = unicodeEmoji(word);
      if (!list) return false;
      for (const e of list) out.push({ text: e });
    }
    return true;
  };
  for (let x = re.exec(t); x; x = re.exec(t)) {
    if (!between(t.slice(at, x.index))) return null;
    out.push({ name: x[2], id: x[3], animated: x[1] === 'a' });
    at = x.index + x[0].length;
  }
  if (!between(t.slice(at))) return null;
  return out.length && out.length <= 27 ? out : null;
}

// ---- Channel permission overwrites ----

/** What a channel overwrite can set, by bit index (some are above 32 bits). See `overwritePerms`. */
export const OVERWRITE_PERMS: { index: number; label: string }[] = [
  { index: 10, label: 'View channel' },
  { index: 20, label: 'Join the voice channel' },
  { index: 21, label: 'Speak' },
  { index: 11, label: 'Send messages' },
  { index: 16, label: 'Read message history' },
  { index: 6, label: 'Add reactions' },
  { index: 15, label: 'Attach files' },
  { index: 14, label: 'Embed links' },
  { index: 17, label: 'Mention @everyone' },
  { index: 13, label: 'Manage messages' },
  { index: CREATE_PUBLIC_THREADS, label: 'Create threads' },
  { index: PIN_MESSAGES, label: 'Pin messages' },
  { index: 4, label: 'Manage channel' },
];

export type Tri = 'allow' | 'inherit' | 'deny';

const big = (x: string | null | undefined): bigint => {
  try {
    return /^\d{1,40}$/.test(x ?? '') ? BigInt(x!) : BigInt(0);
  } catch {
    return BigInt(0);
  }
};

/** One permission's setting in an overwrite. */
export function overwriteBit(o: Pick<SbOverwrite, 'allow' | 'deny'>, index: number): Tri {
  const m = BigInt(1) << BigInt(index);
  if ((big(o.deny) & m) !== BigInt(0)) return 'deny';
  if ((big(o.allow) & m) !== BigInt(0)) return 'allow';
  return 'inherit';
}

/** The overwrite with one permission changed. */
export function withOverwriteBit(o: Pick<SbOverwrite, 'allow' | 'deny'>, index: number, v: Tri): { allow: string; deny: string } {
  const m = BigInt(1) << BigInt(index);
  let allow = big(o.allow) & ~m;
  let deny = big(o.deny) & ~m;
  if (v === 'allow') allow |= m;
  if (v === 'deny') deny |= m;
  return { allow: allow.toString(), deny: deny.toString() };
}

/** An overwrite's label: the role or member it applies to. */
export function overwriteName(s: Pick<SbState, 'users' | 'members'>, g: SbGuild, o: SbOverwrite): string {
  if (o.kind === 0) return o.id === g.id ? '@everyone' : g.roles?.find((r) => r.id === o.id)?.name ?? 'Deleted role';
  const u = s.users?.[o.id] ?? s.members[g.id]?.[o.id]?.user;
  return u ? userName(u) : 'A member';
}

export function dmAvatar(s: SbState, c: SbChannel) {
  const r = c.recipients[0];
  return r ? { id: r.id, src: s.images[`u:${r.id}`] } : { id: c.id };
}

// ---- Voice ----

const othersIn = (s: Pick<SbState, 'voice' | 'me'>, channelId: string) => Object.values(s.voice).some((v) => v.channel_id === channelId && v.user_id !== s.me?.id);

function missed(s: SbState): SbState {
  const who = s.users[s.ring?.userId ?? ''];
  return addNotice({ ...s, ring: null }, 'sb_missed', `Missed call from ${who ? userName(who) : 'someone'}.`);
}

/** Spacebar has no ringing: someone going into voice in a direct message is a call. */
function ringing(s: SbState, v: SbVoiceState, was: string | null): SbState {
  const to = v.channel_id ?? null;
  if (v.user_id === s.me?.id) return s.ring && to === s.ring.channelId ? { ...s, ring: null } : s;
  if (s.ring && was === s.ring.channelId && to !== was && !othersIn(s, was)) return missed(s);
  if (!to || to === was || s.ring || s.call?.channelId === to || !s.dms.some((d) => d.id === to)) return s;
  // Others are in it already (then it rang before), or you are, on another device.
  if (Object.values(s.voice).some((x) => x.channel_id === to && x.user_id !== v.user_id)) return s;
  if (s.relationships[v.user_id]?.kind === 2 || isMuted(s, to, HOME)) return s;
  return { ...s, ring: { channelId: to, userId: v.user_id, at: Date.now() } };
}

/** Alone in a direct message's call: nobody has picked up yet, or everyone else left. */
export function waitingFor(s: Pick<SbState, 'call' | 'voice' | 'me'>): 'answer' | 'others' | null {
  if (!s.call || s.call.guildId || othersIn(s, s.call.channelId)) return null;
  return s.call.met ? 'others' : 'answer';
}

/** `id:percent,…` as saved in the settings. */
export function readVolumes(text?: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const part of (text ?? '').split(',')) {
    const [id, n] = part.split(':');
    const v = Number(n);
    if (/^\d{1,20}$/.test(id) && v >= 0 && v <= 200) out[id] = v;
  }
  return out;
}

/** The newest twenty choices (what the hosts take); "as they come" isn't kept. */
export function writeVolumes(old: string | undefined, id: string, percent: number): string | undefined {
  const all = Object.entries(readVolumes(old)).filter(([k]) => k !== id);
  // (Object keys that look like numbers sort by size, so the order is the text's.)
  const order = (old ?? '').split(',').map((x) => x.split(':')[0]);
  all.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
  if (percent !== 100) all.push([id, percent]);
  return all.slice(-20).map(([k, v]) => `${k}:${v}`).join(',') || undefined;
}

/** Who is in a voice channel, by name. People you can't put a name to yet show as such. */
export function inVoice(s: Pick<SbState, 'voice' | 'users' | 'members'>, guildId: string | null, channelId: string): { user: SbUser; name: string; state: SbVoiceState }[] {
  return Object.values(s.voice)
    .filter((v) => v.channel_id === channelId)
    .map((state) => {
      const user = s.users[state.user_id] ?? s.members[guildId ?? '']?.[state.user_id]?.user;
      return user ? { user, name: memberName(s, guildId, user), state } : { user: { id: state.user_id, username: 'Someone' }, name: 'Someone', state };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || idCmp(a.user.id, b.user.id));
}

/** Whether you may join (the instance doesn't check this itself), and whether you may talk there. */
export function voiceAccess(s: Pick<SbState, 'me' | 'members'>, g: SbGuild, c: SbChannel): { join: boolean; speak: boolean } {
  const join = can(s, g, c, P.VIEW_CHANNEL) && can(s, g, c, P.CONNECT);
  return { join, speak: join && can(s, g, c, P.SPEAK) };
}

/** After tapping the microphone: talking again also means hearing again. */
export const tapMic = (m: { muted: boolean; deafened: boolean }) => (m.deafened || m.muted ? { muted: false, deafened: false } : { muted: true, deafened: false });
/** After tapping the headphones: the microphone goes back to how it was. */
export const tapDeafen = (m: { muted: boolean; deafened: boolean }) => ({ muted: m.muted, deafened: !m.deafened });

export const CALL_LABEL: Record<SbCallState, string> = { joining: 'Joining…', connecting: 'Connecting…', connected: 'In voice', reconnecting: 'Reconnecting…' };

export function troubleText(t: SbVoiceTrouble, phone: boolean): string {
  if (t === 'no_speakers') return "Arkta can't play sound: no speakers or headphones work.";
  if (t === 'denied') return 'Arkta may not use the microphone, so nobody hears you. Allow it in the system settings, then unmute.';
  if (t === 'silent_microphone') return phone ? 'Your microphone gives no sound. Another app may be using it.' : 'Your microphone gives no sound. Check that the system lets Arkta use it, or pick another one.';
  return 'No microphone works, so nobody hears you.';
}

const VOICE_ONLY = [20, 21];
/** The permissions that mean something in a kind of channel. */
export const overwritePerms = (kind: number) =>
  OVERWRITE_PERMS.filter((x) => (kind === 4 ? true : kind === VOICE ? VOICE_ONLY.includes(x.index) || [10, 4].includes(x.index) : !VOICE_ONLY.includes(x.index)));
