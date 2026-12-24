// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Typed newline-delimited JSON IPC contract between the Lynxtron host
//! (Node.js) and this backend. One JSON object per line on stdin/stdout.

use serde::{Deserialize, Serialize};

/// Commands received from the host on stdin.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Command {
    /// Authenticate and connect. The password only ever travels over the
    /// stdin pipe and is never echoed, logged or written to disk.
    Connect {
        jid: String,
        /// Empty when `use_saved_password` is set.
        #[serde(default)]
        password: String,
        /// Optional "host:port" override (STARTTLS) instead of SRV lookup.
        #[serde(default)]
        server: Option<String>,
        /// Save the password in the macOS Keychain once the server accepts
        /// it. When false, any saved password for this address is removed.
        #[serde(default)]
        remember_password: bool,
        /// Sign in with the password saved in the Keychain. The backend
        /// reads it itself; it never travels to the UI.
        #[serde(default)]
        use_saved_password: bool,
    },
    /// Remove the saved password for this address from the Keychain.
    ForgetPassword {
        jid: String,
    },
    Disconnect,
    SendMessage {
        to: String,
        body: String,
        /// Opaque id chosen by the UI so it can match the `message_sent` echo.
        #[serde(default)]
        client_id: Option<String>,
        /// Correct an earlier message (XEP-0308): the id of the original.
        #[serde(default)]
        replace: Option<String>,
        /// Reply to a message (XEP-0461).
        #[serde(default)]
        reply: Option<ReplyTo>,
    },
    GetContacts,
    /// Health check: the backend answers with `pong`.
    Ping,
    /// The open source libraries in this build (the licences page).
    GetLicenses,
    GetLicenseText {
        id: usize,
    },
    /// The plugins on this device (Settings). Answered by `plugins`.
    GetPlugins,
    /// From the host, never the UI: a plugin file someone chose.
    PluginAdd {
        path: String,
    },
    PluginRemove {
        id: String,
    },
    /// From the host, never the UI: the app came back to the foreground or the
    /// network changed, so connections that went quiet may be dead. Spacebar checks
    /// its gateway at once instead of waiting for the next heartbeat.
    Wake,
    /// Join a multi-user chat room (XEP-0045). Emits `room_state`,
    /// `occupant`, `room_subject` and `room_message` events.
    JoinRoom {
        /// Bare room JID, e.g. `lounge@conference.example.org`.
        room: String,
        nick: String,
        #[serde(default)]
        password: Option<String>,
        /// Also store an autojoin bookmark (XEP-0402) so the room returns next session.
        #[serde(default)]
        remember: bool,
        /// Save `password` in the Keychain / Keystore once the room accepts it.
        #[serde(default)]
        save_password: bool,
    },
    LeaveRoom {
        room: String,
        /// Also remove the room's bookmark.
        #[serde(default)]
        forget: bool,
    },
    SendRoomMessage {
        room: String,
        body: String,
        #[serde(default)]
        client_id: Option<String>,
        #[serde(default)]
        replace: Option<String>,
        #[serde(default)]
        reply: Option<ReplyTo>,
    },
    /// Publish a new avatar for the account (XEP-0084) from a local image file
    /// chosen by the user in the host's file dialog.
    SetAvatar {
        path: String,
    },
    /// Fetch (or re-emit from cache) the avatar for a bare JID, a room JID or
    /// a room occupant (`room@service/nick`).
    GetAvatar {
        jid: String,
    },
    /// Work out what an address is (a person's account, an existing room, or
    /// a room that would be created on a MUC service) via disco#info.
    /// Answered by `address_info` carrying the same `request_id`.
    ResolveAddress {
        jid: String,
        request_id: String,
    },
    /// List public rooms. Without `service`, use the account server's MUC
    /// service(s) found via disco#items + disco#info. Answered by
    /// `room_services` (when service discovery ran) and `room_directory`.
    DiscoverRooms {
        #[serde(default)]
        service: Option<String>,
    },
    /// Answer a contact request (RFC 6121 subscription). Accepting also asks
    /// to see their presence in return, unless we already do.
    AnswerSubscription {
        jid: String,
        accept: bool,
    },
    /// Your own availability: `online` | `away` | `xa` | `dnd`, and an optional status message.
    /// Kept for the session and sent again after a reconnect.
    SetPresence {
        show: String,
        #[serde(default)]
        status: Option<String>,
    },
    /// Add someone to the roster and ask to see their presence.
    AddContact {
        jid: String,
        #[serde(default)]
        name: Option<String>,
    },
    RenameContact {
        jid: String,
        name: String,
    },
    /// Remove from the roster (this also cancels both presence subscriptions).
    RemoveContact {
        jid: String,
    },
    /// XEP-0085 chat state for a DM: `composing` | `paused` | `active`.
    /// Only sent to contacts (or people who sent us chat states).
    ChatState {
        to: String,
        state: String,
    },
    /// XEP-0313: a page of server history for a DM (bare JID) or a room.
    /// Without `before`, the newest page; otherwise the page before that archive id.
    LoadHistory {
        jid: String,
        #[serde(default)]
        before: Option<String>,
    },

    // ---- Spacebar (a second, independent session) ----
    /// Sign in to a Spacebar instance. The password travels only over the
    /// stdin pipe; what can be saved (when `remember` is set) is the session
    /// token the instance hands back, never the password.
    SbConnect {
        /// Instance address, e.g. `spacebar.chat` or `localhost:3001`.
        instance: String,
        /// Email (or phone) the account was registered with.
        login: String,
        #[serde(default)]
        password: String,
        /// Keep the session token in the macOS Keychain after sign-in.
        #[serde(default)]
        remember: bool,
        /// Sign in with the token saved in the Keychain (no password).
        #[serde(default)]
        use_saved: bool,
    },
    /// Six-digit authenticator code (or a backup code) after `sb_mfa_required`.
    SbMfa {
        code: String,
    },
    /// Close the Spacebar session. With `forget`, also end the session on
    /// the instance and remove the saved token (signing out).
    SbDisconnect {
        #[serde(default)]
        forget: bool,
    },
    /// Remove a saved Spacebar token from the Keychain.
    SbForgetToken {
        instance: String,
        login: String,
    },
    SbSend {
        channel_id: String,
        body: String,
        #[serde(default)]
        client_id: Option<String>,
        /// Reply to this message (in the same channel).
        #[serde(default)]
        reply_to: Option<String>,
    },
    SbEdit {
        channel_id: String,
        message_id: String,
        body: String,
    },
    SbDelete {
        channel_id: String,
        message_id: String,
    },
    /// Add or remove your reaction. `emoji` is a unicode emoji or `name:id`.
    SbReact {
        channel_id: String,
        message_id: String,
        emoji: String,
        add: bool,
    },
    /// "You are typing" (best effort).
    SbTyping {
        channel_id: String,
    },
    /// Fetch an attachment or embed image from the instance (answered by `sb_avatar`).
    SbMedia {
        key: String,
        url: String,
        /// Tried when `url` gives nothing (the site's own copy, or the instance's).
        #[serde(default)]
        alt: Option<String>,
    },
    /// Send a friend request to `username#discriminator`.
    SbFriendRequest {
        username: String,
        discriminator: String,
    },
    /// `kind`: "friend" (send or accept a request) or "block".
    SbSetRelationship {
        user_id: String,
        kind: String,
    },
    /// Remove a friend, cancel or decline a request, or unblock.
    SbRemoveRelationship {
        user_id: String,
    },
    /// Join a guild with an invite code or link.
    SbJoinInvite {
        code: String,
    },
    SbCreateGuild {
        name: String,
    },
    /// `kind`: 0 text, 4 category, 5 announcements.
    SbCreateChannel {
        guild_id: String,
        name: String,
        #[serde(default)]
        kind: u8,
        #[serde(default)]
        parent_id: Option<String>,
    },
    SbUpdateChannel {
        channel_id: String,
        #[serde(default)]
        name: Option<String>,
        #[serde(default)]
        topic: Option<String>,
        /// Seconds each person waits between messages (slow mode), 0–21600.
        #[serde(default)]
        slowmode: Option<u32>,
        #[serde(default)]
        nsfw: Option<bool>,
    },
    SbDeleteChannel {
        channel_id: String,
    },
    SbCreateRole {
        guild_id: String,
        name: String,
    },
    SbUpdateRole {
        guild_id: String,
        role_id: String,
        #[serde(default)]
        name: Option<String>,
        /// One colour, two (a gradient) or three ("holographic").
        #[serde(default)]
        colors: Option<Vec<u32>>,
        #[serde(default)]
        hoist: Option<bool>,
        /// Decimal permission bitfield.
        #[serde(default)]
        permissions: Option<String>,
    },
    SbDeleteRole {
        guild_id: String,
        role_id: String,
    },
    /// Give (`add`) or take a role from a member.
    SbMemberRole {
        guild_id: String,
        user_id: String,
        role_id: String,
        add: bool,
    },
    /// Start a thread from a message.
    SbCreateThread {
        channel_id: String,
        message_id: String,
        name: String,
    },
    /// Vote in a poll (replaces your earlier votes; empty removes them).
    SbVote {
        channel_id: String,
        message_id: String,
        answer_ids: Vec<String>,
    },
    /// online | idle | dnd | invisible (synced, and kept for next time)
    SbSetStatus {
        status: String,
    },
    /// Join a voice channel (or, without a guild, the call of a direct message).
    SbVoiceJoin {
        #[serde(default)]
        guild_id: Option<String>,
        channel_id: String,
        #[serde(default)]
        muted: bool,
        #[serde(default)]
        deafened: bool,
        /// Devices from `sb_voice_devices`; none: the system's choice.
        #[serde(default)]
        input: Option<String>,
        #[serde(default)]
        output: Option<String>,
        /// People you turned louder or softer, in percent.
        #[serde(default)]
        volumes: std::collections::HashMap<String, u32>,
    },
    SbVoiceLeave,
    /// How loud one person plays for you, in percent (100: as they come).
    SbVoiceVolume {
        user_id: String,
        percent: u32,
    },
    /// Ask for the microphones and speakers there are.
    SbVoiceDevices,
    /// Use other ones, also in the middle of a call.
    SbVoiceUse {
        #[serde(default)]
        input: Option<String>,
        #[serde(default)]
        output: Option<String>,
    },
    /// Your microphone and what you hear, in the call you are in.
    SbVoiceMute {
        muted: bool,
        deafened: bool,
    },
    /// Your custom status; nothing in it clears it. `expires_at`: when it goes away (ms).
    SbSetCustomStatus {
        #[serde(default)]
        text: String,
        #[serde(default)]
        emoji: Option<String>,
        #[serde(default)]
        expires_at: Option<u64>,
    },
    /// The order of your servers, and their folders (synced). Every server has an entry: a
    /// folder has an `id`, a loose server is alone in one without.
    SbSetFolders {
        folders: Vec<SbFolder>,
    },
    /// Your sign-in details (answered by `sb_account`).
    SbAccount,
    /// Change your email, tag or password. Needs the current password.
    SbEditAccount {
        #[serde(default)]
        password: Option<Secret>,
        #[serde(default)]
        email: Option<String>,
        #[serde(default)]
        discriminator: Option<String>,
        #[serde(default)]
        new_password: Option<Secret>,
    },
    /// Start turning on two-factor authentication (answered by `sb_mfa_setup`).
    SbMfaSetup,
    SbMfaEnable {
        password: Secret,
        secret: Secret,
        code: String,
    },
    /// A code from the authenticator, or a backup code.
    SbMfaDisable {
        code: String,
    },
    /// Your backup codes, or new ones (answered by `sb_backup_codes`).
    SbBackupCodes {
        password: Secret,
        #[serde(default)]
        regenerate: bool,
    },
    SbRemoveKey {
        id: String,
    },
    /// Disable or (`delete`) delete your account. `confirm` has to be your username.
    SbCloseAccount {
        password: Secret,
        delete: bool,
        confirm: String,
    },
    /// Open a group DM with these people.
    SbGroupDm {
        user_ids: Vec<String>,
    },
    /// Load the 50 messages before `before`, around `around` (to jump to one), or the newest 50.
    SbHistory {
        channel_id: String,
        #[serde(default)]
        before: Option<String>,
        #[serde(default)]
        around: Option<String>,
    },
    /// Mark a channel read up to this message (syncs to your other devices).
    SbAck {
        channel_id: String,
        message_id: String,
    },
    /// Mark many channels read at once (Mark all as read).
    SbAckBulk {
        read_states: Vec<SbAckEntry>,
    },
    /// Recent messages that mention you, across servers (answered by `sb_mentions`).
    SbMentions {
        #[serde(default)]
        before: Option<String>,
    },
    /// List a channel's pinned messages (answered by `sb_pins`).
    SbPins {
        channel_id: String,
    },
    /// Pin or unpin a message (needs Pin Messages).
    SbPin {
        channel_id: String,
        message_id: String,
        pin: bool,
    },
    /// Remove someone from a guild (needs Kick Members).
    SbKick {
        guild_id: String,
        user_id: String,
    },
    /// Ban someone from a guild (needs Ban Members), optionally deleting their recent messages.
    SbBan {
        guild_id: String,
        user_id: String,
        /// Days of their messages to delete, 0–7.
        #[serde(default)]
        delete_days: u8,
    },
    /// Search a guild's messages (answered by `sb_search`). `offset` pages through results (25 a page).
    /// `query` may be empty when another filter is set.
    SbSearch {
        guild_id: String,
        query: String,
        #[serde(default)]
        channel_id: Option<String>,
        #[serde(default)]
        offset: u32,
        /// Only messages by this person.
        #[serde(default)]
        author_id: Option<String>,
        /// Only messages that mention this person.
        #[serde(default)]
        mentions: Option<String>,
        /// Only messages sent after / before these times (ms since the epoch).
        #[serde(default)]
        after: Option<u64>,
        #[serde(default)]
        before: Option<u64>,
        /// Oldest first.
        #[serde(default)]
        oldest: bool,
    },
    /// Delete a guild you own.
    SbDeleteGuild {
        guild_id: String,
    },
    /// Archive or unarchive a thread.
    SbArchiveThread {
        channel_id: String,
        archived: bool,
    },
    /// Set a channel permission overwrite: `kind` 0 = role, 1 = member. Bitfields as decimal strings.
    SbSetOverwrite {
        channel_id: String,
        id: String,
        kind: u8,
        allow: String,
        deny: String,
    },
    /// Remove a channel permission overwrite.
    SbDeleteOverwrite {
        channel_id: String,
        id: String,
    },

    // ---- XMPP additions (2026-12-17, second round) ----
    /// Share a file (XEP-0363 upload, then a message with its link and XEP-0066 OOB).
    /// `room`: `to` is a room. The path comes from the host's file dialog.
    SendFile {
        to: String,
        #[serde(default)]
        room: bool,
        path: String,
        #[serde(default)]
        body: Option<String>,
        #[serde(default)]
        client_id: Option<String>,
    },
    /// Fetch an image someone shared (https only), answered by `media`.
    GetMedia {
        key: String,
        url: String,
    },
    /// Set your reactions to a message (XEP-0444): the full set, empty to clear.
    /// `id`: DMs the message id, rooms the room's stanza-id.
    SendReaction {
        to: String,
        #[serde(default)]
        room: bool,
        id: String,
        emojis: Vec<String>,
    },
    /// Delete one of your messages for everyone (XEP-0424). `id` as for corrections.
    Retract {
        to: String,
        #[serde(default)]
        room: bool,
        id: String,
    },
    /// Invite someone to a room (XEP-0249 direct invitation).
    InviteToRoom {
        room: String,
        jid: String,
        #[serde(default)]
        reason: Option<String>,
    },
    /// Moderate an occupant (XEP-0045): `action` kick | ban | mute | unmute.
    Moderate {
        room: String,
        nick: String,
        action: String,
        #[serde(default)]
        reason: Option<String>,
    },
    /// Change a room's topic.
    SetSubject {
        room: String,
        subject: String,
    },
    /// Call someone (XMPP). Devices as in `sb_voice_join`.
    XCallStart {
        jid: String,
        #[serde(default)]
        muted: bool,
        #[serde(default)]
        input: Option<String>,
        #[serde(default)]
        output: Option<String>,
    },
    /// Pick up the call that rings.
    XCallAnswer {
        #[serde(default)]
        muted: bool,
        #[serde(default)]
        input: Option<String>,
        #[serde(default)]
        output: Option<String>,
    },
    /// Hang up, stop calling, or turn the caller down.
    XCallEnd,
    XCallMute {
        muted: bool,
        deafened: bool,
    },
    XCallUse {
        #[serde(default)]
        input: Option<String>,
        #[serde(default)]
        output: Option<String>,
    },
    /// Ring: `in` (someone calls), `out` (you wait for an answer), or nothing (stop).
    CallRing {
        #[serde(default)]
        tone: Option<String>,
        #[serde(default)]
        output: Option<String>,
    },
    /// Settings of all calls: take noise out of the microphone; ring and play small sounds.
    CallSettings {
        noise: bool,
        sounds: bool,
    },
    /// OMEMO state of a 1:1 chat (answered with `omemo_chat`); looks up their devices if needed.
    OmemoChat {
        jid: String,
    },
    /// Encrypt this chat (`true`), don't (`false`), or decide by whether they publish devices (`null`).
    OmemoSet {
        jid: String,
        enabled: Option<bool>,
    },
    /// Trust one of a contact's (or your own other) devices: `verified` (you compared the
    /// fingerprint), `trusted` (trust without checking) or `distrusted`.
    OmemoTrust {
        jid: String,
        device: u32,
        trust: String,
    },
    /// Keep (or stop keeping) XMPP message history on this computer.
    HistorySettings {
        keep: bool,
    },
    /// Delete the XMPP history saved on this computer.
    ClearHistory,
    /// Spacebar link previews: load their pictures from any public site (true),
    /// or only from the instance and GIF services (false).
    MediaSettings {
        any_site: bool,
    },
    /// Keep Spacebar servers, recent messages and pictures on this device (`spacebar/cache.rs`).
    /// Turning it off deletes them.
    CacheSettings {
        keep: bool,
    },
    /// How much is kept (answered with `sb_cache`); `clear` deletes it first.
    SbCache {
        #[serde(default)]
        clear: bool,
    },
    /// Android host only (never from the UI): the saved passwords and sign-in
    /// tokens it keeps encrypted with the Android Keystore, handed over once
    /// at start. They stay in this process's memory; see `keychain.rs`.
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    HostSecrets {
        items: Vec<HostSecretItem>,
    },
    /// Ask the gateway for a guild's member list as seen from a channel
    /// (answered by `sb_member_list`).
    SbMembers {
        guild_id: String,
        channel_id: String,
        /// First member to list (0, 300, 600…); each request covers 300.
        #[serde(default)]
        start: u32,
    },
    /// How many members a server has, and each of its roles (answered by `sb_role_counts`).
    SbRoleCounts {
        guild_id: String,
    },
    /// A user's profile, with their membership in `guild_id` if given.
    SbProfile {
        user_id: String,
        #[serde(default)]
        guild_id: Option<String>,
    },
    /// Create an invite to a channel (answered by `sb_invite`). `max_age` in seconds
    /// (0: never expires; one day when left out), `max_uses` 0: no limit.
    SbCreateInvite {
        channel_id: String,
        #[serde(default)]
        max_age: Option<u32>,
        #[serde(default)]
        max_uses: Option<u32>,
    },
    /// Leave a guild.
    SbLeaveGuild {
        guild_id: String,
    },
    /// Change a guild's name and/or description (needs Manage Server).
    SbUpdateGuild {
        guild_id: String,
        #[serde(default)]
        name: Option<String>,
        #[serde(default)]
        description: Option<String>,
    },
    /// Open (or create) the direct message channel with a user.
    SbOpenDm {
        user_id: String,
    },

    // ---- Spacebar additions (0.4.0) ----
    /// Your notification settings for a guild (answered by `sb_notify`). Only what is given changes.
    SbNotifyGuild {
        guild_id: String,
        #[serde(default)]
        muted: Option<bool>,
        /// With `muted`: for how many minutes (0: until you unmute).
        #[serde(default)]
        minutes: u32,
        /// 0 every message, 1 only mentions, 2 nothing.
        #[serde(default)]
        level: Option<u8>,
        #[serde(default)]
        suppress_everyone: Option<bool>,
        #[serde(default)]
        suppress_roles: Option<bool>,
        #[serde(default)]
        hide_muted: Option<bool>,
    },
    /// Your notification settings for one channel. The server keeps mute and level together,
    /// so both are always sent. `until` (ms) keeps a running mute's end; `level` 3: as the guild.
    SbNotifyChannel {
        guild_id: String,
        channel_id: String,
        muted: bool,
        #[serde(default)]
        minutes: u32,
        #[serde(default)]
        until: Option<u64>,
        level: u8,
    },
    /// Edit your profile. Only what is given changes; a new username needs your password.
    SbEditProfile {
        #[serde(default)]
        username: Option<String>,
        #[serde(default)]
        password: Option<Secret>,
        #[serde(default)]
        bio: Option<String>,
        #[serde(default)]
        pronouns: Option<String>,
        #[serde(default)]
        accent_color: Option<u32>,
        #[serde(default)]
        remove_avatar: bool,
        #[serde(default)]
        remove_banner: bool,
    },
    /// Set a picture from a file the user picked in the host's dialog. `what`: avatar | banner
    /// (yours), guild_icon | guild_banner, or emoji (named `name`).
    SbSetPicture {
        what: String,
        path: String,
        #[serde(default)]
        guild_id: Option<String>,
        #[serde(default)]
        name: Option<String>,
    },
    /// Set a nickname in a guild (empty: none). Your own, or someone else's (Manage Nicknames).
    SbSetNick {
        guild_id: String,
        user_id: String,
        nick: String,
    },
    /// Your private note about someone (answered by `sb_note`).
    SbGetNote {
        user_id: String,
    },
    SbSetNote {
        user_id: String,
        note: String,
    },
    /// Send several files in one message. Paths come from the host's file dialog.
    SbSendFiles {
        channel_id: String,
        files: Vec<SbFile>,
        body: String,
        #[serde(default)]
        client_id: Option<String>,
        #[serde(default)]
        reply_to: Option<String>,
    },
    /// A small picture of a picked file, before it is sent (answered by `sb_avatar`, key `f:<id>`).
    /// Host only: the UI never supplies a path.
    SbFilePreview {
        key: String,
        path: String,
    },
    /// Servers anyone may find on the instance, a page at a time. Answered by `sb_discover`.
    SbDiscover {
        #[serde(default)]
        offset: u32,
    },
    /// Join one of them, without an invite.
    SbJoinGuild {
        guild_id: String,
    },
    /// Search the instance's GIF service, or list popular ones (empty query). Answered by `sb_gifs`.
    SbGifs {
        query: String,
    },
    SbSendPoll {
        channel_id: String,
        question: String,
        answers: Vec<String>,
        hours: u32,
        #[serde(default)]
        multi: bool,
        #[serde(default)]
        client_id: Option<String>,
    },
    /// Who reacted with an emoji (`emoji` as for `sb_react`; answered by `sb_reactors`).
    SbReactors {
        channel_id: String,
        message_id: String,
        emoji: String,
    },
    /// Time someone out for this many minutes (0 ends it). Needs Timeout Members.
    SbTimeout {
        guild_id: String,
        user_id: String,
        minutes: u32,
    },
    /// People banned from a guild (answered by `sb_bans`).
    SbBans {
        guild_id: String,
    },
    SbUnban {
        guild_id: String,
        user_id: String,
    },
    /// A guild's invites (answered by `sb_invites`; needs Manage Server).
    SbInvites {
        guild_id: String,
    },
    SbDeleteInvite {
        guild_id: String,
        code: String,
    },
    SbRenameEmoji {
        guild_id: String,
        emoji_id: String,
        name: String,
    },
    SbDeleteEmoji {
        guild_id: String,
        emoji_id: String,
    },
    /// Where your account is signed in (answered by `sb_sessions`).
    SbSessions,
    /// Sign one of those devices out.
    SbEndSession {
        id: String,
    },
}

