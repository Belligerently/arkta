// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Everyday chat features on top of the session: your own presence, roster
//! editing, chat states (XEP-0085), delivery receipts (XEP-0184), message
//! carbons (XEP-0280) and server history (XEP-0313 with RSM, XEP-0059).
//! Every stanza is built and parsed with xmpp-parsers.

use super::*;
use crate::ipc::HistoryItem;
use tokio_xmpp::parsers::{
    carbons,
    chatstates::ChatState,
    data_forms::{DataForm, DataFormType, Field, FieldType},
    mam,
    receipts,
    roster::{Ask, Item as RosterItem, Subscription},
    rsm::SetQuery as RsmQuery,
    stanza_id::OriginId,
};

/// Messages per history page.
pub(super) const HISTORY_PAGE: usize = 50;
/// Longest status message sent (characters).
const STATUS_MAX: usize = 200;

/// A history request waiting for its `<fin/>`.
pub(super) struct MamQuery {
    /// The DM peer (bare JID) or room.
    pub jid: BareJid,
    pub room: bool,
    pub before: Option<String>,
    pub items: Vec<HistoryItem>,
    /// Reactions and retractions found in the page, sent after it.
    pub extra: Vec<Event>,
}

pub(super) fn show_value(show: &str) -> (Option<Show>, &'static str) {
    match show {
        "away" => (Some(Show::Away), "away"),
        "xa" => (Some(Show::Xa), "xa"),
        "dnd" => (Some(Show::Dnd), "dnd"),
        _ => (None, "online"),
    }
}

fn state_name(s: &ChatState) -> &'static str {
    match s {
        ChatState::Active => "active",
        ChatState::Composing => "composing",
        ChatState::Gone => "gone",
        ChatState::Inactive => "inactive",
        ChatState::Paused => "paused",
    }
}

fn payload<T: TryFrom<Element>>(m: &Message, name: &str, ns: &str) -> Option<T> {
    m.payloads.iter().find(|p| p.is(name, ns)).and_then(|p| T::try_from(p.clone()).ok())
}

/// When a message was really sent, if the server kept it for us (XEP-0203).
pub(super) fn delayed_ms(m: &Message) -> Option<u64> {
    payload::<Delay>(m, "delay", ns::DELAY).as_ref().map(stamp_ms)
}

fn stamp_ms(d: &Delay) -> u64 {
    (d.stamp.0.timestamp_millis().max(0) as u64).min(now_ms())
}

/// The message's own id: origin-id when present, else its id attribute.
fn message_id(m: &Message) -> Option<String> {
    payload::<OriginId>(m, "origin-id", ns::SID)
        .map(|o| o.id)
        .or_else(|| m.id.as_ref().map(|i| i.0.clone()))
}

impl Ctx {
    // ───────────── own presence ─────────────

    /// Remember your availability (sent now if online, or by `on_online`).
    pub(super) fn set_own(&mut self, show: &str, status: Option<String>) {
        let (_, name) = show_value(show);
        self.my_show = name;
        self.my_status = status
            .map(|s| s.trim().chars().filter(|c| !c.is_control()).take(STATUS_MAX).collect::<String>())
            .filter(|s| !s.is_empty());
        self.emit(Event::OwnPresence { show: self.my_show, status: self.my_status.clone() });
    }

    /// Available presence with caps (so the server keeps sending PEP updates),
    /// carrying your chosen availability and status.
    pub(super) fn own_presence(&self) -> Presence {
        let mut p = Presence::available().with_payload(self.caps.clone());
        p.show = show_value(self.my_show).0;
        if let Some(s) = &self.my_status {
            p.set_status(Lang::default(), s.clone());
        }
        p
    }

    pub(super) async fn send_own_presence(&mut self, stream: &mut StanzaStream) {
        let p = self.own_presence();
        self.send(stream, p).await;
        // Rooms only see presence sent to them: update each joined one.
        let joined: Vec<Jid> = self
            .rooms
            .iter()
            .filter(|(_, r)| r.joined)
            .filter_map(|(room, r)| room.with_resource_str(&r.nick).ok().map(Jid::from))
            .collect();
        for to in joined {
            let mut p = Presence::available();
            p.show = show_value(self.my_show).0;
            if let Some(s) = &self.my_status {
                p.set_status(Lang::default(), s.clone());
            }
            self.send(stream, p.with_to(to)).await;
        }
    }

    // ───────────── roster ─────────────

