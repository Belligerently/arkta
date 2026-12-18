// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Pure helpers for multi-user chat (XEP-0045), bookmarks (XEP-0402) and
//! the stanzas we build for them. No I/O here, so it is unit-testable.

use tokio_xmpp::minidom::Element;
use tokio_xmpp::parsers::{
    bookmarks2::Conference,
    data_forms::{DataForm, DataFormType, Field, FieldType},
    iq::Iq,
    jid::{BareJid, Jid},
    muc::{
        muc::{History, Muc},
        user::{Affiliation, MucUser, Role, Status},
    },
    ns,
    presence::{Presence, Type as PresenceType},
    pubsub::{
        ItemId, NodeName, PubSub,
        pubsub::{Item, Publish, PublishOptions, Retract},
    },
    stanza_error::{DefinedCondition, StanzaError},
};

#[cfg(test)]
pub const MUC_OWNER: &str = "http://jabber.org/protocol/muc#owner";
pub const PUBLISH_OPTIONS: &str = "http://jabber.org/protocol/pubsub#publish-options";

pub fn affiliation_str(a: &Affiliation) -> &'static str {
    match a {
        Affiliation::Owner => "owner",
        Affiliation::Admin => "admin",
        Affiliation::Member => "member",
        Affiliation::Outcast => "outcast",
        Affiliation::None => "none",
    }
}

pub fn role_str(r: &Role) -> &'static str {
    match r {
        Role::Moderator => "moderator",
        Role::Participant => "participant",
        Role::Visitor => "visitor",
        Role::None => "none",
    }
}

/// Validate a room JID typed by the user.
pub fn parse_room(room: &str) -> Result<BareJid, String> {
    let jid = BareJid::new(room.trim()).map_err(|e| format!("Invalid room address: {e}"))?;
    if jid.node().is_none() {
        return Err("Room address must look like room@conference.example.org".into());
    }
    Ok(jid)
}

/// Presence that joins `room` as `nick` (XEP-0045 §7.2), asking for the
/// last 50 messages of history. The password, if any, only goes on the wire.
pub fn join_presence(
    room: &BareJid,
    nick: &str,
    password: Option<&str>,
) -> Result<Presence, String> {
    let nick = nick.trim();
    if nick.is_empty() {
        return Err("Nickname is required".into());
    }
    let to = room
        .with_resource_str(nick)
        .map_err(|_| "That nickname contains characters XMPP does not allow".to_string())?;
    let mut muc = Muc::new().with_history(History::new().with_maxstanzas(50));
    if let Some(pw) = password.filter(|p| !p.is_empty()) {
        muc = muc.with_password(pw.to_string());
    }
    Ok(Presence::available().with_to(to).with_payload(muc))
}

pub fn leave_presence(room: &BareJid, nick: &str) -> Option<Presence> {
    let to = room.with_resource_str(nick).ok()?;
    Some(Presence::unavailable().with_to(to))
}

/// The `<x xmlns='…muc#user'/>` payload of a presence, if any.
pub fn muc_user(payloads: &[Element]) -> Option<MucUser> {
    payloads
        .iter()
        .find(|p| p.is("x", ns::MUC_USER))
        .and_then(|p| MucUser::try_from(p.clone()).ok())
}

pub fn has_status(user: &MucUser, s: Status) -> bool {
    user.status.contains(&s)
}

/// The `<error/>` of an error-type stanza.
pub fn stanza_error(payloads: &[Element]) -> Option<StanzaError> {
    payloads
        .iter()
        .find(|p| p.name() == "error")
        .and_then(|p| StanzaError::try_from(p.clone()).ok())
}

/// Human-readable reason for a failed join (never includes passwords).
pub fn join_error_message(cond: Option<&DefinedCondition>) -> String {
    match cond {
        Some(DefinedCondition::Conflict) => {
            "That nickname is already in use in this room. Choose another nickname.".into()
        }
        Some(DefinedCondition::NotAuthorized) => {
            "This room needs a password, or the password was wrong.".into()
        }
        Some(DefinedCondition::RegistrationRequired) => {
            "This room is members-only and you are not a member.".into()
        }
        Some(DefinedCondition::Forbidden) => "You are banned from this room.".into(),
        Some(DefinedCondition::ItemNotFound) => {
            "The room does not exist and could not be created.".into()
        }
        Some(DefinedCondition::NotAllowed) => "You are not allowed to create this room.".into(),
        Some(DefinedCondition::ServiceUnavailable) => {
            "The room is full or not accepting new occupants.".into()
        }
        Some(DefinedCondition::JidMalformed) => "That nickname is not valid here.".into(),
        Some(DefinedCondition::RemoteServerNotFound | DefinedCondition::RemoteServerTimeout) => {
            "The chat service could not be reached.".into()
        }
        Some(other) => format!("Could not join the room ({}).", condition_name(other)),
        None => "Could not join the room.".into(),
    }
}

