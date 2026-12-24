// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Voice calls with one person: Jingle (XEP-0166) with RTP audio (XEP-0167) over ICE
//! (XEP-0176) and DTLS-SRTP (XEP-0320). Every device rings first (XEP-0353), so nothing about
//! your network is told to anyone before you answer. The server's STUN and TURN servers come
//! from XEP-0215. The connection itself is `voice/peer.rs`.
//!
//! Elements are built and read with minidom: xmpp-parsers 0.23 has Jingle types, but keeps
//! some of their fields to itself and refuses elements it doesn't know, which other apps send.
//! The tests check what we build against those types.
//!
//! Only sound: a video call is answered with the picture turned off.

use super::*;
use crate::voice::audio::{Choice, Sound, ToEngine, Tone, Trouble};
use crate::voice::devices;
use crate::voice::peer::{Hello, Helper, Peer, PeerNews, Remote, ToPeer};
use tokio::sync::mpsc::UnboundedSender;
use tokio_xmpp::minidom::rxml::NcName;

const NS_JMI: &str = "urn:xmpp:jingle-message:0";
const NS_JINGLE: &str = "urn:xmpp:jingle:1";
const NS_RTP: &str = "urn:xmpp:jingle:apps:rtp:1";
const NS_RTP_INFO: &str = "urn:xmpp:jingle:apps:rtp:info:1";
const NS_ICE: &str = "urn:xmpp:jingle:transports:ice-udp:1";
const NS_DTLS: &str = "urn:xmpp:jingle:apps:dtls:0";
const NS_GROUP: &str = "urn:xmpp:jingle:apps:grouping:0";
const NS_SSMA: &str = "urn:xmpp:jingle:apps:rtp:ssma:0";
const NS_HDREXT: &str = "urn:xmpp:jingle:apps:rtp:rtp-hdrext:0";
const NS_EXTDISCO: &str = "urn:xmpp:extdisco:2";
const NS_JINGLE_ERRORS: &str = "urn:xmpp:jingle:errors:1";
const LEVEL: &str = "urn:ietf:params:rtp-hdrext:ssrc-audio-level";

/// What we tell others we can do (disco).
pub(super) const FEATURES: [&str; 8] = [
    NS_JINGLE,
    NS_RTP,
    "urn:xmpp:jingle:apps:rtp:audio",
    NS_ICE,
    NS_DTLS,
    NS_GROUP,
    NS_HDREXT,
    NS_JMI,
];

/// Our numbers for Opus and the volume header.
const OPUS: u8 = 111;
const LEVEL_ID: u8 = 1;
/// Nobody answered.
const RING_FOR: Duration = Duration::from_secs(60);
/// The other side stops first; this is for when its "never mind" got lost.
const RINGS_FOR: Duration = Duration::from_secs(75);
/// From picking up to agreeing on the details.
const AGREE_FOR: Duration = Duration::from_secs(25);
/// A call this old is a call you missed.
const STALE_MS: u64 = 60_000;
const MAX_CANDIDATES: usize = 60;

