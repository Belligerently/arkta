// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Spacebar commands added in 0.4.0: notification settings, your profile,
//! files, GIFs, polls, and running a guild (timeouts, bans, invites, emoji).
//! Request shapes follow spacebarchat/server's routes and its `schemas.json`.

use std::path::Path;

use serde_json::{Value, json};
use tokio::sync::Semaphore;

use super::actions::{MAX_UPLOAD, bad, chars};
use super::api::{self, SbError, is_snowflake};
use super::{Ctx, Next, SbCmd};
use crate::ipc::{Command, Event, SbFile, now_ms};

/// Longest private note kept (Discord's limit; Spacebar has none).
pub const MAX_NOTE: usize = 256;
/// Most files in one message (Spacebar's default `maxAttachments`).
pub const MAX_FILES: usize = 10;
/// Largest picture file read for a profile, server or emoji picture.
const MAX_PICTURE: u64 = 25 * 1024 * 1024;

/// Decoding a phone photo takes much memory: one at a time.
static DECODE: Semaphore = Semaphore::const_new(1);

/// The instance's `mute_config` for a mute of `minutes` (0: no end), or until `until`.
fn mute_config(minutes: u32, until: Option<u64>) -> Value {
    let now = now_ms();
    match until.filter(|u| *u > now && *u < api::NO_END_MS) {
        Some(end) => json!({ "end_time": end, "selected_time_window": (end - now) / 1000 }),
        None if minutes == 0 => json!({ "end_time": api::NO_END_MS, "selected_time_window": -1 }),
        None => {
            let secs = u64::from(minutes.min(60 * 24 * 365)) * 60;
            json!({ "end_time": now + secs * 1000, "selected_time_window": secs })
        }
    }
}

/// A multipart file name: no path, control characters or quotes. A spoiler is marked by
/// its name, as every client does.
fn file_name(p: &Path, spoiler: bool) -> String {
    let name: String = p
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control() && *c != '"' && *c != '/' && *c != '\\')
        .take(200)
        .collect();
    let name = if name.trim().is_empty() { "file".to_string() } else { name };
    if spoiler && !name.starts_with("SPOILER_") { format!("SPOILER_{name}") } else { name }
}

/// Read the picked files and post them with the message text, streamed from disk
/// (never whole files in memory).
pub(super) async fn upload(ctx: &Ctx, channel_id: &str, files: &[SbFile], body: &str, reply_to: Option<&str>) -> Result<Value, SbError> {
    let fail = |m: &str| bad("sb_send_failed", m);
    if files.is_empty() || files.len() > MAX_FILES {
        return Err(fail("Pick between 1 and 10 files."));
    }
    let unreadable = |name: &str| fail(&format!("Arkta couldn't read {name}."));
    let mut form = reqwest::multipart::Form::new();
    let mut parts = Vec::new();
    let mut listed = Vec::new();
    for (i, f) in files.iter().enumerate() {
        let p = Path::new(&f.path);
        let name = file_name(p, f.spoiler);
        if !p.is_absolute() {
            return Err(unreadable(&name));
        }
        let meta = tokio::fs::metadata(p).await.map_err(|_| unreadable(&name))?;
        if !meta.is_file() {
            return Err(fail("Pick files, not a folder."));
        }
        if meta.len() == 0 {
            return Err(fail(&format!("{name} is empty.")));
        }
        if meta.len() > MAX_UPLOAD {
            return Err(fail(&format!("{name} is too big. Arkta can send files up to 25 MB.")));
        }
        let data = api::file_body(p, meta.len()).await.map_err(|_| unreadable(&name))?;
        let part = reqwest::multipart::Part::stream_with_length(data, meta.len())
            .file_name(name.clone())
            .mime_str(api::content_type_for(&name))
            .map_err(|_| unreadable(&name))?;
        listed.push(json!({ "id": i.to_string(), "filename": name }));
        parts.push((format!("files[{i}]"), part));
    }
    let mut payload = json!({ "content": body, "tts": false, "attachments": listed });
    if let Some(r) = reply_to {
        payload["message_reference"] = json!({ "message_id": r, "channel_id": channel_id });
    }
    form = form.text("payload_json", payload.to_string());
    for (k, p) in parts {
        form = form.part(k, p);
    }
    ctx.rest.post_multipart(&format!("channels/{channel_id}/messages"), form).await
}

