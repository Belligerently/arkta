// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Thin typed wrapper over the documented Lynxtron bridge:
//   UI -> host : NativeModules.bridge.call(name, params, cb)  (lynxBridge.handle on host)
//   host -> UI : GlobalEventEmitter listener                    (LynxWindow.sendGlobalEvent)

export type ConnState = 'disconnected' | 'connecting' | 'online' | 'reconnecting';

export interface Contact {
  jid: string;
  name?: string | null;
  subscription: string;
  /** We asked to see their presence; they haven't answered yet. */
  pending?: boolean;
}

/** Your own availability (XMPP). */
export type MyShow = 'online' | 'away' | 'xa' | 'dnd';

/** One archived message (XEP-0313). */
export interface HistoryItem {
  /** Archive id (page further back with it). */
  id: string;
  msg_id?: string | null;
  /** DMs: bare JID. Rooms: nick. */
  sender: string;
  own: boolean;
  body: string;
  timestamp: number;
  /** A correction (XEP-0308) of the message with this id. */
  replace?: string | null;
  reply?: ReplyRef | null;
  attachment?: XAttachment | null;
  /** End-to-end: `omemo`, `omemo_untrusted` (from a device you haven't trusted), `omemo_error` (couldn't be decrypted; the body says why). */
  e2ee?: E2ee | null;
}

/** OMEMO end-to-end encryption state of a message. */
export type E2ee = 'omemo' | 'omemo_untrusted' | 'omemo_error';

/** One OMEMO device (theirs, or one of your own other devices). */
export interface OmemoDevice {
  id: number;
  /** Hex in groups of 8, once its key is known. */
  fingerprint?: string | null;
  trust: 'trusted' | 'verified' | 'undecided' | 'distrusted';
  active: boolean;
  own: boolean;
}

/** A 1:1 chat's OMEMO state. */
export interface OmemoChat {
  jid: string;
  /** What you send now is encrypted. */
  enabled: boolean;
  /** Your choice (`null`: on when they publish devices). */
  choice?: boolean | null;
  /** They publish OMEMO devices. */
  available: boolean;
  devices: OmemoDevice[];
}

/** A message saved on this computer (XMPP history kept between sessions). */
export interface SavedMsg {
  id?: string | null;
  /** Server archive id, when known. */
  aid?: string | null;
  /** Rooms: the id the room gave it. */
  sid?: string | null;
  occ?: string | null;
  /** DMs: bare JID (or an occupant's full JID). Rooms: nick. */
  sender: string;
  own: boolean;
  body: string;
  ts: number;
  edited?: boolean;
  retracted?: boolean;
  reply?: ReplyRef | null;
  attachment?: XAttachment | null;
  /** Reactions by sender. */
  reactions?: Record<string, string[]>;
  /** End-to-end: `omemo`, `omemo_untrusted` (from a device you haven't trusted), `omemo_error` (couldn't be decrypted; the body says why). */
  e2ee?: E2ee | null;
}

/** What a message replies to (XEP-0461): rooms use the id the room gave it. */
export interface ReplyRef {
  id: string;
  /** The author: bare JID (DMs) or `room@service/nick`. */
  to?: string | null;
}

/** A reply as sent: the quote goes out as a fallback for clients without replies. */
export interface ReplyTo extends ReplyRef {
  quote?: string | null;
}

export type Show = 'online' | 'chat' | 'away' | 'xa' | 'dnd' | 'offline';
export type RoomStatus = 'joining' | 'joined' | 'left' | 'error';

export interface Bookmark {
  room: string;
  name?: string | null;
  nick?: string | null;
  autojoin: boolean;
}

export interface RoomInfo {
  name?: string | null;
  description?: string | null;
  occupants?: number | null;
  password_protected: boolean;
  members_only: boolean;
  moderated: boolean;
  persistent: boolean;
  public: boolean;
  nonanonymous: boolean;
  /** The room keeps a server archive (XEP-0313). */
  archived?: boolean;
}

export type AddressKind = 'account' | 'room' | 'new_room' | 'unknown';

export interface AddressInfo {
  request_id: string;
  jid: string;
  kind: AddressKind;
  room?: RoomInfo | null;
  note?: string | null;
}

export interface DirectoryItem {
  room: string;
  name?: string | null;
}

// ---- Spacebar (Discord-compatible) ----
/** The sides of the app. Harmony uses the Spacebar code with its own sign-in and accounts (accounts.ts). */
export type Platform = 'xmpp' | 'spacebar' | 'harmony';

export interface SbUser {
  id: string;
  username: string;
  display_name?: string | null;
  avatar?: string | null;
  /** "1234"; null (or "0") when the instance has none. */
  discriminator?: string | null;
  /** A bot account, or a webhook's message (absent: a person, as far as is known). */
  bot?: boolean;
}

/** 1 friend, 2 blocked, 3 incoming request, 4 outgoing request. */
export interface SbRelationship {
  id: string;
  kind: number;
  user?: SbUser | null;
  nickname?: string | null;
}

export interface SbAttachment {
  id?: string;
  filename: string;
  size: number;
  url?: string | null;
  content_type?: string | null;
  width?: number | null;
  height?: number | null;
}

export interface SbReaction {
  /** Unicode emoji, or a custom emoji's name. */
  emoji: string;
  emoji_id?: string | null;
  count: number;
  me: boolean;
}

export interface SbPollAnswer {
  id: string;
  text: string;
  count: number;
  me: boolean;
}

export interface SbPoll {
  question: string;
  answers: SbPollAnswer[];
  multi?: boolean;
  expires?: number | null;
  finalized?: boolean;
}

/** kind: 0 text, 1 DM, 2 voice, 3 group DM, 4 category, 5 announcements. */
export interface SbChannel {
  id: string;
  guild_id?: string | null;
  kind: number;
  name?: string | null;
  topic?: string | null;
  position: number;
  parent_id?: string | null;
  recipients: SbUser[];
  last_message_id?: string | null;
  /** Applied in order. kind 0 role, 1 member. Bitfields are decimal strings. */
  overwrites?: SbOverwrite[];
  /** A thread that was archived. */
  archived?: boolean;
  /** Who started a thread. */
  owner_id?: string | null;
  /** The channel's own icon (an image hash; shown via `ci:<id>`). */
  icon?: string | null;
  /** Slow mode: seconds each person waits between messages. */
  slowmode?: number;
  /** Marked for adults. */
  nsfw?: boolean;
}

