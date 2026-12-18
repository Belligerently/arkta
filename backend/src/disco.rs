// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Service discovery (XEP-0030) for address detection and room directories,
//! and parsing of room invitations (XEP-0249 direct, XEP-0045 mediated).
//!
//! Pure functions only: the session feeds IQ outcomes in, so the decision
//! logic is unit-testable without a server.
//!
//! disco#info results are read leniently from the raw element rather than via
//! `DiscoInfoResult`, because rooms and services in the wild often send forms
//! or extra children that a strict parser would reject wholesale.

use std::collections::{BTreeSet, HashMap};

use tokio_xmpp::minidom::Element;
use tokio_xmpp::parsers::{
    jid::BareJid,
    message::{Message, MessageType},
    ns,
};

use crate::ipc::{AddressKind, DirectoryItem, RoomInfo};

/// XEP-0249 direct MUC invitations.
pub const DIRECT_INVITE: &str = "jabber:x:conference";
const ROOMINFO: &str = "http://jabber.org/protocol/muc#roominfo";

/// Most MUC services we probe after a disco#items on the account's server.
pub const MAX_SERVICE_PROBES: usize = 20;
/// Most rooms reported per directory listing.
pub const MAX_DIRECTORY_ITEMS: usize = 200;

/// A data form's FORM_TYPE and its fields (var → values).
pub type Form = (Option<String>, HashMap<String, Vec<String>>);

/// The parts of a disco#info result we use.
#[derive(Debug, Clone, Default)]
pub struct Info {
    /// (category, type, name)
    pub identities: Vec<(String, String, Option<String>)>,
    pub features: BTreeSet<String>,
    /// (FORM_TYPE, var → values) for each data form extension.
    pub forms: Vec<Form>,
}

impl Info {
    pub fn is_conference(&self) -> bool {
        self.identities.iter().any(|(c, _, _)| c == "conference")
    }

    /// A text chat MUC service or room (`conference/text`).
    pub fn is_text_conference(&self) -> bool {
        self.identities
            .iter()
            .any(|(c, t, _)| c == "conference" && t == "text")
    }

    pub fn is_server(&self) -> bool {
        self.identities.iter().any(|(c, _, _)| c == "server")
    }

    fn field(&self, form_type: &str, var: &str) -> Option<&str> {
        self.forms
            .iter()
            .filter(|(t, _)| t.as_deref() == Some(form_type))
            .find_map(|(_, f)| f.get(var))
            .and_then(|v| v.first())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
    }

    /// Room metadata (XEP-0045 §6.4).
    pub fn room_info(&self) -> RoomInfo {
        let has = |f: &str| self.features.contains(f);
        let name = self
            .field(ROOMINFO, "muc#roomconfig_roomname")
            .map(str::to_string)
            .or_else(|| {
                self.identities
                    .iter()
                    .find(|(c, _, _)| c == "conference")
                    .and_then(|(_, _, n)| n.clone())
                    .filter(|n| !n.trim().is_empty())
            });
        RoomInfo {
            name,
            description: self
                .field(ROOMINFO, "muc#roominfo_description")
                .map(str::to_string),
            occupants: self
                .field(ROOMINFO, "muc#roominfo_occupants")
                .and_then(|s| s.parse().ok()),
            password_protected: has("muc_passwordprotected"),
            members_only: has("muc_membersonly"),
            moderated: has("muc_moderated"),
            persistent: has("muc_persistent"),
            public: has("muc_public"),
            nonanonymous: has("muc_nonanonymous"),
            archived: has("urn:xmpp:mam:2"),
        }
    }
}

