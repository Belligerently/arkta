# Manual interoperability test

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

## Spacebar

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
