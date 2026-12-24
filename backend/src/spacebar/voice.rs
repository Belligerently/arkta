// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Voice: who is in which channel, and the call you are in.
//!
//! Joining goes over the gateway (opcode 4). The instance answers with your own voice state
//! and the address and one-time token of its voice server; [`link`] then makes that
//! connection. Audio is encrypted to the instance's voice server (DTLS-SRTP), not end to
//! end: the server can hear it.
//!
//! The instance doesn't check whether you may join a channel, so the UI must (Connect).

mod link;
#[cfg(test)]
pub(crate) mod mock_server;

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use reqwest::Url;
use serde_json::{Value, json};
use tokio::sync::Notify;
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};

use super::api::{self, SbError};
use super::{Ctx, Next};
use crate::voice::{SOUNDS, devices};
use crate::voice::audio::{Choice, Sound, ToEngine, Tone, Trouble};
use link::{End, Job, News};
use crate::ipc::{Event, SbVoiceState};

/// How long the instance has to name its voice server.
const SERVER_WAIT: Duration = Duration::from_secs(10);
/// When it hasn't by now, leave and join again: it says nothing to someone it thinks is
/// already there.
const ASK_AGAIN: Duration = Duration::from_secs(4);
/// Times to reconnect in a row before giving up.
const TRIES: u32 = 5;
/// People in voice whose names are looked up after connecting, at most.
const LOOK_UP: usize = 60;

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Target {
    pub guild_id: Option<String>,
    pub channel_id: String,
}

impl Target {
    /// What the voice server calls this call: the server, or the conversation.
    pub fn server_id(&self) -> &str {
        self.guild_id.as_deref().unwrap_or(&self.channel_id)
    }
}

#[derive(Default)]
struct Inner {
    /// The call you asked to be in.
    want: Option<Target>,
    muted: bool,
    deafened: bool,
    /// This gateway connection's session id (the voice server asks for it).
    session: Option<String>,
    /// Counts joins and reconnects, so a late timer or connection knows it is stale.
    round: u64,
    /// We left only to join again: the "left" that comes back isn't the end of the call.
    rejoining: bool,
    /// The connection to the voice server.
    link: Option<tokio::task::AbortHandle>,
    /// Reaches the call's sound.
    sound: Option<UnboundedSender<ToEngine>>,
    devices: Choice,
    /// Reconnects since the call last worked.
    tries: u32,
    /// How loud you want people (1: as they come).
    volumes: HashMap<String, f32>,
    /// Where everyone is, by user.
    who: HashMap<String, SbVoiceState>,
}

/// Percent as a factor. Twice as loud is the most the UI offers.
fn gain(percent: u32) -> f32 {
    percent.min(200) as f32 / 100.0
}

impl Inner {
    fn play(&self, tone: Tone) {
        if let Some(s) = self.sound.as_ref().filter(|_| SOUNDS.load(Ordering::Relaxed)) {
            let _ = s.send(ToEngine::Tone(tone));
        }
    }

    fn unlink(&mut self) {
        if let Some(l) = self.link.take() {
            l.abort();
        }
        self.sound = None;
    }
}

#[derive(Default)]
pub(crate) struct Voice {
    inner: Mutex<Inner>,
    /// Requests for the gateway that didn't start with a command.
    requests: Mutex<VecDeque<Value>>,
    asked: Notify,
}

/// Ends the call when dropped.
pub(crate) struct HangUp(pub Arc<Voice>);

impl Drop for HangUp {
    fn drop(&mut self) {
        let mut i = self.0.lock();
        i.want = None;
        i.round += 1;
        i.unlink();
    }
}

impl Voice {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The next thing to tell the gateway (safe to drop while waiting).
    pub async fn next_request(&self) -> Value {
        loop {
            let asked = self.asked.notified();
            if let Some(v) = self.requests.lock().ok().and_then(|mut r| r.pop_front()) {
                return v;
            }
            asked.await;
        }
    }

    fn request(&self, v: Value) {
        if let Ok(mut r) = self.requests.lock() {
            r.push_back(v);
        }
        self.asked.notify_one();
    }
}

