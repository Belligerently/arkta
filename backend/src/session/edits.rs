// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Message corrections (XEP-0308) and replies (XEP-0461, with the XEP-0428
//! fallback that lets clients without replies still show the quote).
//! Corrections use xmpp-parsers' `Replace`; xmpp-parsers has no reply or
//! fallback types yet, so those two small elements are built and read with
//! minidom here.

use super::*;
use crate::ipc::{ReplyRef, ReplyTo};
use tokio_xmpp::minidom::rxml::NcName;
use tokio_xmpp::parsers::message_correct::Replace;

pub(super) const NS_REPLY: &str = "urn:xmpp:reply:0";
const NS_FALLBACK: &str = "urn:xmpp:fallback:0";
/// Longest message id we send or accept in a reference.
const MAX_ID: usize = 256;
/// Characters of the quoted message put in the fallback.
const QUOTE_MAX: usize = 200;

fn name(n: &'static str) -> NcName {
    NcName::try_from(n).expect("valid XML name")
}

fn ok_id(id: &str) -> bool {
    !id.trim().is_empty() && id.len() <= MAX_ID
}

/// The quote as `> ` lines, ending in a newline (empty if there is nothing to quote).
fn quote_block(quote: &str) -> String {
    let q: String = quote.trim().chars().take(QUOTE_MAX).collect();
    if q.trim().is_empty() {
        return String::new();
    }
    let mut out = String::new();
    for line in q.lines() {
        out.push_str("> ");
        out.push_str(line);
        out.push('\n');
    }
    out
}

/// The body to send and the payloads that make it an edit and/or a reply.
pub(super) fn outgoing(body: &str, replace: Option<&str>, reply: Option<&ReplyTo>) -> (String, Vec<Element>) {
    let mut payloads = Vec::new();
    let mut text = body.to_string();
    if let Some(id) = replace.filter(|i| ok_id(i)) {
        payloads.push(Element::from(Replace { id: MessageId(id.to_string()) }));
    }
    if let Some(r) = reply.filter(|r| ok_id(&r.id)) {
        let mut el = Element::builder("reply", NS_REPLY).attr(name("id"), r.id.as_str());
        if let Some(to) = r.to.as_deref().and_then(|t| Jid::from_str(t.trim()).ok()) {
            el = el.attr(name("to"), to.to_string());
        }
        payloads.push(el.build());
        let prefix = quote_block(r.quote.as_deref().unwrap_or(""));
        if !prefix.is_empty() {
            // Offsets count characters (Unicode code points), per XEP-0428.
            let end = prefix.chars().count();
            payloads.push(
                Element::builder("fallback", NS_FALLBACK)
                    .attr(name("for"), NS_REPLY)
                    .append(
                        Element::builder("body", NS_FALLBACK)
                            .attr(name("start"), "0")
                            .attr(name("end"), end.to_string())
                            .build(),
                    )
                    .build(),
            );
            text = format!("{prefix}{body}");
        }
    }
    (text, payloads)
}

/// What an incoming message corrects or replies to, and its body without the quote.
pub(super) struct Incoming {
    pub body: String,
    pub replace: Option<String>,
    pub reply: Option<ReplyRef>,
}

pub(super) fn incoming(m: &Message, body: String) -> Incoming {
    let replace = m
        .payloads
        .iter()
        .find(|p| p.is("replace", ns::MESSAGE_CORRECT))
        .and_then(|p| Replace::try_from(p.clone()).ok())
        .map(|r| r.id.0)
        .filter(|id| ok_id(id));
    let reply = m.payloads.iter().find(|p| p.is("reply", NS_REPLY)).and_then(|r| {
        let id = r.attr("id")?.trim();
        ok_id(id).then(|| ReplyRef {
            id: id.to_string(),
            to: r.attr("to").and_then(|t| Jid::from_str(t.trim()).ok()).map(|j| j.to_string()),
        })
    });
    let body = if reply.is_some() { strip_fallback(m, body) } else { body };
    Incoming { body, replace, reply }
}