fn nc(n: &'static str) -> NcName {
    NcName::try_from(n).expect("valid XML name")
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Stage {
    /// We call; nothing rings yet as far as we know.
    Calling,
    /// It rings there.
    Ringing,
    /// They call.
    Incoming,
    /// Someone picked up; the details are on their way.
    Agreeing,
    /// Both have the details; the sound connects by itself.
    Connecting,
    Connected,
}

pub(super) struct Call {
    sid: String,
    peer: BareJid,
    /// The device we talk to, once known.
    full: Option<Jid>,
    /// We called.
    out: bool,
    stage: Stage,
    since: Instant,
    muted: bool,
    deafened: bool,
    devices: Choice,
    /// They called with this already, without ringing first or before we picked up.
    offer: Option<Offer>,
    /// They wanted a picture too.
    video: bool,
    to_peer: Option<UnboundedSender<ToPeer>>,
    task: Option<tokio::task::AbortHandle>,
    /// Their candidates from before our side was ready.
    early: Vec<String>,
    helpers: Vec<Helper>,
    /// The name of the sound in the session, and who made it.
    content: (String, String),
    /// Our own details, for candidates that come later.
    hello: Option<Hello>,
}

impl Drop for Call {
    fn drop(&mut self) {
        if let Some(t) = &self.task {
            t.abort();
        }
    }
}

/// What a session-initiate or session-accept says about the sound.
#[derive(Debug, Clone, PartialEq)]
struct Offer {
    name: String,
    creator: String,
    pt: u8,
    level: Option<u8>,
    ufrag: String,
    pwd: String,
    hash: String,
    print: Vec<u8>,
    setup: String,
    candidates: Vec<String>,
    /// The other contents (video): refused by keeping them switched off.
    others: Vec<Element>,
}

// ───────────── reading ─────────────

fn token(s: &str, max: usize) -> bool {
    !s.is_empty() && s.len() <= max && s.chars().all(|c| c.is_ascii_graphic())
}

/// One `<candidate/>` as an SDP line.
fn candidate_line(c: &Element) -> Option<String> {
    if !c.is("candidate", NS_ICE) || c.attr("component").is_some_and(|n| n != "1") {
        return None;
    }
    let num = |k: &str| c.attr(k)?.parse::<u64>().ok();
    let ip: std::net::IpAddr = c.attr("ip")?.parse().ok()?;
    let proto = c.attr("protocol")?.to_ascii_lowercase();
    let kind = c.attr("type").filter(|t| ["host", "srflx", "prflx", "relay"].contains(t))?;
    let foundation = c.attr("foundation").filter(|f| token(f, 32))?;
    let (port, prio) = (u16::try_from(num("port")?).ok()?, u32::try_from(num("priority")?).ok()?);
    (proto == "udp").then(|| format!("candidate:{foundation} 1 udp {prio} {ip} {port} typ {kind}"))
}

/// One SDP line as a `<candidate/>`.
fn candidate_element(line: &str, id: String) -> Option<Element> {
    let p: Vec<&str> = line.strip_prefix("candidate:")?.split_whitespace().collect();
    if p.len() < 8 || p[6] != "typ" {
        return None;
    }
    let mut e = Element::builder("candidate", NS_ICE)
        .attr(nc("foundation"), p[0])
        .attr(nc("component"), p[1])
        .attr(nc("protocol"), p[2].to_ascii_lowercase())
        .attr(nc("priority"), p[3])
        .attr(nc("ip"), p[4])
        .attr(nc("port"), p[5])
        .attr(nc("type"), p[7])
        .attr(nc("generation"), "0")
        .attr(nc("network"), "0")
        .attr(nc("id"), id);
    // Where it was seen from says nothing useful, but some apps want it.
    if let (Some(a), Some(b)) = (p.iter().position(|w| *w == "raddr"), p.iter().position(|w| *w == "rport")) {
        e = e.attr(nc("rel-addr"), *p.get(a + 1)?).attr(nc("rel-port"), *p.get(b + 1)?);
    }
    Some(e.build())
}

fn hex(s: &str) -> Option<Vec<u8>> {
    let v: Option<Vec<u8>> = s.trim().split(':').map(|b| (b.len() == 2).then(|| u8::from_str_radix(b, 16).ok())?).collect();
    v.filter(|v| (20..=64).contains(&v.len()))
}

/// The sound in a session: only Opus, encrypted, over ICE.
fn read_offer(j: &Element) -> Option<Offer> {
    let contents: Vec<&Element> = j.children().filter(|c| c.is("content", NS_JINGLE)).take(8).collect();
    let audio = contents.iter().find(|c| c.get_child("description", NS_RTP).and_then(|d| d.attr("media")) == Some("audio"))?;
    let name = audio.attr("name").filter(|n| token(n, 64))?.to_string();
    let creator = audio.attr("creator").filter(|c| *c == "responder").unwrap_or("initiator").to_string();
    let d = audio.get_child("description", NS_RTP)?;
    let pt = d
        .children()
        .filter(|p| p.is("payload-type", NS_RTP))
        .find(|p| p.attr("name").is_some_and(|n| n.eq_ignore_ascii_case("opus")) && p.attr("clockrate").is_none_or(|r| r == "48000"))?
        .attr("id")?
        .parse::<u8>()
        .ok()
        .filter(|n| *n < 128)?;
    let level = d.children().filter(|h| h.is("rtp-hdrext", NS_HDREXT) && h.attr("uri") == Some(LEVEL)).find_map(|h| h.attr("id")?.parse::<u8>().ok()).filter(|n| (1..=14).contains(n));
    // With everything in one stream, the details may only be on the first content.
    let (t, f) = std::iter::once(audio).chain(&contents).find_map(|c| {
        let t = c.get_child("transport", NS_ICE)?;
        Some((t, t.get_child("fingerprint", NS_DTLS)?))
    })?;
    Some(Offer {
        name,
        creator,
        pt,
        level,
        ufrag: t.attr("ufrag").filter(|u| token(u, 256))?.into(),
        pwd: t.attr("pwd").filter(|u| token(u, 256))?.into(),
        hash: f.attr("hash").filter(|h| ["sha-256", "sha-384", "sha-512"].contains(&h.to_ascii_lowercase().as_str()))?.to_ascii_lowercase(),
        print: hex(&f.text())?,
        setup: f.attr("setup").unwrap_or("actpass").into(),
        candidates: t.children().filter_map(candidate_line).take(MAX_CANDIDATES).collect(),
        others: contents.iter().filter(|c| !std::ptr::eq(**c, *audio)).map(|c| (*c).clone()).collect(),
    })
}

/// The `<reason/>` of a goodbye.
fn reason_of(e: &Element) -> Option<&str> {
    e.get_child("reason", NS_JINGLE)?.children().find(|c| c.name() != "text").map(|c| c.name())
}

/// The STUN and TURN servers in an answer to XEP-0215 (over UDP: Arkta speaks no other).
fn read_helpers(payload: &Element) -> Vec<Helper> {
    let usable = |s: &&Element| s.is("service", NS_EXTDISCO) && s.attr("transport").is_none_or(|t| t.eq_ignore_ascii_case("udp"));
    let mut v: Vec<Helper> = payload
        .children()
        .filter(usable)
        .filter_map(|s| {
            let host = s.attr("host").filter(|h| token(h, 253))?.to_string();
            let port = s.attr("port").and_then(|p| p.parse().ok()).unwrap_or(3478);
            let relay = match s.attr("type")? {
                "turn" => Some((s.attr("username").filter(|u| u.len() <= 512)?.to_string(), s.attr("password").filter(|p| p.len() <= 512)?.to_string())),
                "stun" => None,
                _ => return None,
            };
            Some(Helper { host, port, relay })
        })
        .take(12)
        .collect();
    // A relay also says what our address looks like: ask those first.
    v.sort_by_key(|h| h.relay.is_none());
    v
}

// ───────────── writing ─────────────

fn jmi(kind: &'static str, sid: &str) -> Element {
    let mut e = Element::builder(kind, NS_JMI).attr(nc("id"), sid);
    if kind == "propose" {
        e = e.append(Element::builder("description", NS_RTP).attr(nc("media"), "audio").build());
    }
    e.build()
}

fn jmi_with(kind: &'static str, sid: &str, reason: &'static str) -> Element {
    Element::builder(kind, NS_JMI).attr(nc("id"), sid).append(reason_element(reason)).build()
}

fn reason_element(reason: &'static str) -> Element {
    Element::builder("reason", NS_JINGLE).append(Element::builder(reason, NS_JINGLE).build()).build()
}

fn jingle(action: &str, sid: &str) -> tokio_xmpp::minidom::ElementBuilder {
    Element::builder("jingle", NS_JINGLE).attr(nc("action"), action).attr(nc("sid"), sid)
}

fn transport(h: &Hello, setup: Option<&str>, candidates: Vec<Element>) -> Element {
    let mut t = Element::builder("transport", NS_ICE).attr(nc("ufrag"), h.ufrag.as_str()).attr(nc("pwd"), h.pwd.as_str());
    if let Some(setup) = setup {
        let print = h.print.iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(":");
        t = t.append(Element::builder("fingerprint", NS_DTLS).attr(nc("hash"), "sha-256").attr(nc("setup"), setup).append(print).build());
    }
    t.append_all(candidates).build()
}

fn opus(pt: u8) -> Element {
    let param = |k: &str, v: &str| Element::builder("parameter", NS_RTP).attr(nc("name"), k).attr(nc("value"), v).build();
    Element::builder("payload-type", NS_RTP)
        .attr(nc("id"), pt.to_string())
        .attr(nc("name"), "opus")
        .attr(nc("clockrate"), "48000")
        .attr(nc("channels"), "2")
        .append(param("minptime", "10"))
        .append(param("useinbandfec", "1"))
        .build()
}

fn content(name: &str, creator: &str, h: &Hello, pt: u8, level: Option<u8>, setup: &str) -> Element {
    let ssma = |k: &str, v: String| Element::builder("parameter", NS_SSMA).attr(nc("name"), k).attr(nc("value"), v).build();
    let mut d = Element::builder("description", NS_RTP).attr(nc("media"), "audio").append(opus(pt)).append(Element::builder("rtcp-mux", NS_RTP).build());
    if let Some(id) = level {
        d = d.append(Element::builder("rtp-hdrext", NS_HDREXT).attr(nc("id"), id.to_string()).attr(nc("uri"), LEVEL).build());
    }
    // A made-up name for the stream: new in every call.
    let stream = format!("arkta{:08x}", h.ssrc);
    d = d.append(
        Element::builder("source", NS_SSMA)
            .attr(nc("ssrc"), h.ssrc.to_string())
            .append(ssma("cname", stream.clone()))
            .append(ssma("msid", format!("{stream} {stream}a")))
            .build(),
    );
    Element::builder("content", NS_JINGLE)
        .attr(nc("name"), name)
        .attr(nc("creator"), creator)
        .attr(nc("senders"), "both")
        .append(d.build())
        .append(transport(h, Some(setup), vec![]))
        .build()
}

/// A content we can't do, switched off: some apps only take an answer that names them all.
fn switched_off(c: &Element, h: &Hello, setup: &str) -> Option<Element> {
    let d = c.get_child("description", NS_RTP)?;
    let mut out = Element::builder("description", NS_RTP).attr(nc("media"), d.attr("media")?);
    for p in d.children().filter(|p| p.is("payload-type", NS_RTP)).take(40) {
        out = out.append(p.clone());
    }
    out = out.append(Element::builder("rtcp-mux", NS_RTP).build());
    Some(
        Element::builder("content", NS_JINGLE)
            .attr(nc("name"), c.attr("name").filter(|n| token(n, 64))?)
            .attr(nc("creator"), c.attr("creator").unwrap_or("initiator"))
            .attr(nc("senders"), "none")
            .append(out.build())
            .append(transport(h, Some(setup), vec![]))
            .build(),
    )
}

fn group(names: &[&str]) -> Element {
    Element::builder("group", NS_GROUP)
        .attr(nc("semantics"), "BUNDLE")
        .append_all(names.iter().map(|n| Element::builder("content", NS_GROUP).attr(nc("name"), *n).build()))
        .build()
}

fn initiate(sid: &str, us: &str, h: &Hello) -> Element {
    jingle("session-initiate", sid).attr(nc("initiator"), us).append(content("0", "initiator", h, OPUS, Some(LEVEL_ID), "actpass")).append(group(&["0"])).build()
}

fn accept(sid: &str, us: &str, o: &Offer, h: &Hello) -> Element {
    let setup = if o.setup == "active" { "passive" } else { "active" };
    let off: Vec<Element> = o.others.iter().filter_map(|c| switched_off(c, h, setup)).collect();
    let names: Vec<&str> = std::iter::once(o.name.as_str()).chain(off.iter().filter_map(|c| c.attr("name"))).collect();
    let g = group(&names);
    jingle("session-accept", sid).attr(nc("responder"), us).append(content(&o.name, &o.creator, h, o.pt, o.level, setup)).append_all(off.clone()).append(g).build()
}

fn trouble_name(t: Trouble) -> &'static str {
    match t {
        Trouble::NoMicrophone => "no_microphone",
        Trouble::NoSpeakers => "no_speakers",
        Trouble::SilentMicrophone => "silent_microphone",
    }
}

