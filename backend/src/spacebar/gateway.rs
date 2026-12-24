// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! The Spacebar gateway: a JSON WebSocket (protocol v8 on Spacebar) that
//! delivers READY and live events. One call of [`run_once`] is one connection.

use std::io::{BufReader, Read};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use flate2::{Decompress, FlushDecompress, Status};
use futures::{SinkExt, StreamExt};
use serde::de::{DeserializeSeed, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer};
use serde_json::{Map, Value, json};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

use super::api::{self, SbError};
use super::manage::MAX_NOTE;
use super::{Ctx, Next, SbCmd};
use crate::ipc::{ConnState, Event, SbGuild};

pub enum End {
    /// We closed it (UI asked). `logout` = sign out too.
    Closed { logout: bool },
    /// The instance rejected the token.
    AuthFailed,
    /// Not worth retrying (protocol mismatch).
    Fatal(SbError),
    /// Dropped; try again.
    Retry(SbError),
}

pub(super) trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}
pub(super) type Ws = WebSocketStream<Box<dyn Io>>;

fn gw_error(host: &str, what: &str) -> SbError {
    SbError::new("sb_network", format!("Could not {what} the gateway at {host}."))
}

async fn open(ctx: &Ctx) -> Result<Ws, SbError> {
    let mut url = ctx.rest.ep.gateway.clone();
    url.query_pairs_mut().clear().append_pair("encoding", "json");
    if !ctx.plain.load(Ordering::Relaxed) {
        url.query_pairs_mut().append_pair("compress", "zlib-stream");
    }
    connect(&url).await
}

/// A WebSocket to a gateway (also the voice server's), with Arkta's TLS rules.
pub(super) async fn connect(url: &reqwest::Url) -> Result<Ws, SbError> {
    api::check_secure(url)?;
    let host = url.host_str().unwrap_or_default().to_string();
    let tls = url.scheme() == "wss";
    let port = url.port().unwrap_or(if tls { 443 } else { 80 });
    let tcp = tokio::time::timeout(Duration::from_secs(10), TcpStream::connect((host.trim_matches(|c| c == '[' || c == ']'), port)))
        .await
        .map_err(|_| SbError::new("sb_network", format!("The gateway at {host} did not answer in time.")))?
        .map_err(|_| gw_error(&host, "reach"))?;
    let io: Box<dyn Io> = if tls {
        use tokio_rustls::rustls::pki_types::ServerName;
        let cfg = crate::tls::client_config()
            .map_err(|_| SbError::new("sb_tls", "Could not set up a secure connection."))?;
        let name = ServerName::try_from(host.clone()).map_err(|_| gw_error(&host, "use"))?;
        let stream = tokio::time::timeout(
            Duration::from_secs(15),
            tokio_rustls::TlsConnector::from(Arc::new(cfg)).connect(name, tcp),
        )
        .await
        .map_err(|_| SbError::new("sb_network", format!("The gateway at {host} did not answer in time.")))?
        .map_err(|e| {
            let t = e.to_string().to_ascii_lowercase();
            if t.contains("certificate") || t.contains("cert") {
                SbError::new("sb_tls", format!("{host}'s certificate could not be verified, so Arkta did not connect."))
            } else {
                gw_error(&host, "secure the connection to")
            }
        })?;
        Box::new(stream)
    } else {
        Box::new(tcp)
    };
    let mut req = url.as_str().into_client_request().map_err(|_| gw_error(&host, "use"))?;
    req.headers_mut().insert(
        "User-Agent",
        api::USER_AGENT.parse().expect("static header value"),
    );
    let (ws, _) = tokio::time::timeout(Duration::from_secs(15), tokio_tungstenite::client_async(req, io))
        .await
        .map_err(|_| SbError::new("sb_network", format!("The gateway at {host} did not answer in time.")))?
        .map_err(|_| gw_error(&host, "open"))?;
    Ok(ws)
}

fn identify(token: &str, status: &str, activities: &[Value]) -> Message {
    let d = json!({
        "op": 2,
        "d": {
            "token": token,
            "properties": {
                "os": std::env::consts::OS,
                "browser": "Arkta",
                "device": "",
                // What Spacebar shows as this session's name in the list of devices.
                "$device": "Arkta",
                "client_version": env!("CARGO_PKG_VERSION"),
            },
            "compress": false,
            "large_threshold": 250,
            // Without a status the server keeps this session "offline" (a new one)
            // or whatever it was, so other people would see Arkta users offline.
            // Also what the user picked with sb_set_status, kept across reconnects.
            "presence": { "status": status, "since": 0, "activities": activities, "afk": false },
        }
    });
    Message::Text(d.to_string().into())
}

/// Connects and reads the hello, which carries the heartbeat interval (ms). An instance that can't
/// compress closes the connection or says nothing: it is asked again, plainly, from then on.
async fn greet(ctx: &Ctx, z: &mut Decompress) -> Result<(Ws, u64), End> {
    loop {
        let mut ws = open(ctx).await.map_err(|e| if e.code == "sb_tls" { End::Fatal(e) } else { End::Retry(e) })?;
        let host = &ctx.rest.host;
        let end = match tokio::time::timeout(Duration::from_secs(15), next_json(&mut ws, z)).await {
            Ok(Some(Ok(Msg { v, .. }))) if v["op"] == 10 => {
                return Ok((ws, v["d"]["heartbeat_interval"].as_u64().unwrap_or(41_250).clamp(5_000, 120_000)));
            }
            Ok(Some(Err(end))) => end,
            // Just dropped: that says nothing about compression.
            Ok(None) => return Err(End::Retry(SbError::new("sb_protocol", format!("The gateway at {host} didn't say hello.")))),
            _ => End::Retry(SbError::new("sb_protocol", format!("The gateway at {host} didn't say hello."))),
        };
        if ctx.plain.swap(true, Ordering::Relaxed) {
            return Err(end);
        }
    }
}

