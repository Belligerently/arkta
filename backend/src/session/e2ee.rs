// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! OMEMO on the session: publishing this device and its bundle, following
//! contacts' device lists (PEP, `+notify`), fetching bundles, encrypting 1:1
//! messages and decrypting them (live, carbons, server history). The
//! cryptography and trust rules are in `crate::omemo`.
//!
//! A message to someone whose devices we haven't looked up yet waits until the
//! lookups finish, so a first message never goes out in the clear by accident.
//! With encryption on for a chat and no device to encrypt for, the message is
//! not sent and the UI is told why.

use super::*;
use crate::ipc::Command;
use crate::omemo::{self, DecryptError, EncryptError, Omemo, Trust};
use std::path::PathBuf;
use tokio_xmpp::parsers::{
    data_forms::{DataForm, DataFormType, Field, FieldType},
    eme::ExplicitMessageEncryption,
    legacy_omemo as lo,
    pubsub::pubsub::PublishOptions,
};

/// A 1:1 message waiting for device lists and bundles.
pub(super) struct OutJob {
    pub to: String,
    pub body: String,
    pub client_id: Option<String>,
    pub replace: Option<String>,
    pub reply: Option<crate::ipc::ReplyTo>,
    pub extra: Vec<Element>,
    pub attachment: Option<crate::ipc::XAttachment>,
}

/// Lookups for one chat, and what waits for them.
#[derive(Default)]
pub(super) struct Wait {
    /// Device lists asked for (bare JIDs).
    lists: HashSet<String>,
    /// Bundles asked for.
    bundles: HashSet<(String, u32)>,
    /// Bundles already tried this round (so a failing one isn't asked for again and again).
    tried: HashSet<(String, u32)>,
    queue: Vec<OutJob>,
}

/// OMEMO's part of the session state.
#[derive(Default)]
pub(super) struct E2ee {
    pub(super) acct: Option<Omemo>,
    path: Option<PathBuf>,
    key: Option<[u8; 32]>,
    /// Why OMEMO is off this session (told to the UI).
    error: Option<String>,
    /// This account has an OMEMO identity that couldn't be opened: which chats were encrypted
    /// isn't known, so 1:1 messages wait for the user's word (`plain_ok`) instead of going out plain.
    locked: bool,
    /// Chats (bare JIDs) the user lets go out unencrypted while `locked`.
    plain_ok: HashSet<String>,
    /// Device lists we have (fetched or pushed) since this session started.
    lists: HashSet<String>,
    waits: HashMap<String, Wait>,
    /// A prekey was used while reading history: republish the bundle at the next sweep.
    pub(super) republish: bool,
    /// The bundle was published this session.
    bundle_sent: bool,
}

/// The answer to a device-list request (or a PEP push).
pub(super) enum ListAnswer {
    /// The list, or word that there is none.
    List(Option<lo::DeviceList>),
    /// An error, or something unreadable.
    Refused,
    /// No answer in time.
    Silent,
}

const LOCKED: &str = "Not sent: Arkta couldn't open its OMEMO keys, so it can't encrypt this. Allow Arkta to use its \"Arkta OMEMO\" item in secure storage and sign in again, or tap the lock in this chat to send unencrypted.";

/// What happened to an incoming message's encryption.
pub(super) enum Opened {
    /// Not OMEMO.
    Plain,
    /// Decrypted, or replaced with an explanation (`e2ee` says which).
    Show { e2ee: &'static str, prekey: Option<u32> },
    /// Nothing to show (a copy we already have, or our own).
    Drop,
}

const NOT_FOR_US: &str = "🔒 This message is end-to-end encrypted, but not for this device (it may have been sent before Arkta was set up here).";

fn eme() -> Element {
    ExplicitMessageEncryption { namespace: omemo::NS.into(), name: Some("OMEMO".into()) }.into()
}

fn store_hint() -> Element {
    Element::builder("store", "urn:xmpp:hints").build()
}

/// `pubsub#access_model = open`, so contacts can read the bundle without a subscription.
fn open_access() -> PublishOptions {
    PublishOptions {
        form: Some(DataForm::new(
            DataFormType::Submit,
            "http://jabber.org/protocol/pubsub#publish-options",
            vec![Field::new("pubsub#access_model", FieldType::ListSingle).with_value("open")],
        )),
    }
}

impl Ctx {
    // ───── start and save ─────

