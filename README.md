<p align="center"><img src="brand/arkta.svg" width="112" alt="Arkta logo: a faceted blue mountain"></p>

# Arkta — XMPP and Spacebar desktop client prototype (Lynxtron + Rust)

Arkta is an XMPP client for macOS with one-to-one chats, group rooms (MUC) and profile
pictures. Everything you see is rendered by **Lynx** (ReactLynx + TypeScript) inside a
**Lynxtron** window. All XMPP work is done by a standalone **Rust** backend (`tokio-xmpp`
6.0.0 on Tokio). The two talk over newline-delimited JSON on the backend's stdin/stdout.
There is no Swift, AppKit, Electron, WebView, HTML/DOM rendering, FFI code of our own, or
Node addon. (Rust crates such as the Keychain one call Apple's C APIs internally.)

The logo lives in `brand/`; `python3 scripts/make-brand.py` rebuilds the app icons from it. The name and logo aren't under the GPL (see [brand/LICENSE.md](brand/LICENSE.md)).

It also signs in to **Spacebar** instances (the open-source, Discord-compatible chat
server). You can be signed in to both at once; Arkta shows one platform's screens at a
time and you switch from the profile menu, the rail, or the tabs on the sign-in page.

> **Security notice:** XMPP **1:1 chats** are end-to-end encrypted with **OMEMO**
> (version 0.3, the one Conversations, Gajim, Dino and Monal use) when the contact's app
> publishes OMEMO devices. This is new and **has not yet been tested against another
> client**. Rooms, private messages in rooms, files, reactions, deletions, receipts and
> typing notices are **not** end-to-end encrypted: TLS protects them on the way, and
> your server, the recipient's server and room servers can read them. Servers always
> see who you talk to and when. Spacebar has no end-to-end encryption at all: the
> instance can read every message. Arkta connects to Spacebar instances only, not to Discord.

![Room view, light](docs/screenshots/room-light.png)

| | |
|---|---|
| ![Direct chat, dark](docs/screenshots/chat-dark.png) | ![Room detected while typing](docs/screenshots/join.png) |
| ![Inline fix for a taken nickname](docs/screenshots/joinerr.png) | ![Invite and overview](docs/screenshots/welcome.png) |
| ![Material 3 Expressive style](docs/screenshots/m3-room-light.png) | ![Settings](docs/screenshots/settings.png) |
| ![Spacebar: server banner, role colours, member list, embeds](docs/screenshots/spacebar-dark.png) | ![Spacebar profile card with roles](docs/screenshots/spacebar-profile.png) |
| ![Spacebar two-step sign-in](docs/screenshots/spacebar-signin-2fa.png) | ![Settings: both accounts](docs/screenshots/settings-accounts.png) |

*Screenshots use the dev-only design preview (fixture data, see below), not a live server.*

## Features

### Spacebar

- **Sign-in:** instance address (e.g. `spacebar.chat`), the **email or phone number** on
  your account, and password. Spacebar's server looks accounts up by email or phone only
  (`auth/login.ts`), so a username can't sign in, on spacebar.chat or anywhere else
  running the standard server; Arkta says so when a username is rejected. Arkta finds
  the API, CDN and gateway through `/.well-known/spacebar/client` (with the older
  discovery documents as fallbacks). HTTPS/WSS only, certificates verified; plain HTTP
  is accepted for `localhost` test servers only, and an instance can't point Arkta at an
  unencrypted address.
- **Two-step sign-in** with an authenticator or backup code. Security keys (WebAuthn)
  and captchas are not supported: Arkta can't show a captcha without a web view.
- **Stay signed in:** the instance's session token (never the password) is kept in the
  macOS Keychain (*Arkta Spacebar* item) and used on the next launch. Signing out ends
  the session on the instance and removes the token.
- **Layout:** guild rail with unread badges; the server name (below the window buttons)
  opens the server menu, with the server banner underneath; channels grouped by
  category; direct messages and group DMs; a message view grouped by author with day
  separators that starts at the bottom when a channel has few messages.
- **Permissions:** Spacebar sends every channel and leaves hiding them to the client.
  Arkta works out your permissions from your roles and each channel's overwrites (owner
  and Administrator see everything; a timeout makes channels read-only). Channels you
  can't view are hidden, and channels you can't post in show a notice instead of the
  composer. While your roles are still unknown nothing is hidden.