/** Your notification settings in a server. `level`: 0 every message, 1 only mentions, 2 nothing. */
export interface SbNotify {
  guild_id: string;
  muted: boolean;
  /** When the mute ends (ms); null: it doesn't. */
  until?: number | null;
  level: number;
  suppress_everyone: boolean;
  suppress_roles: boolean;
  hide_muted: boolean;
  channels: SbNotifyChan[];
}

/** One channel's (or category's) own settings; level 3: whatever the server uses. */
export interface SbNotifyChan {
  id: string;
  muted: boolean;
  until?: number | null;
  level: number;
}

export interface SbGif {
  id: string;
  title: string;
  /** What is posted (it embeds as the GIF). */
  url: string;
  src: string;
  width: number;
  height: number;
}

export interface SbBanEntry {
  user: SbUser;
  reason?: string | null;
}

export interface SbInviteEntry {
  code: string;
  channel_id?: string | null;
  inviter?: SbUser | null;
  /** ms; null: never. */
  expires?: number | null;
}

/** A device your account is signed in on. */
export interface SbSession {
  id: string;
  client: string;
  os?: string | null;
  location?: string | null;
  last_used?: number | null;
  current: boolean;
}

export interface SbOverwrite {
  id: string;
  kind: number;
  allow: string;
  deny: string;
}

export interface SbRole {
  id: string;
  name: string;
  /** 0xRRGGBB, 0 = none. */
  color: number;
  /** The colours after `color`: one makes a gradient, two the "holographic" style. */
  blend?: number[];
  /** Icon hash; the image arrives as `ri:<id>`. */
  icon?: string | null;
  /** An emoji instead of a picture. */
  emoji?: string | null;
  position: number;
  hoist: boolean;
  permissions: string;
}

export interface SbMember {
  guild_id: string;
  user: SbUser;
  nick?: string | null;
  /** Without @everyone. */
  roles: string[];
  joined_at?: string | null;
  timed_out_until?: number | null;
}

export interface SbListEntry {
  group: string;
  member: SbMember;
  /** online | idle | dnd | offline */
  status: string;
  /** Custom status or activity text. */
  activity?: string | null;
}

export interface SbGuild {
  id: string;
  name: string;
  icon?: string | null;
  /** null on updates that don't carry channels. */
  channels?: SbChannel[] | null;
  banner?: string | null;
  description?: string | null;
  owner_id?: string | null;
  /** Highest first; null on updates that don't carry roles. */
  roles?: SbRole[] | null;
  member_count?: number | null;
  /** Custom emoji; null on updates that don't carry them. */
  emojis?: SbEmoji[] | null;
}

/** A guild's custom emoji (image: `cdn/emojis/<id>.png`, `.gif` when animated). */
export interface SbEmoji {
  id: string;
  name: string;
  animated: boolean;
}

/** A file shared over XMPP (its https link). */
export interface XAttachment {
  url: string;
  name?: string | null;
  mime?: string | null;
  size?: number | null;
}

export interface SbEmbed {
  color?: number | null;
  author?: string | null;
  title?: string | null;
  url?: string | null;
  description?: string | null;
  fields: { name: string; value: string }[];
  footer?: string | null;
  media: boolean;
  /** Image or thumbnail URL (fetched only from the instance's hosts and GIF services). */
  image?: string | null;
  /** Where else the picture is, if that one can't be loaded. */
  image_alt?: string;
  width?: number | null;
  height?: number | null;
  /** rich, image, video, gifv, article or link. */
  kind?: string;
  /** The site it's from ("YouTube"). */
  provider?: string;
  /** A small picture beside the text (an article's thumbnail). */
  thumb?: string;
  thumb_alt?: string;
  /** A video: the picture is its still; tapping opens the link. */
  video?: boolean;
}

/** A sticker on a message; its picture arrives as `st:<id>`. */
export interface SbSticker {
  id: string;
  name: string;
  /** An animation file Arkta can't draw: only its name shows. */
  drawn?: boolean;
}

export interface SbReply {
  id?: string | null;
  author?: SbUser | null;
  content: string;
}

export interface SbProfile {
  user_id: string;
  guild_id?: string | null;
  user: SbUser;
  bio: string;
  pronouns?: string | null;
  banner?: string | null;
  accent_color?: number | null;
  member?: SbMember | null;
  /** Servers you both are in (ids). */
  mutual_guilds?: string[];
  badges?: SbBadge[];
  /** Discord's public_flags, which stand for badges too. */
  flags?: number;
}

/** A badge the instance gave someone; its picture arrives as `b:<icon>`. */
export interface SbBadge {
  id: string;
  description: string;
  icon?: string | null;
}

export interface SbMessage {
  id: string;
  channel_id: string;
  guild_id?: string | null;
  author: SbUser;
  content: string;
  timestamp: number;
  edited: boolean;
  attachments: SbAttachment[];
  own: boolean;
  /** 0 default, 19 reply, 7 join, 6 pin, … */
  kind?: number;
  embeds?: SbEmbed[];
  stickers?: SbSticker[];
  reply?: SbReply | null;
  forwarded?: boolean;
  poll?: SbPoll | null;
  mentions?: SbUser[];
  reactions?: SbReaction[];
  /** The thread started from this message. */
  thread?: { id: string; name: string } | null;
  flags?: number;
  /** The server pinged @everyone/@here (only when the author may). */
  mention_everyone?: boolean;
  /** Roles the server pinged. */
  mention_roles?: string[];
  pinned?: boolean;
}

/** A custom status: text, an emoji, or both. */
export interface SbCustomStatus {
  text: string;
  emoji?: string | null;
  /** ms; none: until you clear it. */
  expires_at?: number | null;
}

/** An entry of the server list: a folder (it has an id), or one server alone. */
export interface SbFolder {
  id?: number | null;
  name?: string | null;
  color?: number | null;
  guild_ids: string[];
}

