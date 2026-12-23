// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! The account password in the system's own store (the macOS Keychain, Windows Credential
//! Manager, or the Linux desktop's Secret Service), kept only when the user ticks
//! "Remember password" on the sign-in page.
//!
//! This is the one place a password is ever stored. It goes into the user's
//! login keychain (encrypted by macOS, unlocked with the user's account) as a
//! generic password item: service [`SERVICE`], account = the bare JID.
//! The password never leaves this process: the UI asks the backend to sign in
//! "with the saved password" and never sees the secret itself.
//!
//! Every call here blocks (Security framework), so callers run them on
//! `spawn_blocking`. Error messages never include the password.

/// Keychain item service name. Visible in Keychain Access.
pub const SERVICE: &str = "Arkta XMPP";
/// Service name for Spacebar session tokens (the Spacebar password itself is
/// never stored: the instance trades it for a token at sign-in).
pub const SB_SERVICE: &str = "Arkta Spacebar";
/// The service names from before the app was renamed (Arkta, until 2026-12-18).
/// An item found only there is moved to the new name the first time it's read,
/// and signing out removes both.
const LEGACY_SERVICE: &str = "Rel\u{61}y XMPP";
const LEGACY_SB_SERVICE: &str = "Rel\u{61}y Spacebar";

/// The store's name, in the words the user sees.
pub const VAULT: &str = if cfg!(windows) {
    "Credential Manager"
} else if cfg!(target_os = "linux") {
    "system keyring"
} else {
    "Keychain"
};

fn load_moving(service: &str, legacy: &str, account: &str) -> Result<Option<String>, String> {
    if let Some(found) = imp::load(service, account)? {
        return Ok(Some(found));
    }
    match imp::load(legacy, account) {
        Ok(Some(old)) => {
            if imp::store(service, account, &old).is_ok() {
                let _ = imp::forget(legacy, account);
            }
            Ok(Some(old))
        }
        // Nothing there, or it couldn't be read: as if nothing was saved.
        _ => Ok(None),
    }
}

fn forget_both(service: &str, legacy: &str, account: &str) -> Result<(), String> {
    let _ = imp::forget(legacy, account);
    imp::forget(service, account)
}

#[cfg(target_os = "macos")]
mod imp {
    use security_framework::passwords::{delete_generic_password, get_generic_password, set_generic_password};

    /// `errSecItemNotFound`.
    const NOT_FOUND: i32 = -25300;

    pub fn store(service: &str, account: &str, password: &str) -> Result<(), String> {
        // Replaces an existing item for the same account.
        set_generic_password(service, account, password.as_bytes())
            .map_err(|e| format!("Could not save the password in the Keychain ({}).", e.code()))
    }

    pub fn load(service: &str, account: &str) -> Result<Option<String>, String> {
        match get_generic_password(service, account) {
            Ok(bytes) => String::from_utf8(bytes)
                .map(Some)
                .map_err(|_| "The saved password is not valid text.".to_string()),
            Err(e) if e.code() == NOT_FOUND => Ok(None),
            Err(e) => Err(format!("Could not read the saved password from the Keychain ({}).", e.code())),
        }
    }

    pub fn forget(service: &str, account: &str) -> Result<(), String> {
        match delete_generic_password(service, account) {
            Ok(()) => Ok(()),
            Err(e) if e.code() == NOT_FOUND => Ok(()),
            Err(e) => Err(format!("Could not remove the saved password from the Keychain ({}).", e.code())),
        }
    }
}

/// Android: the host app keeps secrets encrypted with the Android Keystore
/// (the backend can't reach it: it is a separate process with no Java VM).
/// It hands them over at start (`host_secrets`), they stay in this process's
/// memory, and every change goes back to the host as a `host_secret` event,
/// which the host never forwards to the UI. Same rule as on macOS: something
/// is stored only after the user opted in and the server accepted it.
#[cfg(target_os = "android")]
pub mod imp {
    use crate::ipc::{Event, Secret, SecretOp};
    use std::collections::HashMap;
    use std::sync::Mutex;
    use tokio::sync::mpsc::UnboundedSender;

    static SECRETS: Mutex<Option<HashMap<(String, String), String>>> = Mutex::new(None);
    static HOST: Mutex<Option<UnboundedSender<Event>>> = Mutex::new(None);

    /// Where `host_secret` events go. `None` at shutdown, so this module
    /// doesn't keep the output channel (and the process) alive.
    pub fn set_host(tx: Option<UnboundedSender<Event>>) {
        if let Ok(mut h) = HOST.lock() {
            *h = tx;
        }
    }

    /// The host's saved secrets, at start.
    pub fn seed(items: Vec<crate::ipc::HostSecretItem>) {
        if let Ok(mut g) = SECRETS.lock() {
            let map = g.get_or_insert_with(HashMap::new);
            for it in items.into_iter().take(64) {
                if it.secret.0.is_empty() || it.secret.0.len() > 8192 || it.service.len() > 100 || it.account.len() > 1100 {
                    continue;
                }
                map.insert((it.service, it.account), it.secret.0);
            }
        }
    }

