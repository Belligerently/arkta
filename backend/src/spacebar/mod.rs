// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Spacebar session: sign-in over REST, then a JSON gateway (WebSocket) for
//! live events. Runs next to the XMPP session, fully independent of it.
//!
//! Spacebar is a free re-implementation of the Discord API. Arkta talks to
//! Spacebar instances only. Like XMPP here, messages are protected by TLS on
//! the way to the instance, not end to end.

mod account;
mod actions;
pub mod api;
pub mod cache;
mod gateway;
mod manage;
mod voice;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::{Semaphore, mpsc};

use crate::ipc::{ConnState, Event, SbUser};
use api::{LoginResult, Origin, Rest, SbError};

pub enum SbCmd {
    Mfa(String),
    Send {
        channel_id: String,
        body: String,
        client_id: Option<String>,
        reply_to: Option<String>,
    },
    /// Any of the other Spacebar UI commands (see `actions.rs`).
    Ui(crate::ipc::Command),
    History {
        channel_id: String,
        before: Option<String>,
        around: Option<String>,
    },
    Members {
        guild_id: String,
        channel_id: String,
        start: u32,
    },
    Profile {
        user_id: String,
        guild_id: Option<String>,
    },
    CreateInvite {
        channel_id: String,
        max_age: Option<u32>,
        max_uses: Option<u32>,
    },
    LeaveGuild {
        guild_id: String,
    },
    UpdateGuild {
        guild_id: String,
        name: Option<String>,
        description: Option<String>,
    },
    OpenDm {
        user_id: String,
    },
    Close {
        logout: bool,
    },
    /// The app came back (see `Command::Wake`): check the gateway now.
    Wake,
}

/// What the gateway loop should do after a command.
pub(crate) enum Next {
    Continue,
    /// Write this payload to the gateway socket.
    Gateway(Value),
    Close { logout: bool },
    /// Check the connection now (or, while waiting to reconnect, stop waiting).
    Wake,
}

/// What is kept of this account on disk (none unless the sign-in is remembered).
type Kept = Arc<Mutex<Option<Arc<cache::Cache>>>>;

pub struct SbHandle {
    pub tx: mpsc::Sender<SbCmd>,
    /// Off once another session took this one's place.
    live: Arc<std::sync::atomic::AtomicBool>,
    kept: Kept,
    account: String,
}

impl SbHandle {
    fn cache(&self) -> Option<Arc<cache::Cache>> {
        self.kept.lock().ok().and_then(|k| k.clone())
    }

    /// Another account takes over: end this session without another word to the UI, which
    /// would read its goodbye as the new one's.
    pub async fn replace(self) {
        self.live.store(false, std::sync::atomic::Ordering::Relaxed);
        let _ = self.tx.send(SbCmd::Close { logout: false }).await;
    }

    /// The messages kept for a channel, to show until the instance answers. Works before the
    /// connection is up.
    pub async fn kept_history(&self, channel_id: &str) -> Option<Event> {
        let (c, id) = (self.cache()?, channel_id.to_string());
        tokio::task::spawn_blocking(move || c.history(&id)).await.ok()?
    }

    /// The saved sign-in for `account` was removed: keep nothing of it either.
    pub fn forget(&self, account: &str) {
        if self.account == account
            && let Some(c) = self.kept.lock().ok().and_then(|mut k| k.take())
        {
            c.wipe();
        }
    }
}

pub struct Params {
    pub instance: String,
    pub login: String,
    pub password: String,
    pub remember: bool,
    pub use_saved: bool,
    /// Off in tests, so they never touch the real Keychain.
    pub keychain: bool,
}

fn err_event(e: SbError) -> Event {
    Event::error(e.code, e.message)
}

fn state(state: ConnState, user: Option<SbUser>, instance: Option<String>) -> Event {
    Event::SbState { state, user, instance }
}