export interface SbSettings {
  status: SbStatus;
  custom?: SbCustomStatus | null;
  folders: SbFolder[];
}
export type SbStatus = 'online' | 'idle' | 'dnd' | 'invisible';

/** How you sign in, as the instance has it. */
export interface SbAccount {
  username: string;
  discriminator?: string | null;
  email?: string | null;
  phone?: string | null;
  verified: boolean;
  /** Two-factor authentication is on. */
  mfa: boolean;
  /** Security keys. */
  keys: { id: string; name: string }[];
}

/** Where you last read a channel (synced across devices). */
export interface SbReadState {
  channel_id: string;
  last_read?: string | null;
  mentions: number;
}

/** Where someone is in voice (no channel: nowhere). */
export interface SbVoiceState {
  user_id: string;
  guild_id?: string | null;
  channel_id?: string | null;
  muted: boolean;
  deafened: boolean;
}
export type SbCallState = 'joining' | 'connecting' | 'connected' | 'reconnecting';
/** The call goes on, but something about its sound doesn't work. */
export type XCallState = 'calling' | 'ringing' | 'incoming' | 'connecting' | 'connected' | 'reconnecting';
export type SbVoiceTrouble = 'no_microphone' | 'no_speakers' | 'silent_microphone' | 'denied';
export interface SbVoiceDevice {
  id: string;
  name: string;
}

export type SbEvent =
  | { type: 'sb_progress'; step: string }
  | { type: 'sb_state'; state: ConnState; user?: SbUser | null; instance?: string | null }
  | { type: 'sb_mfa_required' }
  | { type: 'sb_token_saved'; instance: string; login: string; saved: boolean }
  /** Synced settings: your status, custom status, server order and folders. */
  | { type: 'sb_settings'; settings: SbSettings }
  | { type: 'sb_account'; account: SbAccount | null; error?: string | null }
  | { type: 'sb_mfa_setup'; secret: string; qr?: string | null }
  | { type: 'sb_backup_codes'; codes: string[] }
  /** Bytes of Spacebar kept on this device. */
  | { type: 'sb_cache'; bytes: number }
  /** `cached`: from the last session, shown until the instance answers. */
  | { type: 'sb_ready'; cached?: boolean; user: SbUser; guilds: SbGuild[]; dms: SbChannel[]; members?: SbMember[]; relationships?: SbRelationship[]; read_states?: SbReadState[]; notify?: SbNotify[] }
  | { type: 'sb_notify'; settings: SbNotify }
  /** Something asked for is finished: `op` is the command's error code. */
  | { type: 'sb_done'; op: string }
  | { type: 'sb_note'; user_id: string; note: string }
  | { type: 'sb_emojis'; guild_id: string; emojis: SbEmoji[] }
  | { type: 'sb_gifs'; query: string; gifs: SbGif[]; error?: string | null }
  | { type: 'sb_discover'; offset: number; guilds: SbPublicGuild[]; more: boolean; error?: string | null }
  | { type: 'sb_reactors'; message_id: string; emoji: string; users: SbUser[]; error?: string | null }
  | { type: 'sb_bans'; guild_id: string; bans: SbBanEntry[]; error?: string | null }
  | { type: 'sb_invites'; guild_id: string; invites: SbInviteEntry[]; error?: string | null }
  | { type: 'sb_sessions'; sessions: SbSession[]; error?: string | null }
  /** A channel was marked read (here or on another device). */
  | { type: 'sb_ack'; channel_id: string; message_id: string }
  | { type: 'sb_mentions'; before?: string | null; messages: SbMessage[]; error?: string | null }
  | { type: 'sb_pins'; channel_id: string; messages: SbMessage[] }
  | { type: 'sb_pins_changed'; channel_id: string }
  | { type: 'sb_search'; guild_id: string; query: string; offset: number; total: number; messages: SbMessage[]; error?: string | null }
  | { type: 'media'; key: string; data?: string | null }
  | { type: 'reactions'; chat: string; sender: string; id: string; emojis: string[]; own: boolean }
  | { type: 'retracted'; chat: string; sender: string; id: string; own: boolean; occupant_id?: string | null }
  | { type: 'cached'; jid: string; room: boolean; messages: SavedMsg[] }
  /** Host: a desktop notification was clicked; open what it was about. */
  | { type: 'notification_click'; platform: 'xmpp' | 'spacebar'; target: string }
  | { type: 'sb_relationship'; relationship: SbRelationship }
  | { type: 'sb_relationship_removed'; user_id: string }
  | { type: 'sb_reaction'; channel_id: string; message_id: string; emoji: string; emoji_id?: string | null; user_id: string; add: boolean; me: boolean }
  | { type: 'sb_reactions_cleared'; channel_id: string; message_id: string; emoji?: string | null }
  | { type: 'sb_typing'; channel_id: string; user_id: string; user?: SbUser | null }
  | { type: 'sb_poll_vote'; channel_id: string; message_id: string; answer_id: string; user_id: string; add: boolean; me: boolean }
  | { type: 'sb_guild_joined'; guild_id: string }
  | { type: 'sb_thread_opened'; channel_id: string }
  /** `joined`: they came in just now. */
  | { type: 'sb_member'; member: SbMember; joined?: boolean }
  /** Counted by the instance: everyone, and members per role id. */
  | { type: 'sb_role_counts'; guild_id: string; total: number; counts: Record<string, number> }
  | {
      type: 'sb_member_list';
      guild_id: string;
      /** First position covered; 0 replaces the list, later pages add to it. */
      start?: number;
      groups: { id: string; count: number }[];
      entries: SbListEntry[];
      member_count: number;
      online_count: number;
    }
  | { type: 'sb_presence'; user_id: string; status: string; activity?: string | null }
  /** Everyone in voice in your servers (replaces what was known). */
  | { type: 'sb_voice_states'; states: SbVoiceState[] }
  /** Someone joined, moved, muted, or left (no channel). */
  | { type: 'sb_voice_state'; state: SbVoiceState }
  /** Your call. `idle` with an error: it ended, or never started, and why. */
  | { type: 'sb_voice'; state: SbCallState | 'idle'; guild_id?: string | null; channel_id?: string | null; error?: string | null }
  | { type: 'sb_speaking'; user_id: string; on: boolean }
  | { type: 'sb_voice_trouble'; what: SbVoiceTrouble }
  | { type: 'sb_voice_devices'; inputs: SbVoiceDevice[]; outputs: SbVoiceDevice[] }
  /** Your XMPP call; `idle` with an error: it ended, or never started, and why. */
  | { type: 'x_call'; state: XCallState | 'idle'; jid: string; incoming: boolean; video: boolean; error?: string | null }
  | { type: 'x_call_speaking'; me: boolean; on: boolean }
  | { type: 'x_call_peer_muted'; on: boolean }
  | { type: 'x_call_trouble'; what: SbVoiceTrouble }
  /** `known: false`: not a contact, so it didn't ring. */
  | { type: 'x_call_missed'; jid: string; timestamp: number; known: boolean }
  /** Phones: a button on the notification of a call that rings. */
  | { type: 'call_action'; action: 'answer' | 'decline' }
  | { type: 'sb_role'; guild_id: string; role: SbRole }
  | { type: 'sb_role_removed'; guild_id: string; role_id: string }
  | ({ type: 'sb_profile' } & SbProfile)
  | { type: 'sb_invite'; channel_id: string; code: string; expires_at?: string | null }
  | { type: 'sb_dm_opened'; channel: SbChannel }
  | { type: 'sb_guild'; guild: SbGuild }
  | { type: 'sb_guild_removed'; guild_id: string }
  | { type: 'sb_channel'; channel: SbChannel }
  | { type: 'sb_channel_removed'; channel_id: string; guild_id?: string | null }
  | { type: 'sb_message'; message: SbMessage; client_id?: string | null }
  | { type: 'sb_message_edited'; channel_id: string; id: string; content: string }
  | { type: 'sb_message_deleted'; channel_id: string; id: string }
  /** A changed message; patch it only if already present (never counts as new). */
  | { type: 'sb_message_updated'; message: SbMessage }
  | { type: 'sb_user_updated'; user: SbUser }
  /** `left`: the instance's news of it, which counts them out. */
  | { type: 'sb_member_removed'; guild_id: string; user_id: string; left?: boolean }
  | { type: 'sb_recipient'; channel_id: string; user: SbUser; add: boolean }
  | { type: 'sb_history'; channel_id: string; before?: string | null; cached?: boolean; around?: string | null; messages: SbMessage[]; complete: boolean }
  | { type: 'sb_avatar'; key: string; data?: string | null };

