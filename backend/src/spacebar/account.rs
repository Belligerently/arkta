// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Your own account: synced settings (status, custom status, server order and
//! folders), sign-in details, two-factor authentication and deletion.
//!
//! Passwords, codes and secrets pass through here once and are dropped. They
//! never reach a log, an error message or the disk.

use std::sync::atomic::Ordering;

use serde_json::{Map, Value, json};

use super::actions::chars;
use super::api::{self, SbError, is_snowflake};
use super::{Ctx, Next};
use crate::ipc::{Command, Event, SbAccount, SbCustomStatus, SbFolder, SbSecurityKey, SbSettings};

/// Most characters in a custom status.
const STATUS_MAX: usize = 128;
/// Folders and loose servers together.
const FOLDERS_MAX: usize = 300;

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// `users/@me/settings` → the parts Arkta uses. A custom status that has run out is left out.
pub fn settings_from(v: &Value, now: u64) -> SbSettings {
    // "offline" is what the server writes for an account that never chose.
    let known = |s: &&str| matches!(*s, "online" | "idle" | "dnd" | "invisible");
    let status = v.get("status").and_then(Value::as_str).filter(known).unwrap_or("online");
    SbSettings { status: status.into(), custom: custom_from(v.get("custom_status"), now), folders: folders_from(v.get("guild_folders")) }
}

fn custom_from(v: Option<&Value>, now: u64) -> Option<SbCustomStatus> {
    let v = v?.as_object()?;
    let text = |k: &str| v.get(k).and_then(Value::as_str).map(str::trim).filter(|t| !t.is_empty());
    // Milliseconds here; other clients write a date.
    let expires_at = v.get("expires_at").and_then(|e| e.as_u64().or_else(|| api::rfc3339_ms(Some(e)))).filter(|e| *e > 0);
    let c = SbCustomStatus {
        text: text("text").map(|t| api::clip(t, STATUS_MAX)).unwrap_or_default(),
        // A server's own emoji (with an id) can't be shown from its name alone.
        emoji: text("emoji_name").filter(|e| v.get("emoji_id").is_none_or(Value::is_null) && chars(e) <= 8).map(str::to_string),
        expires_at,
    };
    (!c.is_empty() && c.expires_at.is_none_or(|e| e > now)).then_some(c)
}

fn folders_from(v: Option<&Value>) -> Vec<SbFolder> {
    let mut seen = std::collections::HashSet::new();
    let one = |f: &Value| {
        let guild_ids: Vec<String> = f
            .get("guild_ids")?
            .as_array()?
            .iter()
            // Ids are strings, or numbers from clients that keep them so.
            .filter_map(|g| g.as_str().map(str::to_string).or_else(|| g.as_u64().map(|n| n.to_string())))
            .filter(|g| is_snowflake(g) && seen.insert(g.clone()))
            .collect();
        (!guild_ids.is_empty()).then(|| SbFolder {
            id: f.get("id").and_then(|i| i.as_u64().or_else(|| i.as_str()?.parse().ok())),
            name: f.get("name").and_then(Value::as_str).map(str::trim).filter(|n| !n.is_empty()).map(|n| api::clip(n, 32)),
            color: f.get("color").and_then(Value::as_u64).map(|c| c.min(0xFF_FFFF) as u32),
            guild_ids,
        })
    };
    v.and_then(Value::as_array).into_iter().flatten().take(FOLDERS_MAX).filter_map(one).collect()
}

impl SbCustomStatus {
    fn is_empty(&self) -> bool {
        self.text.is_empty() && self.emoji.is_none()
    }

    /// As the gateway wants it, in a presence's `activities`.
    fn activity(&self) -> Value {
        let mut a = json!({ "name": "Custom Status", "type": 4 });
        if !self.text.is_empty() {
            a["state"] = json!(self.text);
        }
        if let Some(e) = &self.emoji {
            a["emoji"] = json!({ "name": e });
        }
        a
    }
}

/// 20 random bytes in base32: a new authenticator secret (RFC 4226 asks for 160 bits).
fn totp_secret() -> Option<String> {
    const A: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let mut b = [0u8; 20];
    aws_lc_rs::rand::fill(&mut b).ok()?;
    // 160 bits are exactly 32 letters of 5 bits.
    Some((0..32).map(|i| A[(0..5).fold(0u8, |v, k| (v << 1) | (b[(i * 5 + k) / 8] >> (7 - (i * 5 + k) % 8) & 1)) as usize] as char).collect())
}

