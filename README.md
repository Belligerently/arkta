<p align="center"><img src="brand/arkta.svg" width="112" alt="Arkta logo: a faceted blue mountain"></p>

# Arkta

A chat app for **XMPP**, **Spacebar** (the open-source, Discord-compatible chat server) and
**Harmony**, on macOS and Android. The interface is drawn by [Lynx](https://lynxjs.org); everything else is
a Rust program beside it. No Electron, no web view.

**Arkta is an experimental alpha.** Things break, and much of it hasn't been tried on real
servers yet: see [what is tested](docs/KNOWN_ISSUES.md) and the [terms](TERMS.md).

![A room, light](docs/screenshots/room-light.png)

| | |
|---|---|
| ![Direct chat, dark](docs/screenshots/chat-dark.png) | ![Spacebar server](docs/screenshots/spacebar-dark.png) |

*Made-up sample data, not a live server.*

## What it does

- **XMPP:** one-to-one chats and rooms, OMEMO encryption, files, reactions, replies, edits,
  history, invites, room moderation.
- **Spacebar:** servers, folders, channels, threads and direct messages; markdown, embeds,
  files, GIFs, emoji and polls; an inbox, search, profiles, friends, statuses; roles, bans and
  other server management; account settings.
- **Both:** signed in to both at once, two looks (Arkta and Material 3 Expressive), light and
  dark, notifications, voice calls (one-to-one on XMPP and Spacebar, and Spacebar's voice
  channels); no video.

The full list is in [docs/FEATURES.md](docs/FEATURES.md).

## Is it private?

- **XMPP one-to-one chats** are end-to-end encrypted with OMEMO when the other person's app
  supports it. This hasn't been checked against another app yet. Rooms, files and reactions
  are **not** end-to-end encrypted.
- **Spacebar has no end-to-end encryption.** The instance can read every message.
- **Calls:** XMPP calls are encrypted from device to device; the servers that connect you pass
  the keys along, and you and the other person can see each other's IP address. Spacebar calls
  are encrypted only on the way to the instance.
- Every connection uses TLS with certificate checks. Passwords (XMPP) and
  sign-in tokens (Spacebar) are saved only if you choose to stay signed in, in the macOS
  Keychain or Android Keystore. What Arkta keeps of your chats on
  your device is encrypted.

## Install

Get it from the [Releases page](https://github.com/Belligerently/arkta/releases). Each release
lists checksums in `SHA256SUMS.txt`.

- **macOS (Apple silicon):** drag Arkta to Applications. The first launch is blocked, because
  Arkta has no Apple Developer ID: choose **Open Anyway** in System Settings › Privacy & Security.
- **Android 8+ (arm64):** open the APK and allow the install. Arkta then finds its own updates.
  Signing certificate, SHA-256:
  `584f492e96d35f2f9070a9410b243550fc46369b6f9ef70c77e4bcf35c821938`
- **Windows** is being prepared. **Linux** has to wait until Lynxtron
  [can open windows there](https://github.com/lynx-family/lynxtron/issues/436).

## Build it

You need Node.js 22.18+, stable Rust and `protoc` (`brew install protobuf`).

```bash
./run.sh
```

More in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) (tests, layout, releases),
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/ANDROID.md](docs/ANDROID.md).

## Licence

[GPL-3.0-or-later](LICENSE), with no warranty. OMEMO uses Signal's libsignal, which is
AGPL-3.0, so its terms also apply to the combined program. The **name and logo** aren't under
the GPL: a modified version needs its own ([brand/LICENSE.md](brand/LICENSE.md)). Libraries and
their licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