impl Ctx {
    fn say_call(&self, state: &'static str, c: &Call, error: Option<String>) {
        self.emit(Event::XCall { state, jid: c.peer.to_string(), incoming: !c.out, video: c.video, error });
    }

    async fn send_jmi(&self, stream: &mut StanzaStream, to: Jid, payload: Element) {
        let mut m = Message::new_with_type(MessageType::Chat, Some(to)).with_payloads(vec![payload, extras::store_hint()]);
        m.id = Some(tokio_xmpp::parsers::message::Id(format!("call-{:016x}", rand::random::<u64>())));
        self.send(stream, m).await;
    }

    async fn send_jingle(&mut self, stream: &mut StanzaStream, to: Jid, payload: Element, what: &'static str) {
        let sid = payload.attr("sid").unwrap_or_default().to_string();
        self.iq(stream, "call", |id| Iq::Set { from: None, to: Some(to), id, payload }, Pending::Call { sid, what }).await;
    }

    fn own_full(&self) -> String {
        self.bound.clone().unwrap_or_else(|| self.own.to_string())
    }

    async fn ask_helpers(&mut self, stream: &mut StanzaStream) {
        let domain = Jid::from(BareJid::from_parts(None, self.own.domain()));
        let q = Element::builder("services", NS_EXTDISCO).build();
        self.iq(stream, "ext", |id| Iq::Get { from: None, to: Some(domain), id, payload: q }, Pending::CallHelpers).await;
    }

    pub(super) fn on_call_helpers(&mut self, payload: Option<Element>) {
        let list = payload.as_ref().map(read_helpers).unwrap_or_default();
        if let Some(c) = &mut self.call {
            if let Some(p) = &c.to_peer {
                let _ = p.send(ToPeer::Helpers(list.clone()));
            }
            c.helpers = list;
        }
    }

    fn new_call(&self, sid: String, peer: BareJid, out: bool, stage: Stage) -> Call {
        Call {
            sid,
            peer,
            full: None,
            out,
            stage,
            since: Instant::now(),
            muted: false,
            deafened: false,
            devices: Choice::default(),
            offer: None,
            video: false,
            to_peer: None,
            task: None,
            early: vec![],
            helpers: vec![],
            content: ("0".into(), "initiator".into()),
            hello: None,
        }
    }