/// Validate input and spawn the session.
#[allow(clippy::result_large_err)]
pub fn start(p: Params, out: mpsc::UnboundedSender<Event>) -> Result<SbHandle, Event> {
    let origin = api::parse_instance(&p.instance).map_err(|m| Event::error("sb_invalid_input", m))?;
    let login = p.login.trim().to_string();
    if login.is_empty() {
        return Err(Event::error("sb_invalid_input", "Enter the email or phone number on your account."));
    }
    if !p.use_saved && p.password.is_empty() {
        return Err(Event::error("sb_invalid_input", "Enter your password."));
    }
    // Roomy: with a kept account on screen, the UI asks for things before the connection is up.
    let (tx, rx) = mpsc::channel(2048);
    let kept: Kept = Default::default();
    let account = crate::keychain::sb_account(&login, &origin.key);
    let live = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let (own, mut events) = mpsc::unbounded_channel();
    tokio::spawn(run(origin, login, p, rx, own, kept.clone()));
    let on = live.clone();
    tokio::spawn(async move {
        while let Some(ev) = events.recv().await {
            if on.load(std::sync::atomic::Ordering::Relaxed) {
                let _ = out.send(ev);
            }
        }
    });
    Ok(SbHandle { tx, live, kept, account })
}

/// Shared by the gateway loop and the REST tasks it spawns.
#[derive(Clone)]
pub(crate) struct Ctx {
    pub rest: Rest,
    pub out: mpsc::UnboundedSender<Event>,
    pub me: Arc<Mutex<Option<String>>>,
    /// key (`u:<id>` / `g:<id>`) → hash last sent to the UI.
    sent: Arc<Mutex<HashMap<String, String>>>,
    fetches: Arc<Semaphore>,
    /// Synced settings: status and custom status (identify sends them), server folders.
    pub settings: Arc<Mutex<crate::ipc::SbSettings>>,
    /// The instance has told us its settings: only then may the server folders be replaced.
    pub settings_known: Arc<std::sync::atomic::AtomicBool>,
    /// Your username, as the instance has it.
    pub name: Arc<Mutex<Option<String>>>,
    /// The Keychain entry a remembered sign-in is under (None in tests).
    pub vault: Option<String>,
    /// SHA-256 of this connection's gateway session id, to tell it apart in the device list.
    pub session: Arc<Mutex<Option<String>>>,
    kept: Kept,
    pub voice: Arc<voice::Voice>,
    /// This instance's gateway can't compress: ask for plain text.
    pub plain: Arc<std::sync::atomic::AtomicBool>,
}

impl Ctx {
    fn new(rest: Rest, out: mpsc::UnboundedSender<Event>) -> Self {
        Ctx {
            rest,
            out,
            me: Arc::new(Mutex::new(None)),
            sent: Arc::new(Mutex::new(HashMap::new())),
            fetches: Arc::new(Semaphore::new(4)),
            settings: Default::default(),
            settings_known: Default::default(),
            name: Default::default(),
            vault: None,
            session: Arc::new(Mutex::new(None)),
            kept: Default::default(),
            voice: Default::default(),
            plain: Default::default(),
        }
    }

    pub fn me(&self) -> Option<String> {
        self.me.lock().ok().and_then(|m| m.clone())
    }

    pub fn emit(&self, ev: Event) {
        if let Some(c) = self.cache() {
            c.observe(&ev);
        }
        let _ = self.out.send(ev);
    }

    fn cache(&self) -> Option<Arc<cache::Cache>> {
        self.kept.lock().ok().and_then(|k| k.clone())
    }

    /// A kept picture, else `fetch` it and keep it.
    async fn picture(&self, what: String, fetch: impl Future<Output = Option<String>>) -> Option<String> {
        if let Some(c) = self.cache() {
            let w = what.clone();
            if let Ok(Some(d)) = tokio::task::spawn_blocking(move || c.image(&w)).await {
                return Some(d);
            }
        }
        let data = fetch.await?;
        if let Some(c) = self.cache() {
            c.put_image(&what, &data);
        }
        Some(data)
    }

