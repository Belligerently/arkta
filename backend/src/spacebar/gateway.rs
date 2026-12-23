// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! The Spacebar gateway: a JSON WebSocket (protocol v8 on Spacebar) that
//! delivers READY and live events. One call of [`run_once`] is one connection.

use std::sync::Arc;
use std::time::Duration;

use futures::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::value::RawValue;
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
use crate::ipc::{ConnState, Event};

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

/// One gateway connection: hello, identify, then events until it ends.
/// `ready` is set once READY arrives on this connection.
pub async fn run_once(ctx: &Ctx, rx: &mut mpsc::Receiver<SbCmd>, ready: &mut bool) -> End {
    // The synced settings load alongside: identify sends the status from them.
    let (ws, ()) = tokio::join!(open(ctx), ctx.load_settings());
    let mut ws = match ws {
        Ok(ws) => ws,
        Err(e) if e.code == "sb_tls" => return End::Fatal(e),
        Err(e) => return End::Retry(e),
    };
    let host = ctx.rest.host.clone();

    // Hello carries the heartbeat interval.
    let interval = match tokio::time::timeout(Duration::from_secs(15), next_json(&mut ws)).await {
        Ok(Some(Ok(v))) if v.get("op").and_then(Value::as_u64) == Some(10) => v
            .get("d")
            .and_then(|d| d.get("heartbeat_interval"))
            .and_then(Value::as_u64)
            .unwrap_or(41_250)
            .clamp(5_000, 120_000),
        Ok(Some(Err(end))) => return end,
        _ => return End::Retry(SbError::new("sb_protocol", format!("The gateway at {host} didn't say hello."))),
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
            msg = next_json(&mut ws) => {
                let v = match msg {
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
                        dispatch(ctx, t, d);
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
async fn next_json(ws: &mut Ws) -> Option<Result<Value, End>> {
    loop {
        match ws.next().await? {
            Ok(Message::Text(t)) => match parse_frame(&t) {
                Some(v) => return Some(Ok(v)),
                None => continue,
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

/// A gateway frame with `d` left unparsed until we know which event it is.
#[derive(Deserialize)]
struct Frame<'a> {
    op: Option<u64>,
    s: Option<i64>,
    t: Option<String>,
    #[serde(borrow)]
    d: Option<&'a RawValue>,
}

/// Parse one gateway frame into `{op, s, t, d}`. READY is by far the largest
/// payload (every guild with its members, emojis, read states, settings…), so
/// only the parts `dispatch` reads are built; serde skips the rest unallocated.
fn parse_frame(text: &str) -> Option<Value> {
    let f: Frame = serde_json::from_str(text).ok()?;
    let d = match f.d {
        None => Value::Null,
        Some(raw) if f.t.as_deref() == Some("READY") => serde_json::from_str::<ReadyLite>(raw.get()).ok()?.into_value(),
        Some(raw) => serde_json::from_str(raw.get()).ok()?,
    };
    let mut m = Map::new();
    m.insert("op".into(), f.op.map_or(Value::Null, Value::from));
    m.insert("s".into(), f.s.map_or(Value::Null, Value::from));
    m.insert("t".into(), f.t.map_or(Value::Null, Value::from));
    m.insert("d".into(), d);
    Some(Value::Object(m))
}

/// Put the present fields into a JSON object (missing and null are the same to `dispatch`).
macro_rules! lite_object {
    ($self:ident: $($f:ident),*) => {{
        let mut m = Map::new();
        $(if let Some(v) = $self.$f { m.insert(stringify!($f).into(), v); })*
        m
    }};
}

/// The READY fields `dispatch` uses.
#[derive(Deserialize)]
struct ReadyLite {
    user: Option<Value>,
    read_state: Option<Value>,
    guilds: Option<Vec<GuildLite>>,
    merged_members: Option<Value>,
    private_channels: Option<Value>,
    relationships: Option<Value>,
    presences: Option<Value>,
    user_guild_settings: Option<Value>,
    session_id: Option<Value>,
}

/// The guild fields `api::guild_from` and the presence pass use (not members,
/// emojis, stickers, voice states…).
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

impl ReadyLite {
    fn into_value(self) -> Value {
        let guilds = self.guilds.map(|g| Value::Array(g.into_iter().map(GuildLite::into_value).collect()));
        let rest = ReadyLite { guilds: None, ..self };
        let mut m = lite_object!(rest: user, read_state, merged_members, private_channels, relationships, presences, user_guild_settings, session_id);
        if let Some(g) = guilds {
            m.insert("guilds".into(), g);
        }
        Value::Object(m)
    }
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

fn dispatch(ctx: &Ctx, t: &str, d: &Value) {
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
            let empty = Vec::new();
            let raw = d.get("guilds").and_then(Value::as_array).unwrap_or(&empty);
            let guilds: Vec<_> = raw.iter().filter_map(api::guild_from).collect();
            // merged_members[i] holds your membership in guilds[i].
            let merged = d.get("merged_members").and_then(Value::as_array);
            let members: Vec<_> = raw
                .iter()
                .enumerate()
                .filter_map(|(i, g)| {
                    let gid = g.get("id").and_then(Value::as_str)?;
                    let m = merged?.get(i)?.as_array()?.first()?;
                    let mut m = m.clone();
                    if m.get("user").is_none() {
                        m["user"] = d.get("user").cloned().unwrap_or(Value::Null);
                    }
                    api::member_from(&m, Some(gid))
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
            let guild_presences = raw.iter().filter_map(|g| g.get("presences").and_then(Value::as_array)).flatten();
            let top = d.get("presences").and_then(Value::as_array).into_iter().flatten();
            for p in top.chain(guild_presences).take(5000) {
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
                ctx.emit(Event::SbMemberRemoved { guild_id: gid.to_string(), user_id: uid.to_string() });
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
                        ctx.emit(Event::SbMember { member });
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
                ctx.emit(Event::SbMember { member });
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
                ctx.emit(Event::SbMember { member: m });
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
        let hello = tokio::time::timeout(std::time::Duration::from_secs(15), super::next_json(&mut ws))
            .await
            .expect("hello in time")
            .expect("socket open")
            .ok()
            .expect("json");
        println!("hello: op {} interval {}", hello["op"], hello["d"]["heartbeat_interval"]);
        assert_eq!(hello["op"], 10);
        let _ = ws.close(None).await;
    }
}

#[cfg(test)]
mod frame_tests {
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
                }]
            }
        })
        .to_string();
        let v = parse_frame(&text).unwrap();
        assert_eq!((v["op"].as_u64(), v["s"].as_i64(), v["t"].as_str()), (Some(0), Some(1), Some("READY")));
        let d = &v["d"];
        for k in ["user", "guilds", "merged_members", "private_channels", "relationships", "presences"] {
            assert!(d.get(k).is_some(), "kept {k}");
        }
        assert!(d.get("read_state").is_some(), "kept read_state (unread sync)");
        for k in ["users", "user_settings"] {
            assert!(d.get(k).is_none(), "dropped {k}");
        }
        let g = &d["guilds"][0];
        for k in ["id", "name", "owner_id", "member_count", "properties", "channels", "roles", "threads", "presences"] {
            assert!(g.get(k).is_some(), "kept guild {k}");
        }
        for k in ["members", "stickers", "voice_states", "icon"] {
            assert!(g.get(k).is_none(), "dropped guild {k}");
        }
        assert_eq!(api::guild_from(g).unwrap().name, "G");
    }

    #[test]
    fn other_events_are_parsed_whole() {
        let v = parse_frame(r#"{"op":0,"s":5,"t":"MESSAGE_CREATE","d":{"id":"1","extra":{"a":[1]}}}"#).unwrap();
        assert_eq!(v["d"]["extra"]["a"][0], 1);
        let hello = parse_frame(r#"{"op":10,"d":{"heartbeat_interval":41250}}"#).unwrap();
        assert_eq!((hello["op"].as_u64(), hello["t"].is_null()), (Some(10), true));
        assert!(parse_frame("not json").is_none());
    }
}