    /// After sign-in: open (or make) this account's OMEMO identity and publish it.
    pub(super) async fn omemo_start(&mut self, stream: &mut StanzaStream) {
        self.e2ee.lists.clear();
        self.e2ee.bundle_sent = false;
        // Tests never touch the real Keychain or data folder (they set `acct` themselves).
        if cfg!(test) && self.e2ee.acct.is_none() {
            return;
        }
        if self.e2ee.acct.is_none() && self.e2ee.error.is_none() {
            let own = self.own.to_string();
            let loaded = blocking(|| -> Result<(Omemo, PathBuf, [u8; 32]), String> {
                let root = crate::store::data_root().ok_or("Arkta has no folder for its data.")?.join("omemo");
                let key = omemo::keychain_key()?;
                let path = omemo::path_for(&root, &own);
                let mut acct = omemo::load_or_create(&path, &own, &key)?;
                if acct.dirty {
                    omemo::save(&path, &mut acct, &key)?;
                }
                Ok((acct, path, key))
            });
            match loaded {
                Ok((acct, path, key)) => {
                    self.e2ee.acct = Some(acct);
                    self.e2ee.path = Some(path);
                    self.e2ee.key = Some(key);
                }
                Err(e) => {
                    self.e2ee.error = Some(format!("End-to-end encryption (OMEMO) is off: {e}"));
                    self.e2ee.locked = crate::store::data_root().is_some_and(|r| omemo::path_for(&r.join("omemo"), &own).exists());
                }
            }
        }
        self.emit_omemo_own();
        if self.e2ee.acct.is_none() {
            return;
        }
        let own = self.own.clone();
        self.omemo_fetch_list(stream, own.as_str()).await;
    }

    fn emit_omemo_own(&self) {
        self.emit(Event::OmemoOwn {
            device_id: self.e2ee.acct.as_ref().map(|a| a.device_id()),
            fingerprint: self.e2ee.acct.as_ref().map(|a| a.own_fingerprint()),
            error: self.e2ee.error.clone(),
            locked: self.e2ee.locked,
        });
    }

    /// Write the OMEMO state if it changed (every ratchet step must be kept).
    pub(super) fn omemo_save(&mut self) {
        let (Some(acct), Some(path), Some(key)) = (self.e2ee.acct.as_mut(), self.e2ee.path.as_ref(), self.e2ee.key.as_ref()) else { return };
        if !acct.dirty {
            return;
        }
        if let Err(e) = blocking(|| omemo::save(path, acct, key)) {
            self.emit(Event::error("omemo", format!("Couldn't save OMEMO keys: {e}")));
        }
    }

    // ───── publishing ─────

    async fn omemo_publish(&mut self, stream: &mut StanzaStream, node: String, item_id: &str, payload: Element, options: bool) {
        let query = PubSub::Publish {
            publish: Publish {
                node: NodeName(node.clone()),
                items: vec![PubSubItem { id: Some(ItemId(item_id.into())), publisher: None, payload: Some(payload.clone()) }],
            },
            publish_options: options.then(open_access),
        };
        self.iq(stream, "omp", |id| Iq::from_set(id, query), Pending::OmemoPublish { node, payload, options }).await;
    }

    pub(super) async fn omemo_publish_bundle(&mut self, stream: &mut StanzaStream) {
        let Some(acct) = self.e2ee.acct.as_ref() else { return };
        let node = omemo::bundle_node(acct.device_id());
        match acct.bundle() {
            Ok(b) => self.omemo_publish(stream, node, "current", b.into(), true).await,
            Err(e) => self.emit(Event::error("omemo", format!("Couldn't publish OMEMO keys: {e}"))),
        }
    }

    /// Our device list with this device in it (keeping the others there).
    async fn omemo_publish_list(&mut self, stream: &mut StanzaStream) {
        let Some(acct) = self.e2ee.acct.as_ref() else { return };
        let me = acct.device_id();
        let mut ids: Vec<u32> = acct.peer(self.own.as_str()).map(|p| p.devices.iter().filter(|(_, d)| d.active).map(|(i, _)| *i).collect()).unwrap_or_default();
        ids.push(me);
        let list = lo::DeviceList { devices: ids.into_iter().map(|id| lo::Device { id }).collect() };
        self.omemo_publish(stream, omemo::DEVICELIST.into(), "current", list.into(), true).await;
    }