    /// Fetch an image once per hash: user avatar (`u`), guild icon (`g`),
    /// guild banner (`gb`), user banner (`ub`) or channel icon (`ci`).
    pub fn want_image(&self, kind: &'static str, id: &str, hash: Option<&str>) {
        let Some(hash) = hash else { return };
        let key = format!("{kind}:{id}");
        {
            let Ok(mut sent) = self.sent.lock() else { return };
            if sent.get(&key).map(String::as_str) == Some(hash) {
                return;
            }
            sent.insert(key.clone(), hash.to_string());
        }
        let (ctx, id, hash) = (self.clone(), id.to_string(), hash.to_string());
        let what = format!("{key}:{hash}");
        // The instance never answered properly, as opposed to having no such picture.
        let trouble = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let troubled = trouble.clone();
        let get = async move |ctx: Ctx| {
            let path = match kind {
                "g" => "icons",
                "gb" | "ub" => "banners",
                "ci" => "channel-icons",
                "ri" => "role-icons",
                "b" => "badge-icons",
                _ => "avatars",
            };
            let banner = path == "banners";
            let mut waits = [2, 8].into_iter();
            let (_permit, got) = loop {
                let permit = ctx.fetches.acquire().await.ok()?;
                let got = ctx.rest.image(path, &id, &hash).await;
                if !matches!(got, Err("no answer" | "cut short" | "server trouble")) {
                    break (permit, got);
                }
                let Some(wait) = waits.next() else {
                    troubled.store(true, std::sync::atomic::Ordering::Relaxed);
                    break (permit, got);
                };
                drop(permit);
                tokio::time::sleep(Duration::from_secs(wait)).await;
            };
            // Said by kind only: no ids or addresses in the log.
            let bytes = got.map_err(|e| eprintln!("[spacebar] a picture ({path}) didn't load: {e}")).ok()?;
            let convert = move || {
                if banner {
                    crate::avatar::banner_to_data_uri(&bytes)
                } else {
                    crate::avatar::incoming_to_data_uri_up_to(&bytes, crate::avatar::MAX_SB_IMAGE_BYTES)
                }
            };
            tokio::task::spawn_blocking(convert).await.ok()?.map_err(|e| eprintln!("[spacebar] a picture ({path}) couldn't be read: {e}")).ok()
        };
        tokio::spawn(async move {
            if let Some(uri) = ctx.picture(what, get(ctx.clone())).await {
                ctx.emit(Event::SbAvatar { key, data: Some(uri) });
            } else if trouble.load(std::sync::atomic::Ordering::Relaxed)
                && let Ok(mut sent) = ctx.sent.lock()
            {
                // Asked for again the next time it is wanted.
                sent.remove(&key);
            }
        });
    }

    fn want_role_icons(&self, roles: &[crate::ipc::SbRole]) {
        for r in roles {
            self.want_image("ri", &r.id, r.icon.as_deref());
        }
    }

    fn fail(&self, code: &'static str, e: SbError, room: Option<String>) {
        self.emit(Event::Error { code, message: e.message, client_id: None, room, condition: None });
    }