/// One gateway connection: hello, identify, then events until it ends.
/// `ready` is set once READY arrives on this connection.
pub async fn run_once(ctx: &Ctx, rx: &mut mpsc::Receiver<SbCmd>, ready: &mut bool) -> End {
    let host = ctx.rest.host.clone();
    let mut z = Decompress::new(true);
    // The synced settings load alongside: identify sends the status from them.
    let ((mut ws, interval), ()) = match tokio::join!(greet(ctx, &mut z), ctx.load_settings()) {
        (Ok(x), y) => (x, y),
        (Err(end), ()) => return end,
    };
    let Some(token) = ctx.rest.token() else {
        return End::Fatal(SbError::new("sb_auth", "Not signed in."));
    };
    if ws.send(identify(&token, &ctx.status(), &ctx.activities())).await.is_err() {
        return End::Retry(gw_error(&host, "talk to"));
    }

    let period = Duration::from_millis(interval);
    let mut beat = heartbeats(period / 2, period);
    let mut seq: Option<i64> = None;
    let mut acked = true;
    // Commands (member lists, status) asked for before READY: sent once it arrives.
    let mut held: Vec<Value> = Vec::new();

    loop {
        // (Worked out again after every heartbeat, so a sleeping computer doesn't stretch it.)
        let custom_ends = ctx.custom_ends_in().filter(|_| *ready);
        tokio::select! {
            _ = tokio::time::sleep(custom_ends.unwrap_or_default()), if custom_ends.is_some() => {
                if ws.send(Message::Text(ctx.custom_ended().to_string().into())).await.is_err() {
                    return End::Retry(gw_error(&host, "talk to"));
                }
            }
            v = ctx.voice.next_request(), if *ready => {
                if ws.send(Message::Text(v.to_string().into())).await.is_err() {
                    return End::Retry(gw_error(&host, "talk to"));
                }
            }
            _ = beat.tick() => {
                if !acked {
                    let _ = ws.close(None).await;
                    return End::Retry(SbError::new("sb_network", format!("The gateway at {host} stopped answering.")));
                }
                acked = false;
                if ws.send(Message::Text(json!({"op": 1, "d": seq}).to_string().into())).await.is_err() {
                    return End::Retry(gw_error(&host, "talk to"));
                }
            }
            msg = next_json(&mut ws, &mut z) => {
                let Msg { v, guilds } = match msg {
                    Some(Ok(v)) => v,
                    Some(Err(end)) => return end,
                    None => return End::Retry(SbError::new("sb_network", format!("Lost the connection to {host}."))),
                };
                if let Some(s) = v.get("s").and_then(Value::as_i64) {
                    seq = Some(s);
                }
                match v.get("op").and_then(Value::as_u64) {
                    Some(0) => {
                        let t = v.get("t").and_then(Value::as_str).unwrap_or("");
                        let d = v.get("d").unwrap_or(&Value::Null);
                        if t == "READY" {
                            *ready = true;
                        }
                        dispatch(ctx, t, d, guilds);
                        if t == "READY" {
                            for h in held.drain(..) {
                                if ws.send(Message::Text(h.to_string().into())).await.is_err() {
                                    return End::Retry(gw_error(&host, "talk to"));
                                }
                            }
                        }
                    }
                    Some(1) => {
                        let _ = ws.send(Message::Text(json!({"op": 1, "d": seq}).to_string().into())).await;
                    }
                    Some(7) => {
                        let _ = ws.close(None).await;
                        return End::Retry(SbError::new("sb_network", format!("{host} asked Arkta to reconnect.")));
                    }
                    Some(9) => {
                        // Invalid session: Spacebar sends this when a session is removed, not for a
                        // bad token (that is close code 4004, handled in next_json). Identify again;
                        // never treat it as a rejected token, which would delete the saved one.
                        let _ = ws.close(None).await;
                        return End::Retry(SbError::new("sb_network", "The gateway session ended."));
                    }
                    Some(11) => acked = true,
                    _ => {}
                }
            }
            cmd = rx.recv() => {
                let logout = match cmd {
                    None => false,
                    Some(c) => match ctx.handle(c) {
                        Next::Continue => continue,
                        Next::Gateway(v) => {
                            if !*ready {
                                if held.len() < 16 {
                                    held.push(v);
                                }
                            } else if ws.send(Message::Text(v.to_string().into())).await.is_err() {
                                return End::Retry(gw_error(&host, "talk to"));
                            }
                            continue;
                        }
                        Next::Wake => {
                            // Back from the background (where Android freezes the app) or on a
                            // new network: the socket may have died without a word. Heartbeat now;
                            // with no answer in WAKE_PROBE the next tick drops it and reconnects.
                            if *ready {
                                if acked {
                                    acked = false;
                                    if ws.send(Message::Text(json!({"op": 1, "d": seq}).to_string().into())).await.is_err() {
                                        return End::Retry(gw_error(&host, "talk to"));
                                    }
                                }
                                beat = heartbeats(WAKE_PROBE, period);
                            }
                            continue;
                        }
                        Next::Close { logout } => logout,
                    },
                };
                let _ = ws.close(None).await;
                return End::Closed { logout };
            }
        }
    }
}

/// How long a heartbeat sent on wake may go unanswered before the socket is dropped.
const WAKE_PROBE: Duration = Duration::from_secs(5);

/// Heartbeat ticks: the first after `first`, then every `period`. Ticks missed while the
/// process was frozen are not fired in a burst (that would drop a healthy socket).
fn heartbeats(first: Duration, period: Duration) -> tokio::time::Interval {
    let mut i = tokio::time::interval_at(tokio::time::Instant::now() + first, period);
    i.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    i
}

/// Next JSON payload, skipping pings. `Err` carries how the socket ended.
async fn next_json(ws: &mut Ws, z: &mut Decompress) -> Option<Result<Msg, End>> {
    loop {
        match ws.next().await? {
            Ok(Message::Text(t)) => match parse_frame(&t) {
                Some(v) => return Some(Ok(v)),
                None => continue,
            },
            Ok(Message::Binary(b)) => match read_packed(z, &b) {
                Ok(Some(v)) => return Some(Ok(v)),
                Ok(None) => continue,
                // What follows can't be read any more: start over.
                Err(_) => return Some(Err(End::Retry(SbError::new("sb_network", "The gateway sent something Arkta can't read.")))),
            },
            Ok(Message::Close(frame)) => {
                let code = frame.map(|f| f.code).unwrap_or(CloseCode::Normal);
                return Some(Err(match u16::from(code) {
                    4004 => End::AuthFailed,
                    4002 | 4012 => End::Fatal(SbError::new(
                        "sb_protocol",
                        "The instance's gateway doesn't speak the protocol version Arkta uses.",
                    )),
                    n => End::Retry(SbError::new("sb_network", format!("The gateway closed the connection ({n})."))),
                }));
            }
            Ok(_) => continue,
            Err(_) => return None,
        }
    }
}