    pub(super) async fn on_omemo_published(&mut self, stream: &mut StanzaStream, node: String, payload: Element, options: bool, ok: bool) {
        if ok {
            return;
        }
        // Some servers don't take publish-options: try once more without them.
        if options {
            return self.omemo_publish(stream, node, "current", payload, false).await;
        }
        self.emit(Event::error("omemo", "Your server didn't accept Arkta's OMEMO keys, so others can't encrypt to this device yet."));
    }

    // ───── device lists and bundles ─────

    async fn omemo_fetch_list(&mut self, stream: &mut StanzaStream, jid: &str) {
        let Ok(to) = BareJid::new(jid) else { return };
        let q = items_query(omemo::DEVICELIST, None, None);
        let is_own = to == self.own;
        let jid = to.to_string();
        self.iq(
            stream,
            "omdl",
            move |id| {
                let iq = Iq::from_get(id, q);
                if is_own { iq } else { iq.with_to(Jid::from(to)) }
            },
            Pending::OmemoList { jid },
        )
        .await;
    }

    async fn omemo_fetch_bundle(&mut self, stream: &mut StanzaStream, jid: &str, device: u32) {
        let Ok(to) = BareJid::new(jid) else { return };
        let q = items_query(&omemo::bundle_node(device), None, Some(1));
        let is_own = to == self.own;
        let jid = to.to_string();
        self.iq(
            stream,
            "ombd",
            move |id| {
                let iq = Iq::from_get(id, q);
                if is_own { iq } else { iq.with_to(Jid::from(to)) }
            },
            Pending::OmemoBundle { jid, device },
        )
        .await;
    }

    /// Take in a device list. Without a real answer, the devices known before are kept: a failed
    /// lookup must not look like "no OMEMO", which would send in the clear.
    fn omemo_learn_list(&mut self, jid: &str, answer: ListAnswer) -> Vec<u32> {
        let ListAnswer::List(list) = answer else { return vec![] };
        let ids: Vec<u32> = list.map(|l| l.devices.into_iter().map(|d| d.id).collect()).unwrap_or_default();
        if let Some(acct) = self.e2ee.acct.as_mut() {
            acct.set_device_list(jid, &ids);
        }
        ids
    }

    /// A device list arrived (PEP push, or our request), or the request failed.
    pub(super) async fn on_omemo_list(&mut self, stream: &mut StanzaStream, jid: &str, answer: ListAnswer) {
        let jid = jid.to_lowercase();
        let Some(me) = self.e2ee.acct.as_ref().map(|a| a.device_id()) else { return };
        // No answer about our own list: publishing one now could drop our other devices from it.
        let silent = matches!(answer, ListAnswer::Silent);
        let ids = self.omemo_learn_list(&jid, answer);
        self.e2ee.lists.insert(jid.clone());
        self.omemo_save();
        if jid == self.own.as_str() {
            if !silent && !ids.contains(&me) {
                self.omemo_publish_list(stream).await;
            }
            if !std::mem::replace(&mut self.e2ee.bundle_sent, true) {
                self.omemo_publish_bundle(stream).await;
            }
        }
        for w in self.e2ee.waits.values_mut() {
            w.lists.remove(&jid);
        }
        self.omemo_continue_all(stream).await;
        self.emit_omemo_chat(&jid);
    }

    pub(super) async fn on_omemo_bundle(&mut self, stream: &mut StanzaStream, jid: String, device: u32, bundle: Option<lo::Bundle>) {
        if let (Some(acct), Some(b)) = (self.e2ee.acct.as_mut(), bundle)
            && let Err(e) = acct.process_bundle(&jid, device, &b)
        {
            self.emit(Event::error("omemo", format!("Couldn't use the OMEMO keys of a device of {jid}: {e}")));
        }
        self.omemo_save();
        for w in self.e2ee.waits.values_mut() {
            w.bundles.remove(&(jid.clone(), device));
        }
        self.omemo_continue_all(stream).await;
    }

    async fn omemo_continue_all(&mut self, stream: &mut StanzaStream) {
        let peers: Vec<String> = self.e2ee.waits.keys().cloned().collect();
        for p in peers {
            self.omemo_continue(stream, &p).await;
        }
    }