    fn roster_set(&self, id: String, item: RosterItem) -> Iq {
        Iq::from_set(id, Roster { ver: None, items: vec![item] })
    }

    pub(super) async fn edit_roster(
        &mut self,
        stream: &mut StanzaStream,
        jid: &str,
        name: Option<String>,
        subscription: Subscription,
        what: &'static str,
    ) -> Option<BareJid> {
        let Ok(bare) = BareJid::from_str(jid.trim()) else {
            self.emit(Event::error("invalid_input", "That isn't a valid address."));
            return None;
        };
        if bare == self.own || bare.node().is_none() {
            self.emit(Event::error("invalid_input", "That isn't someone's address."));
            return None;
        }
        let name = name
            .map(|n| n.trim().chars().filter(|c| !c.is_control()).take(100).collect::<String>())
            .filter(|n| !n.is_empty());
        let item = RosterItem {
            jid: bare.clone(),
            name,
            subscription,
            ask: Ask::None,
            groups: vec![],
            approved: None,
        };
        let id = self.next_id("rset");
        let iq = self.roster_set(id.clone(), item);
        self.pending
            .insert(id, (Pending::RosterSet { jid: bare.to_string(), what }, Instant::now() + IQ_TIMEOUT));
        self.send(stream, iq).await;
        Some(bare)
    }

    pub(super) async fn add_contact(&mut self, stream: &mut StanzaStream, jid: String, name: Option<String>) {
        if let Some(bare) = self.edit_roster(stream, &jid, name, Subscription::None, "add").await {
            // Ask to see their presence; the roster push then shows "pending".
            self.send(stream, Presence::new(PresenceType::Subscribe).with_to(Jid::from(bare))).await;
        }
    }

    pub(super) fn roster_failed(&self, jid: &str, what: &str, e: Option<&StanzaError>) {
        let why = match e.map(|e| &e.defined_condition) {
            Some(DefinedCondition::NotAcceptable) => "the server refused that name or address",
            Some(DefinedCondition::NotAllowed | DefinedCondition::Forbidden) => "the server doesn't allow it",
            Some(_) => "the server returned an error",
            None => "the server did not answer",
        };
        let verb = match what {
            "add" => "add",
            "rename" => "rename",
            _ => "remove",
        };
        self.emit(Event::error("remote", format!("Could not {verb} {jid}: {why}.")));
    }

    // ───────────── chat states and receipts ─────────────

    /// Typing notices go only to people who already know you: roster contacts,
    /// or someone who sent you chat states first.
    pub(super) async fn send_chat_state(&mut self, stream: &mut StanzaStream, to: String, state: String) {
        let Ok(bare) = BareJid::from_str(to.trim()) else { return };
        let key = bare.to_string();
        if self.rooms.contains_key(&bare) || !(self.roster.contains_key(&key) || self.chat_peers.contains(&key)) {
            return;
        }
        let st = match state.as_str() {
            "composing" => ChatState::Composing,
            "paused" => ChatState::Paused,
            "active" => ChatState::Active,
            _ => return,
        };
        self.send(stream, Message::chat(Some(Jid::from(bare))).with_payload(st)).await;
    }

    /// Payloads for an outgoing DM: ask for a delivery receipt, and say we're
    /// active (only to people we'd send chat states to).
    pub(super) fn outgoing_payloads(&self, to: &Jid) -> Vec<Element> {
        let key = to.to_bare().to_string();
        let mut out = vec![Element::from(receipts::Request)];
        if self.roster.contains_key(&key) || self.chat_peers.contains(&key) {
            out.push(Element::from(ChatState::Active));
        }
        out
    }

    // ───────────── carbons ─────────────

    pub(super) async fn enable_carbons(&mut self, stream: &mut StanzaStream) {
        self.iq(stream, "carbons", |id| Iq::from_set(id, carbons::Enable), Pending::Carbons).await;
    }