export type BackendEvent =
  | SbEvent
  | { type: 'ready'; version: string }
  | { type: 'pong'; version: string }
  | { type: 'plugins'; plugins: Plugin[]; added?: string | null; error?: string | null }
  | { type: 'licenses'; groups: LicenseGroup[] }
  | { type: 'license_text'; id: number; text: string }
  | { type: 'connection_state'; state: ConnState; jid?: string }
  | { type: 'login_progress'; step: string }
  | { type: 'password_saved'; jid: string; saved: boolean }
  /** `timestamp` is the send time (XEP-0203) when `delayed`, else arrival. */
  /** `own`: you sent it from another device (a carbon); `from` is then who it went to. */
  | {
      type: 'message_received';
      id?: string | null;
      from: string;
      body: string;
      timestamp: number;
      delayed?: boolean;
      own?: boolean;
      carbon?: boolean;
      replace?: string | null;
      reply?: ReplyRef | null;
      attachment?: XAttachment | null;
      /** A private message from a room occupant: `from` is `room@service/nick`. */
      muc_pm?: boolean;
      e2ee?: E2ee | null;
    }
  /** This device's OMEMO identity, or why OMEMO is off (`error`). */
  | { type: 'omemo_own'; device_id?: number | null; fingerprint?: string | null; error?: string | null; locked?: boolean }
  | ({ type: 'omemo_chat' } & OmemoChat)
  | { type: 'chat_state'; from: string; state: 'active' | 'composing' | 'paused' | 'inactive' | 'gone' }
  | { type: 'message_delivered'; from: string; id: string }
  | { type: 'own_presence'; show: MyShow; status?: string | null }
  | { type: 'history'; jid: string; before?: string | null; messages: HistoryItem[]; complete: boolean; room?: boolean; error?: string | null }
  | { type: 'message_sent'; id: string; client_id?: string | null; to: string; body: string; timestamp: number; attachment?: XAttachment | null; replace?: string | null; reply?: ReplyRef | null; e2ee?: E2ee | null }
  | { type: 'contacts'; items: Contact[] }
  | { type: 'presence'; jid: string; show: Show; status?: string | null }
  | { type: 'avatar'; jid: string; data?: string | null }
  | { type: 'room_state'; room: string; state: RoomStatus; nick?: string | null; name?: string | null }
  | {
      type: 'occupant';
      room: string;
      nick: string;
      jid?: string | null;
      role: string;
      affiliation: string;
      available: boolean;
      is_self: boolean;
    }
  | {
      type: 'room_message';
      room: string;
      nick: string;
      body: string;
      id?: string | null;
      client_id?: string | null;
      timestamp: number;
      own: boolean;
      delayed: boolean;
      /** The room's id for it (XEP-0359). */
      sid?: string | null;
      /** The sender's stable id in the room (XEP-0421). */
      occupant_id?: string | null;
      replace?: string | null;
      reply?: ReplyRef | null;
      attachment?: XAttachment | null;
    }
  | { type: 'room_subject'; room: string; subject: string; nick?: string | null }
  | { type: 'bookmarks'; items: Bookmark[] }
  | ({ type: 'address_info' } & AddressInfo)
  | { type: 'room_services'; services: string[] }
  /** `error` set (and `items` empty) when the list could not be fetched. */
  | { type: 'room_directory'; service: string; items: DirectoryItem[]; error?: string | null }
  /** Someone asks to see our presence (a contact request). */
  | { type: 'subscription_request'; jid: string; status?: string | null }
  | { type: 'room_info'; room: string; info: RoomInfo }
  | { type: 'room_invite'; room: string; from: string; reason?: string | null; password?: string | null }
  | {
      type: 'error';
      code: string;
      message: string;
      client_id?: string | null;
      room?: string | null;
      /** XMPP defined condition for room errors, e.g. `conflict`, `not-authorized`. */
      condition?: string | null;
    };