    /// Ask for whatever `peer`'s chat still needs (device lists, then bundles); when nothing is
    /// left, send what waited and tell the UI.
    async fn omemo_continue(&mut self, stream: &mut StanzaStream, peer: &str) {
        let own = self.own.to_string();
        let Some(w) = self.e2ee.waits.get_mut(peer) else { return };
        if !w.lists.is_empty() || !w.bundles.is_empty() {
            return;
        }
        let mut lists = vec![];
        for j in [peer.to_string(), own.clone()] {
            if !self.e2ee.lists.contains(&j) && !w.tried.contains(&(j.clone(), 0)) {
                w.tried.insert((j.clone(), 0));
                w.lists.insert(j.clone());
                lists.push(j);
            }
        }
        if !lists.is_empty() {
            for j in lists {
                self.omemo_fetch_list(stream, &j).await;
            }
            return;
        }
        let acct = self.e2ee.acct.as_ref();
        let wanted = acct.is_some_and(|a| a.enabled(peer)) || w.queue.is_empty();
        let mut bundles = vec![];
        if wanted && let Some(a) = acct {
            for j in [peer.to_string(), own] {
                for d in a.missing_sessions(&j) {
                    if w.tried.insert((j.clone(), d)) {
                        w.bundles.insert((j.clone(), d));
                        bundles.push((j.clone(), d));
                    }
                }
            }
        }
        if !bundles.is_empty() {
            for (j, d) in bundles {
                self.omemo_fetch_bundle(stream, &j, d).await;
            }
            return;
        }
        let Some(w) = self.e2ee.waits.remove(peer) else { return };
        let encrypt = self.e2ee.acct.as_ref().is_some_and(|a| a.enabled(peer));
        for job in w.queue {
            self.send_chat_now(stream, job, encrypt).await;
        }
        self.emit_omemo_chat(peer);
    }

    fn emit_omemo_chat(&self, jid: &str) {
        if let Some(a) = self.e2ee.acct.as_ref() {
            self.emit(Event::OmemoChat(a.view(jid)));
        }
    }

    // ───── sending ─────

    /// Send a 1:1 message, encrypted if OMEMO is on for the chat (after any lookups it needs).
    pub(super) async fn send_chat_job(&mut self, stream: &mut StanzaStream, job: OutJob) {
        let peer = match Jid::from_str(job.to.trim()) {
            // Private messages in rooms are never OMEMO here.
            Ok(j) if j.resource().is_some() && self.rooms.contains_key(&j.to_bare()) => None,
            Ok(j) => Some(j.to_bare().to_string().to_lowercase()),
            Err(_) => None,
        };
        if peer.as_deref().is_some_and(|p| self.omemo_locked_for(p)) {
            return self.emit(Event::Error { code: "e2ee", message: LOCKED.into(), client_id: job.client_id, room: None, condition: None });
        }
        let Some(peer) = peer.filter(|_| self.e2ee.acct.is_some()) else { return self.send_chat_now(stream, job, false).await };
        let choice = self.e2ee.acct.as_ref().and_then(|a| a.peer(&peer)).and_then(|p| p.enabled);
        if choice == Some(false) {
            return self.send_chat_now(stream, job, false).await;
        }
        let known = self.e2ee.lists.contains(&peer) && self.e2ee.lists.contains(self.own.as_str());
        let ready = known
            && self.e2ee.acct.as_ref().is_some_and(|a| a.missing_sessions(&peer).is_empty() && a.missing_sessions(self.own.as_str()).is_empty());
        if ready && !self.e2ee.waits.contains_key(&peer) {
            let encrypt = self.e2ee.acct.as_ref().is_some_and(|a| a.enabled(&peer));
            return self.send_chat_now(stream, job, encrypt).await;
        }
        let first = !self.e2ee.waits.contains_key(&peer);
        self.e2ee.waits.entry(peer.clone()).or_default().queue.push(job);
        if first {
            self.omemo_continue(stream, &peer).await;
        }
    }

    /// Our keys couldn't be opened, and the user hasn't agreed to send to `peer` unencrypted.
    fn omemo_locked_for(&self, peer: &str) -> bool {
        self.e2ee.acct.is_none() && self.e2ee.locked && !self.e2ee.plain_ok.contains(&peer.to_lowercase())
    }