/// Reason shown when we are removed from a room.
pub fn removal_message(user: &MucUser) -> Option<&'static str> {
    if has_status(user, Status::Banned) {
        Some("You were banned from this room.")
    } else if has_status(user, Status::Kicked) {
        Some("You were kicked from this room.")
    } else if has_status(user, Status::RemovalFromRoom)
        || has_status(user, Status::ConfigMembersOnly)
    {
        Some("You were removed from this room (membership changed).")
    } else if has_status(user, Status::ServiceShutdown) {
        Some("The chat service is shutting down.")
    } else {
        None
    }
}

/// Kebab-case name of an XMPP defined condition, as sent to the UI.
pub fn condition_name(c: &DefinedCondition) -> String {
    let dbg = format!("{c:?}");
    // CamelCase → kebab-case, dropping any payload, e.g. "ResourceConstraint" → "resource-constraint".
    let head = dbg.split('(').next().unwrap_or("").trim();
    let mut out = String::new();
    for (i, ch) in head.chars().enumerate() {
        if ch.is_uppercase() && i > 0 {
            out.push('-');
        }
        out.extend(ch.to_lowercase());
    }
    out
}

pub fn is_error_presence(p: &Presence) -> bool {
    p.type_ == PresenceType::Error
}

/// Accept the default configuration of a newly created (locked) room:
/// XEP-0045 §10.1.2 "instant room".
pub fn instant_room_config(id: String, room: &BareJid) -> Iq {
    let query: Element = "<query xmlns='http://jabber.org/protocol/muc#owner'>\
        <x xmlns='jabber:x:data' type='submit'/></query>"
        .parse()
        .expect("static XML is valid");
    Iq::Set {
        from: None,
        to: Some(Jid::from(room.clone())),
        id,
        payload: query,
    }
}

/// publish-options for private PEP nodes (XEP-0223 / XEP-0402 §5).
pub fn private_publish_options() -> PublishOptions {
    PublishOptions {
        form: Some(DataForm::new(
            DataFormType::Submit,
            PUBLISH_OPTIONS,
            vec![
                Field::new("pubsub#persist_items", FieldType::Boolean).with_value("true"),
                Field::new("pubsub#max_items", FieldType::TextSingle).with_value("max"),
                Field::new("pubsub#send_last_published_item", FieldType::ListSingle)
                    .with_value("never"),
                Field::new("pubsub#access_model", FieldType::ListSingle).with_value("whitelist"),
            ],
        )),
    }
}

pub fn bookmark_publish(
    room: &BareJid,
    nick: &str,
    name: Option<String>,
    password: Option<String>,
) -> PubSub {
    let mut conf = Conference::new();
    conf.autojoin = true;
    conf.name = name;
    conf.nick = tokio_xmpp::parsers::jid::ResourcePart::new(nick)
        .ok()
        .map(|r| r.into_owned());
    conf.password = password.filter(|p| !p.is_empty());
    bookmark_set(room, conf)
}

/// Publish a bookmark as given (e.g. an existing one with autojoin changed).
pub fn bookmark_set(room: &BareJid, conf: Conference) -> PubSub {
    PubSub::Publish {
        publish: Publish {
            node: NodeName(ns::BOOKMARKS2.to_string()),
            items: vec![Item {
                id: Some(ItemId(room.to_string())),
                publisher: None,
                payload: Some(conf.into()),
            }],
        },
        publish_options: Some(private_publish_options()),
    }
}

pub fn bookmark_retract(room: &BareJid) -> PubSub {
    PubSub::Retract(Retract {
        node: NodeName(ns::BOOKMARKS2.to_string()),
        notify: true,
        items: vec![Item {
            id: Some(ItemId(room.to_string())),
            publisher: None,
            payload: None,
        }],
    })
}