    /// Run a UI command. REST ones work while the gateway is down; gateway
    /// ones (member list) are handed back to the loop.
    pub fn handle(&self, cmd: SbCmd) -> Next {
        match cmd {
            SbCmd::Close { logout } => return Next::Close { logout },
            SbCmd::Wake => return Next::Wake,
            SbCmd::Mfa(_) => {}
            SbCmd::Ui(cmd) => return self.ui(cmd),
            SbCmd::Members { guild_id, channel_id, start } => {
                if api::is_snowflake(&guild_id) && api::is_snowflake(&channel_id) && start <= 100_000 {
                    // Three pages of 100, as Spacebar's LazyRequest pages them.
                    let s = start / 100 * 100;
                    let mut channels = serde_json::Map::new();
                    channels.insert(channel_id, json!([[s, s + 99], [s + 100, s + 199], [s + 200, s + 299]]));
                    return Next::Gateway(json!({
                        "op": 14,
                        "d": { "guild_id": guild_id, "channels": channels, "typing": true, "activities": true, "threads": false }
                    }));
                }
            }
            SbCmd::Profile { user_id, guild_id } => {
                if !api::is_snowflake(&user_id) || guild_id.as_deref().is_some_and(|g| !api::is_snowflake(g)) {
                    return Next::Continue;
                }
                let ctx = self.clone();
                tokio::spawn(async move {
                    let mut q = vec![("with_mutual_guilds", "true".to_string())];
                    if let Some(g) = &guild_id {
                        q.push(("guild_id", g.clone()));
                    }
                    match ctx.rest.get(&format!("users/{user_id}/profile"), &q).await {
                        Ok(v) => {
                            let Some(user) = v.get("user").and_then(api::user_from) else { return };
                            let up = v.get("user_profile").unwrap_or(&Value::Null);
                            let text = |k: &str| up.get(k).and_then(Value::as_str).filter(|t| !t.is_empty()).map(str::to_string);
                            let banner = text("banner").filter(|h| h.len() <= 80 && h.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'));
                            let member = guild_id
                                .as_deref()
                                .and_then(|g| v.get("guild_member").and_then(|m| api::member_from(m, Some(g))));
                            ctx.want_image("u", &user.id, user.avatar.as_deref());
                            ctx.want_image("ub", &user.id, banner.as_deref());
                            if let Some(m) = &member {
                                ctx.emit(Event::SbMember { member: m.clone(), joined: false });
                            }
                            let mutual_guilds = api::mutual_guilds(&v);
                            let badges = api::badges_from(&v);
                            for hash in badges.iter().filter_map(|b| b.icon.as_deref()) {
                                ctx.want_image("b", hash, Some(hash));
                            }
                            ctx.emit(Event::SbProfile {
                                mutual_guilds,
                                badges,
                                flags: v.get("user").and_then(|u| u.get("public_flags")).and_then(Value::as_u64).unwrap_or(0),
                                user_id,
                                guild_id,
                                bio: text("bio").unwrap_or_default(),
                                pronouns: text("pronouns"),
                                accent_color: up.get("accent_color").and_then(Value::as_u64).map(|c| c.min(0xFF_FFFF) as u32),
                                banner,
                                member,
                                user,
                            });
                        }
                        Err(e) => ctx.fail("sb_profile", e, None),
                    }
                });
            }
            SbCmd::CreateInvite { channel_id, max_age, max_uses } => {
                if !api::is_snowflake(&channel_id) {
                    return Next::Continue;
                }
                let ctx = self.clone();
                tokio::spawn(async move {
                    let body = json!({ "max_age": max_age.unwrap_or(86400).min(604_800 * 5), "max_uses": max_uses.unwrap_or(0).min(100), "temporary": false, "unique": true });
                    match ctx.rest.post(&format!("channels/{channel_id}/invites"), &body).await {
                        Ok(v) => match v.get("code").and_then(Value::as_str).filter(|c| c.len() <= 64 && c.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')) {
                            Some(code) => ctx.emit(Event::SbInvite {
                                channel_id,
                                code: code.to_string(),
                                expires_at: v.get("expires_at").and_then(Value::as_str).map(str::to_string),
                            }),
                            None => ctx.fail("sb_invite", SbError::new("sb_invite", "The instance didn't return an invite."), None),
                        },
                        Err(e) => ctx.fail("sb_invite", e, None),
                    }
                });
            }
            SbCmd::LeaveGuild { guild_id } => {
                if !api::is_snowflake(&guild_id) {
                    return Next::Continue;
                }
                let ctx = self.clone();
                tokio::spawn(async move {
                    match ctx.rest.delete(&format!("users/@me/guilds/{guild_id}")).await {
                        Ok(_) => ctx.emit(Event::SbGuildRemoved { guild_id }),
                        Err(e) => ctx.fail("sb_guild", e, None),
                    }
                });
            }
            SbCmd::UpdateGuild { guild_id, name, description } => {
                if !api::is_snowflake(&guild_id) {
                    return Next::Continue;
                }
                let mut body = serde_json::Map::new();
                if let Some(n) = name.map(|n| n.trim().to_string()) {
                    if n.is_empty() || n.chars().count() > 100 {
                        self.fail("sb_guild", SbError::new("sb_guild", "A server name needs 1 to 100 characters."), None);
                        return Next::Continue;
                    }
                    body.insert("name".into(), json!(n));
                }
                if let Some(d) = description {
                    if d.chars().count() > 300 {
                        self.fail("sb_guild", SbError::new("sb_guild", "The description can be at most 300 characters."), None);
                        return Next::Continue;
                    }
                    body.insert("description".into(), json!(d.trim()));
                }
                if body.is_empty() {
                    return Next::Continue;
                }
                let ctx = self.clone();
                tokio::spawn(async move {
                    match ctx.rest.patch(&format!("guilds/{guild_id}"), &Value::Object(body)).await {
                        Ok(v) => {
                            if let Some(mut g) = api::guild_from(&v) {
                                // The answer may leave these out; keep what the UI has.
                                g.channels = None;
                                if v.get("roles").is_none() {
                                    g.roles = None;
                                }
                                ctx.emit(Event::SbGuild { guild: g });
                            }
                        }
                        Err(e) => ctx.fail("sb_guild", e, None),
                    }
                });
            }
            SbCmd::OpenDm { user_id } => {
                if !api::is_snowflake(&user_id) {
                    return Next::Continue;
                }
                let ctx = self.clone();
                tokio::spawn(async move {
                    match ctx.rest.post("users/@me/channels", &json!({ "recipients": [user_id] })).await {
                        Ok(v) => match api::channel_from(&v, None) {
                            Some(channel) => {
                                for r in &channel.recipients {
                                    ctx.want_image("u", &r.id, r.avatar.as_deref());
                                }
                                ctx.emit(Event::SbDmOpened { channel });
                            }
                            None => ctx.fail("sb_dm", SbError::new("sb_dm", "The instance didn't open the conversation."), None),
                        },
                        Err(e) => ctx.fail("sb_dm", e, None),
                    }
                });
            }
            SbCmd::Send { channel_id, body, client_id, reply_to } => {
                let ctx = self.clone();
                tokio::spawn(async move {
                    let res = if api::is_snowflake(&channel_id) && reply_to.as_deref().is_none_or(api::is_snowflake) {
                        let mut b = json!({ "content": body, "tts": false });
                        if let Some(r) = &reply_to {
                            b["message_reference"] = json!({ "message_id": r, "channel_id": channel_id });
                        }
                        ctx.rest.post(&format!("channels/{channel_id}/messages"), &b).await
                    } else {
                        Err(SbError::new("sb_invalid_input", "Unknown channel."))
                    };
                    match res.map(|v| api::message_from(&v, ctx.me().as_deref())) {
                        Ok(Some(message)) => ctx.emit(Event::SbMessage { message, client_id }),
                        Ok(None) => ctx.emit(Event::Error {
                            code: "sb_send_failed",
                            message: "The instance didn't confirm the message.".into(),
                            client_id,
                            room: Some(channel_id),
                            condition: None,
                        }),
                        Err(e) => ctx.emit(Event::Error {
                            code: "sb_send_failed",
                            message: e.message,
                            client_id,
                            room: Some(channel_id),
                            condition: None,
                        }),
                    }
                });
            }
            SbCmd::History { channel_id, before, around } => {
                let ctx = self.clone();
                tokio::spawn(async move {
                    let bad = |x: &Option<String>| x.as_deref().is_some_and(|b| !api::is_snowflake(b));
                    if !api::is_snowflake(&channel_id) || bad(&before) || bad(&around) {
                        return;
                    }
                    let mut q = vec![("limit", "50".to_string())];
                    if let Some(a) = &around {
                        q.push(("around", a.clone()));
                    } else if let Some(b) = &before {
                        q.push(("before", b.clone()));
                    }
                    match ctx.rest.get(&format!("channels/{channel_id}/messages"), &q).await {
                        Ok(Value::Array(items)) => {
                            let me = ctx.me();
                            let mut messages: Vec<_> = items.iter().filter_map(|m| api::message_from(m, me.as_deref())).collect();
                            messages.sort_by_key(|m| m.id.parse::<u64>().unwrap_or(0));
                            for m in &messages {
                                ctx.want_image("u", &m.author.id, m.author.avatar.as_deref());
                            }
                            // A page around a message says nothing about whether older ones exist.
                            let complete = around.is_none() && items.len() < 50;
                            ctx.emit(Event::SbHistory { complete, channel_id, before, around, messages });
                        }
                        Ok(_) => ctx.emit(Event::SbHistory { complete: around.is_none(), channel_id, before, around, messages: vec![] }),
                        Err(e) => ctx.emit(Event::Error {
                            code: "sb_history",
                            message: e.message,
                            client_id: None,
                            room: Some(channel_id),
                            condition: None,
                        }),
                    }
                });
            }
        }
        Next::Continue
    }
}

async fn keychain<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(f).await.unwrap_or_else(|_| Err(format!("The {} request failed.", crate::keychain::VAULT)))
}