/// What a gateway does to one message (for the mock instance).
#[cfg(test)]
pub(super) fn pack(z: &mut flate2::Compress, data: &[u8]) -> Vec<u8> {
    let (start, mut out) = (z.total_in(), Vec::with_capacity(data.len() / 2 + 128));
    loop {
        let room = out.capacity() - out.len();
        let done = (z.total_in() - start) as usize;
        z.compress_vec(&data[done..], &mut out, flate2::FlushCompress::Sync).unwrap();
        if (z.total_in() - start) as usize == data.len() && out.len() < out.capacity() {
            return out;
        }
        out.reserve(room.max(1024) * 2);
    }
}

/// The most one message may unpack to.
const MAX_UNPACKED: usize = 512 << 20;

/// Unpacks one message of the connection's compressed stream piece by piece, so that not even READY
/// (tens of MB on a big account) is ever in memory whole.
struct Unpack<'a> {
    z: &'a mut Decompress,
    rest: &'a [u8],
    left: usize,
}

impl Read for Unpack<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let bad = |what: &str| std::io::Error::new(std::io::ErrorKind::InvalidData, what.to_string());
        loop {
            let (was_in, was_out) = (self.z.total_in(), self.z.total_out());
            let status = self.z.decompress(self.rest, buf, FlushDecompress::Sync).map_err(|_| bad("damaged"))?;
            let taken = (self.z.total_in() - was_in) as usize;
            let made = (self.z.total_out() - was_out) as usize;
            self.rest = &self.rest[taken..];
            if made > 0 {
                self.left = self.left.checked_sub(made).ok_or_else(|| bad("too large"))?;
                return Ok(made);
            }
            if self.rest.is_empty() {
                return Ok(0);
            }
            if taken == 0 || matches!(status, Status::StreamEnd) {
                return Err(bad("ended"));
            }
        }
    }
}

/// One gateway message: `{op, s, t, d}`, with READY's servers taken out of `d`.
#[derive(Debug, PartialEq)]
struct Msg {
    v: Value,
    guilds: Vec<ReadyGuild>,
}

/// A server in READY, already in the form Arkta keeps.
#[derive(Debug, PartialEq)]
struct ReadyGuild {
    id: Option<String>,
    /// None: unavailable right now.
    guild: Option<SbGuild>,
    presences: Vec<Value>,
}

impl From<Value> for ReadyGuild {
    fn from(mut v: Value) -> Self {
        let presences = match v.get_mut("presences").map(Value::take) {
            Some(Value::Array(p)) => p,
            _ => Vec::new(),
        };
        ReadyGuild { id: v.get("id").and_then(Value::as_str).map(String::from), guild: api::guild_from(&v), presences }
    }
}

/// One compressed message. `Ok(None)`: not something Arkta understands. `Err`: the stream is broken.
fn read_packed(z: &mut Decompress, packed: &[u8]) -> std::io::Result<Option<Msg>> {
    let size = if packed.len() < 2048 { 4096 } else { 64 << 10 };
    let mut from = BufReader::with_capacity(size, Unpack { z, rest: packed, left: MAX_UNPACKED });
    let v = serde_json::Deserializer::from_reader(&mut from).deserialize_map(MsgVisitor).ok();
    // The next message continues the same stream, so this one has to be used up either way.
    std::io::copy(&mut from, &mut std::io::sink())?;
    Ok(v)
}

fn parse_frame(text: &str) -> Option<Msg> {
    serde_json::Deserializer::from_str(text).deserialize_map(MsgVisitor).ok()
}

/// Reads a message in one go. READY is by far the largest (every server with its members, emojis,
/// read states, settings…): what `dispatch` doesn't read is skipped, and each server is turned into
/// what Arkta keeps before the next is read.
struct MsgVisitor;

impl<'de> Visitor<'de> for MsgVisitor {
    type Value = Msg;

    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("a gateway message")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Msg, A::Error> {
        let mut out = Map::new();
        for k in ["op", "s", "t", "d"] {
            out.insert(k.into(), Value::Null);
        }
        let mut guilds = Vec::new();
        while let Some(k) = map.next_key::<String>()? {
            let v = match k.as_str() {
                "op" | "s" | "t" => map.next_value()?,
                // (Spacebar sends `t` first. In the other order READY is read whole, below.)
                "d" if out["t"] == "READY" => map.next_value_seed(Ready(&mut guilds))?,
                "d" => map.next_value()?,
                _ => {
                    map.next_value::<IgnoredAny>()?;
                    continue;
                }
            };
            out.insert(k, v);
        }
        if out["t"] == "READY"
            && let Some(Value::Array(all)) = out.get_mut("d").and_then(Value::as_object_mut).and_then(|d| d.remove("guilds"))
        {
            guilds = all.into_iter().map(ReadyGuild::from).collect();
        }
        Ok(Msg { v: Value::Object(out), guilds })
    }
}

/// What `dispatch` reads of READY, besides the servers.
const READY_KEYS: [&str; 8] = ["user", "read_state", "merged_members", "private_channels", "relationships", "presences", "user_guild_settings", "session_id"];

/// READY's `d`.
struct Ready<'a>(&'a mut Vec<ReadyGuild>);

impl<'de> DeserializeSeed<'de> for Ready<'_> {
    type Value = Value;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Value, D::Error> {
        d.deserialize_map(self)
    }
}

impl<'de> Visitor<'de> for Ready<'_> {
    type Value = Value;

    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("READY")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Value, A::Error> {
        let mut out = Map::new();
        while let Some(k) = map.next_key::<String>()? {
            if k == "guilds" {
                map.next_value_seed(Guilds(self.0))?;
            } else if READY_KEYS.contains(&k.as_str()) {
                out.insert(k, map.next_value()?);
            } else {
                map.next_value::<IgnoredAny>()?;
            }
        }
        Ok(Value::Object(out))
    }
}

/// READY's list of servers.
struct Guilds<'a>(&'a mut Vec<ReadyGuild>);

impl<'de> DeserializeSeed<'de> for Guilds<'_> {
    type Value = ();
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
        d.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for Guilds<'_> {
    type Value = ();

    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("a list of servers")
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
        while let Some(g) = seq.next_element::<GuildLite>()? {
            self.0.push(g.into_value().into());
        }
        Ok(())
    }
    fn visit_unit<E>(self) -> Result<(), E> {
        Ok(())
    }
}

