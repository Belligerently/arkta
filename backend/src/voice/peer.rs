// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! A call straight between two people: WebRTC audio (ICE, DTLS-SRTP) with no server in
//! between, or through a relay (TURN) that only passes the encrypted packets on. How the two
//! find each other is the messaging platform's part: this module gives and takes the details.
//!
//! The keys are agreed between the two devices, and checked against the fingerprints that
//! came with the details. Whoever carries those details (the XMPP servers) has to be trusted
//! not to change them.

use std::collections::{HashSet, VecDeque};
use std::future::poll_fn;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::task::Poll;
use std::time::{Duration, Instant};

use str0m::config::Fingerprint;
use str0m::format::{Codec, FormatParams};
use str0m::ice::IceCreds;
use str0m::media::{Frequency, MediaKind, Mid};
use str0m::net::{Protocol, Receive};
use str0m::rtp::{Extension, ExtensionMap, ExtensionValues, RtpWrite, Ssrc};
use str0m::{Candidate, Event, IceConnectionState, Input, Output, Rtc};
use tokio::io::ReadBuf;
use tokio::net::UdpSocket;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender};
use turn_client_proto::api::{TurnConfig, TurnEvent, TurnPollRet, TurnRecvRet};
use turn_client_proto::prelude::*;
use turn_client_proto::stun;
use turn_client_proto::types::TurnCredentials;
use turn_client_proto::types::stun::TransportType;
use turn_client_proto::types::stun::attribute::XorMappedAddress;
use turn_client_proto::types::stun::message::{BINDING, Message, MessageWrite, MessageWriteExt, MessageWriteVec, TransactionId};
use turn_client_proto::udp::TurnClientUdp;

use super::audio::{FromEngine, Heard, Sound, ToEngine, Trouble, rand_u32};

/// From having the other side's details to hearing each other.
const SETUP: Duration = Duration::from_secs(30);
/// A connection that dropped may come back within this.
const COME_BACK: Duration = Duration::from_secs(20);
const MAX_CANDIDATES: usize = 60;
/// Audio streams accepted from one person (a client may start a new one now and then).
const MAX_STREAMS: usize = 16;
/// Times to ask a STUN server, and how long to wait for each answer.
const STUN_TRIES: u32 = 5;
const STUN_WAIT: Duration = Duration::from_millis(600);

/// A server that helps two people connect.
#[derive(Clone, PartialEq)]
pub(crate) struct Helper {
    pub host: String,
    pub port: u16,
    /// A relay (TURN), with the name and password for it. None: it only says what our address
    /// looks like from outside (STUN).
    pub relay: Option<(String, String)>,
}

/// Never shows the password.
impl std::fmt::Debug for Helper {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}:{} ({})", self.host, self.port, if self.relay.is_some() { "relay" } else { "stun" })
    }
}

/// Our side of the details.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Hello {
    pub ufrag: String,
    pub pwd: String,
    /// SHA-256 of this call's certificate.
    pub print: Vec<u8>,
    pub ssrc: u32,
}

/// The other side's.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Remote {
    pub ufrag: String,
    pub pwd: String,
    pub hash: String,
    pub print: Vec<u8>,
    /// Who starts the encryption: us?
    pub we_start: bool,
}

