// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! The connection to an instance's voice server: a WebSocket that agrees on the details, and
//! a WebRTC audio stream (ICE, DTLS, SRTP over UDP) next to it.
//!
//! Spacebar's media servers read a short list of SDP lines and answer the same way, with one
//! ICE-lite address. They pass everyone's audio on in one stream, each person keeping their
//! own SSRC, which nobody announces beforehand.

use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, SocketAddr};
use std::time::{Duration, Instant};

use futures::{SinkExt, StreamExt};
use reqwest::Url;
use serde_json::{Value, json};
use str0m::config::Fingerprint;
use str0m::ice::IceCreds;
use str0m::media::{MediaKind, Mid};
use str0m::net::{Protocol, Receive};
use str0m::rtp::{Extension, ExtensionMap, ExtensionValues, RtpWrite, Ssrc};
use str0m::{Candidate, Event, IceConnectionState, Input, Output, Rtc};
use tokio::net::UdpSocket;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender};
use tokio_tungstenite::tungstenite::Message;

use crate::voice::audio::{FromEngine, Heard, PAYLOAD_TYPE, Sound, ToEngine, Trouble, rand_u32};
use crate::spacebar::{api, gateway};

/// From opening the connection to hearing each other.
const SETUP: Duration = Duration::from_secs(20);
/// Audio streams accepted in one call.
const MAX_STREAMS: usize = 256;

pub(crate) struct Job {
    pub url: Url,
    /// The server or, in a direct message, the conversation.
    pub server_id: String,
    pub user_id: String,
    pub session_id: String,
    pub token: String,
}

/// What the call has to say while it runs.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum News {
    Connected,
    Speaking { user_id: String, on: bool },
    Left { user_id: String },
    Trouble(Trouble),
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum End {
    /// Worth trying again.
    Lost(String),
    /// Trying again won't help.
    Over(String),
}

fn lost(m: &str) -> End {
    End::Lost(m.into())
}

/// What the voice server's answer says about where to send audio.
#[derive(Debug, PartialEq)]
struct Answer {
    creds: (String, String),
    fingerprint: String,
    address: SocketAddr,
}

fn read_answer(sdp: &str) -> Option<Answer> {
    let line = |k: &str| sdp.lines().find_map(|l| l.trim().strip_prefix(k)).map(str::trim).filter(|v| !v.is_empty() && v.len() < 300);
    let candidate = sdp.lines().filter_map(|l| l.trim().strip_prefix("a=candidate:")).find_map(|c| {
        let p: Vec<&str> = c.split_whitespace().collect();
        (p.len() >= 6 && p[2].eq_ignore_ascii_case("udp")).then(|| Some(SocketAddr::new(p[4].parse::<IpAddr>().ok()?, p[5].parse().ok()?)))?
    })?;
    Some(Answer { creds: (line("a=ice-ufrag:")?.into(), line("a=ice-pwd:")?.into()), fingerprint: line("a=fingerprint:")?.into(), address: candidate })
}

const LEVEL: &str = "urn:ietf:params:rtp-hdrext:ssrc-audio-level";
const TRANSPORT_CC: &str = "http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01";
const LEVEL_ID: u8 = 1;
const TRANSPORT_CC_ID: u8 = 3;

fn offer(rtc: &mut Rtc) -> String {
    let d = rtc.direct_api();
    let c = d.local_ice_credentials();
    let f = d.local_dtls_fingerprint().to_string();
    [
        format!("a=extmap:{LEVEL_ID} {LEVEL}"),
        format!("a=extmap:{TRANSPORT_CC_ID} {TRANSPORT_CC}"),
        format!("a=ice-ufrag:{}", c.ufrag),
        format!("a=ice-pwd:{}", c.pass),
        "a=ice-options:trickle".into(),
        format!("a=fingerprint:{f}"),
        "a=setup:active".into(),
        format!("a=rtpmap:{PAYLOAD_TYPE} opus/48000/2"),
    ]
    .join("\n")
}