/// Read a picture the user picked and turn it into the data URI the instance takes.
async fn picture(path: &str, what: &str, code: &'static str) -> Result<String, SbError> {
    let p = Path::new(path);
    let unreadable = || bad(code, "Arkta couldn't read that picture.");
    let meta = tokio::fs::metadata(p).await.map_err(|_| unreadable())?;
    if !p.is_absolute() || !meta.is_file() || meta.len() == 0 {
        return Err(unreadable());
    }
    if meta.len() > MAX_PICTURE {
        return Err(bad(code, "That picture is too big (25 MB at most)."));
    }
    let _one = DECODE.acquire().await.map_err(|_| unreadable())?;
    let bytes = tokio::fs::read(p).await.map_err(|_| unreadable())?;
    let shape = match what {
        "banner" | "guild_banner" => crate::avatar::Shape::Banner,
        "emoji" => crate::avatar::Shape::Emoji,
        _ => crate::avatar::Shape::Square,
    };
    tokio::task::spawn_blocking(move || crate::avatar::picked_to_data_uri(&bytes, shape))
        .await
        .map_err(|_| unreadable())?
        .map_err(|m| SbError::new(code, m))
}

fn emoji_name(n: &str) -> Option<String> {
    let n: String = n.trim().trim_matches(':').to_string();
    ((2..=32).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')).then_some(n)
}

const EMOJI_NAME: &str = "An emoji's name needs 2 to 32 letters, digits or underscores.";

impl Ctx {
    fn send_done(&self, res: Result<Value, SbError>, client_id: Option<String>, channel_id: String) {
        match res {
            Ok(v) => match api::message_from(&v, self.me().as_deref()) {
                Some(message) => self.emit(Event::SbMessage { message, client_id }),
                None => self.send_failed("The instance didn't confirm the message.".into(), client_id, channel_id),
            },
            Err(e) => self.send_failed(e.message, client_id, channel_id),
        }
    }

    /// Change notification settings and tell the UI what the instance stored.
    fn notify_patch(&self, guild_id: String, body: Value) -> Next {
        self.task("sb_notify", move |ctx| async move {
            let v = ctx.rest.patch(&format!("users/@me/guilds/{guild_id}/settings"), &body).await?;
            let settings = api::notify_from(&v, Some(&guild_id), now_ms()).ok_or_else(|| bad("sb_notify", "The instance didn't confirm the change."))?;
            ctx.emit(Event::SbNotify { settings });
            Ok(())
        });
        Next::Continue
    }

    pub(super) fn manage(&self, cmd: Command) -> Next {
        match cmd {
            Command::SbNotifyGuild { guild_id, muted, minutes, level, suppress_everyone, suppress_roles, hide_muted } => {
                if !is_snowflake(&guild_id) || level.is_some_and(|l| l > 2) {
                    return Next::Continue;
                }
                let mut b = serde_json::Map::new();
                if let Some(m) = muted {
                    b.insert("muted".into(), json!(m));
                    b.insert("mute_config".into(), if m { mute_config(minutes, None) } else { Value::Null });
                }
                if let Some(l) = level {
                    b.insert("message_notifications".into(), json!(l));
                }
                for (k, v) in [("suppress_everyone", suppress_everyone), ("suppress_roles", suppress_roles), ("hide_muted_channels", hide_muted)] {
                    if let Some(v) = v {
                        b.insert(k.into(), json!(v));
                    }
                }
                if !b.is_empty() {
                    return self.notify_patch(guild_id, Value::Object(b));
                }
            }
            Command::SbNotifyChannel { guild_id, channel_id, muted, minutes, until, level } => {
                if !is_snowflake(&guild_id) || !is_snowflake(&channel_id) || level > 3 {
                    return Next::Continue;
                }
                // The schema wants all four fields, a mute_config included, even when not muted.
                let config = if muted { mute_config(minutes, until) } else { json!({ "end_time": 0, "selected_time_window": 0 }) };
                let one = json!({ "channel_id": channel_id.clone(), "muted": muted, "mute_config": config, "message_notifications": level });
                let mut over = serde_json::Map::new();
                over.insert(channel_id, one);
                return self.notify_patch(guild_id, json!({ "channel_overrides": over }));
            }
            Command::SbEditProfile { username, password, bio, pronouns, accent_color, remove_avatar, remove_banner } => {
                const CODE: &str = "sb_profile_edit";
                let mut account = serde_json::Map::new();
                if let Some(u) = username.map(|u| u.trim().to_string()) {
                    if chars(&u) < 2 || chars(&u) > 32 || u.chars().any(char::is_control) {
                        return self.reject(CODE, "A username needs 2 to 32 characters.");
                    }
                    let Some(p) = password.filter(|p| !p.0.is_empty()) else {
                        return self.reject(CODE, "Type your password to change your username.");
                    };
                    account.insert("username".into(), json!(u));
                    account.insert("password".into(), json!(p.0));
                }
                if remove_avatar {
                    account.insert("avatar".into(), Value::Null);
                }
                let mut profile = serde_json::Map::new();
                if let Some(b) = bio {
                    profile.insert("bio".into(), json!(b.trim_end()));
                }
                if let Some(p) = pronouns {
                    profile.insert("pronouns".into(), json!(p.trim()));
                }
                if let Some(c) = accent_color {
                    profile.insert("accent_color".into(), json!(c.min(0xFF_FFFF)));
                }
                if remove_banner {
                    profile.insert("banner".into(), Value::Null);
                }
                if account.is_empty() && profile.is_empty() {
                    return Next::Continue;
                }
                self.task(CODE, move |ctx| async move {
                    // The username first: it is the one that can be refused (wrong password, taken).
                    if !account.is_empty() {
                        let v = ctx.rest.patch("users/@me", &Value::Object(account)).await?;
                        if let Some(user) = api::user_from(&v) {
                            ctx.emit(Event::SbUserUpdated { user });
                        }
                    }
                    if !profile.is_empty() {
                        ctx.rest.patch("users/@me/profile", &Value::Object(profile)).await?;
                    }
                    ctx.profile_saved(CODE);
                    Ok(())
                });
            }
            Command::SbSetPicture { what, path, guild_id, name } => {
                let gid = guild_id.filter(|g| is_snowflake(g));
                match (what.as_str(), gid) {
                    ("avatar" | "banner", _) => self.task("sb_profile_edit", move |ctx| async move {
                        let data = picture(&path, &what, "sb_profile_edit").await?;
                        if what == "avatar" {
                            let v = ctx.rest.patch("users/@me", &json!({ "avatar": data })).await?;
                            if let Some(user) = api::user_from(&v) {
                                ctx.want_image("u", &user.id, user.avatar.as_deref());
                                ctx.emit(Event::SbUserUpdated { user });
                            }
                        } else {
                            ctx.rest.patch("users/@me/profile", &json!({ "banner": data })).await?;
                        }
                        ctx.profile_saved("sb_profile_edit");
                        Ok(())
                    }),
                    ("guild_icon" | "guild_banner", Some(gid)) => self.task("sb_guild", move |ctx| async move {
                        let data = picture(&path, &what, "sb_guild").await?;
                        let key = if what == "guild_icon" { "icon" } else { "banner" };
                        let v = ctx.rest.patch(&format!("guilds/{gid}"), &json!({ key: data })).await?;
                        if let Some(mut g) = api::guild_from(&v) {
                            ctx.want_image("g", &g.id, g.icon.as_deref());
                            ctx.want_image("gb", &g.id, g.banner.as_deref());
                            // The answer may leave these out; keep what the UI has.
                            g.channels = None;
                            if v.get("roles").is_none() {
                                g.roles = None;
                            }
                            ctx.emit(Event::SbGuild { guild: g });
                        }
                        ctx.emit(Event::SbDone { op: "sb_guild" });
                        Ok(())
                    }),
                    ("emoji", Some(gid)) => {
                        let Some(name) = name.as_deref().and_then(emoji_name) else { return self.reject("sb_emoji", EMOJI_NAME) };
                        self.task("sb_emoji", move |ctx| async move {
                            let image = picture(&path, "emoji", "sb_emoji").await?;
                            ctx.rest.post(&format!("guilds/{gid}/emojis"), &json!({ "name": name, "image": image })).await?;
                            ctx.fetch_emojis(gid).await
                        });
                    }
                    _ => {}
                }
            }
            Command::SbSetNick { guild_id, user_id, nick } => {
                let nick = nick.trim().to_string();
                if !is_snowflake(&guild_id) || !is_snowflake(&user_id) {
                    return Next::Continue;
                }
                if chars(&nick) > 32 {
                    return self.reject("sb_nick", "A nickname can be at most 32 characters.");
                }
                let who = if self.me().as_deref() == Some(user_id.as_str()) { "@me".to_string() } else { user_id };
                self.task("sb_nick", move |ctx| async move {
                    let v = ctx.rest.patch(&format!("guilds/{guild_id}/members/{who}"), &json!({ "nick": nick })).await?;
                    if let Some(member) = api::member_from(&v, Some(&guild_id)) {
                        ctx.emit(Event::SbMember { member, joined: false });
                    }
                    ctx.emit(Event::SbDone { op: "sb_nick" });
                    Ok(())
                });
            }
            Command::SbGetNote { user_id } => {
                if is_snowflake(&user_id) {
                    let ctx = self.clone();
                    tokio::spawn(async move {
                        // No note is a 404; any other failure just leaves the field empty too.
                        if let Ok(v) = ctx.rest.get(&format!("users/@me/notes/{user_id}"), &[]).await {
                            let note = v.get("note").and_then(Value::as_str).unwrap_or("").chars().take(MAX_NOTE).collect();
                            ctx.emit(Event::SbNote { user_id, note });
                        }
                    });
                }
            }
            Command::SbSetNote { user_id, note } => {
                let note = note.trim().to_string();
                if !is_snowflake(&user_id) {
                    return Next::Continue;
                }
                if chars(&note) > MAX_NOTE {
                    return self.reject("sb_note", "A note can be at most 256 characters.");
                }
                self.task("sb_note", move |ctx| async move {
                    ctx.rest.put(&format!("users/@me/notes/{user_id}"), &json!({ "note": note })).await?;
                    ctx.emit(Event::SbNote { user_id, note });
                    Ok(())
                });
            }
            Command::SbSendFiles { channel_id, files, body, client_id, reply_to } => {
                if !is_snowflake(&channel_id) || reply_to.as_deref().is_some_and(|r| !is_snowflake(r)) {
                    self.send_failed("Unknown channel.".into(), client_id, channel_id);
                    return Next::Continue;
                }
                let ctx = self.clone();
                tokio::spawn(async move {
                    let res = upload(&ctx, &channel_id, &files, body.trim_end(), reply_to.as_deref()).await;
                    ctx.send_done(res, client_id, channel_id);
                });
            }
            Command::SbFilePreview { key, path } => {
                if !key.strip_prefix("f:").is_some_and(|k| !k.is_empty() && k.len() <= 40 && k.bytes().all(|b| b.is_ascii_alphanumeric())) {
                    return Next::Continue;
                }
                let ctx = self.clone();
                tokio::spawn(async move {
                    let data = async {
                        let meta = tokio::fs::metadata(&path).await.ok()?;
                        if !meta.is_file() || meta.len() > MAX_PICTURE {
                            return None;
                        }
                        let _one = DECODE.acquire().await.ok()?;
                        let bytes = tokio::fs::read(&path).await.ok()?;
                        tokio::task::spawn_blocking(move || crate::avatar::picked_to_data_uri(&bytes, crate::avatar::Shape::Preview)).await.ok()?.ok()
                    }
                    .await;
                    ctx.emit(Event::SbAvatar { key, data });
                });
            }
            Command::SbDiscover { offset } => {
                let ctx = self.clone();
                tokio::spawn(async move {
                    const PAGE: usize = 24;
                    let q = vec![("offset", offset.to_string()), ("limit", PAGE.to_string())];
                    let ev = match ctx.rest.get("discoverable-guilds", &q).await {
                        Ok(v) => {
                            // What the instance sent, before anything unreadable is left out.
                            let more = v.get("guilds").and_then(Value::as_array).is_some_and(|a| a.len() >= PAGE);
                            let guilds = api::public_guilds(&v)
                                .into_iter()
                                .map(|(g, icon)| {
                                    ctx.want_image("g", &g.id, icon.as_deref());
                                    g
                                })
                                .collect();
                            Event::SbDiscover { offset, guilds, more, error: None }
                        }
                        Err(e) => {
                            let error = if e.code == "sb_not_found" { "This instance has no list of public servers.".to_string() } else { e.message };
                            Event::SbDiscover { offset, guilds: vec![], more: false, error: Some(error) }
                        }
                    };
                    ctx.emit(ev);
                });
            }
            Command::SbJoinGuild { guild_id } => {
                if !is_snowflake(&guild_id) {
                    return Next::Continue;
                }
                self.task("sb_join", move |ctx| async move {
                    ctx.rest
                        .put(&format!("guilds/{guild_id}/members/@me"), &json!({}))
                        .await
                        .map_err(|e| if e.code == "sb_not_found" { bad("sb_join", "That server can only be joined with an invite.") } else { e })?;
                    ctx.emit(Event::SbGuildJoined { guild_id });
                    Ok(())
                });
            }
            Command::SbGifs { query } => {
                let query: String = query.trim().chars().take(100).collect();
                let ctx = self.clone();
                tokio::spawn(async move {
                    let mut q = vec![("media_format", "gif".to_string()), ("locale", "en".to_string())];
                    let path = if query.is_empty() { "gifs/trending-gifs" } else { "gifs/search" };
                    if !query.is_empty() {
                        q.push(("q", query.clone()));
                    }
                    let (gifs, error) = match ctx.rest.get(path, &q).await {
                        Ok(v) => (api::gifs_from(&v), None),
                        Err(_) => (vec![], Some("This instance has no GIF search, or it isn't working right now.".to_string())),
                    };
                    ctx.emit(Event::SbGifs { query, gifs, error });
                });
            }
            Command::SbSendPoll { channel_id, question, answers, hours, multi, client_id } => {
                let question = question.trim().to_string();
                let answers: Vec<String> = answers.iter().map(|a| a.trim().to_string()).filter(|a| !a.is_empty()).collect();
                let problem = if !is_snowflake(&channel_id) {
                    Some("Unknown channel.")
                } else if question.is_empty() || chars(&question) > 300 {
                    Some("A poll's question needs 1 to 300 characters.")
                } else if !(2..=10).contains(&answers.len()) || answers.iter().any(|a| chars(a) > 55) {
                    Some("A poll needs 2 to 10 answers of at most 55 characters.")
                } else {
                    None
                };
                if let Some(m) = problem {
                    self.send_failed(m.into(), client_id, channel_id);
                    return Next::Continue;
                }
                let ctx = self.clone();
                tokio::spawn(async move {
                    let list: Vec<Value> = answers.iter().enumerate().map(|(i, a)| json!({ "answer_id": i + 1, "poll_media": { "text": a } })).collect();
                    let body = json!({
                        "content": "",
                        "tts": false,
                        "poll": {
                            "question": { "text": question },
                            "answers": list,
                            "duration": hours.clamp(1, 24 * 32),
                            "allow_multiselect": multi,
                            "layout_type": 1
                        }
                    });
                    let res = ctx.rest.post(&format!("channels/{channel_id}/messages"), &body).await;
                    ctx.send_done(res, client_id, channel_id);
                });
            }
            Command::SbReactors { channel_id, message_id, emoji } => {
                let n = chars(&emoji);
                if !is_snowflake(&channel_id) || !is_snowflake(&message_id) || n == 0 || n > 96 {
                    return Next::Continue;
                }
                let ctx = self.clone();
                tokio::spawn(async move {
                    let path = format!("channels/{channel_id}/messages/{message_id}/reactions/{}", api::pct_segment(&emoji));
                    let (users, error) = match ctx.rest.get(&path, &[("limit", "100".to_string())]).await {
                        Ok(v) => (v.as_array().map(|a| a.iter().take(100).filter_map(api::user_from).collect::<Vec<_>>()).unwrap_or_default(), None),
                        Err(e) => (vec![], Some(e.message)),
                    };
                    for u in &users {
                        ctx.want_image("u", &u.id, u.avatar.as_deref());
                    }
                    ctx.emit(Event::SbReactors { message_id, emoji, users, error });
                });
            }
            Command::SbTimeout { guild_id, user_id, minutes } => {
                if !is_snowflake(&guild_id) || !is_snowflake(&user_id) {
                    return Next::Continue;
                }
                self.task("sb_timeout", move |ctx| async move {
                    let until = (minutes > 0)
                        .then(|| now_ms() + u64::from(minutes.min(28 * 24 * 60)) * 60_000)
                        .and_then(|ms| chrono::DateTime::from_timestamp_millis(ms as i64))
                        .map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
                    let v = ctx.rest.patch(&format!("guilds/{guild_id}/members/{user_id}"), &json!({ "communication_disabled_until": until })).await?;
                    if let Some(member) = api::member_from(&v, Some(&guild_id)) {
                        ctx.emit(Event::SbMember { member, joined: false });
                    }
                    ctx.emit(Event::SbDone { op: "sb_timeout" });
                    Ok(())
                });
            }
            Command::SbBans { guild_id } => {
                if is_snowflake(&guild_id) {
                    let ctx = self.clone();
                    tokio::spawn(async move { ctx.fetch_bans(guild_id).await });
                }
            }
            Command::SbUnban { guild_id, user_id } => {
                if !is_snowflake(&guild_id) || !is_snowflake(&user_id) {
                    return Next::Continue;
                }
                self.task("sb_unban", move |ctx| async move {
                    ctx.rest.delete(&format!("guilds/{guild_id}/bans/{user_id}")).await?;
                    ctx.fetch_bans(guild_id).await;
                    Ok(())
                });
            }
            Command::SbInvites { guild_id } => {
                if is_snowflake(&guild_id) {
                    let ctx = self.clone();
                    tokio::spawn(async move { ctx.fetch_invites(guild_id).await });
                }
            }
            Command::SbDeleteInvite { guild_id, code } => {
                let Some(code) = api::invite_code(&code).filter(|_| is_snowflake(&guild_id)) else { return Next::Continue };
                self.task("sb_invites", move |ctx| async move {
                    ctx.rest.delete(&format!("invites/{code}")).await?;
                    ctx.fetch_invites(guild_id).await;
                    Ok(())
                });
            }
            Command::SbRenameEmoji { guild_id, emoji_id, name } => {
                if !is_snowflake(&guild_id) || !is_snowflake(&emoji_id) {
                    return Next::Continue;
                }
                let Some(name) = emoji_name(&name) else { return self.reject("sb_emoji", EMOJI_NAME) };
                self.task("sb_emoji", move |ctx| async move {
                    ctx.rest.patch(&format!("guilds/{guild_id}/emojis/{emoji_id}"), &json!({ "name": name })).await?;
                    ctx.fetch_emojis(guild_id).await
                });
            }
            Command::SbDeleteEmoji { guild_id, emoji_id } => {
                if !is_snowflake(&guild_id) || !is_snowflake(&emoji_id) {
                    return Next::Continue;
                }
                self.task("sb_emoji", move |ctx| async move {
                    ctx.rest.delete(&format!("guilds/{guild_id}/emojis/{emoji_id}")).await?;
                    ctx.fetch_emojis(guild_id).await
                });
            }
            Command::SbSessions => {
                let ctx = self.clone();
                tokio::spawn(async move { ctx.fetch_sessions().await });
            }
            Command::SbEndSession { id } => {
                if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Next::Continue;
                }
                self.task("sb_sessions", move |ctx| async move {
                    ctx.rest.post("auth/sessions/logout", &json!({ "session_id_hashes": [id] })).await?;
                    ctx.fetch_sessions().await;
                    Ok(())
                });
            }
            other => return self.account(other),
        }
        Next::Continue
    }

    /// Tell the UI the profile was saved, and send it fresh.
    fn profile_saved(&self, op: &'static str) {
        self.emit(Event::SbDone { op });
        if let Some(user_id) = self.me() {
            self.handle(SbCmd::Profile { user_id, guild_id: None });
        }
    }

    async fn fetch_emojis(&self, guild_id: String) -> Result<(), SbError> {
        let v = self.rest.get(&format!("guilds/{guild_id}/emojis"), &[]).await?;
        self.emit(Event::SbEmojis { guild_id, emojis: api::emojis_from(Some(&v)).unwrap_or_default() });
        self.emit(Event::SbDone { op: "sb_emoji" });
        Ok(())
    }

    async fn fetch_bans(&self, guild_id: String) {
        let (bans, error) = match self.rest.get(&format!("guilds/{guild_id}/bans"), &[]).await {
            Ok(v) => (api::bans_from(&v), None),
            Err(e) => (vec![], Some(e.message)),
        };
        for b in bans.iter().take(100) {
            self.want_image("u", &b.user.id, b.user.avatar.as_deref());
        }
        self.emit(Event::SbBans { guild_id, bans, error });
    }

    async fn fetch_invites(&self, guild_id: String) {
        let (invites, error) = match self.rest.get(&format!("guilds/{guild_id}/invites"), &[]).await {
            Ok(v) => (api::invites_from(&v), None),
            Err(e) => (vec![], Some(e.message)),
        };
        self.emit(Event::SbInvites { guild_id, invites, error });
    }

    async fn fetch_sessions(&self) {
        let here = self.session.lock().ok().and_then(|s| s.clone());
        let (sessions, error) = match self.rest.get("auth/sessions", &[]).await {
            Ok(v) => (api::sessions_from(&v, here.as_deref()), None),
            Err(e) => (vec![], Some(e.message)),
        };
        self.emit(Event::SbSessions { sessions, error });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mutes_have_an_end_the_instance_accepts() {
        let forever = mute_config(0, None);
        assert_eq!(forever, json!({ "end_time": api::NO_END_MS, "selected_time_window": -1 }));
        let hour = mute_config(60, None);
        assert_eq!(hour["selected_time_window"], 3600);
        assert!(hour["end_time"].as_u64().unwrap() > now_ms() + 3_500_000);
        // Changing the level of a channel keeps its running mute.
        let end = now_ms() + 90_000;
        assert_eq!(mute_config(0, Some(end))["end_time"], end);
        // A mute that already ended isn't revived with its old end.
        assert_eq!(mute_config(0, Some(5))["selected_time_window"], -1);
    }

    #[test]
    fn spoilers_are_marked_once_and_names_cleaned() {
        assert_eq!(file_name(Path::new("/a/cat.png"), true), "SPOILER_cat.png");
        assert_eq!(file_name(Path::new("/a/SPOILER_cat.png"), true), "SPOILER_cat.png");
        assert_eq!(file_name(Path::new("/a/ca\"t\n.png"), false), "cat.png");
    }

    #[test]
    fn emoji_names() {
        assert_eq!(emoji_name(" :blob_cat: ").as_deref(), Some("blob_cat"));
        for n in ["a", "", "no spaces", "naïve", "dash-ed"] {
            assert_eq!(emoji_name(n), None, "{n}");
        }
    }
}
