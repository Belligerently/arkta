// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! The session loop against a tiny in-memory XMPP server (no TLS, no sign-in: the
//! connector hands over a stream that is already past both). It checks what a wake
//! does: a ping that is answered changes nothing; one that isn't replaces the stream.

use std::borrow::Cow;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures::{SinkExt, StreamExt};
use tokio::sync::mpsc;
use tokio_xmpp::Stanza;
use tokio_xmpp::jid::BareJid;
use tokio_xmpp::parsers::bind::{BindFeature, BindResponse};
use tokio_xmpp::parsers::iq::Iq;
use tokio_xmpp::parsers::ns;
use tokio_xmpp::parsers::stream_features::StreamFeatures;
use tokio_xmpp::stanzastream::{Connection, XmppStream};
use tokio_xmpp::xmlstream::{StreamHeader, Timeouts, XmppStreamElement, accept_stream, initiate_stream};

use super::{Connector, Links, SessionCmd, run_with};
use crate::ipc::{ConnState, Event};

#[derive(Default)]
struct Server {
    connections: AtomicUsize,
    pings: AtomicUsize,
    /// Set: pings go unanswered (a connection that died without a word).
    mute: AtomicBool,
}

const ME: &str = "me@example.org";

/// Answers resource binding and every get/set with an empty result; pings unless muted.
async fn serve(mut s: XmppStream, st: Arc<Server>) {
    while let Some(el) = s.next().await {
        let el = match el {
            Ok(el) => match el.into_read_error() {
                Ok(el) => el,
                Err(_) => continue,
            },
            Err(tokio_xmpp::xmlstream::ReadError::SoftTimeout) => continue,
            Err(_) => break,
        };
        let XmppStreamElement::Stanza(Stanza::Iq(iq)) = el else { continue };
        let reply = match iq {
            Iq::Set { from, to, id, payload } if payload.is("bind", ns::BIND) => {
                let jid = format!("{ME}/arkta").parse().unwrap();
                Iq::Result { from: to, to: from, id, payload: Some(BindResponse { jid }.into()) }
            }
            Iq::Get { from, to, id, payload } if payload.is("ping", ns::PING) => {
                st.pings.fetch_add(1, Ordering::SeqCst);
                if st.mute.load(Ordering::SeqCst) {
                    continue;
                }
                Iq::Result { from: to, to: from, id, payload: None }
            }
            Iq::Get { from, to, id, .. } | Iq::Set { from, to, id, .. } => Iq::Result { from: to, to: from, id, payload: None },
            _ => continue,
        };
        if s.send(&reply).await.is_err() {
            break;
        }
    }
}

/// A connector whose every connection is a fresh in-memory pipe to [`serve`].
fn connector(st: Arc<Server>) -> impl FnMut(&Links) -> Connector {
    move |_| {
        let st = st.clone();
        Box::new(move |_, slot| {
            let st = st.clone();
            tokio::spawn(async move {
                st.connections.fetch_add(1, Ordering::SeqCst);
                let me: BareJid = ME.parse().unwrap();
                let (client, server) = tokio::io::duplex(1 << 16);
                let st2 = st.clone();
                let domain = me.domain().to_string();
                tokio::spawn(async move {
                    let s = accept_stream(tokio::io::BufReader::new(server), "jabber:client", Timeouts::default()).await.unwrap();
                    let s = s
                        .send_header(StreamHeader { to: Some(Cow::Borrowed(ME)), from: Some(Cow::Owned(domain)), id: Some(Cow::Borrowed("s1")) })
                        .await
                        .unwrap();
                    let features = StreamFeatures { bind: Some(BindFeature { required: true }), ..Default::default() };
                    let s = s.send_features(&features).await.unwrap();
                    serve(s.box_stream(), st2).await;
                });
                let header = StreamHeader { from: Some(Cow::Borrowed(ME)), to: Some(Cow::Owned(me.domain().to_string())), id: None };
                let pending = initiate_stream(tokio::io::BufReader::new(client), "jabber:client", header, Timeouts::default()).await.unwrap();
                let (features, stream) = pending.recv_features().await.unwrap();
                let _ = slot.send(Connection { stream: stream.box_stream(), features, identity: me.into() });
            });
        })
    }
}

async fn until(rx: &mut mpsc::UnboundedReceiver<Event>, what: &str, f: impl Fn(&Event) -> bool) {
    loop {
        let ev = tokio::time::timeout(Duration::from_secs(15), rx.recv())
            .await
            .unwrap_or_else(|_| panic!("timed out waiting for {what}"))
            .expect("events closed");
        if f(&ev) {
            return;
        }
    }
}

fn is_state(ev: &Event, want: ConnState) -> bool {
    matches!(ev, Event::ConnectionState { state, .. } if *state == want)
}

#[tokio::test]
async fn wake_pings_and_replaces_a_dead_stream() {
    let st = Arc::new(Server::default());
    let (out, mut rx) = mpsc::unbounded_channel();
    let (tx, cmds) = mpsc::channel(16);
    tokio::spawn(run_with(ME.parse().unwrap(), None, cmds, out, connector(st.clone())));
    until(&mut rx, "online", |e| is_state(e, ConnState::Online)).await;

    // Answered: nothing else happens.
    tx.send(SessionCmd::Wake).await.unwrap();
    let quiet = tokio::time::Instant::now() + Duration::from_secs(10);
    while let Ok(Some(e)) = tokio::time::timeout_at(quiet, rx.recv()).await {
        assert!(!is_state(&e, ConnState::Reconnecting), "a healthy stream was replaced");
    }
    assert_eq!((st.pings.load(Ordering::SeqCst), st.connections.load(Ordering::SeqCst)), (1, 1));

    // Unanswered: after the probe the stream is replaced, and the new one comes online.
    st.mute.store(true, Ordering::SeqCst);
    let asked = tokio::time::Instant::now();
    tx.send(SessionCmd::Wake).await.unwrap();
    until(&mut rx, "reconnecting", |e| is_state(e, ConnState::Reconnecting)).await;
    assert!(asked.elapsed() < Duration::from_secs(10), "noticed within the probe");
    st.mute.store(false, Ordering::SeqCst);
    until(&mut rx, "online again", |e| is_state(e, ConnState::Online)).await;
    assert_eq!((st.pings.load(Ordering::SeqCst), st.connections.load(Ordering::SeqCst)), (2, 2));

    tx.send(SessionCmd::Close).await.unwrap();
    until(&mut rx, "disconnected", |e| is_state(e, ConnState::Disconnected)).await;
}