fn rtc() -> Rtc {
    let mut exts = ExtensionMap::empty();
    exts.set(LEVEL_ID, Extension::AudioLevel);
    exts.set(TRANSPORT_CC_ID, Extension::TransportSequenceNumber);
    Rtc::builder()
        .set_rtp_mode(true)
        .clear_codecs()
        .enable_opus(true, false)
        .set_extension_map(exts)
        .build(Instant::now())
}

/// The address this machine uses to reach `to`.
async fn local_socket(to: SocketAddr) -> std::io::Result<UdpSocket> {
    let any: SocketAddr = if to.is_ipv4() { ([0, 0, 0, 0], 0).into() } else { (std::net::Ipv6Addr::UNSPECIFIED, 0).into() };
    let probe = UdpSocket::bind(any).await?;
    // Sends nothing: it only picks the route.
    probe.connect(to).await?;
    let ip = probe.local_addr()?.ip();
    UdpSocket::bind(SocketAddr::new(ip, 0)).await
}

/// The SSRC of an RTP packet with voice in it.
fn voice_ssrc(b: &[u8]) -> Option<u32> {
    (b.len() > 12 && b[0] >> 6 == 2 && b[1] & 0x7f == PAYLOAD_TYPE).then(|| u32::from_be_bytes([b[8], b[9], b[10], b[11]]))
}

fn close_reason(code: Option<u16>) -> End {
    match code {
        Some(4004) => lost("The voice server didn't accept this session."),
        Some(4014) => End::Over("You were disconnected from the call.".into()),
        Some(4022) => End::Over("The call ended.".into()),
        Some(4015) => lost("The voice server had a problem."),
        _ => lost("The connection to the voice server was lost."),
    }
}

struct Media {
    rtc: Rtc,
    mid: Mid,
    ssrc: Ssrc,
    socket: Option<(UdpSocket, SocketAddr, SocketAddr)>,
    known: HashSet<u32>,
    seq: u64,
    connected: bool,
}