/// Put the present fields into a JSON object (missing and null are the same to `api`).
macro_rules! lite_object {
    ($self:ident: $($f:ident),*) => {{
        let mut m = Map::new();
        $(if let Some(v) = $self.$f { m.insert(stringify!($f).into(), v); })*
        m
    }};
}

/// The guild fields `api::guild_from` and the presence pass use (not members,
/// stickers, voice states…).
#[derive(Deserialize)]
struct GuildLite {
    id: Option<Value>,
    unavailable: Option<Value>,
    properties: Option<Value>,
    name: Option<Value>,
    icon: Option<Value>,
    banner: Option<Value>,
    description: Option<Value>,
    owner_id: Option<Value>,
    member_count: Option<Value>,
    channels: Option<Value>,
    roles: Option<Value>,
    threads: Option<Value>,
    presences: Option<Value>,
    /// Only each emoji's id, name and animated flag are kept.
    emojis: Option<Vec<EmojiLite>>,
}

#[derive(Deserialize)]
struct EmojiLite {
    id: Option<Value>,
    name: Option<Value>,
    animated: Option<Value>,
}

impl GuildLite {
    fn into_value(self) -> Value {
        let emojis = self.emojis.map(|e| {
            Value::Array(e.into_iter().take(api::MAX_EMOJIS).map(|x| Value::Object(lite_object!(x: id, name, animated))).collect())
        });
        let rest = GuildLite { emojis: None, ..self };
        let mut m = lite_object!(rest: id, unavailable, properties, name, icon, banner, description, owner_id, member_count, channels, roles, threads, presences);
        if let Some(e) = emojis {
            m.insert("emojis".into(), e);
        }
        Value::Object(m)
    }
}

