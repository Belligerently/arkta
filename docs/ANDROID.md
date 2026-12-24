# Arkta on Android

Status: **prototype, not verified against a live server on a phone.** See "What is
verified" at the end.

## Shape

The same three layers as the desktop app, with a Kotlin host in place of Node.js:

```
LynxView (the same ReactLynx bundle as desktop: app/dist/desktop/main.lynx.bundle)
   │  NativeModules.bridge.call(name, params, cb)      ▲ sendGlobalEvent('xmpp:event', [json])
   ▼                                                    │
Kotlin host (android/): validates bridge calls, file pickers, notifications,
   │  secrets encrypted with the Android Keystore, settings files
   │  NDJSON over stdin/stdout (no FFI, no JNI to Rust)
   ▼
xmpp-core (the same Rust backend, built for aarch64-linux-android), its own process
```

- **No FFI.** The backend is packaged as `lib/arm64-v8a/libxmppcore.so` only so Android
  extracts it to the app's native library folder, the one place an app may run its own
  executable from. The host starts it as a separate process with no arguments, exactly
  as the desktop host does, and speaks the same NDJSON contract (`backend/src/ipc.rs`).
- **All protocol logic stays in Rust.** The host adds nothing to XMPP or Spacebar.
- **The UI is the desktop bundle.** It detects a phone with `SystemInfo.platform` and a
  narrow screen (`width < 640`) and switches to a one-screen-at-a-time layout.

## Phone layout (app/src/app)

- XMPP: the list (rooms and people) fills the screen; opening one shows the chat with
  a back button; the details panel opens over the chat with its own back button.