/// Read a `<query xmlns='…disco#info'/>` payload.
pub fn parse_info(el: &Element) -> Option<Info> {
    if !el.is("query", ns::DISCO_INFO) {
        return None;
    }
    let mut info = Info::default();
    for c in el.children() {
        if c.is("identity", ns::DISCO_INFO) {
            if let (Some(cat), Some(typ)) = (c.attr("category"), c.attr("type")) {
                info.identities.push((
                    cat.to_string(),
                    typ.to_string(),
                    c.attr("name").map(str::to_string),
                ));
            }
        } else if c.is("feature", ns::DISCO_INFO) {
            if let Some(var) = c.attr("var") {
                info.features.insert(var.to_string());
            }
        } else if c.is("x", ns::DATA_FORMS) {
            let mut fields: HashMap<String, Vec<String>> = HashMap::new();
            for f in c.children().filter(|f| f.is("field", ns::DATA_FORMS)) {
                if let Some(var) = f.attr("var") {
                    let values = f
                        .children()
                        .filter(|v| v.is("value", ns::DATA_FORMS))
                        .map(|v| v.text())
                        .collect();
                    fields.insert(var.to_string(), values);
                }
            }
            let form_type = fields.get("FORM_TYPE").and_then(|v| v.first()).cloned();
            info.forms.push((form_type, fields));
        }
    }
    Some(info)
}

/// Read a `<query xmlns='…disco#items'/>` payload into (jid, name) pairs.
pub fn parse_items(el: &Element) -> Vec<(String, Option<String>)> {
    if !el.is("query", ns::DISCO_ITEMS) {
        return vec![];
    }
    el.children()
        .filter(|c| c.is("item", ns::DISCO_ITEMS))
        .filter_map(|c| {
            let jid = c.attr("jid")?.to_string();
            let name = c
                .attr("name")
                .map(str::to_string)
                .filter(|n| !n.trim().is_empty());
            Some((jid, name))
        })
        .collect()
}

/// Rooms listed by a MUC service (items that are bare JIDs with a node).
pub fn directory_items(el: &Element) -> Vec<DirectoryItem> {
    parse_items(el)
        .into_iter()
        .filter_map(|(jid, name)| {
            let bare = BareJid::new(&jid).ok()?;
            bare.node()?;
            Some(DirectoryItem {
                room: bare.to_string(),
                name,
            })
        })
        .take(MAX_DIRECTORY_ITEMS)
        .collect()
}

/// The raw outcome of one IQ.
pub enum Outcome {
    Ok(Option<Element>),
    /// Kebab-case defined condition, e.g. `item-not-found`.
    Failed(String),
    Timeout,
}

/// A disco#info outcome.
#[derive(Debug, Clone)]
pub enum Probe {
    Info(Info),
    Failed(String),
    Timeout,
}

pub fn probe(o: Outcome) -> Probe {
    match o {
        Outcome::Ok(Some(el)) => match parse_info(&el) {
            Some(i) => Probe::Info(i),
            None => Probe::Failed("bad-response".into()),
        },
        Outcome::Ok(None) => Probe::Failed("bad-response".into()),
        Outcome::Failed(c) => Probe::Failed(c),
        Outcome::Timeout => Probe::Timeout,
    }
}

#[derive(Debug, Clone)]
pub struct Resolution {
    pub kind: AddressKind,
    pub room: Option<RoomInfo>,
    pub note: Option<String>,
}

impl Resolution {
    pub fn unknown(note: impl Into<String>) -> Self {
        Resolution {
            kind: AddressKind::Unknown,
            room: None,
            note: Some(note.into()),
        }
    }
    fn account() -> Self {
        Resolution {
            kind: AddressKind::Account,
            room: None,
            note: None,
        }
    }
    fn room(info: RoomInfo, note: Option<String>) -> Self {
        Resolution {
            kind: AddressKind::Room,
            room: Some(info),
            note,
        }
    }
}

fn unreachable_cond(c: &str) -> bool {
    matches!(c, "remote-server-not-found" | "remote-server-timeout")
}