    // ───────────── what you do ─────────────

    pub(super) async fn call_start(&mut self, stream: &mut StanzaStream, jid: &str, muted: bool, devices: Choice) {
        let Ok(peer) = BareJid::from_str(jid.split('/').next().unwrap_or(jid)) else { return };
        // They were a moment faster: calling them back is picking up.
        if self.call.as_ref().is_some_and(|c| c.stage == Stage::Incoming && c.peer == peer) {
            return self.call_answer(stream, muted, devices).await;
        }
        if self.call.is_some() || peer == self.own || self.rooms.contains_key(&peer) {
            return;
        }
        let sid = format!("{:032x}", rand::random::<u128>());
        let mut c = self.new_call(sid.clone(), peer.clone(), true, Stage::Calling);
        (c.muted, c.devices) = (muted, devices);
        self.say_call("calling", &c, None);
        self.call = Some(c);
        self.send_jmi(stream, peer.into(), jmi("propose", &sid)).await;
        self.ask_helpers(stream).await;
    }

    pub(super) async fn call_answer(&mut self, stream: &mut StanzaStream, muted: bool, devices: Choice) {
        let Some(c) = self.call.as_mut().filter(|c| c.stage == Stage::Incoming) else { return };
        (c.muted, c.devices) = (muted, devices);
        (c.stage, c.since) = (Stage::Agreeing, Instant::now());
        let (sid, full, offer) = (c.sid.clone(), c.full.clone(), c.offer.take());
        if let Some(c) = &self.call {
            self.say_call("connecting", c, None);
        }
        match (offer, full) {
            (Some(o), _) => self.call_accept(stream, o).await,
            (None, Some(full)) => self.send_jmi(stream, full, jmi("proceed", &sid)).await,
            _ => {}
        }
    }

    /// Hang up, stop calling, or turn a caller down.
    pub(super) async fn call_end(&mut self, stream: &mut StanzaStream) {
        let Some(c) = self.call.take() else { return };
        self.say_call("idle", &c, None);
        self.goodbye(stream, &c, if c.stage == Stage::Connected { "success" } else { "cancel" }).await;
    }

    /// Tell the other side it is over, in the way this stage of the call asks for.
    async fn goodbye(&mut self, stream: &mut StanzaStream, c: &Call, reason: &'static str) {
        let to = c.full.clone().unwrap_or_else(|| c.peer.clone().into());
        match c.stage {
            Stage::Calling | Stage::Ringing => self.send_jmi(stream, c.peer.clone().into(), jmi_with("retract", &c.sid, "cancel")).await,
            // Rang with a session already open: end that.
            Stage::Incoming if c.offer.is_some() => self.send_jingle(stream, to, jingle("session-terminate", &c.sid).append(reason_element("decline")).build(), "bye").await,
            Stage::Incoming => {
                self.send_jmi(stream, to, jmi_with("reject", &c.sid, "decline")).await;
                // Our other devices stop ringing too.
                self.send_jmi(stream, self.own.clone().into(), jmi("reject", &c.sid)).await;
            }
            Stage::Agreeing if !c.out => self.send_jmi(stream, to, jmi_with("finish", &c.sid, reason)).await,
            _ => {
                self.send_jingle(stream, to.clone(), jingle("session-terminate", &c.sid).append(reason_element(reason)).build(), "bye").await;
                self.send_jmi(stream, to, jmi_with("finish", &c.sid, reason)).await;
            }
        }
    }

    pub(super) async fn call_mute(&mut self, stream: &mut StanzaStream, muted: bool, deafened: bool) {
        let Some(c) = &mut self.call else { return };
        let was = c.muted || c.deafened;
        (c.muted, c.deafened) = (muted, deafened);
        if let Some(p) = &c.to_peer {
            let _ = p.send(ToPeer::Sound(ToEngine::Quiet { muted, deafened }));
        }
        let now = muted || deafened;
        if c.stage == Stage::Connected && was != now {
            self.tell_muted(stream, now).await;
        }
    }

    async fn tell_muted(&mut self, stream: &mut StanzaStream, muted: bool) {
        let Some((full, sid, (name, creator))) = self.call.as_ref().and_then(|c| Some((c.full.clone()?, c.sid.clone(), c.content.clone()))) else { return };
        let info = Element::builder(if muted { "mute" } else { "unmute" }, NS_RTP_INFO).attr(nc("name"), name).attr(nc("creator"), creator).build();
        self.send_jingle(stream, full, jingle("session-info", &sid).append(info).build(), "info").await;
    }

    pub(super) fn call_use(&mut self, devices: Choice) {
        let Some(c) = &mut self.call else { return };
        if let Some(p) = &c.to_peer {
            let _ = p.send(ToPeer::Sound(ToEngine::Devices(devices.clone())));
        }
        c.devices = devices;
    }

    // ───────────── the connection ─────────────

    /// Open our side and let it run. None: this device has no network to call over.
    async fn open_peer(&mut self, caller: bool, pt: u8, level: Option<u8>, offer: Option<&Offer>) -> Option<Hello> {
        let (peer, hello) = Peer::open(caller, pt, level, cfg!(test)).await?;
        let c = self.call.as_mut()?;
        let (orders, orders_rx) = mpsc::unbounded_channel();
        let (news, mut news_rx) = mpsc::unbounded_channel();
        let (sound_tx, sound_rx) = mpsc::unbounded_channel();
        let (devices, muted, deafened) = (c.devices.clone(), c.muted, c.deafened);
        // Choices made while it connects reach the sound through `orders`.
        let start = move || {
            let s = Sound::start(devices::system, devices, muted, deafened, sound_tx)?;
            if crate::voice::SOUNDS.load(Ordering::Relaxed) {
                s.send(ToEngine::Tone(Tone::Join));
            }
            Some(s)
        };
        if !c.helpers.is_empty() {
            let _ = orders.send(ToPeer::Helpers(c.helpers.clone()));
        }
        if let Some(o) = offer {
            let _ = orders.send(ToPeer::Remote(remote(o)));
        }
        for line in offer.into_iter().flat_map(|o| o.candidates.iter().cloned()).chain(c.early.drain(..)) {
            let _ = orders.send(ToPeer::Candidate(line));
        }
        let (sid, internal) = (c.sid.clone(), self.internal.clone());
        let task = tokio::spawn(async move {
            let run = peer.run(start, sound_rx, orders_rx, news);
            tokio::pin!(run);
            let why = loop {
                tokio::select! {
                    why = &mut run => break why,
                    Some(n) = news_rx.recv() => { let _ = internal.send(Internal::Call(sid.clone(), Ok(n))); }
                }
            };
            let _ = internal.send(Internal::Call(sid, Err(why)));
        });
        c.to_peer = Some(orders);
        c.task = Some(task.abort_handle());
        c.hello = Some(hello.clone());
        Some(hello)
    }

