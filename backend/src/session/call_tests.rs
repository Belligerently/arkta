// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Whole calls between two sessions, through a tiny in-memory XMPP server that passes their
//! stanzas on. The audio connection between them is a real one, on this machine; sound is
//! made up and recorded.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures::{SinkExt, StreamExt};
use tokio::sync::mpsc;
use tokio_xmpp::Stanza;
use tokio_xmpp::jid::{BareJid, Jid};
use tokio_xmpp::minidom::Element;
use tokio_xmpp::parsers::bind::{BindFeature, BindResponse};
use tokio_xmpp::parsers::iq::Iq;
use tokio_xmpp::parsers::message::Message;
use tokio_xmpp::parsers::ns;
use tokio_xmpp::parsers::stream_features::StreamFeatures;
use tokio_xmpp::stanzastream::{Connection, XmppStream};
use tokio_xmpp::xmlstream::{ReadError, StreamHeader, Timeouts, XmppStreamElement, accept_stream, initiate_stream};

use super::{Connector, Links, SessionCmd, run_with};
use crate::ipc::{Command, ConnState, Event};
use crate::voice::audio::fake::{Fake, pitch};
use crate::voice::devices;

const ME: &str = "me@example.org/desk";
const ANA: &str = "ana@example.org/phone";
/// Not on anyone's list.
const EVE: &str = "eve@example.org/lair";

#[derive(Default)]
struct Hub {
    /// Who is on, by full address.
    on: Mutex<HashMap<String, mpsc::UnboundedSender<Stanza>>>,
    /// Everything about calls that went through, as text.
    log: Mutex<Vec<String>>,
}

impl Hub {
    fn pass(&self, to: &Jid, s: impl Fn() -> Stanza) {
        let on = self.on.lock().unwrap();
        for (full, tx) in on.iter() {
            if to.to_string() == *full || (to.resource().is_none() && full.starts_with(&format!("{to}/"))) {
                let _ = tx.send(s());
            }
        }
    }

    fn saw(&self, what: &str) -> usize {
        self.log.lock().unwrap().iter().filter(|l| l.contains(what)).count()
    }
}

async fn serve(mut s: XmppStream, full: &'static str, hub: Arc<Hub>) {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let me: Jid = full.parse().unwrap();
    loop {
        let el = tokio::select! {
            Some(out) = rx.recv() => {
                if s.send(&out).await.is_err() {
                    return;
                }
                continue;
            }
            el = s.next() => match el {
                Some(Ok(el)) => match el.into_read_error() {
                    Ok(el) => el,
                    Err(_) => continue,
                },
                Some(Err(ReadError::SoftTimeout)) => continue,
                _ => return,
            },
        };
        let XmppStreamElement::Stanza(st) = el else { continue };
        match st {
            Stanza::Message(mut m) => {
                let Some(to) = m.to.clone() else { continue };
                m.from = Some(me.clone());
                hub.log.lock().unwrap().push(String::from(&Element::from(m.clone())));
                hub.pass(&to, || m.clone().into());
            }
            Stanza::Iq(iq) => {
                let (to, id) = match &iq {
                    Iq::Get { to, id, .. } | Iq::Set { to, id, .. } | Iq::Result { to, id, .. } | Iq::Error { to, id, .. } => (to.clone(), id.clone()),
                };
                if let Some(to) = to.filter(|t| t.resource().is_some()) {
                    let iq = iq.with_from(me.clone());
                    hub.log.lock().unwrap().push(String::from(&Element::from(iq.clone())));
                    hub.pass(&to, || iq.clone().into());
                    continue;
                }
                let payload: Option<Element> = match &iq {
                    Iq::Set { payload, .. } if payload.is("bind", ns::BIND) => {
                        hub.on.lock().unwrap().insert(full.into(), tx.clone());
                        Some(BindResponse { jid: full.parse().unwrap() }.into())
                    }
                    Iq::Get { payload, .. } if payload.is("query", ns::ROSTER) && full != EVE => {
                        let other = if full == ME { "ana@example.org" } else { "me@example.org" };
                        Some(format!("<query xmlns='jabber:iq:roster'><item jid='{other}' subscription='both'/></query>").parse().unwrap())
                    }
                    Iq::Get { .. } | Iq::Set { .. } => None,
                    _ => continue,
                };
                if s.send(&Iq::Result { from: None, to: Some(me.clone()), id, payload }).await.is_err() {
                    return;
                }
            }
            _ => {}
        }
    }
}