/// The setup code as a picture, to scan with a phone.
fn qr(text: &str) -> Option<String> {
    use base64::Engine;
    let code = qrcode::QrCode::new(text.as_bytes()).ok()?;
    let (w, cells) = (code.width() as u32, code.to_colors());
    const SCALE: u32 = 6;
    const QUIET: u32 = 4;
    let side = (w + 2 * QUIET) * SCALE;
    let img = image::GrayImage::from_fn(side, side, |x, y| {
        let (cx, cy) = ((x / SCALE).wrapping_sub(QUIET), (y / SCALE).wrapping_sub(QUIET));
        let dark = cx < w && cy < w && cells[(cy * w + cx) as usize] == qrcode::Color::Dark;
        image::Luma([if dark { 0 } else { 255 }])
    });
    let mut png = std::io::Cursor::new(Vec::new());
    img.write_to(&mut png, image::ImageFormat::Png).ok()?;
    Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png.into_inner())))
}

fn code_of(c: &str) -> String {
    c.chars().filter(|c| !c.is_whitespace() && *c != '-').collect()
}

fn backup_codes(v: &Value) -> Vec<String> {
    v.get("backup_codes")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|c| c.get("consumed").and_then(Value::as_bool) != Some(true))
        .filter_map(|c| c.get("code").and_then(Value::as_str))
        .filter(|c| c.len() <= 32)
        .map(str::to_string)
        .collect()
}

impl Ctx {
    /// What a presence says besides the status.
    pub(super) fn activities(&self) -> Vec<Value> {
        let now = now_ms();
        let s = self.settings.lock().ok();
        s.and_then(|s| s.custom.clone()).filter(|c| c.expires_at.is_none_or(|e| e > now)).map(|c| c.activity()).into_iter().collect()
    }

    pub(super) fn status(&self) -> String {
        self.settings.lock().map(|s| s.status.clone()).unwrap_or_else(|_| "online".into())
    }

    /// The payload that tells everyone your status.
    pub(super) fn presence(&self) -> Value {
        json!({ "op": 3, "d": { "since": 0, "activities": self.activities(), "status": self.status(), "afk": false } })
    }

    /// How long until the custom status runs out.
    pub(super) fn custom_ends_in(&self) -> Option<std::time::Duration> {
        let end = self.settings.lock().ok()?.custom.as_ref()?.expires_at?;
        Some(std::time::Duration::from_millis(end.saturating_sub(now_ms())))
    }

    /// The custom status ran out: forget it, here and on the instance.
    pub(super) fn custom_ended(&self) -> Value {
        if let Ok(mut s) = self.settings.lock() {
            s.custom = None;
        }
        self.emit_settings();
        self.save_settings(json!({ "custom_status": null }));
        self.presence()
    }

    /// Nothing until the instance's own are known: the defaults would show as "no folders".
    pub(super) fn emit_settings(&self) {
        if self.settings_known.load(Ordering::Relaxed)
            && let Ok(s) = self.settings.lock()
        {
            self.emit(Event::SbSettings { settings: s.clone() });
        }
    }

    /// Read the synced settings, before the gateway says hello (so an invisible user is never
    /// online for a moment). An instance that doesn't answer changes nothing.
    pub(super) async fn load_settings(&self) {
        let got = tokio::time::timeout(std::time::Duration::from_secs(6), self.rest.get("users/@me/settings", &[])).await;
        if let Ok(Ok(v)) = got
            && v.is_object()
            && let Ok(mut s) = self.settings.lock()
        {
            *s = settings_from(&v, now_ms());
            self.settings_known.store(true, Ordering::Relaxed);
        }
    }

    fn save_settings(&self, body: Value) {
        self.task("sb_settings", move |ctx| async move {
            let r = ctx.rest.patch("users/@me/settings", &body).await;
            // Refused: show what the instance has, not what was wanted.
            if r.is_err() {
                ctx.load_settings().await;
                ctx.emit_settings();
            }
            r.map(|_| ())
        });
    }

