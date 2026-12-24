// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! A stand-in for Spacebar's voice server in tests: the same messages in the same order, an
//! ICE-lite address, and other people's audio in one stream under SSRCs it never announces in
//! SDP. Whatever you say comes back as user 2. It follows spacebarchat/server's `src/webrtc`
//! and its Pion media server; it is not a real one.

use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures::{SinkExt, StreamExt};
use serde_json::{Value, json};
use str0m::ice::IceCreds;
use str0m::media::{MediaKind, Mid};
use str0m::net::{Protocol, Receive};
use str0m::rtp::{Extension, ExtensionMap, RtpWrite, Ssrc};
use str0m::{Candidate, Event, Input, Output, Rtc};
use tokio::net::{TcpListener, TcpStream, UdpSocket};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;

pub(crate) const TOKEN: &str = "voice-token-123";
/// Who the echo pretends to be, and under which SSRC.
const ECHO: (&str, u32) = ("2", 777);

#[derive(Default)]
pub(crate) struct Seen {
    /// Voice packets that arrived.
    pub packets: AtomicUsize,
    /// Connections that got as far as audio.
    pub calls: AtomicUsize,
    /// Hang up (as if crashed) on this many connections, once they work.
    pub crashes: AtomicUsize,
    /// Say that user 2 left, on this many connections, once they work.
    pub leaves: AtomicUsize,
    /// `speaking` messages.
    pub speaking: Mutex<Vec<u64>>,
}

pub(crate) async fn serve() -> (u16, Arc<Seen>) {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    let seen = Arc::new(Seen::default());
    let s = seen.clone();
    tokio::spawn(async move {
        while let Ok((c, _)) = l.accept().await {
            tokio::spawn(call(c, s.clone()));
        }
    });
    (port, seen)
}