pub(crate) enum ToPeer {
    Remote(Remote),
    /// A place the other side may be reached at, as in SDP (`candidate:…`).
    Candidate(String),
    Helpers(Vec<Helper>),
    Sound(ToEngine),
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum PeerNews {
    /// A place we may be reached at, for the other side.
    Candidate(String),
    Connected,
    /// The connection dropped; it may come back.
    Shaky,
    Speaking { me: bool, on: bool },
    Trouble(Trouble),
}

/// One of our own addresses.
struct Leg {
    socket: UdpSocket,
    local: SocketAddr,
    asks: Vec<Ask>,
    relays: Vec<TurnClientUdp>,
}

/// A question to a STUN server.
struct Ask {
    to: SocketAddr,
    id: TransactionId,
    left: u32,
    next: Instant,
    packet: Vec<u8>,
}

pub(crate) struct Peer {
    rtc: Rtc,
    legs: Vec<Leg>,
    mid: Mid,
    ssrc: Ssrc,
    pt: u8,
    seq: u64,
    /// STUN's clock starts here.
    zero: Instant,
    /// Candidates that came before the rest of the details.
    early: Vec<Candidate>,
    ready: bool,
    /// Where the other side may be, so relays let it through.
    theirs: HashSet<IpAddr>,
    candidates: usize,
    known: HashSet<u32>,
    /// Allowed to connect to this machine itself (tests).
    loopback: bool,
}

/// The address this machine uses for the internet. Nothing is sent: it only picks the route.
async fn route(to: SocketAddr) -> Option<IpAddr> {
    let any: SocketAddr = if to.is_ipv4() { (Ipv4Addr::UNSPECIFIED, 0).into() } else { (Ipv6Addr::UNSPECIFIED, 0).into() };
    let probe = UdpSocket::bind(any).await.ok()?;
    probe.connect(to).await.ok()?;
    let ip = probe.local_addr().ok()?.ip();
    (!ip.is_unspecified() && !ip.is_loopback()).then_some(ip)
}

impl Peer {
    /// Get ready for one call. `caller`: we started it. `pt` and `level`: the numbers the two
    /// sides use for Opus and for the volume of a packet.
    pub async fn open(caller: bool, pt: u8, level: Option<u8>, loopback: bool) -> Option<(Self, Hello)> {
        let mut legs = vec![];
        let ips = if loopback {
            vec![IpAddr::V4(Ipv4Addr::LOCALHOST)]
        } else {
            // Documentation addresses: never real, but they take the usual way out.
            let v4 = route((Ipv4Addr::new(192, 0, 2, 1), 9).into()).await;
            let v6 = route((Ipv6Addr::new(0x2001, 0xdb8, 0, 0, 0, 0, 0, 1), 9).into()).await;
            v4.into_iter().chain(v6).collect()
        };
        for ip in ips {
            if let Ok(socket) = UdpSocket::bind(SocketAddr::new(ip, 0)).await
                && let Ok(local) = socket.local_addr()
            {
                legs.push(Leg { socket, local, asks: vec![], relays: vec![] });
            }
        }
        if legs.is_empty() {
            return None;
        }
        let mut exts = ExtensionMap::empty();
        if let Some(id) = level.filter(|id| (1..=14).contains(id)) {
            exts.set(id, Extension::AudioLevel);
        }
        let mut config = Rtc::builder().set_rtp_mode(true).clear_codecs().set_extension_map(exts);
        let format = FormatParams { min_p_time: Some(10), use_inband_fec: Some(true), ..Default::default() };
        config.codec_config().add_config(pt.into(), None, Codec::Opus, Frequency::FORTY_EIGHT_KHZ, Some(2), format);
        let mut rtc = config.build(Instant::now());
        let (mid, ssrc): (Mid, Ssrc) = ("0".into(), rand_u32().max(1).into());
        let hello = {
            let mut api = rtc.direct_api();
            api.declare_media(mid, MediaKind::Audio);
            api.declare_stream_tx(ssrc, None, mid, None);
            api.set_ice_controlling(caller);
            let c = api.local_ice_credentials();
            Hello { ufrag: c.ufrag, pwd: c.pass, print: api.local_dtls_fingerprint().bytes.clone(), ssrc: *ssrc }
        };
        let peer = Self {
            rtc,
            legs,
            mid,
            ssrc,
            pt,
            seq: u64::from(rand_u32() as u16),
            zero: Instant::now(),
            early: vec![],
            ready: false,
            theirs: HashSet::new(),
            candidates: 0,
            known: HashSet::new(),
            loopback,
        };
        Some((peer, hello))
    }

    fn stun_now(&self) -> stun::Instant {
        stun::Instant::from_std(self.zero)
    }

    fn add_local(&mut self, c: Candidate, news: &UnboundedSender<PeerNews>) {
        let _ = news.send(PeerNews::Candidate(c.to_sdp_string()));
        self.rtc.add_local_candidate(c);
    }