/// A file to send, as picked in the host's dialog.
#[derive(Debug, Deserialize, Clone)]
pub struct SbFile {
    pub path: String,
    /// Hidden until tapped.
    #[serde(default)]
    pub spoiler: bool,
}

#[derive(Debug, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ConnState {
    Disconnected,
    Connecting,
    Online,
    Reconnecting,
}

#[derive(Debug, Serialize, Clone)]
pub struct Bookmark {
    pub room: String,
    pub name: Option<String>,
    pub nick: Option<String>,
    pub autojoin: bool,
}

#[derive(Debug, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RoomStatus {
    Joining,
    Joined,
    Left,
    Error,
}

/// Room metadata from disco#info (XEP-0045 §6.4, muc#roominfo).
#[derive(Debug, Serialize, Clone, Default)]
pub struct RoomInfo {
    pub name: Option<String>,
    pub description: Option<String>,
    pub occupants: Option<u32>,
    pub password_protected: bool,
    pub members_only: bool,
    pub moderated: bool,
    pub persistent: bool,
    pub public: bool,
    pub nonanonymous: bool,
    /// The room keeps a server archive (XEP-0313), so older messages can be loaded.
    #[serde(default)]
    pub archived: bool,
}

#[derive(Debug, Serialize, Clone)]
pub struct DirectoryItem {
    pub room: String,
    pub name: Option<String>,
}