    /// The instance gave this session a new token (new password, two-factor on or off): use it
    /// from here on and, when the sign-in is remembered, save it in place of the old one.
    async fn new_token(&self, v: &Value, key: &str) {
        let Some(t) = v.get(key).and_then(Value::as_str).filter(|t| !t.is_empty()) else { return };
        self.rest.set_token(t.to_string());
        let Some(account) = self.vault.clone() else { return };
        let t = t.to_string();
        // What is kept on disk is sealed with the token.
        if let Some(old) = self.kept.lock().ok().and_then(|mut k| k.take()) {
            let (a, t) = (account.clone(), t.clone());
            let new = tokio::task::spawn_blocking(move || old.renew(&a, &t)).await.ok().flatten();
            if let Ok(mut k) = self.kept.lock() {
                *k = new;
            }
        }
        let saved = tokio::task::spawn_blocking(move || match crate::keychain::sb_load(&account) {
            Ok(Some(_)) => crate::keychain::sb_store(&account, &t),
            _ => Ok(()),
        });
        if let Ok(Err(m)) = saved.await {
            self.emit(Event::error("sb_keychain", m));
        }
    }

    async fn fetch_account(&self) {
        let (me, keys) = tokio::join!(self.rest.get("users/@me", &[]), self.rest.get("users/@me/mfa/webauthn/credentials", &[]));
        let (account, error) = match me {
            Ok(v) => (Some(account_from(&v, keys.ok().as_ref())), None),
            Err(e) => (None, Some(e.message)),
        };
        self.emit(Event::SbAccount { account, error });
    }