fn dispatch(ctx: &Ctx, t: &str, d: &Value, servers: Vec<ReadyGuild>) {
    match t {
        "READY" => {
            let Some(user) = d.get("user").and_then(api::user_from) else { return };
            if let Ok(mut me) = ctx.me.lock() {
                *me = Some(user.id.clone());
            }
            if let Ok(mut n) = ctx.name.lock() {
                *n = Some(user.username.clone());
            }
            if let Ok(mut s) = ctx.session.lock() {
                use sha2::Digest;
                *s = d.get("session_id").and_then(Value::as_str).map(|i| crate::avatar::hex(&sha2::Sha256::digest(i.as_bytes())));
            }
            ctx.voice_ready(d.get("session_id").and_then(Value::as_str));
            // merged_members[i] holds your membership in guilds[i].
            let merged = d.get("merged_members").and_then(Value::as_array);
            let members: Vec<_> = servers
                .iter()
                .enumerate()
                .filter_map(|(i, g)| {
                    let gid = g.id.as_deref()?;
                    let m = merged?.get(i)?.as_array()?.first()?;
                    let mut m = m.clone();
                    if m.get("user").is_none() {
                        m["user"] = d.get("user").cloned().unwrap_or(Value::Null);
                    }
                    api::member_from(&m, Some(gid))
                })
                .collect();
            let mut guild_presences = Vec::new();
            let guilds: Vec<_> = servers
                .into_iter()
                .filter_map(|g| {
                    guild_presences.extend(g.presences);
                    g.guild
                })
                .collect();
            let dms: Vec<_> = d
                .get("private_channels")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|c| api::channel_from(c, None)).collect())
                .unwrap_or_default();
            ctx.want_image("u", &user.id, user.avatar.as_deref());
            for g in &guilds {
                ctx.want_image("g", &g.id, g.icon.as_deref());
                ctx.want_role_icons(g.roles.as_deref().unwrap_or_default());
                ctx.want_image("gb", &g.id, g.banner.as_deref());
                if g.channels.is_none() {
                    fetch_channels(ctx, g.clone());
                }
            }
            for c in &dms {
                for r in &c.recipients {
                    ctx.want_image("u", &r.id, r.avatar.as_deref());
                }
            }
            let relationships: Vec<_> = d
                .get("relationships")
                .and_then(Value::as_array)
                .map(|a| a.iter().take(1000).filter_map(api::relationship_from).collect())
                .unwrap_or_default();
            for r in &relationships {
                if let Some(u) = &r.user {
                    ctx.want_image("u", &u.id, u.avatar.as_deref());
                }
            }
            let read_states = api::read_states_from(d.get("read_state"));
            ctx.emit(Event::SbReady { user: user.clone(), guilds, dms, members, relationships, read_states, notify: api::notify_list(d.get("user_guild_settings")) });
            ctx.emit_settings();
            // Friends' (and guild members') presence as of now.
            let top = d.get("presences").and_then(Value::as_array).into_iter().flatten();
            for p in top.chain(&guild_presences).take(5000) {
                presence(ctx, p);
            }
            ctx.emit(Event::SbState {
                state: ConnState::Online,
                user: Some(user),
                instance: Some(ctx.rest.host.clone()),
            });
        }
        "GUILD_CREATE" | "GUILD_UPDATE" => {
            if let Some(g) = api::guild_from(d) {
                ctx.want_image("g", &g.id, g.icon.as_deref());
                ctx.want_role_icons(g.roles.as_deref().unwrap_or_default());
                ctx.want_image("gb", &g.id, g.banner.as_deref());
                if t == "GUILD_CREATE" && g.channels.is_none() {
                    fetch_channels(ctx, g.clone());
                }
                ctx.emit(Event::SbGuild { guild: g });
            }
        }
        "GUILD_DELETE" => {
            // `unavailable: true` is an outage, not leaving: keep the guild; GUILD_CREATE follows when it is back.
            let outage = d.get("unavailable").and_then(Value::as_bool).unwrap_or(false);
            if let Some(id) = d.get("id").and_then(Value::as_str).filter(|_| !outage) {
                ctx.emit(Event::SbGuildRemoved { guild_id: id.to_string() });
            }
        }
        "GUILD_MEMBER_REMOVE" => {
            let uid = d.get("user").and_then(|u| u.get("id")).and_then(Value::as_str).filter(|u| api::is_snowflake(u));
            let gid = d.get("guild_id").and_then(Value::as_str).filter(|g| api::is_snowflake(g));
            if let (Some(gid), Some(uid)) = (gid, uid) {
                ctx.emit(Event::SbMemberRemoved { guild_id: gid.to_string(), user_id: uid.to_string(), left: true });
            }
        }
        "USER_UPDATE" => {
            if let Some(user) = api::user_from(d) {
                ctx.want_image("u", &user.id, user.avatar.as_deref());
                ctx.emit(Event::SbUserUpdated { user });
            }
        }
        "CHANNEL_RECIPIENT_ADD" | "CHANNEL_RECIPIENT_REMOVE" => {
            if let (Some(ch), Some(user)) = (d.get("channel_id").and_then(Value::as_str), d.get("user").and_then(api::user_from)) {
                ctx.want_image("u", &user.id, user.avatar.as_deref());
                ctx.emit(Event::SbRecipient { channel_id: ch.to_string(), user, add: t == "CHANNEL_RECIPIENT_ADD" });
            }
        }
        "MESSAGE_ACK" => {
            let ch = d.get("channel_id").and_then(Value::as_str).filter(|c| api::is_snowflake(c));
            let m = d.get("message_id").and_then(Value::as_str).filter(|m| api::is_snowflake(m));
            if let (Some(ch), Some(m)) = (ch, m) {
                ctx.emit(Event::SbAck { channel_id: ch.to_string(), message_id: m.to_string() });
            }
        }
        "GUILD_EMOJIS_UPDATE" => {
            if let Some(gid) = d.get("guild_id").and_then(Value::as_str).filter(|g| api::is_snowflake(g)) {
                ctx.emit(Event::SbEmojis { guild_id: gid.to_string(), emojis: api::emojis_from(d.get("emojis")).unwrap_or_default() });
            }
        }
        "USER_NOTE_UPDATE" => {
            if let Some(id) = d.get("id").and_then(Value::as_str).filter(|g| api::is_snowflake(g)) {
                ctx.emit(Event::SbNote { user_id: id.to_string(), note: d.get("note").and_then(Value::as_str).unwrap_or("").chars().take(MAX_NOTE).collect() });
            }
        }
        "CHANNEL_PINS_UPDATE" => {
            if let Some(ch) = d.get("channel_id").and_then(Value::as_str).filter(|c| api::is_snowflake(c)) {
                ctx.emit(Event::SbPinsChanged { channel_id: ch.to_string() });
            }
        }
        "MESSAGE_DELETE_BULK" => {
            if let (Some(ch), Some(ids)) = (d.get("channel_id").and_then(Value::as_str), d.get("ids").and_then(Value::as_array)) {
                for id in ids.iter().filter_map(Value::as_str).take(500) {
                    ctx.emit(Event::SbMessageDeleted { channel_id: ch.to_string(), id: id.to_string() });
                }
            }
        }
        "CHANNEL_CREATE" | "CHANNEL_UPDATE" => {
            if let Some(c) = api::channel_from(d, None) {
                for r in &c.recipients {
                    ctx.want_image("u", &r.id, r.avatar.as_deref());
                }
                ctx.emit(Event::SbChannel { channel: c });
            }
        }
        "CHANNEL_DELETE" => {
            if let Some(id) = d.get("id").and_then(Value::as_str) {
                ctx.emit(Event::SbChannelRemoved {
                    channel_id: id.to_string(),
                    guild_id: d.get("guild_id").and_then(Value::as_str).map(str::to_string),
                });
            }
        }
        "MESSAGE_CREATE" => {
            if let Some(m) = api::message_from(d, ctx.me().as_deref()) {
                ctx.want_image("u", &m.author.id, m.author.avatar.as_deref());
                // Guild messages carry the author's membership (roles).
                if let (Some(gid), Some(mem)) = (m.guild_id.as_deref(), d.get("member")) {
                    let mut mem = mem.clone();
                    if mem.get("user").is_none() {
                        mem["user"] = d.get("author").cloned().unwrap_or(Value::Null);
                    }
                    if let Some(member) = api::member_from(&mem, Some(gid)) {
                        ctx.emit(Event::SbMember { member, joined: false });
                    }
                }
                ctx.emit(Event::SbMessage { message: m, client_id: None });
            }
        }
        "GUILD_MEMBER_LIST_UPDATE" => {
            if let Some((guild_id, start, groups, entries, member_count, online_count)) = api::member_list_from(d) {
                // Counts only (no names or ids), to compare with what the panel shows.
                let mut tally: std::collections::BTreeMap<&str, usize> = Default::default();
                for e in &entries {
                    *tally.entry(e.status.as_str()).or_default() += 1;
                }
                eprintln!("[spacebar] member list from {start}: {} entries of {member_count}, statuses {tally:?}", entries.len());
                for e in entries.iter().take(300) {
                    ctx.want_image("u", &e.member.user.id, e.member.user.avatar.as_deref());
                }
                ctx.emit(Event::SbMemberList { guild_id, start, groups, entries, member_count, online_count });
            }
        }
        "GUILD_MEMBER_UPDATE" | "GUILD_MEMBER_ADD" => {
            if let Some(member) = api::member_from(d, None) {
                ctx.emit(Event::SbMember { member, joined: t == "GUILD_MEMBER_ADD" });
            }
        }
        "READY_SUPPLEMENTAL" => ctx.voice_states(d),
        "VOICE_STATE_UPDATE" => ctx.voice_state(d),
        "VOICE_SERVER_UPDATE" => ctx.voice_server(d),
        "PRESENCE_UPDATE" => presence(ctx, d),
        "RELATIONSHIP_ADD" | "RELATIONSHIP_UPDATE" => {
            if let Some(r) = api::relationship_from(d) {
                if let Some(u) = &r.user {
                    ctx.want_image("u", &u.id, u.avatar.as_deref());
                }
                ctx.emit(Event::SbRelationship { relationship: r });
            }
        }
        "RELATIONSHIP_REMOVE" => {
            if let Some(id) = d.get("id").and_then(Value::as_str).filter(|i| api::is_snowflake(i)) {
                ctx.emit(Event::SbRelationshipRemoved { user_id: id.to_string() });
            }
        }
        "MESSAGE_REACTION_ADD" | "MESSAGE_REACTION_REMOVE" => {
            let text = |k: &str| d.get(k).and_then(Value::as_str).filter(|i| api::is_snowflake(i)).map(str::to_string);
            let emoji = d.get("emoji");
            let name = emoji.and_then(|e| e.get("name")).and_then(Value::as_str).filter(|n| !n.is_empty() && n.chars().count() <= 64);
            if let (Some(channel_id), Some(message_id), Some(user_id), Some(name)) = (text("channel_id"), text("message_id"), text("user_id"), name) {
                let me = ctx.me().as_deref() == Some(user_id.as_str());
                ctx.emit(Event::SbReaction {
                    channel_id,
                    message_id,
                    emoji: name.to_string(),
                    emoji_id: emoji.and_then(|e| e.get("id")).and_then(Value::as_str).filter(|i| api::is_snowflake(i)).map(str::to_string),
                    user_id,
                    add: t == "MESSAGE_REACTION_ADD",
                    me,
                });
            }
        }
        "MESSAGE_REACTION_REMOVE_ALL" | "MESSAGE_REACTION_REMOVE_EMOJI" => {
            let text = |k: &str| d.get(k).and_then(Value::as_str).filter(|i| api::is_snowflake(i)).map(str::to_string);
            if let (Some(channel_id), Some(message_id)) = (text("channel_id"), text("message_id")) {
                let emoji = if t == "MESSAGE_REACTION_REMOVE_EMOJI" {
                    match d.get("emoji").and_then(|e| e.get("name")).and_then(Value::as_str) {
                        Some(n) => Some(n.to_string()),
                        None => return,
                    }
                } else {
                    None
                };
                ctx.emit(Event::SbReactionsCleared { channel_id, message_id, emoji });
            }
        }
        "TYPING_START" => {
            let member = d.get("member");
            let uid = d
                .get("user_id")
                .and_then(Value::as_str)
                .or_else(|| member.and_then(|m| m.get("user")).and_then(|u| u.get("id")).and_then(Value::as_str));
            let (Some(ch), Some(uid)) = (d.get("channel_id").and_then(Value::as_str).filter(|c| api::is_snowflake(c)), uid.filter(|u| api::is_snowflake(u))) else {
                return;
            };
            if ctx.me().as_deref() == Some(uid) {
                return;
            }
            let gid = d.get("guild_id").and_then(Value::as_str);
            let member = member.and_then(|m| api::member_from(m, gid));
            let user = member.as_ref().map(|m| m.user.clone()).filter(|u| u.id == uid);
            if let Some(m) = member.filter(|m| m.user.id == uid) {
                ctx.emit(Event::SbMember { member: m, joined: false });
            }
            ctx.emit(Event::SbTyping { channel_id: ch.to_string(), user_id: uid.to_string(), user });
        }
        "MESSAGE_POLL_VOTE_ADD" | "MESSAGE_POLL_VOTE_REMOVE" => {
            let id = |k: &str| match d.get(k) {
                Some(Value::String(x)) if api::is_snowflake(x) => Some(x.clone()),
                Some(Value::Number(n)) if n.is_u64() => Some(n.to_string()),
                _ => None,
            };
            if let (Some(channel_id), Some(message_id), Some(user_id), Some(answer_id)) = (id("channel_id"), id("message_id"), id("user_id"), id("answer_id")) {
                let me = ctx.me().as_deref() == Some(user_id.as_str());
                ctx.emit(Event::SbPollVote { channel_id, message_id, answer_id, user_id, add: t == "MESSAGE_POLL_VOTE_ADD", me });
            }
        }
        "THREAD_CREATE" | "THREAD_UPDATE" => {
            if let Some(c) = api::channel_from(d, None) {
                ctx.emit(Event::SbChannel { channel: c });
            }
        }
        "THREAD_DELETE" => {
            if let Some(id) = d.get("id").and_then(Value::as_str) {
                ctx.emit(Event::SbChannelRemoved {
                    channel_id: id.to_string(),
                    guild_id: d.get("guild_id").and_then(Value::as_str).map(str::to_string),
                });
            }
        }
        "GUILD_ROLE_CREATE" | "GUILD_ROLE_UPDATE" => {
            if let (Some(gid), Some(role)) = (d.get("guild_id").and_then(Value::as_str), d.get("role").and_then(api::role_from)) {
                ctx.want_role_icons(std::slice::from_ref(&role));
                ctx.emit(Event::SbRole { guild_id: gid.to_string(), role });
            }
        }
        "GUILD_ROLE_DELETE" => {
            if let (Some(gid), Some(rid)) = (d.get("guild_id").and_then(Value::as_str), d.get("role_id").and_then(Value::as_str)) {
                ctx.emit(Event::SbRoleRemoved { guild_id: gid.to_string(), role_id: rid.to_string() });
            }
        }
        "MESSAGE_UPDATE" => {
            // Spacebar sends the whole message (reactions, thread, embeds…). It is a change,
            // never a new message: the UI only patches messages it already has.
            if let Some(m) = api::message_from(d, ctx.me().as_deref()) {
                ctx.want_image("u", &m.author.id, m.author.avatar.as_deref());
                ctx.emit(Event::SbMessageUpdated { message: m });
            } else if let (Some(id), Some(ch), Some(content)) = (
                d.get("id").and_then(Value::as_str),
                d.get("channel_id").and_then(Value::as_str),
                d.get("content").and_then(Value::as_str),
            ) {
                ctx.emit(Event::SbMessageEdited {
                    channel_id: ch.to_string(),
                    id: id.to_string(),
                    content: content.to_string(),
                });
            }
        }
        "MESSAGE_DELETE" => {
            if let (Some(id), Some(ch)) = (
                d.get("id").and_then(Value::as_str),
                d.get("channel_id").and_then(Value::as_str),
            ) {
                ctx.emit(Event::SbMessageDeleted { channel_id: ch.to_string(), id: id.to_string() });
            }
        }
        _ => {}
    }
}