    /// They picked up: send them our side.
    async fn call_initiate(&mut self, stream: &mut StanzaStream, full: Jid) {
        let Some(c) = &mut self.call else { return };
        (c.stage, c.since, c.full) = (Stage::Agreeing, Instant::now(), Some(full.clone()));
        let sid = c.sid.clone();
        if let Some(c) = &self.call {
            self.say_call("connecting", c, None);
        }
        match self.open_peer(true, OPUS, Some(LEVEL_ID), None).await {
            Some(h) => {
                let us = self.own_full();
                self.send_jingle(stream, full, initiate(&sid, &us, &h), "initiate").await;
            }
            None => self.call_failed(stream, "This device has no network connection to call over.", "failed-transport").await,
        }
    }

    /// We picked up, and have their side: send ours.
    async fn call_accept(&mut self, stream: &mut StanzaStream, o: Offer) {
        let Some(c) = &mut self.call else { return };
        let Some(full) = c.full.clone() else { return };
        (c.stage, c.since, c.video) = (Stage::Connecting, Instant::now(), !o.others.is_empty());
        c.content = (o.name.clone(), o.creator.clone());
        let sid = c.sid.clone();
        match self.open_peer(false, o.pt, o.level, Some(&o)).await {
            Some(h) => {
                let us = self.own_full();
                self.send_jingle(stream, full, accept(&sid, &us, &o, &h), "accept").await;
            }
            None => self.call_failed(stream, "This device has no network connection to call over.", "failed-transport").await,
        }
    }

    async fn call_failed(&mut self, stream: &mut StanzaStream, why: &str, reason: &'static str) {
        let Some(c) = self.call.take() else { return };
        self.say_call("idle", &c, Some(why.to_string()));
        self.goodbye(stream, &c, reason).await;
    }

    /// Over, without anything left to tell the other side.
    fn call_over(&mut self, why: Option<&str>) {
        if let Some(c) = self.call.take() {
            self.say_call("idle", &c, why.map(str::to_string));
        }
    }

    pub(super) async fn on_call_news(&mut self, stream: &mut StanzaStream, sid: String, news: Result<PeerNews, &'static str>) {
        let Some(c) = self.call.as_mut().filter(|c| c.sid == sid) else { return };
        match news {
            Ok(PeerNews::Candidate(line)) => {
                let (Some(full), Some(h)) = (c.full.clone(), c.hello.clone()) else { return };
                let (name, creator) = c.content.clone();
                let Some(e) = candidate_element(&line, format!("c{:08x}", rand::random::<u32>())) else { return };
                let content = Element::builder("content", NS_JINGLE).attr(nc("name"), name).attr(nc("creator"), creator).append(transport(&h, None, vec![e])).build();
                self.send_jingle(stream, full, jingle("transport-info", &sid).append(content).build(), "info").await;
            }
            Ok(PeerNews::Connected) => {
                let first = c.stage != Stage::Connected;
                c.stage = Stage::Connected;
                let muted = c.muted || c.deafened;
                if let Some(c) = &self.call {
                    self.say_call("connected", c, None);
                }
                if first && muted {
                    self.tell_muted(stream, true).await;
                }
            }
            Ok(PeerNews::Shaky) => {
                if let Some(c) = &self.call {
                    self.say_call("reconnecting", c, None);
                }
            }
            Ok(PeerNews::Speaking { me, on }) => self.emit(Event::XCallSpeaking { me, on }),
            Ok(PeerNews::Trouble(t)) => self.emit(Event::XCallTrouble { what: trouble_name(t) }),
            Err(why) => self.call_failed(stream, why, "connectivity-error").await,
        }
    }

    // ───────────── what they do ─────────────

    /// A ringing message (XEP-0353), from them or from another device of yours (`sent`: a
    /// copy of what it sent). True if it was one.
    pub(super) async fn on_call_message(&mut self, stream: &mut StanzaStream, m: &Message, sent: bool, stamp: Option<u64>) -> bool {
        let Some(e) = m.payloads.iter().find(|p| p.ns() == NS_JMI) else { return false };
        let (Some(sid), Some(from)) = (e.attr("id").filter(|i| token(i, 128)).map(str::to_string), m.from.clone()) else { return true };
        if m.type_ == MessageType::Error {
            // Nobody there to ring.
            if self.call.as_ref().is_some_and(|c| c.sid == sid && matches!(c.stage, Stage::Calling)) {
                self.call_over(Some("They can't be called: their address doesn't accept it."));
            }
            return true;
        }
        let peer = from.to_bare();
        if peer == self.own {
            // Answered or turned down on another of your devices.
            let me = from.resource().is_some_and(|r| self.own_full().ends_with(&format!("/{r}")));
            if !me
                && ["accept", "proceed", "reject"].contains(&e.name())
                && self.call.as_ref().is_some_and(|c| c.sid == sid && c.stage == Stage::Incoming)
            {
                self.call_over(None);
            }
            return true;
        }
        if sent || self.rooms.contains_key(&peer) {
            return true;
        }
        let mine = self.call.as_ref().filter(|c| c.sid == sid && c.peer == peer).map(|c| (c.stage, c.out));
        match (e.name(), mine) {
            ("propose", None) => self.on_propose(stream, from, sid, e, stamp).await,
            ("ringing", Some((Stage::Calling, true))) => {
                if let Some(c) = &mut self.call {
                    c.stage = Stage::Ringing;
                }
                if let Some(c) = &self.call {
                    self.say_call("ringing", c, None);
                }
            }
            ("proceed" | "accept", Some((Stage::Calling | Stage::Ringing, true))) if from.resource().is_some() => self.call_initiate(stream, from).await,
            ("reject", Some((Stage::Calling | Stage::Ringing, true))) => {
                self.call_over(Some(if reason_of(e) == Some("busy") { "They're in another call." } else { "They declined the call." }));
            }
            ("retract" | "finish", Some((Stage::Incoming, false))) => {
                self.call_over(None);
                self.emit(Event::XCallMissed { jid: peer.to_string(), timestamp: now_ms(), known: true });
            }
            ("finish" | "retract", Some((Stage::Agreeing, _))) => self.call_over(Some("The call ended before it connected.")),
            _ => {}
        }
        true
    }

