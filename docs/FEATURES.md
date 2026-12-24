# What Arkta does

The full list, with limits. What has and hasn't been tried on real servers is in
[KNOWN_ISSUES.md](KNOWN_ISSUES.md).

## New in 0.5.0

- **Server order and folders:** drag servers on the server bar itself (with a finger, hold one
  until it lifts; new in 0.5.3), into and out of open folders too. Hold one over another
  until it is ringed and let go, and they are a folder; over a closed folder, it goes in. Or
  arrange them in a list and group them in coloured folders. Saved on the instance, so your other devices follow. Hold a
  server or folder on the bar and let go, or open the server menu, then *Arrange servers*.
- **Custom status:** an emoji, some words, and when it clears (30 minutes to never).
- **Kept on this device:** your servers, the newest messages of channels you opened, and
  pictures are kept encrypted, so Arkta opens with them at once, even offline, and then
  updates. Only for accounts that stay signed in; at most 200 MB per account, and what you
  haven't seen for 30 days goes. Settings shows the size, clears it, or turns it off.
- **Account settings:** username, tag, email, password, two-factor authentication with backup
  codes, a list of your security keys (adding one needs a browser), and disabling or deleting
  the account.
- **Several Spacebar accounts:** stay signed in to up to ten and switch; one is connected at a time.
- **Terms** you accept once ([TERMS.md](../TERMS.md)), and a search field in Settings.

## Spacebar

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
- **People:** author names in their highest role colour (nicknames first), with the
  role's gradient and a soft glow when it has more than one colour, and its icon beside
  the name; a crown on the server's owner; a member
  sidebar grouped the way Discord-style clients do it (highest hoisted role, Online,
  Offline), with collapsible sections, a status ring around each picture (green online,
  amber idle, red do not disturb, none and dimmed when offline) and custom statuses.
  Arkta groups the list itself from live presence updates (Spacebar's own grouping
  makes groups for every role and leaves role headings with nobody under them), loads
  300 members at a time and fetches more as you scroll. The member count is the one the
  instance counted when the list loaded, and joins and leaves are followed from there; a
  **+** after the online count means more people online are still to load. Arkta tells the instance it is
  online when it connects, so other people see you online;
  click a name or avatar for a profile card (badges, banner, bio, pronouns, member-since
  dates, roles) with a *Message* button that opens a DM.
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
- **Roles:** with Manage Roles, *Server settings → Roles* creates, renames, recolours
  (one colour, a gradient of two, or three), hoists and deletes roles and toggles 14 common permissions; you can't edit roles at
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
  across reconnects).
- **Server menu:** *Invite people* (an invite code to copy, if you may create
  invites), *Server settings* (name and description, editable with Manage Server; owner,
  your roles, the role list) and *Leave server* (with a confirmation; not offered to the
  owner).
- **Voice channels:** see who is in each one, tap to join, mute, deafen, see who is
  speaking, choose the microphone and speakers (on Android: loudspeaker, earpiece,
  headphones or Bluetooth), and leave. Echo and background noise are removed. If the
  connection or the voice server drops, Arkta joins again by itself. On Android a call goes
  on while another app is in front, with a notification to go back or leave.
  Calls are encrypted on the way to the instance, **not end to end**: whoever runs it
  could listen in. The microphone is only open while you are in a call and not muted, and
  nothing is recorded.
- **Calls in direct messages:** the phone button in a direct message or group rings the
  others and joins its call. Someone who calls you rings, with Answer and Decline (on Android
  also from a notification while Arkta is in the background). Only people running Arkta
  hear it ring: other Spacebar clients don't ring yet, and can't be told that you declined.
- **In a call:** turn each person louder or softer (0 to 200 %, remembered), and in
  Settings › Calls choose the microphone and speakers and switch noise suppression and the
  call sounds (ringing, someone joining or leaving) on or off.
- Not yet: video, screen sharing, muting or moving others in a voice channel, stickers, setting up two-step sign-in, changing your password
  or email, writing forum posts, server folders, and bots' slash commands.

## XMPP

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
- **Calls (Jingle, XEP-0353):**
  - The phone button in a one-to-one chat calls that person on every device they are
    signed in on; answering on one stops the others. Calls you missed show in the chat.
  - Only contacts ring. A call from anyone else is listed as missed, without a sound.
  - The sound goes straight from device to device when it can, else through your server's
    relay (TURN, if it offers one). It is encrypted from device to device. The keys go
    through both XMPP servers and aren't checked against OMEMO, so a dishonest server
    could get in between. The other person can see your IP address.
  - A video call can be answered; only its sound is taken.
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