    fn add_remote(&mut self, sdp: &str) {
        let Ok(c) = Candidate::from_sdp_string(sdp) else { return };
        let ip = c.addr().ip();
        // Only UDP, and never a place inside this machine: that would let someone else have
        // us send packets to local programs.
        if c.proto() != Protocol::Udp || ip.is_unspecified() || ip.is_multicast() || (ip.is_loopback() && !self.loopback) || self.candidates >= MAX_CANDIDATES {
            return;
        }
        self.candidates += 1;
        if self.theirs.insert(ip) {
            let now = self.stun_now();
            for r in self.legs.iter_mut().flat_map(|l| &mut l.relays) {
                if r.relayed_addresses().next().is_some() {
                    let _ = r.create_permission(TransportType::Udp, ip, now);
                }
            }
        }
        if self.ready {
            self.rtc.add_remote_candidate(c);
        } else {
            self.early.push(c);
        }
    }

    fn meet(&mut self, r: Remote) -> Result<(), ()> {
        if self.ready {
            return Ok(());
        }
        {
            let mut api = self.rtc.direct_api();
            api.set_remote_ice_credentials(IceCreds { ufrag: r.ufrag, pass: r.pwd });
            api.set_remote_fingerprint(Fingerprint { hash_func: r.hash, bytes: r.print });
        }
        for c in self.early.drain(..) {
            self.rtc.add_remote_candidate(c);
        }
        self.rtc.direct_api().start_dtls(r.we_start).map_err(|_| ())?;
        self.ready = true;
        // The first check is only sent once time has moved (str0m issue 1176).
        self.rtc.handle_input(Input::Timeout(Instant::now())).map_err(|_| ())
    }

    /// Ask what we look like from outside, and for a relay, from each of our addresses.
    fn use_helper(&mut self, to: SocketAddr, relay: Option<(String, String)>) {
        let Some(leg) = self.legs.iter_mut().find(|l| l.local.is_ipv4() == to.is_ipv4()) else { return };
        if to.ip().is_loopback() && !self.loopback {
            return;
        }
        if leg.asks.len() < 3 && !leg.asks.iter().any(|a| a.to == to) {
            let m = Message::builder_request(BINDING, MessageWriteVec::new());
            let id = m.transaction_id();
            leg.asks.push(Ask { to, id, left: STUN_TRIES, next: Instant::now(), packet: m.finish() });
        }
        if let Some((name, password)) = relay
            && leg.relays.len() < 2
            && !leg.relays.iter().any(|r| r.remote_addr() == to)
        {
            leg.relays.push(TurnClientUdp::allocate(leg.local, to, TurnConfig::new(TurnCredentials::new(&name, &password))));
        }
    }

    /// Everything the helpers want sent, and when they want to be asked again.
    async fn poll_helpers(&mut self, news: &UnboundedSender<PeerNews>) -> Instant {
        let mut wake = Instant::now() + Duration::from_secs(5);
        let (zero, now) = (self.zero, self.stun_now());
        let mut found = vec![];
        for leg in &mut self.legs {
            for a in &mut leg.asks {
                if a.left > 0 && a.next <= Instant::now() {
                    a.left -= 1;
                    a.next = Instant::now() + STUN_WAIT;
                    let _ = leg.socket.send_to(&a.packet, a.to).await;
                }
            }
            leg.asks.retain(|a| a.left > 0 || a.next > Instant::now());
            wake = leg.asks.iter().map(|a| a.next).fold(wake, Instant::min);
            let mut closed = vec![];
            for (i, r) in leg.relays.iter_mut().enumerate() {
                match r.poll(now) {
                    TurnPollRet::WaitUntil(t) => wake = wake.min(t.to_std(zero)),
                    TurnPollRet::Closed => closed.push(i),
                    _ => {}
                }
                while let Some(e) = r.poll_event() {
                    if let TurnEvent::AllocationCreated(TransportType::Udp, at) = e {
                        for ip in &self.theirs {
                            let _ = r.create_permission(TransportType::Udp, *ip, now);
                        }
                        found.extend(Candidate::relayed(at, leg.local, "udp"));
                    }
                }
                while let Some(t) = r.poll_transmit(now) {
                    let _ = leg.socket.send_to(&t.data, t.to).await;
                }
            }
            for i in closed.into_iter().rev() {
                leg.relays.remove(i);
            }
        }
        for c in found {
            self.add_local(c, news);
        }
        wake.max(Instant::now() + Duration::from_millis(1))
    }