    /// A carbon copy (XEP-0280). Returns false if `m` isn't one. Copies are only
    /// trusted from our own bare JID: anyone else could forge "you sent this".
    pub(super) async fn on_carbon(&mut self, stream: &mut StanzaStream, m: &Message) -> bool {
        let received = payload::<carbons::Received>(m, "received", ns::CARBONS);
        let sent = payload::<carbons::Sent>(m, "sent", ns::CARBONS);
        if received.is_none() && sent.is_none() {
            return false;
        }
        if !self.carbon_from_self(m) {
            return true; // forged: drop it
        }
        if let Some(r) = received {
            let inner = r.forwarded.message;
            // Room traffic and our own messages are never carbons we act on.
            if self.on_call_message(stream, &inner, false, r.forwarded.delay.as_ref().map(stamp_ms)).await {
                return true;
            }
            let peer = inner.from.as_ref().map(|f| f.to_bare());
            if peer.as_ref().is_some_and(|p| *p != self.own && !self.rooms.contains_key(p)) {
                self.on_chat(stream, inner, true).await;
            }
        } else if let Some(s) = sent {
            let mut inner = s.forwarded.message;
            if self.on_call_message(stream, &inner, true, None).await {
                return true;
            }
            let Some(to) = inner.to.as_ref().map(|t| t.to_bare()) else { return true };
            if to == self.own || self.rooms.contains_key(&to) || inner.type_ == MessageType::Groupchat {
                return true;
            }
            // Sent from another of our devices, encrypted (for us too, if it trusts this device).
            let own = self.own.clone();
            let e2ee = match self.omemo_open(&own, &mut inner, false) {
                super::e2ee::Opened::Drop => return true,
                super::e2ee::Opened::Show { e2ee, .. } => Some(e2ee.to_string()),
                super::e2ee::Opened::Plain => None,
            };
            if let Some(sp) = super::extras::special(&inner) {
                let (chat, sender) = (to.to_string(), self.own.to_string());
                self.emit(match sp {
                    super::extras::Special::React { id, emojis } => Event::Reactions { chat, sender, id, emojis, own: true },
                    super::extras::Special::Retract { id } => Event::Retracted { chat, sender, id, own: true, occupant_id: None },
                });
                return true;
            }
            if let Some(body) = first_body(&inner) {
                let attachment = super::extras::attachment(&inner);
                let stamp = s.forwarded.delay.as_ref().map(stamp_ms);
                let extra = super::edits::incoming(&inner, body);
                self.emit(Event::MessageReceived {
                    id: message_id(&inner),
                    from: to.to_string(),
                    body: extra.body,
                    timestamp: stamp.unwrap_or_else(now_ms),
                    delayed: false,
                    own: true,
                    carbon: true,
                    replace: extra.replace,
                    reply: extra.reply,
                    attachment,
                    muc_pm: false,
                    e2ee,
                });
            }
        }
        true
    }

    /// Carbons must come from our own bare JID (the server), never a resource or anyone else.
    pub(super) fn carbon_from_self(&self, m: &Message) -> bool {
        m.from.as_ref().is_some_and(|f| f.to_bare() == self.own && f.resource().is_none())
    }

    /// A 1:1 message (direct, or the inner message of a received carbon).
    pub(super) async fn on_chat(&mut self, stream: &mut StanzaStream, mut m: Message, carbon: bool) {
        let Some(from) = m.from.clone() else { return };
        let peer = from.to_bare();
        // A private message from a room occupant: keyed by their full JID.
        let pm = !carbon && from.resource().is_some() && self.rooms.contains_key(&peer);
        // OMEMO (1:1 only): decrypt in place.
        let e2ee = if pm {
            None
        } else {
            match self.omemo_open(&peer, &mut m, false) {
                super::e2ee::Opened::Drop => return,
                super::e2ee::Opened::Plain => None,
                super::e2ee::Opened::Show { e2ee, prekey } => {
                    if let Some(device) = prekey {
                        self.omemo_after_prekey(stream, &peer, device).await;
                    }
                    Some(e2ee.to_string())
                }
            }
        };
        let key = if pm { from.to_string() } else { peer.to_string() };
        if let Some(r) = payload::<receipts::Received>(&m, "received", ns::RECEIPTS) {
            self.emit(Event::MessageDelivered { from: key.clone(), id: r.id });
        }
        let state = m
            .payloads
            .iter()
            .find(|p| p.ns() == ns::CHATSTATES)
            .and_then(|p| ChatState::try_from(p.clone()).ok());
        if state.is_some() && !pm {
            self.chat_peers.insert(key.clone());
        }
        let state = state.filter(|_| !pm);
        if let Some(sp) = super::extras::special(&m) {
            let chat = key.clone();
            self.emit(match sp {
                super::extras::Special::React { id, emojis } => Event::Reactions { chat, sender: key, id, emojis, own: false },
                super::extras::Special::Retract { id } => Event::Retracted { chat, sender: key, id, own: false, occupant_id: None },
            });
            return;
        }
        let Some(body) = first_body(&m) else {
            if let Some(st) = state {
                self.emit(Event::ChatState { from: key, state: state_name(&st) });
            }
            return;
        };
        let delay: Option<Delay> = payload(&m, "delay", ns::DELAY);
        // A stamp in the future (a skewed server clock) is not trusted.
        let stamp = delay.as_ref().map(stamp_ms);
        // Answer receipt requests, but only to people who may see our presence
        // anyway (a receipt tells the sender we're online). Carbons are answered
        // by the device they were for.
        let wants_receipt = m.payloads.iter().any(|p| p.is("request", ns::RECEIPTS));
        let shares = matches!(self.roster.get(&key).map(String::as_str), Some("from" | "both"));
        if wants_receipt
            && !carbon
            && shares
            && stamp.is_none()
            && let Some(id) = m.id.as_ref()
        {
            let ack = Message::chat(Some(from.clone())).with_payload(receipts::Received { id: id.0.clone() });
            self.send(stream, ack).await;
        }
        let attachment = super::extras::attachment(&m);
        let extra = super::edits::incoming(&m, body);
        self.emit(Event::MessageReceived {
            id: m.id.map(|i| i.0),
            from: key,
            body: extra.body,
            timestamp: stamp.unwrap_or_else(now_ms),
            delayed: stamp.is_some(),
            own: false,
            carbon,
            replace: extra.replace,
            reply: extra.reply,
            attachment,
            muc_pm: pm,
            e2ee,
        });
    }