/// Some READY/GUILD_CREATE payloads leave out channels: ask for them.
/// One presence (PRESENCE_UPDATE, or an entry of READY's presences).
fn presence(ctx: &Ctx, d: &Value) {
    let uid = d
        .get("user")
        .and_then(|u| u.get("id"))
        .and_then(Value::as_str)
        .or_else(|| d.get("user_id").and_then(Value::as_str));
    if let Some(uid) = uid.filter(|u| api::is_snowflake(u)) {
        let status = api::public_status(d.get("status").and_then(Value::as_str));
        let activity = if status == "offline" { None } else { api::activity_from(Some(d)) };
        ctx.emit(Event::SbPresence { user_id: uid.to_string(), status, activity });
    }
}

pub(crate) fn fetch_channels(ctx: &Ctx, mut g: crate::ipc::SbGuild) {
    if !api::is_snowflake(&g.id) {
        return;
    }
    let ctx = ctx.clone();
    tokio::spawn(async move {
        if let Ok(Value::Array(items)) = ctx.rest.get(&format!("guilds/{}/channels", g.id), &[]).await {
            let mut c: Vec<_> = items.iter().filter_map(|c| api::channel_from(c, Some(&g.id))).collect();
            c.sort_by_key(|c| c.position);
            g.channels = Some(c);
            ctx.emit(Event::SbGuild { guild: g });
        }
    });
}