/// Opcode 4: where you are in voice (nowhere without a target), muted or deafened.
fn place(t: Option<&Target>, muted: bool, deafened: bool) -> Value {
    json!({
        "op": 4,
        "d": {
            "guild_id": t.and_then(|t| t.guild_id.as_deref()),
            "channel_id": t.map(|t| t.channel_id.as_str()),
            "self_mute": muted || deafened,
            "self_deaf": deafened,
            "self_video": false,
        }
    })
}

/// The voice server's address: `host`, `host:port`, or a whole URL. Encrypted, except on this
/// machine. A server without voice names itself (Spacebar's default is 127.0.0.1:3004).
fn voice_url(endpoint: &str, gateway: &Url) -> Result<Url, SbError> {
    let bad = || SbError::new("sb_voice", "The instance gave a voice address Arkta can't use.");
    let e = endpoint.trim();
    let rest = e.split_once("://").map_or(e, |(_, r)| r);
    let host = Url::parse(&format!("wss://{rest}")).map_err(|_| bad())?;
    let local = host.host_str().is_some_and(api::is_loopback_host);
    if local && !gateway.host_str().is_some_and(api::is_loopback_host) {
        return Err(SbError::new("sb_voice", "This instance hasn't set up voice."));
    }
    // Plain only when it says so, or when everything is on this machine anyway.
    let plain = e.starts_with("ws://") || e.starts_with("http://") || (local && !e.contains("://"));
    let mut url = Url::parse(&format!("{}://{rest}", if plain { "ws" } else { "wss" })).map_err(|_| bad())?;
    api::check_secure(&url)?;
    url.set_query(Some("v=9"));
    url.set_fragment(None);
    Ok(url)
}

fn state_from(d: &Value, guild_id: Option<&str>) -> Option<SbVoiceState> {
    let id = |k: &str| d.get(k).and_then(Value::as_str).filter(|i| api::is_snowflake(i)).map(str::to_string);
    let on = |k: &str| d.get(k).and_then(Value::as_bool).unwrap_or(false);
    Some(SbVoiceState {
        user_id: id("user_id")?,
        guild_id: id("guild_id").or_else(|| guild_id.map(str::to_string)),
        channel_id: id("channel_id"),
        muted: on("self_mute") || on("mute") || on("suppress"),
        deafened: on("self_deaf") || on("deaf"),
    })
}

impl Ctx {
    fn say(&self, state: &'static str, t: Option<&Target>, error: Option<String>) {
        self.emit(Event::SbVoice {
            state,
            guild_id: t.and_then(|t| t.guild_id.clone()),
            channel_id: t.map(|t| t.channel_id.clone()),
            error,
        });
    }

    pub(crate) fn voice_join(&self, guild_id: Option<String>, channel_id: String, muted: bool, deafened: bool) -> Next {
        if !api::is_snowflake(&channel_id) || guild_id.as_deref().is_some_and(|g| !api::is_snowflake(g)) {
            return Next::Continue;
        }
        let t = Target { guild_id, channel_id };
        let round = {
            let mut i = self.voice.lock();
            if i.want.as_ref() == Some(&t) {
                return Next::Continue;
            }
            i.unlink();
            i.want = Some(t.clone());
            (i.muted, i.deafened) = (muted, deafened);
            i.rejoining = false;
            i.tries = 0;
            i.round += 1;
            i.round
        };
        self.say("joining", Some(&t), None);
        self.expect_server(round);
        Next::Gateway(place(Some(&t), muted, deafened))
    }

    pub(crate) fn voice_leave(&self) -> Next {
        self.end_voice(None);
        Next::Gateway(place(None, false, false))
    }

    pub(crate) fn voice_mute(&self, muted: bool, deafened: bool) -> Next {
        let mut i = self.voice.lock();
        (i.muted, i.deafened) = (muted, deafened);
        if let Some(s) = &i.sound {
            let _ = s.send(ToEngine::Quiet { muted, deafened });
        }
        match &i.want {
            Some(t) => Next::Gateway(place(Some(t), muted, deafened)),
            None => Next::Continue,
        }
    }