    // ───────────── history (MAM) ─────────────

    pub(super) async fn load_history(&mut self, stream: &mut StanzaStream, jid: String, before: Option<String>) {
        let Ok(bare) = BareJid::from_str(jid.trim()) else { return };
        let room = self.rooms.contains_key(&bare);
        // One request per conversation at a time.
        if self.mam.values().any(|q| q.jid == bare) {
            return;
        }
        let qid = self.next_id("mam");
        let form = if room {
            None
        } else {
            Some(DataForm::new(
                DataFormType::Submit,
                ns::MAM,
                vec![Field::new("with", FieldType::JidSingle).with_value(bare.as_str())],
            ))
        };
        let query = mam::Query {
            queryid: Some(mam::QueryId(qid.clone())),
            node: None,
            form,
            // An empty <before/> asks for the newest page.
            set: Some(RsmQuery { max: Some(HISTORY_PAGE), after: None, before: Some(before.clone().unwrap_or_default()), index: None }),
            flip_page: false,
        };
        self.mam.insert(qid.clone(), MamQuery { jid: bare.clone(), room, before, items: vec![], extra: vec![] });
        let to = room.then(|| Jid::from(bare));
        self.iq(
            stream,
            "mamq",
            move |id| {
                let iq = Iq::from_set(id, query);
                match to {
                    Some(t) => iq.with_to(t),
                    None => iq,
                }
            },
            Pending::Mam { qid },
        )
        .await;
    }