/// Extra attempts a saved sign-in makes before it reports a network error.
const SAVED_RETRIES: u32 = 4;

/// Wait before trying again, before the session exists. `false`: the UI closed it.
/// Other commands can't be served yet and go to `later`; a wake cuts the wait short.
async fn pause(rx: &mut mpsc::Receiver<SbCmd>, d: Duration, later: &mut Vec<SbCmd>) -> bool {
    let until = tokio::time::Instant::now() + d;
    loop {
        match tokio::time::timeout_at(until, rx.recv()).await {
            Err(_) => return true,
            Ok(None) | Ok(Some(SbCmd::Close { .. })) => return false,
            Ok(Some(SbCmd::Wake)) => return true,
            Ok(Some(c)) if later.len() < 2048 => later.push(c),
            Ok(Some(_)) => {}
        }
    }
}

async fn run(origin: Origin, login: String, p: Params, mut rx: mpsc::Receiver<SbCmd>, out: mpsc::UnboundedSender<Event>, kept: Kept) {
    let instance = origin.key.clone();
    let account = crate::keychain::sb_account(&login, &instance);
    let emit = |ev: Event| {
        let _ = out.send(ev);
    };
    let fail = |e: SbError| {
        let _ = out.send(err_event(e));
        let _ = out.send(state(ConnState::Disconnected, None, Some(instance.clone())));
    };
    let token_saved = |saved: bool| Event::SbTokenSaved {
        instance: instance.clone(),
        login: login.to_lowercase(),
        saved,
    };
    let progress = |s: String| {
        let _ = out.send(Event::SbProgress { step: s });
    };

    emit(state(ConnState::Connecting, None, Some(instance.clone())));
    // A saved sign-in is checked first: no need to go online without one.
    let saved_token = if p.use_saved {
        let a = account.clone();
        #[cfg(test)]
        let found: Result<Option<String>, String> = Ok(cache::TEST_TOKENS.lock().unwrap().iter().find(|t| t.0 == a).map(|t| t.1.clone()));
        #[cfg(not(test))]
        let found = if p.keychain { keychain(move || crate::keychain::sb_load(&a)).await } else { Ok(None) };
        match found {
            Ok(Some(t)) => Some(t),
            Ok(None) => {
                emit(token_saved(false));
                return fail(SbError::new(
                    "sb_no_saved",
                    "There is no saved sign-in for this account. Type your password.",
                ));
            }
            Err(m) => return fail(SbError::new("sb_keychain", m)),
        }
    } else {
        None
    };
    // What this account looked like last time shows at once, while the connection comes up.
    let mut shown = false;
    let mut images = HashMap::new();
    if let Some(t) = saved_token.clone() {
        let a = account.clone();
        let found = tokio::task::spawn_blocking(move || {
            let c = cache::Cache::new(&a, &t)?;
            let events = c.replay();
            Some((c, events))
        });
        if let Ok(Some((c, events))) = found.await {
            shown = !events.is_empty();
            if let Ok(s) = c.shown.lock() {
                images.clone_from(&s);
            }
            if let Ok(mut k) = kept.lock() {
                *k = Some(c);
            }
            events.into_iter().for_each(&emit);
        }
    }
    let mut later = vec![];
    let http = match api::http_client() {
        Ok(h) => h,
        Err(e) => return fail(e),
    };
    progress(format!("Looking up {instance}"));
    // A saved sign-in (opening the app) rides out a network that isn't up yet; one typed
    // in by hand reports the problem at once.
    let mut tries = 0;
    let mut delay = Duration::from_secs(2);
    let ep = loop {
        match api::discover(&http, &origin).await {
            Ok(ep) => break ep,
            Err(e) if p.use_saved && e.code == "sb_network" && (shown || tries < SAVED_RETRIES) => {
                tries += 1;
                emit(state(ConnState::Reconnecting, None, Some(instance.clone())));
                if !pause(&mut rx, delay, &mut later).await {
                    return emit(state(ConnState::Disconnected, None, Some(instance.clone())));
                }
                delay = (delay * 2).min(Duration::from_secs(30));
            }
            Err(e) => return fail(e),
        }
    };
    progress(format!(
        "Found the API at {}",
        ep.api.host_str().unwrap_or("the instance")
    ));
    let rest = Rest::new(http, ep, instance.clone());

    let token = if let Some(t) = saved_token {
        progress(format!("Using the sign-in saved in your {}", crate::keychain::VAULT));
        t
    } else {
        progress(format!("Signing in as {login}"));
        let password = p.password;
        let first = rest.login(&login, &password).await;
        drop(password);
        match first {
            Ok(LoginResult::Token(t)) => t,
            Ok(LoginResult::Mfa { ticket }) => {
                progress("Waiting for your authenticator code".into());
                emit(Event::SbMfaRequired {});
                let deadline = tokio::time::Instant::now() + Duration::from_secs(300);
                loop {
                    let cmd = tokio::time::timeout_at(deadline, rx.recv()).await;
                    match cmd {
                        Ok(Some(SbCmd::Mfa(code))) => {
                            let code: String = code.chars().filter(|c| !c.is_whitespace() && *c != '-').collect();
                            match rest.totp(&ticket, &code).await {
                                Ok(t) => break t,
                                Err(e) if e.message.starts_with("The sign-in took too long") => return fail(e),
                                Err(e) => {
                                    emit(err_event(e));
                                    emit(Event::SbMfaRequired {});
                                }
                            }
                        }
                        Ok(Some(SbCmd::Close { .. })) | Ok(None) => {
                            return emit(state(ConnState::Disconnected, None, Some(instance.clone())));
                        }
                        Ok(Some(_)) => {}
                        Err(_) => return fail(SbError::new("sb_mfa", "The sign-in took too long. Start again.")),
                    }
                }
            }
            Err(e) => return fail(e),
        }
    };

    // The instance accepted the password: save the token it gave us, or drop
    // an old one if "Remember" was unticked.
    if p.keychain && !p.use_saved {
        let (a, t) = (account.clone(), p.remember.then(|| token.clone()));
        let c = tokio::task::spawn_blocking(move || {
            cache::forget(&a);
            cache::Cache::new(&a, &t?)
        });
        if let Ok(mut k) = kept.lock() {
            *k = None;
        }
        if let (Ok(Some(c)), Ok(mut k)) = (c.await, kept.lock()) {
            *k = Some(c);
        }
        let (a, t) = (account.clone(), token.clone());
        if p.remember {
            match keychain(move || crate::keychain::sb_store(&a, &t)).await {
                Ok(()) => emit(token_saved(true)),
                Err(m) => emit(Event::error("sb_keychain", m)),
            }
        } else if keychain(move || crate::keychain::sb_forget(&a)).await.is_ok() {
            emit(token_saved(false));
        }
    }

    let mut ctx = Ctx::new(rest.with_token(token), out.clone());
    if p.keychain {
        ctx.vault = Some(account.clone());
    }
    ctx.kept = kept.clone();
    ctx.sent = Arc::new(Mutex::new(images));
    // However this session ends, so does its call.
    let _hang_up = voice::HangUp(ctx.voice.clone());
    for cmd in later {
        // What needs the gateway (a status) is sent again when it opens.
        if let Next::Close { .. } = ctx.handle(cmd) {
            return emit(state(ConnState::Disconnected, None, Some(instance.clone())));
        }
    }
    let wipe = async || {
        if let Some(c) = kept.lock().ok().and_then(|mut k| k.take()) {
            let _ = tokio::task::spawn_blocking(move || c.wipe()).await;
        }
    };
    // Sign out: end the session on the instance and drop the saved token.
    let sign_out = async |ctx: &Ctx| {
        wipe().await;
        ctx.rest.logout().await;
        if p.keychain {
            let a = account.clone();
            if keychain(move || crate::keychain::sb_forget(&a)).await.is_ok() {
                emit(token_saved(false));
            }
        }
    };
    let mut ever_ready = false;
    let mut first_tries = 0;
    let mut backoff = Duration::from_secs(2);
    progress("Connecting to the gateway".into());
    loop {
        let mut ready_now = false;
        let end = gateway::run_once(&ctx, &mut rx, &mut ready_now).await;
        if ready_now {
            ever_ready = true;
            backoff = Duration::from_secs(2);
        }
        match end {
            gateway::End::Closed { logout } => {
                if logout {
                    sign_out(&ctx).await;
                }
                return emit(state(ConnState::Disconnected, None, Some(instance.clone())));
            }
            gateway::End::AuthFailed => {
                wipe().await;
                if p.keychain {
                    let a = account.clone();
                    if keychain(move || crate::keychain::sb_forget(&a)).await.is_ok() {
                        emit(token_saved(false));
                    }
                }
                return fail(SbError::new(
                    "sb_auth",
                    if p.use_saved && !ever_ready {
                        "Your saved sign-in has expired. Type your password to sign in again."
                    } else {
                        "The instance ended this sign-in. Sign in again."
                    },
                ));
            }
            gateway::End::Fatal(e) => return fail(e),
            // Never connected: a typed sign-in reports the problem; a saved one tries a few
            // more times first (the network may still be coming up).
            gateway::End::Retry(e) if !ever_ready && !shown && (!p.use_saved || first_tries >= SAVED_RETRIES) => return fail(e),
            gateway::End::Retry(_) => {
                if !ever_ready {
                    first_tries += 1;
                }
                emit(state(ConnState::Reconnecting, None, Some(instance.clone())));
                let wake = tokio::time::Instant::now() + backoff;
                backoff = (backoff * 2).min(Duration::from_secs(60));
                loop {
                    match tokio::time::timeout_at(wake, rx.recv()).await {
                        Err(_) => break,
                        Ok(None) => return emit(state(ConnState::Disconnected, None, Some(instance.clone()))),
                        Ok(Some(cmd)) => match ctx.handle(cmd) {
                            Next::Close { logout } => {
                                if logout {
                                    sign_out(&ctx).await;
                                }
                                return emit(state(ConnState::Disconnected, None, Some(instance.clone())));
                            }
                            // Back in the app (or on a new network): try now, and start the
                            // back-off over.
                            Next::Wake => {
                                backoff = Duration::from_secs(2);
                                break;
                            }
                            _ => {}
                        },
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod mock_tests;