- Spacebar: the server rail and channel list; tapping a server shows its channels
  (it doesn't jump into the last channel); a channel opens full screen; the member
  list opens over it. Friends open from the direct-messages list.
- The system back button/gesture closes whatever is on top (confirmation, settings,
  sheet, menu, details, then the chat). At the lists it leaves the app. The UI tells
  the host whether it can go back (`app:backState`); the host sends `app:back`.
- Message tools (react, reply, edit, delete…) open with a **long press** and close on
  a tap anywhere in the conversation. XMPP's tools sit above the bubble on a phone.
- Enter on the on-screen keyboard adds a line; the send button sends.
- Settings is a list of pages, then one page with a back button.
- The encryption notice stays in every chat header, shortened to "No E2EE".
- Sheets, cards and pickers shrink to the screen (`max-width`).
- Design preview flag `phone` draws all of this at 392 px inside the desktop window
  (`list` starts on the lists, `details` opens the details panel), so the layout can
  be checked without an emulator.

## Security on Android

- **Passwords and Spacebar sign-in tokens** are saved only when the user ticks the
  box and the server has accepted them, as on desktop. The backend can't reach the
  Android Keystore (it's a separate process with no Java VM), so:
  - the backend keeps saved secrets in memory and reports each change to the host in
    a `host_secret` event (`set` / `delete`); the host never forwards that event to
    the UI and never logs it;
  - the host encrypts each secret with AES-256-GCM using a non-exportable key in the
    Android Keystore and keeps only the ciphertext, in app-private storage;
  - at start the host hands the decrypted secrets to the backend in one
    `host_secrets` command on stdin. The UI can't send `host_secrets` (it isn't in the
    host's allow-list).
  - A secret's `Debug` output is `Secret(<hidden>)` (`backend/src/ipc.rs`).
- **Backups are off** (`allowBackup=false`, no data extraction), so nothing in the
  app's storage leaves the phone through Android backup.
- **TLS is always verified.** The desktop backend asks the OS verifier, which needs a
  Java VM on Android. On Android the backend instead trusts the system CA store that
  Android uses for apps (`/apex/com.android.conscrypt/cacerts` on Android 14+ and
  `/system/etc/security/cacerts`), for XMPP (`SSL_CERT_DIR` for `rustls-native-certs`),
  Spacebar's API and gateway, and media and uploads (`backend/src/tls.rs`). CAs a user
  installed themselves are not trusted, which matches Android's default for apps.
  `usesCleartextTraffic=false`.
- Saved XMPP history (when kept) is written to the app's private files folder
  (`ARKTA_DATA_DIR`), readable only by Arkta, not encrypted.
- No WebView anywhere. Pictures are decoded by Lynx's image service from data the
  backend fetched.

## Not done on Android

- **Background delivery.** There is no push service (XMPP XEP-0357 needs a push app
  server; Spacebar has none). Messages arrive only while Android keeps Arkta running;
  it may stop a backgrounded app at any time.
- **arm64 only** (every current phone and the Apple-silicon emulator). No x86_64 build.
- **iOS**: iOS doesn't let an app start another program, so the backend design used
  here can't work there without FFI.
- Taking photos, sharing into Arkta from other apps, and app shortcuts.

## Build and run

Needs JDK 17, the Android SDK (platform 36, build-tools), NDK 29 and Gradle 8.13.
The scripts default to the toolchain already on this Mac; override with
`ANDROID_TOOLS` (or `JAVA_HOME_ANDROID`, `ANDROID_HOME`, `GRADLE`, `NDK`).

```
scripts/build-android.sh            # UI bundle + backend (aarch64-linux-android) + debug APK
scripts/android-run.sh              # install, launch, screenshot (boots a headless emulator if none)
scripts/android-run.sh "sb,dark" sb # the same with a design preview (debug builds only)
```

The APK is `android/app/build/outputs/apk/debug/app-debug.apk` (about 18 MB).
On-device unit tests (Keystore round trip, input checks; dummy values only):
`./gradlew connectedDebugAndroidTest` in `android/`.

## What is verified (2026-12-18, emulator: API 36, arm64, Pixel 6 profile)

Seen working:
- The APK builds and installs; the sign-in page renders with Lynx 4.3.0 from the same
  bundle as desktop; no JS errors in logcat.
- The backend runs as its own process (`libxmppcore.so`, a child of the app) and its
  `ready` event reaches the UI. Killed from the shell, it restarts within about a second
  and the UI says so; the notice now clears once it's back.
- Design previews `chat` and `sb` render on the device: bubbles, quote replies, avatars,
  images, embeds, polls; the Spacebar channel lands on the newest message.
- Back: from a chat to the list, then out of the app (the processes stay alive).
- The message box stays above the keyboard. Landscape sign-in scrolls.
- Dark mode follows the system while running; status and navigation bars take the
  colour of the screen behind them.
- On-device tests: Keystore encrypt/decrypt with only ciphertext on disk, the input
  checks, and the bridge's JSON conversion (3 tests pass).
- Logcat shows bridge method names only, never payloads.

Voice (`CallAudio.kt`, `CallService.kt`): only an app may use the microphone and speakers,
so the backend borrows them over a local socket (a random name; the other end must be
Arkta's own user id), one connection for each device. `CallService` is the foreground
service Android requires for a call to go on in the background. Checked on the emulator
against the mock server: the microphone question and refusing it, joining, recording and
playing at the right speed in the background, leaving from the notification, and swiping
Arkta away. `Ringer.kt` plays the phone's own ringtone (or vibrates, as the phone is set) for an
incoming call, and `Notifier.kt` shows it with Answer and Decline when Arkta isn't in front;
both were checked the same way. The emulator has no sound hardware, so nothing was actually heard.

Not verified:
- **Any real sign-in or message**, on either platform, from Android. Nothing has been
  sent to a live server from the phone build.
- **Certificate checking on the device.** The Android trust-store code compiles and
  loads, but no connection to a server with a good or a bad certificate has been made
  from the emulator yet.
- Saving and reusing a password or token across restarts (`host_secret` from a live
  backend), notifications and tapping one, the notification permission prompt, the
  three file pickers, copy text, opening links, a release (signed) build, a real phone.
