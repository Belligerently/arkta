# Live test checklist

Everything below is built and covered by unit tests and the design preview, but **none of
it has been checked against a real server or a second client**. Work through it with your
own accounts. Tick an item only when you've seen it work; note anything that doesn't.

You need:

- **XMPP:** your account, plus a second account on another client (Conversations, Gajim,
  Dino or Monal) to receive from and send to. A room you can moderate helps.
- **Spacebar:** your spacebar.chat account, plus a second account or a friend in a server
  you own or moderate.

After each backend rebuild macOS asks for Keychain access once: choose **Always Allow**.

## New in 0.6.4

- [ ] Spacebar Official: INFO, announcements and readme.txt show their icon.
- [ ] Signed in to both Spacebar and Harmony: the button under the servers goes to the other one
      without a password, and back. Same from the profile menu.
- [ ] Harmony's Settings › Account lists only Harmony accounts, and Spacebar's only Spacebar ones.

## New in 0.6.3

- [ ] **Discover** (compass under your servers): spacebar.chat's public servers are listed, search
      narrows them, Join adds one and opens it, and one you're in says Open.
- [ ] **Harmony:** sign in with a Harmony account (its own tab on the sign-in page); servers, messages
      and sending work.
- [ ] **#bridge** in Spacebar Official: GIFs and stickers show their pictures.
- [ ] Channel icons that were missing (announcements, readme.txt, the INFO category) show.
- [ ] A server with an unread channel has a mark on it and on the channel, and reading it clears both.
- [ ] `:fire:` typed in a message sends the emoji, on Spacebar and XMPP; suggestions show after `:th`.
- [ ] XMPP: `*bold*`, `_italic_`, a quote and a code block look the same in another client.
- [ ] Settings › Plugins: a theme changes the whole app and is still there after a restart (Mac too).

## Both platforms

- [ ] **Multi-line composer.** Enter sends. Shift+Enter starts a new line (the box grows
      to 6 lines, then scrolls). Pasting text with several lines keeps the line breaks.
      Sending doesn't leave a stray empty line, and Enter in an empty box sends nothing.
- [ ] A sent multi-line message shows its line breaks on the other client.

## XMPP

Files and images (XEP-0363, XEP-0066)

- [ ] Attach a picture in a DM: it uploads, the other client shows it as an image.
- [ ] Attach a non-image file (a PDF): the other client gets a link it can open.
- [ ] A file over your server's limit is refused with a clear message, nothing half-sent.
- [ ] A picture sent from the sender's or your own server (or a room's upload service)
      shows inline by itself.
- [ ] A picture from any other site shows "Load from <site>" first, and loads only when
      you click it.

Reactions (XEP-0444)

- [ ] React to a DM message; the other client shows the reaction. Remove it; it goes.
- [ ] A reaction from the other client appears under your message.
- [ ] Same in a room (rooms identify messages by the room's own id).

Delete for everyone (XEP-0424)

- [ ] Delete one of your messages after confirming; it's replaced by "Message deleted"
      here, and the other client hides it (clients without support show a fallback line).
- [ ] The other client deleting their message removes it here too.

Saved history

- [ ] With Settings → Appearance → "XMPP history on this Mac" set to Keep, quit and
      reopen: recent conversations are there before the server's archive loads, with no
      duplicates once it does.
- [ ] Set it to "Don't keep": new messages stop being saved (what was saved stays until
      you delete it).
- [ ] "Delete saved history" removes it (check that
      `~/Library/Application Support/Arkta/history` is gone or empty), and after a restart
      only the server's archive shows.

Rooms

- [ ] A private message from a room occupant opens as its own conversation, and your
      reply reaches them privately.
- [ ] Invite a contact to a room; their client shows the invitation.
- [ ] As a moderator, in the room's member list: Mute, Let speak and Remove an occupant
      (Remove asks first). As an admin or owner: Ban (only offered when the occupant's real
      address is visible to you).
- [ ] Change the room's topic; everyone sees it.

Search

- [ ] The magnifier in a conversation's header searches the messages loaded there (text and
      file names), counts matches, and the arrows jump between them.