#[cfg(test)]
mod live {
    /// Real network, no account: discovery on spacebar.chat, then open its
    /// gateway over verified TLS and read the hello (never identifies).
    /// Run by hand: `cargo test --release live_discovery -- --ignored`
    #[tokio::test]
    #[ignore]
    async fn live_discovery_and_gateway_hello() {
        let _ = tokio_xmpp::rustls::crypto::aws_lc_rs::default_provider().install_default();
        let origin = super::api::parse_instance("spacebar.chat").unwrap();
        let http = super::api::http_client().unwrap();
        let ep = super::api::discover(&http, &origin).await.expect("discovery");
        println!("api {} cdn {} gateway {}", ep.api, ep.cdn, ep.gateway);
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let ctx = super::Ctx::new(super::api::Rest::new(http, ep, origin.key), tx);
        let mut ws = super::open(&ctx).await.expect("gateway");
        let hello = tokio::time::timeout(std::time::Duration::from_secs(15), super::next_json(&mut ws, &mut flate2::Decompress::new(true)))
            .await
            .expect("hello in time")
            .expect("socket open")
            .ok()
            .expect("json")
            .v;
        println!("hello: op {} interval {}", hello["op"], hello["d"]["heartbeat_interval"]);
        assert_eq!(hello["op"], 10);
        let _ = ws.close(None).await;
    }
}

#[cfg(test)]
pub(super) mod frame_tests {
    use super::*;