- **People:** author names in their highest role colour (nicknames first); a member
  sidebar grouped the way Discord-style clients do it (highest hoisted role, Online,
  Offline), with collapsible sections, a status ring around each picture (green online,
  amber idle, red do not disturb, none and dimmed when offline) and custom statuses.
  Arkta groups the list itself from live presence updates (Spacebar's own grouping
  makes groups for every role and leaves role headings with nobody under them), loads
  300 members at a time and fetches more as you scroll. Arkta tells the instance it is
  online when it connects, so other people see you online;
  click a name or avatar for a profile card (banner, bio, pronouns, member-since dates,
  roles) with a *Message* button that opens a DM.
- **Messages:** text with mentions, role mentions, channel links and timestamps shown as
  names; markdown (bold, italics, underline, strikethrough, spoilers, inline code and
  code blocks, quotes, headers, `-#` small text, lists, links; a masked link asks before
  it opens); timestamps in their style ("3 hours ago", dates, times); messages of only
  emoji shown large; messages that mention you, @everyone/@here or one of your roles are
  highlighted; embeds (title, description, fields, footer, image) and link previews
  (site name, side thumbnail, a play button on videos that opens them); replies with the quoted author;
  forwarded messages; polls you can vote in; sticker names; system messages (joins, pins,
  boosts…); live new/edited/deleted messages. Hover a message for a toolbar: react
  (quick emoji), reply, start a thread, and edit or delete your own (delete others'
  with Manage Messages, after a confirmation). Reactions show as counted chips you can
  tap to add or remove yours. Typing indicators both ways (yours at most every 8 s).
- **Files and images:** the **+** beside the message box sends up to 10 files in one
  message (25 MB each). They wait above the box first, with a preview, where you can
  remove one or mark it as a spoiler. You pick them in the system dialog and the path
  goes from the host straight to the backend, which uploads them; Arkta's screens never
  see a path. Images in attachments and embeds are fetched by the backend
  **only from the instance's hosts** (API, CDN, the address you signed in with, and
  their subdomains, such as the instance's image proxy) **and the GIF services Tenor,
  Giphy and Klipy**, without your token and without following redirects. Link-preview
  pictures from other sites load too, by default, over HTTPS and only from public
  addresses (never your local network); that site then sees your IP address.
  *Settings → Privacy & security → Spacebar link previews → Server only* turns this off,
  and those pictures show as a link instead. Pictures are scaled down to 480×360; GIFs up to 4 MB and
  1024 px stay animated (bigger ones show their first frame). A message that is only a
  GIF link shows the GIF alone.
  Tapping a file or image opens it in your browser (https links only).
- **Inbox:** the bell lists unread channels (mark one or all read) and your recent
  mentions. Channels with unread messages get a white dot; channel icons show.
  Profile cards show permissions and mutual servers.
- **Friends:** the *Friends* page in Direct messages, with Online / All / Pending /
  Blocked tabs and *Add friend* by `name#1234` (Spacebar needs the four digits).
  Accept, ignore, cancel, remove, block and unblock; profile cards have the same
  buttons. *New group* picks up to 9 friends for a group DM.
- **Servers:** the green **+** in the rail joins a server by invite link or code, or
  creates your own. With Manage Channels, a gear on each channel and category (rename,
  topic, delete) and a **+** per category (text, announcement or category).
- **Roles:** with Manage Roles, *Server settings → Roles* creates, renames, recolours,
  hoists and deletes roles and toggles 14 common permissions; you can't edit roles at
  or above your own highest role (the server enforces the same). Profile cards let you
  give or take roles.
