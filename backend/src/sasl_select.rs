// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! SASL mechanism selection on top of tokio-xmpp's `client_login`.
//!
//! tokio-xmpp hands back a `tls-exporter` channel binding on TLS 1.3. With a
//! binding set, the `sasl` crate only answers to `SCRAM-*-PLUS`, and
//! `client_login` gives up at the first server failure. Against a server that
//! offers `-PLUS` but cannot verify `tls-exporter` (it only knows tls-unique or
//! tls-server-end-point), a correct password is rejected. A server that offers
//! plain SCRAM but not PLAIN fails with "no matching mechanism".
//!
//! So we only keep the binding when the server says (XEP-0440) that it supports
//! `tls-exporter` and offers a `-PLUS` mechanism. Otherwise we send no binding
//! (gs2 flag `n`), which selects plain SCRAM-SHA-256 / SCRAM-SHA-1. The TLS
//! certificate is still validated, so this does not weaken server
//! authentication. No crypto is implemented here; the `sasl` crate does that.

use std::collections::BTreeSet;

use sasl::common::ChannelBinding;
use tokio_xmpp::parsers::{
    sasl::DefinedCondition, sasl_cb::Type as CbType, stream_features::StreamFeatures,
};

/// The channel binding to offer for this server.
pub fn channel_binding_for(offered: ChannelBinding, features: &StreamFeatures) -> ChannelBinding {
    let server_has_plus = features
        .sasl_mechanisms
        .iter()
        .any(|m| m.ends_with("-PLUS"));
    let server_has_exporter = features
        .sasl_cb
        .as_ref()
        .is_some_and(|cb| cb.types.contains(&CbType::TlsExporter));
    match offered {
        ChannelBinding::TlsExporter(data) if server_has_plus && server_has_exporter => {
            ChannelBinding::TlsExporter(data)
        }
        _ => ChannelBinding::None,
    }
}

/// The mechanism `client_login` will pick, in its own order of preference.
pub fn expected_mechanism(mechs: &BTreeSet<String>, cb: &ChannelBinding) -> Option<&'static str> {
    let plus = matches!(
        cb,
        ChannelBinding::TlsExporter(_) | ChannelBinding::TlsUnique(_)
    );
    let order: [&'static str; 4] = if plus {
        [
            "SCRAM-SHA-256-PLUS",
            "SCRAM-SHA-1-PLUS",
            "PLAIN",
            "ANONYMOUS",
        ]
    } else {
        ["SCRAM-SHA-256", "SCRAM-SHA-1", "PLAIN", "ANONYMOUS"]
    };
    order.into_iter().find(|m| mechs.contains(*m))
}

/// A readable message for a SASL failure. Never contains credentials.
pub fn auth_failure_message(cond: &DefinedCondition, mech: Option<&str>) -> String {
    let what = match cond {
        DefinedCondition::NotAuthorized => "The server did not accept this address and password",
        DefinedCondition::AccountDisabled => "This account is disabled on the server",
        DefinedCondition::CredentialsExpired => {
            "The password has expired; change it with your provider"
        }
        DefinedCondition::EncryptionRequired => {
            "The server requires a stronger encrypted connection"
        }
        DefinedCondition::MechanismTooWeak => "The server refused this sign-in method as too weak",
        DefinedCondition::TemporaryAuthFailure => {
            "The server could not check the password right now; try again"
        }
        DefinedCondition::InvalidMechanism => {
            "The server does not support the chosen sign-in method"
        }
        DefinedCondition::Aborted
        | DefinedCondition::IncorrectEncoding
        | DefinedCondition::InvalidAuthzid
        | DefinedCondition::MalformedRequest => {
            "Sign-in failed during the exchange with the server"
        }
    };
    match mech {
        Some(m) => format!("{what} ({}, {m}).", condition_name(cond)),
        None => format!("{what} ({}).", condition_name(cond)),
    }
}