/// Remove the quoted part a sender marked as a reply fallback. Ranges that
/// don't fit the body are ignored; a body that would end up empty is kept.
fn strip_fallback(m: &Message, body: String) -> String {
    let chars: Vec<char> = body.chars().collect();
    let mut cuts: Vec<(usize, usize)> = Vec::new();
    for f in m.payloads.iter().filter(|p| p.is("fallback", NS_FALLBACK) && p.attr("for") == Some(NS_REPLY)) {
        for b in f.children().filter(|c| c.is("body", NS_FALLBACK)) {
            let num = |a: &str| b.attr(a).and_then(|v| v.trim().parse::<usize>().ok());
            if let (Some(s), Some(e)) = (num("start"), num("end"))
                && s < e
                && e <= chars.len()
            {
                cuts.push((s, e));
            }
        }
    }
    if cuts.is_empty() {
        return body;
    }
    let kept: String = chars
        .iter()
        .enumerate()
        .filter(|(i, _)| !cuts.iter().any(|(s, e)| i >= s && i < e))
        .map(|(_, c)| *c)
        .collect();
    let kept = kept.trim_start_matches(['\n', '\r']).to_string();
    if kept.trim().is_empty() { body } else { kept }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg_with(body: &str, payloads: Vec<Element>) -> Message {
        let mut m = Message::chat(Some(Jid::from_str("theo@example.org").unwrap())).with_payloads(payloads);
        m.bodies.insert(Lang::default(), body.to_string());
        m
    }

    #[test]
    fn a_reply_carries_the_quote_and_reads_back_without_it() {
        let r = ReplyTo { id: "abc".into(), to: Some("theo@example.org".into()), quote: Some("Lunch at noon?\nOr later".into()) };
        let (body, payloads) = outgoing("Noon works", None, Some(&r));
        assert_eq!(body, "> Lunch at noon?\n> Or later\nNoon works");
        let reply = payloads.iter().find(|p| p.is("reply", NS_REPLY)).unwrap();
        assert_eq!(reply.attr("id"), Some("abc"));
        assert_eq!(reply.attr("to"), Some("theo@example.org"));
        let fb = payloads.iter().find(|p| p.is("fallback", NS_FALLBACK)).unwrap();
        let b = fb.get_child("body", NS_FALLBACK).unwrap();
        assert_eq!(b.attr("end"), Some("> Lunch at noon?\n> Or later\n".chars().count().to_string().as_str()));

        let got = incoming(&msg_with(&body, payloads), body.clone());
        assert_eq!(got.body, "Noon works");
        assert_eq!(got.reply, Some(ReplyRef { id: "abc".into(), to: Some("theo@example.org".into()) }));
        assert_eq!(got.replace, None);
    }

    #[test]
    fn fallback_offsets_count_characters_not_bytes() {
        let r = ReplyTo { id: "x".into(), to: None, quote: Some("Café ☕".into()) };
        let (body, payloads) = outgoing("Yes", None, Some(&r));
        assert_eq!(incoming(&msg_with(&body, payloads), body.clone()).body, "Yes");
    }

    #[test]
    fn a_correction_names_the_original() {
        let (body, payloads) = outgoing("Fixed text", Some("orig-1"), None);
        assert_eq!(body, "Fixed text");
        let got = incoming(&msg_with(&body, payloads), body.clone());
        assert_eq!(got.replace.as_deref(), Some("orig-1"));
        assert_eq!(got.body, "Fixed text");
    }

    #[test]
    fn bad_references_and_ranges_are_ignored() {
        // Empty ids are not sent.
        let (_, p) = outgoing("x", Some(""), Some(&ReplyTo { id: " ".into(), to: None, quote: None }));
        assert!(p.is_empty());
        // A range past the end, or one that would empty the body, leaves the body alone.
        let fb = |s: &str, e: &str| {
            Element::builder("fallback", NS_FALLBACK)
                .attr(name("for"), NS_REPLY)
                .append(Element::builder("body", NS_FALLBACK).attr(name("start"), s).attr(name("end"), e).build())
                .build()
        };
        let reply = Element::builder("reply", NS_REPLY).attr(name("id"), "a").build();
        let m = msg_with("> hi\nok", vec![reply.clone(), fb("0", "99")]);
        assert_eq!(incoming(&m, "> hi\nok".into()).body, "> hi\nok");
        let m = msg_with("> hi", vec![reply.clone(), fb("0", "4")]);
        assert_eq!(incoming(&m, "> hi".into()).body, "> hi");
        // A fallback without a reply is not stripped.
        let m = msg_with("> hi\nok", vec![fb("0", "5")]);
        assert_eq!(incoming(&m, "> hi\nok".into()).body, "> hi\nok");
        // A reply `to` that isn't an address is dropped.
        let r = Element::builder("reply", NS_REPLY).attr(name("id"), "a").attr(name("to"), "not a jid@@").build();
        assert_eq!(incoming(&msg_with("ok", vec![r]), "ok".into()).reply.unwrap().to, None);
    }
}