    /// One `<result/>` of a history request. Returns false if `m` isn't one.
    pub(super) fn on_mam_result(&mut self, m: &Message) -> bool {
        let Some(r) = payload::<mam::Result_>(m, "result", ns::MAM) else { return false };
        let Some(qid) = r.queryid.as_ref().map(|q| q.0.clone()) else { return true };
        let own = self.own.clone();
        let Some(q) = self.mam.get_mut(&qid) else { return true };
        // Results come from the archive we asked: our account, or the room.
        let from = m.from.as_ref().map(|f| f.to_bare()).unwrap_or_else(|| own.clone());
        let archive = if q.room { q.jid.clone() } else { own.clone() };
        if from != archive || q.items.len() >= HISTORY_PAGE * 2 {
            return true;
        }
        let inner = &r.forwarded.message;
        let timestamp = r.forwarded.delay.as_ref().map(stamp_ms).unwrap_or_else(now_ms);
        let (sender, mine) = if q.room {
            let Some(nick) = inner.from.as_ref().and_then(|f| f.resource()).map(|r| r.to_string()) else { return true };
            let mine = self.rooms.get(&q.jid).is_some_and(|room| room.nick == nick);
            (nick, mine)
        } else {
            let sender = inner.from.as_ref().map(|f| f.to_bare());
            let to = inner.to.as_ref().map(|t| t.to_bare());
            if sender.as_ref() == Some(&own) && to.as_ref() == Some(&q.jid) {
                (own.to_string(), true)
            } else if sender.as_ref() == Some(&q.jid) {
                (q.jid.to_string(), false)
            } else {
                return true; // not part of this conversation
            }
        };
        // OMEMO (1:1 history only). A prekey used here is republished at the next sweep.
        let mut opened;
        let mut e2ee = None;
        let inner = if q.room {
            inner
        } else {
            let sender = if mine { own.clone() } else { q.jid.clone() };
            opened = inner.clone();
            let is_omemo = opened.payloads.iter().any(|p| p.is("encrypted", crate::omemo::NS));
            if is_omemo {
                match self.omemo_open(&sender, &mut opened, true) {
                    super::e2ee::Opened::Drop => return true,
                    super::e2ee::Opened::Show { e2ee: tag, prekey } => {
                        self.e2ee.republish |= prekey.is_some();
                        e2ee = Some(tag.to_string());
                    }
                    super::e2ee::Opened::Plain => {}
                }
            }
            &opened
        };
        let Some(q) = self.mam.get_mut(&qid) else { return true };
        if let Some(sp) = super::extras::special(inner) {
            let chat = q.jid.to_string();
            let occupant_id = if q.room {
                inner.payloads.iter().find(|p| p.is("occupant-id", ns::OID)).and_then(|p| OccupantId::try_from(p.clone()).ok()).map(|o| o.id)
            } else {
                None
            };
            if q.extra.len() < HISTORY_PAGE * 2 {
                q.extra.push(match sp {
                    super::extras::Special::React { id, emojis } => Event::Reactions { chat, sender, id, emojis, own: mine },
                    super::extras::Special::Retract { id } => Event::Retracted { chat, sender, id, own: mine, occupant_id },
                });
            }
            return true;
        }
        let Some(body) = first_body(inner) else { return true };
        let attachment = super::extras::attachment(inner);
        let extra = super::edits::incoming(inner, body);
        q.items.push(HistoryItem {
            id: r.id.clone(),
            msg_id: message_id(inner),
            sender,
            own: mine,
            body: extra.body,
            timestamp,
            replace: extra.replace,
            reply: extra.reply,
            attachment,
            e2ee,
        });
        true
    }