    /// Whether a message to `to` would be encrypted now, or held back (as far as is known).
    pub(super) fn omemo_would_encrypt(&self, to: &str) -> bool {
        let Ok(j) = Jid::from_str(to.trim()) else { return false };
        if j.resource().is_some() && self.rooms.contains_key(&j.to_bare()) {
            return false;
        }
        let peer = j.to_bare();
        self.omemo_locked_for(peer.as_str()) || self.e2ee.acct.as_ref().is_some_and(|a| a.enabled(peer.as_str()))
    }

    /// The encrypted parts of an outgoing message for `peer`, or the reason it can't be sent.
    pub(super) fn omemo_seal(&mut self, peer: &str, text: &str) -> Result<Vec<Element>, String> {
        let acct = self.e2ee.acct.as_mut().ok_or("End-to-end encryption isn't available.")?;
        let enc = acct.encrypt(peer, Some(text), None).map_err(|e| match e {
            EncryptError::NoDevices => format!("Not sent: {peer} has no device that can receive OMEMO-encrypted messages. Turn off encryption for this chat to send it unencrypted."),
            EncryptError::NoTrusted => format!("Not sent: none of {peer}'s devices are trusted. Check their fingerprints, or turn off encryption for this chat."),
            EncryptError::Failed(e) => format!("Not sent: encryption failed ({e})."),
        })?;
        self.omemo_save();
        Ok(vec![enc.into(), eme(), store_hint()])
    }

    // ───── receiving ─────

    /// Decrypt `m` in place if it's OMEMO. `sender` is who sent it (our own JID for copies of
    /// what our other devices sent). `archive`: from the server's history, where a message read
    /// before can't be decrypted again (the UI keeps the copy it has, matched by id).
    pub(super) fn omemo_open(&mut self, sender: &BareJid, m: &mut Message, archive: bool) -> Opened {
        let Some(el) = m.payloads.iter().find(|p| p.is("encrypted", omemo::NS)) else { return Opened::Plain };
        let Ok(enc) = lo::Encrypted::try_from(el.clone()) else { return Opened::Plain };
        m.payloads.retain(|p| !p.is("encrypted", omemo::NS));
        m.bodies.clear();
        let Some(acct) = self.e2ee.acct.as_mut() else {
            m.bodies.insert(Lang::default(), "🔒 This message is end-to-end encrypted, and OMEMO isn't available on this device right now.".into());
            return Opened::Show { e2ee: "omemo_error", prekey: None };
        };
        let r = acct.decrypt(sender.as_str(), &enc);
        if acct.dirty {
            self.omemo_save();
        }
        match r {
            Ok(d) => {
                if let Some(body) = d.body {
                    m.bodies.insert(Lang::default(), body);
                }
                Opened::Show { e2ee: if d.trust.sendable() { "omemo" } else { "omemo_untrusted" }, prekey: d.used_prekey.then_some(d.device) }
            }
            Err(DecryptError::Duplicate) if archive => {
                m.bodies.insert(Lang::default(), "🔒 This end-to-end encrypted message was read on this device before and can't be decrypted again.".into());
                Opened::Show { e2ee: "omemo_error", prekey: None }
            }
            Err(DecryptError::Own) if archive => {
                m.bodies.insert(Lang::default(), "🔒 You sent this end-to-end encrypted from this device. Its text is only kept here if saved history is on.".into());
                Opened::Show { e2ee: "omemo_error", prekey: None }
            }
            Err(DecryptError::Own | DecryptError::Duplicate) => Opened::Drop,
            Err(DecryptError::NotForUs) => {
                m.bodies.insert(Lang::default(), NOT_FOR_US.into());
                Opened::Show { e2ee: "omemo_error", prekey: None }
            }
            Err(DecryptError::Failed(why)) => {
                m.bodies.insert(Lang::default(), format!("🔒 This message is end-to-end encrypted and couldn't be decrypted here: {why}"));
                Opened::Show { e2ee: "omemo_error", prekey: None }
            }
        }
    }

