// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Second-round XMPP features: file sharing (XEP-0363 upload, XEP-0066 links),
//! shared images, reactions (XEP-0444), retraction (XEP-0424), room
//! invitations (XEP-0249), moderation and topic changes (XEP-0045).
//!
//! Reactions, OOB and upload slots use xmpp-parsers. xmpp-parsers 0.23 has no
//! retraction, direct-invite or muc#admin types, so those small elements are
//! built and read with minidom here.

use super::*;
use crate::ipc::{Command, XAttachment};
use std::path::PathBuf;
use std::sync::OnceLock;
use tokio_xmpp::minidom::rxml::NcName;
use tokio_xmpp::parsers::{
    http_upload::{SlotRequest, SlotResult},
    oob::Oob,
    reactions::{Reaction, Reactions},
};

pub(super) const NS_RETRACT: &str = "urn:xmpp:message-retract:1";
const NS_RETRACT_0: &str = "urn:xmpp:message-retract:0";
const NS_FASTEN: &str = "urn:xmpp:fasten:0";
const NS_FALLBACK: &str = "urn:xmpp:fallback:0";
const NS_HINTS: &str = "urn:xmpp:hints";
const NS_MUC_ADMIN: &str = "http://jabber.org/protocol/muc#admin";
const NS_CONFERENCE: &str = "jabber:x:conference";
/// Largest file Arkta uploads (the server may allow less).
pub(super) const MAX_UPLOAD: u64 = 100 * 1024 * 1024;
/// Longest message id we send or accept in a reference.
const MAX_ID: usize = 256;
/// Reactions kept per person per message, and the longest one (bytes).
const MAX_REACTIONS: usize = 20;
const MAX_EMOJI_BYTES: usize = 64;
/// Longest link accepted as a shared file.
const MAX_URL: usize = 2000;
const SUBJECT_MAX: usize = 1000;
const REASON_MAX: usize = 300;
/// The text old clients show instead of a retraction (XEP-0424 §4).
const RETRACT_FALLBACK: &str = "This person attempted to delete a previous message, but your client doesn't support that.";

fn name(n: &'static str) -> NcName {
    NcName::try_from(n).expect("valid XML name")
}

fn ok_id(id: &str) -> bool {
    !id.trim().is_empty() && id.len() <= MAX_ID
}

fn clean(s: &str, max: usize) -> String {
    s.trim().chars().filter(|c| !c.is_control() || *c == '\n').take(max).collect()
}

/// A message that changes another one instead of saying something new.
#[derive(Debug, PartialEq)]
pub(super) enum Special {
    React { id: String, emojis: Vec<String> },
    Retract { id: String },
}

/// Reactions (XEP-0444) or a retraction (XEP-0424, also the older
/// `apply-to` form) carried by `m`.
pub(super) fn special(m: &Message) -> Option<Special> {
    if let Some(r) = m
        .payloads
        .iter()
        .find(|p| p.is("reactions", ns::REACTIONS))
        .and_then(|p| Reactions::try_from(p.clone()).ok())
    {
        if !ok_id(&r.id) {
            return None;
        }
        let mut emojis: Vec<String> = Vec::new();
        for e in r.reactions {
            let e = e.emoji.trim().to_string();
            if !e.is_empty() && e.len() <= MAX_EMOJI_BYTES && !e.chars().any(char::is_control) && !emojis.contains(&e) {
                emojis.push(e);
            }
            if emojis.len() >= MAX_REACTIONS {
                break;
            }
        }
        return Some(Special::React { id: r.id, emojis });
    }
    if let Some(id) = m.payloads.iter().find(|p| p.is("retract", NS_RETRACT)).and_then(|p| p.attr("id")) {
        return ok_id(id).then(|| Special::Retract { id: id.trim().to_string() });
    }
    let old = m.payloads.iter().find(|p| p.is("apply-to", NS_FASTEN) && p.has_child("retract", NS_RETRACT_0))?;
    let id = old.attr("id")?;
    ok_id(id).then(|| Special::Retract { id: id.trim().to_string() })
}