/// Decide what `jid` is from the disco#info sent to it (`target`) and, when
/// that is not conclusive, the disco#info of its domain. Returns `None` when
/// the domain probe is needed but `domain` was not given.
///
/// Rules:
/// * target answers with a `conference` identity → an existing room (or, for
///   a JID without a node, the MUC service itself, which is not joinable).
/// * target answers without one → a person's account (user JIDs are answered
///   by their server, typically with `account/registered`).
/// * target errors → look at the domain. On a MUC service, `item-not-found`
///   means the room does not exist yet (joining creates it). Any other error
///   (`forbidden`, `registration-required`, `not-authorized`, …) means the
///   room exists but hides its details from non-occupants: report a room with
///   default info, flagging what the condition implies. Hidden rooms on some
///   services answer `item-not-found` too; those show up as `new_room` and
///   joining still works.
/// * domain is a normal server → account (servers often refuse disco to
///   users who have not shared presence with us).
pub fn classify(jid: &BareJid, target: &Probe, domain: Option<&Probe>) -> Option<Resolution> {
    let host = jid.domain().as_str();
    let has_node = jid.node().is_some();
    match target {
        Probe::Info(i) if i.is_conference() => {
            return Some(if has_node {
                Resolution::room(i.room_info(), None)
            } else {
                Resolution::unknown(format!(
                    "This is a room service; add a room name like name@{host}"
                ))
            });
        }
        Probe::Info(i) => {
            return Some(if has_node {
                Resolution::account()
            } else if i.is_server() {
                Resolution::unknown("This is a server address, not a person or a room.")
            } else {
                Resolution::unknown("This address is not a person or a room.")
            });
        }
        Probe::Failed(c) if unreachable_cond(c) => {
            return Some(Resolution::unknown(format!("Could not reach {host}.")));
        }
        Probe::Failed(_) if !has_node => {
            return Some(Resolution::unknown("Could not check this address."));
        }
        Probe::Timeout if !has_node => {
            return Some(Resolution::unknown(format!("{host} did not answer.")));
        }
        _ => {}
    }
    let domain = domain?;
    Some(match domain {
        Probe::Info(d) if d.is_conference() => match target {
            Probe::Failed(c) if c == "item-not-found" => Resolution {
                kind: AddressKind::NewRoom,
                room: None,
                note: None,
            },
            Probe::Failed(c) => {
                let info = RoomInfo {
                    password_protected: c == "not-authorized",
                    members_only: c == "registration-required",
                    ..RoomInfo::default()
                };
                let note = match c.as_str() {
                    "not-authorized" => "This room needs a password.",
                    "registration-required" => "This room is members-only.",
                    "forbidden" => "This room does not let you see its details.",
                    _ => "This room hides its details.",
                };
                Resolution::room(info, Some(note.into()))
            }
            _ => Resolution::unknown("The chat service did not answer."),
        },
        Probe::Info(_) => Resolution::account(),
        Probe::Failed(c) if !unreachable_cond(c) => {
            Resolution::unknown("Could not check this address.")
        }
        _ => Resolution::unknown(format!("Could not reach {host}.")),
    })
}

/// A room invitation. Not `Debug`: it may carry a room password.
pub struct Invite {
    pub room: BareJid,
    pub from: BareJid,
    pub reason: Option<String>,
    pub password: Option<String>,
}

