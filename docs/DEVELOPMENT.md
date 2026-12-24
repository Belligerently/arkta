# Building and working on Arkta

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
  release one if installed; it made no difference at idle).
- The gateway is asked for its compressed stream (`compress=zlib-stream`; plain text if an
  instance can't). Each message is unpacked and parsed piece by piece, and READY's servers
  become `SbGuild`s one at a time, so READY is never in memory whole. Events are written to
  the host as they are built, and the kept copy is saved and shown without a JSON tree.
  Measured 2026-12-23 with a made-up account of 60 servers and 12,000 channels (14.6 MB of
  READY, 0.4 MB compressed): the backend peaks at 21 MB (0.5.2: 89 MB, settling at 50).
  `cargo test --release gateway_peak -- --ignored --nocapture` measures it;
  `ARKTA_MOCK_BIG=1` makes the mock instance pose as that account.
- The large parts of the UI are wrapped in `steady()` (`app/src/app/steady.tsx`): they draw
  again only when something they were given, or a part of the Spacebar state they read,
  changed. **A new component that gets the whole state `s`, or that is drawn many times,
  should be wrapped too**, and must take everything it shows from its props (or from
  `lookKey()`). `screens.test.tsx` feeds real screens events and compares each with a fresh
  drawing. On the emulator, 100 openings of a channel now leave the app at 163 MB
  (before: 278 MB after 120), at about 14 ms of script each (before: 24).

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
cd backend && cargo test          # OMEMO (two parties through published bundles and real stanzas, tampering, trust, own devices, sealed keys), IPC contract, encrypted history, streamed uploads, link-preview addresses, uploads/reactions/deletion/moderation stanzas, saved history, MUC/bookmarks, disco, invites, images, Keychain naming,
                                  #   Spacebar discovery/sign-in/message/member parsing and a mock-instance session test
cd app && npm test                # OMEMO marks and header wording, markdown, inbox, timestamps, both reducers, reactions/deletion/attachments/cached history, Spacebar search/emoji/overwrites, address parsing, join problems, Spacebar grouping/mentions,
                                  #   Spacebar permissions (hidden channels, read-only channels, owner/admin/timeout), roles, member grouping and presence,
                                  #   reactions, friends tabs, name#tag and invite parsing, permission bits, typing, failed images
cd backend && ARKTA_MOCK_PORTS=ports.txt cargo test --release serve_mock -- --ignored   # serves a mock Spacebar instance for 20 minutes, to try the app itself
cd backend && cargo test --release live_discovery -- --ignored   # real network, no account: spacebar.chat discovery + gateway hello
./scripts/smoke-backend.sh        # NDJSON contract + error paths, no credentials or network login
```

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
  src/spacebar/voice.rs      Spacebar's voice channels and calls in direct messages
  src/session/calls.rs       XMPP calls (Jingle, XEP-0353)
  src/voice/                 what both share: devices, codec, echo and noise removal, peer connection
  src/spacebar/mod.rs        Spacebar session: sign-in, two-step, token, reconnects
  src/main.rs                stdio loop
app/                         official Lynxtron scaffold (npm create @lynx-js/lynxtron)
  src/main/desktop/main.ts   host: window chrome, backend supervisor, relay, file picker, appearance, settings file
  src/app/                   ReactLynx UI
    model.ts                 reducer and derived views (rows, timeline grouping)
    sbmodel.ts               Spacebar reducer and derived views
    App.tsx, Login.tsx, Sidebar.tsx, Conversation.tsx, Overlays.tsx, Settings.tsx
    Spacebar.tsx             Spacebar screens: rail, channel list, messages, sign-in form
    raildrag.tsx, railorder.ts  dragging servers on the server bar: the gesture, and where things go
    calls.tsx, SbVoice.tsx   calls: ringing, the call bar, the call's sheet
    steady.tsx               draws a part again only when it changed (see Memory)
    ui.tsx                   components, palettes (Arkta, M3), motion helpers
    art.ts, icons.ts         sign-in illustration and icon set (inline SVG)
    preview.ts               dev-only fixture data for ARKTA_UI_PREVIEW
docs/ARCHITECTURE.md         design and IPC contract
docs/KNOWN_ISSUES.md         verification status, limitations, next milestones
docs/LIVE_TEST_CHECKLIST.md  step-by-step checks for the features not yet tried on real servers
run.sh                       one-command launcher
```

## Making a release

```bash
scripts/package-mac.sh                      # app/dist/Arkta-<version>-mac-arm64.dmg (ad-hoc signed)
scripts/package-win.sh                      # Windows: installer and portable .exe (cargo-zigbuild and Zig)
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