fn condition_name(c: &DefinedCondition) -> &'static str {
    match c {
        DefinedCondition::Aborted => "aborted",
        DefinedCondition::AccountDisabled => "account-disabled",
        DefinedCondition::CredentialsExpired => "credentials-expired",
        DefinedCondition::EncryptionRequired => "encryption-required",
        DefinedCondition::IncorrectEncoding => "incorrect-encoding",
        DefinedCondition::InvalidAuthzid => "invalid-authzid",
        DefinedCondition::InvalidMechanism => "invalid-mechanism",
        DefinedCondition::MalformedRequest => "malformed-request",
        DefinedCondition::MechanismTooWeak => "mechanism-too-weak",
        DefinedCondition::NotAuthorized => "not-authorized",
        DefinedCondition::TemporaryAuthFailure => "temporary-auth-failure",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_xmpp::parsers::sasl_cb::SaslChannelBinding;

    fn features(mechs: &[&str], cb: Option<Vec<CbType>>) -> StreamFeatures {
        StreamFeatures {
            sasl_mechanisms: mechs.iter().map(|s| s.to_string()).collect(),
            sasl_cb: cb.map(|types| SaslChannelBinding { types }),
            ..Default::default()
        }
    }
    fn exporter() -> ChannelBinding {
        ChannelBinding::TlsExporter(vec![1, 2, 3])
    }

    #[test]
    fn plus_without_exporter_support_falls_back_to_plain_scram() {
        // e.g. a server that only knows tls-unique / tls-server-end-point.
        let f = features(
            &["SCRAM-SHA-1", "SCRAM-SHA-1-PLUS"],
            Some(vec![CbType::TlsServerEndPoint]),
        );
        let cb = channel_binding_for(exporter(), &f);
        assert!(matches!(cb, ChannelBinding::None));
        assert_eq!(
            expected_mechanism(&f.sasl_mechanisms, &cb),
            Some("SCRAM-SHA-1")
        );
    }

    #[test]
    fn plus_without_xep0440_falls_back() {
        let f = features(&["SCRAM-SHA-256", "SCRAM-SHA-256-PLUS"], None);
        let cb = channel_binding_for(exporter(), &f);
        assert_eq!(
            expected_mechanism(&f.sasl_mechanisms, &cb),
            Some("SCRAM-SHA-256")
        );
    }

    #[test]
    fn exporter_is_kept_when_server_supports_it() {
        let f = features(
            &["SCRAM-SHA-256", "SCRAM-SHA-256-PLUS"],
            Some(vec![CbType::TlsExporter]),
        );
        let cb = channel_binding_for(exporter(), &f);
        assert!(matches!(cb, ChannelBinding::TlsExporter(_)));
        assert_eq!(
            expected_mechanism(&f.sasl_mechanisms, &cb),
            Some("SCRAM-SHA-256-PLUS")
        );
    }

    #[test]
    fn scram_only_server_no_longer_reports_no_mechanism() {
        // Before the fix: binding set, no -PLUS offered, no PLAIN => NoMechanism.
        let f = features(&["SCRAM-SHA-1"], None);
        let cb = channel_binding_for(exporter(), &f);
        assert_eq!(
            expected_mechanism(&f.sasl_mechanisms, &cb),
            Some("SCRAM-SHA-1")
        );
    }

    #[test]
    fn plain_only_server_still_works() {
        let f = features(&["PLAIN"], None);
        let cb = channel_binding_for(ChannelBinding::None, &f);
        assert_eq!(expected_mechanism(&f.sasl_mechanisms, &cb), Some("PLAIN"));
    }

    #[test]
    fn failure_message_names_condition_and_mechanism() {
        let m = auth_failure_message(&DefinedCondition::NotAuthorized, Some("SCRAM-SHA-1"));
        assert_eq!(
            m,
            "The server did not accept this address and password (not-authorized, SCRAM-SHA-1)."
        );
    }
}