    /// A prekey of ours was used: replace it, and answer so their side stops sending prekey messages.
    pub(super) async fn omemo_after_prekey(&mut self, stream: &mut StanzaStream, sender: &BareJid, device: u32) {
        let Some(acct) = self.e2ee.acct.as_mut() else { return };
        let _ = acct.top_up_prekeys();
        let reply = acct.encrypt(sender.as_str(), None, Some(device)).ok();
        self.omemo_save();
        self.omemo_publish_bundle(stream).await;
        if let Some(enc) = reply {
            let m = Message::chat(Some(Jid::from(sender.clone()))).with_payloads(vec![enc.into(), store_hint()]);
            self.send(stream, m).await;
        }
    }

    // ───── commands from the UI ─────

    pub(super) async fn on_omemo_command(&mut self, stream: &mut StanzaStream, cmd: Command) {
        if self.e2ee.acct.is_none() {
            self.emit_omemo_own();
            // Keys not opened: the one choice left is to send to this contact unencrypted (this session).
            if let Command::OmemoSet { jid, enabled } = cmd
                && let Ok(b) = BareJid::from_str(jid.trim())
            {
                let peer = b.to_string().to_lowercase();
                let plain = enabled == Some(false);
                if plain { self.e2ee.plain_ok.insert(peer.clone()) } else { self.e2ee.plain_ok.remove(&peer) };
                self.emit(Event::OmemoChat(crate::ipc::OmemoChat { jid: peer, enabled: false, choice: plain.then_some(false), available: false, devices: vec![] }));
            }
            return;
        }
        match cmd {
            Command::OmemoChat { jid } => {
                let Ok(b) = BareJid::from_str(jid.trim()) else { return };
                let peer = b.to_string().to_lowercase();
                self.emit_omemo_chat(&peer);
                // Look up their devices and keys so fingerprints can be shown.
                if !self.e2ee.waits.contains_key(&peer) {
                    self.e2ee.waits.insert(peer.clone(), Wait::default());
                    self.omemo_continue(stream, &peer).await;
                }
            }
            Command::OmemoSet { jid, enabled } => {
                let Ok(b) = BareJid::from_str(jid.trim()) else { return };
                let peer = b.to_string();
                if let Some(a) = self.e2ee.acct.as_mut() {
                    a.set_enabled(&peer, enabled);
                }
                self.omemo_save();
                self.emit_omemo_chat(&peer.to_lowercase());
            }
            Command::OmemoTrust { jid, device, trust } => {
                let t = match trust.as_str() {
                    "verified" => Trust::Verified,
                    "trusted" => Trust::Blind,
                    "distrusted" => Trust::Distrusted,
                    _ => return self.emit(Event::error("invalid_input", "Unknown trust level.")),
                };
                let Ok(b) = BareJid::from_str(jid.trim()) else { return };
                let peer = b.to_string().to_lowercase();
                let ok = self.e2ee.acct.as_mut().is_some_and(|a| a.set_trust(&peer, device, t));
                if !ok {
                    return self.emit(Event::error("omemo", "That device's key isn't known yet."));
                }
                self.omemo_save();
                self.emit_omemo_chat(&peer);
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx(own: &str) -> (Ctx, mpsc::UnboundedReceiver<Event>) {
        let (out, rx) = mpsc::unbounded_channel();
        let (internal, _) = mpsc::unbounded_channel();
        let mut c = Ctx::new(BareJid::new(own).unwrap(), out, internal, Arc::new(AtomicBool::new(true)));
        c.e2ee.acct = Some(Omemo::create(own).unwrap());
        (c, rx)
    }

    fn bundle_of(c: &Ctx) -> lo::Bundle {
        let el: Element = c.e2ee.acct.as_ref().unwrap().bundle().unwrap().into();
        lo::Bundle::try_from(el).unwrap()
    }

    /// The whole stanza path: Alice's message as it goes on the wire, opened by Bob.
    #[test]
    fn an_encrypted_stanza_opens_on_the_other_side_and_hides_the_text() {
        let (mut a, _) = ctx("alice@example.org");
        let (mut b, _) = ctx("bob@example.org");
        let bob = BareJid::new("bob@example.org").unwrap();
        let alice = BareJid::new("alice@example.org").unwrap();
        let bid = b.e2ee.acct.as_ref().unwrap().device_id();
        let aid = a.e2ee.acct.as_ref().unwrap().device_id();
        a.e2ee.acct.as_mut().unwrap().set_device_list("bob@example.org", &[bid]);
        b.e2ee.acct.as_mut().unwrap().set_device_list("alice@example.org", &[aid]);
        let bb = bundle_of(&b);
        a.e2ee.acct.as_mut().unwrap().process_bundle("bob@example.org", bid, &bb).unwrap();

        let parts = a.omemo_seal("bob@example.org", "meet at 6").unwrap();
        let mut m = Message::chat(Some(Jid::from(bob.clone()))).with_payloads(parts);
        m.from = Some(Jid::new("alice@example.org/phone").unwrap());
        m.bodies.insert(Lang::default(), omemo::FALLBACK.into());
        let wire = String::from(&Element::from(m.clone()));
        assert!(!wire.contains("meet at 6"));
        assert!(wire.contains("urn:xmpp:eme:0") && wire.contains("urn:xmpp:hints"));

        let mut got = Message::try_from(Element::from_str(&wire).unwrap()).unwrap();
        let Opened::Show { e2ee, prekey } = b.omemo_open(&alice, &mut got, false) else { panic!("not opened") };
        assert_eq!(e2ee, "omemo");
        assert_eq!(prekey, Some(aid));
        assert_eq!(first_body(&got).as_deref(), Some("meet at 6"));
        // The same stanza delivered again: dropped. In the server's history: explained (the UI
        // keeps the copy it already has, by id).
        let mut again = Message::try_from(Element::from_str(&wire).unwrap()).unwrap();
        assert!(matches!(b.omemo_open(&alice, &mut again.clone(), false), Opened::Drop));
        let Opened::Show { e2ee, .. } = b.omemo_open(&alice, &mut again, true) else { panic!() };
        assert_eq!(e2ee, "omemo_error");
        assert!(first_body(&again).unwrap().contains("can't be decrypted again"));
        // A third party's copy isn't for Carol's device: she's told, not shown the fallback.
        let (mut c, _) = ctx("carol@example.org");
        let mut theirs = Message::try_from(Element::from_str(&wire).unwrap()).unwrap();
        let Opened::Show { e2ee, .. } = c.omemo_open(&alice, &mut theirs, false) else { panic!() };
        assert_eq!(e2ee, "omemo_error");
        assert!(first_body(&theirs).unwrap().contains("not for this device"));
    }

    #[test]
    fn a_failed_lookup_keeps_encryption_on() {
        let (mut a, _) = ctx("alice@example.org");
        let bob = "bob@example.org";
        let list = |ids: &[u32]| ListAnswer::List(Some(lo::DeviceList { devices: ids.iter().map(|id| lo::Device { id: *id }).collect() }));
        assert!(!a.omemo_would_encrypt(bob));
        a.omemo_learn_list(bob, list(&[42]));
        for failed in [ListAnswer::Silent, ListAnswer::Refused] {
            a.omemo_learn_list(bob, failed);
            assert!(a.omemo_would_encrypt(bob));
            assert_eq!(a.e2ee.acct.as_ref().unwrap().missing_sessions(bob), vec![42], "still a known device");
        }
        // Told there is none: still not plaintext.
        a.omemo_learn_list(bob, ListAnswer::List(None));
        assert!(a.omemo_would_encrypt(bob));
        assert!(a.omemo_seal(bob, "x").unwrap_err().starts_with("Not sent"));
    }

    #[test]
    fn keys_that_cannot_be_opened_hold_messages_back() {
        let (mut a, _) = ctx("alice@example.org");
        a.e2ee.acct = None;
        // Never used OMEMO here: nothing to hold back.
        assert!(!a.omemo_locked_for("bob@example.org"));
        a.e2ee.locked = true;
        assert!(a.omemo_locked_for("bob@example.org") && a.omemo_would_encrypt("bob@example.org"));
        a.e2ee.plain_ok.insert("bob@example.org".into());
        assert!(!a.omemo_locked_for("Bob@example.org"));
        assert!(a.omemo_locked_for("carol@example.org"));
    }

    #[test]
    fn nothing_goes_out_in_the_clear_without_a_trusted_device() {
        let (mut a, _) = ctx("alice@example.org");
        a.e2ee.acct.as_mut().unwrap().set_device_list("bob@example.org", &[42]);
        let e = a.omemo_seal("bob@example.org", "x").unwrap_err();
        assert!(e.starts_with("Not sent"));
        assert!(matches!(a.omemo_open(&BareJid::new("bob@example.org").unwrap(), &mut Message::chat(None), false), Opened::Plain));
    }
}