    async fn on_propose(&mut self, stream: &mut StanzaStream, from: Jid, sid: String, e: &Element, stamp: Option<u64>) {
        let peer = from.to_bare();
        let media: Vec<&str> = e.children().filter(|d| d.is("description", NS_RTP)).filter_map(|d| d.attr("media")).collect();
        if !media.contains(&"audio") {
            return;
        }
        let known = self.roster.contains_key(&peer.to_string());
        let missed = |ctx: &Self, at| ctx.emit(Event::XCallMissed { jid: peer.to_string(), timestamp: at, known });
        if let Some(at) = stamp.filter(|at| now_ms().saturating_sub(*at) > STALE_MS) {
            return missed(self, at);
        }
        // Only your contacts can make this ring; and a ring tells them that you're there.
        if !known {
            return missed(self, now_ms());
        }
        let mut answer = None;
        if let Some(c) = &self.call {
            if c.peer != peer || !matches!(c.stage, Stage::Calling | Stage::Ringing) {
                self.send_jmi(stream, from, jmi_with("reject", &sid, "busy")).await;
                return missed(self, now_ms());
            }
            // Both called at once: the lower id goes on (XEP-0353 §4.1).
            if c.sid <= sid {
                return;
            }
            let tie = Element::builder("retract", NS_JMI).attr(nc("id"), c.sid.as_str()).append(reason_element("expired")).append(Element::builder("tie-break", NS_JMI).build()).build();
            answer = Some((c.muted, c.devices.clone()));
            self.send_jmi(stream, peer.clone().into(), tie).await;
        }
        let mut c = self.new_call(sid.clone(), peer.clone(), false, Stage::Incoming);
        (c.full, c.video) = (Some(from.clone()), media.contains(&"video"));
        // (Theirs replaces ours: you already want this call.)
        if answer.is_none() {
            self.say_call("incoming", &c, None);
        }
        self.call = Some(c);
        self.ask_helpers(stream).await;
        match answer {
            Some((muted, devices)) => self.call_answer(stream, muted, devices).await,
            None => self.send_jmi(stream, from, jmi("ringing", &sid)).await,
        }
    }