export type Command =
  | { type: 'connect'; jid: string; password: string; server?: string; remember_password?: boolean; use_saved_password?: boolean }
  | { type: 'forget_password'; jid: string }
  | { type: 'disconnect' }
  | { type: 'send_message'; to: string; body: string; client_id?: string; replace?: string; reply?: ReplyTo }
  | { type: 'get_contacts' }
  | { type: 'ping' }
  | { type: 'get_licenses' }
  | { type: 'get_plugins' }
  | { type: 'plugin_remove'; id: string }
  | { type: 'get_license_text'; id: number }
  | { type: 'join_room'; room: string; nick: string; password?: string; remember?: boolean; save_password?: boolean }
  | { type: 'leave_room'; room: string; forget?: boolean }
  | { type: 'send_room_message'; room: string; body: string; client_id?: string; replace?: string; reply?: ReplyTo }
  | { type: 'set_avatar'; path: string }
  | { type: 'get_avatar'; jid: string }
  | { type: 'resolve_address'; jid: string; request_id: string }
  | { type: 'discover_rooms'; service?: string }
  | { type: 'answer_subscription'; jid: string; accept: boolean }
  | { type: 'set_presence'; show: MyShow; status?: string | null }
  | { type: 'add_contact'; jid: string; name?: string | null }
  | { type: 'rename_contact'; jid: string; name: string }
  | { type: 'remove_contact'; jid: string }
  | { type: 'chat_state'; to: string; state: 'composing' | 'paused' | 'active' }
  | { type: 'load_history'; jid: string; before?: string | null }
  | { type: 'send_file'; to: string; room?: boolean; path: string; body?: string; client_id?: string }
  | { type: 'get_media'; key: string; url: string }
  | { type: 'send_reaction'; to: string; room?: boolean; id: string; emojis: string[] }
  | { type: 'retract'; to: string; room?: boolean; id: string }
  | { type: 'invite_to_room'; room: string; jid: string; reason?: string }
  | { type: 'moderate'; room: string; nick: string; action: 'kick' | 'ban' | 'mute' | 'unmute'; reason?: string }
  | { type: 'set_subject'; room: string; subject: string }
  | { type: 'omemo_chat'; jid: string }
  | { type: 'omemo_set'; jid: string; enabled: boolean | null }
  | { type: 'omemo_trust'; jid: string; device: number; trust: 'verified' | 'trusted' | 'distrusted' }
  | { type: 'history_settings'; keep: boolean }
  | { type: 'media_settings'; any_site: boolean }
  | { type: 'clear_history' }
  | { type: 'sb_connect'; instance: string; login: string; password: string; remember?: boolean; use_saved?: boolean }
  | { type: 'sb_mfa'; code: string }
  | { type: 'sb_disconnect'; forget?: boolean }
  | { type: 'sb_forget_token'; instance: string; login: string }
  | { type: 'sb_send'; channel_id: string; body: string; client_id?: string; reply_to?: string }
  | { type: 'sb_edit'; channel_id: string; message_id: string; body: string }
  | { type: 'sb_delete'; channel_id: string; message_id: string }
  | { type: 'sb_react'; channel_id: string; message_id: string; emoji: string; add: boolean }
  | { type: 'sb_typing'; channel_id: string }
  | { type: 'sb_media'; key: string; url: string; alt?: string }
  | { type: 'sb_friend_request'; username: string; discriminator: string }
  | { type: 'sb_set_relationship'; user_id: string; kind: 'friend' | 'block' }
  | { type: 'sb_remove_relationship'; user_id: string }
  | { type: 'sb_join_invite'; code: string }
  | { type: 'sb_create_guild'; name: string }
  | { type: 'sb_create_channel'; guild_id: string; name: string; kind: number; parent_id?: string }
  | { type: 'sb_update_channel'; channel_id: string; name?: string; topic?: string; slowmode?: number; nsfw?: boolean }
  | { type: 'sb_delete_channel'; channel_id: string }
  | { type: 'sb_create_role'; guild_id: string; name: string }
  | { type: 'sb_update_role'; guild_id: string; role_id: string; name?: string; /** One to three. */ colors?: number[]; hoist?: boolean; permissions?: string }
  | { type: 'sb_delete_role'; guild_id: string; role_id: string }
  | { type: 'sb_member_role'; guild_id: string; user_id: string; role_id: string; add: boolean }
  | { type: 'sb_create_thread'; channel_id: string; message_id: string; name: string }
  | { type: 'sb_vote'; channel_id: string; message_id: string; answer_ids: string[] }
  | { type: 'sb_set_status'; status: SbStatus }
  | { type: 'sb_voice_join'; guild_id?: string; channel_id: string; muted: boolean; deafened: boolean; input?: string; output?: string; volumes?: Record<string, number> }
  /** How loud one person plays for you, in percent. */
  | { type: 'sb_voice_volume'; user_id: string; percent: number }
  | { type: 'x_call_start'; jid: string; muted: boolean; input?: string; output?: string }
  | { type: 'x_call_answer'; muted: boolean; input?: string; output?: string }
  /** Hang up, stop calling, or decline. */
  | { type: 'x_call_end' }
  | { type: 'x_call_mute'; muted: boolean; deafened: boolean }
  | { type: 'x_call_use'; input?: string; output?: string }
  /** Ring (`in`), "it rings there" (`out`), or stop. Phones: who calls, for the notification. */
  | { type: 'call_ring'; tone?: 'in' | 'out'; output?: string; quiet?: boolean; name?: string; platform?: 'xmpp' | 'spacebar'; target?: string }
  | { type: 'call_settings'; noise: boolean; sounds: boolean }
  | { type: 'sb_voice_leave' }
  | { type: 'sb_voice_mute'; muted: boolean; deafened: boolean }
  | { type: 'sb_voice_devices' }
  | { type: 'sb_voice_use'; input?: string; output?: string }
  /** Empty text and no emoji: clear it. */
  | { type: 'sb_set_custom_status'; text: string; emoji?: string; expires_at?: number }
  | { type: 'sb_set_folders'; folders: SbFolder[] }
  | { type: 'sb_account' }
  | { type: 'sb_edit_account'; password: string; email?: string; discriminator?: string; new_password?: string }
  | { type: 'sb_mfa_setup' }
  | { type: 'sb_mfa_enable'; password: string; secret: string; code: string }
  | { type: 'sb_mfa_disable'; code: string }
  | { type: 'sb_backup_codes'; password: string; regenerate: boolean }
  | { type: 'sb_remove_key'; id: string }
  | { type: 'sb_close_account'; password: string; delete: boolean; confirm: string }
  | { type: 'cache_settings'; keep: boolean }
  | { type: 'sb_cache'; clear?: boolean }
  | { type: 'sb_group_dm'; user_ids: string[] }
  | { type: 'sb_history'; channel_id: string; before?: string; around?: string }
  | { type: 'sb_ack'; channel_id: string; message_id: string }
  | { type: 'sb_ack_bulk'; read_states: { channel_id: string; message_id: string }[] }
  | { type: 'sb_mentions'; before?: string | null }
  | { type: 'sb_pins'; channel_id: string }
  | { type: 'sb_pin'; channel_id: string; message_id: string; pin: boolean }
  | { type: 'sb_kick'; guild_id: string; user_id: string }
  | { type: 'sb_ban'; guild_id: string; user_id: string; delete_days?: number }
  | { type: 'sb_search'; guild_id: string; query: string; channel_id?: string; offset?: number; author_id?: string; mentions?: string; after?: number; before?: number; oldest?: boolean }
  | { type: 'sb_delete_guild'; guild_id: string }
  | { type: 'sb_archive_thread'; channel_id: string; archived: boolean }
  | { type: 'sb_set_overwrite'; channel_id: string; id: string; kind: 0 | 1; allow: string; deny: string }
  | { type: 'sb_delete_overwrite'; channel_id: string; id: string }
  | { type: 'sb_members'; guild_id: string; channel_id: string; start?: number }
  | { type: 'sb_role_counts'; guild_id: string }
  | { type: 'sb_profile'; user_id: string; guild_id?: string }
  | { type: 'sb_create_invite'; channel_id: string; max_age?: number; max_uses?: number }
  | { type: 'sb_leave_guild'; guild_id: string }
  | { type: 'sb_update_guild'; guild_id: string; name?: string; description?: string }
  | { type: 'sb_open_dm'; user_id: string }
  | { type: 'sb_notify_guild'; guild_id: string; muted?: boolean; minutes?: number; level?: number; suppress_everyone?: boolean; suppress_roles?: boolean; hide_muted?: boolean }
  | { type: 'sb_notify_channel'; guild_id: string; channel_id: string; muted: boolean; minutes?: number; until?: number; level: number }
  | { type: 'sb_edit_profile'; username?: string; password?: string; bio?: string; pronouns?: string; accent_color?: number; remove_avatar?: boolean; remove_banner?: boolean }
  | { type: 'sb_set_nick'; guild_id: string; user_id: string; nick: string }
  | { type: 'sb_get_note'; user_id: string }
  | { type: 'sb_set_note'; user_id: string; note: string }
  | { type: 'sb_gifs'; query: string }
  | { type: 'sb_discover'; offset: number }
  | { type: 'sb_join_guild'; guild_id: string }
  | { type: 'sb_send_poll'; channel_id: string; question: string; answers: string[]; hours: number; multi: boolean; client_id?: string }
  | { type: 'sb_reactors'; channel_id: string; message_id: string; emoji: string }
  | { type: 'sb_timeout'; guild_id: string; user_id: string; minutes: number }
  | { type: 'sb_bans'; guild_id: string }
  | { type: 'sb_unban'; guild_id: string; user_id: string }
  | { type: 'sb_invites'; guild_id: string }
  | { type: 'sb_delete_invite'; guild_id: string; code: string }
  | { type: 'sb_rename_emoji'; guild_id: string; emoji_id: string; name: string }
  | { type: 'sb_delete_emoji'; guild_id: string; emoji_id: string }
  | { type: 'sb_sessions' }
  | { type: 'sb_end_session'; id: string };