- **Threads:** start one from a message; threads appear under their channel and open
  like a channel with a way back to the parent. A channel's threads can be hidden with the toggle
  on its row; hidden threads and collapsed categories are remembered across launches
  (`sidebar.json` next to `settings.json`, ids only).
- **Notifications:** mute a server, category or channel for a while or until you unmute
  it, choose what notifies you (every message, only mentions, nothing), ignore
  @everyone or your roles, hide muted channels, and mark any of them read. Long-press on
  a phone, or use the dots that appear on hover. These settings are kept by the instance;
  muting a direct message is kept on this device only.
- **Your profile:** picture, banner, username (needs your password), pronouns, bio and
  colour; a nickname per server; private notes about people.
- **Writing:** emoji (yours and your servers'), GIFs from the instance's own GIF search,
  polls, slow-mode countdown. **Reading:** who reacted, copy buttons on code, spoiler
  pictures covered until tapped, blocked people's messages folded, and search by person,
  date, mentions and channel.
- **Moderation:** time-outs, nicknames, bans list, invites (expiry, number of uses,
  revoking), custom emoji, server icon and banner, slow mode and adults-only channels,
  each shown only with the permission it needs.
- **Signed-in devices:** see where your account is signed in and sign a device out.
- **Status:** Online, Idle, Do not disturb or Invisible from your profile menu (kept
  across reconnects). Voice is not supported (it needs an audio/WebRTC stack).
- **Server menu:** *Invite people* (an invite code to copy, if you may create
  invites), *Server settings* (name and description, editable with Manage Server; owner,
  your roles, the role list) and *Leave server* (with a confirmation; not offered to the
  owner).
- Not yet: voice and video, stickers, setting up two-step sign-in, changing your password
  or email, writing forum posts, server folders, and bots' slash commands.

### XMPP

- **End-to-end encryption (OMEMO 0.3, 1:1 chats):**
  - On by default once the contact has published OMEMO devices; only you can turn it off,
    per chat, from the lock in the header. While it's on, nothing is sent in the clear: a
    message waits until the contact's devices and keys are fetched, and is refused with
    an explanation if no device is trusted.
  - Blind trust before verification: new devices are trusted until you verify one of the
    contact's fingerprints; after that, new devices wait for you to decide. The lock
    sheet lists every device's fingerprint with *Mark verified*, *Trust* and *Distrust*,
    and your own fingerprint.
  - Messages are decrypted live, in copies from your other devices (carbons) and in
    server history; your other devices get a copy of what you send. A message that
    can't be decrypted says why.
  - Built on libsignal 0.74.1 (the last release without the post-quantum key that
    OMEMO 0.3 clients can't use). This device's keys are kept in Application Support,
    sealed with AES-256-GCM under a key in the Keychain (*Arkta OMEMO*) or Android Keystore.
  - Not yet: rooms, encrypted files (XEP-0454), signed-prekey rotation, OMEMO 2.
- **Sign-in:** JID and password over STARTTLS, with certificate validation against the
  macOS trust store.
- **Remember me:**
  - The last address (and server, if set) is filled in next time.
  - With **Remember password** ticked (the default), the password is saved in your macOS
    login **Keychain**, only after the server accepts it. Arkta then signs in by itself
    when it opens.
  - The Rust backend saves and reads the Keychain item itself (service *Arkta XMPP*,
    account = your address). The password never goes back to the UI or the Node host.
  - Signing out, unticking the box, or **Settings → Account → Forget** removes it.
  - After a rebuild of the backend, macOS may ask once whether `xmpp-core` may use the
    item. That is the Keychain's normal check for a changed program.
- **Error reporting:** authentication, TLS, DNS and network errors are shown clearly.
- **Reconnects:** after a connection drop, Arkta reconnects automatically with backoff.
- **Direct messages:** start a chat by entering any address. Your contacts appear in the
  sidebar with presence dots.
- **Finding and joining rooms:**
  - One address field for people and rooms. While you type, Arkta asks the server
    (disco#info) what the address is and shows one of: a person, an existing room
    (name, description, how many are there, members-only, password, whether your
    address is visible to everyone), or a room that does not exist yet and would be
    created.
  - A bare name such as `team` is completed with your server's room service, which is
    found automatically after sign-in. `xmpp:room@service?join` links are accepted.
  - *Browse rooms* lists the public rooms on that service (disco#items).
  - A password field only appears when the room needs one.
  - Invitations (XEP-0249 and XEP-0045) appear at the top of the sidebar, with Join
    and Ignore.
  - Failed joins are fixed in place, not in a dialog: a taken nickname offers a new
    one, a password-protected room asks for the password, and members-only, banned,
    missing and full rooms say so in plain words.
- **Group rooms (XEP-0045):**
  - Join with a nickname and an optional password.
  - The member panel lists moderators, participants and visitors.
  - You see room history and the room subject.
  - Join errors are explained: nick taken, wrong password, members-only, banned.
  - You can leave a room, or leave and forget it.
- **Bookmarks (XEP-0402):** "Rejoin automatically" stores a private bookmark on your
  server, and bookmarked rooms are joined after sign-in. Room passwords are never
  written into bookmarks; "Save the room password" keeps one in the Keychain or
  Keystore instead, once the room accepts it.
- **Profile pictures:**
  - Contacts' published avatars (XEP-0084) and vCard avatars (XEP-0153) are shown.
  - Room occupants' vCard avatars are shown too.
  - Set your own picture from the account menu. A native file picker opens; the backend
    resizes the image and publishes it.
- **Settings** (account menu → Settings…):
  - **Appearance:** choose the style (Arkta, or Material 3 Expressive), light or dark
    (Auto follows macOS), and motion (Full, or Reduced, which swaps movement for
    short fades).
  - **Account:** change your picture or sign out.
  - **Privacy & security:** what is and is not protected.
  - **About:** versions.
  - The three appearance choices are saved to `settings.json` in
    `~/Library/Application Support/Arkta/` (on Linux, `$XDG_CONFIG_HOME/arkta/`).
    The last address and server go to `account.json` beside it. No password is ever
    written to either file.
  - The moon/sun button on the sign-in page switches light and dark too.
- **Layout:** the member panel sits beside the chat on wide windows and floats over it
  on narrower ones.

## Design

- **Two styles:**
  - **Arkta** (default): warm paper and ink, with one glacier-blue signal colour, taken
    from the logo, for actions, unread counts and focus. There are no gradients.
  - **Material 3 Expressive:** an M3 tonal scheme built from the logo's blue (seed
    `#327BA5`), with
    tonal surfaces instead of borders and shadows. It uses pill buttons and rows,
    larger corners (sheets 28 px), bigger headings, and scalloped "cookie" room
    avatars.
  - Both styles are CSS variables on the root view, so switching cross-fades without
    a reload.
- **Canvas:** conversations sit on an inset canvas above the window chrome, and the
  sidebar sits on the chrome itself.
- **Messages:** your own appear in ink bubbles, others in paper bubbles. Grouped
  bubbles tuck in on the sender's side.
- **Metadata:** protocol details (addresses, times, labels) use a monospaced face, so
  they read as data.
- **Motion:**
  - Things that move use spring-like keyframes: travel, a small overshoot, then
    settle. Sheets and popovers take about 320 ms, panels about 420 ms.
  - Exits are short (140 ms) and accelerate away. Sheets, popovers, toasts and the
    details panel all play an exit before they unmount.
  - New messages grow from the sender's side. Sidebar rows arrive with a slight
    stagger. Unread badges pop.
  - Segmented controls and the Settings navigation use a sliding highlight.
  - Buttons, rows and menu items press in while held.
  - Colours cross-fade on hover and on theme change.
  - Reduced motion replaces all of this with 120 ms fades.

## Android (prototype)

The same UI and backend run on Android phones (arm64), with a phone layout and a Kotlin
host in place of Node. Build with `scripts/build-android.sh`, run with
`scripts/android-run.sh`. Spacebar has been used on a real phone; XMPP not yet. See
[docs/ANDROID.md](docs/ANDROID.md). Settings › About checks GitHub for new releases and
installs them after Android asks you.

## Requirements

- macOS on Apple Silicon (developed on an M2 MacBook Air, 8 GB)
- Node.js 22.18+, 24, or 26 (tested with 26.15.0), npm 11
- Rust stable (tested with 1.100.1)
- `protoc` (Protocol Buffers compiler, `brew install protobuf`): libsignal's build needs it

## Launch

```bash
./run.sh
```

This builds `backend/` in release mode, installs app dependencies if needed, builds the
Lynx bundle and host, and opens the window. The host starts and supervises the backend.

Lynx hot-reload development:

```bash
./run.sh dev
```

Manual steps (equivalent):

```bash
cd backend && cargo build --release
cd ../app && npm install && npm start
```

To run it day to day, prefer `scripts/run-arkta.sh` (after one build): it starts the
Lynxtron runtime directly. `npm start` and `npx lynxtron` keep two Node processes
alive for as long as Arkta runs, only to wait for it (about 80–100 MB).

Set `XMPP_CORE_BIN=/path/to/xmpp-core` to use a different backend binary.

### Memory

- Spacebar channels you aren't reading keep their newest 50 messages (older ones
  reload when you scroll up); the open channel keeps everything loaded.
- Member lists of servers you've left are dropped and asked for again when their panel
  opens; message images are dropped when you switch channel (past 24) and fetched again
  when shown.
- Avatars are 128 px JPEG unless they have transparency (then PNG).
- XMPP conversations keep their newest 500 messages (there's no server history to
  reload, so older ones are gone).
- Measured 2026-12-17, signed in to Spacebar, two minutes after launch: window process
  about 135 MB on either Lynxtron runtime (`LYNXTRON_RUNTIME_VARIANT=release` runs the
  release one if installed; it made no difference at idle). The backend builds only
  the READY fields it reads (members, emojis, read states, settings… are skipped while
  parsing) and settles around 14 MB; it still peaks near 200 MB for a moment while the
  READY message itself arrives, since the WebSocket delivers it whole.

### Design preview (dev only)

```bash
cd app && npm run build && ARKTA_UI_PREVIEW=room-light npx lynxtron dist/desktop
```

This renders fixture data (fictional `*.arkta.example` accounts) so the layout can be
reviewed without an account. In this mode the UI sends **no** commands to the backend,
and a banner says it is not connected.

Modes combine with commas:
- **Views:** `login`, `chat`, `room`, or `joinerr` (a room whose join failed).
- **Theme:** `light` or `dark`; add `m3` for the Material 3 Expressive style and
  `reduced` for reduced motion.
- **Phone:** `phone` draws the app 392 px wide (the phone layout) inside the window;
  with it, `list` starts on the lists and `details` opens the details panel.
- **Spacebar:** `sb` (a guild channel), `sbhome` (direct messages), `sblogin`, `sbmfa`
  (two-step sign-in), `sbmenu` (Spacebar profile menu), `sbprofile` (a profile card),
  `sbguildmenu` (server menu), `sbserver` (server settings), `sbinvite` (an invite code),
  `sbrules` (a channel you can't post in), `sbadmin` (you own the server: settings are
  editable and the hidden Staff category shows), `sbbanner` (a server banner),
  `sbnolist` (no member list yet), `sbfriends` (the Friends page), `sbtyping` (someone
  typing), `sbreply` / `sbedit` (composer replying or editing), `sbthread` (inside a
  thread), `sbjoin` (add a server), `sbnewchan` (create a channel), `sbroleedit` (role
  editor). These switch the preview to the Spacebar screens.
  Member lists, profiles, invites and server edits get canned answers in the preview.
- **Extras:** `menu` (account menu), `settings` (the Settings window), `invite` (an invitation),
  `sheet=<text>` (join sheet with the address field pre-filled), `sheet=browse`.

For example: `ARKTA_UI_PREVIEW=sheet=plan,dark`. Lookups and directory listings in
preview mode are canned answers from `preview.ts`. The preview is off unless the
variable is set.

## Tests

```bash
cd backend && cargo test          # 108 tests: OMEMO (two parties through published bundles and real stanzas, tampering, trust, own devices, sealed keys), IPC contract, encrypted history, streamed uploads, link-preview addresses, uploads/reactions/deletion/moderation stanzas, saved history, MUC/bookmarks, disco, invites, images, Keychain naming,
                                  #   Spacebar discovery/sign-in/message/member parsing and a mock-instance session test
cd app && npm test                # 148 tests: OMEMO marks and header wording, markdown, inbox, timestamps, both reducers, reactions/deletion/attachments/cached history, Spacebar search/emoji/overwrites, address parsing, join problems, Spacebar grouping/mentions,
                                  #   Spacebar permissions (hidden channels, read-only channels, owner/admin/timeout), roles, member grouping and presence,
                                  #   reactions, friends tabs, name#tag and invite parsing, permission bits, typing, failed images
cd backend && cargo test --release live_discovery -- --ignored   # real network, no account: spacebar.chat discovery + gateway hello
./scripts/smoke-backend.sh        # NDJSON contract + error paths, no credentials or network login
```

## Manual interoperability test

Live sign-in, messaging, rooms and avatars have **not** been verified against a real
server yet. You need two accounts (A for Arkta, B in another client such as Gajim,
Conversations, Dino or Monal) on a server with a publicly trusted certificate.

1. Run `./run.sh`. The session log on the right of the sign-in page should show *"backend xmpp-core 0.1.0 ready"*.
2. **Errors:** a wrong password should show *The server did not accept this address and
   password …*. A non-existent domain should show *Could not find an XMPP server*.
3. **Sign in as A.** The account row at the bottom left should show a green dot and
   *Online*. Contacts appear with
   presence dots, and avatars appear if they have published one.
   **Remember password:** quit Arkta and open it again. It should sign in as A by itself,
   and Keychain Access should list a *Arkta XMPP* item for A's address. Sign out: the
   address stays filled in, the item is gone, and the next launch waits for a password.
4. **Direct message:** click the compose button, enter B's
   address (the sheet should identify it as a *Person*) and send a message. Its stamp
   should change from *sending* to *sent*, and B should receive it. Reply from B: the reply appears live, with an unread badge if another chat
   is open.
5. **Rooms:** compose → type an existing room's address, or just its name. The sheet
   should identify it as a room and show its details; a person's address should show
   *Person*, and an unused name should offer *Create room*. *Browse rooms* should list
   your server's public rooms. Join with *Rejoin automatically* on.
   - The member panel should fill in and history should appear (marked "history").
   - Messages exchanged with B in the room should show B's nickname and avatar.
   - Join with a nickname that's already in use: the join panel should offer `nick_`
     and rejoin with it. A password-protected room should ask for the password inline.
   - From B's client, invite A to a room: the invite should appear in Arkta's sidebar.
6. **Bookmarks:** sign out and back in. The room should rejoin automatically.
   *Leave and forget* removes it.
7. **Profile picture:** account card → *Change profile picture…* → pick an image. Your
   avatar should update in Arkta, and B's client should show it shortly after.
8. **Connection:** *Go offline* / *Reconnect* from the account menu. Toggle Wi-Fi to see
   *Reconnecting…* and recovery; rooms rejoin after a reconnect.
9. **OMEMO:** B must use a client with OMEMO (Conversations, Gajim with its OMEMO
   plugin, Dino or Monal). Open A's chat with B. After a moment the header should show a
   green *End-to-end encrypted* lock.
   - Send from A: B's client should show the message as encrypted (a lock), and B's
     server archive should hold only the `<encrypted>` element and the fallback body.
   - Reply from B with encryption on: Arkta shows it normally.
   - Tap the lock: B's device fingerprint should match the one B's client shows for
     itself. *Mark verified*. A new device of B's (another client) should then show as
     *New key: not trusted yet*, and its messages are marked *from a device you haven't
     trusted*.
   - Turn encryption off in the sheet: the next message goes out plain (B's client shows
     no lock). Sign in as A from a second OMEMO client: it should get copies of what A
     sends from Arkta.
   - With B on a client without OMEMO, the header should say *Not end-to-end encrypted*
     and messages go out plain.
10. Switch macOS between Light and Dark mode (Arkta follows within about 5 s). Resize the
    window down to its 760×520 minimum.

### Spacebar

Live Spacebar sign-in and messaging have **not** been verified: no account was
available, and none was created. You need an account on an instance whose sign-in
does not require a captcha (or a local Spacebar server), plus a second account or the
instance's web client.

1. On the sign-in page pick **Spacebar**, enter the instance (e.g. `spacebar.chat`), your
   email (or phone) and password. A wrong password should say *The email, phone number or
   password is wrong.*; entering a username shows the hint that Spacebar needs the email;
   an instance that wants a captcha says so instead of failing silently.
2. With two-step sign-in on, Arkta asks for the code; a wrong code lets you retry.
3. Guilds appear on the rail; pick one, then a channel. History loads; *Load earlier
   messages* pages back. Send a message: it shows *sending…* until the instance confirms.
   A message from the other account appears live, with unread badges elsewhere.
4. Quit and reopen: Arkta signs back in to Spacebar by itself (and to XMPP if that was
   remembered too). Keychain Access lists a *Arkta Spacebar* item. Profile menu → *Sign
   out of Spacebar* removes it and ends the session on the instance.
5. While signed in to both, switch with the profile menu, the *XMPP* button at the
   bottom of the Spacebar rail, or the *Spacebar* button beside your account in the XMPP
   sidebar (it shows a dot when Spacebar has unread messages): each platform keeps its
   state.

If your server has no SRV records, open *Server settings* on the sign-in page and
enter `host:5222`. Certificate validation still applies to the account's domain.

## Layout

```
backend/                     Rust xmpp-core
  src/ipc.rs                 typed IPC contract (serde)
  src/session.rs             XMPP session: login connector, roster, presence, IQ tracking, rooms, avatars
  src/muc.rs                 MUC + bookmarks stanza builders/parsers
  src/disco.rs               disco#info/items parsing, address classification, invites
  src/resolve.rs             SRV lookup (sorted), per-host connect timeouts, OS resolver
  src/keychain.rs            "Remember password": macOS Keychain save/read/forget
  src/avatar.rs              safe image decode, crop/resize, PNG data URIs
  src/spacebar/api.rs        Spacebar discovery, sign-in, REST calls, JSON → IPC types
  src/spacebar/gateway.rs    Spacebar gateway (WebSocket, heartbeats, dispatch)
  src/spacebar/mod.rs        Spacebar session: sign-in, two-step, token, reconnects
  src/main.rs                stdio loop
app/                         official Lynxtron scaffold (npm create @lynx-js/lynxtron)
  src/main/desktop/main.ts   host: window chrome, backend supervisor, relay, file picker, appearance, settings file
  src/app/                   ReactLynx UI
    model.ts                 reducer and derived views (rows, timeline grouping)
    sbmodel.ts               Spacebar reducer and derived views
    App.tsx, Login.tsx, Sidebar.tsx, Conversation.tsx, Overlays.tsx, Settings.tsx
    Spacebar.tsx             Spacebar screens: rail, channel list, messages, sign-in form
    ui.tsx                   components, palettes (Arkta, M3), motion helpers
    art.ts, icons.ts         sign-in illustration and icon set (inline SVG)
    preview.ts               dev-only fixture data for ARKTA_UI_PREVIEW
docs/ARCHITECTURE.md         design and IPC contract
docs/KNOWN_ISSUES.md         verification status, limitations, next milestones
docs/LIVE_TEST_CHECKLIST.md  step-by-step checks for the features not yet tried on real servers
run.sh                       one-command launcher
```

## Installing a release

Downloads are on the [Releases page](https://github.com/Belligerently/arkta/releases).
Arkta is a prototype: read the release notes for what has and hasn't been tested.

- **macOS (Apple silicon):** open the DMG and drag Arkta to Applications. The app is
  signed ad hoc, not by an Apple Developer ID, so the first launch is blocked: open
  **System Settings → Privacy & Security** and choose **Open Anyway** (or right-click
  the app → Open). Intel Macs aren't supported yet.
- **Android 8.0+ (arm64):** download the APK on the phone and open it; Android asks you
  to allow installing apps from your browser or file manager. Check the signing
  certificate if you like (`apksigner verify --print-certs`): SHA-256
  `584f492e96d35f2f9070a9410b243550fc46369b6f9ef70c77e4bcf35c821938`.
- Each release lists SHA-256 checksums in `SHA256SUMS.txt`.
- From 0.2.0 on, Android updates itself from Settings › About (it checks at each start
  unless you switch that off). You still confirm every install.

## Making a release

```bash
scripts/package-mac.sh                      # app/dist/Arkta-<version>-mac-arm64.dmg (ad-hoc signed)
RELEASE=1 scripts/build-android.sh          # android/app/build/outputs/apk/release/app-release.apk
python3 scripts/third-party-notices.py      # after any dependency change
```

Bump the version in `app/package.json` and `android/app/build.gradle.kts`
(`versionName`, and `versionCode` by one) first. For phones to be offered the release,
attach `update.json` next to the APK:
`{"versionCode": <n>, "versionName": "<shown name>", "apk": "<APK asset name>", "sha256": "<APK SHA-256>"}`.
The newest release (pre-releases included) that has one is what phones see. The Android release key lives
outside the repository in `~/.arkta-signing/arkta-release.p12`, with its password
in the macOS Keychain ("Arkta Android release key"). **Back up both**: Android only
installs an update signed with the same key, so losing it means people have to
uninstall and reinstall.

## Licence

Arkta is free software: you can redistribute it and/or modify it under the terms of
the GNU General Public License as published by the Free Software Foundation, either
version 3 of the License, or (at your option) any later version. See [LICENSE](LICENSE).
It comes with no warranty.

The **name and logo are not under the GPL**: you may use them, unchanged, to refer to
Arkta, but a modified version needs its own name and icon. See
[brand/LICENSE.md](brand/LICENSE.md) for which files that covers and what needs
permission.

**libsignal (AGPL-3.0).** For OMEMO the backend links libsignal (`libsignal-protocol`,
from github.com/signalapp/libsignal), which is under the GNU Affero General Public
License, version 3 only. Section 13 of the GPL-3.0 allows linking a GPL-3.0 work with an
AGPL-3.0 one: Arkta's own code stays GPL-3.0-or-later, and the AGPL-3.0's terms also
apply to the combined program, including its section 13 for anyone who offers it to users
over a network. Releases are built from the public source at github.com/Belligerently/arkta.

Every source file says so in its first lines (`SPDX-License-Identifier: GPL-3.0-or-later`).
Four files are unchanged from the create-lynxtron template and keep its Apache-2.0
notice; its "LICENSE file" means [LICENSES/Apache-2.0.txt](LICENSES/Apache-2.0.txt).
The libraries Arkta ships, and their licences, are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); regenerate it with
`python3 scripts/third-party-notices.py` after changing dependencies.