    pub(super) fn on_mam_done(&mut self, qid: &str, result: Result<Option<Element>, Option<StanzaError>>) {
        let Some(mut q) = self.mam.remove(qid) else { return };
        let (complete, error) = match result {
            Ok(payload) => {
                let fin = payload.and_then(|p| mam::Fin::try_from(p).ok());
                (fin.as_ref().is_some_and(|f| f.complete) || q.items.is_empty(), None)
            }
            Err(e) => {
                let why = match e.as_ref().map(|e| &e.defined_condition) {
                    Some(DefinedCondition::FeatureNotImplemented | DefinedCondition::ServiceUnavailable) => {
                        "Your server doesn't keep message history."
                    }
                    Some(DefinedCondition::ItemNotFound) => "That part of the history is no longer available.",
                    Some(DefinedCondition::Forbidden | DefinedCondition::NotAllowed) => "You can't read this history.",
                    Some(_) => "The server couldn't load the history.",
                    None => "The server did not answer.",
                };
                (false, Some(why.to_string()))
            }
        };
        q.items.sort_by_key(|i| i.timestamp);
        self.emit(Event::History { jid: q.jid.to_string(), before: q.before, messages: q.items, complete, room: q.room, error });
        // After the page, so the messages they point at are there.
        for ev in q.extra {
            self.emit(ev);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_xmpp::parsers::forwarding::Forwarded;

    fn ctx() -> (Ctx, mpsc::UnboundedReceiver<Event>) {
        let (out, rx) = mpsc::unbounded_channel();
        let (internal, _) = mpsc::unbounded_channel();
        let own = BareJid::new("me@example.org").unwrap();
        (Ctx::new(own, out, internal, Arc::new(AtomicBool::new(true))), rx)
    }

    fn chat(from: &str, to: &str, body: &str, id: &str) -> Message {
        let mut m = Message::chat(Some(Jid::new(to).unwrap()));
        m.from = Some(Jid::new(from).unwrap());
        m.id = Some(MessageId(id.into()));
        m.bodies.insert(Lang::default(), body.into());
        m
    }

    fn archived(qid: &str, archive_from: &str, inner: Message, aid: &str) -> Message {
        let r = mam::Result_ {
            id: aid.into(),
            queryid: Some(mam::QueryId(qid.into())),
            forwarded: Forwarded { delay: None, message: inner },
        };
        let mut m = Message::new(Some(Jid::new("me@example.org/arkta").unwrap())).with_payload(r);
        m.from = Some(Jid::new(archive_from).unwrap());
        m
    }

    #[test]
    fn history_keeps_this_conversation_from_our_archive_only() {
        let (mut c, mut rx) = ctx();
        let peer = BareJid::new("ana@example.org").unwrap();
        c.mam.insert("q1".into(), MamQuery { jid: peer, room: false, before: None, items: vec![], extra: vec![] });
        // From the peer, from us, from a third person, and a forged archive.
        assert!(c.on_mam_result(&archived("q1", "me@example.org", chat("ana@example.org/x", "me@example.org", "hi", "a"), "A1")));
        assert!(c.on_mam_result(&archived("q1", "me@example.org", chat("me@example.org/y", "ana@example.org", "yo", "b"), "A2")));
        assert!(c.on_mam_result(&archived("q1", "me@example.org", chat("eve@example.org/z", "me@example.org", "no", "c"), "A3")));
        assert!(c.on_mam_result(&archived("q1", "eve@example.org", chat("ana@example.org/x", "me@example.org", "fake", "d"), "A4")));
        // Unknown query: swallowed, nothing kept.
        assert!(c.on_mam_result(&archived("zz", "me@example.org", chat("ana@example.org/x", "me@example.org", "x", "e"), "A5")));
        assert!(!c.on_mam_result(&chat("ana@example.org/x", "me@example.org", "plain", "f")));
        c.on_mam_done("q1", Ok(None));
        let Some(Event::History { jid, messages, complete, error, .. }) = rx.try_recv().ok() else { panic!() };
        assert_eq!(jid, "ana@example.org");
        assert!(error.is_none());
        assert!(!complete);
        let got: Vec<_> = messages.iter().map(|m| (m.id.as_str(), m.own, m.sender.as_str(), m.msg_id.as_deref())).collect();
        assert_eq!(got, vec![("A1", false, "ana@example.org", Some("a")), ("A2", true, "me@example.org", Some("b"))]);
    }

    #[test]
    fn a_refused_archive_says_why() {
        let (mut c, mut rx) = ctx();
        c.mam.insert("q".into(), MamQuery { jid: BareJid::new("ana@example.org").unwrap(), room: false, before: Some("A9".into()), items: vec![], extra: vec![] });
        let e = StanzaError::new(ErrorType::Cancel, DefinedCondition::FeatureNotImplemented, "en", "");
        c.on_mam_done("q", Err(Some(e)));
        let Some(Event::History { error, before, .. }) = rx.try_recv().ok() else { panic!() };
        assert_eq!(before.as_deref(), Some("A9"));
        assert!(error.unwrap().contains("doesn't keep"));
    }

    #[test]
    fn carbons_are_trusted_only_from_our_bare_jid() {
        let (c, _rx) = ctx();
        let mut m = Message::new(None);
        m.from = Some(Jid::new("me@example.org").unwrap());
        assert!(c.carbon_from_self(&m));
        m.from = Some(Jid::new("me@example.org/phone").unwrap());
        assert!(!c.carbon_from_self(&m));
        m.from = Some(Jid::new("eve@example.org").unwrap());
        assert!(!c.carbon_from_self(&m));
        m.from = None;
        assert!(!c.carbon_from_self(&m));
    }

    #[test]
    fn own_presence_carries_choice_and_caps() {
        let (mut c, mut rx) = ctx();
        c.set_own("dnd", Some("  In a meeting\u{7} ".into()));
        let Some(Event::OwnPresence { show, status }) = rx.try_recv().ok() else { panic!() };
        assert_eq!((show, status.as_deref()), ("dnd", Some("In a meeting")));
        let p = c.own_presence();
        assert_eq!(p.show, Some(Show::Dnd));
        assert!(p.payloads.iter().any(|e| e.is("c", ns::CAPS)));
        c.set_own("bogus", None);
        assert_eq!(c.own_presence().show, None);
    }

    #[test]
    fn typing_and_receipts_only_where_appropriate() {
        let (mut c, _rx) = ctx();
        let stranger = Jid::new("eve@example.org").unwrap();
        let p = c.outgoing_payloads(&stranger);
        assert!(p.iter().any(|e| e.is("request", ns::RECEIPTS)));
        assert!(!p.iter().any(|e| e.ns() == ns::CHATSTATES));
        c.roster.insert("ana@example.org".into(), "both".into());
        let p = c.outgoing_payloads(&Jid::new("ana@example.org").unwrap());
        assert!(p.iter().any(|e| e.is("active", ns::CHATSTATES)));
    }
}