    #[test]
    fn ready_keeps_what_arkta_reads_and_drops_the_rest() {
        let text = json!({
            "op": 0, "s": 1, "t": "READY",
            "d": {
                "user": {"id": "1", "username": "me"},
                "users": [{"id": "9"}],
                "read_state": {"entries": [1, 2, 3]},
                "user_settings": {"theme": "dark"},
                "merged_members": [[{"roles": ["5"]}]],
                "private_channels": [], "relationships": [], "presences": [],
                "guilds": [{
                    "id": "7", "name": "G", "icon": null, "owner_id": "1", "member_count": 3,
                    "properties": {"name": "G"}, "channels": [{"id": "8", "type": 0}],
                    "roles": [{"id": "7", "name": "@everyone"}], "threads": [], "presences": [{"user": {"id": "2"}, "status": "online"}],
                    "members": [{"user": {"id": "2"}}, {"user": {"id": "3"}}],
                    "emojis": [{"id": "e"}], "stickers": [], "voice_states": []
                }, {"id": "6", "unavailable": true}]
            }
        })
        .to_string();
        // The order Spacebar sends them in, and the other one.
        for text in [text.replacen('{', r#"{"t":"READY","#, 1), text] {
        let Msg { v, guilds } = parse_frame(&text).unwrap();
        assert_eq!((v["op"].as_u64(), v["s"].as_i64(), v["t"].as_str()), (Some(0), Some(1), Some("READY")));
        let d = &v["d"];
        for k in ["user", "merged_members", "private_channels", "relationships", "presences", "read_state"] {
            assert!(d.get(k).is_some(), "kept {k}");
        }
        assert!(d.get("guilds").is_none());
        assert_eq!(d.get("users").is_some(), !text.starts_with(r#"{"t""#), "dropped users when it can be");
        let g = guilds[0].guild.as_ref().unwrap();
        assert_eq!((guilds.len(), guilds[0].id.as_deref(), guilds[0].presences.len()), (2, Some("7"), 1));
        assert_eq!((g.name.as_str(), g.owner_id.as_deref(), g.member_count, g.channels.as_ref().unwrap().len(), g.roles.as_ref().unwrap().len()), ("G", None, Some(3), 1, 1));
        // One that is unavailable keeps its place: memberships are matched by position.
        assert_eq!((guilds[1].id.as_deref(), guilds[1].guild.is_none()), (Some("6"), true));
        }
    }

    #[test]
    fn other_events_are_parsed_whole() {
        // Who is in voice: also a list of servers, but one that is read as it is.
        let v = parse_frame(r#"{"op":0,"t":"READY_SUPPLEMENTAL","s":2,"d":{"guilds":[{"id":"7","voice_states":[{"user_id":"2"}]}]}}"#).unwrap();
        assert_eq!((v.v["d"]["guilds"][0]["voice_states"][0]["user_id"].as_str(), v.guilds.len()), (Some("2"), 0));
        let v = parse_frame(r#"{"op":0,"s":5,"t":"MESSAGE_CREATE","d":{"id":"1","extra":{"a":[1]}}}"#).unwrap().v;
        assert_eq!(v["d"]["extra"]["a"][0], 1);
        let hello = parse_frame(r#"{"op":10,"d":{"heartbeat_interval":41250}}"#).unwrap().v;
        assert_eq!((hello["op"].as_u64(), hello["t"].is_null()), (Some(10), true));
        assert!(parse_frame("not json").is_none());
    }

    fn user(i: usize) -> Value {
        json!({"id": format!("9{i:017}"), "username": format!("user{i}"), "discriminator": "0001", "avatar": "0123456789abcdef0123456789abcdef", "bio": "x".repeat(60), "public_flags": 0})
    }

    /// A big account's servers: 60, with 200 channels, 300 members and 100 emojis each.
    pub fn big_guilds() -> Vec<Value> {
        (0..60)
            .map(|g| {
                let ow: Vec<Value> = (0..4).map(|o| json!({"id": format!("7{o:017}"), "type": 0, "allow": "1024", "deny": "2048"})).collect();
                json!({
                    "id": format!("1{g:017}"), "name": format!("Server {g}"), "icon": "0123456789abcdef0123456789abcdef", "owner_id": "1", "member_count": 300,
                    "channels": (0..200).map(|c| json!({"id": format!("2{g:08}{c:08}"), "guild_id": format!("1{g:017}"), "type": 0, "name": format!("channel-{c}"), "topic": "y".repeat(80), "position": c, "permission_overwrites": ow, "last_message_id": "123456789012345678", "nsfw": false, "rate_limit_per_user": 0})).collect::<Vec<_>>(),
                    "roles": (0..20).map(|r| json!({"id": format!("3{g:08}{r:08}"), "name": format!("role {r}"), "permissions": "104324673", "color": 3, "position": r, "hoist": false})).collect::<Vec<_>>(),
                    "members": (0..300).map(|m| json!({"id": m, "user": user(m), "roles": ["1", "2", "3"], "joined_at": "2026-01-01T00:00:00.000Z", "nick": null, "settings": {"muted": false, "level": 0}})).collect::<Vec<_>>(),
                    "emojis": (0..100).map(|e| json!({"id": format!("4{g:08}{e:08}"), "name": format!("emoji{e}"), "animated": false, "user": user(e), "roles": [], "available": true})).collect::<Vec<_>>(),
                })
            })
            .collect()
    }

    fn big_ready() -> String {
        json!({"op": 0, "s": 1}).to_string().replace('}', &format!(r#","t":"READY","d":{}}}"#, json!({"v": 8, "user": user(0), "session_id": "s", "guilds": big_guilds(), "private_channels": [], "relationships": [], "user_settings": {"a": 1}})))
    }

    #[test]
    fn compressed_messages_read_like_plain_ones() {
        let (mut pack_z, mut z) = (flate2::Compress::new(flate2::Compression::default(), true), Decompress::new(true));
        let all = [
            r#"{"op":10,"d":{"heartbeat_interval":41250}}"#.to_string(),
            big_ready(),
            r#"{"op":0,"s":2,"t":"MESSAGE_CREATE","d":{"id":"1","content":"h\u00e9llo \ud83d\ude00 \"q\""}}"#.to_string(),
            r#"{"op":11,"d":null}"#.to_string(),
            r#"{"op":9,"d":false}"#.to_string(),
            r#"{"op":0,"t":"X","s":4,"d":[1,-2,3.5,"a"]}"#.to_string(),
            r#"{"d":{"id":"2"},"new":[{"a":1}],"t":"TYPING_START","s":3,"op":0}"#.to_string(),
        ];
        for text in &all {
            let got = read_packed(&mut z, &pack(&mut pack_z, text.as_bytes())).unwrap();
            assert!(got.is_some());
            assert_eq!(got, parse_frame(text));
        }
        // Something unreadable in between doesn't upset what follows.
        assert!(read_packed(&mut z, &pack(&mut pack_z, format!("not json{}", "x".repeat(300_000)).as_bytes())).unwrap().is_none());
        assert!(read_packed(&mut z, &pack(&mut pack_z, br#"{"op":0,"t":"READY","d":[1,{"a":2}]} trailing"#)).unwrap().is_none());
        assert_eq!(read_packed(&mut z, &pack(&mut pack_z, br#"{"op":11}"#)).unwrap().unwrap().v["op"], 11);
        // Damage does, and is told apart.
        assert!(read_packed(&mut z, &[0xff, 0x13, 0x55, 0x00, 0xff]).is_err());
    }

    /// Run alone: `cargo test --release gateway_peak -- --ignored --nocapture`.
    #[tokio::test]
    #[ignore = "a measurement"]
    async fn gateway_peak() {
        let ep = || api::Endpoints { api: "http://127.0.0.1:9/api/v9".parse().unwrap(), cdn: "http://127.0.0.1:9".parse().unwrap(), gateway: "ws://127.0.0.1:9".parse().unwrap() };
        let text = big_ready();
        let packed = pack(&mut flate2::Compress::new(flate2::Compression::default(), true), text.as_bytes());
        println!("READY: {:.1} MB plain, {:.2} MB compressed", text.len() as f64 / 1e6, packed.len() as f64 / 1e6);
        for name in ["plain", "compressed"] {
            // What the WebSocket hands over is part of the cost.
            let base = crate::heap::mark();
            let t = std::time::Instant::now();
            let v = if name == "plain" {
                let whole = text.clone();
                parse_frame(&whole)
            } else {
                let whole = packed.clone();
                read_packed(&mut Decompress::new(true), &whole).unwrap()
            };
            println!("{name}: peak {:.1} MB, {:.1} MB of it the parsed result, {:?}", crate::heap::peak(base), crate::heap::now(base), t.elapsed());
            let (tx, mut rx) = mpsc::unbounded_channel();
            let ctx = Ctx::new(api::Rest::new(api::http_client().unwrap(), ep(), "x".into()), tx);
            let base = crate::heap::mark();
            let v = v.unwrap();
            dispatch(&ctx, "READY", &v.v["d"], v.guilds);
            println!("  dispatch adds {:.1} MB", crate::heap::peak(base));
            let base = crate::heap::mark();
            while let Ok(e) = rx.try_recv() {
                let line = serde_json::to_string(&e).unwrap();
                if line.len() > 100_000 {
                    println!("  event line {:.1} MB", line.len() as f64 / 1e6);
                }
            }
            println!("  sending adds {:.1} MB", crate::heap::peak(base));
        }
        // The copy kept on this device: saving it, and showing it at the next start.
        let v = read_packed(&mut Decompress::new(true), &packed).unwrap().unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();
        dispatch(&Ctx::new(api::Rest::new(api::http_client().unwrap(), ep(), "x".into()), tx), "READY", &v.v["d"], v.guilds);
        let ready = rx.recv().await.unwrap();
        let dir = std::env::temp_dir().join("arkta-peak");
        let c = super::super::cache::Cache::at(dir.clone(), "a", "t").unwrap();
        let base = crate::heap::mark();
        c.observe(&ready);
        tokio::time::sleep(Duration::from_millis(500)).await;
        println!("keeping a copy adds {:.1} MB", crate::heap::peak(base));
        let base = crate::heap::mark();
        let n = c.replay().len();
        println!("showing it adds {:.1} MB ({n} events)", crate::heap::peak(base));
        c.wipe();
        if n == 0 {
            panic!("nothing kept");
        }
    }
}
