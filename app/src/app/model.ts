// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// UI state model. Pure reducer: every backend event and user action goes
// through `reduce`, which keeps the view logic testable.

import { mdPlain } from './markdown';
import {
  bare,
  type AddressInfo,
  type BackendEvent,
  type Bookmark,
  type ConnState,
  type Contact,
  type DirectoryItem,
  type E2ee,
  type HistoryItem,
  type OmemoChat,
  type MyShow,
  type ReplyRef,
  type SbVoiceTrouble,
  type XCallState,
  type ReplyTo,
  type RoomInfo,
  type RoomStatus,
  type SavedMsg,
  type Show,
  type XAttachment,
} from './xmpp';

export type Kind = 'dm' | 'room';

export interface Msg {
  key: string;
  /** DM: bare JID of the sender. Room: occupant nick. */
  sender: string;
  own: boolean;
  body: string;
  ts: number;
  /** `delivered`: the recipient's client confirmed it (XEP-0184). */
  status: 'pending' | 'sent' | 'delivered' | 'failed' | 'received';
  id?: string | null;
  /** Server archive id (history loaded with XEP-0313). */
  aid?: string | null;
  delayed?: boolean;
  /** Corrected by its sender (XEP-0308). `id` stays the original's id. */
  edited?: boolean;
  /** What it replies to (XEP-0461). */
  reply?: ReplyRef | null;
  /** Rooms: the id the room gave it (XEP-0359), which replies point at. */
  sid?: string | null;
  /** Rooms: the sender's stable id (XEP-0421), when the room adds one. */
  occ?: string | null;
  /** A shared file (XEP-0066 link, e.g. uploaded with XEP-0363). */
  attachment?: XAttachment | null;
  /** Reactions (XEP-0444) by sender: bare JID in DMs, nick in rooms. */
  reactions?: Record<string, string[]>;
  /** Deleted by its sender (XEP-0424). */
  retracted?: boolean;
  /** From the history saved on this computer. */
  cached?: boolean;
  /** OMEMO end-to-end encryption (absent: not end-to-end encrypted). */
  e2ee?: E2ee | null;
  /** Not a message: they called and you didn't answer. */
  missedCall?: boolean;
}

/** Whether a conversation id is a room occupant's private conversation (`room@service/nick`). */
export const isPm = (id: string) => id.includes('/');

/** The id a reaction or retraction points at: the room's id in rooms, the message id elsewhere. */
export const refId = (m: Msg, room: boolean) => (room ? m.sid ?? null : m.id ?? null);

/** Who you are as a reactor in this conversation. */
export function meIn(s: State, chat: string): string {
  return s.chats[chat]?.kind === 'room' || s.rooms[chat] ? s.rooms[chat]?.nick ?? '' : bare(s.myJid);
}

/** Reactions grouped by emoji, in first-seen order. */
export function reactionList(m: Msg, me: string): { emoji: string; count: number; mine: boolean }[] {
  const out: { emoji: string; count: number; mine: boolean }[] = [];
  for (const [who, list] of Object.entries(m.reactions ?? {})) {
    for (const e of list) {
      let r = out.find((x) => x.emoji === e);
      if (!r) out.push((r = { emoji: e, count: 0, mine: false }));
      r.count++;
      if (who === me) r.mine = true;
    }
  }
  return out;
}

/** Your reactions with `emoji` added or removed (the full set is what gets sent). */
export function toggleReaction(m: Msg, me: string, emoji: string): string[] {
  const mine = m.reactions?.[me] ?? [];
  return mine.includes(emoji) ? mine.filter((e) => e !== emoji) : [...mine, emoji].slice(-20);
}

/** What a message says in a list or a notification (files and deletions in words). */
export function msgText(m: Pick<Msg, 'body' | 'attachment' | 'retracted'>): string {
  if (m.retracted) return 'Message deleted';
  if (m.attachment && (!m.body.trim() || m.body.trim() === m.attachment.url)) return `📎 ${m.attachment.name ?? 'File'}`;
  return mdPlain(m.body, true);
}