    async fn transmit(&mut self, from: SocketAddr, to: SocketAddr, data: &[u8]) {
        let now = self.stun_now();
        for leg in &mut self.legs {
            // A full or unreachable network loses packets; ICE notices.
            if leg.local == from {
                let _ = leg.socket.send_to(data, to).await;
                return;
            }
            for r in &mut leg.relays {
                if r.relayed_addresses().any(|(_, a)| a == from) {
                    if let Ok(Some(t)) = r.send_to(TransportType::Udp, to, data, now) {
                        let _ = leg.socket.send_to(&t.data.build(), t.to).await;
                    }
                    return;
                }
            }
        }
    }

    /// A packet arrived on leg `i`. Err: the call can't go on.
    fn receive(&mut self, i: usize, from: SocketAddr, packet: &[u8], news: &UnboundedSender<PeerNews>) -> Result<(), ()> {
        let now = self.stun_now();
        let leg = &mut self.legs[i];
        // The answer to "what do I look like?".
        if let Some(n) = leg.asks.iter().position(|a| a.to == from)
            && let Ok(m) = Message::from_bytes(packet)
            && m.is_response()
            && m.transaction_id() == leg.asks[n].id
        {
            leg.asks.remove(n);
            let base = leg.local;
            if let Ok(x) = m.attribute::<XorMappedAddress>() {
                let seen = x.addr(m.transaction_id());
                if seen != base
                    && let Ok(c) = Candidate::server_reflexive(seen, base, "udp")
                {
                    self.add_local(c, news);
                }
            }
            return Ok(());
        }
        if let Some(r) = leg.relays.iter_mut().find(|r| r.remote_addr() == from) {
            let at = r.relayed_addresses().next().map(|(_, a)| a);
            let got = r.recv(stun::agent::Transmit::new(packet.to_vec(), TransportType::Udp, from, leg.local), now);
            if let (TurnRecvRet::PeerData(d), Some(at)) = (got, at) {
                let peer = d.peer;
                return self.media(peer, at, d.data());
            }
            return Ok(());
        }
        let local = leg.local;
        self.media(from, local, packet)
    }

    fn media(&mut self, from: SocketAddr, to: SocketAddr, b: &[u8]) -> Result<(), ()> {
        // Streams may start without being announced.
        if b.len() > 12 && b[0] >> 6 == 2 && b[1] & 0x7f == self.pt {
            let ssrc = u32::from_be_bytes([b[8], b[9], b[10], b[11]]);
            if self.known.len() < MAX_STREAMS && self.known.insert(ssrc) {
                let mid = self.mid;
                self.rtc.direct_api().expect_stream_rx(ssrc.into(), None, mid, None).suppress_nack(true);
            }
        }
        match Receive::new(Protocol::Udp, from, to, b) {
            Ok(r) => self.rtc.handle_input(Input::Receive(Instant::now(), r)).map_err(|_| ()),
            Err(_) => Ok(()),
        }
    }

    fn say(&mut self, time: u32, level: i8, speech: bool, payload: Vec<u8>) {
        self.seq += 1;
        let exts = ExtensionValues { audio_level: Some(level), voice_activity: Some(speech), ..Default::default() };
        let (ssrc, seq, pt) = (self.ssrc, self.seq, self.pt);
        if let Some(tx) = self.rtc.direct_api().stream_tx(&ssrc) {
            tx.write_rtp(RtpWrite::new(pt.into(), seq.into(), time, Instant::now(), payload).ext_vals(exts));
        }
    }

