# Architecture

```
┌───────────── Lynxtron process ─────────────┐        ┌──────── xmpp-core (Rust) ────────┐
│ Lynx UI (ReactLynx, background thread)     │        │ main.rs  stdin reader / stdout    │
│   NativeModules.bridge.call('xmpp:command')├─┐      │          writer (one JSON / line) │
│   GlobalEventEmitter 'xmpp:event'  ◄──────┐│ │      │ session.rs  tokio-xmpp StanzaStream│
│                                           ││ │      │   custom connector: STARTTLS via   │
│ Node host (src/main/desktop/main.ts)      ││ │      │   tokio-xmpp connectors (rustls +  │
│   lynxBridge.handle('xmpp:command') ◄─────┼┘ │      │   OS trust store), SASL via        │
│   win.sendGlobalEvent('xmpp:event') ──────┘  │      │   tokio_xmpp::client_login         │
│   child_process.spawn(xmpp-core) ── stdin ──►│──────►│                                   │
│   readline(stdout)              ◄── stdout ──│◄──────│                                   │
└──────────────────────────────────────────────┘      └───────────────────────────────────┘
```

On Android a Kotlin host (`android/`) takes the Node host's place: it spawns the same
backend binary as a separate process and relays the same NDJSON; see [ANDROID.md](ANDROID.md).
Two host-only messages exist for it: `host_secrets` (host → backend at start: saved
passwords/tokens, decrypted with the Android Keystore) and `host_secret` (backend → host
when one is saved or removed; never forwarded to the UI). The UI also calls
`app:backState` / `app:systemBars` and listens for `app:back` there. On Android the
backend's TLS roots come from the system CA store (`backend/src/tls.rs`), and
`ARKTA_DATA_DIR` points its history at the app's private folder.

## Responsibilities

- **Lynx UI** owns presentation state only: conversations, unread counts, theme and
  drafts. All of it goes through a pure reducer in `model.ts`. It holds a typed password
  in a JS variable during the session so it can reconnect. It never persists it.
- **Password at rest:** only with "Remember password", and only in the macOS Keychain.
  The Rust backend writes it (`keychain.rs`) after the server accepts it, and reads it
  for `use_saved_password` sign-ins. It never sends it to the host or the UI. The host
  remembers only `{jid, server, remember}` in `account.json`.
- **Node host** creates the `LynxWindow` and spawns and supervises the backend. It
  restarts the backend up to 5 times with linear backoff and reports crashes to the UI.
  It forwards commands from an allow-list and relays events. It never parses XMPP and
  never logs command payloads. Credentials are written to the child's stdin only, never
  to argv or the environment.

  The host also owns window concerns:
  - the inset macOS title bar;
  - following the system light/dark setting (`defaults read -g AppleInterfaceStyle`,
    pushed to the UI as `app:appearance`);
  - the native file dialog for a profile picture. The UI calls `app:pickAvatar`, and the
    host sends `set_avatar{path}` itself, so `set_avatar` is not on the UI allow-list and
    a file path never comes from the UI.
- **Rust backend** owns every network, TLS, authentication and protocol concern.

The only bridge APIs used are the ones documented for Lynxtron and present in the
installed typings: `lynxBridge.handle` with `NativeModules.bridge.call` for UI→host
request/reply, and `LynxWindow.sendGlobalEvent` with
`lynx.getJSModule('GlobalEventEmitter')` for host→UI push.

## Why a custom connector

`tokio_xmpp::Client` retries **every** connection failure forever, including SASL
`not-authorized`, and only reports it through `log::error!`. The UI must show
authentication and network errors clearly, so `session.rs` builds a `StanzaStream` with
`StanzaStream::new(connector, …)`. The connector reproduces the crate's internal
`client_auth` using only public APIs (`ServerConnector::connect`, `recv_features`,
`client_login`, `send_header`). It reports each attempt to the session loop:

- Authentication failures are always fatal: report, then stop.
- Any failure before the first successful login is fatal, so the login screen shows it.
- After the account has been online, failures retry with exponential backoff (1 s to
  30 s) and the state is `reconnecting`. The `StanzaStream` keeps outgoing stanzas queued
  and uses XEP-0198 resumption when the server offers it.

TLS uses tokio-xmpp's default rustls configuration with the macOS trust store
(`rustls-native-certs`). Certificate and hostname verification are never altered.

## IPC contract (NDJSON, `"type"`-tagged)

Commands (host → backend):