    pub(super) fn account(&self, cmd: Command) -> Next {
        const CODE: &str = "sb_account";
        match cmd {
            Command::SbSetStatus { status } => {
                if !matches!(status.as_str(), "online" | "idle" | "dnd" | "invisible") {
                    return Next::Continue;
                }
                if let Ok(mut s) = self.settings.lock() {
                    s.status = status.clone();
                }
                self.emit_settings();
                self.save_settings(json!({ "status": status }));
                return Next::Gateway(self.presence());
            }
            Command::SbSetCustomStatus { text, emoji, expires_at } => {
                let c = SbCustomStatus {
                    text: text.split_whitespace().collect::<Vec<_>>().join(" "),
                    emoji: emoji.map(|e| e.trim().to_string()).filter(|e| !e.is_empty()),
                    expires_at,
                };
                if chars(&c.text) > STATUS_MAX || c.emoji.as_deref().is_some_and(|e| chars(e) > 8) {
                    return self.reject("sb_settings", "A status can be at most 128 characters.");
                }
                let c = (!c.is_empty() && c.expires_at.is_none_or(|e| e > now_ms())).then_some(c);
                let mut body = Value::Null;
                if let Some(c) = &c {
                    let mut m = Map::new();
                    if !c.text.is_empty() {
                        m.insert("text".into(), json!(c.text));
                    }
                    if let Some(e) = &c.emoji {
                        m.insert("emoji_name".into(), json!(e));
                    }
                    if let Some(t) = c.expires_at {
                        m.insert("expires_at".into(), json!(t));
                    }
                    body = Value::Object(m);
                }
                if let Ok(mut s) = self.settings.lock() {
                    s.custom = c;
                }
                self.emit_settings();
                self.save_settings(json!({ "custom_status": body }));
                return Next::Gateway(self.presence());
            }
            Command::SbSetFolders { .. } if !self.settings_known.load(Ordering::Relaxed) => {
                // Saving now could replace folders we never saw. Ask for them, and show those.
                let ctx = self.clone();
                tokio::spawn(async move {
                    ctx.load_settings().await;
                    ctx.emit_settings();
                });
                return self.reject("sb_settings", "Your server order hasn't loaded yet. Try again in a moment.");
            }
            Command::SbSetFolders { folders } => {
                let v: Vec<Value> = folders
                    .iter()
                    .map(|f| json!({ "id": f.id, "name": f.name, "color": f.color, "guild_ids": f.guild_ids }))
                    .collect();
                // The same rules as for what the instance sends: known shapes, no server twice.
                let clean = folders_from(Some(&Value::Array(v)));
                if let Ok(mut s) = self.settings.lock() {
                    s.folders = clean.clone();
                }
                self.emit_settings();
                self.save_settings(json!({ "guild_folders": clean }));
            }
            Command::SbAccount => {
                let ctx = self.clone();
                tokio::spawn(async move { ctx.fetch_account().await });
            }
            Command::SbEditAccount { password, email, discriminator, new_password } => {
                let mut b = Map::new();
                if let Some(e) = email.map(|e| e.trim().to_string()) {
                    let ok = e.len() <= 254 && e.split_once('@').is_some_and(|(a, d)| !a.is_empty() && d.contains('.') && !d.starts_with('.') && !d.ends_with('.')) && !e.contains(char::is_whitespace);
                    if !ok {
                        return self.reject(CODE, "That doesn't look like an email address.");
                    }
                    b.insert("email".into(), json!(e));
                }
                if let Some(d) = discriminator {
                    if d.len() != 4 || !d.bytes().all(|b| b.is_ascii_digit()) || d == "0000" {
                        return self.reject(CODE, "A tag is four digits, from 0001 to 9999.");
                    }
                    b.insert("discriminator".into(), json!(d));
                }
                if let Some(n) = new_password {
                    if chars(&n.0) < 8 || n.0.len() > 72 {
                        return self.reject(CODE, "A new password needs 8 to 72 characters.");
                    }
                    b.insert("new_password".into(), json!(n.0));
                }
                if b.is_empty() {
                    return Next::Continue;
                }
                match password.filter(|p| !p.0.is_empty()) {
                    Some(p) => {
                        b.insert("password".into(), json!(p.0));
                    }
                    None => return self.reject(CODE, "Type your current password."),
                }
                self.task(CODE, move |ctx| async move {
                    let v = ctx.rest.patch("users/@me", &Value::Object(b)).await?;
                    ctx.new_token(&v, "newToken").await;
                    if let Some(user) = api::user_from(&v) {
                        ctx.emit(Event::SbUserUpdated { user });
                    }
                    ctx.emit(Event::SbDone { op: CODE });
                    ctx.fetch_account().await;
                    Ok(())
                });
            }
            Command::SbMfaSetup => {
                let Some(secret) = totp_secret() else { return self.reject(CODE, "Could not make a setup code.") };
                let label = self.rest.host.clone();
                let who = self.name.lock().ok().and_then(|n| n.clone()).unwrap_or_else(|| "account".into());
                let uri = format!("otpauth://totp/{0}:{1}?secret={secret}&issuer={0}", api::pct_segment(&label), api::pct_segment(&who));
                self.emit(Event::SbMfaSetup { secret: crate::ipc::Secret(secret), qr: qr(&uri).map(crate::ipc::Secret) });
            }
            Command::SbMfaEnable { password, secret, code } => {
                let code = code_of(&code);
                if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
                    return self.reject(CODE, "The code from your authenticator is six digits.");
                }
                self.task(CODE, move |ctx| async move {
                    let v = ctx.rest.post("users/@me/mfa/totp/enable", &json!({ "password": password.0, "secret": secret.0, "code": code })).await.map_err(plain)?;
                    ctx.new_token(&v, "token").await;
                    ctx.emit(Event::SbBackupCodes { codes: backup_codes(&v) });
                    ctx.emit(Event::SbDone { op: CODE });
                    ctx.fetch_account().await;
                    Ok(())
                });
            }
            Command::SbMfaDisable { code } => {
                let code = code_of(&code);
                if code.is_empty() || code.len() > 32 {
                    return self.reject(CODE, "Type the code from your authenticator, or a backup code.");
                }
                self.task(CODE, move |ctx| async move {
                    let v = ctx.rest.post("users/@me/mfa/totp/disable", &json!({ "code": code })).await.map_err(plain)?;
                    ctx.new_token(&v, "token").await;
                    ctx.emit(Event::SbDone { op: CODE });
                    ctx.fetch_account().await;
                    Ok(())
                });
            }
            Command::SbBackupCodes { password, regenerate } => {
                if password.0.is_empty() {
                    return self.reject(CODE, "Type your current password.");
                }
                self.task(CODE, move |ctx| async move {
                    let v = ctx.rest.post("users/@me/mfa/codes", &json!({ "password": password.0, "regenerate": regenerate })).await.map_err(plain)?;
                    ctx.emit(Event::SbBackupCodes { codes: backup_codes(&v) });
                    ctx.emit(Event::SbDone { op: CODE });
                    Ok(())
                });
            }
            Command::SbRemoveKey { id } => {
                if is_snowflake(&id) {
                    self.task(CODE, move |ctx| async move {
                        ctx.rest.delete(&format!("users/@me/mfa/webauthn/credentials/{id}")).await?;
                        ctx.fetch_account().await;
                        Ok(())
                    });
                }
            }
            Command::SbCloseAccount { password, delete, confirm } => {
                // Checked here too, so no slip in the UI can delete an account.
                let name = self.name.lock().ok().and_then(|n| n.clone());
                if name.is_none_or(|n| confirm.trim() != n) {
                    return self.reject(CODE, "Type your username exactly to confirm.");
                }
                if password.0.is_empty() {
                    return self.reject(CODE, "Type your current password.");
                }
                let path = if delete { "users/@me/delete" } else { "users/@me/disable" };
                self.task(CODE, move |ctx| async move {
                    ctx.rest.post(path, &json!({ "password": password.0 })).await.map_err(plain)?;
                    ctx.emit(Event::SbDone { op: "sb_account_closed" });
                    Ok(())
                });
            }
            _ => {}
        }
        Next::Continue
    }
}