    /// The call, until something ends it: returns why. Dropping the future hangs up here.
    ///
    /// `start` opens the microphone and speakers, once connected.
    pub async fn run(
        mut self,
        start: impl FnOnce() -> Option<Sound>,
        mut from_engine: UnboundedReceiver<FromEngine>,
        mut orders: UnboundedReceiver<ToPeer>,
        news: UnboundedSender<PeerNews>,
    ) -> &'static str {
        const BROKE: &str = "The audio connection failed.";
        for c in self.legs.iter().filter_map(|l| Candidate::host(l.local, "udp").ok()).collect::<Vec<_>>() {
            self.add_local(c, &news);
        }
        let (found_tx, mut found) = tokio::sync::mpsc::unbounded_channel::<(SocketAddr, Option<(String, String)>)>();
        let mut start = Some(start);
        let mut sound: Option<Sound> = None;
        // Orders for the sound before there is any.
        let mut early: VecDeque<ToEngine> = VecDeque::new();
        let mut up = false;
        let mut helped = false;
        let mut give_up: Option<(tokio::time::Instant, &'static str)> = None;
        let mut buf = vec![0u8; 2048];
        loop {
            let mut wake = self.poll_helpers(&news).await;
            while self.ready {
                match self.rtc.poll_output() {
                    Ok(Output::Timeout(t)) => {
                        wake = wake.min(t);
                        break;
                    }
                    Ok(Output::Transmit(t)) => self.transmit(t.source, t.destination, &t.contents).await,
                    Ok(Output::Event(e)) => match e {
                        Event::Connected => {
                            (up, give_up) = (true, None);
                            if let Some(start) = start.take() {
                                sound = start();
                            }
                            if let Some(s) = &sound {
                                early.drain(..).for_each(|m| s.send(m));
                            }
                            let _ = news.send(PeerNews::Connected);
                        }
                        Event::IceConnectionStateChange(IceConnectionState::Disconnected) if up => {
                            give_up = Some((tokio::time::Instant::now() + COME_BACK, "The connection to them was lost."));
                            let _ = news.send(PeerNews::Shaky);
                        }
                        Event::IceConnectionStateChange(IceConnectionState::Connected | IceConnectionState::Completed) if up && give_up.is_some() => {
                            give_up = None;
                            let _ = news.send(PeerNews::Connected);
                        }
                        Event::Closed => return "The call ended.",
                        Event::RtpPacket(p) => {
                            if let Some(s) = &sound {
                                s.send(ToEngine::Heard(Heard { ssrc: *p.header.ssrc, seq: p.header.sequence_number, time: p.header.timestamp, payload: p.payload }));
                            }
                        }
                        _ => {}
                    },
                    Err(_) => return BROKE,
                }
            }
            let legs = &self.legs;
            let udp = poll_fn(|cx| {
                for (i, l) in legs.iter().enumerate() {
                    let mut b = ReadBuf::new(&mut buf);
                    if let Poll::Ready(r) = l.socket.poll_recv_from(cx, &mut b) {
                        // On Windows, an unreachable port shows up as an error here.
                        return Poll::Ready(r.ok().map(|from| (i, b.filled().len(), from)));
                    }
                }
                Poll::Pending
            });
            let deadline = give_up;
            tokio::select! {
                r = udp => {
                    let Some((i, n, from)) = r else { continue };
                    let packet = buf[..n].to_vec();
                    if self.receive(i, from, &packet, &news).is_err() {
                        return BROKE;
                    }
                }
                _ = tokio::time::sleep_until(wake.into()) => {
                    if self.ready && self.rtc.handle_input(Input::Timeout(Instant::now())).is_err() {
                        return BROKE;
                    }
                }
                _ = async { match deadline { Some((t, _)) => tokio::time::sleep_until(t).await, None => std::future::pending().await } } => {
                    return match deadline {
                        Some((_, why)) if up || helped => why,
                        _ => "Couldn't connect to them. Your server offers no relay for calls, which many networks need.",
                    };
                }
                Some((to, relay)) = found.recv() => {
                    helped |= relay.is_some();
                    self.use_helper(to, relay);
                }
                o = orders.recv() => {
                    let Some(o) = o else { return "The call ended." };
                    match o {
                        ToPeer::Remote(r) => {
                            if self.meet(r).is_err() {
                                return "Their app's answer made no sense to Arkta.";
                            }
                            give_up.get_or_insert((tokio::time::Instant::now() + SETUP, "Couldn't connect to them. A firewall may be blocking calls."));
                        }
                        ToPeer::Candidate(c) => self.add_remote(&c),
                        ToPeer::Helpers(list) => {
                            for h in list.into_iter().take(8) {
                                let tx = found_tx.clone();
                                tokio::spawn(async move {
                                    let Ok(all) = tokio::net::lookup_host((h.host.as_str(), h.port)).await else { return };
                                    let all: Vec<_> = all.collect();
                                    // One address of each kind.
                                    for a in [all.iter().find(|a| a.is_ipv4()), all.iter().find(|a| a.is_ipv6())].into_iter().flatten() {
                                        let _ = tx.send((*a, h.relay.clone()));
                                    }
                                });
                            }
                        }
                        ToPeer::Sound(m) => match &sound {
                            Some(s) => s.send(m),
                            None if early.len() < 50 => early.push_back(m),
                            None => {}
                        },
                    }
                }
                Some(e) = from_engine.recv() => match e {
                    FromEngine::Said { time, level, speech, payload } => self.say(time, level, speech, payload),
                    FromEngine::Speaking { ssrc, on } => { let _ = news.send(PeerNews::Speaking { me: ssrc.is_none(), on }); }
                    FromEngine::Trouble(t) => { let _ = news.send(PeerNews::Trouble(t)); }
                },
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use tokio::sync::mpsc::unbounded_channel;
    use turn_client_proto::types::AddressFamily;
    use turn_server_proto::api::{TurnServerApi, TurnServerPollRet};
    use turn_server_proto::server::TurnServer;

    use super::*;
    use crate::voice::audio::{Choice, fake};

    /// Two people connect (`relay_only`: they only ever hear about each other's relays) and
    /// each hears the other's tone.
    async fn two(helpers: Vec<Helper>, relay_only: bool) {
        let (a, a_hello) = Peer::open(true, 111, Some(1), true).await.unwrap();
        // The other app's numbers aren't ours.
        let (b, b_hello) = Peer::open(false, 111, Some(1), true).await.unwrap();
        let remote = |h: Hello, we_start| ToPeer::Remote(Remote { ufrag: h.ufrag, pwd: h.pwd, hash: "sha-256".into(), print: h.print, we_start });
        let mut side = vec![];
        for (p, tone) in [(a, 440.0f32), (b, 880.0)] {
            let (orders, orders_rx) = unbounded_channel();
            let (news_tx, news) = unbounded_channel();
            let (sound_tx, sound_rx) = unbounded_channel();
            let played: Arc<Mutex<Vec<i16>>> = Arc::default();
            let pl = played.clone();
            let start = move || Sound::start(move || Box::new(fake::Fake { tone, played: pl, rate: 48_000 }), Choice::default(), false, false, sound_tx);
            let task = tokio::spawn(p.run(start, sound_rx, orders_rx, news_tx));
            orders.send(ToPeer::Helpers(helpers.clone())).unwrap_or_else(|_| panic!());
            side.push((orders, news, played, task));
        }
        side[0].0.send(remote(b_hello, false)).unwrap_or_else(|_| panic!());
        side[1].0.send(remote(a_hello, true)).unwrap_or_else(|_| panic!());
        let mut up = [false; 2];
        let mut relays = 0;
        let end = tokio::time::Instant::now() + Duration::from_secs(8);
        while tokio::time::Instant::now() < end {
            for i in 0..2 {
                while let Ok(n) = side[i].1.try_recv() {
                    match n {
                        PeerNews::Candidate(c) => {
                            relays += usize::from(c.contains("typ relay"));
                            if !relay_only || c.contains("typ relay") {
                                side[1 - i].0.send(ToPeer::Candidate(c)).unwrap_or_else(|_| panic!());
                            }
                        }
                        PeerNews::Connected => up[i] = true,
                        _ => {}
                    }
                }
            }
            if up == [true; 2] && side.iter().all(|s| s.2.lock().unwrap().len() > 48_000 * 2) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(up, [true; 2]);
        assert_eq!(relays > 0, helpers.iter().any(|h| h.relay.is_some()));
        for (i, hz) in [(0, 880.0), (1, 440.0)] {
            let p = side[i].2.lock().unwrap();
            let got = fake::pitch(&p[p.len() - 24_000..], 48_000);
            assert!((got - hz).abs() < 25.0, "side {i} hears {got} Hz");
        }
        side.iter().for_each(|s| s.3.abort());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 3)]
    async fn two_people_hear_each_other() {
        two(vec![], false).await;
    }

    /// A small relay around turn-server-proto: one socket for clients, one per allocation.
    async fn relay() -> SocketAddr {
        let main = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
        let at = main.local_addr().unwrap();
        let mut server = TurnServer::new(TransportType::Udp, at, "test".into());
        server.add_user("me".into(), "secret".into());
        tokio::spawn(async move {
            let zero = Instant::now();
            let (tx, mut rx) = unbounded_channel::<(Vec<u8>, SocketAddr, SocketAddr)>();
            let listen = |s: Arc<UdpSocket>, tx: UnboundedSender<_>| {
                tokio::spawn(async move {
                    let at = s.local_addr().unwrap();
                    let mut b = vec![0; 2048];
                    while let Ok((n, from)) = s.recv_from(&mut b).await {
                        let _ = tx.send((b[..n].to_vec(), from, at));
                    }
                })
            };
            listen(main.clone(), tx.clone());
            let mut sockets = vec![(at, main)];
            loop {
                let now = stun::Instant::from_std(zero);
                let mut wake = Instant::now() + Duration::from_millis(200);
                match server.poll(now) {
                    TurnServerPollRet::WaitUntil(t) => wake = wake.min(t.to_std(zero)),
                    TurnServerPollRet::AllocateSocket { transport, listen_addr, client_addr, allocation_transport, family } => {
                        assert_eq!(family, AddressFamily::IPV4);
                        let s = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
                        let a = s.local_addr().unwrap();
                        listen(s.clone(), tx.clone());
                        sockets.push((a, s));
                        server.allocated_socket(transport, listen_addr, client_addr, allocation_transport, family, Ok(a), now);
                        wake = Instant::now();
                    }
                    _ => {}
                }
                while let Some(t) = server.poll_transmit(now) {
                    if let Some((_, s)) = sockets.iter().find(|(a, _)| *a == t.from) {
                        let _ = s.send_to(&t.data, t.to).await;
                    }
                }
                tokio::select! {
                    Some((b, from, to)) = rx.recv() => {
                        if let Some(t) = server.recv(stun::agent::Transmit::new(b, TransportType::Udp, from, to), now)
                            && let Some((_, s)) = sockets.iter().find(|(a, _)| *a == t.from)
                        {
                            let _ = s.send_to(&t.data.build(), t.to).await;
                        }
                    }
                    _ = tokio::time::sleep_until(wake.into()) => {}
                }
            }
        });
        at
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 3)]
    async fn a_relay_carries_a_call_nothing_else_can() {
        let at = relay().await;
        two(vec![Helper { host: at.ip().to_string(), port: at.port(), relay: Some(("me".into(), "secret".into())) }], true).await;
    }

    #[tokio::test]
    async fn never_connects_inside_this_machine_or_over_tcp() {
        let (mut p, _) = Peer::open(true, 111, Some(1), true).await.unwrap();
        p.loopback = false;
        for bad in [
            "candidate:1 1 udp 2130706431 127.0.0.1 631 typ host",
            "candidate:1 1 udp 2130706431 0.0.0.0 631 typ host",
            "candidate:1 1 tcp 2130706431 203.0.113.9 9 typ host tcptype active",
            "candidate:1 1 udp 2130706431 evil.example 9 typ host",
            "nonsense",
        ] {
            p.add_remote(bad);
        }
        assert!(p.early.is_empty());
        p.add_remote("candidate:1 1 udp 2130706431 192.168.1.9 40000 typ host");
        assert_eq!(p.early.len(), 1);
        let h = Helper { host: "relay.example".into(), port: 3478, relay: Some(("me".into(), "hunter2".into())) };
        assert!(!format!("{h:?}").contains("hunter2"));
    }
}