#[derive(Debug, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AddressKind {
    /// A user account (or anything that is not a MUC).
    Account,
    /// An existing room.
    Room,
    /// No such room yet, but the domain is a MUC service: joining creates it
    /// (if the service allows room creation).
    NewRoom,
    /// The address could not be classified (e.g. the server did not answer).
    Unknown,
}

#[derive(Debug, Serialize, Clone)]
pub struct Contact {
    pub jid: String,
    pub name: Option<String>,
    pub subscription: String,
    /// We asked to see their presence and they haven't answered (roster `ask="subscribe"`).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub pending: bool,
}

/// One archived message (XEP-0313).
#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct HistoryItem {
    /// The archive's id for it (pass as `before` to page further back).
    pub id: String,
    /// The message's own id (origin-id or id attribute), to match copies Arkta already shows.
    pub msg_id: Option<String>,
    /// DMs: the sender's bare JID. Rooms: the sender's nick.
    pub sender: String,
    pub own: bool,
    pub body: String,
    pub timestamp: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replace: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply: Option<ReplyRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attachment: Option<XAttachment>,
    /// End-to-end encryption: `omemo` (decrypted from a device you trust), `omemo_untrusted`
    /// (decrypted, but from a device you haven't trusted), `omemo_error` (couldn't be decrypted
    /// here; `body` says so). Absent: not end-to-end encrypted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub e2ee: Option<String>,
}