    /// A Jingle request. Always answered, as every IQ is.
    pub(super) async fn on_jingle(&mut self, stream: &mut StanzaStream, from: Option<Jid>, id: String, j: Element) {
        let Some(from) = from else { return };
        let (action, sid) = (j.attr("action").unwrap_or_default().to_string(), j.attr("sid").unwrap_or_default().to_string());
        let ours = self.call.as_ref().is_some_and(|c| c.sid == sid && c.full.as_ref() == Some(&from));
        let fail = |cond, special: Option<&'static str>| {
            let mut e = StanzaError::new(ErrorType::Cancel, cond, "en", "");
            e.other = special.map(|s| Element::builder(s, NS_JINGLE_ERRORS).build());
            Iq::from_error(id.clone(), e).with_to(from.clone())
        };
        let ok = Iq::from_result(id.clone(), None::<Roster>).with_to(from.clone());
        if action == "session-initiate" {
            return self.on_initiate(stream, from.clone(), sid, j, ok, fail(DefinedCondition::ServiceUnavailable, None)).await;
        }
        if !ours {
            let e = fail(DefinedCondition::ItemNotFound, Some("unknown-session"));
            return self.send(stream, e).await;
        }
        let (stage, out) = self.call.as_ref().map_or((Stage::Calling, false), |c| (c.stage, c.out));
        match action.as_str() {
            "session-accept" => {
                self.send(stream, ok).await;
                if stage != Stage::Agreeing || !out {
                    return;
                }
                match read_offer(&j).filter(|o| o.pt == OPUS) {
                    Some(o) => {
                        let Some(c) = &mut self.call else { return };
                        (c.stage, c.since) = (Stage::Connecting, Instant::now());
                        if let Some(p) = &c.to_peer {
                            let _ = p.send(ToPeer::Remote(remote(&o)));
                            for l in o.candidates {
                                let _ = p.send(ToPeer::Candidate(l));
                            }
                        }
                    }
                    None => self.call_failed(stream, "Their app can't do calls the way Arkta does.", "incompatible-parameters").await,
                }
            }
            "transport-info" => {
                self.send(stream, ok).await;
                let lines: Vec<String> = j.children().filter_map(|c| c.get_child("transport", NS_ICE)).flat_map(|t| t.children().filter_map(candidate_line)).take(MAX_CANDIDATES).collect();
                let Some(c) = &mut self.call else { return };
                match &c.to_peer {
                    Some(p) => lines.into_iter().for_each(|l| {
                        let _ = p.send(ToPeer::Candidate(l));
                    }),
                    None if c.early.len() < MAX_CANDIDATES => c.early.extend(lines),
                    None => {}
                }
            }
            "session-terminate" => {
                self.send(stream, ok).await;
                let why = match (stage, reason_of(&j)) {
                    (Stage::Incoming, _) => {
                        self.emit(Event::XCallMissed { jid: from.to_bare().to_string(), timestamp: now_ms(), known: true });
                        None
                    }
                    (_, Some("success" | "gone")) | (Stage::Connected, Some("cancel") | None) => Some("The call ended."),
                    (_, Some("busy")) => Some("They're in another call."),
                    (_, Some("decline" | "cancel")) => Some("They hung up."),
                    (_, Some("connectivity-error" | "failed-transport" | "timeout")) => Some("Their app couldn't connect the call."),
                    _ => Some("Their app ended the call because something didn't work there."),
                };
                self.call_over(why);
            }
            "session-info" => {
                self.send(stream, ok).await;
                for i in j.children().filter(|i| i.ns() == NS_RTP_INFO) {
                    match i.name() {
                        "mute" => self.emit(Event::XCallPeerMuted { on: true }),
                        "unmute" | "active" => self.emit(Event::XCallPeerMuted { on: false }),
                        _ => {}
                    }
                }
            }
            // They want to add a picture: no.
            "content-add" => {
                self.send(stream, ok).await;
                let mut no = jingle("content-reject", &sid);
                for c in j.children().filter(|c| c.is("content", NS_JINGLE)).take(4) {
                    if let Some(name) = c.attr("name").filter(|n| token(n, 64)) {
                        no = no.append(Element::builder("content", NS_JINGLE).attr(nc("name"), name).attr(nc("creator"), c.attr("creator").unwrap_or("initiator")).build());
                    }
                }
                self.send_jingle(stream, from, no.append(reason_element("unsupported-applications")).build(), "info").await;
            }
            _ => {
                let e = fail(DefinedCondition::FeatureNotImplemented, None);
                self.send(stream, e).await;
            }
        }
    }

    async fn on_initiate(&mut self, stream: &mut StanzaStream, from: Jid, sid: String, j: Element, ok: Iq, no: Iq) {
        let peer = from.to_bare();
        if !token(&sid, 128) || peer == self.own || !self.roster.contains_key(&peer.to_string()) {
            // As if we couldn't do calls at all.
            return self.send(stream, no).await;
        }
        let stage = self.call.as_ref().filter(|c| c.sid == sid && c.peer == peer && !c.out && c.full.as_ref() == Some(&from) && c.offer.is_none()).map(|c| c.stage);
        if self.call.is_some() && !matches!(stage, Some(Stage::Agreeing | Stage::Incoming)) {
            self.send(stream, ok).await;
            self.send_jingle(stream, from, jingle("session-terminate", &sid).append(reason_element("busy")).build(), "bye").await;
            if self.call.as_ref().is_none_or(|c| c.peer != peer) {
                self.emit(Event::XCallMissed { jid: peer.to_string(), timestamp: now_ms(), known: true });
            }
            return;
        }
        self.send(stream, ok).await;
        let Some(o) = read_offer(&j) else {
            self.send_jingle(stream, from, jingle("session-terminate", &sid).append(reason_element("unsupported-applications")).build(), "bye").await;
            self.call_over(Some("Their app can't do calls the way Arkta does."));
            return;
        };
        match stage {
            Some(Stage::Agreeing) => self.call_accept(stream, o).await,
            Some(_) => {
                if let Some(c) = &mut self.call {
                    c.offer = Some(o);
                }
            }
            // An app that doesn't ring first.
            None => {
                let mut c = self.new_call(sid.clone(), peer, false, Stage::Incoming);
                (c.full, c.video) = (Some(from.clone()), !o.others.is_empty());
                c.offer = Some(o);
                self.say_call("incoming", &c, None);
                self.call = Some(c);
                self.ask_helpers(stream).await;
                let info = Element::builder("ringing", NS_RTP_INFO).build();
                self.send_jingle(stream, from, jingle("session-info", &sid).append(info).build(), "info").await;
            }
        }
    }

    /// A request of ours was refused.
    pub(super) async fn on_call_error(&mut self, stream: &mut StanzaStream, sid: &str, what: &str) {
        if matches!(what, "initiate" | "accept") && self.call.as_ref().is_some_and(|c| c.sid == sid) {
            self.call_failed(stream, "Their app didn't accept the call.", "general-error").await;
        }
    }

    pub(super) async fn sweep_call(&mut self, stream: &mut StanzaStream) {
        let Some(c) = &self.call else { return };
        let age = c.since.elapsed();
        match c.stage {
            Stage::Calling | Stage::Ringing if age > RING_FOR => self.call_failed(stream, "No answer.", "timeout").await,
            Stage::Incoming if age > RINGS_FOR => {
                let jid = c.peer.to_string();
                self.call_over(None);
                self.emit(Event::XCallMissed { jid, timestamp: now_ms(), known: true });
            }
            Stage::Agreeing if age > AGREE_FOR => self.call_failed(stream, "Their app didn't answer in time.", "timeout").await,
            _ => {}
        }
    }
}