    fn tell_host(op: SecretOp, service: &str, account: &str, secret: Option<&str>) -> Result<(), String> {
        let sent = HOST.lock().ok().and_then(|h| {
            h.as_ref().map(|tx| {
                tx.send(Event::HostSecret {
                    op,
                    service: service.to_string(),
                    account: account.to_string(),
                    secret: secret.map(|s| Secret(s.to_string())),
                })
                .is_ok()
            })
        });
        if sent == Some(true) { Ok(()) } else { Err("Could not save the password on this device.".into()) }
    }

    pub fn store(service: &str, account: &str, password: &str) -> Result<(), String> {
        if let Ok(mut g) = SECRETS.lock() {
            g.get_or_insert_with(HashMap::new).insert((service.to_string(), account.to_string()), password.to_string());
        }
        tell_host(SecretOp::Set, service, account, Some(password))
    }

    pub fn load(service: &str, account: &str) -> Result<Option<String>, String> {
        Ok(SECRETS
            .lock()
            .ok()
            .and_then(|g| g.as_ref().and_then(|m| m.get(&(service.to_string(), account.to_string())).cloned())))
    }

    pub fn forget(service: &str, account: &str) -> Result<(), String> {
        if let Ok(mut g) = SECRETS.lock()
            && let Some(m) = g.as_mut()
        {
            m.remove(&(service.to_string(), account.to_string()));
        }
        tell_host(SecretOp::Delete, service, account, None)
    }
}

#[cfg(any(windows, target_os = "linux"))]
mod imp {
    use super::VAULT;
    use keyring::{Entry, Error};