fn connector(full: &'static str, hub: Arc<Hub>) -> impl FnMut(&Links) -> Connector {
    move |_| {
        let hub = hub.clone();
        Box::new(move |_, slot| {
            let hub = hub.clone();
            tokio::spawn(async move {
                let me: BareJid = full.parse::<Jid>().unwrap().to_bare();
                let bare = me.to_string();
                let (client, server) = tokio::io::duplex(1 << 16);
                let b = bare.clone();
                tokio::spawn(async move {
                    let s = accept_stream(tokio::io::BufReader::new(server), "jabber:client", Timeouts::default()).await.unwrap();
                    let header = StreamHeader { to: Some(Cow::Owned(b)), from: Some(Cow::Borrowed("example.org")), id: Some(Cow::Borrowed("s1")) };
                    let features = StreamFeatures { bind: Some(BindFeature { required: true }), ..Default::default() };
                    let s = s.send_header(header).await.unwrap().send_features(&features).await.unwrap();
                    serve(s.box_stream(), full, hub).await;
                });
                let header = StreamHeader { from: Some(Cow::Owned(bare)), to: Some(Cow::Borrowed("example.org")), id: None };
                let pending = initiate_stream(tokio::io::BufReader::new(client), "jabber:client", header, Timeouts::default()).await.unwrap();
                let (features, stream) = pending.recv_features().await.unwrap();
                let _ = slot.send(Connection { stream: stream.box_stream(), features, identity: me.into() });
            });
        })
    }
}

struct Side {
    tx: mpsc::Sender<SessionCmd>,
    rx: mpsc::UnboundedReceiver<Event>,
}

impl Side {
    async fn sign_in(full: &'static str, hub: &Arc<Hub>) -> Self {
        let (out, rx) = mpsc::unbounded_channel();
        let (tx, cmds) = mpsc::channel(16);
        tokio::spawn(run_with(full.parse::<Jid>().unwrap().to_bare(), None, cmds, out, connector(full, hub.clone())));
        let mut s = Self { tx, rx };
        s.until("online", |e| matches!(e, Event::ConnectionState { state: ConnState::Online, .. })).await;
        s.until("contacts", |e| matches!(e, Event::Contacts { .. })).await;
        s
    }

    async fn until(&mut self, what: &str, f: impl Fn(&Event) -> bool) -> Event {
        loop {
            let e = tokio::time::timeout(Duration::from_secs(12), self.rx.recv()).await.unwrap_or_else(|_| panic!("timed out waiting for {what}")).expect("events closed");
            if f(&e) {
                return e;
            }
        }
    }

    /// The next news about the call, which must be this state.
    async fn call(&mut self, want: &str) -> Option<String> {
        let e = self.until(want, |e| matches!(e, Event::XCall { .. })).await;
        let Event::XCall { state, error, .. } = e else { unreachable!() };
        assert_eq!(state, want, "{error:?}");
        error
    }

    async fn say(&self, c: Command) {
        self.tx.send(SessionCmd::Extra(c)).await.unwrap();
    }

    async fn start(&self, jid: &str) {
        self.say(Command::XCallStart { jid: jid.into(), muted: false, input: None, output: None }).await;
    }

    async fn answer(&self) {
        self.say(Command::XCallAnswer { muted: false, input: None, output: None }).await;
    }
}

type Played = Arc<Mutex<Vec<i16>>>;

