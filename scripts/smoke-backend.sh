#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 The Arkta contributors
# Exercises the backend's NDJSON contract and error paths without a UI.
# No credentials are used; the connect attempt targets an unresolvable domain.
set -euo pipefail
BIN="$(cd "$(dirname "$0")/.." && pwd)/backend/target/release/xmpp-core"
{
  echo '{"type":"ping"}'
  echo '{"type":"get_contacts"}'
  echo '{"type":"send_message","to":"bob@example.org","body":"hi","client_id":"c1"}'
  echo '{"type":"join_room","room":"lounge@conference.example.org","nick":"me","password":"room-secret"}'
  echo '{"type":"send_room_message","room":"lounge@conference.example.org","body":"hi","client_id":"c2"}'
  echo '{"type":"get_avatar","jid":"bob@example.org"}'
  echo '{"type":"join_room","room":"lounge@conference.example.org"}'
  echo '{"type":"resolve_address","jid":"lounge@conference.example.org","request_id":"r1"}'
  echo '{"type":"discover_rooms"}'
  echo '{"type":"connect","jid":"no-at-sign","password":"x"}'
  echo '{"type":"connect","jid":"a@b"'
  # Keychain paths, for made-up addresses only: nothing is saved for them,
  # and a password is saved only after a server accepts it, which never
  # happens here.
  echo '{"type":"connect","jid":"smoke@arkta.example","use_saved_password":true}'
  echo '{"type":"forget_password","jid":"smoke@arkta.example"}'
  echo '{"type":"connect","jid":"alice@does-not-exist.invalid","password":"not-a-real-password","remember_password":true}'
  # Spacebar paths, also without signing in anywhere: bad input, plain HTTP
  # to a remote host (refused before any request), an unresolvable instance,
  # commands with no session, and the Keychain paths for a made-up account.
  echo '{"type":"sb_send","channel_id":"1","body":"hi","client_id":"s1"}'
  echo '{"type":"sb_history","channel_id":"1"}'
  echo '{"type":"sb_connect","instance":"http://chat.example","login":"a@b.c","password":"not-a-real-password"}'
  echo '{"type":"sb_connect","instance":"spacebar.chat","login":"","password":"x"}'
  echo '{"type":"sb_connect","instance":"smoke.arkta.example","login":"smoke@arkta.example","use_saved":true}'
  echo '{"type":"sb_forget_token","instance":"smoke.arkta.example","login":"smoke@arkta.example"}'
  sleep 3
  echo '{"type":"sb_connect","instance":"does-not-exist.invalid","login":"a@b.c","password":"not-a-real-password","remember":true}'
  sleep 5
  echo '{"type":"disconnect"}'
  echo '{"type":"sb_disconnect"}'
  sleep 1
} | "$BIN"

# Closing stdin must end the process promptly (every closed window relies on
# it; a background thread holding the event channel once kept it alive).
"$BIN" < /dev/null > /dev/null &
pid=$!
for _ in $(seq 1 50); do
  kill -0 "$pid" 2>/dev/null || break
  sleep 0.1
done
if kill -0 "$pid" 2>/dev/null; then
  kill "$pid"
  echo "smoke: xmpp-core did not exit within 5 s of stdin closing" >&2
  exit 1
fi
wait "$pid"