const EVENT = 'xmpp:event';

export function sendCommand(cmd: Command): Promise<boolean> {
  return new Promise((resolve) => {
    NativeModules.bridge.call('xmpp:command', cmd as unknown as Record<string, unknown>, (res: any) => {
      resolve(!!(res && res.ok));
    });
  });
}

/** The colours a theme gives; Arkta works out the rest (themes.ts). All `#rrggbb`. */
export interface ThemeColors {
  background: string;
  surface: string;
  raised: string;
  text: string;
  accent: string;
  /** Your own XMPP bubbles. */
  own: string;
  danger: string;
  warn: string;
  ok: string;
}
/** Something added to Arkta. Only themes so far. */
export interface Plugin {
  id: string;
  name: string;
  kind: 'theme';
  version: string;
  author?: string;
  description?: string;
  /** Comes with Arkta. */
  built_in: boolean;
  light?: ThemeColors;
  dark?: ThemeColors;
}

/** A server in the instance's public list. `open`: joinable without an invite. */
export interface SbPublicGuild {
  id: string;
  name: string;
  description?: string;
  members: number;
  online: number;
  category?: string;
  open: boolean;
}

/** A library in Arkta: name, version, licence, web address, and the numbers of its licence texts. */
export type LicenseLib = [name: string, version: string, licence: string, url: string, texts: number[]];
export interface LicenseGroup {
  id: string;
  title: string;
  libs: LicenseLib[];
}