/// Stay in the call until something ends it. Dropping the future leaves it.
///
/// `sound` starts once the server is ready for audio; what it makes comes through `from_engine`.
pub(crate) async fn run(
    job: Job,
    sound: impl FnOnce() -> Option<Sound>,
    mut from_engine: UnboundedReceiver<FromEngine>,
    mut settings: UnboundedReceiver<ToEngine>,
    news: UnboundedSender<News>,
) -> End {
    let mut ws = match gateway::connect(&job.url).await {
        Ok(ws) => ws,
        Err(e) => return End::Lost(e.message),
    };
    let mut sound_starts = Some(sound);
    let mut sound: Option<Sound> = None;
    let mut early: Vec<ToEngine> = vec![];
    let mut media: Option<Media> = None;
    let mut beat = tokio::time::interval(Duration::from_secs(30));
    beat.reset();
    let (mut beating, mut acked, mut nonce) = (false, true, 0u64);
    let deadline = tokio::time::sleep(SETUP);
    tokio::pin!(deadline);
    // Who each stream belongs to, and streams heard before anyone said so.
    let mut people: HashMap<u32, String> = HashMap::new();
    let mut unnamed: HashMap<u32, bool> = HashMap::new();
    let mut volumes: HashMap<String, f32> = HashMap::new();
    // Publishing can be missed when it comes before the server sees us connected.
    let mut publish = tokio::time::interval(Duration::from_secs(4));
    let mut published = false;
    let mut publish_tries = 0;
    let mut buf = vec![0u8; 2048];
    let mut talking = false;

    macro_rules! send {
        ($v:expr) => {
            if ws.send(Message::Text($v.to_string().into())).await.is_err() {
                return lost("The connection to the voice server was lost.");
            }
        };
    }

    loop {
        // Let WebRTC say what it wants until it only waits.
        let mut wake = Instant::now() + Duration::from_secs(1);
        if let Some(m) = &mut media
            && m.socket.is_some()
        {
            loop {
                match m.rtc.poll_output() {
                    Ok(Output::Timeout(t)) => {
                        wake = t;
                        break;
                    }
                    Ok(Output::Transmit(t)) => {
                        if let Some((s, ..)) = &m.socket {
                            // A full or unreachable network loses packets; ICE notices.
                            let _ = s.send_to(&t.contents, t.destination).await;
                        }
                    }
                    Ok(Output::Event(e)) => match e {
                        Event::Connected => {
                            m.connected = true;
                            deadline.as_mut().reset(tokio::time::Instant::now() + Duration::from_secs(86_400 * 365));
                            publish.reset_immediately();
                            let _ = news.send(News::Connected);
                        }
                        Event::IceConnectionStateChange(IceConnectionState::Disconnected) | Event::Closed => {
                            return lost("The connection to the voice server was lost.");
                        }
                        Event::RtpPacket(p) => {
                            if let Some(s) = &sound {
                                s.send(ToEngine::Heard(Heard { ssrc: *p.header.ssrc, seq: p.header.sequence_number, time: p.header.timestamp, payload: p.payload }));
                            }
                        }
                        _ => {}
                    },
                    Err(_) => return lost("The audio connection failed."),
                }
            }
        }

        let udp = async {
            match media.as_ref().and_then(|m| m.socket.as_ref()) {
                Some((s, ..)) => s.recv_from(&mut buf).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            r = udp => {
                let Some(m) = &mut media else { continue };
                let Some((_, local, _)) = m.socket else { continue };
                // On Windows, an unreachable port shows up as an error here.
                let Ok((n, from)) = r else { continue };
                let packet = &buf[..n];
                if let Some(ssrc) = voice_ssrc(packet)
                    && m.known.len() < MAX_STREAMS
                    && m.known.insert(ssrc)
                {
                    let mid = m.mid;
                    m.rtc.direct_api().expect_stream_rx(ssrc.into(), None, mid, None).suppress_nack(true);
                }
                if let Ok(r) = Receive::new(Protocol::Udp, from, local, packet)
                    && m.rtc.handle_input(Input::Receive(Instant::now(), r)).is_err()
                {
                    return lost("The audio connection failed.");
                }
            }
            _ = tokio::time::sleep_until(wake.into()) => {
                if let Some(m) = &mut media
                    && m.socket.is_some()
                    && m.rtc.handle_input(Input::Timeout(Instant::now())).is_err()
                {
                    return lost("The audio connection failed.");
                }
            }
            s = settings.recv() => {
                // The other end is gone: so is the call.
                let Some(s) = s else { return lost("The call ended.") };
                if let ToEngine::Person { user, gain } = s {
                    if let Some(sound) = &sound {
                        people.iter().filter(|(_, u)| **u == user).for_each(|(ssrc, _)| sound.send(ToEngine::Gain { ssrc: *ssrc, gain }));
                    }
                    volumes.insert(user, gain);
                    continue;
                }
                match &sound {
                    Some(sound) => sound.send(s),
                    None => early.push(s),
                }
            }
            Some(e) = from_engine.recv() => match e {
                FromEngine::Said { time, level, speech, payload } => {
                    if let Some(m) = &mut media && m.connected {
                        m.seq += 1;
                        let exts = ExtensionValues { audio_level: Some(level), voice_activity: Some(speech), ..Default::default() };
                        let (ssrc, seq) = (m.ssrc, m.seq);
                        if let Some(tx) = m.rtc.direct_api().stream_tx(&ssrc) {
                            tx.write_rtp(RtpWrite::new(PAYLOAD_TYPE.into(), seq.into(), time, Instant::now(), payload).ext_vals(exts));
                        }
                    }
                }
                FromEngine::Speaking { ssrc: None, on } => {
                    let _ = news.send(News::Speaking { user_id: job.user_id.clone(), on });
                    talking = on;
                    if let Some(m) = &media && m.connected {
                        send!(json!({ "op": 5, "d": { "speaking": u8::from(on), "delay": 0, "ssrc": *m.ssrc } }));
                    }
                }
                FromEngine::Speaking { ssrc: Some(s), on } => match people.get(&s) {
                    Some(u) => { let _ = news.send(News::Speaking { user_id: u.clone(), on }); }
                    None => { unnamed.insert(s, on); }
                },
                FromEngine::Trouble(t) => { let _ = news.send(News::Trouble(t)); }
            },
            _ = beat.tick(), if beating => {
                if !acked {
                    return lost("The voice server stopped answering.");
                }
                acked = false;
                nonce += 1;
                send!(json!({ "op": 3, "d": nonce }));
            }
            _ = publish.tick(), if !published && publish_tries < 5 && media.as_ref().is_some_and(|m| m.connected) => {
                publish_tries += 1;
                let ssrc = media.as_ref().map_or(0, |m| *m.ssrc);
                send!(json!({ "op": 12, "d": { "audio_ssrc": ssrc, "video_ssrc": 0, "rtx_ssrc": 0, "streams": [] } }));
                send!(json!({ "op": 5, "d": { "speaking": u8::from(talking), "delay": 0, "ssrc": ssrc } }));
            }
            _ = &mut deadline => {
                return lost(if media.is_some() {
                    "Couldn't reach the voice server with audio. A firewall may be blocking UDP."
                } else {
                    "The voice server did not answer in time."
                });
            }
            f = ws.next() => {
                let text = match f {
                    Some(Ok(Message::Text(t))) => t,
                    Some(Ok(Message::Close(c))) => return close_reason(c.map(|c| c.code.into())),
                    Some(Ok(_)) => continue,
                    Some(Err(_)) | None => return close_reason(None),
                };
                let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
                let d = v.get("d").unwrap_or(&Value::Null);
                let num = |k: &str| d.get(k).and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok());
                match v.get("op").and_then(Value::as_u64).unwrap_or(u64::MAX) {
                    8 => {
                        let ms = d.get("heartbeat_interval").and_then(Value::as_f64).unwrap_or(30_000.0).clamp(1_000.0, 60_000.0);
                        beat = tokio::time::interval(Duration::from_millis(ms as u64));
                        beat.reset();
                        beating = true;
                        send!(json!({ "op": 0, "d": {
                            "server_id": job.server_id, "user_id": job.user_id, "session_id": job.session_id,
                            "token": job.token, "video": false, "streams": [],
                        } }));
                    }
                    // A main gateway says hello with 10: the instance's voice address is wrong.
                    10 if !beating => return End::Over("This instance's voice server isn't set up correctly.".into()),
                    6 => acked = true,
                    2 if media.is_none() => {
                        let mut r = rtc();
                        let sdp = offer(&mut r);
                        let ssrc: Ssrc = num("ssrc").filter(|s| *s != 0).unwrap_or_else(rand_u32).into();
                        let mid: Mid = "0".into();
                        {
                            let mut api = r.direct_api();
                            api.declare_media(mid, MediaKind::Audio);
                            api.declare_stream_tx(ssrc, None, mid, None);
                        }
                        media = Some(Media { rtc: r, mid, ssrc, socket: None, known: HashSet::new(), seq: u64::from(rand_u32() as u16), connected: false });
                        send!(json!({ "op": 1, "d": {
                            "protocol": "webrtc", "data": sdp, "sdp": sdp,
                            "codecs": [
                                { "name": "opus", "type": "audio", "priority": 1000, "payload_type": PAYLOAD_TYPE },
                                // Arkta has no video; the server's own setup still wants its numbers.
                                { "name": "H264", "type": "video", "priority": 1000, "payload_type": 103, "rtx_payload_type": 104 },
                            ],
                        } }));
                    }
                    4 => {
                        let Some(m) = media.as_mut().filter(|m| m.socket.is_none()) else { continue };
                        let odd = || lost("The voice server's answer made no sense to Arkta.");
                        let Some(a) = d.get("sdp").and_then(Value::as_str).and_then(read_answer) else { return odd() };
                        let Ok(print) = a.fingerprint.parse::<Fingerprint>() else { return odd() };
                        let Ok(socket) = local_socket(a.address).await else { return lost("Couldn't open an audio connection.") };
                        let Ok(local) = socket.local_addr() else { return lost("Couldn't open an audio connection.") };
                        let (Ok(here), Ok(there)) = (Candidate::host(local, "udp"), Candidate::host(a.address, "udp")) else { return odd() };
                        {
                            let mut api = m.rtc.direct_api();
                            api.set_ice_controlling(true);
                            api.set_remote_ice_credentials(IceCreds { ufrag: a.creds.0, pass: a.creds.1 });
                            api.set_remote_fingerprint(print);
                        }
                        m.rtc.add_local_candidate(here);
                        m.rtc.add_remote_candidate(there);
                        if m.rtc.direct_api().start_dtls(true).is_err() {
                            return odd();
                        }
                        // The first check is only sent once time has moved (str0m issue 1176).
                        if m.rtc.handle_input(Input::Timeout(Instant::now())).is_err() {
                            return odd();
                        }
                        m.socket = Some((socket, local, a.address));
                        if let Some(start) = sound_starts.take() {
                            sound = start();
                        }
                        if let Some(s) = &sound {
                            early.drain(..).for_each(|e| s.send(e));
                        }
                    }
                    // Who a stream belongs to: with its start (12) or when they speak (5).
                    op @ (5 | 12) => {
                        let ssrc = num(if op == 5 { "ssrc" } else { "audio_ssrc" }).filter(|s| *s != 0);
                        let user = d.get("user_id").and_then(Value::as_str).filter(|u| api::is_snowflake(u));
                        if let (Some(s), Some(u)) = (ssrc, user)
                            && (people.contains_key(&s) || people.len() < MAX_STREAMS)
                        {
                            people.insert(s, u.to_string());
                            if let (Some(gain), Some(sound)) = (volumes.get(u), &sound) {
                                sound.send(ToEngine::Gain { ssrc: s, gain: *gain });
                            }
                            if let Some(on) = unnamed.remove(&s) {
                                let _ = news.send(News::Speaking { user_id: u.to_string(), on });
                            }
                        }
                    }
                    13 => {
                        if let Some(u) = d.get("user_id").and_then(Value::as_str) {
                            people.retain(|_, p| p != u);
                            let _ = news.send(News::Speaking { user_id: u.to_string(), on: false });
                            let _ = news.send(News::Left { user_id: u.to_string() });
                        }
                    }
                    // It took our audio.
                    15 => published = true,
                    _ => {}
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_answers_media_servers_give() {
        let a = "m=audio 3478 ICE/SDP\na=fingerprint:sha-256 AB:CD\nc=IN IP4 203.0.113.5\na=rtcp:3478\na=ice-ufrag:abcd\na=ice-pwd:secret\na=fingerprint:sha-256 AB:CD\na=candidate:1 1 UDP 4261412862 203.0.113.5 3478 typ host\n";
        let r = read_answer(a).unwrap();
        assert_eq!(r.address, "203.0.113.5:3478".parse().unwrap());
        assert_eq!(r.creds, ("abcd".into(), "secret".into()));
        assert_eq!(r.fingerprint, "sha-256 AB:CD");
        // Without an address, or only over TCP, there is nothing to connect to.
        assert_eq!(read_answer("a=ice-ufrag:a\na=ice-pwd:b\na=fingerprint:sha-256 AB"), None);
        assert_eq!(read_answer(&a.replace(" UDP ", " TCP ")), None);
        assert_eq!(read_answer(&a.replace("203.0.113.5 3478 typ", "evil.example 3478 typ")), None);
    }

    #[test]
    fn the_offer_has_what_media_servers_look_for() {
        let o = offer(&mut rtc());
        for want in ["a=ice-ufrag:", "a=ice-pwd:", "a=fingerprint:sha-256 ", "a=extmap:1 urn:ietf:params:rtp-hdrext:ssrc-audio-level", "a=setup:active"] {
            assert!(o.contains(want), "{want} in {o}");
        }
    }

    #[test]
    fn finds_voice_packets() {
        let mut p = vec![0x90, 0x80 | PAYLOAD_TYPE, 0, 1, 0, 0, 0, 0, 0, 0, 1, 2, 9];
        assert_eq!(voice_ssrc(&p), Some(258));
        p[1] = 200; // RTCP
        assert_eq!(voice_ssrc(&p), None);
        assert_eq!(voice_ssrc(&[0, 1, 0, 0]), None);
    }
}
