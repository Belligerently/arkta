# Known issues and limitations

## Verification status

| Item | Status |
|---|---|
| Lynxtron window launches on Apple Silicon macOS and renders the Lynx UI | **Verified** (screenshots) |
| UI renders: sign-in, chats, rooms, details panel, join sheet (detection results, browse), inline join fixes, invites, account menu, light/dark | **Verified** visually via the design preview, capturing the Arkta window only |
| Grouped bubble corners, prefilled inputs (`setValue`), monospaced metadata font | **Verified** (screenshots). `default-value` is not honoured by this Lynx host, so inputs are seeded through `setValue` |
| Enter animations | Render to their end state correctly (screenshots). Exit animations, spring overshoot, stagger, press feedback and sliding highlights are **not verified** frame by frame or by clicking |
| Material 3 Expressive style, light and dark (sign-in, chat, room, menu, Settings) | **Verified** visually via the design preview |
| Settings window renders (Appearance page) | **Verified** (screenshots). Loading is **verified**: the real app started in Material dark from a hand-written `settings.json` (test file removed afterwards). Switching options by clicking, and saving through the host, are **not verified**: input automation was unavailable |
| Inline SVG icons, gradient avatars, data-URI avatar images, inset title bar, system dark mode | **Verified** (screenshots) |
| UI → host → Rust → host → UI round trip in the real window | **Verified**: the sign-in session log shows "backend xmpp-core 0.1.0 ready" from a `ping`/`pong` |
| Host supervises the backend; backend exits when the host quits | **Verified** (stdin EOF) |
| Backend error paths offline: invalid JID, malformed JSON, DNS failure, not connected (DM, room, avatar) | **Verified** (`scripts/smoke-backend.sh`) |
| Room/avatar stanza builders, disco classification, invite parsing, image pipeline, SASL selection, SRV ordering, Keychain account naming, reducer logic | **Verified** by unit tests (54 Rust, 28 UI) |
| XMPP auto sign-in with the Keychain password, real account | **Verified** once: after a backend rebuild macOS asked for Keychain access, and once answered the window showed XMPP signed in |
| Spacebar discovery, TLS and gateway against a real instance (spacebar.chat) | **Verified** up to the gateway hello, without signing in (`live_discovery` ignored test) |
| Spacebar sign-in, two-step codes, READY parsing, history order, sending, send errors, sign-out (`auth/logout`), rejected token, "not a Spacebar instance" | **Verified against a mock instance only** (in-process HTTP + WebSocket written from spacebarchat/server's source), not a real server |
| Spacebar screens (rail, channels, DMs, messages, menus, two-step page, Settings accounts), light/dark, both styles | **Verified** visually via the design preview |
| Spacebar permissions (hidden channels, read-only channels, owner/admin/timeout), role colours, member groups | **Verified** by UI unit tests and the preview; READY roles/members, member list (op 14) and message member roles parsed in the mock-instance test |
| Spacebar member sidebar, profiles, banners, invites, server edits and leaving, embeds/replies/system messages against a real instance | **Not verified live.** Built from spacebarchat/server's source and checked against the mock and the preview only |
| Spacebar friends, replies, reactions, edit/delete, file upload (multipart), typing, instance-only image fetching, invites, server/channel/role/thread creation, polls, status | **Verified against the mock instance only** (`friends_reactions_files_and_more` checks the requests Arkta sends) and in the preview. **Not verified on a real instance** |
| Spacebar backend error paths offline (no session, plain HTTP refused, missing input, unknown instance, no saved token) and no secret in the output | **Verified** (`scripts/smoke-backend.sh`) |
| Live Spacebar use with a real account (sign-in, guilds, messages, reconnects, saved token on relaunch) | **Not verified.** No account was available and none was created |
| Spacebar voice channels: joining, hearing and being heard, muting, a voice server that crashes, leaving | **Verified against a mock voice server only** (`a_voice_call_from_start_to_end`, written from spacebarchat/server's source; a test tone comes back at the right pitch and speed). **Not verified on a real Spacebar voice server**, nor with a second person |
| Calls in Spacebar direct messages: ringing, answering, declining, the caller giving up, hearing each other | **Verified against the mock server only**, by tests and by hand on the emulator (ringing in the background, Answer and Decline from the notification) |
| XMPP calls: ringing, answering, declining, both calling at once, other devices, hearing each other directly and through a relay | **Verified by tests only**, between two copies of Arkta's own code on one machine (`session::call_tests`, `voice::peer`), on the Mac and the emulator. **Not verified** with a real XMPP server, another app (Conversations, Dino, Movim…), or across the internet |
| Voice on Android: microphone question and refusal, the call going on in the background, leaving from its notification or by swiping Arkta away | **Verified** on the emulator with the mock server. The emulator has no sound hardware, so sound, echo removal and switching to earpiece or Bluetooth are **not verified** on a phone |
| Voice on the Mac | Joining and the speakers opening: **verified** with the mock server. The real microphone and macOS's question for it: **not verified** |
| Offline answers for `resolve_address` / `discover_rooms` | **Verified** (`scripts/smoke-backend.sh`) |
| Live sign-in, roster, DMs, rooms, address detection, room directory, invites, bookmarks, avatars against a real server and another client | **Not verified.** No test account or server was available. See [INTEROP_TEST.md](INTEROP_TEST.md) |
| OMEMO 0.3 in 1:1 chats: sessions from published bundles, encrypting for every trusted device, decrypting (live, carbons, server history), refusing tampered or foreign messages, blind trust then verification, copies for your other devices, keys sealed at rest | **Verified by unit tests only** (two in-memory parties exchanging real stanzas; `omemo` and `session::e2ee` tests). **Not verified against another client** (Conversations, Gajim, Dino, Monal) or a real server's PEP: no test accounts were available. See [INTEROP_TEST.md](INTEROP_TEST.md), step 9 |
| OMEMO screens (header lock, encryption sheet with fingerprints, composer hint) | Checked in the design preview (`chat,omemo`) |
| Typed interaction in the window (forms, hover, sheet submit, file picker) | **Not verified** by me. Input automation was unavailable; the preview screens were opened via the `ARKTA_UI_PREVIEW` flag |

### Calls: what is missing

- No video, no screen sharing, no group calls on XMPP.
- A call only reaches an Arkta that is running and connected: there is no push service.
- XMPP: relays are used over UDP only, and a call that loses its path for good (say, from
  Wi-Fi to mobile data) ends instead of finding a new one.
- Spacebar: other clients neither ring nor learn that you declined; you can't mute, deafen or
  move other people.

### Android (prototype)

Builds and runs on an arm64 emulator with the real UI and backend; no live sign-in,
message or certificate check has been made from it yet. Details, and what is and isn't
verified, in [ANDROID.md](ANDROID.md). No background delivery (no push service), arm64
only, certificates a user installed are not trusted, no iOS.

### Release builds (0.1.0)

- **macOS:** signed ad hoc, not with an Apple Developer ID, so not notarized; macOS
  asks people to confirm the first launch. Apple silicon only.
- **macOS, Lynxtron 0.0.34 and 0.0.35:** its packager stops because the runtime has no "fuse" wire
  for it to write (the switches that turn off Node's run-as-node, `NODE_OPTIONS` and
  inspector entry points in shipped apps). `scripts/package-mac.sh` builds the app
  without that step, so those entry points stay on, as in a development run. The host
  process holds no passwords or tokens (only the Rust backend and the Keychain do).
  Rebuild once a Lynxtron runtime with fuses is published.
- **Android:** arm64 only, sideloaded (not on Google Play or F-Droid yet).
- **Windows and Linux: not released.** `scripts/package-win.sh` builds a Windows installer
  and a portable .exe, but neither they nor Arkta have been run on a real Windows PC (only the
  design preview, once, under Wine with a patched copy of Lynxtron). An .msi can only be made
  on Windows, and hasn't been. Linux has to wait: Lynxtron
  can't open windows there yet (https://github.com/lynx-family/lynxtron/issues/436).
- Third-party notice to review: Fresco 2.3.0 pulls in Bolts 1.4.0, published under
  Facebook's BSD + PATENTS licence (Bolts was later relicensed to MIT); moving to a
  newer Fresco without Bolts would remove the question.

## Limitations

- **New features (2026-12-17), unverified live:** XMPP presence/status, contact add/rename/remove, typing (XEP-0085), receipts (XEP-0184), carbons (XEP-0280) and MAM history (XEP-0313); Spacebar read-state sync, pins, kick/ban, jump to a message, @mention suggestions; desktop notifications and the dock badge. Covered by unit tests and the design preview only. XMPP corrections (XEP-0308) and replies (XEP-0461) are likewise unit-tested and previewed only; a correction that fails to send keeps the new text on screen with a notice. Not done: XMPP Invisible (no XEP-0186 parser), keyboard selection in mention suggestions.
- **Second round (2026-12-17), unverified live:** multi-line composer; XMPP file sharing (XEP-0363/0066), inline pictures, reactions (XEP-0444), delete for everyone (XEP-0424), saved history, occupant private messages, invites (XEP-0249), moderation, topic changes and in-conversation search; Spacebar custom-emoji reactions, server search, channel permission overwrites, thread archiving, ban with message deletion and server deletion. Unit-tested and checked in the design preview only. Work through `docs/LIVE_TEST_CHECKLIST.md` to verify them. Known gaps: the upload service is looked for only among the server's disco items; carbons of occupant private messages are ignored; in rooms a reaction or deletion shows at once but relies on the room echoing it. (Uploads are sent from disk as they go since 0.2.0, not read into memory.) Since 0.3.0 a chat opens with about three pages (150 messages) and loads more as you scroll up to the top or tap "Load earlier messages", keeping your place; checked with the Spacebar design preview on the emulator, not yet against a live XMPP archive.
- **0.4.0 (2026-12-23), unverified live:** Spacebar muting and notification levels, mark as read, profile editing, nicknames, notes, several files per message with previews and spoilers, the emoji and GIF pickers, polls, who reacted, search filters, time-outs, bans, invites, custom emoji management, server pictures, slow mode and signed-in devices. Built from Spacebar's server source and checked against a mock server and in the design preview only. Limits: a direct message's mute stays on the device; "until I unmute" is stored as an end date in 2100; GIF search works only if the instance has it set up; "Recent" emoji last until Arkta closes; a code block over 2,000 characters has no copy button; the reactions list shows at most 100 people. Not there: stickers, writing forum posts, message links, bots' slash commands.
- **0.5.0, checked against a mock instance:** server order and folders, custom statuses, account settings, several accounts, and starting from what was kept. The real Android app signed in to a mock Spacebar instance on the emulator: it added a second account, switched, started with no connection, reconnected and signed out (which deleted that account's kept files and no other's). **Not tried on spacebar.chat**, and changing a password, two-factor authentication, disabling and deleting were only run against the mock. Limits: Arkta can't add security keys (that needs a browser) or turn a disabled account back on; another device's change to folders or status shows at the next connection, because Spacebar doesn't announce it; one Spacebar account is connected at a time, so the others get no notifications.
- **Commands that never arrived (fixed in 0.5.0):** both hosts only let known commands through to the backend, and some were missing from their lists, so these did nothing in releases. From 0.1.5 to 0.4.0: *Settings › Privacy & security › Spacebar link previews › Server only* (pictures kept loading from any site), the inbox's Mentions tab, and marking several channels read at once. In 0.3.0 to 0.4.0: turning OMEMO on or off for a chat, trusting or distrusting a device, *Send unencrypted*, and reading a chat's encryption state when it opens. Messages were still encrypted when the contact had OMEMO, since the backend looks that up itself, but a device marked as not trusted still received them. A test now compares the lists with the UI's commands.
- **Settings that didn't stick (fixed in 0.4.0):** "Spacebar link previews" and "Check for updates when Arkta starts" went back to their defaults at every restart, because neither host saved them.
- **Unread channels you never opened (Spacebar):** an instance only keeps a "read up to here" mark for channels you opened, wrote in or were pinged in. For text and announcement channels without one, Arkta counts the channel as unread when its newest message is later than the day you joined the server. Threads and direct messages without a mark are not shown as unread, nor is anything when the join date is unknown. Checked on the Android emulator against the mock server, not on spacebar.chat.
- **Start-up colours (Android, 0.5.1):** the system's start-up screen follows Settings › Appearance from the second start after an update or a change; the first one still follows the phone's light or dark setting. Android 11 and older always follow the phone.
- **Spacebar inbox and pings (2026-12-18), unverified live:** the inbox (bell) with unread channels, "Mark read" (one channel's `ack`) and "Mark all read" (`POST read-states/ack-bulk`), and its Mentions tab (`GET users/@me/mentions`, 25 at a time); highlighted messages that mention you, @everyone/@here or one of your roles (your own included, so you can ping yourself); coloured @mentions that open a profile; white unread dots on channels and categories; channel icons (the channel's `icon` image from the CDN's `channel-icons`, fetched when its server is opened); and permissions (from roles only, before channel overwrites) and mutual servers on profiles. Built from Spacebar's server source and checked against a mock server, the design preview and the Android emulator. Not yet tried against spacebar.chat. Unicode emoji in channel names already showed as text.
- **Phones draw behind the system bars (2026-12-18):** Arkta now runs edge to edge on Android and pads itself by the status bar, navigation bar and keyboard sizes the host sends (`app:insets`). The strips under the bars take the colour of the screen below them, and the chat's part slides with the chat. Checked on the emulator (API 36, gesture navigation, on-screen keyboard); not yet on a phone with three-button navigation, a display cutout or in landscape. The inbox and the bell now count only channels you can see.
- **Spacebar markdown and link previews (2026-12-18):** bold, italics, underline, strikethrough, spoilers, inline code and code blocks (no syntax colouring), quotes (`>` and `>>>`), headers, `-#` small text, lists, masked links (asked before opening) and bare links. Messages of only emoji (unicode or custom, up to 27) show large, and `<t:…>` timestamps use their style (`R` shows e.g. "3 hours ago", worked out when the message is drawn, so it doesn't tick on its own). On Android the system's monospace typeface is registered with Lynx for code. Link previews show the site, a side thumbnail for articles and a play button on videos (tapping opens the link; videos don't play inside Arkta). By default their pictures load from the site linked, over HTTPS and only from public addresses (Settings › Privacy & security can limit them to the instance and GIF services). Checked in the design preview and the emulator, not yet against spacebar.chat.
- **Spacebar and Harmony take turns:** one of the two is connected at a time, so messages on the other one bring no notification until you switch to it. XMPP stays connected beside either.
- **Pictures Arkta can't read:** AVIF, HEIC and SVG. Damaged PNGs, pictures up to 12,000 pixels a side and the first frame of large moving ones show since 0.6.4.
- **Spacebar:** sign-in takes the account's **email or phone number**, never a username:
  the standard server only looks those two up, so a username-only account can't sign in
  with a password from any client. No captcha (instances that require one at sign-in
  can't be used), no security-key (WebAuthn) sign-in, and **no video**. Images from other sites than the instance and the GIF services
  (Tenor, Giphy, Klipy) aren't shown, only linked; animated WebP and GIF videos (MP4)
  show at most a still picture. Not yet seen on a live instance: Tenor/Giphy embeds
  loading and animating (checked with a local GIF in the design preview). Reactions can
  use the server's own custom emoji (that server's only; a server's first 500 are kept)
  and about 120 common unicode ones; custom emoji show inside text, and a
  message of only custom emoji shows them large.
  Channel permission overwrites cover 11 common permissions (role permissions: 14).
  Search uses the instance's `messages/search` route, which matches words anywhere in a
  message (filters: person, dates, mentions of you, channel; no `has:`); an instance can turn it off. The member list
  loads 300 members at a time (more as you scroll) and handles only full (SYNC)
  updates; people joining or leaving wait for the next request, while presence changes
  apply live. Who is online is only as good as the instance's sessions: like the
  server, Arkta counts an "unknown" session (a client that never sent a status) as
  online, and a session the server never closed after a crash still looks online. Permissions are computed in Arkta from roles and overwrites
  as Spacebar's server does; the instance still enforces them. Arkta talks to Spacebar
  instances only; it is not a Discord client.

- **End-to-end encryption covers 1:1 XMPP text only** (OMEMO 0.3, when the contact
  publishes OMEMO devices). Not encrypted end to end: rooms and private messages in
  rooms; files (XEP-0454 isn't implemented, so a file in an encrypted chat is refused
  until you turn encryption off for it); reactions, deletions, receipts, chat states and
  corrections' references (their text is encrypted, the id they point at isn't). Servers
  always see who talks to whom and when. No OpenPGP, OTR or OMEMO 2.
- **When OMEMO holds messages back:** once a contact has published OMEMO devices, their chat
  stays encrypted until you turn it off. If a lookup of their devices fails, the last known
  ones are used; if their server lists none any more, messages are refused. If Arkta can't
  open its own OMEMO keys (e.g. Keychain access denied), 1:1 messages are refused until you
  allow it or choose *Send unencrypted* in that chat. The first time you write to someone, if
  their server doesn't answer the lookup, Arkta can't know they use OMEMO and the message goes
  out unencrypted (the header says so).
- **OMEMO gaps:** the signed prekey is never rotated; there's no "reset session" button;
  messages read before can't be decrypted again from server history (they show a note,
  or the saved copy if history is kept); a device whose key changes goes back to
  *not trusted yet* and needs a decision. Live interop is **unverified** (see above).
- **Saved history is encrypted (0.2.0):** when kept (Settings, default Keep), each XMPP
  conversation is one AES-256-GCM sealed file, readable only by your user (macOS) or by
  Arkta (Android). The key is 32 random bytes in the macOS Keychain or the Android
  Keystore, never on disk; without it nothing is saved and Arkta says so. Plain files
  from 0.1.x are sealed and removed at the next sign-in. Because Mac builds are signed ad
  hoc, macOS may ask once after each update whether Arkta may use the "Arkta history"
  Keychain item; choose Always Allow. Unit-tested; not yet tried with a live account.
- **Room passwords (0.2.0)** are saved only when you tick "Save the room password" while
  joining, and only once the room accepts it, in the Keychain or Keystore (never in
  bookmarks). A saved password the room later refuses is removed, and so is the one for a
  room you remove from the list. Not yet tried against a live server.
- **Not supported in rooms:** room configuration, affiliation lists, and room avatars set
  by owners. Banning needs the occupant's real address.
- **Address detection:** some services answer `item-not-found` for hidden rooms as
  well as missing ones. Those rooms show as "new room", though joining still works.
  Only the first 20 server items are checked for a room service.
- **Own avatar** is published via XEP-0084 only. Clients that only read vCards won't see
  it unless the server converts it (e.g. Prosody's `mod_pep_vcard_avatar`).
- **Password zeroization:** the account password is kept in the UI's JS heap during a
  session so Reconnect works. It cannot be zeroized reliably in JS or in the Rust
  `String` copies inside tokio-xmpp.
- **STARTTLS only** (SRV or a `host:port` override). Direct TLS (XEP-0368) is not offered.
- **System appearance** is polled every 5 s, because Lynxtron has no `nativeTheme` event.
- **Composer:** a Lynx `<textarea>`. Enter sends, Shift+Enter adds a line; whether this
  host reports Shift in `keydown` is **not verified** (typed input couldn't be automated).
  No link detection. Messages are capped at 4,000 characters. On phones the keyboard shows a
  send key rather than Enter, so a line break can only be pasted in, not typed.
- **Phone gestures** (`app/src/app/gestures.tsx`, `viewer.tsx`): swipe the chat right to the
  list and the list left back to the last chat; swipe a message left to reply (anywhere else,
  left opens the member list or details, which swipe right to close); drag the long-press
  sheet down to close it; pictures open full screen with double-tap zoom, drag when zoomed and
  swipe down to close. Tried on the Android emulator with single-finger input only:
  **pinch-to-zoom is untested**, as is everything on a real phone. A swipe left on a message
  always means reply, so the member list opens from a swipe on space between messages, the
  header, or its button.
- **Backend restarts (0.2.0):** if the backend stops, the host starts it again and Arkta
  signs back in: XMPP with the saved password or the one typed at this session's
  sign-in (as Reconnect does), Spacebar only with a saved sign-in token (otherwise it
  asks you to sign in). Settings are sent again first. Joined rooms are rejoined by the
  new session as after any reconnect. Not yet tried by stopping a live backend.
- **Android updates (0.2.0):** Settings › About checks this project's GitHub releases
  (and, unless switched off, so does each start). A release offers an update only if
  it carries `update.json` (see [DEVELOPMENT.md](DEVELOPMENT.md), Making a release). The APK's checksum, package,
  version and signing certificate are checked before Android's installer sees it. After
  0.5.4, Android 12 and later no longer asks a second time, and a notification says when
  it is done; Play Protect still asks about versions Google hasn't seen.
  Tested on the emulator: a release-signed older build found 0.2.0-alpha, downloaded and
  checked it, and installed it after Android's confirmation. Google Play Protect may ask
  to scan the app first. Android closes Arkta to update it; open it again afterwards.

## Proposed next milestones

1. **Live interop pass** against Prosody and ejabberd, with Gajim or Conversations on the
   other side. Turn the manual procedure into a scripted test with a local Prosody and a
   test CA supplied via `SSL_CERT_FILE`.
2. **Message reliability:** chat markers (XEP-0333) and message retry.
3. **OMEMO:** live interop testing; rooms (members-only, non-anonymous); encrypted files
   (XEP-0454); signed-prekey rotation; OMEMO 2 once libsignal-free implementations mature.
4. **Room features:** room configuration, affiliation lists, room avatars.
5. **Packaging:** signing and notarization.

## Sign-in: channel binding

tokio-xmpp binds SCRAM to the TLS connection (`tls-exporter`, `SCRAM-*-PLUS`) when TLS 1.3 is used, and gives up at the first failure. Some servers offer `-PLUS` but cannot check `tls-exporter`, so they reject a correct password; others offer only plain SCRAM, and sign-in then fails with "no mechanism". Arkta now keeps the binding only when the server advertises `tls-exporter` support (XEP-0440); otherwise it uses plain SCRAM. Certificate checks are unchanged. Sign-in errors now name the server's SASL condition and the mechanism used (never the password). This fallback is unit-tested but **not verified against a live server**.

## Text input on this host

Lynx documents `<input>` as single-line, with Enter firing `confirm`. This desktop host instead inserts a line break on Enter and does not move focus on Tab. Arkta reads Enter and Tab from the documented PC `keydown` event and, as a fallback, strips line breaks and tabs from input values (treating them as Enter and Tab). Typed keyboard input could not be automated here, so this is **not verified** by a test run; please check Enter-to-sign-in and Tab between fields by hand.

## Remember password (Keychain)

The password is saved only when "Remember password" is ticked, and only in the macOS
login Keychain. The backend stores it with the `security-framework` crate (no Swift, no
code of ours across FFI). It is saved only after the server accepts it, read back by the
backend itself for automatic sign-in, and removed on sign-out, untick or Settings →
Forget. The host's `account.json` holds the address, server and a flag, never the
secret. This departs from the original "no password on disk" rule at the user's
request. Keychain items are encrypted by macOS and unlocked with the user's login.

- **Verified:** save, replace, read and delete against the real login Keychain (an
  ignored test using a dummy item under a separate service, cleaned up). The backend
  smoke test checks that a failed sign-in saves nothing and that a missing item gives
  a clear error. Settings and sign-in screens render (screenshots).
- **Not verified:** the full loop with a real account (save after sign-in, then sign in
  automatically at the next launch), because no test account was available. Whether
  macOS shows an access prompt after a rebuild is also unchecked.
- Windows (Credential Manager) and Linux (Secret Service) storage is written but has never
  been run; Arkta isn't released for either (see below).

## Sign-in: finding the server

tokio-xmpp's own resolver tries SRV targets in arbitrary order with no per-connect timeout, so an unreachable host could stall sign-in until the overall timeout. Arkta now resolves the server itself (`backend/src/resolve.rs`): SRV records sorted by priority and weight with a 4 s DNS limit, hosts resolved with the OS resolver, and a 6 s connect limit per host. It then hands the reachable address to tokio-xmpp. TLS is still verified against the account's domain. Each step is shown in the sign-in log. If the server accepts the password but does not finish binding a resource within 20 s, sign-in stops with an error instead of waiting forever. Lookup and TCP connect were checked live against a public server (about 0.5 s); a full sign-in against a real account is **not verified** here.