/** UI preferences, saved by the host as JSON. Never account data. */
export interface Settings {
  look: 'arkta' | 'm3';
  mode: 'system' | 'light' | 'dark';
  motion: 'full' | 'reduced';
  /** Which platform's screens show. Both can be signed in at once. */
  platform: Platform;
  /** Desktop notifications for DMs and mentions: off, sender only, or with the message text. */
  notify: 'off' | 'names' | 'text';
  /** Keep XMPP message history on this computer between sessions. */
  history: 'keep' | 'off';
  /** Spacebar link previews: pictures from any site, or only the instance and GIF services. */
  previews?: 'any' | 'instance';
  /** Android: look for a new release on GitHub each time Arkta starts. */
  updates?: 'auto' | 'manual';
  /** Keep Spacebar servers, recent messages and pictures on this device, so they show at once. */
  cache?: 'keep' | 'off';
  /** The terms accepted on this device (Terms.tsx). */
  terms?: '1';
  /** The microphone and speakers for calls (unset: the system's choice). */
  voiceInput?: string;
  voiceOutput?: string;
  /** People turned louder or softer in calls: `id:percent,…`. */
  volumes?: string;
  /** A theme from a plugin, colours included so they are there from the first frame (themes.ts `skinText`). */
  skin?: string;
  /** Take background noise out of your microphone. */
  noise?: 'on' | 'off';
  /** Ring, and play a sound when someone joins or leaves a call. */
  sounds?: 'on' | 'off';
}
export const DEFAULT_SETTINGS: Settings = { look: 'arkta', mode: 'system', motion: 'full', platform: 'xmpp', notify: 'text', history: 'keep' };

/** A desktop notification (the host shows it only while the window isn't focused). */
export function notify(n: { platform: 'xmpp' | 'spacebar'; target: string; title: string; body: string }): void {
  NativeModules.bridge.call('app:notify', n as unknown as Record<string, unknown>, () => {});
}

/** The number on the dock icon (0 clears it). */
export function setBadge(count: number): void {
  NativeModules.bridge.call('app:badge', { count }, () => {});
}

/** Save which sidebar sections are collapsed (Spacebar `c:<id>`, `t:<id>`; XMPP `x:rooms`, `x:people`). */
export function saveCollapsed(collapsed: string[]): void {
  NativeModules.bridge.call('app:saveCollapsed', { collapsed }, () => {});
}

export function saveSettings(s: Settings): Promise<boolean> {
  return new Promise((resolve) => {
    NativeModules.bridge.call('app:saveSettings', s as unknown as Record<string, unknown>, (res: any) => resolve(!!(res && res.ok)));
  });
}

/** The last signed-in account, as the host remembers it. No password. */
export interface SavedAccount {
  jid: string;
  server: string;
  /** Its password is saved in the Keychain (by the backend). */
  remember: boolean;
}

export function saveAccount(a: SavedAccount): Promise<boolean> {
  return new Promise((resolve) => {
    NativeModules.bridge.call('app:saveAccount', a as unknown as Record<string, unknown>, (res: any) => resolve(!!(res && res.ok)));
  });
}

/** The last Spacebar account. No password and no token. */
export interface SavedSbAccount {
  instance: string;
  login: string;
  /** Its session token is saved in the Keychain (by the backend). */
  remember: boolean;
  /** What to call it in a list. */
  name?: string;
  /** Other accounts signed in to here, to switch to (at most 9). */
  others?: Omit<SavedSbAccount, 'others'>[];
}

/** Copy text to the system clipboard (through the host). */
export function copyText(text: string): Promise<boolean> {
  return new Promise((resolve) => {
    NativeModules.bridge.call('app:copyText', { text } as unknown as Record<string, unknown>, (res: any) => resolve(!!(res && res.ok)));
  });
}

export function saveSbAccount(a: SavedSbAccount): Promise<boolean> {
  return new Promise((resolve) => {
    NativeModules.bridge.call('app:saveSbAccount', a as unknown as Record<string, unknown>, (res: any) => resolve(!!(res && res.ok)));
  });
}

export function snapshot(): Promise<{
  /** The desktop system (`process.platform`). */
  os?: string;
  backend: boolean;
  state?: BackendEvent;
  appearance?: 'light' | 'dark';
  preview?: string;
  settings?: Partial<Settings>;
  account?: SavedAccount | null;
  sbState?: BackendEvent;
  sbAccount?: SavedSbAccount | null;
  collapsed?: string[];
}> {
  return new Promise((resolve) => {
    NativeModules.bridge.call('xmpp:snapshot', {}, (res: any) => resolve(res ?? { backend: false }));
  });
}

export function subscribe(fn: (ev: BackendEvent) => void): () => void {
  const emitter = lynx.getJSModule('GlobalEventEmitter');
  const listener = (...args: unknown[]) => {
    // sendGlobalEvent(name, data): be tolerant of array-wrapped payloads.
    let data: any = args[0];
    if (Array.isArray(data) && data.length === 1) data = data[0];
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch {
        return;
      }
    }
    if (data && typeof data.type === 'string') fn(data as BackendEvent);
  };
  emitter.addListener(EVENT, listener);
  return () => emitter.removeListener(EVENT, listener);
}

/** Listen to any host global event (e.g. 'app:appearance'). */
export function onGlobal(name: string, fn: (data: any) => void): () => void {
  const emitter = lynx.getJSModule('GlobalEventEmitter');
  const listener = (...args: unknown[]) => {
    let data: any = args[0];
    if (Array.isArray(data) && data.length === 1) data = data[0];
    fn(data);
  };
  emitter.addListener(name, listener);
  return () => emitter.removeListener(name, listener);
}

/** A file picked for a Spacebar message. The host keeps its path; the UI only has this id. */
export interface PickedFile {
  id: string;
  filename: string;
  size: number;
  /** A small picture of it arrives as the image `f:<id>`. */
  image: boolean;
}

/** Native file dialog for up to `max` files. `tooBig`: how many were left out for being over 25 MB; `extra`: over `max`. */
export function pickSbFiles(max: number): Promise<{ files: PickedFile[]; tooBig: number; extra: number }> {
  return new Promise((resolve) => {
    NativeModules.bridge.call('app:pickSbFiles', { max } as unknown as Record<string, unknown>, (res: any) => {
      const files = Array.isArray(res?.files) ? res.files : [];
      resolve({
        files: files.filter((f: any) => f && typeof f.id === 'string').map((f: any) => ({ id: f.id, filename: String(f.filename ?? 'file'), size: Number(f.size) || 0, image: !!f.image })),
        tooBig: Number(res?.tooBig) || 0,
        extra: Number(res?.extra) || 0,
      });
    });
  });
}