/// The first device made says 440 Hz, the second 880 Hz.
fn tones() -> Arc<Mutex<Vec<Played>>> {
    let all: Arc<Mutex<Vec<Played>>> = Arc::default();
    let a = all.clone();
    *devices::FAKE.lock().unwrap() = Some(Arc::new(move || {
        let played = Played::default();
        let mut a = a.lock().unwrap();
        a.push(played.clone());
        Box::new(Fake { tone: if a.len() == 1 { 440.0 } else { 880.0 }, played, rate: 48_000 })
    }));
    all
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn a_call_from_ringing_to_hanging_up() {
    let _turn = devices::TURN.lock().await;
    let played = tones();
    let hub = Arc::new(Hub::default());
    let (mut me, mut ana) = tokio::join!(Side::sign_in(ME, &hub), Side::sign_in(ANA, &hub));

    me.start("ana@example.org").await;
    me.call("calling").await;
    let ring = ana.until("it rings", |e| matches!(e, Event::XCall { .. })).await;
    assert!(matches!(ring, Event::XCall { state: "incoming", jid, incoming: true, video: false, .. } if jid == "me@example.org"));
    me.call("ringing").await;
    // Nothing about the network has been told to anyone yet, and no device is open.
    assert_eq!((hub.saw("ice-udp"), hub.saw("<candidate"), played.lock().unwrap().len()), (0, 0, 0));

    ana.answer().await;
    for s in [&mut ana, &mut me] {
        s.call("connecting").await;
        s.call("connected").await;
        s.until("them speaking", |e| matches!(e, Event::XCallSpeaking { me: false, on: true })).await;
    }
    tokio::time::sleep(Duration::from_millis(1800)).await;
    {
        let all = played.lock().unwrap();
        assert_eq!(all.len(), 2);
        for (p, hz) in all.iter().zip([880.0, 440.0]) {
            let p = p.lock().unwrap();
            let got = pitch(&p[p.len() - 24_000..], 48_000);
            assert!((got - hz).abs() < 25.0, "heard {got} Hz, not {hz}");
        }
    }

    me.say(Command::XCallMute { muted: true, deafened: false }).await;
    ana.until("they see me muted", |e| matches!(e, Event::XCallPeerMuted { on: true })).await;
    ana.until("and hear nothing", |e| matches!(e, Event::XCallSpeaking { me: false, on: false })).await;

    me.say(Command::XCallEnd).await;
    assert_eq!(me.call("idle").await, None);
    assert_eq!(ana.call("idle").await.as_deref(), Some("The call ended."));
    assert_eq!((hub.saw("session-initiate"), hub.saw("session-accept"), hub.saw("session-terminate"), hub.saw("<error")), (1, 1, 1, 0));
    *devices::FAKE.lock().unwrap() = None;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn calls_that_nobody_takes() {
    let _turn = devices::TURN.lock().await;
    let hub = Arc::new(Hub::default());
    let (mut me, mut ana, mut eve) = tokio::join!(Side::sign_in(ME, &hub), Side::sign_in(ANA, &hub), Side::sign_in(EVE, &hub));

    // Turned down.
    me.start("ana@example.org").await;
    me.call("calling").await;
    ana.call("incoming").await;
    me.call("ringing").await;
    ana.say(Command::XCallEnd).await;
    assert_eq!(ana.call("idle").await, None);
    assert_eq!(me.call("idle").await.as_deref(), Some("They declined the call."));

    // Never mind.
    me.start("ana@example.org").await;
    me.call("calling").await;
    ana.call("incoming").await;
    me.call("ringing").await;
    // Someone who isn't a contact doesn't ring, and learns nothing.
    let before = hub.saw("ringing");
    eve.start("me@example.org").await;
    eve.call("calling").await;
    me.until("eve tried", |e| matches!(e, Event::XCallMissed { jid, known: false, .. } if jid == "eve@example.org")).await;
    assert_eq!((hub.saw("ringing"), hub.saw("to='eve@")), (before, 0));
    me.say(Command::XCallEnd).await;
    me.call("idle").await;
    ana.call("idle").await;
    ana.until("missed", |e| matches!(e, Event::XCallMissed { jid, known: true, .. } if jid == "me@example.org")).await;

    // An old ring that waited on the server is a missed call.
    let mut m = Message::chat(Some("me@example.org".parse::<Jid>().unwrap()));
    m.from = Some(ANA.parse().unwrap());
    m.payloads = vec![
        "<propose xmlns='urn:xmpp:jingle-message:0' id='old'><description xmlns='urn:xmpp:jingle:apps:rtp:1' media='audio'/></propose>".parse().unwrap(),
        "<delay xmlns='urn:xmpp:delay' stamp='2026-01-02T03:04:05Z'/>".parse().unwrap(),
    ];
    hub.pass(&ME.parse().unwrap(), || m.clone().into());
    me.until("missed while away", |e| matches!(e, Event::XCallMissed { timestamp: 1_767_323_045_000, known: true, .. })).await;
}

/// Both call at the same moment: that is one call, and nobody has to pick up.
#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn two_calls_that_cross_become_one() {
    let _turn = devices::TURN.lock().await;
    let played = tones();
    let hub = Arc::new(Hub::default());
    let (mut me, mut ana) = tokio::join!(Side::sign_in(ME, &hub), Side::sign_in(ANA, &hub));
    tokio::join!(me.start("ana@example.org"), ana.start("me@example.org"));
    for s in [&mut me, &mut ana] {
        s.until("connected", |e| matches!(e, Event::XCall { state: "connected", .. })).await;
    }
    // The sound opens on its own thread, a moment after the connection.
    for _ in 0..40 {
        if played.lock().unwrap().len() == 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!((hub.saw("session-accept"), played.lock().unwrap().len()), (1, 2));
    // One of them a moment later, when it rings there already: that picks up.
    me.say(Command::XCallEnd).await;
    ana.until("over", |e| matches!(e, Event::XCall { state: "idle", .. })).await;
    me.start("ana@example.org").await;
    ana.call("incoming").await;
    ana.start("me@example.org").await;
    for s in [&mut me, &mut ana] {
        s.until("connected again", |e| matches!(e, Event::XCall { state: "connected", .. })).await;
    }
    // Signing out hangs up.
    me.tx.send(SessionCmd::Close).await.unwrap();
    ana.until("over", |e| matches!(e, Event::XCall { state: "idle", .. })).await;
    *devices::FAKE.lock().unwrap() = None;
}