/// One OMEMO device in `omemo_chat`.
#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct OmemoDevice {
    pub id: u32,
    /// Hex in groups of 8, once its key is known.
    pub fingerprint: Option<String>,
    /// `trusted` | `verified` | `undecided` | `distrusted`.
    pub trust: &'static str,
    /// In the device list they publish now.
    pub active: bool,
    /// One of your own other devices.
    pub own: bool,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct OmemoChat {
    pub jid: String,
    /// Messages you send now are encrypted.
    pub enabled: bool,
    /// Your choice for this chat (`null`: on once they've published devices).
    pub choice: Option<bool>,
    /// They publish OMEMO devices.
    pub available: bool,
    pub devices: Vec<OmemoDevice>,
}

/// A file shared over XMPP (its https link, from XEP-0066 OOB).
#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Default)]
pub struct XAttachment {
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}

/// A message kept on this computer (XMPP history, `cached`), and the line format of the history files.
#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Default)]
pub struct SavedMsg {
    /// The message's own id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// The server archive's id for it (XEP-0313), when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aid: Option<String>,
    /// Rooms: the id the room gave it (XEP-0359).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sid: Option<String>,
    /// Rooms: the sender's occupant id (XEP-0421).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub occ: Option<String>,
    /// DMs: bare JID. Rooms: nick.
    pub sender: String,
    pub own: bool,
    pub body: String,
    pub ts: u64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub edited: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub retracted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply: Option<ReplyRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachment: Option<XAttachment>,
    /// End-to-end encryption (see `HistoryItem::e2ee`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub e2ee: Option<String>,
    /// Reactions by sender (bare JID or nick).
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub reactions: std::collections::BTreeMap<String, Vec<String>>,
}

/// What a message replies to (XEP-0461), as sent by the UI.
#[derive(Debug, Deserialize, Clone, PartialEq)]
pub struct ReplyTo {
    /// DMs: the message's id. Rooms: the id the room gave it, else its id.
    pub id: String,
    /// The author: a bare JID in DMs, `room@service/nick` in rooms.
    #[serde(default)]
    pub to: Option<String>,
    /// The quoted text, sent as a fallback for clients without replies (XEP-0428).
    #[serde(default)]
    pub quote: Option<String>,
}

/// What a received message replies to.
#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct ReplyRef {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
}

// ---- Spacebar ----

#[derive(Debug, Serialize, Clone, Default, PartialEq)]
pub struct SbUser {
    pub id: String,
    pub username: String,
    /// `global_name`, when the user set one.
    pub display_name: Option<String>,
    /// Avatar hash; the image itself arrives as `sb_avatar` (key `u:<id>`).
    pub avatar: Option<String>,
    /// The four digits after `#` ("1234"); None when the instance has none ("0").
    pub discriminator: Option<String>,
    /// A bot account, or a webhook's message.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub bot: bool,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbChannel {
    pub id: String,
    pub guild_id: Option<String>,
    /// Channel type: 0 text, 1 DM, 2 voice, 3 group DM, 4 category, 5 announcements.
    pub kind: u8,
    pub name: Option<String>,
    pub topic: Option<String>,
    pub position: i64,
    pub parent_id: Option<String>,
    /// The other people in a DM or group DM.
    pub recipients: Vec<SbUser>,
    pub last_message_id: Option<String>,
    /// Permission overwrites, in the order the instance applies them.
    pub overwrites: Vec<SbOverwrite>,
    /// A thread that was archived (thread_metadata.archived).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub archived: bool,
    /// Who started a thread (they may archive it without Manage Threads).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner_id: Option<String>,
    /// The channel's own icon (an image hash on the CDN's channel-icons).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    /// Slow mode: seconds each person waits between messages.
    #[serde(skip_serializing_if = "is_zero")]
    pub slowmode: u32,
    /// Marked for adults.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub nsfw: bool,
}

fn is_zero(n: &u32) -> bool {
    *n == 0
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbVoiceDevice {
    pub id: String,
    pub name: String,
}

/// Someone's place in voice. No channel: not in voice.
#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbVoiceState {
    pub user_id: String,
    pub guild_id: Option<String>,
    pub channel_id: Option<String>,
    /// Muted, by themselves or by a moderator.
    pub muted: bool,
    pub deafened: bool,
}

/// Your notification settings in a guild (READY's `user_guild_settings`).
#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbNotify {
    pub guild_id: String,
    pub muted: bool,
    /// When the mute ends (ms); None: it doesn't.
    pub until: Option<u64>,
    /// 0 every message, 1 only mentions, 2 nothing.
    pub level: u8,
    pub suppress_everyone: bool,
    pub suppress_roles: bool,
    pub hide_muted: bool,
    pub channels: Vec<SbNotifyChan>,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbNotifyChan {
    pub id: String,
    pub muted: bool,
    pub until: Option<u64>,
    /// As for a guild, or 3: whatever the guild uses.
    pub level: u8,
}

/// A server in the instance's public list.
#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbPublicGuild {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub members: u64,
    pub online: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    /// Anyone can join. Some instances also list servers that still need an invite.
    pub open: bool,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbGif {
    pub id: String,
    pub title: String,
    /// The page to post in the message (it embeds as the GIF).
    pub url: String,
    /// The GIF file itself, for the preview.
    pub src: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbBanEntry {
    pub user: SbUser,
    pub reason: Option<String>,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbInviteEntry {
    pub code: String,
    pub channel_id: Option<String>,
    pub inviter: Option<SbUser>,
    /// ms since the epoch; None: never.
    pub expires: Option<u64>,
}

/// A device your account is signed in on.
#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbSession {
    /// The instance's hash of the session id (not a secret).
    pub id: String,
    pub client: String,
    pub os: Option<String>,
    pub location: Option<String>,
    pub last_used: Option<u64>,
    /// The device you're looking from.
    pub current: bool,
}

/// Settings Spacebar keeps for you across devices.
#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbSettings {
    /// online | idle | dnd | invisible
    pub status: String,
    pub custom: Option<SbCustomStatus>,
    pub folders: Vec<SbFolder>,
}