const IMAGE_RE = /\.(png|jpe?g|gif|webp)$/i;
/** Whether a shared file is shown as a picture. */
export function isImage(a: XAttachment): boolean {
  return !!a.mime?.startsWith('image/') || IMAGE_RE.test(a.name ?? '') || IMAGE_RE.test(a.url.split(/[?#]/)[0]);
}

function hostOf(url: string): string {
  const m = /^https:\/\/([^/?#:@]+)/i.exec(url);
  return m ? m[1].toLowerCase() : '';
}

const under = (host: string, domain: string) => !!domain && (host === domain || host.endsWith(`.${domain}`));

/**
 * Pictures load by themselves only from places tied to the conversation: the
 * sender's domain, your own server's, or the room's service (and the domain it
 * belongs to). Anything else waits for a click, so a link can't learn you read it.
 */
export function mediaAutoload(url: string, o: { own: string; sender?: string; roomService?: string }): boolean {
  const h = hostOf(url);
  if (!h) return false;
  const domains = [o.own, o.sender, o.roomService, o.roomService && o.roomService.split('.').length > 2 ? o.roomService.slice(o.roomService.indexOf('.') + 1) : ''];
  return domains.some((d) => under(h, (d ?? '').toLowerCase()));
}

/** Messages matching a search (text or file name), oldest first. */
export function searchMsgs(msgs: Msg[], query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return msgs.filter((m) => !m.retracted && (m.body.toLowerCase().includes(q) || (m.attachment?.name ?? '').toLowerCase().includes(q))).map((m) => m.key);
}

/** Saved messages merged into a conversation, minus ones already shown. */
export function mergeCached(list: Msg[], items: SavedMsg[], room: boolean): Msg[] {
  let out = list;
  for (const m of items) {
    const dup = out.some(
      (x) =>
        (!!m.aid && x.aid === m.aid) ||
        (!!m.sid && x.sid === m.sid) ||
        (!!m.id && x.id === m.id && x.own === m.own) ||
        (x.own === m.own && x.sender === m.sender && x.body === m.body && Math.abs(x.ts - m.ts) < 120000)
    );
    if (dup) continue;
    out = insertSorted(out, {
      key: `k-${nextSeq()}`,
      sender: m.sender,
      own: m.own,
      body: m.body,
      ts: m.ts,
      status: m.own ? 'sent' : 'received',
      id: m.id ?? null,
      aid: m.aid ?? null,
      sid: room ? m.sid ?? null : null,
      occ: m.occ ?? null,
      delayed: true,
      cached: true,
      edited: !!m.edited,
      retracted: !!m.retracted,
      reply: m.reply ?? null,
      attachment: m.attachment ?? null,
      reactions: m.reactions && Object.keys(m.reactions).length ? m.reactions : undefined,
      e2ee: m.e2ee ?? null,
    });
  }
  return out;
}

/** Set one person's reactions on the message `id` points at. */
function setReactions(list: Msg[], room: boolean, id: string, who: string, emojis: string[]): Msg[] | null {
  const i = list.findIndex((m) => refId(m, room) === id);
  if (i < 0 || list[i].retracted) return null;
  const reactions = { ...(list[i].reactions ?? {}) };
  if (emojis.length) reactions[who] = emojis;
  else delete reactions[who];
  const out = list.slice();
  out[i] = { ...out[i], reactions };
  return out;
}

const RETRACTED: Partial<Msg> = { retracted: true, body: '', attachment: null, reactions: undefined, reply: null };

/** The message a reply points at, if it's loaded. */
export function findReply(msgs: Msg[], ref: ReplyRef | null | undefined): Msg | undefined {
  if (!ref) return undefined;
  return msgs.find((m) => m.sid === ref.id || m.id === ref.id || m.aid === ref.id);
}

/**
 * Only your most recent message can be corrected (XEP-0308), once the server
 * has it (it needs its id), and only while you can send.
 */
export function canEdit(msgs: Msg[], m: Msg): boolean {
  if (!m.own || !m.id || (m.status !== 'sent' && m.status !== 'delivered')) return false;
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].own) return msgs[i].key === m.key;
  return false;
}

/** The reference sent with a reply. Rooms point at the room's id for the message when there is one. */
export function replyTo(m: Msg, kind: Kind, chat: string, myJid: string): ReplyTo | null {
  const id = kind === 'room' ? m.sid ?? m.id : m.id;
  if (!id) return null;
  const to = kind === 'room' ? `${chat}/${m.sender}` : m.own ? myJid.split('/')[0] : m.sender;
  return { id, to, quote: m.body };
}

/**
 * Apply a correction to the message it names, if `same` says the sender is the
 * one who wrote it. Returns null when there is no such message (the caller then
 * shows the correction as a message of its own).
 */
function applyEdit(list: Msg[], replace: string, body: string, same: (m: Msg) => boolean): Msg[] | null {
  const i = list.findIndex((m) => m.id === replace && same(m));
  if (i < 0) return null;
  const out = list.slice();
  out[i] = { ...out[i], body, edited: true };
  return out;
}

/** Server history (XEP-0313) for one conversation. */
export interface ChatHistory {
  loading: boolean;
  /** Nothing older to load (or the server has no archive). */
  complete: boolean;
  error?: string | null;
  /** Archive id of the oldest loaded message: "Load earlier" pages back from it. */
  oldest?: string | null;
}

export interface Chat {
  kind: Kind;
  messages: Msg[];
  /** Messages not seen yet (the row turns bold). */
  unread: number;
  /** Of those, the ones that ping you: every DM, and room messages naming your nick (the number badge). */
  mentions: number;
  /** Set once server history has been asked for. */
  history?: ChatHistory;
}

export interface Occupant {
  nick: string;
  jid?: string | null;
  role: string;
  affiliation: string;
  isSelf: boolean;
}

export interface Room {
  status: RoomStatus | 'idle';
  nick?: string | null;
  name?: string | null;
  subject?: string | null;
  occupants: Record<string, Occupant>;
  error?: string | null;
  /** XMPP condition of the last join error, drives the inline fix. */
  errorCondition?: string | null;
  info?: RoomInfo | null;
  /** Password from an invite or the join form; memory only. */
  password?: string | null;
}

export interface Invite {
  room: string;
  from: string;
  reason?: string | null;
  password?: string | null;
}

/** Someone asking to see your presence. */
export interface ContactRequest {
  jid: string;
  status?: string | null;
}

export interface Notice {
  id: number;
  code: string;
  message: string;
  /** Playing its exit animation; removed shortly after. */
  closing?: boolean;
}

export interface State {
  conn: ConnState;
  myJid: string;
  signedIn: boolean;
  busy: boolean;
  loginError: string;
  /** Sign-in steps reported by the backend for the current attempt. */
  loginSteps: string[];
  backendVersion: string;
  contacts: Contact[];
  presence: Record<string, { show: Show; status?: string | null }>;
  avatars: Record<string, string | null>;
  chats: Record<string, Chat>;
  rooms: Record<string, Room>;
  bookmarks: Bookmark[];
  active: string | null;
  notices: Notice[];
  /** Pending (null) and finished address lookups by request id. */
  lookups: Record<string, AddressInfo | null>;
  /** MUC services found by disco; null until discovery has answered. */
  roomServices: string[] | null;
  /** Public rooms per MUC service; null while loading. */
  directory: Record<string, DirectoryItem[] | null>;
  /** Why a service's room list could not be loaded (cleared on retry). */
  directoryError: Record<string, string>;
  /** Address lookups still waiting, by request id → address. */
  lookupJids: Record<string, string>;
  /** Contact requests waiting for an answer. */
  requests: ContactRequest[];
  /** The XMPP screens are showing. When they're not (Spacebar is), messages
   *  in the open conversation still count as unread. */
  visible: boolean;
  invites: Invite[];
  /** Your own availability and status message, as last sent. */
  myShow: MyShow;
  myStatus: string | null;
  /** Who is typing to you (bare JID → when the notice expires, ms). */
  typing: Record<string, number>;
  /** Rooms the user removed. Late events for them (the server's "you left"
   *  presence, a last message) are ignored until the user joins again. */
  forgotten: string[];
  /** Shared pictures by link: absent = not asked for, null = loading, '' = no preview. */
  media: Record<string, string | null>;
  /** Saved room history waiting for its room to be listed (bookmarks arrive after sign-in). */
  pendingCache: Record<string, SavedMsg[]>;
  /** This device's OMEMO identity (null until signed in), or why OMEMO is off. */
  omemoOwn: { deviceId: number | null; fingerprint: string | null; error: string | null; locked?: boolean } | null;
  /** OMEMO state of 1:1 chats, by bare JID (lower case). */
  omemo: Record<string, OmemoChat>;
  call: XCall | null;
  callSpeaking: { me: boolean; them: boolean };
  /** Your microphone off, and hearing nobody. Every call starts with both on. */
  callMic: { muted: boolean; deafened: boolean };
}

/** Your XMPP call. */
export interface XCall {
  state: XCallState;
  jid: string;
  incoming: boolean;
  /** They called with a picture, which Arkta doesn't show. */
  video: boolean;
  /** Connected since. */
  since?: number;
  trouble?: SbVoiceTrouble | null;
  peerMuted?: boolean;
}

export const X_CALL_LABEL: Record<XCallState, string> = {
  calling: 'Calling…',
  ringing: 'Ringing…',
  incoming: 'Calling you',
  connecting: 'Connecting…',
  connected: 'In a call',
  reconnecting: 'Reconnecting…',
};

const NOT_CALLING = { call: null, callSpeaking: { me: false, them: false }, callMic: { muted: false, deafened: false } };

export const initialState: State = {
  ...NOT_CALLING,
  conn: 'disconnected',
  myJid: '',
  signedIn: false,
  busy: false,
  loginError: '',
  loginSteps: [],
  backendVersion: '',
  contacts: [],
  presence: {},
  avatars: {},
  chats: {},
  rooms: {},
  bookmarks: [],
  active: null,
  notices: [],
  lookups: {},
  roomServices: null,
  directory: {},
  directoryError: {},
  lookupJids: {},
  requests: [],
  visible: true,
  invites: [],
  myShow: 'online',
  myStatus: null,
  typing: {},
  forgotten: [],
  media: {},
  pendingCache: {},
  omemoOwn: null,
  omemo: {},
};

export type Action =
  | { t: 'event'; ev: BackendEvent }
  | { t: 'signin' }
  | { t: 'loginError'; message: string }
  | { t: 'signout' }
  | { t: 'open'; id: string; kind: Kind }
  | { t: 'close' }
  | { t: 'callMic'; muted: boolean; deafened: boolean }
  | { t: 'outgoing'; chat: string; msg: Msg }
  | { t: 'failed'; key: string }
  /** You corrected one of your messages (sent with `replace`). */
  | { t: 'edit'; key: string; body: string }
  /** Your full set of reactions to a message (sent with `send_reaction`). */
  | { t: 'react'; chat: string; key: string; emojis: string[] }
  /** You deleted one of your messages for everyone. */
  | { t: 'retract'; key: string }
  /** A shared picture was asked for. */
  | { t: 'mediaLoading'; key: string }
  | { t: 'joining'; room: string; nick: string; password?: string }
  | { t: 'lookup'; id: string; jid: string }
  | { t: 'visible'; on: boolean }
  | { t: 'answerRequest'; jid: string }
  | { t: 'browse'; service: string }
  | { t: 'dismissInvite'; room: string }
  | { t: 'leave'; room: string; forget: boolean }
  | { t: 'notice'; code: string; message: string }
  /** A history page was asked for (`before`: older than this archive id). */
  | { t: 'historyLoading'; id: string }
  /** Drop typing notices that have run out. */
  | { t: 'tick'; now: number }
  | { t: 'dismiss'; id: number }
  | { t: 'closing'; id: number }
  | { t: 'replace'; state: State };

let seq = 0;
export const nextSeq = () => ++seq;

const LOGIN_CODES = ['auth', 'tls', 'network', 'dns', 'invalid_input', 'protocol', 'backend', 'no_saved_password', 'keychain'];

/** Messages kept per XMPP conversation (newest). Older ones can be loaded
 *  again from the server archive where there is one. */
export const KEEP_XMPP = 500;
/** With server history loaded (you asked for older pages), keep more. */
export const KEEP_HISTORY = 2000;
/** A typing notice with no follow-up stops showing after this long. */
export const TYPING_MS = 30000;

function withChat(s: State, id: string, kind: Kind, f: (c: Chat) => Chat): State {
  const c = s.chats[id] ?? { kind, messages: [], unread: 0, mentions: 0 };
  let n = f(c);
  const cap = n.history ? KEEP_HISTORY : KEEP_XMPP;
  if (n.messages.length > cap) {
    const messages = n.messages.slice(-cap);
    // Older pages were dropped: page back from the oldest one still here.
    const history = n.history ? { ...n.history, complete: false, oldest: messages.find((m) => m.aid)?.aid ?? null } : undefined;
    n = { ...n, messages, history };
  }
  return { ...s, chats: { ...s.chats, [id]: n } };
}

/** History items as messages, minus ones already shown (live copies, carbons, room join history). */
export function mergeHistory(list: Msg[], items: HistoryItem[], room = false): Msg[] {
  let out = list;
  for (const h of items) {
    if (h.replace) {
      const fixed = applyEdit(out, h.replace, h.body, (m) => m.own === h.own && m.sender === h.sender);
      if (fixed) {
        out = fixed;
        continue;
      }
    }
    const dup = out.some(
      (m) =>
        m.aid === h.id ||
        // A room's archive id is its stanza id, which saved messages keep.
        (room && m.sid === h.id) ||
        (!!h.msg_id && m.id === h.msg_id && m.own === h.own) ||
        (m.own === h.own && m.sender === h.sender && m.body === h.body && Math.abs(m.ts - h.timestamp) < 120000)
    );
    if (dup) {
      // Remember the archive id on the copy we have, so paging back works from it.
      out = out.map((m) => (!m.aid && ((!!h.msg_id && m.id === h.msg_id && m.own === h.own) || (m.own === h.own && m.body === h.body && Math.abs(m.ts - h.timestamp) < 120000)) ? { ...m, aid: h.id } : m));
      continue;
    }
    out = insertSorted(out, {
      key: `h-${h.id}`,
      sender: h.sender,
      own: h.own,
      body: h.body,
      ts: h.timestamp,
      status: h.own ? 'sent' : 'received',
      id: h.msg_id,
      aid: h.id,
      // A room's archive id is the id the room gave the message.
      sid: room ? h.id : null,
      delayed: true,
      edited: !!h.replace,
      reply: h.reply ?? null,
      attachment: h.attachment ?? null,
      e2ee: h.e2ee ?? null,
    });
  }
  return out;
}

/** Pictures kept in memory (data URIs can be large); the oldest go first. */
const KEEP_MEDIA = 60;

/** Merge saved history that was waiting for this room. */
function takeCache(s: State, room: string): State {
  const items = s.pendingCache[room];
  if (!items) return s;
  const { [room]: _done, ...pendingCache } = s.pendingCache;
  return withChat({ ...s, pendingCache }, room, 'room', (c) => ({ ...c, messages: mergeCached(c.messages, items, true) }));
}

function patchMsg(s: State, key: string, patch: Partial<Msg>): State {
  for (const [id, c] of Object.entries(s.chats)) {
    const i = c.messages.findIndex((m) => m.key === key);
    if (i >= 0) {
      const messages = c.messages.slice();
      messages[i] = { ...messages[i], ...patch };
      return { ...s, chats: { ...s.chats, [id]: { ...c, messages } } };
    }
  }
  return s;
}

function addNotice(s: State, code: string, message: string): State {
  return { ...s, notices: [...s.notices.slice(-2), { id: nextSeq(), code, message }] };
}

function room(s: State, id: string): Room {
  return s.rooms[id] ?? { status: 'idle', occupants: {} };
}

function insertSorted(list: Msg[], m: Msg): Msg[] {
  // History arrives with older timestamps; keep the timeline chronological.
  if (list.length === 0 || list[list.length - 1].ts <= m.ts) return [...list, m];
  const out = list.slice();
  let i = out.length;
  while (i > 0 && out[i - 1].ts > m.ts) i--;
  out.splice(i, 0, m);
  return out;
}

function escapeRe(t: string): string {
  return t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whether a room message names `nick` as a whole word (case-insensitive). */
export function mentionsNick(body: string, nick: string | null | undefined): boolean {
  const n = (nick ?? '').trim();
  if (!n) return false;
  // Word characters include letters outside ASCII; no `u` flag, which not every JS engine Lynx uses handles.
  const w = '\\w\\u00C0-\\uFFFF';
  return new RegExp(`(^|[^${w}])${escapeRe(n)}($|[^${w}])`, 'i').test(body);
}

/** Whether the open conversation is really in front of the user. */
const reading = (s: State, id: string) => s.visible && s.active === id;

/** Conversations with something that pings you (for the Spacebar side's "XMPP" dot). */
export function xmppPings(s: State): number {
  return Object.values(s.chats).reduce((n, c) => n + c.mentions, 0) + s.requests.length + s.invites.length;
}

const FORGETTABLE = new Set(['room_state', 'occupant', 'room_message', 'room_subject', 'room_info', 'error']);

function onEvent(s: State, ev: BackendEvent): State {
  // Spacebar has its own state (sbmodel.ts).
  if (ev.type.startsWith('sb_') || (ev.type === 'error' && ev.code.startsWith('sb_'))) return s;
  if (ev.type === 'login_progress') return { ...s, loginSteps: [...s.loginSteps.slice(-19), ev.step] };
  if (FORGETTABLE.has(ev.type) && 'room' in ev && typeof ev.room === 'string' && s.forgotten.includes(ev.room)) {
    // A failed send to a room still needs its bubble marked.
    if (ev.type === 'error' && ev.client_id) return patchMsg(s, ev.client_id, { status: 'failed' });
    return s;
  }
  switch (ev.type) {
    case 'ready':
      // A restarted backend is back: its "stopped unexpectedly" notice is out of date.
      return { ...s, backendVersion: ev.version, notices: s.notices.filter((n) => n.code !== 'backend') };
    case 'pong':
      return { ...s, backendVersion: ev.version };
    case 'connection_state': {
      let n: State = { ...s, conn: ev.state };
      if (ev.state === 'online') {
        n = { ...n, busy: false, loginError: '', signedIn: true, myJid: ev.jid ?? s.myJid };
      }
      if (ev.state === 'disconnected') {
        n = { ...n, ...NOT_CALLING, busy: false };
        // Rooms are gone with the session; keep history, mark them idle.
        const rooms: Record<string, Room> = {};
        for (const [k, r] of Object.entries(s.rooms)) rooms[k] = { ...r, status: 'idle', occupants: {} };
        n.rooms = rooms;
        // Nobody's presence is known any more (the next session reports it again).
        n.presence = {};
        n.typing = {};
        // Nothing still waiting will be answered: the session (or the whole
        // backend) is gone. Messages a late echo confirms are patched back.
        const chats: Record<string, Chat> = {};
        for (const [k, c] of Object.entries(s.chats)) {
          let x = c.messages.some((m) => m.status === 'pending')
            ? { ...c, messages: c.messages.map((m) => (m.status === 'pending' ? { ...m, status: 'failed' as const } : m)) }
            : c;
          // A history page still loading won't arrive.
          if (x.history?.loading) x = { ...x, history: { ...x.history, loading: false } };
          chats[k] = x;
        }
        n.chats = chats;
        const lookups = { ...s.lookups };
        for (const [id, v] of Object.entries(lookups)) {
          if (v === null) lookups[id] = { request_id: id, jid: s.lookupJids[id] ?? '', kind: 'unknown', note: 'Not connected. Reconnect to check this address.' };
        }
        n.lookups = lookups;
        n.lookupJids = {};
        const directory = { ...s.directory };
        const directoryError = { ...s.directoryError };
        for (const [svc, v] of Object.entries(directory)) {
          if (v === null) {
            delete directory[svc];
            directoryError[svc] = 'Not connected.';
          }
        }
        n.directory = directory;
        n.directoryError = directoryError;
      }
      return n;
    }
    case 'contacts':
      return { ...s, contacts: ev.items };
    case 'presence':
      return { ...s, presence: { ...s.presence, [bare(ev.jid)]: { show: ev.show, status: ev.status } } };
    case 'avatar':
      return { ...s, avatars: { ...s.avatars, [ev.jid]: ev.data ?? null } };
    case 'message_received': {
      // An occupant's private message lives under their full JID.
      const peer = ev.muc_pm ? ev.from : bare(ev.from);
      const own = !!ev.own;
      // A copy we already show (a carbon of a message we have, a repeat delivery).
      if (ev.id && s.chats[peer]?.messages.some((m) => m.id === ev.id && m.own === own)) return s;
      if (ev.replace && s.chats[peer]) {
        // Only the person who wrote a message may correct it.
        const fixed = applyEdit(s.chats[peer].messages, ev.replace, ev.body, (m) => m.own === own);
        if (fixed) {
          const typing = { ...s.typing };
          if (!own) delete typing[peer];
          return withChat({ ...s, typing }, peer, 'dm', (c) => ({ ...c, messages: fixed }));
        }
      }
      const msg: Msg = {
        key: `${own ? 'cc' : 'in'}-${nextSeq()}`,
        sender: own ? bare(s.myJid) : peer,
        own,
        body: ev.body,
        ts: ev.timestamp,
        status: own ? 'sent' : 'received',
        id: ev.id,
        delayed: !!ev.delayed,
        edited: !!ev.replace,
        reply: ev.reply ?? null,
        attachment: ev.attachment ?? null,
        e2ee: ev.e2ee ?? null,
      };
      const typing = { ...s.typing };
      if (!own) delete typing[peer];
      // Sent from your other device: part of the conversation, never new to you.
      const counts = !own && !reading(s, peer);
      return withChat({ ...s, typing }, peer, 'dm', (c) => ({
        ...c,
        // Offline messages carry their send time: keep the timeline in order.
        messages: insertSorted(c.messages, msg),
        unread: !own && reading(s, peer) ? 0 : c.unread + (counts ? 1 : 0),
        mentions: !own && reading(s, peer) ? 0 : c.mentions + (counts ? 1 : 0),
      }));
    }
    case 'x_call': {
      if (ev.state === 'idle') {
        const n: State = { ...s, ...NOT_CALLING };
        return ev.error ? addNotice(n, 'x_call', ev.error) : n;
      }
      const old = s.call?.jid === ev.jid ? s.call : null;
      return {
        ...s,
        ...(old ? {} : NOT_CALLING),
        call: { state: ev.state, jid: ev.jid, incoming: ev.incoming, video: ev.video, trouble: old?.trouble, peerMuted: old?.peerMuted, since: old?.since ?? (ev.state === 'connected' ? Date.now() : undefined) },
        callSpeaking: ev.state === 'connected' ? s.callSpeaking : NOT_CALLING.callSpeaking,
      };
    }
    case 'x_call_speaking':
      return s.call ? { ...s, callSpeaking: { ...s.callSpeaking, [ev.me ? 'me' : 'them']: ev.on } } : s;
    case 'x_call_peer_muted':
      return s.call ? { ...s, call: { ...s.call, peerMuted: ev.on } } : s;
    case 'x_call_trouble':
      return s.call ? { ...s, call: { ...s.call, trouble: ev.what }, callMic: ev.what === 'denied' ? { ...s.callMic, muted: true } : s.callMic } : s;
    case 'x_call_missed': {
      // Someone you don't know can't fill the screen by trying again and again.
      if (!ev.known) {
        const message = `${ev.jid} tried to call you. They aren't one of your contacts, so it didn't ring.`;
        return s.notices.some((n) => n.message === message) ? s : addNotice(s, 'x_call', message);
      }
      const msg: Msg = { key: `call-${nextSeq()}`, sender: ev.jid, own: false, body: 'Missed call', ts: ev.timestamp, status: 'received', missedCall: true };
      const seen = reading(s, ev.jid);
      return withChat(s, ev.jid, 'dm', (c) => ({ ...c, messages: insertSorted(c.messages, msg), unread: seen ? 0 : c.unread + 1, mentions: seen ? 0 : c.mentions + 1 }));
    }
    case 'chat_state': {
      const peer = bare(ev.from);
      const typing = { ...s.typing };
      if (ev.state === 'composing') typing[peer] = Date.now() + TYPING_MS;
      else if (!(peer in typing)) return s;
      else delete typing[peer];
      return { ...s, typing };
    }
    case 'message_delivered': {
      const peer = bare(ev.from);
      const c = s.chats[peer];
      if (!c || !c.messages.some((m) => m.own && m.id === ev.id)) return s;
      return withChat(s, peer, c.kind, (x) => ({
        ...x,
        messages: x.messages.map((m) => (m.own && m.id === ev.id && m.status !== 'failed' ? { ...m, status: 'delivered' as const } : m)),
      }));
    }
    case 'own_presence':
      return { ...s, myShow: ev.show, myStatus: ev.status ?? null };
    case 'history': {
      const id = ev.jid;
      const kind: Kind = s.chats[id]?.kind ?? (s.rooms[id] || ev.room ? 'room' : 'dm');
      return withChat(s, id, kind, (c) => {
        const prev = c.history;
        const messages = mergeHistory(c.messages, ev.messages, kind === 'room');
        const first = ev.messages[0]?.id ?? null;
        return {
          ...c,
          messages,
          history: {
            loading: false,
            // An archive that refused stays "complete": no button that can only fail again.
            complete: ev.complete || !!ev.error || ev.messages.length === 0,
            error: ev.error ?? null,
            oldest: ev.before || !prev?.oldest ? first ?? prev?.oldest ?? null : prev.oldest,
          },
        };
      });
    }
    case 'message_sent':
      return ev.client_id ? patchMsg(s, ev.client_id, { status: 'sent', ts: ev.timestamp, id: ev.id, e2ee: ev.e2ee ?? null, ...(ev.attachment ? { attachment: ev.attachment, body: ev.body } : {}) }) : s;
    case 'omemo_own':
      return { ...s, omemoOwn: { deviceId: ev.device_id ?? null, fingerprint: ev.fingerprint ?? null, error: ev.error ?? null, ...(ev.locked ? { locked: true } : {}) } };
    case 'omemo_chat': {
      const { type: _t, ...chat } = ev;
      return { ...s, omemo: { ...s.omemo, [chat.jid.toLowerCase()]: chat } };
    }
    case 'media': {
      const keys = Object.keys(s.media).filter((k) => k !== ev.key);
      const media: Record<string, string | null> = {};
      for (const k of keys.slice(-(KEEP_MEDIA - 1))) media[k] = s.media[k];
      media[ev.key] = ev.data ?? '';
      return { ...s, media };
    }
    case 'reactions': {
      const c = s.chats[ev.chat];
      if (!c) return s;
      const next = setReactions(c.messages, c.kind === 'room', ev.id, ev.sender, ev.emojis);
      return next ? withChat(s, ev.chat, c.kind, (x) => ({ ...x, messages: next })) : s;
    }
    case 'retracted': {
      const c = s.chats[ev.chat];
      if (!c) return s;
      const room = c.kind === 'room';
      // Only the person who wrote a message can delete it.
      const i = c.messages.findIndex(
        (m) =>
          refId(m, room) === ev.id &&
          (room ? m.sender === ev.sender && (!m.occ || !ev.occupant_id || m.occ === ev.occupant_id) : m.own === ev.own && (ev.own || m.sender === ev.sender))
      );
      if (i < 0) return s;
      const messages = c.messages.slice();
      messages[i] = { ...messages[i], ...RETRACTED };
      return withChat(s, ev.chat, c.kind, (x) => ({ ...x, messages }));
    }
    case 'cached': {
      if (s.forgotten.includes(ev.jid) || !ev.messages.length) return s;
      if (ev.room && !s.rooms[ev.jid] && !s.chats[ev.jid]) {
        // Its room isn't listed yet: wait for the bookmarks (or a join).
        return { ...s, pendingCache: { ...s.pendingCache, [ev.jid]: ev.messages } };
      }
      const kind: Kind = ev.room ? 'room' : 'dm';
      return withChat(s, ev.jid, s.chats[ev.jid]?.kind ?? kind, (c) => ({ ...c, messages: mergeCached(c.messages, ev.messages, kind === 'room') }));
    }
    case 'room_state': {
      const r = room(s, ev.room);
      const n: State = {
        ...s,
        rooms: {
          ...s.rooms,
          [ev.room]: {
            ...r,
            status: ev.state,
            nick: ev.nick ?? r.nick,
            name: ev.name ?? r.name,
            error: ev.state === 'joined' || ev.state === 'joining' ? null : r.error,
            errorCondition: ev.state === 'joined' || ev.state === 'joining' ? null : r.errorCondition,
            occupants: ev.state === 'left' ? {} : r.occupants,
          },
        },
      };
      return takeCache(n.chats[ev.room] ? n : withChat(n, ev.room, 'room', (c) => c), ev.room);
    }
    case 'occupant': {
      const r = room(s, ev.room);
      const occupants = { ...r.occupants };
      if (ev.available) {
        occupants[ev.nick] = { nick: ev.nick, jid: ev.jid, role: ev.role, affiliation: ev.affiliation, isSelf: ev.is_self };
      } else {
        delete occupants[ev.nick];
      }
      return { ...s, rooms: { ...s.rooms, [ev.room]: { ...r, occupants, nick: ev.is_self && ev.available ? ev.nick : r.nick } } };
    }
    case 'room_message': {
      if (ev.client_id) {
        const patched = patchMsg(s, ev.client_id, { status: 'sent', ts: ev.timestamp, id: ev.id, sid: ev.sid ?? null, occ: ev.occupant_id ?? null, ...(ev.attachment ? { attachment: ev.attachment, body: ev.body } : {}) });
        if (patched !== s) return patched;
      }
      const chat = s.chats[ev.room];
      if (ev.id && chat?.messages.some((m) => m.id === ev.id && m.sender === ev.nick)) return s;
      if (ev.replace && chat) {
        // Same nick, and the same occupant when the room says who that is.
        const fixed = applyEdit(chat.messages, ev.replace, ev.body, (m) => m.sender === ev.nick && (!m.occ || !ev.occupant_id || m.occ === ev.occupant_id));
        if (fixed) return withChat(s, ev.room, 'room', (c) => ({ ...c, messages: fixed }));
      }
      const msg: Msg = {
        key: `r-${nextSeq()}`,
        sender: ev.nick,
        own: ev.own,
        body: ev.body,
        ts: ev.timestamp,
        status: ev.own ? 'sent' : 'received',
        id: ev.id,
        delayed: ev.delayed,
        sid: ev.sid ?? null,
        occ: ev.occupant_id ?? null,
        edited: !!ev.replace,
        reply: ev.reply ?? null,
        attachment: ev.attachment ?? null,
      };
      const counts = !ev.own && !ev.delayed && !reading(s, ev.room);
      const pings = counts && mentionsNick(ev.body, s.rooms[ev.room]?.nick);
      return withChat(s, ev.room, 'room', (c) => ({
        ...c,
        messages: insertSorted(c.messages, msg),
        unread: counts ? c.unread + 1 : c.unread,
        mentions: pings ? c.mentions + 1 : c.mentions,
      }));
    }
    case 'room_subject': {
      const r = room(s, ev.room);
      return { ...s, rooms: { ...s.rooms, [ev.room]: { ...r, subject: ev.subject } } };
    }
    case 'address_info': {
      if (!(ev.request_id in s.lookups)) return s;
      const { type: _t, ...info } = ev;
      const { [ev.request_id]: _done, ...lookupJids } = s.lookupJids;
      return { ...s, lookups: { ...s.lookups, [ev.request_id]: info }, lookupJids };
    }
    case 'room_services':
      return { ...s, roomServices: ev.services };
    case 'room_directory': {
      if (ev.error) {
        // Not cached: reopening the Browse tab asks again.
        const { [ev.service]: _gone, ...directory } = s.directory;
        return { ...s, directory, directoryError: { ...s.directoryError, [ev.service]: ev.error } };
      }
      const { [ev.service]: _ok, ...directoryError } = s.directoryError;
      return { ...s, directory: { ...s.directory, [ev.service]: ev.items }, directoryError };
    }
    case 'subscription_request': {
      const jid = bare(ev.jid);
      if (!jid || s.requests.some((r) => r.jid === jid)) return s;
      return { ...s, requests: [...s.requests, { jid, status: ev.status }].slice(-20) };
    }
    case 'room_info': {
      const r = room(s, ev.room);
      return { ...s, rooms: { ...s.rooms, [ev.room]: { ...r, info: ev.info, name: r.name || ev.info.name || r.name } } };
    }
    case 'room_invite': {
      const r = s.rooms[ev.room];
      if (r && (r.status === 'joined' || r.status === 'joining')) return s;
      const invites = s.invites.filter((i) => i.room !== ev.room);
      return { ...s, invites: [...invites, { room: ev.room, from: bare(ev.from), reason: ev.reason, password: ev.password }] };
    }
    case 'bookmarks': {
      let n: State = { ...s, bookmarks: ev.items };
      for (const b of ev.items) {
        if (!n.rooms[b.room]) n = { ...n, rooms: { ...n.rooms, [b.room]: { status: 'idle', occupants: {}, name: b.name, nick: b.nick } } };
        else if (b.name && !n.rooms[b.room].name) n = { ...n, rooms: { ...n.rooms, [b.room]: { ...n.rooms[b.room], name: b.name } } };
        if (!n.chats[b.room]) n = withChat(n, b.room, 'room', (c) => c);
        n = takeCache(n, b.room);
      }
      return n;
    }
    case 'error': {
      let n = s;
      if (ev.client_id) n = patchMsg(n, ev.client_id, { status: 'failed' });
      if (ev.room && ev.code === 'not_connected') {
        // A join (or leave) that could not be sent: back to "not joined".
        const r = room(n, ev.room);
        if (r.status === 'joining') n = { ...n, rooms: { ...n.rooms, [ev.room]: { ...r, status: 'idle' } } };
      } else if (ev.room && ev.code !== 'send_failed') {
        // Only entry problems belong to the room; a refused message is a
        // failed bubble and a notice, never "you can't join".
        const r = room(n, ev.room);
        n = { ...n, rooms: { ...n.rooms, [ev.room]: { ...r, error: ev.message, errorCondition: ev.condition ?? null } } };
        // The open room shows its own error inline; no toast on top of it.
        if (ev.room === s.active && !ev.client_id) return n;
      }
      if (!s.signedIn && LOGIN_CODES.includes(ev.code)) return { ...n, loginError: ev.message, busy: false };
      return addNotice(n, ev.code, ev.message);
    }
  }
  return s;
}

export function reduce(s: State, a: Action): State {
  switch (a.t) {
    case 'event':
      return onEvent(s, a.ev);
    case 'callMic':
      return { ...s, callMic: { muted: a.muted, deafened: a.deafened }, call: s.call && { ...s.call, trouble: s.call.trouble === 'no_speakers' ? s.call.trouble : null } };
    case 'signin':
      return { ...s, busy: true, loginError: '', loginSteps: [] };
    case 'loginError':
      return { ...s, busy: false, loginError: a.message };
    case 'signout':
      return { ...initialState, backendVersion: s.backendVersion };
    case 'open': {
      const n = withChat(s, a.id, a.kind, (c) => ({ ...c, unread: 0, mentions: 0 }));
      return { ...n, active: a.id };
    }
    case 'close':
      return { ...s, active: null };
    case 'outgoing':
      return withChat(s, a.chat, s.chats[a.chat]?.kind ?? 'dm', (c) => ({ ...c, messages: [...c.messages, a.msg] }));
    case 'failed':
      return patchMsg(s, a.key, { status: 'failed' });
    case 'edit':
      return patchMsg(s, a.key, { body: a.body, edited: true });
    case 'react': {
      const c = s.chats[a.chat];
      const me = meIn(s, a.chat);
      const m = c?.messages.find((x) => x.key === a.key);
      if (!m || !me) return s;
      const reactions = { ...(m.reactions ?? {}) };
      if (a.emojis.length) reactions[me] = a.emojis;
      else delete reactions[me];
      return patchMsg(s, a.key, { reactions });
    }
    case 'retract':
      return patchMsg(s, a.key, RETRACTED);
    case 'mediaLoading':
      return a.key in s.media ? s : { ...s, media: { ...s.media, [a.key]: null } };
    case 'joining': {
      const r = room(s, a.room);
      const n = {
        ...s,
        forgotten: s.forgotten.filter((r) => r !== a.room),
        invites: s.invites.filter((i) => i.room !== a.room),
        rooms: {
          ...s.rooms,
          [a.room]: { ...r, status: 'joining' as const, nick: a.nick, error: null, errorCondition: null, password: a.password ?? r.password },
        },
      };
      return takeCache(withChat(n, a.room, 'room', (c) => c), a.room);
    }
    case 'lookup':
      // Keep only the newest few lookups around.
      return {
        ...s,
        lookups: { ...Object.fromEntries(Object.entries(s.lookups).slice(-4)), [a.id]: null },
        lookupJids: { ...Object.fromEntries(Object.entries(s.lookupJids).slice(-4)), [a.id]: a.jid },
      };
    case 'browse': {
      const { [a.service]: _retry, ...directoryError } = s.directoryError;
      return { ...s, directory: { ...s.directory, [a.service]: s.directory[a.service] ?? null }, directoryError };
    }
    case 'visible': {
      if (s.visible === a.on) return s;
      const n = { ...s, visible: a.on };
      // Back on the XMPP screens: the open conversation is being read now.
      return a.on && s.active && s.chats[s.active] ? withChat(n, s.active, s.chats[s.active].kind, (c) => ({ ...c, unread: 0, mentions: 0 })) : n;
    }
    case 'answerRequest':
      return { ...s, requests: s.requests.filter((r) => r.jid !== a.jid) };
    case 'dismissInvite':
      return { ...s, invites: s.invites.filter((i) => i.room !== a.room) };
    case 'leave': {
      if (!a.forget) {
        const r = s.rooms[a.room];
        // Leaving starts clean: an old problem must not come back as the reason.
        return r ? { ...s, rooms: { ...s.rooms, [a.room]: { ...r, error: null, errorCondition: null } } } : s;
      }
      const rooms = { ...s.rooms };
      const chats = { ...s.chats };
      delete rooms[a.room];
      delete chats[a.room];
      return {
        ...s,
        rooms,
        chats,
        active: s.active === a.room ? null : s.active,
        bookmarks: s.bookmarks.filter((b) => b.room !== a.room),
        forgotten: s.forgotten.includes(a.room) ? s.forgotten : [...s.forgotten, a.room],
      };
    }
    case 'notice':
      return addNotice(s, a.code, a.message);
    case 'historyLoading': {
      const kind: Kind = s.chats[a.id]?.kind ?? (s.rooms[a.id] ? 'room' : 'dm');
      return withChat(s, a.id, kind, (c) => ({ ...c, history: { complete: false, oldest: null, ...c.history, loading: true, error: null } }));
    }
    case 'tick': {
      const live = Object.entries(s.typing).filter(([, until]) => until > a.now);
      return live.length === Object.keys(s.typing).length ? s : { ...s, typing: Object.fromEntries(live) };
    }
    case 'dismiss':
      return { ...s, notices: s.notices.filter((n) => n.id !== a.id) };
    case 'closing':
      return { ...s, notices: s.notices.map((n) => (n.id === a.id ? { ...n, closing: true } : n)) };
    case 'replace':
      return a.state;
  }
  return s;
}

/** Conversation list rows, most recent first. */
export interface Row {
  id: string;
  kind: Kind;
  title: string;
  preview: string;
  ts: number;
  unread: number;
  /** Pings: the number badge. */
  mentions: number;
  show?: Show;
  roomStatus?: Room['status'];
}

/**
 * The first entry with each address, by address. Kept with the list: a changed list is a new one.
 * The chat list asks for every chat on every change, so going through all contacts each time adds up.
 */
function byAddress<T extends object>(kept: WeakMap<T[], Map<string, T>>, list: T[], address: (x: T) => string): Map<string, T> {
  let m = kept.get(list);
  if (!m) {
    m = new Map();
    for (const x of list) {
      const a = address(x);
      if (!m.has(a)) m.set(a, x);
    }
    kept.set(list, m);
  }
  return m;
}
const contactMaps = new WeakMap<Contact[], Map<string, Contact>>();
const bookmarkMaps = new WeakMap<Bookmark[], Map<string, Bookmark>>();
const contactOf = (s: State, jid: string) => byAddress(contactMaps, s.contacts, (c) => bare(c.jid)).get(jid);
const bookmarkOf = (s: State, room: string) => byAddress(bookmarkMaps, s.bookmarks, (b) => b.room).get(room);

export function displayName(s: State, jid: string): string {
  if (isPm(jid)) {
    const i = jid.indexOf('/');
    return `${jid.slice(i + 1)} (${roomTitle(s, jid.slice(0, i))})`;
  }
  const c = contactOf(s, jid);
  return c?.name || jid.split('@')[0];
}

export function roomTitle(s: State, id: string): string {
  const r = s.rooms[id];
  const b = bookmarkOf(s, id);
  return r?.name || b?.name || id.split('@')[0];
}

export function rows(s: State, filter: 'all' | 'dm' | 'room', query: string): Row[] {
  const ids = new Set<string>([...Object.keys(s.chats), ...s.contacts.map((c) => bare(c.jid)), ...Object.keys(s.rooms)]);
  const q = query.trim().toLowerCase();
  const out: Row[] = [];
  for (const id of ids) {
    const chat = s.chats[id];
    const kind: Kind = chat?.kind ?? (s.rooms[id] ? 'room' : 'dm');
    if (filter !== 'all' && filter !== kind) continue;
    const last = chat?.messages[chat.messages.length - 1];
    const title = kind === 'room' ? roomTitle(s, id) : displayName(s, id);
    if (q && !title.toLowerCase().includes(q) && !id.includes(q)) continue;
    let preview = '';
    if (last) {
      const who = last.own ? 'You: ' : kind === 'room' ? `${last.sender}: ` : '';
      preview = who + msgText(last);
    } else if (kind === 'room') {
      const r = s.rooms[id];
      preview = r?.status === 'joined' ? r.subject || 'No messages yet' : r?.status === 'joining' ? 'Joining…' : 'Not joined';
    } else {
      const c = contactOf(s, id);
      preview = s.typing[id] ? 'typing…' : c?.pending ? 'Contact request sent' : s.presence[id]?.status || id;
    }
    out.push({
      id,
      kind,
      title,
      preview,
      ts: last?.ts ?? 0,
      unread: chat?.unread ?? 0,
      mentions: chat?.mentions ?? 0,
      show: kind === 'dm' ? s.presence[id]?.show : undefined,
      roomStatus: kind === 'room' ? s.rooms[id]?.status ?? 'idle' : undefined,
    });
  }
  return out.sort((a, b) => b.ts - a.ts || a.title.localeCompare(b.title));
}

/** Group consecutive messages by sender within 5 minutes, with day breaks. */
export type TimelineItem =
  | { t: 'day'; key: string; label: string }
  | { t: 'group'; key: string; sender: string; own: boolean; msgs: Msg[] };

export function dayLabel(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const today = new Date(now);
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((startOf(today) - startOf(d)) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${days[d.getDay()]}, ${months[d.getMonth()]} ${d.getDate()}`;
}

export function timeline(msgs: Msg[], now = Date.now()): TimelineItem[] {
  const out: TimelineItem[] = [];
  let lastDay = '';
  let cur: Extract<TimelineItem, { t: 'group' }> | null = null;
  for (const m of msgs) {
    const day = dayLabel(m.ts, now);
    if (day !== lastDay) {
      out.push({ t: 'day', key: `d-${m.key}`, label: day });
      lastDay = day;
      cur = null;
    }
    const prev = cur?.msgs[cur.msgs.length - 1];
    if (cur && prev && cur.sender === m.sender && cur.own === m.own && m.ts - prev.ts < 5 * 60000) {
      cur.msgs.push(m);
    } else {
      cur = { t: 'group', key: `g-${m.key}`, sender: m.sender, own: m.own, msgs: [m] };
      out.push(cur);
    }
  }
  return out;
}

// ---- Address entry and join problems (pure, unit tested) ----

const JID_RE = /^[^@\s/]+@[^@\s/]+\.[^@\s/]+$|^[^@\s/]+@localhost$/;

/**
 * Turn what the user typed into a bare JID candidate.
 * Accepts `xmpp:` URIs (`xmpp:team@conference.example.org?join`) and, when the
 * server's MUC service is known, a bare room name (`team` → `team@service`).
 */
export function normalizeAddress(raw: string, service?: string): { jid: string; guessed: boolean } | null {
  let t = raw.trim().toLowerCase();
  if (!t) return null;
  t = t.replace(/^xmpp:/, '').replace(/\?.*$/, '').replace(/^#/, '');
  t = t.split('/')[0];
  if (JID_RE.test(t)) return { jid: t, guessed: false };
  if (service && /^[a-z0-9._-]+$/.test(t)) return { jid: `${t}@${service}`, guessed: true };
  return null;
}


type Fix = 'nick' | 'password' | 'retry' | 'forget';

/** What to tell the user, and what they can fix, for each MUC join failure. */
export function joinProblem(
  room: Pick<Room, 'error' | 'errorCondition' | 'password'> | undefined, nick: string): { text: string; fix: Fix } | null {
  switch (room?.errorCondition) {
    case 'conflict':
      return { text: `Someone in this room already uses the nickname “${nick}”. Pick another one.`, fix: 'nick' };
    case 'not-authorized':
      return { text: room.password ? 'That password was not accepted.' : 'This room is protected by a password.', fix: 'password' };
    case 'registration-required':
      return { text: 'Only members can join this room. Ask a room owner to add you, then try again.', fix: 'retry' };
    case 'forbidden':
      return { text: 'You have been banned from this room.', fix: 'forget' };
    case 'item-not-found':
    case 'remote-server-not-found':
      return { text: 'This room does not exist, and the server would not create it.', fix: 'forget' };
    case 'not-allowed':
      return { text: 'This server does not let you create new rooms.', fix: 'forget' };
    case 'service-unavailable':
      return { text: 'The room is full or temporarily unavailable.', fix: 'retry' };
    default:
      return room?.error ? { text: room.error, fix: 'retry' } : null;
  }
}

/** How many lines `text` takes in a field `width` px wide (estimated; see Composer). */
export function composerLines(text: string, width: number): number {
  if (width < 40) return Math.max(1, text.split('\n').length);
  let lines = 0;
  for (const seg of text.split('\n')) {
    let px = 0;
    for (const ch of seg) px += ch.charCodeAt(0) > 0x2e7f ? 14 : /[mwMW@%]/.test(ch) ? 10.5 : /[ilj.,'!|:;\s]/.test(ch) ? 4 : 7.2;
    lines += Math.max(1, Math.ceil(px / width));
  }
  return lines;
}