    /// The call is over here, whatever the instance thinks.
    fn end_voice(&self, error: Option<String>) {
        let was = {
            let mut i = self.voice.lock();
            i.unlink();
            i.round += 1;
            i.rejoining = false;
            i.want.take()
        };
        if was.is_some() || error.is_some() {
            self.say("idle", None, error);
        }
    }

    /// No answer about a voice server: the channel is full, or the instance has no voice.
    fn expect_server(&self, round: u64) {
        let ctx = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(ASK_AGAIN).await;
            if !ctx.waits_for_server(round) {
                return;
            }
            ctx.ask_again();
            tokio::time::sleep(SERVER_WAIT - ASK_AGAIN).await;
            if ctx.waits_for_server(round) {
                ctx.end_voice(Some("The instance didn't let you in. The channel may be full, or voice may be off there.".into()));
                ctx.voice.request(place(None, false, false));
            }
        });
    }

    fn waits_for_server(&self, round: u64) -> bool {
        let i = self.voice.lock();
        i.round == round && i.link.is_none() && i.want.is_some()
    }

    /// Leave, then join the same call again.
    fn ask_again(&self) {
        let mut i = self.voice.lock();
        let Some(t) = i.want.clone() else { return };
        i.rejoining = true;
        self.voice.request(place(None, false, false));
        self.voice.request(place(Some(&t), i.muted, i.deafened));
    }

    pub(crate) fn voice_use(&self, input: Option<String>, output: Option<String>) {
        let mut i = self.voice.lock();
        i.devices = Choice { input, output };
        if let Some(s) = &i.sound {
            let _ = s.send(ToEngine::Devices(i.devices.clone()));
        }
    }

    pub(crate) fn voice_volumes(&self, percent: HashMap<String, u32>) {
        let mut i = self.voice.lock();
        i.volumes = percent.into_iter().filter(|(u, _)| api::is_snowflake(u)).take(500).map(|(u, p)| (u, gain(p))).collect();
    }

    pub(crate) fn voice_volume(&self, user: String, percent: u32) {
        let mut i = self.voice.lock();
        if let Some(s) = &i.sound {
            let _ = s.send(ToEngine::Person { user: user.clone(), gain: gain(percent) });
        }
        i.volumes.insert(user, gain(percent));
    }

    /// Someone's place in voice, as now known; and a small sound when they come into your
    /// call or leave it.
    fn place_of(&self, v: &SbVoiceState) {
        let mut i = self.voice.lock();
        let was = i.who.get(&v.user_id).and_then(|w| w.channel_id.clone());
        if v.channel_id.is_some() && (i.who.len() < 5000 || was.is_some()) {
            i.who.insert(v.user_id.clone(), v.clone());
        } else {
            i.who.remove(&v.user_id);
        }
        let Some(here) = i.want.as_ref().map(|t| t.channel_id.clone()) else { return };
        let tone = match (was.as_ref() == Some(&here), v.channel_id.as_ref() == Some(&here)) {
            (false, true) => Tone::Join,
            (true, false) => Tone::Leave,
            _ => return,
        };
        if self.me().as_deref() != Some(v.user_id.as_str()) {
            i.play(tone);
        }
    }

    /// A gateway connection is up. In a call, the instance has to hear about it again: it
    /// drops people from voice with the connection they joined on.
    pub(crate) fn voice_ready(&self, session: Option<&str>) {
        let mut i = self.voice.lock();
        i.session = session.map(str::to_string);
        let Some(t) = i.want.clone() else { return };
        i.unlink();
        i.rejoining = true;
        i.round += 1;
        let round = i.round;
        self.voice.request(place(Some(&t), i.muted, i.deafened));
        drop(i);
        self.say("reconnecting", Some(&t), None);
        self.expect_server(round);
    }

    /// READY_SUPPLEMENTAL: everyone in voice in your servers.
    pub(crate) fn voice_states(&self, d: &Value) {
        let guilds = d.get("guilds").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
        let mut states = vec![];
        for g in guilds {
            let gid = g.get("id").and_then(Value::as_str).filter(|i| api::is_snowflake(i));
            let list = g.get("voice_states").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
            states.extend(list.iter().filter_map(|v| state_from(v, gid)).filter(|v| v.channel_id.is_some()));
        }
        states.truncate(2000);
        {
            // Calls in direct messages aren't in here: keep who is in yours.
            let mut i = self.voice.lock();
            let here = i.want.as_ref().filter(|t| t.guild_id.is_none()).map(|t| t.channel_id.clone());
            if here.is_some() {
                states.extend(i.who.values().filter(|v| v.channel_id == here).cloned());
            }
            i.who = states.iter().map(|v| (v.user_id.clone(), v.clone())).collect();
        }
        // Only ids come with these: ask who they are.
        for v in states.iter().filter(|v| self.me().as_deref() != Some(v.user_id.as_str())).take(LOOK_UP) {
            let Some(gid) = v.guild_id.clone() else { continue };
            let (ctx, uid) = (self.clone(), v.user_id.clone());
            tokio::spawn(async move {
                let _permit = ctx.fetches.acquire().await.ok()?;
                let m = ctx.rest.get(&format!("guilds/{gid}/members/{uid}"), &[]).await.ok()?;
                let member = api::member_from(&m, Some(&gid))?;
                ctx.want_image("u", &member.user.id, member.user.avatar.as_deref());
                ctx.emit(Event::SbMember { member, joined: false });
                Some(())
            });
        }
        self.emit(Event::SbVoiceStates { states });
    }

    pub(crate) fn voice_state(&self, d: &Value) {
        let Some(v) = state_from(d, None) else { return };
        if let Some(member) = d.get("member").and_then(|m| api::member_from(m, v.guild_id.as_deref())).filter(|m| m.user.id == v.user_id) {
            self.want_image("u", &member.user.id, member.user.avatar.as_deref());
            self.emit(Event::SbMember { member, joined: false });
        }
        if self.me().as_deref() == Some(v.user_id.as_str()) {
            self.my_voice_state(&v, d.get("session_id").and_then(Value::as_str));
        }
        self.place_of(&v);
        self.emit(Event::SbVoiceState { state: v });
    }

    fn my_voice_state(&self, v: &SbVoiceState, session: Option<&str>) {
        let mut i = self.voice.lock();
        let Some(want) = i.want.clone() else { return };
        let elsewhere = session.is_some() && session != i.session.as_deref();
        match &v.channel_id {
            Some(_) if elsewhere => {
                drop(i);
                self.end_voice(Some("You joined a call on another device, so this one ended.".into()));
            }
            Some(c) => {
                i.rejoining = false;
                // A moderator moved you.
                if *c != want.channel_id && v.guild_id == want.guild_id {
                    let t = Target { channel_id: c.clone(), ..want };
                    i.want = Some(t.clone());
                    drop(i);
                    self.say("connecting", Some(&t), None);
                }
            }
            // Left on this connection without asking to.
            None if !elsewhere && !i.rejoining && i.link.is_some() => {
                drop(i);
                self.end_voice(Some("You were disconnected from the call.".into()));
            }
            None => {}
        }
    }

    /// The instance named its voice server: connect to it.
    pub(crate) fn voice_server(&self, d: &Value) {
        let text = |k: &str| d.get(k).and_then(Value::as_str).filter(|t| !t.is_empty() && t.len() <= 500);
        let (Some(token), Some(endpoint)) = (text("token"), text("endpoint")) else { return };
        let (target, session, round) = {
            let mut i = self.voice.lock();
            let (Some(t), Some(s)) = (i.want.clone(), i.session.clone()) else { return };
            let about = text("guild_id").or_else(|| text("channel_id"));
            if about.is_some_and(|a| a != t.server_id()) {
                return;
            }
            i.unlink();
            i.round += 1;
            (t, s, i.round)
        };
        let Some(me) = self.me() else { return };
        let url = match voice_url(endpoint, &self.rest.ep.gateway) {
            Ok(u) => u,
            Err(e) => {
                self.end_voice(Some(e.message));
                self.voice.request(place(None, false, false));
                return;
            }
        };
        self.say(if self.voice.lock().tries > 0 { "reconnecting" } else { "connecting" }, Some(&target), None);
        let job = Job { url, server_id: target.server_id().to_string(), user_id: me, session_id: session, token: token.to_string() };
        let ctx = self.clone();
        let (sound_tx, sound_rx) = unbounded_channel();
        for (user, gain) in &self.voice.lock().volumes {
            let _ = sound_tx.send(ToEngine::Person { user: user.clone(), gain: *gain });
        }
        let task = tokio::spawn(async move { ctx.in_call(round, job, sound_rx).await });
        let mut i = self.voice.lock();
        if i.round == round {
            i.link = Some(task.abort_handle());
            i.sound = Some(sound_tx);
        } else {
            task.abort();
        }
    }

    /// One connection to the voice server, start to end.
    async fn in_call(&self, round: u64, job: Job, settings: tokio::sync::mpsc::UnboundedReceiver<ToEngine>) {
        let (news_tx, mut news_rx) = unbounded_channel();
        let (sound_tx, sound_rx) = unbounded_channel();
        let ctx = self.clone();
        let start = move || {
            let i = ctx.voice.lock();
            Sound::start(devices::system, i.devices.clone(), i.muted, i.deafened, sound_tx)
        };
        let mut connected: Option<std::time::Instant> = None;
        let run = link::run(job, start, sound_rx, settings, news_tx);
        tokio::pin!(run);
        let end = loop {
            tokio::select! {
                end = &mut run => break end,
                Some(n) = news_rx.recv() => match n {
                    News::Connected => {
                        connected = Some(std::time::Instant::now());
                        let t = {
                            let i = self.voice.lock();
                            i.play(Tone::Join);
                            i.want.clone()
                        };
                        self.say("connected", t.as_ref(), None);
                    }
                    // In a server the instance says so itself; about direct messages it can forget.
                    News::Left { user_id } => {
                        if self.voice.lock().want.as_ref().is_some_and(|t| t.guild_id.is_none()) && self.me().as_deref() != Some(user_id.as_str()) {
                            let v = SbVoiceState { user_id, guild_id: None, channel_id: None, muted: false, deafened: false };
                            self.place_of(&v);
                            self.emit(Event::SbVoiceState { state: v });
                        }
                    }
                    News::Speaking { user_id, on } => self.emit(Event::SbSpeaking { user_id, on }),
                    News::Trouble(t) => self.emit(Event::SbVoiceTrouble { what: match t {
                        Trouble::NoMicrophone => "no_microphone",
                        Trouble::NoSpeakers => "no_speakers",
                        Trouble::SilentMicrophone => "silent_microphone",
                    } }),
                },
            }
        };
        self.link_ended(round, end, connected.is_some_and(|t| t.elapsed() > Duration::from_secs(60)));
    }

    /// The voice connection is gone: try again, or say why the call is over.
    fn link_ended(&self, round: u64, end: End, worked: bool) {
        let (target, tries, round) = {
            let mut i = self.voice.lock();
            if i.round != round {
                return;
            }
            let Some(t) = i.want.clone() else { return };
            i.link = None;
            i.sound = None;
            i.tries = if worked { 1 } else { i.tries + 1 };
            i.round += 1;
            (t, i.tries, i.round)
        };
        let why = match end {
            End::Lost(_) if tries <= TRIES => {
                self.say("reconnecting", Some(&target), None);
                let ctx = self.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(400) * tries * tries).await;
                    if ctx.waits_for_server(round) {
                        ctx.ask_again();
                        ctx.expect_server(round);
                    }
                });
                return;
            }
            End::Lost(m) | End::Over(m) => m,
        };
        self.end_voice(Some(why));
        self.voice.request(place(None, false, false));
    }
}