/// Some answers carry the name of a text instead of the text.
fn plain(e: SbError) -> SbError {
    let m = if e.message.contains("INVALID_PASSWORD") || e.message == "Password does not match" {
        "That password isn't right."
    } else if e.message.contains("INVALID_TOTP_CODE") {
        "That code didn't work. Check your authenticator and try again."
    } else if e.message.contains("owns guilds") {
        "You still own a server. Delete it or hand it over first, then close your account."
    } else {
        return e;
    };
    SbError::new(e.code, m)
}

fn account_from(v: &Value, keys: Option<&Value>) -> SbAccount {
    let text = |k: &str| v.get(k).and_then(Value::as_str).filter(|t| !t.is_empty()).map(|t| api::clip(t, 254));
    let on = |k: &str| v.get(k).and_then(Value::as_bool).unwrap_or(false);
    SbAccount {
        username: text("username").unwrap_or_default(),
        discriminator: text("discriminator").filter(|d| d.len() == 4 && d != "0000"),
        email: text("email"),
        phone: text("phone"),
        verified: on("verified"),
        mfa: on("mfa_enabled"),
        keys: keys
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|k| {
                let id = k.get("id").and_then(Value::as_str).filter(|i| is_snowflake(i))?.to_string();
                Some(SbSecurityKey { id, name: k.get("name").and_then(Value::as_str).map(|n| api::clip(n, 64)).unwrap_or_else(|| "Security key".into()) })
            })
            .take(50)
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_keep_what_arkta_can_show() {
        let v = json!({
            "status": "dnd",
            "custom_status": {"text": "  brb ", "emoji_name": "☕", "expires_at": 2_000},
            "guild_folders": [
                {"guild_ids": ["7"], "id": null},
                {"guild_ids": ["8", 9, "7", "x"], "id": 5, "name": " Work ", "color": 255},
                {"guild_ids": []}, "junk"
            ]
        });
        let s = settings_from(&v, 1_000);
        assert_eq!(s.status, "dnd");
        assert_eq!(s.custom, Some(SbCustomStatus { text: "brb".into(), emoji: Some("☕".into()), expires_at: Some(2_000) }));
        assert_eq!(s.folders.len(), 2);
        assert_eq!(s.folders[1], SbFolder { id: Some(5), name: Some("Work".into()), color: Some(255), guild_ids: vec!["8".into(), "9".into()] });
        // Run out, and an account that never chose anything.
        assert_eq!(settings_from(&v, 3_000).custom, None);
        let none = settings_from(&json!({"status": "offline", "custom_status": null}), 0);
        assert_eq!((none.status.as_str(), none.custom, none.folders.len()), ("online", None, 0));
        // Dates, and a server's own emoji.
        let c = custom_from(Some(&json!({"text": "x", "emoji_id": "5", "emoji_name": "blob", "expires_at": "2099-01-01T00:00:00.000Z"})), 0).unwrap();
        assert!(c.emoji.is_none() && c.expires_at.unwrap() > 4_000_000_000_000);
    }

    #[test]
    fn authenticator_secrets_are_base32_and_differ() {
        let (a, b) = (totp_secret().unwrap(), totp_secret().unwrap());
        assert!(a.len() == 32 && a != b);
        assert!(a.bytes().all(|c| c.is_ascii_uppercase() || (b'2'..=b'7').contains(&c)));
        assert!(qr("otpauth://totp/a:b?secret=ABC").unwrap().starts_with("data:image/png;base64,"));
    }

    #[test]
    fn refusals_read_as_sentences() {
        let t = |m: &str| plain(SbError::new("sb_remote", m)).message;
        assert_eq!(t("auth:login.INVALID_PASSWORD"), "That password isn't right.");
        assert!(t("User owns guilds and cannot be deleted").starts_with("You still own a server"));
        assert_eq!(t("Something else"), "Something else");
    }
}