/// Parse one XEP-0402 item into (room, conference).
pub fn parse_bookmark(
    id: Option<&str>,
    payload: Option<&Element>,
) -> Option<(BareJid, Conference)> {
    let room = BareJid::new(id?).ok()?;
    room.node()?;
    let conf = Conference::try_from(payload?.clone()).ok()?;
    Some((room, conf))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_xmpp::parsers::muc::user::Item as MucItem;

    #[test]
    fn join_presence_targets_room_nick_with_history_and_no_password_by_default() {
        let room = parse_room("lounge@conference.example.org").unwrap();
        let p = join_presence(&room, "alice", None).unwrap();
        assert_eq!(
            p.to.unwrap().to_string(),
            "lounge@conference.example.org/alice"
        );
        let x = p.payloads.iter().find(|e| e.is("x", ns::MUC)).unwrap();
        let muc = Muc::try_from(x.clone()).unwrap();
        assert_eq!(muc.history.unwrap().maxstanzas, Some(50));
        assert!(muc.password.is_none());
    }

    #[test]
    fn join_presence_rejects_empty_nick_and_bad_room() {
        let room = parse_room("r@muc.example.org").unwrap();
        assert!(join_presence(&room, "  ", None).is_err());
        assert!(parse_room("muc.example.org").is_err());
    }

    #[test]
    fn parses_self_presence_status_and_item() {
        let el: Element = "<presence xmlns='jabber:client' from='r@muc.example.org/alice'>\
            <x xmlns='http://jabber.org/protocol/muc#user'>\
            <item affiliation='owner' role='moderator' jid='alice@example.org/pc'/>\
            <status code='110'/><status code='201'/></x></presence>"
            .parse()
            .unwrap();
        let p = Presence::try_from(el).unwrap();
        let u = muc_user(&p.payloads).unwrap();
        assert!(has_status(&u, Status::SelfPresence));
        assert!(has_status(&u, Status::RoomHasBeenCreated));
        let item: &MucItem = &u.items[0];
        assert_eq!(affiliation_str(&item.affiliation), "owner");
        assert_eq!(role_str(&item.role), "moderator");
        assert_eq!(
            item.jid.as_ref().unwrap().to_bare().to_string(),
            "alice@example.org"
        );
    }

    #[test]
    fn maps_join_errors_to_readable_text() {
        let el: Element = "<presence xmlns='jabber:client' type='error' from='r@muc.example.org/alice'>\
            <error type='cancel'><conflict xmlns='urn:ietf:params:xml:ns:xmpp-stanzas'/></error></presence>"
            .parse()
            .unwrap();
        let p = Presence::try_from(el).unwrap();
        assert!(is_error_presence(&p));
        let e = stanza_error(&p.payloads).unwrap();
        assert!(
            join_error_message(Some(&e.defined_condition)).contains("nickname is already in use")
        );
        assert!(condition_name(&DefinedCondition::ResourceConstraint) == "resource-constraint");
    }

    #[test]
    fn publish_options_form_is_private_and_persistent() {
        let opts = private_publish_options();
        let form = opts.form.unwrap();
        assert_eq!(form.form_type(), Some(PUBLISH_OPTIONS));
        let get = |v: &str| {
            form.fields
                .iter()
                .find(|f| f.var.as_deref() == Some(v))
                .map(|f| f.values.clone())
        };
        assert_eq!(get("pubsub#persist_items"), Some(vec!["true".to_string()]));
        assert_eq!(
            get("pubsub#access_model"),
            Some(vec!["whitelist".to_string()])
        );
    }

    #[test]
    fn bookmark_set_keeps_fields_and_turns_autojoin_off() {
        let room = parse_room("r@muc.example.org").unwrap();
        let mut conf = Conference::new();
        conf.autojoin = false;
        conf.name = Some("R".into());
        conf.nick = tokio_xmpp::parsers::jid::ResourcePart::new("alice")
            .ok()
            .map(|r| r.into_owned());
        let PubSub::Publish { publish, .. } = bookmark_set(&room, conf) else {
            panic!()
        };
        let item = &publish.items[0];
        let (r, back) = parse_bookmark(
            item.id.as_ref().map(|i| i.0.as_str()),
            item.payload.as_ref(),
        )
        .unwrap();
        assert_eq!(r, room);
        assert!(!back.autojoin);
        assert_eq!(back.name.as_deref(), Some("R"));
        assert_eq!(back.nick.as_ref().map(|n| n.to_string()).as_deref(), Some("alice"));
    }

    #[test]
    fn bookmark_roundtrip() {
        let room = parse_room("r@muc.example.org").unwrap();
        let PubSub::Publish { publish, .. } =
            bookmark_publish(&room, "alice", Some("R".into()), None)
        else {
            panic!()
        };
        let item = &publish.items[0];
        let (r, conf) = parse_bookmark(
            item.id.as_ref().map(|i| i.0.as_str()),
            item.payload.as_ref(),
        )
        .unwrap();
        assert_eq!(r, room);
        assert!(conf.autojoin);
        assert_eq!(conf.nick.map(|n| n.to_string()), Some("alice".into()));
    }

    #[test]
    fn instant_room_config_is_owner_submit_form() {
        let room = parse_room("r@muc.example.org").unwrap();
        let Iq::Set { payload, .. } = instant_room_config("x".into(), &room) else {
            panic!()
        };
        assert!(payload.is("query", MUC_OWNER));
        let x = payload.get_child("x", ns::DATA_FORMS).unwrap();
        assert_eq!(x.attr("type"), Some("submit"));
    }
}