/// Media type from a file name, for the few kinds the UI cares about.
pub(super) fn mime_for(file: &str) -> Option<&'static str> {
    let ext = file.rsplit_once('.')?.1.to_ascii_lowercase();
    Some(match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "pdf" => "application/pdf",
        "txt" => "text/plain",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "ogg" | "oga" => "audio/ogg",
        "zip" => "application/zip",
        _ => return None,
    })
}

fn https(url: &str) -> bool {
    url.len() <= MAX_URL && url.get(..8).is_some_and(|p| p.eq_ignore_ascii_case("https://")) && url.len() > 8 && !url.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// The file name in a link: its last path segment, with `%XX` escapes decoded.
fn name_from_url(url: &str) -> Option<String> {
    let path = url.split(['?', '#']).next()?;
    let last = path.rsplit('/').next().filter(|s| !s.is_empty())?;
    let bytes = last.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let Ok(b) = u8::from_str_radix(std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("zz"), 16)
        {
            out.push(b);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    let s: String = String::from_utf8_lossy(&out).chars().filter(|c| !c.is_control() && *c != '/').take(200).collect();
    (!s.trim().is_empty()).then_some(s)
}

/// A file shared with XEP-0066 (https links only; encrypted `aesgcm:` links and
/// anything else are left as text).
pub(super) fn attachment(m: &Message) -> Option<XAttachment> {
    let oob = m.payloads.iter().find(|p| p.is("x", ns::OOB)).and_then(|p| Oob::try_from(p.clone()).ok())?;
    let url = oob.url.trim().to_string();
    if !https(&url) {
        return None;
    }
    let name = name_from_url(&url);
    let mime = name.as_deref().and_then(mime_for).map(str::to_string);
    Some(XAttachment { url, name, mime, size: None })
}

/// The `<reactions/>` payload setting your full set of reactions to `id`.
pub(super) fn reactions_payload(id: &str, emojis: &[String]) -> Element {
    let mut list: Vec<String> = Vec::new();
    for e in emojis {
        let e = e.trim();
        if !e.is_empty() && e.len() <= MAX_EMOJI_BYTES && !e.chars().any(char::is_control) && !list.iter().any(|x| x == e) {
            list.push(e.to_string());
        }
    }
    list.truncate(MAX_REACTIONS);
    Element::from(Reactions { id: id.to_string(), reactions: list.into_iter().map(|emoji| Reaction { emoji }).collect() })
}

pub(super) fn store_hint() -> Element {
    Element::builder("store", NS_HINTS).build()
}

/// A retraction (XEP-0424) of message `id`, with the fallback body for old clients.
pub(super) fn retract_message(to: Jid, type_: MessageType, msg_id: String, id: &str) -> Message {
    let mut m = Message::new_with_type(type_, Some(to)).with_payloads(vec![
        Element::builder("retract", NS_RETRACT).attr(name("id"), id).build(),
        Element::builder("fallback", NS_FALLBACK).attr(name("for"), NS_RETRACT).build(),
        store_hint(),
    ]);
    m.id = Some(MessageId(msg_id));
    m.bodies.insert(Lang::default(), RETRACT_FALLBACK.to_string());
    m
}

/// A direct invitation (XEP-0249).
pub(super) fn invite_message(to: BareJid, room: &BareJid, reason: Option<&str>, password: Option<&str>) -> Message {
    let mut x = Element::builder("x", NS_CONFERENCE).attr(name("jid"), room.to_string());
    if let Some(r) = reason.filter(|r| !r.is_empty()) {
        x = x.attr(name("reason"), r);
    }
    if let Some(p) = password.filter(|p| !p.is_empty()) {
        x = x.attr(name("password"), p);
    }
    Message::new(Some(Jid::from(to))).with_payloads(vec![x.build()])
}

/// A muc#admin change of one occupant's role (by nick) or affiliation (by JID).
pub(super) fn admin_iq(id: String, room: &BareJid, item: (&'static str, &str), change: (&'static str, &'static str), reason: Option<&str>) -> Iq {
    let mut it = Element::builder("item", NS_MUC_ADMIN).attr(name(item.0), item.1).attr(name(change.0), change.1);
    if let Some(r) = reason.filter(|r| !r.is_empty()) {
        it = it.append(Element::builder("reason", NS_MUC_ADMIN).append(r.to_string()).build());
    }
    let query = Element::builder("query", NS_MUC_ADMIN).append(it.build()).build();
    Iq::Set { from: None, to: Some(Jid::from(room.clone())), id, payload: query }
}

/// The upload service's size limit from its disco#info form, if it says.
pub(super) fn upload_limit(info: &disco::Info) -> Option<u64> {
    info.forms
        .iter()
        .find(|(t, _)| t.as_deref() == Some(ns::HTTP_UPLOAD))
        .and_then(|(_, f)| f.get("max-file-size"))
        .and_then(|v| v.first())
        .and_then(|v| v.trim().parse().ok())
}

/// An upload waiting for its slot (or its PUT).
pub(super) struct UploadJob {
    pub to: String,
    pub room: bool,
    pub path: PathBuf,
    pub name: String,
    pub size: u64,
    pub mime: Option<String>,
    pub client_id: Option<String>,
}

/// An upload that finished: send the link.
pub(super) struct Uploaded {
    pub job: UploadJob,
    pub get: String,
}

static MEDIA_HTTP: OnceLock<Option<reqwest::Client>> = OnceLock::new();
static UPLOAD_HTTP: OnceLock<Option<reqwest::Client>> = OnceLock::new();
static MEDIA_SLOTS: OnceLock<Arc<tokio::sync::Semaphore>> = OnceLock::new();

/// Shared images: https only, also after redirects (at most 3).
fn media_http() -> Option<&'static reqwest::Client> {
    MEDIA_HTTP
        .get_or_init(|| {
            crate::tls::http_builder()
                .user_agent(crate::spacebar::api::USER_AGENT)
                .connect_timeout(Duration::from_secs(10))
                .timeout(Duration::from_secs(30))
                .redirect(reqwest::redirect::Policy::custom(|a| {
                    if a.url().scheme() != "https" || a.previous().len() >= 3 { a.stop() } else { a.follow() }
                }))
                .build()
                .ok()
        })
        .as_ref()
}

/// Uploads: never redirected (the slot URL is the only place the file may go).
fn upload_http() -> Option<&'static reqwest::Client> {
    UPLOAD_HTTP
        .get_or_init(|| {
            crate::tls::http_builder()
                .user_agent(crate::spacebar::api::USER_AGENT)
                .connect_timeout(Duration::from_secs(15))
                .timeout(Duration::from_secs(600))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .ok()
        })
        .as_ref()
}

/// Fetch a shared image (≤ 10 MB, https only) as a preview data URI.
pub(super) async fn fetch_media(url: &str) -> Option<String> {
    if !https(url) {
        return None;
    }
    let http = media_http()?;
    let slots = MEDIA_SLOTS.get_or_init(|| Arc::new(tokio::sync::Semaphore::new(3))).clone();
    let _permit = slots.acquire_owned().await.ok()?;
    let cap = avatar::MAX_MEDIA_BYTES;
    let mut resp = http.get(url).send().await.ok()?;
    if !resp.status().is_success() || resp.url().scheme() != "https" || resp.content_length().is_some_and(|n| n as usize > cap) {
        return None;
    }
    let mut out = Vec::new();
    while let Some(chunk) = resp.chunk().await.ok()? {
        if out.len() + chunk.len() > cap {
            return None;
        }
        out.extend_from_slice(&chunk);
    }
    tokio::task::spawn_blocking(move || avatar::media_to_data_uri(&out).ok()).await.ok().flatten()
}

/// PUT the file to the slot. Errors are plain sentences (no paths).
async fn put_file(job: &UploadJob, slot: &SlotResult) -> Result<(), String> {
    let http = upload_http().ok_or("Could not set up a secure connection.")?;
    // Read from disk as it goes out (never the whole file in memory), exactly the size the slot
    // was asked for; the server checks the length.
    let body = crate::spacebar::api::file_body(&job.path, job.size).await.map_err(|_| format!("Could not read {}.", job.name))?;
    let mut req = http
        .put(&slot.put.url)
        .header("Content-Type", job.mime.as_deref().unwrap_or("application/octet-stream"))
        .header("Content-Length", job.size.to_string())
        .body(body);
    // Only the three headers XEP-0363 allows (xmpp-parsers rejects any other).
    for h in &slot.put.headers {
        let v = h.value.replace(['\r', '\n'], "");
        req = req.header(h.name.as_str(), v);
    }
    let resp = req.send().await.map_err(|e| {
        if e.is_timeout() { "the upload timed out".to_string() } else { "could not reach the upload service".to_string() }
    })?;
    let st = resp.status();
    let same = tokio::fs::metadata(&job.path).await.is_ok_and(|m| m.len() == job.size);
    if st.is_success() && !same {
        Err(format!("{} changed while it was being sent", job.name))
    } else if st.is_success() {
        Ok(())
    } else if st.as_u16() == 413 {
        Err("the file is larger than your server accepts".into())
    } else {
        Err(format!("the upload service answered {}", st.as_u16()))
    }
}

/// The answer to an extra command while offline (`None`: nothing to say).
pub(super) fn offline_event(cmd: &Command, message: &str) -> Option<Event> {
    match cmd {
        Command::GetMedia { key, .. } => Some(Event::Media { key: key.clone(), data: None }),
        Command::XCallStart { jid, .. } => Some(Event::XCall { state: "idle", jid: jid.clone(), incoming: false, video: false, error: Some("Arkta isn't connected right now. Try again in a moment.".into()) }),
        Command::XCallAnswer { .. } | Command::XCallEnd | Command::XCallMute { .. } | Command::XCallUse { .. } => None,
        Command::SendFile { client_id, to, room, .. } => Some(Event::Error {
            code: "not_connected",
            message: message.to_string(),
            client_id: client_id.clone(),
            room: room.then(|| to.clone()),
            condition: None,
        }),
        _ => Some(Event::Error { code: "not_connected", message: message.to_string(), client_id: None, room: None, condition: None }),
    }
}

impl Ctx {
    pub(super) async fn on_extra(&mut self, stream: &mut StanzaStream, cmd: Command) {
        match cmd {
            Command::SendFile { to, room, path, body, client_id } => self.send_file(stream, to, room, path, body, client_id).await,
            Command::GetMedia { key, url } => {
                let out = self.out.clone();
                tokio::spawn(async move {
                    let data = fetch_media(&url).await;
                    let _ = out.send(Event::Media { key, data });
                });
            }
            Command::SendReaction { to, room, id, emojis } => self.send_reaction(stream, to, room, id, emojis).await,
            Command::Retract { to, room, id } => self.send_retract(stream, to, room, id).await,
            Command::InviteToRoom { room, jid, reason } => self.invite(stream, room, jid, reason).await,
            Command::Moderate { room, nick, action, reason } => self.moderate(stream, room, nick, action, reason).await,
            Command::SetSubject { room, subject } => self.set_subject(stream, room, subject).await,
            Command::XCallStart { jid, muted, input, output } => self.call_start(stream, &jid, muted, crate::voice::audio::Choice { input, output }).await,
            Command::XCallAnswer { muted, input, output } => self.call_answer(stream, muted, crate::voice::audio::Choice { input, output }).await,
            cmd @ (Command::OmemoChat { .. } | Command::OmemoSet { .. } | Command::OmemoTrust { .. }) => self.on_omemo_command(stream, cmd).await,
            _ => {}
        }
    }

    /// Where a reaction or retraction goes: a joined room, or a person (bare JID,
    /// or a room occupant's full JID for a private conversation).
    fn target(&self, to: &str, room: bool) -> Result<(Jid, MessageType, String), String> {
        if room {
            let r = muc::parse_room(to)?;
            if !self.rooms.get(&r).is_some_and(|x| x.joined) {
                return Err("You are not in this room.".into());
            }
            let key = r.to_string();
            return Ok((Jid::from(r), MessageType::Groupchat, key));
        }
        let j = Jid::from_str(to.trim()).map_err(|_| "That isn't a valid address.".to_string())?;
        let key = if j.resource().is_some() && self.rooms.contains_key(&j.to_bare()) { j.to_string() } else { j.to_bare().to_string() };
        let j = if j.resource().is_some() && !self.rooms.contains_key(&j.to_bare()) { Jid::from(j.to_bare()) } else { j };
        Ok((j, MessageType::Chat, key))
    }

    async fn send_reaction(&mut self, stream: &mut StanzaStream, to: String, room: bool, id: String, emojis: Vec<String>) {
        if !ok_id(&id) {
            return;
        }
        let (jid, type_, key) = match self.target(&to, room) {
            Ok(t) => t,
            Err(e) => return self.emit(Event::error("invalid_input", e)),
        };
        let payload = reactions_payload(&id, &emojis);
        let sent: Vec<String> = Reactions::try_from(payload.clone()).map(|r| r.reactions.into_iter().map(|x| x.emoji).collect()).unwrap_or_default();
        let mut m = Message::new_with_type(type_.clone(), Some(jid)).with_payloads(vec![payload, store_hint()]);
        m.id = Some(MessageId(self.next_id("react")));
        self.send(stream, m).await;
        // Rooms send it back to everyone (us included); a DM needs telling here.
        if type_ != MessageType::Groupchat {
            self.emit(Event::Reactions { chat: key, sender: self.own.to_string(), id, emojis: sent, own: true });
        }
    }

    async fn send_retract(&mut self, stream: &mut StanzaStream, to: String, room: bool, id: String) {
        if !ok_id(&id) {
            return;
        }
        let (jid, type_, key) = match self.target(&to, room) {
            Ok(t) => t,
            Err(e) => return self.emit(Event::error("invalid_input", e)),
        };
        let mid = self.next_id("retract");
        let m = retract_message(jid, type_.clone(), mid, &id);
        self.send(stream, m).await;
        if type_ != MessageType::Groupchat {
            self.emit(Event::Retracted { chat: key, sender: self.own.to_string(), id, own: true, occupant_id: None });
        }
    }

    async fn invite(&mut self, stream: &mut StanzaStream, room: String, jid: String, reason: Option<String>) {
        let Ok(r) = muc::parse_room(&room) else { return self.emit(Event::error("invalid_input", "That isn't a room address.")) };
        let Some(info) = self.rooms.get(&r).filter(|x| x.joined) else {
            return self.emit(Event::error("invalid_input", "Join the room before inviting people to it."));
        };
        let Ok(who) = BareJid::from_str(jid.trim()) else { return self.emit(Event::error("invalid_input", "That isn't a valid address.")) };
        if who.node().is_none() || who == self.own || self.rooms.contains_key(&who) {
            return self.emit(Event::error("invalid_input", "That isn't someone's address."));
        }
        let reason = reason.map(|x| clean(&x, REASON_MAX));
        let m = invite_message(who, &r, reason.as_deref(), info.password.as_deref());
        self.send(stream, m).await;
    }

    async fn moderate(&mut self, stream: &mut StanzaStream, room: String, nick: String, action: String, reason: Option<String>) {
        let Ok(r) = muc::parse_room(&room) else { return self.emit(Event::error("invalid_input", "That isn't a room address.")) };
        let Some(info) = self.rooms.get(&r).filter(|x| x.joined) else {
            return self.emit(Event::error("invalid_input", "You are not in this room."));
        };
        let nick = nick.trim().to_string();
        if nick.is_empty() || nick.len() > 1023 {
            return;
        }
        let reason = reason.map(|x| clean(&x, REASON_MAX));
        let (item, change, what): ((&'static str, String), (&'static str, &'static str), String) = match action.as_str() {
            "kick" => (("nick", nick.clone()), ("role", "none"), format!("remove {nick} from the room")),
            "mute" => (("nick", nick.clone()), ("role", "visitor"), format!("mute {nick}")),
            "unmute" => (("nick", nick.clone()), ("role", "participant"), format!("let {nick} speak")),
            "ban" => {
                let Some(real) = info.real.get(&nick).cloned() else {
                    return self.emit(Event::error(
                        "remote",
                        format!("Can't ban {nick}: this room doesn't show you their address. Remove them instead, or ask an owner."),
                    ));
                };
                (("jid", real.to_string()), ("affiliation", "outcast"), format!("ban {nick}"))
            }
            _ => return,
        };
        let id = self.next_id("admin");
        let iq = admin_iq(id.clone(), &r, (item.0, &item.1), change, reason.as_deref());
        self.pending.insert(id, (Pending::Admin { what }, Instant::now() + IQ_TIMEOUT));
        self.send(stream, iq).await;
    }

    pub(super) fn admin_done(&self, what: &str, e: Option<&StanzaError>) {
        let why = match e.map(|e| &e.defined_condition) {
            Some(DefinedCondition::Forbidden | DefinedCondition::NotAllowed) => "you don't have permission",
            Some(DefinedCondition::NotAcceptable) => "the room refused",
            Some(DefinedCondition::ItemNotFound) => "they are no longer in the room",
            Some(_) => "the room returned an error",
            None => "the room did not answer",
        };
        self.emit(Event::error("remote", format!("Could not {what}: {why}.")));
    }

    async fn set_subject(&mut self, stream: &mut StanzaStream, room: String, subject: String) {
        let Ok(r) = muc::parse_room(&room) else { return };
        if !self.rooms.get(&r).is_some_and(|x| x.joined) {
            return self.emit(Event::error("invalid_input", "You are not in this room."));
        }
        let mut m = Message::new_with_type(MessageType::Groupchat, Some(Jid::from(r)));
        m.id = Some(MessageId(self.next_id("subj")));
        m.subjects.insert(Lang::default(), clean(&subject, SUBJECT_MAX));
        self.send(stream, m).await;
    }

    // ───────────── file sharing ─────────────

    fn upload_error(&self, _to: &str, _room: bool, client_id: Option<String>, message: String) {
        self.emit(Event::Error {
            code: "upload_failed",
            message,
            client_id,
            // No room: a failed upload marks the message, never the room as unjoinable.
            room: None,
            condition: None,
        });
    }

    async fn send_file(&mut self, stream: &mut StanzaStream, to: String, room: bool, path: String, body: Option<String>, client_id: Option<String>) {
        if let Err(e) = self.target(&to, room) {
            return self.upload_error(&to, room, client_id, e);
        }
        // Uploads aren't encrypted (no XEP-0454 yet): refuse before anything leaves the device.
        if !room && self.omemo_would_encrypt(&to) {
            let msg = "Files can't be sent end-to-end encrypted yet. Turn off encryption for this chat to send it unencrypted.".to_string();
            return self.upload_error(&to, room, client_id, msg);
        }
        let path = PathBuf::from(path);
        let name: String = path
            .file_name()
            .map(|n| n.to_string_lossy().chars().filter(|c| !c.is_control()).take(200).collect())
            .filter(|n: &String| !n.trim().is_empty())
            .unwrap_or_else(|| "file".into());
        let size = match tokio::fs::metadata(&path).await {
            Ok(m) if m.is_file() => m.len(),
            _ => return self.upload_error(&to, room, client_id, format!("Could not read {name}.")),
        };
        let Some((service, limit)) = self.upload.clone() else {
            let msg = if self.services.is_none() {
                "Still checking what your server offers. Try again in a moment."
            } else {
                "Your server doesn't offer file sharing (HTTP upload)."
            };
            return self.upload_error(&to, room, client_id, msg.into());
        };
        let max = limit.unwrap_or(MAX_UPLOAD).min(MAX_UPLOAD);
        if size == 0 || size > max {
            let mb = (max as f64 / 1048576.0).round();
            let msg = if size == 0 { format!("{name} is empty.") } else { format!("{name} is larger than {mb} MB, the most your server accepts.") };
            return self.upload_error(&to, room, client_id, msg);
        }
        // The caption goes first, as its own message.
        if let Some(text) = body.map(|b| b.trim().to_string()).filter(|b| !b.is_empty()) {
            let cid = client_id.as_ref().map(|c| format!("{c}-c"));
            if room {
                self.send_room(stream, &to, text, cid, None, None, vec![], None).await;
            } else {
                self.send_chat_job(stream, super::e2ee::OutJob { to: to.clone(), body: text, client_id: cid, replace: None, reply: None, extra: vec![], attachment: None }).await;
            }
        }
        let mime = mime_for(&name).map(str::to_string);
        let req = SlotRequest { filename: name.clone(), size, content_type: mime.clone() };
        let job = UploadJob { to, room, path, name, size, mime, client_id };
        let Ok(svc) = Jid::from_str(&service) else { return };
        let id = self.next_id("slot");
        self.pending.insert(id.clone(), (Pending::Upload(job), Instant::now() + IQ_TIMEOUT));
        self.send(stream, Iq::from_get(id, req).with_to(svc)).await;
    }

    pub(super) fn on_slot(&self, job: UploadJob, result: Result<Option<Element>, Option<StanzaError>>) {
        let slot = match result {
            Ok(Some(p)) => SlotResult::try_from(p).ok(),
            Ok(None) => None,
            Err(e) => {
                let why = match e.as_ref().map(|e| &e.defined_condition) {
                    Some(DefinedCondition::NotAcceptable) => "the file is larger than your server accepts",
                    Some(DefinedCondition::ResourceConstraint) => "your upload quota is used up",
                    Some(DefinedCondition::Forbidden | DefinedCondition::NotAllowed) => "your server doesn't let you upload",
                    Some(_) => "your server refused the upload",
                    None => "your server did not answer",
                };
                return self.upload_error(&job.to, job.room, job.client_id.clone(), format!("Could not send {}: {why}.", job.name));
            }
        };
        let Some(slot) = slot.filter(|s| https(&s.put.url) && https(&s.get.url)) else {
            return self.upload_error(&job.to, job.room, job.client_id.clone(), format!("Could not send {}: the server offered no secure upload address.", job.name));
        };
        let out = self.out.clone();
        let internal = self.internal.clone();
        tokio::spawn(async move {
            match put_file(&job, &slot).await {
                Ok(()) => {
                    let _ = internal.send(Internal::Uploaded(Uploaded { job, get: slot.get.url }));
                }
                Err(why) => {
                    let _ = out.send(Event::Error {
                        code: "upload_failed",
                        message: format!("Could not send {}: {why}.", job.name),
                        client_id: job.client_id,
                        room: None,
                        condition: None,
                    });
                }
            }
        });
    }

    /// The file is on the server: send its link (body and XEP-0066).
    pub(super) async fn on_uploaded(&mut self, stream: &mut StanzaStream, u: Uploaded) {
        let att = XAttachment { url: u.get.clone(), name: Some(u.job.name.clone()), mime: u.job.mime.clone(), size: Some(u.job.size) };
        let oob = Element::from(Oob { url: u.get.clone(), desc: None });
        if u.job.room {
            self.send_room(stream, &u.job.to, u.get, u.job.client_id, None, None, vec![oob], Some(att)).await;
        } else {
            let job = super::e2ee::OutJob { to: u.job.to, body: u.get, client_id: u.job.client_id, replace: None, reply: None, extra: vec![oob], attachment: Some(att) };
            self.send_chat_job(stream, job).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(xml: &str) -> Message {
        let el: Element = xml.parse().unwrap();
        Message::try_from(el).unwrap()
    }

    #[test]
    fn reactions_are_read_and_cleaned() {
        let m = msg("<message xmlns='jabber:client' type='chat'><reactions xmlns='urn:xmpp:reactions:0' id='m1'><reaction>👍</reaction><reaction>👍</reaction><reaction> </reaction><reaction>🎉</reaction></reactions></message>");
        assert_eq!(special(&m), Some(Special::React { id: "m1".into(), emojis: vec!["👍".into(), "🎉".into()] }));
        let empty = msg("<message xmlns='jabber:client'><reactions xmlns='urn:xmpp:reactions:0' id='m1'/></message>");
        assert_eq!(special(&empty), Some(Special::React { id: "m1".into(), emojis: vec![] }));
        let el = reactions_payload("x", &["❤️".into(), "❤️".into(), "".into()]);
        let r = Reactions::try_from(el).unwrap();
        assert_eq!((r.id.as_str(), r.reactions.len()), ("x", 1));
    }

    #[test]
    fn retractions_new_and_old_forms() {
        let m = msg("<message xmlns='jabber:client' type='chat'><retract xmlns='urn:xmpp:message-retract:1' id='a1'/><body>fallback</body></message>");
        assert_eq!(special(&m), Some(Special::Retract { id: "a1".into() }));
        let old = msg("<message xmlns='jabber:client'><apply-to xmlns='urn:xmpp:fasten:0' id='a2'><retract xmlns='urn:xmpp:message-retract:0'/></apply-to></message>");
        assert_eq!(special(&old), Some(Special::Retract { id: "a2".into() }));
        let none = msg("<message xmlns='jabber:client'><body>hi</body></message>");
        assert_eq!(special(&none), None);
        let built = retract_message(Jid::new("ana@example.org").unwrap(), MessageType::Chat, "r1".into(), "a1");
        assert_eq!(special(&built), Some(Special::Retract { id: "a1".into() }));
        assert!(built.payloads.iter().any(|p| p.is("fallback", NS_FALLBACK) && p.attr("for") == Some(NS_RETRACT)));
        assert!(built.payloads.iter().any(|p| p.is("store", NS_HINTS)));
        assert!(first_body(&built).is_some());
    }

    #[test]
    fn shared_files_need_https() {
        let m = msg("<message xmlns='jabber:client'><body>https://up.example.org/a/My%20Photo.JPG</body><x xmlns='jabber:x:oob'><url>https://up.example.org/a/My%20Photo.JPG</url></x></message>");
        let a = attachment(&m).unwrap();
        assert_eq!(a.name.as_deref(), Some("My Photo.JPG"));
        assert_eq!(a.mime.as_deref(), Some("image/jpeg"));
        let http = msg("<message xmlns='jabber:client'><x xmlns='jabber:x:oob'><url>http://up.example.org/a.png</url></x></message>");
        assert!(attachment(&http).is_none());
        let aes = msg("<message xmlns='jabber:client'><x xmlns='jabber:x:oob'><url>aesgcm://up.example.org/a.png#key</url></x></message>");
        assert!(attachment(&aes).is_none());
        assert_eq!(name_from_url("https://x.org/"), None);
        assert_eq!(name_from_url("https://x.org/a%2"), Some("a%2".into()));
    }

    #[test]
    fn invites_and_moderation_stanzas() {
        let room = BareJid::new("team@conference.example.org").unwrap();
        let m = invite_message(BareJid::new("ana@example.org").unwrap(), &room, Some("come"), Some("pw"));
        let x = m.payloads.iter().find(|p| p.is("x", NS_CONFERENCE)).unwrap();
        assert_eq!((x.attr("jid"), x.attr("reason"), x.attr("password")), (Some("team@conference.example.org"), Some("come"), Some("pw")));
        // Parsed back by our own invite reader.
        let mut back = m.clone();
        back.from = Some(Jid::new("me@example.org/x").unwrap());
        assert_eq!(disco::parse_invite(&back).unwrap().room, room);
        let Iq::Set { payload, to, .. } = admin_iq("1".into(), &room, ("nick", "eve"), ("role", "none"), Some("spam")) else { panic!() };
        assert_eq!(to.unwrap().to_string(), "team@conference.example.org");
        let item = payload.get_child("item", NS_MUC_ADMIN).unwrap();
        assert_eq!((item.attr("nick"), item.attr("role")), (Some("eve"), Some("none")));
        assert_eq!(item.get_child("reason", NS_MUC_ADMIN).unwrap().text(), "spam");
    }

    #[test]
    fn upload_limit_from_form() {
        let mut f = std::collections::HashMap::new();
        f.insert("max-file-size".to_string(), vec!["5242880".to_string()]);
        let info = disco::Info { identities: vec![], features: Default::default(), forms: vec![(Some(ns::HTTP_UPLOAD.to_string()), f)] };
        assert_eq!(upload_limit(&info), Some(5242880));
        assert_eq!(mime_for("a.PNG"), Some("image/png"));
        assert_eq!(mime_for("noext"), None);
    }
}