async fn call(c: TcpStream, seen: Arc<Seen>) {
    let Ok(mut ws) = tokio_tungstenite::accept_async(c).await else { return };
    let text = |v: Value| Message::Text(v.to_string().into());
    ws.send(text(json!({"op": 8, "d": {"heartbeat_interval": 1000}}))).await.unwrap();
    let mut rtc: Option<(Rtc, UdpSocket, SocketAddr)> = None;
    let mid: Mid = "0".into();
    let (mut connected, mut published, mut seq) = (false, false, 100u64);
    let mut packets = 0;
    let mut buf = vec![0; 2048];
    loop {
        let mut wake = Instant::now() + Duration::from_secs(1);
        let mut back = vec![];
        if let Some((r, udp, _)) = &mut rtc {
            loop {
                match r.poll_output().unwrap() {
                    Output::Timeout(t) => {
                        wake = t;
                        break;
                    }
                    Output::Transmit(t) => {
                        let _ = udp.send_to(&t.contents, t.destination).await;
                    }
                    Output::Event(Event::Connected) => {
                        connected = true;
                        seen.calls.fetch_add(1, Ordering::SeqCst);
                    }
                    Output::Event(Event::RtpPacket(p)) => {
                        assert!(p.header.ext_vals.audio_level.is_some(), "the level comes with every packet");
                        seen.packets.fetch_add(1, Ordering::SeqCst);
                        packets += 1;
                        back.push(p);
                    }
                    Output::Event(_) => {}
                }
            }
            for p in back.drain(..).filter(|_| published) {
                seq += 1;
                let ssrc: Ssrc = ECHO.1.into();
                r.direct_api().stream_tx(&ssrc).unwrap().write_rtp(RtpWrite::new(111.into(), seq.into(), p.header.timestamp, Instant::now(), p.payload));
                wake = Instant::now();
            }
        }
        if packets > 25 && seen.crashes.try_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1)).is_ok() {
            let _ = ws.close(Some(CloseFrame { code: 4015.into(), reason: "".into() })).await;
            return;
        }
        if packets > 25 && seen.leaves.try_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1)).is_ok() {
            ws.send(text(json!({"op": 13, "d": {"user_id": "2"}}))).await.unwrap();
        }
        let udp = async {
            match &rtc {
                Some((_, u, _)) => u.recv_from(&mut buf).await.ok(),
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            Some((n, from)) = udp => {
                let (r, _, local) = rtc.as_mut().unwrap();
                let ssrc = u32::from_be_bytes([buf[8], buf[9], buf[10], buf[11]]);
                if buf[0] >> 6 == 2 && buf[1] & 0x7f == 111 {
                    r.direct_api().expect_stream_rx(ssrc.into(), None, mid, None);
                }
                if let Ok(p) = Receive::new(Protocol::Udp, from, *local, &buf[..n]) {
                    r.handle_input(Input::Receive(Instant::now(), p)).unwrap();
                }
            }
            _ = tokio::time::sleep_until(wake.into()) => {
                if let Some((r, ..)) = &mut rtc {
                    r.handle_input(Input::Timeout(Instant::now())).unwrap();
                }
            }
            m = ws.next() => {
                let Some(Ok(m)) = m else { return };
                let Message::Text(t) = m else { continue };
                let v: Value = serde_json::from_str(&t).unwrap();
                let d = &v["d"];
                match v["op"].as_u64().unwrap() {
                    0 => {
                        // A server, or a direct message.
                        assert!(d["server_id"] == "7" || d["server_id"] == "20");
                        assert_eq!((Some("7"), d["user_id"].as_str(), d["session_id"].as_str()), (Some("7"), Some("1"), Some("S")));
                        if d["token"] != TOKEN {
                            let _ = ws.close(Some(CloseFrame { code: 4004.into(), reason: "".into() })).await;
                            return;
                        }
                        ws.send(text(json!({"op": 2, "d": {"ssrc": 5000, "ip": "127.0.0.1", "port": 1, "modes": ["xsalsa20_poly1305"], "experiments": [], "streams": []}}))).await.unwrap();
                    }
                    1 => {
                        assert_eq!(d["protocol"], "webrtc");
                        assert_eq!(d["codecs"][0]["payload_type"], 111);
                        let sdp = d["sdp"].as_str().unwrap();
                        let line = |k: &str| sdp.lines().find_map(|l| l.strip_prefix(k)).unwrap().to_string();
                        let udp = UdpSocket::bind("127.0.0.1:0").await.unwrap();
                        let mut at = udp.local_addr().unwrap();
                        // From the Android emulator, this computer has another address.
                        if let Ok(ip) = std::env::var("ARKTA_MOCK_MEDIA") {
                            at.set_ip(ip.parse().unwrap());
                        }
                        let mut exts = ExtensionMap::empty();
                        exts.set(1, Extension::AudioLevel);
                        exts.set(3, Extension::TransportSequenceNumber);
                        let mut r = Rtc::builder().set_ice_lite(true).set_rtp_mode(true).clear_codecs().enable_opus(true, false).set_extension_map(exts).build(Instant::now());
                        r.add_local_candidate(Candidate::host(at, "udp").unwrap());
                        let mut api = r.direct_api();
                        api.set_ice_controlling(false);
                        api.set_remote_ice_credentials(IceCreds { ufrag: line("a=ice-ufrag:"), pass: line("a=ice-pwd:") });
                        api.set_remote_fingerprint(line("a=fingerprint:").parse().unwrap());
                        api.start_dtls(false).unwrap();
                        api.declare_media(mid, MediaKind::Audio);
                        api.declare_stream_tx(ECHO.1.into(), None, mid, None);
                        let (c, f) = (api.local_ice_credentials(), api.local_dtls_fingerprint().to_string());
                        rtc = Some((r, udp, at));
                        let answer = format!(
                            "m=audio {p} ICE/SDP\na=fingerprint:{f}\nc=IN IP4 {ip}\na=rtcp:{p}\na=ice-ufrag:{}\na=ice-pwd:{}\na=fingerprint:{f}\na=candidate:1 1 UDP 4261412862 {ip} {p} typ host\n",
                            c.ufrag, c.pass, p = at.port(), ip = at.ip()
                        );
                        ws.send(text(json!({"op": 4, "d": {"video_codec": "H264", "audio_codec": "opus", "sdp": answer, "media_session_id": "S"}}))).await.unwrap();
                        ws.send(text(json!({"op": 11, "d": {"user_ids": ["1", "2"]}}))).await.unwrap();
                    }
                    3 => ws.send(text(json!({"op": 6, "d": d}))).await.unwrap(),
                    5 => seen.speaking.lock().unwrap().push(d["speaking"].as_u64().unwrap()),
                    // Too early is ignored, as the real one does after three seconds.
                    12 if connected => {
                        assert_eq!((d["audio_ssrc"].as_u64(), d["video_ssrc"].as_u64()), (Some(5000), Some(0)));
                        published = true;
                        ws.send(text(json!({"op": 15, "d": {"any": 100}}))).await.unwrap();
                        ws.send(text(json!({"op": 5, "d": {"user_id": ECHO.0, "speaking": 1, "ssrc": 0}}))).await.unwrap();
                        ws.send(text(json!({"op": 12, "d": {"user_id": ECHO.0, "audio_ssrc": ECHO.1, "video_ssrc": 0, "rtx_ssrc": 0, "streams": []}}))).await.unwrap();
                    }
                    _ => {}
                }
            }
        }
    }
}