| type | fields |
|---|---|
| `connect` | `jid`, `password` (empty with `use_saved_password`), `server?` (`host[:port]`, skips SRV), `remember_password?` (save to the Keychain once accepted; false removes any saved copy), `use_saved_password?` (read it from the Keychain) |
| `forget_password` | `jid`: remove the saved password from the Keychain |
| `disconnect` | — |
| `send_message` | `to`, `body`, `client_id?` (echoed back for matching) |
| `get_contacts` | — |
| `ping` | — (health check) |
| `join_room` | `room` (bare), `nick`, `password?`, `remember?` (store an autojoin bookmark) |
| `leave_room` | `room`, `forget?` (also delete the bookmark; without it, the bookmark's autojoin is turned off) |
| `send_room_message` | `room`, `body`, `client_id?` |
| `get_avatar` | `jid`: bare JID, room JID, or `room/nick` |
| `set_avatar` | `path` — **host only**, never accepted from the UI |
| `resolve_address` | `jid`, `request_id`: classify an address via disco#info |
| `discover_rooms` | `service?`: list public rooms; without a service, find the account's room services first |
| `set_presence` | `show`: `online` \| `away` \| `xa` \| `dnd`, `status?`: your availability; sent again after every reconnect |
| `add_contact` / `rename_contact` / `remove_contact` | `jid`, `name?`: roster set (+ subscribe when adding) / roster remove |
| `chat_state` | `to`, `state`: `composing` \| `paused` \| `active` (XEP-0085; only to contacts or people who sent chat states) |
| `load_history` | `jid` (person or room), `before?` (archive id): one 50-message MAM page (XEP-0313) |
| `answer_subscription` | `jid`, `accept`: approve (`subscribed`, plus `subscribe` back) or deny (`unsubscribed`) a contact request |

Events (backend → host → UI):

| type | fields |
|---|---|
| `ready` / `pong` | `version` |
| `password_saved` | `jid` (bare, lower-case), `saved`: whether a password is now in the Keychain |
| `connection_state` | `state`: `disconnected` \| `connecting` \| `online` \| `reconnecting`, `jid?` |
| `message_received` | `id?`, `from` (bare JID), `body`, `timestamp` (ms; the XEP-0203 stamp for messages stored offline), `delayed` |
| `chat_state` | `from`, `state` |
| `message_delivered` | `from`, `id`: a XEP-0184 receipt for one of your messages |
| `own_presence` | `show`, `status?` |
| `history` | `jid`, `before?`, `messages[]`: `{ id, msg_id?, sender, own, body, timestamp }`, `complete`, `error?` |
| `subscription_request` | `jid`, `status?`: someone asked to see your presence (Accept/Deny in the sidebar) |
| `message_sent` | `id`, `client_id?`, `to`, `body`, `timestamp`. Emitted only after the stanza was written to the TLS transport |
| `contacts` | `items[]`: `{ jid, name?, subscription }` |
| `presence` | `jid` (bare), `show`: `online` \| `chat` \| `away` \| `xa` \| `dnd` \| `offline`, `status?` |
| `avatar` | `jid` (bare, room, or `room/nick`), `data`: 128 px PNG data URI or null |
| `room_state` | `room`, `state`: `joining` \| `joined` \| `left` \| `error`, `nick?`, `name?` |
| `occupant` | `room`, `nick`, `jid?` (real JID if the room exposes it), `role`, `affiliation`, `available`, `is_self` |
| `room_message` | `room`, `nick`, `body`, `id?`, `client_id?` (on the reflection of our own send), `timestamp`, `own`, `delayed` (history) |
| `room_subject` | `room`, `subject`, `nick?` |
| `bookmarks` | `items[]`: `{ room, name?, nick?, autojoin }`. Passwords are never included |
| `address_info` | `request_id`, `jid`, `kind`: `account` \| `room` \| `new_room` \| `unknown`, `room?` (room info), `note?` |
| `room_services` | `services[]`: room services found on the account's server |
| `room_directory` | `service`, `items[]`: `{ room, name? }`, `error?` (listing failed; the sheet offers Try again) |
| `room_info` | `room`, `info`: `{ name?, description?, occupants?, password_protected, members_only, moderated, persistent, public, nonanonymous }` |
| `room_invite` | `room`, `from` (bare), `reason?`, `password?` (memory only) |
| `error` | `code`: `auth` \| `tls` \| `network` \| `dns` \| `protocol` \| `invalid_input` \| `not_connected` \| `send_failed` \| `remote` \| `room` \| `avatar` \| `backend` (host), `message`, `client_id?`, `room?`, `condition?` (the XMPP error condition for room errors, e.g. `conflict`, `not-authorized`; the UI chooses its fix from it) |

### Spacebar (a second, independent session)

The backend runs at most one XMPP session and one Spacebar session at the same time.
Spacebar events and errors are prefixed `sb_`; the UI routes them to their own reducer.

Commands:

| type | fields |
|---|---|
| `sb_connect` | `instance`, `login` (email or phone, sent as typed; Spacebar has no username sign-in), `password` (empty with `use_saved`), `remember?` (save the session token to the Keychain), `use_saved?` (sign in with the saved token) |
| `sb_mfa` | `code`: authenticator or backup code after `sb_mfa_required` |
| `sb_disconnect` | `forget?`: also end the session on the instance (`auth/logout`) and remove the saved token |
| `sb_forget_token` | `instance`, `login`: remove the saved token |
| `sb_send` | `channel_id`, `body`, `client_id?` |
| `sb_history` | `channel_id`, `before?`: 50 messages before a message id (or the newest 50) |
| `sb_members` | `guild_id`, `channel_id`, `start?` (0, 300, 600…): asks the gateway for 300 members of the list (op 14, three 100-member ranges) |
| `sb_profile` | `user_id`, `guild_id?`: `GET users/{id}/profile` |
| `sb_create_invite` | `channel_id`: `POST channels/{id}/invites` (24 hours, unlimited uses) |
| `sb_leave_guild` | `guild_id`: `DELETE users/@me/guilds/{id}` |
| `sb_update_guild` | `guild_id`, `name?` (1–100 chars), `description?` (≤ 300): `PATCH guilds/{id}` |
| `sb_open_dm` | `user_id`: `POST users/@me/channels` |

Events: `sb_progress {step}`, `sb_state {state, user?, instance?}`, `sb_mfa_required`,
`sb_token_saved {instance, login, saved}`, `sb_ready {user, guilds[], dms[], members[]}`
(guilds carry `roles`, `owner_id`, `banner`, `description`; channels carry permission
`overwrites`; `members` are your own memberships from `merged_members`),
`sb_guild {guild}` (`channels` null = keep the old list), `sb_guild_removed`,
`sb_channel`, `sb_channel_removed`, `sb_message {message, client_id?}`,
`sb_message_edited`, `sb_message_deleted`, `sb_history {channel_id, before?, messages[],
complete}` (messages carry `kind`, `embeds`, `stickers`, `reply`, `forwarded`, `poll`,
`mentions`), `sb_member {member}`, `sb_member_list {guild_id, groups[], entries[],
member_count, online_count, start}` (`start` 0 replaces the list, later pages add to it; each entry has `status` online/idle/dnd/offline, where any
other session status becomes offline except `unknown`, which Spacebar's server itself
lists as online, and `activity`: the custom
status or "Playing …" text), `sb_presence {user_id, status, activity}`, `sb_role {guild_id, role}`,
`sb_role_removed`, `sb_profile {user_id, guild_id?, user, bio, pronouns, banner,
accent_color, member?}`, `sb_invite {channel_id, code, expires_at}`, `sb_dm_opened
{channel}`, `sb_avatar {key: "u:" | "g:" | "gb:" (guild banner) | "ub:" (user banner) +
id, data}`, and `error` with codes
`sb_auth`, `sb_tls`, `sb_network`, `sb_instance`, `sb_captcha`, `sb_mfa`,
`sb_rate_limited`, `sb_forbidden`, `sb_not_found`, `sb_remote`, `sb_protocol`,
`sb_send_failed` (with `client_id`, and the channel in `room`), `sb_history`,
`sb_no_saved`, `sb_keychain`, `sb_invalid_input`, `sb_not_connected`, `sb_profile`,
`sb_invite`, `sb_guild`, `sb_dm`.

Social and editing features (the full list of shapes is in `app/src/app/xmpp.ts`):

| Command | What the backend calls |
|---|---|
| `sb_send {…, reply_to?}` | `POST channels/:c/messages` with `message_reference` |
| `sb_send_files` (**host only**, never from the UI) | multipart `POST channels/:c/messages` (up to 10 files + `payload_json`), ≤ 25 MiB each. The UI asks the host (`app:pickSbFiles`), which shows the dialog, keeps the paths and returns only an id, name and size per file; `app:sendSbFiles` names those ids. Spoilers are renamed `SPOILER_…` |
| `sb_set_picture`, `sb_file_preview` (**host only**) | the picked picture, scaled down, as a data URI in `PATCH users/@me`, `users/@me/profile`, `guilds/:g` or `POST guilds/:g/emojis`; a small preview of a file waiting to be sent |
| `sb_notify_guild`, `sb_notify_channel` | `PATCH users/@me/guilds/:g/settings`; answers `sb_notify` (also sent for each guild in `sb_ready.notify`) |
| `sb_edit_profile`, `sb_set_nick`, `sb_get_note`, `sb_set_note` | `PATCH users/@me` and `users/@me/profile`, `PATCH guilds/:g/members/:u`, `GET/PUT users/@me/notes/:u` |
| `sb_gifs`, `sb_send_poll`, `sb_reactors` | `GET gifs/search` or `gifs/trending-gifs`, `POST channels/:c/messages {poll}`, `GET …/reactions/:emoji` |
| `sb_timeout`, `sb_bans`, `sb_unban`, `sb_invites`, `sb_delete_invite` | `communication_disabled_until` on the member, `guilds/:g/bans`, `guilds/:g/invites`, `DELETE invites/:code` |
| `sb_rename_emoji`, `sb_delete_emoji` | `PATCH/DELETE guilds/:g/emojis/:e` |
| `sb_sessions`, `sb_end_session` | the account's sessions; `GET auth/sessions` and `POST auth/sessions/logout`; the UI gets the instance's hashes, never the session ids themselves |
| `sb_edit`, `sb_delete` | `PATCH` / `DELETE channels/:c/messages/:m` |
| `sb_react {emoji, add}` | `PUT` / `DELETE …/reactions/:emoji/@me` (emoji percent-encoded) |
| `sb_typing` | `POST channels/:c/typing` |
| `sb_media {key: "m:…", url}` | GET without the token, no redirects, only if the host is the instance, its API or its CDN; scaled to 480×360; answers `sb_avatar` with `data: null` on any failure |
| `sb_friend_request`, `sb_set_relationship`, `sb_remove_relationship` | `POST/PUT/DELETE users/@me/relationships[/:id]` |
| `sb_group_dm` | `POST users/@me/channels {recipients}` |
| `sb_join_invite`, `sb_create_guild` | `POST invites/:code`, `POST guilds` |
| `sb_create_channel`, `sb_update_channel`, `sb_delete_channel` | `POST guilds/:g/channels`, `PATCH/DELETE channels/:c` |
| `sb_create_role`, `sb_update_role`, `sb_delete_role`, `sb_member_role` | `guilds/:g/roles[/:r]`, `PUT/DELETE guilds/:g/members/:u/roles/:r` |
| `sb_create_thread` | `POST channels/:c/messages/:m/threads` |
| `sb_vote` | `PUT channels/:c/polls/:m/answers/@me` |
| `sb_set_status` | gateway op 3, remembered for the identify after a reconnect |

New events: `sb_relationship`, `sb_relationship_removed`, `sb_reaction`,
`sb_reactions_cleared`, `sb_typing`, `sb_poll_vote`, `sb_guild_joined`,
`sb_thread_opened`; threads arrive as `sb_channel` / `sb_channel_removed`, and a
`MESSAGE_UPDATE` that parses as a whole message is sent as `sb_message`. New error codes:
`sb_edit`, `sb_delete`, `sb_react`, `sb_friend`, `sb_join`, `sb_channel`, `sb_role`,
`sb_thread`, `sb_poll`. Note for the UI: this Lynx engine cannot load a BigInt
literal of `0n` from the bundle ("Decode error"), so UI code builds zero with `BigInt(0)`.

Permissions are worked out in the UI (`sbmodel.ts`), because Spacebar's READY sends every
channel of a guild (its own VIEW_CHANNEL filter is commented out) and expects clients to
hide them. The rule copies the server's `Permissions.finalPermission`: the owner has
everything; otherwise OR together @everyone (role id = guild id) and your roles, then
apply each matching channel overwrite in order as `(perm & ~deny) | allow`; a timeout
leaves only View Channel and Read Message History; Administrator counts as every
permission. Only bits below 32 are checked, so the decimal bitfields are read modulo
2^32. Until Arkta knows your roles in a guild it hides nothing.

The member sidebar is also grouped in the UI (`memberGroups`), not as the instance
groups it: online people under their highest hoisted role, else Online, everyone else
under Offline, using the latest `sb_presence` for each person over the list snapshot.

Side panels (XMPP details, Spacebar members) open and close through `Dock` in
`ui.tsx`, which sets the panel's width every animation frame. A CSS width animation
only repainted the panel, so the chat next to it jumped to its final width and its text
clipped; with the width set per frame the layout runs each frame and the text rewraps.
Both chat timelines use `useStickToBottom` (`ui.tsx`): while you are reading at the
bottom, any layout change of the messages or the view (new messages, a panel narrowing
the chat so text rewraps and grows) scrolls straight back to the bottom, so the newest
messages don't slide out of view.

How it talks to an instance (shapes taken from spacebarchat/server):
- Discovery: `/.well-known/spacebar/client`, else `/.well-known/spacebar` +
  `policies/instance/domains`, else `/api/policies/instance/domains`. Every discovered
  URL must be https/wss unless it points at loopback.
- REST with `reqwest` (rustls, OS certificate verifier). The token goes only in the
  `Authorization` header; the password only in the `auth/login` body.
- Gateway with `tokio-tungstenite` over `tokio-rustls` with the same OS verifier, JSON
  encoding, no compression, protocol v8 (what Spacebar's gateway accepts). Hello →
  identify → heartbeats; a missed heartbeat ack, op 7 or a dropped socket reconnects
  with backoff (2 s doubling to 60 s); close code 4004 means the token was rejected,
  which signs out and removes a saved token.
- Avatars and guild icons come from the CDN, size-capped and re-encoded by the same
  image pipeline as XMPP avatars. Banners (guild and user) are fetched at 600 px,
  capped at 4 MB, centre-cropped to 5:2 and re-encoded as 600×240 JPEG.
- Identify sends `presence: {status: "online"}`. Without it Spacebar leaves the session
  "offline" (new sessions) or at its old status, so others would see you offline.
- The sign-in `login` is sent as typed; the server matches it against email or phone
  only.

A malformed command is reported by naming a missing field or unknown command type, or
by line and column. Input values are never echoed, because the line might contain a
password. `Command` deliberately does not implement `Debug`.


XMPP corrections and replies (2026-12-17):
- `send_message` / `send_room_message` take `replace?` (the original message's id, XEP-0308) and `reply?` `{ id, to?, quote? }` (XEP-0461). The quote goes out as a `> ` fallback marked with XEP-0428, so clients without replies still show it. Rooms reply to the room's stanza-id (XEP-0359) when there is one.
- `message_received`, `room_message` and history items carry `replace?` and `reply? { id, to? }`, with the reply fallback already removed from `body`. `room_message` also carries `sid?` (the room's own stanza-id only) and `occupant_id?` (XEP-0421).
- The UI applies a correction only to a message from the same sender: in DMs the same side (yours or theirs; your other devices via carbons), in rooms the same nick and, when both carry one, the same occupant id. Anything else shows as a new message marked edited. Only your latest sent message can be corrected. Corrections never count as unread or notify. Code: `backend/src/session/edits.rs`, `canEdit` / `replyTo` / `findReply` in `model.ts`.

Second round (2026-12-17, late), all unverified against live servers:
- Composer: a Lynx `<textarea>` (up to 6 lines, sized by line count). This host types a line break on Enter, so Enter is read from the PC `keydown` event and sends; Shift+Enter keeps the break; the typed break and any echo of the sent text are removed from the field.
- XMPP files: `send_file {to, room?, path, body?, client_id?}` is sent **only by the host** after its own file dialog (`app:pickXmppFile`), never by the UI. XEP-0363 slot from the server's upload service, https PUT with the slot's allowed headers only, then a message with the GET URL plus XEP-0066 OOB. `attachment {url, name?, mime?, size?}` on received, room, sent and history messages. Code: `backend/src/session/extras.rs`.
- XMPP images: `get_media {key, url}` → `media {key, data?}`: https only, no redirect to http, 10 MB, 3 at a time. The UI loads one by itself only from the sender's, your own server's or the room's service domain; anything else waits for a click.
- XMPP reactions (XEP-0444) `send_reaction {to, room?, id, emojis[]}` (your full set) → `reactions {chat, sender, id, emojis, own}`; deletion (XEP-0424 v1, with fallback body) `retract {to, room?, id}` → `retracted`, applied only when the sender matches (as for corrections). Rooms address messages by the room's stanza-id.
- Rooms: occupant private messages arrive as `message_received` with `muc_pm: true` and `from` = `room/nick` (their own conversation); `invite_to_room` (XEP-0249), `moderate {room, nick, action: kick|ban|mute|unmute}` (muc#admin; ban needs the occupant's real JID), `set_subject`.
- Saved XMPP history (`backend/src/store.rs`): off until the UI sends `history_settings {keep: true}` (the Settings default is Keep). Per account and conversation JSONL under the app's data folder, hashed names, files 0600 / folders 0700, 500 messages each, with edits, deletions and reactions applied. After sign-in, `cached {jid, room, messages}` (last 50 per conversation, at most 100 conversations) merges without duplicating MAM. `clear_history` deletes it. Sealed with AES-256-GCM (key in the Keychain or Keystore); no passwords. On shutdown the store thread is stopped before the output channel closes, so the backend still exits when stdin closes.
- Spacebar: `sb_search {guild_id, query, channel_id?, offset?}` → `sb_search {…, total, messages, error?}` (guild `messages/search`, 25 a page); `sb_delete_guild` (owner, `POST guilds/:id/delete`); `sb_archive_thread {channel_id, archived}` (PATCH; the thread's starter or Manage Threads, bit 34); `sb_set_overwrite {channel_id, id, kind, allow, deny}` / `sb_delete_overwrite` (Manage Roles; the instance answers with CHANNEL_UPDATE). `SbGuild.emojis` (id, name, animated; READY keeps only those three fields, 500 per guild); custom emoji images are asked for as `sb_media {key: "e:<id>", url: "emoji:<id>"}` and the backend builds the CDN address. `SbChannel.archived` and `owner_id` for threads.

Features added 2026-12-17:
- Commands `sb_ack {channel_id, message_id}`, `sb_pins {channel_id}`, `sb_pin {channel_id, message_id, pin}`, `sb_kick {guild_id, user_id}`, `sb_ban {guild_id, user_id, delete_days?}`; `sb_history` takes `around?` (jump to a message).
- Events `sb_ack` (MESSAGE_ACK, from any device), `sb_pins`, `sb_pins_changed` (CHANNEL_PINS_UPDATE); `sb_ready.read_states[]` `{channel_id, last_read?, mentions}` from READY's `read_state`; `SbMessage.pinned`; `sb_history.around`.
- Read state: a channel is unread on sign-in when its `last_message_id` is past your read state; opening a channel acks its newest message after 0.8 s. Server badges and the dock count only channels the channel list can show (text and announcement channels you can view, and their threads): the instance adds @everyone pings to every member's read state, including in channels they can't see. Pins need Pin Messages (bit 51), threads Create Public Threads (bit 35), checked with 64-bit math (`canHigh`).
- Desktop notifications (host `app:notify`, `app:badge`): DMs and mentions on both sides, only while the window isn't focused; clicking one emits `notification_click {platform, target}` to the UI. Rules live in `app/src/app/notifications.ts`. The dock badge counts pings on both sides.

Audit fixes (2026-12-17):
- `sb_message_updated` replaces `sb_message` for MESSAGE_UPDATE and edit results: the UI patches a message it already has and never counts it as new.
- `sb_user_updated` (USER_UPDATE), `sb_member_removed` (GUILD_MEMBER_REMOVE), `sb_recipient` (CHANNEL_RECIPIENT_ADD/REMOVE) are handled; MESSAGE_DELETE_BULK becomes one `sb_message_deleted` per id.
- GUILD_DELETE with `unavailable: true` is an outage and is ignored (the guild stays). Gateway op 9 means identify again; only close code 4004 is a rejected token.
- `SbMessage` carries `mention_everyone` and `mention_roles` from the server, so @everyone/@here and role pings count only when the server allowed them.
- After a reconnect every loaded channel fetches its newest page again; if that page doesn't reach what Arkta has, the older messages are dropped rather than leaving a hidden gap. An older page that no longer joins up (the channel was trimmed while it loaded) is dropped.
- Gateway commands asked for before READY are held and sent once READY arrives.

### Spacebar: kept on the device, settings and account (0.5.0)

- **Kept copy** (`backend/src/spacebar/cache.rs`): only for remembered sign-ins, while `cache_settings {keep: true}`. A folder per account under the data folder, hashed names, each file AES-256-GCM with a key derived (HKDF) from the sign-in token, so without the token nothing can be read. It holds the last READY as the UI got it, the synced settings, the newest 50 messages of channels that were opened, and pictures. At most 200 MB per account; files unused for 30 days go. A writer thread saves every 3 s.
- **Start:** the kept `sb_ready {cached: true}` and settings are sent before connecting, and `sb_history {cached: true}` when a channel opens. The live READY and history then replace them: the UI drops messages the instance no longer has, and counts from the copy. While something is shown Arkta retries without a limit; commands sent before it is online wait. Signing out, a refused token and *Don't keep* delete it.
- Commands `sb_cache {clear?}` → `sb_cache {bytes}`.
- **Settings** (`account.rs`): `GET/PATCH users/@me/settings` for `status`, `custom_status` and `guild_folders`; event `sb_settings {settings}`, commands `sb_set_status`, `sb_set_custom_status {text, emoji?, expires_at?}`, `sb_set_folders {folders}`. Folders are refused until the instance's own have loaded, so a failed load can't overwrite them.
- **Account:** `sb_account`, `sb_edit_account`, `sb_mfa_setup`, `sb_mfa_enable`, `sb_mfa_disable`, `sb_backup_codes`, `sb_remove_key`, `sb_close_account`; answers `sb_account`, `sb_mfa_setup`, `sb_backup_codes`, `sb_done {op: sb_account | sb_account_closed}`. Passwords go to the backend for that one request. A new password or a two-factor change gives a new token, which replaces the saved one and re-seals the kept copy.
- **Allow-lists:** `ALLOWED` in `main.ts` and `ArktaHost.kt` must name every command; `hosts.test.ts` checks it.

### Discovery, plugins, licences (0.6.3)

- **Finding an instance:** `/.well-known/spacebar/client`, then the older documents, then the same on `api.<host>` when the plain address has nothing (Harmony is only there).
- **Public servers:** `sb_discover {offset}` → `sb_discover {offset, guilds, more, error?}` (GET `discoverable-guilds`, 24 a page; `total` from the instance is only the page's length, so a full page means more). `sb_join_guild {guild_id}` (PUT `guilds/:id/members/@me`) works only for servers with the `DISCOVERABLE` feature (`open`); the UI says the others need an invite.
- **Plugins** (`backend/src/plugins.rs`, [PLUGINS.md](PLUGINS.md)): `get_plugins`, `plugin_remove {id}`, and from the hosts only `plugin_add {path}` after their file dialog → `plugins {plugins, added?, error?}`. Themes only. `themes.ts` turns nine colours into all of App.css's colour variables and sets them on the root element with `setProperty`; the chosen colours are kept in the settings (`skin`) so they are there before the backend answers. `themebase.ts` repeats Arkta's own colours for going back (a test compares it with the CSS).
- **Licences:** `get_licenses` / `get_license_text {id}` read `backend/assets/notices.json.gz`, written by `scripts/third-party-notices.py`.
- **Text:** `markdown.ts` parses both platforms' formatting (XMPP adds XEP-0393's single markers), `Md.tsx` draws it, `highlight.ts` colours code, `emoji.ts` has the `:names:` (`emojidata.ts` is generated by `scripts/emoji-list.mjs`).

### Harmony as its own side (0.6.4)

- `platform` in the settings is `xmpp`, `spacebar` or `harmony`. Harmony uses all of the Spacebar code; `accounts.ts` says which side an instance is on (`sideOf`: melodychat.org and below is Harmony), what to call it (`sideName`), and which saved accounts belong to each side (`accountsOn`). Text the user sees must use `sideName`, not "Spacebar".
- The backend keeps one Spacebar-type connection. Going to the other side (`setPlatform` in `App.tsx`) signs in there with the account used last, from its saved token; without one, the sign-in page of that side shows and the current connection stays until you sign in. Only the connected side brings notifications.
- Every change of platform or account goes through `cross` in `App.tsx`: the screen fades to a plain cover (`.Veil`), the change happens under it, and it clears once the new screen has been drawn. What mounts under the cover skips its own entrance (`veil.up`).
- `Sides.tsx` draws the buttons to the other platforms (server rail, XMPP sidebar) and names their icons.

### Calls (0.5.3)

- Spacebar: `sb_voice_volume {user_id, percent}`; `sb_voice_join` also joins a direct message's call and takes `volumes`. Spacebar has no ringing of its own: the UI rings when someone goes into voice in a direct message (`ringing` in `sbmodel.ts`), and declining only stops it here.
- XMPP: commands `x_call_start {jid, muted?, input?, output?}`, `x_call_answer`, `x_call_end` (hang up, stop calling or decline), `x_call_mute {muted, deafened}`, `x_call_use {input?, output?}`; events `x_call {state: calling|ringing|incoming|connecting|connected|reconnecting|idle, jid, incoming, video, error?}`, `x_call_speaking`, `x_call_peer_muted`, `x_call_trouble`, `x_call_missed {jid, timestamp, known}`.
- Both: `call_ring {tone?: in|out, output?}`, `call_settings {noise, sounds}`. Only one call goes on at a time.
- Stanzas: call offers and answers go by message (XEP-0353), then Jingle (XEP-0166, 0167, 0176, 0320) with ICE and DTLS-SRTP by `str0m`; relays come from XEP-0215. Calling someone who is already calling you answers them.

## Protocol behaviour

- After binding, the backend sends available presence with XEP-0115 entity caps and
  fetches the roster (RFC 6121), its bookmarks (XEP-0402) and its own avatar.
- The caps advertise `muc`, `urn:xmpp:avatar:metadata+notify` and
  `urn:xmpp:bookmarks:1+notify`, so the server pushes avatar and bookmark changes through
  PEP. disco#info queries are answered to match.
- Roster pushes from the user's own account are acknowledged and trigger a refetch.
- Other IQ `get`/`set` requests get a `service-unavailable` reply.
- `chat`/`normal` messages with a body are surfaced. `error` messages become a `remote`
  error. Private messages from room occupants are surfaced with `muc_pm` (see above).

### Rooms (XEP-0045)

- **Joining:** presence goes to `room/nick` with the MUC element, asking for the last 50
  history messages. `joined` is emitted on our own presence (status 110). A
  server-assigned nick (210) and nick changes (303) are tracked.
- **New rooms:** a newly created, locked room (201) is unlocked with an instant
  configuration.
- **Join errors:** conflict, not-authorized, registration-required, forbidden,
  item-not-found, not-allowed and service-unavailable become readable `room` errors.
  Kick, ban and shutdown statuses become `left` with a reason.
- **Messages:** history carries the XEP-0203 delay timestamp. When the room echoes back a
  message we sent, the stored `id → client_id` mapping attaches our `client_id`.
- **Reconnects:** after a reconnect without stream resumption, every joined room is
  rejoined. Room passwords are held in memory for this only.

### Address detection and directory

- **`resolve_address`:** sends disco#info to the address, then if needed to its
  domain (cached per session). The pure `disco::classify` decides:
  - A conference identity on the address → `room`, with info parsed from `muc_*`
    features and the muc#roominfo form.
  - `item-not-found` on a host that is a room service → `new_room`.
  - Other errors on a room service (e.g. `not-authorized`, `registration-required`)
    → `room`, with the matching flag set.
  - Anything else on a normal server → `account`.
  - Timeouts and unreachable hosts → `unknown`, with a note.
  - All requests go through the pending-IQ map with a 10 s timeout, so the session
    loop never blocks. Offline, the answer is `unknown` with "Not connected", so the
    UI's request always settles.
- **Room services:** found once after sign-in. The server's disco#items are listed,
  and up to 20 are checked in parallel for a conference/text identity.
- **`discover_rooms`:** lists a service's rooms with disco#items, at most 200, using
  RSM paging.
- **Invites:** direct (XEP-0249) and room-sent (XEP-0045) invitations become
  `room_invite`. Invites to rooms already joined, or from ourselves, are dropped. The
  invite type deliberately has no `Debug`, because it may hold a room password.

### Avatars

- **Published avatars (XEP-0084):** a metadata notification triggers a fetch of the data
  item. The SHA-1 must match the advertised id; empty metadata means the avatar was
  removed.
- **vCard avatars (XEP-0153):** a photo hash in presence (contacts or room occupants)
  triggers a vCard-temp fetch. Occupants' vCards are requested via `room/nick`.
- **Safety:** incoming images must be at most 1 MiB. Decoding uses the `image` crate
  (PNG, JPEG, GIF, WebP) with a 4096×4096 / 64 MiB limit on a blocking thread. Images are
  center-cropped, resized to 128 px and re-encoded as PNG. Only the re-encoded PNG
  reaches the UI.
- **Own avatar:** the file must be at most 10 MiB. It is cropped, resized to 256 px PNG,
  then published to the XEP-0084 data node and then the metadata node.
- **Caching:** avatars are cached in memory by hash, and concurrent fetches are
  de-duplicated.