## Spacebar

- [ ] **Custom emoji reactions:** hover a message, open the reaction picker, choose **+**,
      pick one of the server's own emoji. It shows as an image, and the other account sees
      it. Unicode emoji from the other tabs work too.
- [ ] A message made only of custom emoji shows them large; an animated one moves.
- [ ] **Search:** the magnifier in a server channel's header. Results come from all the
      channels you can read, "Only #channel" narrows them, Older/Newer pages through more
      than 25, and choosing a result opens its channel scrolled to the message.
- [ ] **Channel permissions:** channel settings (gear) → Permissions. Deny Send messages
      for @everyone in a test channel and save; the second account can no longer send
      there. Set it back to inherit (or Remove) and it can again. Add a role and allow it.
- [ ] **Archive a thread:** in a thread you started (or with Manage Threads), the archive
      button in the header archives it; press again to unarchive.
- [ ] **Ban with message deletion:** from a profile, Ban → "Last day" removes their
      messages from the past day.
- [ ] **Delete a server** you own (make a throwaway one first): Server settings → Delete
      server, type its name, confirm. It disappears for you and for members.

### 0.4.0

- [ ] **Mute** a channel for 15 minutes: its row dims and stops showing unread; a message naming
      you still shows a number. Another client shows the same mute. Mute a DM: silent here only.
- [ ] **Profile:** change picture, bio, pronouns and colour; another account sees them. Change
      your username with a wrong password (refused), then the right one.
- [ ] **Files:** pick three (one a picture), remove one, mark one as a spoiler, send with text.
- [ ] **GIF, poll, emoji:** each arrives on another client; `:name:` becomes the server's emoji.
- [ ] **Search** by person and by date; **Who reacted** lists the right people.
- [ ] **Server you run:** time someone out and end it, unban, revoke an invite, add, rename and
      delete an emoji, change the icon, set slow mode.
- [ ] **Signed-in devices:** sign another client out; this one stays signed in.

If something fails, the app's log is the quickest clue: run the app from a terminal with
`npm start` in `app/` and copy the lines around the error. Logs never contain passwords or
tokens.

### 0.5.0

- [ ] First start after updating: the terms show once, and not again.
- [ ] Close and reopen Arkta: servers and the last channel's messages show at once, then update. Try it in flight mode, too.
- [ ] Settings › Spacebar on this device: the size shows; *Clear* and *Don't keep* empty it.
- [ ] Drag a server to another place, put two in a folder, name and colour it. Another client shows the same after reconnecting.
- [ ] Set a custom status with an emoji that clears in 30 minutes; someone else sees it, and it goes.
- [ ] Settings › Account shows your username, tag and email. Change something harmless (the tag) and back.
- [ ] Turn on two-factor authentication, save the backup codes, sign out and in with a code, turn it off.
- [ ] Add a second account, switch both ways, remove it.
- [ ] Inbox › Mentions lists recent mentions; *Mark all read* stays read on another client.
- [ ] Privacy & security › Spacebar link previews › *Server only*: pictures of other sites show as links.
- [ ] XMPP: tap the lock in a chat, turn encryption off and on, distrust and trust a device (another client confirms).

### 0.6.2: openings, holding, pins
- [ ] Phone: opening a chat, Friends, the Inbox, Settings and any menu: nothing shows in place for a moment before it moves.
- [ ] Phone: holding a message, channel, server or folder marks it, and the menu names it.
- [ ] Pinned messages open from the pin at the top of a chat and from a channel's hold menu.
- [ ] Custom status: the emoji panel opens and closes smoothly.

### 0.6.1: pages and their strips
- [ ] Phone: leaving Friends, a thread or the Inbox, the colour behind the clock and the home bar moves with the page.
- [ ] Phone: the Friends tabs show whole words, and the highlight stays inside the row.