    /// What went wrong, without the crate's details (some of its errors carry the secret).
    fn why(e: &Error) -> &'static str {
        match e {
            Error::NoStorageAccess(_) if cfg!(target_os = "linux") => "is a keyring such as GNOME Keyring or KWallet running and unlocked?",
            Error::NoStorageAccess(_) => "access was refused",
            Error::PlatformFailure(_) if cfg!(target_os = "linux") => "no keyring answered; install GNOME Keyring or KWallet",
            Error::TooLong(..) => "it is too long",
            _ => "the system refused",
        }
    }

    fn entry(service: &str, account: &str) -> Result<Entry, String> {
        Entry::new(service, account).map_err(|e| format!("Could not open the {VAULT} ({}).", why(&e)))
    }

    pub fn store(service: &str, account: &str, password: &str) -> Result<(), String> {
        entry(service, account)?.set_password(password).map_err(|e| format!("Could not save the password in the {VAULT} ({}).", why(&e)))
    }

    pub fn load(service: &str, account: &str) -> Result<Option<String>, String> {
        match entry(service, account)?.get_password() {
            Ok(p) => Ok(Some(p)),
            Err(Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("Could not read the saved password from the {VAULT} ({}).", why(&e))),
        }
    }

    pub fn forget(service: &str, account: &str) -> Result<(), String> {
        match entry(service, account)?.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("Could not remove the saved password from the {VAULT} ({}).", why(&e))),
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "android", target_os = "linux", windows)))]
mod imp {
    const UNSUPPORTED: &str = "Saving the password is not supported on this system.";
    pub fn store(_: &str, _: &str, _: &str) -> Result<(), String> {
        Err(UNSUPPORTED.into())
    }
    pub fn load(_: &str, _: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    pub fn forget(_: &str, _: &str) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(target_os = "android")]
pub use imp::{seed as android_seed, set_host as android_set_host};

/// The Keychain account for a JID: bare and lower-cased, so `Alice@Example.org`
/// and `alice@example.org` share one item.
pub fn account_for(jid: &str) -> String {
    let j = jid.trim();
    let bare = j.split('/').next().unwrap_or(j);
    bare.to_lowercase()
}

pub fn store(jid: &str, password: &str) -> Result<(), String> {
    imp::store(SERVICE, &account_for(jid), password)
}

pub fn load(jid: &str) -> Result<Option<String>, String> {
    load_moving(SERVICE, LEGACY_SERVICE, &account_for(jid))
}

pub fn forget(jid: &str) -> Result<(), String> {
    forget_both(SERVICE, LEGACY_SERVICE, &account_for(jid))
}

/// Room passwords, saved only when you tick "Save password" while joining and only once the
/// room has accepted it. Account = `<your bare JID> <room>`, lower-cased.
pub const ROOM_SERVICE: &str = "Arkta XMPP rooms";

fn room_account(own: &str, room: &str) -> String {
    format!("{} {}", account_for(own), account_for(room))
}

pub fn room_store(own: &str, room: &str, password: &str) -> Result<(), String> {
    if cfg!(test) {
        return Ok(());
    }
    imp::store(ROOM_SERVICE, &room_account(own, room), password)
}

pub fn room_load(own: &str, room: &str) -> Option<String> {
    if cfg!(test) {
        return None;
    }
    imp::load(ROOM_SERVICE, &room_account(own, room)).ok().flatten().filter(|p| !p.is_empty())
}

pub fn room_forget(own: &str, room: &str) {
    if !cfg!(test) {
        let _ = imp::forget(ROOM_SERVICE, &room_account(own, room));
    }
}

/// The key saved XMPP history is encrypted with (base64 of 32 random bytes): one per device,
/// made the first time history is saved. Same store as passwords, so on Android it is held
/// encrypted by the Android Keystore.
pub const HISTORY_SERVICE: &str = "Arkta history";
const HISTORY_ACCOUNT: &str = "encryption key";

pub fn history_key_load() -> Result<Option<String>, String> {
    imp::load(HISTORY_SERVICE, HISTORY_ACCOUNT).map_err(|m| m.replace("password", "history key"))
}

pub fn history_key_store(key_b64: &str) -> Result<(), String> {
    imp::store(HISTORY_SERVICE, HISTORY_ACCOUNT, key_b64).map_err(|m| m.replace("password", "history key"))
}

/// The key Arkta's OMEMO identity and sessions are sealed with on disk (base64 of 32 random
/// bytes), one per device, made the first time OMEMO starts.
pub const OMEMO_SERVICE: &str = "Arkta OMEMO";

pub fn omemo_key_load() -> Result<Option<String>, String> {
    if cfg!(test) {
        return Err("no secure storage in tests".into());
    }
    imp::load(OMEMO_SERVICE, HISTORY_ACCOUNT).map_err(|m| m.replace("password", "OMEMO key"))
}

pub fn omemo_key_store(key_b64: &str) -> Result<(), String> {
    if cfg!(test) {
        return Err("no secure storage in tests".into());
    }
    imp::store(OMEMO_SERVICE, HISTORY_ACCOUNT, key_b64).map_err(|m| m.replace("password", "OMEMO key"))
}

/// The Keychain account for a Spacebar login on an instance, e.g.
/// `alice@example.com on spacebar.chat`.
pub fn sb_account(login: &str, instance_key: &str) -> String {
    format!("{} on {}", login.trim().to_lowercase(), instance_key.to_lowercase())
}

pub fn sb_store(account: &str, token: &str) -> Result<(), String> {
    imp::store(SB_SERVICE, account, token).map_err(|m| m.replace("password", "sign-in"))
}

pub fn sb_load(account: &str) -> Result<Option<String>, String> {
    load_moving(SB_SERVICE, LEGACY_SB_SERVICE, account).map_err(|m| m.replace("password", "sign-in"))
}

pub fn sb_forget(account: &str) -> Result<(), String> {
    forget_both(SB_SERVICE, LEGACY_SB_SERVICE, account).map_err(|m| m.replace("password", "sign-in"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_is_bare_and_lowercase() {
        assert_eq!(account_for(" Alice@Example.org/laptop "), "alice@example.org");
        assert_eq!(account_for("bob@example.org"), "bob@example.org");
    }

    #[test]
    fn spacebar_account_names_login_and_instance() {
        assert_eq!(sb_account(" Alice@Example.com ", "Spacebar.chat"), "alice@example.com on spacebar.chat");
    }

    /// Writes, reads and deletes a dummy item under a separate test service
    /// name in the login keychain. Run by hand:
    /// `cargo test --release keychain -- --ignored`
    #[test]
    #[ignore]
    #[cfg(any(target_os = "macos", target_os = "linux", windows))]
    fn live_round_trip() {
        let svc = "Arkta XMPP test";
        let acct = "roundtrip@arkta.example";
        let _ = imp::forget(svc, acct);
        assert_eq!(imp::load(svc, acct).unwrap(), None);
        imp::store(svc, acct, "dummy-1").unwrap();
        assert_eq!(imp::load(svc, acct).unwrap().as_deref(), Some("dummy-1"));
        imp::store(svc, acct, "dummy-2").unwrap(); // replaces
        assert_eq!(imp::load(svc, acct).unwrap().as_deref(), Some("dummy-2"));
        imp::forget(svc, acct).unwrap();
        assert_eq!(imp::load(svc, acct).unwrap(), None);
        imp::forget(svc, acct).unwrap(); // forgetting twice is fine
    }

    /// An item saved under the old service name is found, moved to the new
    /// one, and gone from the old. Dummy names and value only. Run by hand:
    /// `cargo test --release keychain -- --ignored`
    #[test]
    #[ignore]
    #[cfg(target_os = "macos")]
    fn keychain_moves_items_from_the_old_name() {
        let (new, old, acct) = ("Arkta keychain-move test", "Old keychain-move test", "move@arkta.example");
        let _ = imp::forget(new, acct);
        imp::store(old, acct, "dummy-value").unwrap();
        assert_eq!(load_moving(new, old, acct).unwrap().as_deref(), Some("dummy-value"));
        assert_eq!(imp::load(old, acct).unwrap(), None);
        assert_eq!(imp::load(new, acct).unwrap().as_deref(), Some("dummy-value"));
        forget_both(new, old, acct).unwrap();
        assert_eq!(imp::load(new, acct).unwrap(), None);
    }
}