fn remote(o: &Offer) -> Remote {
    // Who said "active" starts the encryption; if they leave it to us, we do.
    Remote { ufrag: o.ufrag.clone(), pwd: o.pwd.clone(), hash: o.hash.clone(), print: o.print.clone(), we_start: o.setup != "active" }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_xmpp::parsers::{extdisco::ServicesResult, jingle::Jingle, jingle_message::JingleMI};

    fn hello() -> Hello {
        Hello { ufrag: "uuuu".into(), pwd: "pppppppppppppppppppppp".into(), print: vec![0xAB; 32], ssrc: 42 }
    }

    #[test]
    fn what_we_send_is_jingle_and_reads_back() {
        let e = initiate("s1", "me@example.org/a", &hello());
        Jingle::try_from(e.clone()).expect("valid for xmpp-parsers");
        let o = read_offer(&e).unwrap();
        assert_eq!((o.pt, o.level, o.ufrag.as_str(), o.print.len(), o.setup.as_str()), (OPUS, Some(1), "uuuu", 32, "actpass"));
        assert!(remote(&o).we_start);
        let a = accept("s1", "you@example.org/b", &o, &hello());
        Jingle::try_from(a.clone()).expect("valid for xmpp-parsers");
        let o = read_offer(&a).unwrap();
        assert_eq!(o.setup, "active");
        assert!(!remote(&o).we_start);
        for k in ["propose", "proceed", "accept", "reject", "retract"] {
            JingleMI::try_from(jmi(k, "s1")).expect(k);
        }
    }

    #[test]
    fn candidates_go_both_ways() {
        for (line, plain) in [
            ("candidate:7 1 UDP 1694498815 203.0.113.9 50000 typ srflx raddr 0.0.0.0 rport 0", "candidate:7 1 udp 1694498815 203.0.113.9 50000 typ srflx"),
            ("candidate:1 1 udp 2130706431 2001:db8::5 9000 typ host", "candidate:1 1 udp 2130706431 2001:db8::5 9000 typ host"),
        ] {
            let e = candidate_element(line, "x".into()).unwrap();
            let t = transport(&hello(), None, vec![e.clone()]);
            tokio_xmpp::parsers::jingle_ice_udp::Transport::try_from(t).expect("valid for xmpp-parsers");
            assert_eq!(candidate_line(&e).as_deref(), Some(plain));
        }
        let bad = |a: &'static str, v: &str| {
            let good = [("foundation", "1"), ("component", "1"), ("protocol", "udp"), ("priority", "5"), ("ip", "192.0.2.1"), ("port", "9"), ("type", "host")];
            let e = good.into_iter().fold(Element::builder("candidate", NS_ICE), |e, (k, d)| e.attr(nc(k), if k == a { v } else { d }));
            candidate_line(&e.build())
        };
        assert!(bad("id", "").is_some(), "as it is, it's fine");
        // Names (also `.local` ones), TCP and line breaks don't pass.
        assert_eq!(bad("ip", "evil.example"), None);
        assert_eq!(bad("ip", "4d1f.local"), None);
        assert_eq!(bad("protocol", "tcp"), None);
        assert_eq!(bad("foundation", "1 1 udp\r\na"), None);
        assert_eq!(bad("component", "2"), None);
        assert_eq!(bad("port", "70000"), None);
    }

    /// The shape of what Conversations sends for a video call: more than xmpp-parsers takes.
    const VIDEO: &str = "<jingle xmlns='urn:xmpp:jingle:1' action='session-initiate' sid='v1' initiator='ana@example.org/phone'>
      <content creator='initiator' name='0' senders='both'>
        <description xmlns='urn:xmpp:jingle:apps:rtp:1' media='audio'>
          <payload-type id='103' name='ISAC' clockrate='16000'/>
          <payload-type id='96' name='opus' clockrate='48000' channels='2'><parameter name='minptime' value='10'/><rtcp-fb xmlns='urn:xmpp:jingle:apps:rtp:rtcp-fb:0' type='transport-cc'/></payload-type>
          <rtp-hdrext xmlns='urn:xmpp:jingle:apps:rtp:rtp-hdrext:0' id='3' uri='urn:ietf:params:rtp-hdrext:ssrc-audio-level'/>
          <extmap-allow-mixed xmlns='urn:xmpp:jingle:apps:rtp:rtp-hdrext:0'/>
          <rtcp-mux/>
        </description>
        <transport xmlns='urn:xmpp:jingle:transports:ice-udp:1' ufrag='abcd' pwd='secretsecretsecretsecret'>
          <fingerprint xmlns='urn:xmpp:jingle:apps:dtls:0' hash='sha-256' setup='actpass'>02:1A:CC:54:27:AB:EB:9C:53:3F:3E:4B:65:2E:7D:46:3F:54:42:CD:54:F1:7A:03:A2:7D:F9:B0:7F:46:19:B2</fingerprint>
        </transport>
      </content>
      <content creator='initiator' name='1' senders='both'>
        <description xmlns='urn:xmpp:jingle:apps:rtp:1' media='video'><payload-type id='100' name='VP8' clockrate='90000'/><rtcp-mux/></description>
        <transport xmlns='urn:xmpp:jingle:transports:ice-udp:1' ufrag='abcd' pwd='secretsecretsecretsecret'>
          <fingerprint xmlns='urn:xmpp:jingle:apps:dtls:0' hash='sha-256' setup='actpass'>02:1A:CC:54:27:AB:EB:9C:53:3F:3E:4B:65:2E:7D:46:3F:54:42:CD:54:F1:7A:03:A2:7D:F9:B0:7F:46:19:B2</fingerprint>
        </transport>
      </content>
      <group xmlns='urn:xmpp:jingle:apps:grouping:0' semantics='BUNDLE'><content name='0'/><content name='1'/></group>
    </jingle>";

    #[test]
    fn a_video_call_is_answered_with_the_picture_off() {
        let o = read_offer(&VIDEO.parse().unwrap()).unwrap();
        assert_eq!((o.pt, o.level, o.others.len()), (96, Some(3), 1));
        let a = accept("v1", "me@example.org/a", &o, &hello());
        let c: Vec<&Element> = a.children().filter(|c| c.is("content", NS_JINGLE)).collect();
        assert_eq!(c.iter().map(|c| (c.attr("name").unwrap(), c.attr("senders").unwrap())).collect::<Vec<_>>(), [("0", "both"), ("1", "none")]);
        // Their numbers, not ours.
        assert_eq!(read_offer(&a).map(|o| (o.pt, o.level)), Some((96, Some(3))));
        assert_eq!(a.get_child("group", NS_GROUP).unwrap().children().count(), 2);
    }

    #[test]
    fn a_call_without_encryption_or_opus_is_refused() {
        let no_print = VIDEO.replace("<fingerprint", "<other").replace("</fingerprint>", "</other>");
        assert_eq!(read_offer(&no_print.parse().unwrap()), None);
        assert_eq!(read_offer(&VIDEO.replace("hash='sha-256'", "hash='md5'").parse().unwrap()), None);
        assert_eq!(read_offer(&VIDEO.replace("name='opus'", "name='PCMU'").parse().unwrap()), None);
    }

    #[test]
    fn helpers_from_the_server() {
        let e: Element = "<services xmlns='urn:xmpp:extdisco:2'>
          <service type='stun' host='stun.example.org' port='3478' transport='udp'/>
          <service type='turn' host='turn.example.org' port='3478' transport='udp' username='u' password='p' restricted='true'/>
          <service type='turn' host='turn.example.org' port='5349' transport='tcp' username='u' password='p'/>
          <service type='turns' host='turn.example.org' port='5349' username='u' password='p'/>
          <service type='turn' host='nokey.example.org' port='3478' transport='udp'/>
        </services>"
            .parse()
            .unwrap();
        assert!(ServicesResult::try_from(e.clone()).is_err(), "why we read it ourselves: one unknown type spoils it all");
        let h = read_helpers(&e);
        assert_eq!(h.iter().map(|h| (h.host.as_str(), h.relay.is_some())).collect::<Vec<_>>(), [("turn.example.org", true), ("stun.example.org", false)]);
    }
}