### 0.6.0: roles, badges, counts
- [ ] Member count and online count match another client; someone joining or leaving changes them.
- [ ] Server settings › Roles: a gradient set here shows on another client, and the other way round. Members per role are right.
- [ ] The owner has a crown in the member list, on their profile and in Server settings; badges show on profiles.
- [ ] Phone: holding anywhere on a message's row opens its menu; Back closes it and stays in the chat. The same on XMPP.
- [ ] Signing out asks first. Settings › Motion can be changed without Settings flickering.
- [ ] Phone, two updates in a row from Settings › About: Android doesn't ask by itself (Play Protect may), and a notification says it is updated.

### 0.5.4: folders by holding, menus and Settings
- [ ] Hold a server over another one until the ring shows, let go: a folder of both, on other clients too. Over a closed folder: it goes in. Only passing over still reorders.
- [ ] The strip behind the phone's home bar has the menu's colour (hold a server, a channel, a message).
- [ ] Settings: the highlight slides between choices, and ticks grow in and shrink out.
- [ ] Unread dots are on channels only, not on categories.

### 0.5.3: dragging servers
- [ ] Drag a server up and down the server bar, into an open folder and out again, and a
      folder past a server. Another client shows the same order; it is kept after a restart.
- [ ] Hold a server and let go without moving: its menu opens. A tap or click still opens it.
- [ ] With more servers than fit, hold one at the end of the bar: the bar scrolls.

### 0.5.3: calls

- [ ] Spacebar voice channel with a second person: you hear each other, both for more than five minutes.
- [ ] Direct message: call someone who also runs Arkta. It rings there; Answer connects, Decline stops it.
- [ ] XMPP: call a contact, once on the same Wi-Fi and once with one phone on mobile data. Then with Conversations or Dino on the other end, both ways.
- [ ] Turn someone down to 50 % and up to 150 %; it stays that way in the next call.
- [ ] No echo on loudspeaker; the earpiece and a Bluetooth headset work (Android).
- [ ] Android: with Arkta in the background, a call rings and its notification answers and declines.
- [ ] Mac: macOS asks for the microphone at the first call; refusing it says so, and you still hear the others.

## Android (a phone or the emulator; build with `scripts/build-android.sh`)

Sign-in and storage
- [ ] Arkta opens on the sign-in page; the backend status shows it's ready.
- [ ] Sign in to XMPP with "Remember password" ticked. Force-stop Arkta, reopen: it signs
      in by itself. Untick/sign out: reopening asks for the password again.
- [ ] Same for Spacebar ("Stay signed in"): the token is reused after a restart.
- [ ] `adb logcat` shows no password, token or message text from Arkta at any point.
- [ ] A server with a bad or self-signed certificate is refused (the same error as on
      desktop), and a normal server connects (the Android system certificates are used).

Phone layout
- [ ] XMPP: list → chat (back button and the back gesture return to the list) →
      details (back closes it). Opening another chat starts without details.
- [ ] Spacebar: tapping a server shows its channels; a channel opens full screen; the
      member list opens over it; Friends opens from the direct messages list.
- [ ] The back gesture closes, in order: a confirmation, Settings, a sheet, a menu,
      the details/members panel, the chat. At the lists it leaves the app.
- [ ] The message box stays above the keyboard while typing; Enter adds a line; the
      send button sends.
- [ ] Long-press a message: its tools appear (above the bubble on XMPP); a tap
      elsewhere hides them; each tool works (react, reply, edit, delete).
- [ ] Light/dark follows the phone's setting on Auto; the status and navigation bars
      match the screen behind them.
- [ ] Attach a file and a picture (both platforms) and change your profile picture:
      the system picker opens, and the file arrives on another client.

Background
- [ ] With Arkta in the background, a direct message or mention shows a notification
      (after allowing notifications); tapping it opens that conversation.
- [ ] Note how long Arkta keeps receiving in the background before Android stops it
      (there is no push service yet).