impl Default for SbSettings {
    fn default() -> Self {
        SbSettings { status: "online".into(), custom: None, folders: vec![] }
    }
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbCustomStatus {
    pub text: String,
    pub emoji: Option<String>,
    pub expires_at: Option<u64>,
}

/// An entry of the server list: a folder (with an `id`), or one server on its own.
#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct SbFolder {
    #[serde(default)]
    pub id: Option<u64>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub color: Option<u32>,
    pub guild_ids: Vec<String>,
}

/// Your sign-in details, for the account settings.
#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbAccount {
    pub username: String,
    pub discriminator: Option<String>,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub verified: bool,
    /// Two-factor authentication is on.
    pub mfa: bool,
    pub keys: Vec<SbSecurityKey>,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbSecurityKey {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Deserialize, Clone, PartialEq)]
pub struct SbAckEntry {
    pub channel_id: String,
    pub message_id: String,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbOverwrite {
    /// Role id or user id.
    pub id: String,
    /// 0 role, 1 member.
    pub kind: u8,
    /// Permission bitfields as decimal strings (they exceed 2^53).
    pub allow: String,
    pub deny: String,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbRole {
    pub id: String,
    pub name: String,
    /// 0xRRGGBB; 0 = no colour.
    pub color: u32,
    /// The colours after `color`: one makes a gradient, two the "holographic" style.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub blend: Vec<u32>,
    /// Icon hash; the image arrives as `sb_avatar` (key `ri:<id>`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    /// An emoji instead of a picture.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub emoji: Option<String>,
    pub position: i64,
    /// Shown as its own group in the member list.
    pub hoist: bool,
    pub permissions: String,
}

/// A badge the instance gave someone.
#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbBadge {
    pub id: String,
    pub description: String,
    /// Picture hash; the image arrives as `sb_avatar` (key `b:<hash>`).
    pub icon: Option<String>,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbMember {
    pub guild_id: String,
    pub user: SbUser,
    pub nick: Option<String>,
    /// Role ids, without @everyone (whose id is the guild id).
    pub roles: Vec<String>,
    pub joined_at: Option<String>,
    /// Timed out until (ms since the epoch), if in the future when sent.
    pub timed_out_until: Option<u64>,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbListGroup {
    /// A role id, "online" or "offline".
    pub id: String,
    pub count: u64,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbListEntry {
    /// The group this member is listed under.
    pub group: String,
    pub member: SbMember,
    /// online | idle | dnd | offline (anything else the instance reports, such as a
    /// never-connected "unknown" session, counts as offline)
    pub status: String,
    /// Custom status or activity, e.g. "Playing chess", at most 128 chars.
    pub activity: Option<String>,
}

#[derive(Debug, Serialize, Clone, PartialEq, Default)]
pub struct SbEmbed {
    pub color: Option<u32>,
    pub author: Option<String>,
    pub title: Option<String>,
    pub url: Option<String>,
    pub description: Option<String>,
    pub fields: Vec<SbEmbedField>,
    pub footer: Option<String>,
    /// The embed carries an image, video or thumbnail.
    pub media: bool,
    /// Image or thumbnail URL (https), the instance's proxy copy when there is one.
    pub image: Option<String>,
    /// Where else the picture is, when `image` can't be loaded.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_alt: Option<String>,
    /// Its size, when the instance gives it (for the shape of the preview).
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// The embed's type: rich, image, video, gifv, article or link.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// The site it's from ("YouTube").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    /// A small picture beside the text (a link preview's thumbnail), when `image` isn't used for it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumb: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumb_alt: Option<String>,
    /// It's a video: the picture is its still, and tapping opens `url`.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub video: bool,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbEmbedField {
    pub name: String,
    pub value: String,
}

/// A sticker on a message. Its picture is asked for as `st:<id>`.
#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbSticker {
    pub id: String,
    pub name: String,
    /// It is drawn from an animation file (Lottie), which Arkta can't show.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub drawn: bool,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbReply {
    pub id: Option<String>,
    /// None when the original was deleted.
    pub author: Option<SbUser>,
    pub content: String,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbPoll {
    pub question: String,
    pub answers: Vec<SbPollAnswer>,
    /// More than one answer may be picked.
    pub multi: bool,
    /// When voting ends (ms since the epoch).
    pub expires: Option<u64>,
    pub finalized: bool,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbPollAnswer {
    pub id: String,
    pub text: String,
    pub count: u32,
    /// You voted for this answer.
    pub me: bool,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbReaction {
    /// Unicode emoji, or a custom emoji's name.
    pub emoji: String,
    /// Custom emoji id.
    pub emoji_id: Option<String>,
    pub count: u32,
    /// You reacted with this emoji.
    pub me: bool,
}

/// Where you last read a channel (from READY's read_state).
#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbReadState {
    pub channel_id: String,
    pub last_read: Option<String>,
    pub mentions: u32,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbThreadRef {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbRelationship {
    /// The other user's id.
    pub id: String,
    /// 1 friend, 2 blocked, 3 incoming request, 4 outgoing request.
    pub kind: u8,
    /// None on updates that leave the user out (keep the old one).
    pub user: Option<SbUser>,
    pub nickname: Option<String>,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbGuild {
    pub id: String,
    pub name: String,
    /// Icon hash; the image arrives as `sb_avatar` (key `g:<id>`).
    pub icon: Option<String>,
    /// None on updates that do not carry the channel list (keep the old one).
    pub channels: Option<Vec<SbChannel>>,
    /// Banner hash; the image arrives as `sb_avatar` (key `gb:<id>`).
    pub banner: Option<String>,
    pub description: Option<String>,
    pub owner_id: Option<String>,
    /// None when the update does not carry roles (keep the old ones).
    pub roles: Option<Vec<SbRole>>,
    pub member_count: Option<u64>,
    /// Custom emoji (None on updates that don't carry them: keep the old ones).
    pub emojis: Option<Vec<SbEmoji>>,
}

/// A guild's custom emoji; its image is `cdn/emojis/<id>.png` (or .gif when animated).
#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbEmoji {
    pub id: String,
    pub name: String,
    pub animated: bool,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbAttachment {
    pub id: String,
    pub filename: String,
    pub size: u64,
    /// Download address (https, or http on a loopback instance).
    pub url: Option<String>,
    pub content_type: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SbMessage {
    pub id: String,
    pub channel_id: String,
    pub guild_id: Option<String>,
    pub author: SbUser,
    pub content: String,
    pub timestamp: u64,
    pub edited: bool,
    pub attachments: Vec<SbAttachment>,
    pub own: bool,
    /// Message type: 0 default, 19 reply, 7 member join, 6 pin, …
    pub kind: u8,
    pub embeds: Vec<SbEmbed>,
    pub stickers: Vec<SbSticker>,
    pub reply: Option<SbReply>,
    /// Content came from a forwarded message.
    pub forwarded: bool,
    pub poll: Option<SbPoll>,
    /// Users mentioned, so `<@id>` can be shown by name.
    pub mentions: Vec<SbUser>,
    pub reactions: Vec<SbReaction>,
    /// The thread started from this message.
    pub thread: Option<SbThreadRef>,
    pub flags: u64,
    /// The server pinged @everyone/@here (only set when the author was allowed to).
    #[serde(default)]
    pub mention_everyone: bool,
    /// Roles the server pinged.
    #[serde(default)]
    pub mention_roles: Vec<String>,
    #[serde(default)]
    pub pinned: bool,
}

/// One saved secret from the Android host.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
#[derive(Deserialize)]
pub struct HostSecretItem {
    pub service: String,
    pub account: String,
    pub secret: Secret,
}

/// A password or token. Its `Debug` never shows the value; it serialises as
/// the plain string (only ever to the host, in `host_secret`).
#[derive(Clone, Deserialize, Serialize)]
#[serde(transparent)]
pub struct Secret(pub String);

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Secret(<hidden>)")
    }
}

#[cfg_attr(not(target_os = "android"), allow(dead_code))]
#[derive(Debug, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SecretOp {
    Set,
    Delete,
}

/// Events emitted to the host on stdout.
#[derive(Debug, Serialize, Clone)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Event {
    Ready {
        version: &'static str,
    },
    /// Android only, for the host and never forwarded to the UI: keep
    /// (`set`, encrypted with the Android Keystore) or delete a saved
    /// password or sign-in token. Sent only where macOS would use the Keychain.
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    HostSecret {
        op: SecretOp,
        service: String,
        account: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        secret: Option<Secret>,
    },
    Pong {
        version: &'static str,
    },
    Licenses {
        groups: Vec<crate::notices::Group>,
    },
    Plugins {
        plugins: Vec<crate::plugins::Plugin>,
        /// The one just added.
        #[serde(skip_serializing_if = "Option::is_none")]
        added: Option<String>,
        /// Why a file wasn't added, or a plugin not removed.
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    LicenseText {
        id: usize,
        text: String,
    },
    /// One step of signing in (DNS, TCP, TLS, SASL), for the sign-in log.
    /// Never contains credentials.
    LoginProgress {
        step: String,
    },
    /// Whether a password for `jid` is now saved in the Keychain.
    PasswordSaved {
        jid: String,
        saved: bool,
    },
    ConnectionState {
        state: ConnState,
        #[serde(skip_serializing_if = "Option::is_none")]
        jid: Option<String>,
    },
    MessageReceived {
        id: Option<String>,
        from: String,
        body: String,
        /// When it was sent: the XEP-0203 delay stamp for messages the server
        /// stored while we were offline, otherwise when it arrived.
        timestamp: u64,
        /// Delivered late (carried a XEP-0203 delay).
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        delayed: bool,
        /// A message you sent from another device (XEP-0280 sent carbon): `from` is then
        /// the person it was sent to, the conversation it belongs in.
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        own: bool,
        /// A copy delivered because carbons are on (XEP-0280).
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        carbon: bool,
        /// A correction (XEP-0308) of the message with this id. The UI checks
        /// that it comes from the same sender before applying it.
        #[serde(skip_serializing_if = "Option::is_none")]
        replace: Option<String>,
        /// A reply (XEP-0461); its quoted fallback is already removed from `body`.
        #[serde(skip_serializing_if = "Option::is_none")]
        reply: Option<ReplyRef>,
        /// A shared file (XEP-0066 OOB), e.g. from XEP-0363 upload.
        #[serde(skip_serializing_if = "Option::is_none")]
        attachment: Option<XAttachment>,
        /// A private message from a room occupant: `from` is `room@service/nick`.
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        muc_pm: bool,
        /// End-to-end encryption: `omemo` (decrypted from a device you trust), `omemo_untrusted`
        /// (decrypted, but from a device you haven't trusted), `omemo_error` (couldn't be decrypted
        /// here; `body` says so). Absent: not end-to-end encrypted.
        #[serde(skip_serializing_if = "Option::is_none")]
        e2ee: Option<String>,
    },
    MessageSent {
        id: String,
        client_id: Option<String>,
        to: String,
        body: String,
        timestamp: u64,
        /// The file you shared, once uploaded.
        #[serde(skip_serializing_if = "Option::is_none")]
        attachment: Option<XAttachment>,
        /// A correction of your message with this id (XEP-0308).
        #[serde(skip_serializing_if = "Option::is_none")]
        replace: Option<String>,
        /// Your reply's reference (kept with saved history).
        #[serde(skip_serializing_if = "Option::is_none")]
        reply: Option<ReplyRef>,
        /// Sent OMEMO-encrypted (`omemo`).
        #[serde(skip_serializing_if = "Option::is_none")]
        e2ee: Option<String>,
    },
    /// This device's OMEMO identity after sign-in, or why OMEMO is off (`error`).
    OmemoOwn {
        device_id: Option<u32>,
        fingerprint: Option<String>,
        error: Option<String>,
        /// An identity exists but couldn't be opened: 1:1 messages are held back until the user
        /// chooses, chat by chat, to send unencrypted.
        locked: bool,
    },
    /// Your XMPP call. `state`: calling | ringing (there) | incoming | connecting | connected |
    /// reconnecting | idle. `idle` with an `error`: it ended, or never started, and why.
    XCall {
        state: &'static str,
        jid: String,
        /// They called you.
        incoming: bool,
        /// They called with a picture; only the sound is taken.
        video: bool,
        error: Option<String>,
    },
    XCallSpeaking {
        me: bool,
        on: bool,
    },
    /// They muted themselves.
    XCallPeerMuted {
        on: bool,
    },
    /// As `sb_voice_trouble`.
    XCallTrouble {
        what: &'static str,
    },
    /// Someone called and you weren't there, were in another call, or (`known`: false) they
    /// aren't a contact, so it didn't ring.
    XCallMissed {
        jid: String,
        timestamp: u64,
        known: bool,
    },
    /// A chat's OMEMO state (after `omemo_chat`, and whenever it changes).
    OmemoChat(OmemoChat),
    Contacts {
        items: Vec<Contact>,
    },
    /// Contact availability (bare JID). `show`: online | chat | away | xa | dnd | offline.
    Presence {
        jid: String,
        show: &'static str,
        status: Option<String>,
    },
    /// Avatar for a bare JID, room JID or occupant (`room/nick`). `data` is a
    /// `data:image/png;base64,…` URI of a small square PNG, or null when the
    /// entity has no avatar (or it was removed).
    Avatar {
        jid: String,
        data: Option<String>,
    },
    RoomState {
        room: String,
        state: RoomStatus,
        nick: Option<String>,
        name: Option<String>,
    },
    Occupant {
        room: String,
        nick: String,
        /// Real bare JID when the room is non-anonymous.
        jid: Option<String>,
        role: String,
        affiliation: String,
        /// false = the occupant left.
        available: bool,
        is_self: bool,
    },
    RoomMessage {
        room: String,
        nick: String,
        body: String,
        id: Option<String>,
        /// Set on the reflection of a message this client sent.
        client_id: Option<String>,
        timestamp: u64,
        own: bool,
        /// Message came from room history (XEP-0203 delay).
        delayed: bool,
        /// The id the room gave it (XEP-0359): replies in rooms point at this.
        #[serde(skip_serializing_if = "Option::is_none")]
        sid: Option<String>,
        /// The sender's stable id in this room (XEP-0421), when the room adds one.
        #[serde(skip_serializing_if = "Option::is_none")]
        occupant_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        replace: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        reply: Option<ReplyRef>,
        #[serde(skip_serializing_if = "Option::is_none")]
        attachment: Option<XAttachment>,
    },
    RoomSubject {
        room: String,
        subject: String,
        nick: Option<String>,
    },
    Bookmarks {
        items: Vec<Bookmark>,
    },
    AddressInfo {
        request_id: String,
        jid: String,
        kind: AddressKind,
        room: Option<RoomInfo>,
        /// Short human-readable note, e.g. why classification failed.
        note: Option<String>,
    },
    /// MUC services hosted by (or next to) the account's server.
    RoomServices {
        services: Vec<String>,
    },
    RoomDirectory {
        service: String,
        items: Vec<DirectoryItem>,
        /// Set when the list could not be fetched (items is then empty).
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// Room metadata, emitted after joining and whenever it is refreshed.
    RoomInfo {
        room: String,
        info: RoomInfo,
    },
    /// An invitation (XEP-0249 direct or XEP-0045 mediated).
    /// Someone asks to see our presence (a contact request).
    /// XEP-0085: someone is typing (`composing`), stopped (`paused`), or left (`active` | `inactive` | `gone`).
    ChatState {
        from: String,
        state: &'static str,
    },
    /// XEP-0184: the recipient's client got this message (`id` = the id from `message_sent`).
    MessageDelivered {
        from: String,
        id: String,
    },
    /// Your own availability as now sent to the server.
    OwnPresence {
        show: &'static str,
        status: Option<String>,
    },
    /// XEP-0313 page, oldest first. `complete`: nothing older is archived.
    History {
        jid: String,
        before: Option<String>,
        messages: Vec<HistoryItem>,
        complete: bool,
        /// A room's archive (senders are nicks).
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        room: bool,
        /// The archive refused or doesn't exist (the UI stops offering "load earlier").
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    SubscriptionRequest {
        /// Bare JID.
        jid: String,
        /// Optional message sent with the request.
        status: Option<String>,
    },
    RoomInvite {
        room: String,
        /// Bare JID of the person who invited us.
        from: String,
        reason: Option<String>,
        /// Room password supplied with the invite, if any. Kept in memory only.
        password: Option<String>,
    },
    // ---- Spacebar ----
    /// One sign-in step for the Spacebar sign-in log. Never contains secrets.
    SbProgress {
        step: String,
    },
    SbState {
        state: ConnState,
        #[serde(skip_serializing_if = "Option::is_none")]
        user: Option<SbUser>,
        /// Normalised instance (`host` or `host:port`).
        #[serde(skip_serializing_if = "Option::is_none")]
        instance: Option<String>,
    },
    /// The account has two-factor sign-in: answer with `sb_mfa`.
    SbMfaRequired {},
    /// Whether a session token for this account is now in the Keychain.
    SbTokenSaved {
        instance: String,
        login: String,
        saved: bool,
    },
    SbReady {
        user: SbUser,
        guilds: Vec<SbGuild>,
        dms: Vec<SbChannel>,
        /// Your own membership (roles) in each guild.
        members: Vec<SbMember>,
        /// Friends, blocked people and friend requests.
        relationships: Vec<SbRelationship>,
        /// Where you last read each channel (synced across devices).
        read_states: Vec<SbReadState>,
        /// Your notification settings per guild (synced; guilds left out use the defaults).
        notify: Vec<SbNotify>,
    },
    /// Notification settings changed from here.
    SbNotify {
        settings: SbNotify,
    },
    /// Your synced settings, after signing in and when they change.
    SbSettings {
        settings: SbSettings,
    },
    SbAccount {
        account: Option<SbAccount>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// Scan or type this into an authenticator, then send a code from it.
    SbMfaSetup {
        secret: Secret,
        /// The same as a picture (data URI).
        qr: Option<Secret>,
    },
    /// Shown once, for you to keep.
    SbBackupCodes {
        codes: Vec<String>,
    },
    /// How much of Spacebar is kept on this device, in bytes.
    SbCache {
        bytes: u64,
    },
    /// Something the UI asked for is finished (`op` is the command's error code), so it can
    /// stop showing "Saving…" or close its sheet.
    SbDone {
        op: &'static str,
    },
    SbNote {
        user_id: String,
        note: String,
    },
    /// A guild's custom emoji changed.
    SbEmojis {
        guild_id: String,
        emojis: Vec<SbEmoji>,
    },
    SbDiscover {
        offset: u32,
        guilds: Vec<SbPublicGuild>,
        /// There may be another page after this one.
        more: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    SbGifs {
        query: String,
        gifs: Vec<SbGif>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    SbReactors {
        message_id: String,
        emoji: String,
        users: Vec<SbUser>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    SbBans {
        guild_id: String,
        bans: Vec<SbBanEntry>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    SbInvites {
        guild_id: String,
        invites: Vec<SbInviteEntry>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    SbSessions {
        sessions: Vec<SbSession>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// A channel was marked read (here or on another device).
    SbAck {
        channel_id: String,
        message_id: String,
    },
    /// Recent mentions, newest first (`before`: the page asked for). `error` when it failed.
    SbMentions {
        before: Option<String>,
        messages: Vec<SbMessage>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// A channel's pinned messages, newest pin first.
    SbPins {
        channel_id: String,
        messages: Vec<SbMessage>,
    },
    /// Pins changed in a channel: refresh the list if it is showing.
    SbPinsChanged {
        channel_id: String,
    },
    /// Search results (`messages` newest first). `error` when the search failed.
    SbSearch {
        guild_id: String,
        query: String,
        offset: u32,
        total: u32,
        messages: Vec<SbMessage>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },

    // ---- XMPP additions (second round) ----
    /// A shared image, as a data URI (None: not an image, too big, or unreachable).
    Media {
        key: String,
        data: Option<String>,
    },
    /// Someone's current reactions to a message (XEP-0444): replaces their previous set.
    /// `chat`: the DM peer or room; `sender`: bare JID (DMs) or nick (rooms).
    Reactions {
        chat: String,
        sender: String,
        id: String,
        emojis: Vec<String>,
        own: bool,
    },
    /// A message was deleted by its sender (XEP-0424). The UI checks the sender matches.
    Retracted {
        chat: String,
        sender: String,
        id: String,
        own: bool,
        /// Rooms: the sender's occupant id (XEP-0421), when the room adds one.
        #[serde(skip_serializing_if = "Option::is_none")]
        occupant_id: Option<String>,
    },
    /// Messages saved on this computer from earlier sessions, sent after sign-in.
    Cached {
        jid: String,
        room: bool,
        messages: Vec<SavedMsg>,
    },
    SbRelationship {
        relationship: SbRelationship,
    },
    SbRelationshipRemoved {
        user_id: String,
    },
    /// Someone (`me`: you) added or removed a reaction.
    SbReaction {
        channel_id: String,
        message_id: String,
        emoji: String,
        emoji_id: Option<String>,
        user_id: String,
        add: bool,
        me: bool,
    },
    /// All reactions (`emoji` None) or all of one emoji were removed.
    SbReactionsCleared {
        channel_id: String,
        message_id: String,
        emoji: Option<String>,
    },
    /// Someone else started typing (lasts about 10 s).
    SbTyping {
        channel_id: String,
        user_id: String,
        user: Option<SbUser>,
    },
    SbPollVote {
        channel_id: String,
        message_id: String,
        answer_id: String,
        user_id: String,
        add: bool,
        me: bool,
    },
    /// A guild was joined or created from this client: switch to it.
    SbGuildJoined {
        guild_id: String,
    },
    /// A thread was started from this client: open it.
    SbThreadOpened {
        channel_id: String,
    },
    /// A guild member's roles or nickname (from messages, updates, profiles).
    SbMember {
        member: SbMember,
        /// They just joined.
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        joined: bool,
    },
    /// Members per role, counted by the instance.
    SbRoleCounts {
        guild_id: String,
        /// Everyone in the server.
        total: u64,
        counts: std::collections::BTreeMap<String, u64>,
    },
    /// The member list for a guild (op 14 answer).
    SbMemberList {
        guild_id: String,
        /// The first member position these entries cover (0 replaces the list).
        start: u64,
        groups: Vec<SbListGroup>,
        entries: Vec<SbListEntry>,
        member_count: u64,
        online_count: u64,
    },
    /// Who is in voice in your servers, as of now (replaces everything known).
    SbVoiceStates {
        states: Vec<SbVoiceState>,
    },
    /// One person joined, left (no channel), moved, muted or deafened.
    SbVoiceState {
        state: SbVoiceState,
    },
    /// The call you are in. `state`: joining | connecting | connected | reconnecting | idle.
    /// `idle` with an `error`: the call ended or never started, and why.
    SbVoice {
        state: &'static str,
        guild_id: Option<String>,
        channel_id: Option<String>,
        error: Option<String>,
    },
    /// Someone in your call started or stopped speaking.
    SbSpeaking {
        user_id: String,
        on: bool,
    },
    /// The call goes on, but: no_microphone | no_speakers | silent_microphone.
    SbVoiceTrouble {
        what: &'static str,
    },
    SbVoiceDevices {
        inputs: Vec<SbVoiceDevice>,
        outputs: Vec<SbVoiceDevice>,
    },
    SbPresence {
        user_id: String,
        status: String,
        activity: Option<String>,
    },
    SbRole {
        guild_id: String,
        role: SbRole,
    },
    SbRoleRemoved {
        guild_id: String,
        role_id: String,
    },
    SbProfile {
        user_id: String,
        guild_id: Option<String>,
        user: SbUser,
        bio: String,
        pronouns: Option<String>,
        /// Banner hash; the image arrives as `sb_avatar` (key `ub:<id>`).
        banner: Option<String>,
        accent_color: Option<u32>,
        member: Option<SbMember>,
        /// Servers you both are in (ids; the instance's list).
        mutual_guilds: Vec<String>,
        badges: Vec<SbBadge>,
        /// Discord's `public_flags`, which stand for badges too.
        flags: u64,
    },
    SbInvite {
        channel_id: String,
        code: String,
        /// When it stops working (RFC 3339), if it does.
        expires_at: Option<String>,
    },
    /// A DM channel opened by `sb_open_dm`; the UI switches to it.
    SbDmOpened {
        channel: SbChannel,
    },
    SbGuild {
        guild: SbGuild,
    },
    SbGuildRemoved {
        guild_id: String,
    },
    SbChannel {
        channel: SbChannel,
    },
    SbChannelRemoved {
        channel_id: String,
        guild_id: Option<String>,
    },
    /// A new message, or the instance's copy of one this client sent
    /// (then `client_id` matches the `sb_send`).
    SbMessage {
        message: SbMessage,
        #[serde(skip_serializing_if = "Option::is_none")]
        client_id: Option<String>,
    },
    SbMessageEdited {
        channel_id: String,
        id: String,
        content: String,
    },
    /// A changed message (edit, new thread, embeds…). Never a new one: the UI
    /// patches it only if it already has it.
    SbMessageUpdated {
        message: SbMessage,
    },
    /// Your own or someone's profile changed (USER_UPDATE).
    SbUserUpdated {
        user: SbUser,
    },
    /// Someone left or was removed from a guild.
    SbMemberRemoved {
        guild_id: String,
        user_id: String,
        /// The instance's own news of it (and not only this client's kick or ban going
        /// through, which it follows): count them out once.
        left: bool,
    },
    /// Someone was added to or left a group DM.
    SbRecipient {
        channel_id: String,
        user: SbUser,
        add: bool,
    },
    SbMessageDeleted {
        channel_id: String,
        id: String,
    },
    /// Older messages, oldest first. `complete` = there is nothing earlier.
    SbHistory {
        channel_id: String,
        before: Option<String>,
        /// Set when this page was asked for around a message (a jump).
        #[serde(skip_serializing_if = "Option::is_none")]
        around: Option<String>,
        messages: Vec<SbMessage>,
        complete: bool,
    },
    /// Image as a data URI: `u:<user>` avatar, `g:<guild>` icon (small PNGs),
    /// `gb:<guild>` / `ub:<user>` banners (JPEG, 600×240).
    SbAvatar {
        key: String,
        data: Option<String>,
    },
    Error {
        /// auth | tls | network | dns | protocol | invalid_input | not_connected | send_failed | remote | room | avatar
        code: &'static str,
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        client_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        room: Option<String>,
        /// XMPP defined condition for room errors, e.g. `conflict`,
        /// `not-authorized`, `registration-required`, `forbidden`,
        /// `item-not-found`, `not-allowed`, `service-unavailable`.
        #[serde(skip_serializing_if = "Option::is_none")]
        condition: Option<String>,
    },
    /// An event kept from an earlier session, sent as it was (`spacebar/cache.rs`).
    #[serde(untagged)]
    Raw(Box<serde_json::value::RawValue>),
}

impl Event {
    pub fn error(code: &'static str, message: impl Into<String>) -> Self {
        Event::Error {
            code,
            message: message.into(),
            client_id: None,
            room: None,
            condition: None,
        }
    }
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    #[test]
    fn host_secrets_parse_and_never_debug_print() {
        let c: Command = serde_json::from_str(
            r#"{"type":"host_secrets","items":[{"service":"Arkta XMPP","account":"a@b.example","secret":"hunter2"}]}"#,
        )
        .unwrap();
        let Command::HostSecrets { items } = c else { panic!("wrong command") };
        assert_eq!(items[0].account, "a@b.example");
        assert!(!format!("{:?}", items[0].secret).contains("hunter2"));
        let ev = Event::HostSecret {
            op: SecretOp::Set,
            service: "Arkta XMPP".into(),
            account: "a@b.example".into(),
            secret: Some(Secret("hunter2".into())),
        };
        assert!(!format!("{ev:?}").contains("hunter2"));
        let json = serde_json::to_value(&ev).unwrap();
        assert_eq!(json["type"], "host_secret");
        assert_eq!(json["op"], "set");
        assert_eq!(json["secret"], "hunter2");
        let del = serde_json::to_value(Event::HostSecret {
            op: SecretOp::Delete,
            service: "Arkta XMPP".into(),
            account: "a@b.example".into(),
            secret: None,
        })
        .unwrap();
        assert!(del.get("secret").is_none());
    }

    use super::*;

    #[test]
    fn parses_connect_without_server() {
        let c: Command =
            serde_json::from_str(r#"{"type":"connect","jid":"a@b.c","password":"x"}"#).unwrap();
        assert!(matches!(c, Command::Connect { server: None, .. }));
    }

    #[test]
    fn parses_send_message() {
        let c: Command = serde_json::from_str(
            r#"{"type":"send_message","to":"a@b.c","body":"hi","client_id":"1"}"#,
        )
        .unwrap();
        assert!(matches!(c, Command::SendMessage { .. }));
    }

    #[test]
    fn serializes_state_event() {
        let s = serde_json::to_string(&Event::ConnectionState {
            state: ConnState::Online,
            jid: Some("a@b.c/r".into()),
        })
        .unwrap();
        assert_eq!(
            s,
            r#"{"type":"connection_state","state":"online","jid":"a@b.c/r"}"#
        );
    }

    #[test]
    fn malformed_connect_is_rejected() {
        // Malformed input must produce a parse error that we never echo raw.
        let r: Result<Command, _> =
            serde_json::from_str(r#"{"type":"connect","jid":1,"password":"hunter2"}"#);
        let err = r.err().expect("must fail").to_string();
        assert!(!err.contains("hunter2"));
    }

    #[test]
    fn parses_spacebar_commands() {
        let c: Command = serde_json::from_str(
            r#"{"type":"sb_connect","instance":"spacebar.chat","login":"a@b.c","password":"x","remember":true}"#,
        )
        .unwrap();
        assert!(matches!(c, Command::SbConnect { remember: true, use_saved: false, .. }));
        let c: Command =
            serde_json::from_str(r#"{"type":"sb_history","channel_id":"1"}"#).unwrap();
        assert!(matches!(c, Command::SbHistory { before: None, .. }));
        let c: Command = serde_json::from_str(r#"{"type":"sb_disconnect"}"#).unwrap();
        assert!(matches!(c, Command::SbDisconnect { forget: false }));
        let c: Command = serde_json::from_str(r#"{"type":"sb_send","channel_id":"1","body":"x","reply_to":"2"}"#).unwrap();
        assert!(matches!(c, Command::SbSend { reply_to: Some(_), .. }));
        let c: Command = serde_json::from_str(r#"{"type":"sb_react","channel_id":"1","message_id":"2","emoji":"👍","add":true}"#).unwrap();
        assert!(matches!(c, Command::SbReact { add: true, .. }));
        let c: Command = serde_json::from_str(r#"{"type":"sb_create_channel","guild_id":"1","name":"x"}"#).unwrap();
        assert!(matches!(c, Command::SbCreateChannel { kind: 0, parent_id: None, .. }));
        let c: Command = serde_json::from_str(r#"{"type":"sb_vote","channel_id":"1","message_id":"2","answer_ids":["1"]}"#).unwrap();
        assert!(matches!(c, Command::SbVote { .. }));
        let c: Command = serde_json::from_str(r#"{"type":"sb_set_status","status":"idle"}"#).unwrap();
        assert!(matches!(c, Command::SbSetStatus { .. }));
    }

    #[test]
    fn serializes_spacebar_events() {
        let s = serde_json::to_string(&Event::SbMfaRequired {}).unwrap();
        assert_eq!(s, r#"{"type":"sb_mfa_required"}"#);
        let s = serde_json::to_string(&Event::SbState {
            state: ConnState::Connecting,
            user: None,
            instance: Some("spacebar.chat".into()),
        })
        .unwrap();
        assert_eq!(s, r#"{"type":"sb_state","state":"connecting","instance":"spacebar.chat"}"#);
        let s = serde_json::to_string(&Event::SbReactionsCleared { channel_id: "1".into(), message_id: "2".into(), emoji: None }).unwrap();
        assert_eq!(s, r#"{"type":"sb_reactions_cleared","channel_id":"1","message_id":"2","emoji":null}"#);
        let s = serde_json::to_string(&Event::SbGuildJoined { guild_id: "7".into() }).unwrap();
        assert_eq!(s, r#"{"type":"sb_guild_joined","guild_id":"7"}"#);
    }
}