fn non_empty(s: Option<String>) -> Option<String> {
    s.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// Recognise a XEP-0249 direct invite or a XEP-0045 mediated invite.
pub fn parse_invite(m: &Message) -> Option<Invite> {
    if m.type_ == MessageType::Error {
        return None;
    }
    let sender = m.from.as_ref()?.to_bare();
    // XEP-0249: <x xmlns='jabber:x:conference' jid='room' password='' reason=''/>
    if let Some(x) = m.payloads.iter().find(|p| p.is("x", DIRECT_INVITE)) {
        let room = BareJid::new(x.attr("jid")?.trim()).ok()?;
        room.node()?;
        return Some(Invite {
            room,
            from: sender,
            reason: non_empty(x.attr("reason").map(str::to_string)),
            password: non_empty(x.attr("password").map(str::to_string)),
        });
    }
    // XEP-0045 §7.8.2: sent by the room itself.
    let x = m.payloads.iter().find(|p| p.is("x", ns::MUC_USER))?;
    let inv = x.get_child("invite", ns::MUC_USER)?;
    sender.node()?;
    let from = inv
        .attr("from")
        .and_then(|f| tokio_xmpp::parsers::jid::Jid::new(f).ok())
        .map(|j| j.to_bare())
        .unwrap_or_else(|| sender.clone());
    Some(Invite {
        room: sender,
        from,
        reason: non_empty(inv.get_child("reason", ns::MUC_USER).map(|r| r.text())),
        password: non_empty(x.get_child("password", ns::MUC_USER).map(|p| p.text())),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn el(s: &str) -> Element {
        s.parse().unwrap()
    }

    fn room_info_xml() -> Element {
        el("<query xmlns='http://jabber.org/protocol/disco#info'>\
            <identity category='conference' type='text' name='Lounge'/>\
            <feature var='http://jabber.org/protocol/muc'/>\
            <feature var='muc_passwordprotected'/>\
            <feature var='muc_membersonly'/>\
            <feature var='muc_persistent'/>\
            <feature var='muc_public'/>\
            <feature var='muc_nonanonymous'/>\
            <x xmlns='jabber:x:data' type='result'>\
              <field var='FORM_TYPE' type='hidden'><value>http://jabber.org/protocol/muc#roominfo</value></field>\
              <field var='muc#roominfo_description'><value>Off-topic chat</value></field>\
              <field var='muc#roominfo_occupants'><value>7</value></field>\
              <field var='muc#roomconfig_roomname'><value>The Lounge</value></field>\
            </x></query>")
    }

    fn info(xml: &str) -> Probe {
        Probe::Info(parse_info(&el(xml)).unwrap())
    }

    const SERVICE: &str = "<query xmlns='http://jabber.org/protocol/disco#info'>\
        <identity category='conference' type='text' name='Chatrooms'/>\
        <feature var='http://jabber.org/protocol/muc'/></query>";
    const SERVER: &str = "<query xmlns='http://jabber.org/protocol/disco#info'>\
        <identity category='server' type='im'/></query>";
    const ACCOUNT: &str = "<query xmlns='http://jabber.org/protocol/disco#info'>\
        <identity category='account' type='registered'/></query>";

    #[test]
    fn room_info_from_features_and_form() {
        let i = parse_info(&room_info_xml()).unwrap();
        assert!(i.is_conference() && i.is_text_conference());
        let r = i.room_info();
        assert_eq!(r.name.as_deref(), Some("The Lounge"));
        assert_eq!(r.description.as_deref(), Some("Off-topic chat"));
        assert_eq!(r.occupants, Some(7));
        assert!(r.password_protected && r.members_only && r.persistent && r.public);
        assert!(r.nonanonymous && !r.moderated);
    }

    #[test]
    fn room_name_falls_back_to_identity() {
        let i = parse_info(&el(SERVICE)).unwrap();
        assert_eq!(i.room_info().name.as_deref(), Some("Chatrooms"));
        assert!(parse_info(&el("<query xmlns='jabber:iq:roster'/>")).is_none());
    }

    #[test]
    fn classifies_existing_room_and_service() {
        let room = BareJid::new("lounge@muc.example.org").unwrap();
        let r = classify(
            &room,
            &Probe::Info(parse_info(&room_info_xml()).unwrap()),
            None,
        )
        .unwrap();
        assert_eq!(r.kind, AddressKind::Room);
        assert_eq!(r.room.unwrap().occupants, Some(7));

        let svc = BareJid::new("muc.example.org").unwrap();
        let r = classify(&svc, &info(SERVICE), None).unwrap();
        assert_eq!(r.kind, AddressKind::Unknown);
        assert!(r.note.unwrap().contains("name@muc.example.org"));
    }

    #[test]
    fn classifies_new_room_and_hidden_room_via_domain() {
        let jid = BareJid::new("new@muc.example.org").unwrap();
        let missing = Probe::Failed("item-not-found".into());
        assert!(classify(&jid, &missing, None).is_none(), "needs the domain");
        let r = classify(&jid, &missing, Some(&info(SERVICE))).unwrap();
        assert_eq!(r.kind, AddressKind::NewRoom);

        let locked = Probe::Failed("not-authorized".into());
        let r = classify(&jid, &locked, Some(&info(SERVICE))).unwrap();
        assert_eq!(r.kind, AddressKind::Room);
        assert!(r.room.unwrap().password_protected);

        let r = classify(&jid, &Probe::Timeout, Some(&info(SERVICE))).unwrap();
        assert_eq!(r.kind, AddressKind::Unknown);
    }

    #[test]
    fn classifies_accounts() {
        let jid = BareJid::new("bob@example.org").unwrap();
        let r = classify(&jid, &info(ACCOUNT), None).unwrap();
        assert_eq!(r.kind, AddressKind::Account);
        // Not subscribed: the server refuses, the domain is a plain server.
        let refused = Probe::Failed("service-unavailable".into());
        let r = classify(&jid, &refused, Some(&info(SERVER))).unwrap();
        assert_eq!(r.kind, AddressKind::Account);
    }

    #[test]
    fn unreachable_and_server_addresses_are_unknown() {
        let jid = BareJid::new("bob@nowhere.invalid").unwrap();
        let r = classify(&jid, &Probe::Failed("remote-server-not-found".into()), None).unwrap();
        assert_eq!(r.kind, AddressKind::Unknown);
        assert!(r.note.unwrap().contains("nowhere.invalid"));
        let r = classify(&jid, &Probe::Timeout, Some(&Probe::Timeout)).unwrap();
        assert_eq!(r.kind, AddressKind::Unknown);

        let server = BareJid::new("example.org").unwrap();
        let r = classify(&server, &info(SERVER), None).unwrap();
        assert_eq!(r.kind, AddressKind::Unknown);
    }

    #[test]
    fn directory_keeps_rooms_only() {
        let items = directory_items(&el(
            "<query xmlns='http://jabber.org/protocol/disco#items'>\
             <item jid='a@muc.example.org' name='Alpha'/>\
             <item jid='muc.example.org' name='not a room'/>\
             <item jid='b@muc.example.org'/></query>",
        ));
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].room, "a@muc.example.org");
        assert_eq!(items[0].name.as_deref(), Some("Alpha"));
        assert!(items[1].name.is_none());
    }

    fn msg(xml: &str) -> Message {
        Message::try_from(el(xml)).unwrap()
    }

    #[test]
    fn parses_direct_invite() {
        let m = msg(
            "<message xmlns='jabber:client' from='bob@example.org/phone' to='me@example.org'>\
            <x xmlns='jabber:x:conference' jid='lounge@muc.example.org' password='s3cret' reason='Join us'/>\
            </message>",
        );
        let i = parse_invite(&m).unwrap();
        assert_eq!(i.room.to_string(), "lounge@muc.example.org");
        assert_eq!(i.from.to_string(), "bob@example.org");
        assert_eq!(i.reason.as_deref(), Some("Join us"));
        assert_eq!(i.password.as_deref(), Some("s3cret"));
    }

    #[test]
    fn parses_mediated_invite() {
        let m = msg(
            "<message xmlns='jabber:client' from='lounge@muc.example.org' to='me@example.org'>\
            <x xmlns='http://jabber.org/protocol/muc#user'>\
              <invite from='bob@example.org/laptop'><reason>Come chat</reason></invite>\
              <password>pw</password>\
            </x></message>",
        );
        let i = parse_invite(&m).unwrap();
        assert_eq!(i.room.to_string(), "lounge@muc.example.org");
        assert_eq!(i.from.to_string(), "bob@example.org");
        assert_eq!(i.reason.as_deref(), Some("Come chat"));
        assert_eq!(i.password.as_deref(), Some("pw"));

        let plain = msg(
            "<message xmlns='jabber:client' from='bob@example.org/x'><body>hi</body></message>",
        );
        assert!(parse_invite(&plain).is_none());
    }
}