/** Send picked files as one message. The host forgets them once they're handed over. */
export function sendSbFiles(args: { channel_id: string; files: { id: string; spoiler: boolean }[]; body: string; client_id: string; reply_to?: string }): Promise<boolean> {
  return new Promise((resolve) => {
    NativeModules.bridge.call('app:sendSbFiles', args as unknown as Record<string, unknown>, (res: any) => resolve(!!(res && res.ok)));
  });
}

/** Picked files that won't be sent after all: the host forgets them. */
export function dropSbFiles(ids: string[]): void {
  if (ids.length) NativeModules.bridge.call('app:dropSbFiles', { ids } as unknown as Record<string, unknown>, () => {});
}

/** Pick a picture and set it: yours (avatar, banner), a server's, or a new emoji (named after the file). */
export function pickSbPicture(args: { what: 'avatar' | 'banner' | 'guild_icon' | 'guild_banner' | 'emoji'; guild_id?: string }): Promise<{ ok: boolean; tooBig: boolean }> {
  return new Promise((resolve) => {
    NativeModules.bridge.call('app:pickSbPicture', args as unknown as Record<string, unknown>, (res: any) => resolve({ ok: !!(res && res.ok), tooBig: !!(res && res.tooBig) }));
  });
}

/** XMPP: native file dialog, then the host sends `send_file`. Same results as pickSbFile (over 100 MB: size -1). */
export function pickXmppFile(args: { to: string; room: boolean; body: string; client_id: string }): Promise<{ filename: string; size: number } | null> {
  return new Promise((resolve) => {
    NativeModules.bridge.call('app:pickXmppFile', args as unknown as Record<string, unknown>, (res: any) =>
      resolve(res && res.ok ? { filename: String(res.filename ?? 'file'), size: Number(res.size) || 0 } : res && res.tooBig ? { filename: '', size: -1 } : null)
    );
  });
}

/** Choose a plugin file to add. The backend answers with `plugins`. */
export function pickPlugin(): Promise<boolean> {
  return new Promise((resolve) => {
    NativeModules.bridge.call('app:pickPlugin', {}, (res: any) => resolve(!!(res && res.ok)));
  });
}

/** Open an https link (an attachment) in the default browser. */
export function openUrl(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    NativeModules.bridge.call('app:openUrl', { url } as unknown as Record<string, unknown>, (res: any) => resolve(!!(res && res.ok)));
  });
}

/** Phones: whether the system back button/gesture should come to the UI (`app:back`) or leave the app. */
export function setBackState(canGoBack: boolean): void {
  NativeModules.bridge.call('app:backState', { canGoBack }, () => {});
}

/** Phones: how much of the screen the status bar, navigation bar and keyboard cover (px). */
export interface Insets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}
export const NO_INSETS: Insets = { top: 0, bottom: 0, left: 0, right: 0 };

export function insetsOf(d: any): Insets {
  const n = (v: unknown) => (typeof v === 'number' && v >= 0 && v < 2000 ? v : 0);
  return d ? { top: n(d.top), bottom: n(d.bottom), left: n(d.left), right: n(d.right) } : NO_INSETS;
}

/** Phones: the current insets (later changes come as the `app:insets` global event). */
/** Android in-app updates (see Updater.kt). */
export type UpdateAnswer = { ok: boolean; available?: boolean; version?: string; size?: number; current?: string; message?: string; permission?: boolean };
let lastUpdate: UpdateAnswer | null = null;
export const knownUpdate = () => lastUpdate;
export function updateCall(name: 'app:checkUpdate' | 'app:installUpdate' | 'app:updateInfo'): Promise<UpdateAnswer> {
  return new Promise((resolve) => {
    NativeModules.bridge.call(name, {}, (res: any) => {
      const a: UpdateAnswer = res && typeof res === 'object' ? res : { ok: false, message: 'No answer from the app.' };
      if (name === 'app:checkUpdate' && a.ok) lastUpdate = a;
      resolve(a);
    });
  });
}

export function getInsets(): Promise<Insets> {
  return new Promise((resolve) => {
    NativeModules.bridge.call('app:insets', {}, (res: any) => resolve(res && res.ok ? insetsOf(res) : NO_INSETS));
  });
}

/** Phones: status and navigation bar icon contrast (and the window colour behind the UI). */
export function setSystemBars(dark: boolean, color: string): void {
  NativeModules.bridge.call('app:systemBars', { dark, color }, () => {});
}

export function pickAvatar(): Promise<boolean> {
  return new Promise((resolve) => {
    NativeModules.bridge.call('app:pickAvatar', {}, (res: any) => resolve(!!(res && res.ok)));
  });
}

export function bare(jid: string): string {
  return jid.split('/')[0].toLowerCase();
}

/**
 * The first `n` characters of a string, counting by code point. `s[0]` or
 * `s.slice(0, 1)` count UTF-16 units and cut an emoji in half; a lone half
 * surrogate makes Lynx's main thread reject the whole UI update it is part of.
 */
export function glyphs(s: string, n: number): string {
  return Array.from(s).slice(0, n).join('');
}

export function initials(jid: string, name?: string | null): string {
  const src = (name || jid.split('@')[0] || '?').replace(/[._+-]+/g, ' ').trim();
  const parts = src.split(/\s+/).filter(Boolean);
  const s = parts.length > 1 ? glyphs(parts[0], 1) + glyphs(parts[1], 1) : glyphs(src, 2);
  return (s || '?').toUpperCase();
}

export function timeLabel(ts: number): string {
  const d = new Date(ts);
  const h = d.getHours().toString().padStart(2, '0');
  const m = d.getMinutes().toString().padStart(2, '0');
  return `${h}:${m}`;
}

// Deterministic hue per contact for avatar tint.
export function hue(jid: string): number {
  let h = 0;
  for (let i = 0; i < jid.length; i++) h = (h * 31 + jid.charCodeAt(i)) % 360;
  return h;
}
