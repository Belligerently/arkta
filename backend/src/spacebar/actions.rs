// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! UI commands beyond reading and sending: files, edits, reactions, typing,
//! friends, invites, guild/channel/role management, threads, polls, status.
//! Request shapes follow spacebarchat/server's routes.

use std::future::Future;

use serde_json::{Value, json};

use super::api::{self, SbError, is_snowflake};
use super::{Ctx, Next};
use crate::ipc::{Command, Event};

/// Largest file Arkta uploads.
pub const MAX_UPLOAD: u64 = 25 * 1024 * 1024;

pub(super) fn bad(code: &'static str, m: &str) -> SbError {
    SbError::new(code, m)
}

pub(super) fn chars(t: &str) -> usize {
    t.chars().count()
}

impl Ctx {
    /// Run `f` in the background; report a failure with `code`.
    pub(super) fn task<F, Fut>(&self, code: &'static str, f: F)
    where
        F: FnOnce(Ctx) -> Fut + Send + 'static,
        Fut: Future<Output = Result<(), SbError>> + Send + 'static,
    {
        let ctx = self.clone();
        tokio::spawn(async move {
            if let Err(e) = f(ctx.clone()).await {
                ctx.fail(code, e, None);
            }
        });
    }

    /// Report bad input right away.
    pub(super) fn reject(&self, code: &'static str, m: &str) -> Next {
        self.fail(code, bad(code, m), None);
        Next::Continue
    }

    pub(super) fn send_failed(&self, message: String, client_id: Option<String>, channel_id: String) {
        self.emit(Event::Error { code: "sb_send_failed", message, client_id, room: Some(channel_id), condition: None });
    }

    pub(crate) fn ui(&self, cmd: Command) -> Next {
        match cmd {
            Command::SbVoiceJoin { guild_id, channel_id, muted, deafened, input, output, volumes } => {
                self.voice_volumes(volumes);
                self.voice_use(input, output);
                return self.voice_join(guild_id, channel_id, muted, deafened);
            }
            Command::SbVoiceUse { input, output } => self.voice_use(input, output),
            Command::SbVoiceVolume { user_id, percent } => self.voice_volume(user_id, percent),
            Command::SbVoiceLeave => return self.voice_leave(),
            Command::SbVoiceMute { muted, deafened } => return self.voice_mute(muted, deafened),
            Command::SbEdit { channel_id, message_id, body } => {
                if !is_snowflake(&channel_id) || !is_snowflake(&message_id) {
                    return Next::Continue;
                }
                let body = body.trim_end().to_string();
                if body.trim().is_empty() {
                    return self.reject("sb_edit", "A message can't be empty. Delete it instead.");
                }
                self.task("sb_edit", move |ctx| async move {
                    let v = ctx.rest.patch(&format!("channels/{channel_id}/messages/{message_id}"), &json!({ "content": body })).await?;
                    if let Some(message) = api::message_from(&v, ctx.me().as_deref()) {
                        ctx.emit(Event::SbMessageUpdated { message });
                    }
                    Ok(())
                });
            }
            Command::SbAck { channel_id, message_id } => {
                if !is_snowflake(&channel_id) || !is_snowflake(&message_id) {
                    return Next::Continue;
                }
                // Quiet: a missed read receipt only means the other devices stay unread.
                let ctx = self.clone();
                tokio::spawn(async move {
                    let _ = ctx.rest.post(&format!("channels/{channel_id}/messages/{message_id}/ack"), &json!({})).await;
                });
            }
            Command::SbAckBulk { read_states } => {
                let entries: Vec<_> = read_states
                    .into_iter()
                    .filter(|e| is_snowflake(&e.channel_id) && is_snowflake(&e.message_id))
                    .take(500)
                    .collect();
                if entries.is_empty() {
                    return Next::Continue;
                }
                self.task("sb_ack", move |ctx| async move {
                    for chunk in entries.chunks(100) {
                        let body: Vec<_> = chunk.iter().map(|e| json!({ "channel_id": e.channel_id, "message_id": e.message_id, "read_state_type": 0 })).collect();
                        ctx.rest.post("read-states/ack-bulk", &json!({ "read_states": body })).await?;
                    }
                    for e in entries {
                        ctx.emit(Event::SbAck { channel_id: e.channel_id, message_id: e.message_id });
                    }
                    Ok(())
                });
            }
            Command::SbMentions { before } => {
                if before.as_deref().is_some_and(|b| !is_snowflake(b)) {
                    return Next::Continue;
                }
                let ctx = self.clone();
                tokio::spawn(async move {
                    let mut q = vec![("limit", "25".to_string())];
                    if let Some(b) = &before {
                        q.push(("before", b.clone()));
                    }
                    let (messages, error) = match ctx.rest.get("users/@me/mentions", &q).await {
                        Ok(v) => (api::mention_list(&v, ctx.me().as_deref()), None),
                        Err(e) => (vec![], Some(e.message)),
                    };
                    for m in &messages {
                        ctx.want_image("u", &m.author.id, m.author.avatar.as_deref());
                    }
                    ctx.emit(Event::SbMentions { before, messages, error });
                });
            }
            Command::SbPins { channel_id } => {
                if !is_snowflake(&channel_id) {
                    return Next::Continue;
                }
                self.task("sb_pins", move |ctx| async move {
                    let v = ctx.rest.get(&format!("channels/{channel_id}/pins"), &[]).await?;
                    let me = ctx.me();
                    let messages: Vec<_> = v.as_array().map(|a| a.iter().take(250).filter_map(|m| api::message_from(m, me.as_deref())).collect()).unwrap_or_default();
                    for m in &messages {
                        ctx.want_image("u", &m.author.id, m.author.avatar.as_deref());
                    }
                    ctx.emit(Event::SbPins { channel_id, messages });
                    Ok(())
                });
            }
            Command::SbPin { channel_id, message_id, pin } => {
                if !is_snowflake(&channel_id) || !is_snowflake(&message_id) {
                    return Next::Continue;
                }
                self.task("sb_pin", move |ctx| async move {
                    let path = format!("channels/{channel_id}/pins/{message_id}");
                    if pin {
                        ctx.rest.put(&path, &json!({})).await?;
                    } else {
                        ctx.rest.delete(&path).await?;
                    }
                    // The gateway's MESSAGE_UPDATE / CHANNEL_PINS_UPDATE update the UI.
                    ctx.emit(Event::SbPinsChanged { channel_id });
                    Ok(())
                });
            }
            Command::SbKick { guild_id, user_id } => {
                if !is_snowflake(&guild_id) || !is_snowflake(&user_id) {
                    return Next::Continue;
                }
                self.task("sb_kick", move |ctx| async move {
                    ctx.rest.delete(&format!("guilds/{guild_id}/members/{user_id}")).await?;
                    ctx.emit(Event::SbMemberRemoved { guild_id, user_id, left: false });
                    Ok(())
                });
            }
            Command::SbBan { guild_id, user_id, delete_days } => {
                if !is_snowflake(&guild_id) || !is_snowflake(&user_id) {
                    return Next::Continue;
                }
                let days = delete_days.min(7);
                self.task("sb_ban", move |ctx| async move {
                    ctx.rest.put(&format!("guilds/{guild_id}/bans/{user_id}"), &json!({ "delete_message_days": days })).await?;
                    ctx.emit(Event::SbMemberRemoved { guild_id, user_id, left: false });
                    Ok(())
                });
            }
            Command::SbSearch { guild_id, query, channel_id, offset, author_id, mentions, after, before, oldest } => {
                let query = query.trim().to_string();
                let bad_id = |x: &Option<String>| x.as_deref().is_some_and(|c| !is_snowflake(c));
                let filtered = author_id.is_some() || mentions.is_some() || after.is_some() || before.is_some();
                if !is_snowflake(&guild_id) || query.is_empty() && !filtered || chars(&query) > 200 || bad_id(&channel_id) || bad_id(&author_id) || bad_id(&mentions) {
                    return Next::Continue;
                }
                let offset = offset.min(5000);
                let ctx = self.clone();
                tokio::spawn(async move {
                    let mut q = vec![("limit", "25".to_string()), ("offset", offset.to_string())];
                    if !query.is_empty() {
                        q.push(("content", query.clone()));
                    }
                    let times = [("min_id", after), ("max_id", before)].map(|(k, t)| (k, t.map(api::snowflake_at)));
                    for (k, v) in [("channel_id", channel_id), ("author_id", author_id), ("mentions", mentions)].into_iter().chain(times) {
                        if let Some(v) = v {
                            q.push((k, v));
                        }
                    }
                    if oldest {
                        q.push(("sort_order", "asc".into()));
                    }
                    let path = format!("guilds/{guild_id}/messages/search");
                    let (total, messages, error) = match ctx.rest.get(&path, &q).await {
                        Ok(v) => {
                            let (total, messages) = api::search_hits(&v, ctx.me().as_deref());
                            (total, messages, None)
                        }
                        Err(e) => (0, vec![], Some(e.message)),
                    };
                    for m in &messages {
                        ctx.want_image("u", &m.author.id, m.author.avatar.as_deref());
                    }
                    ctx.emit(Event::SbSearch { guild_id, query, offset, total, messages, error });
                });
            }
            Command::SbDeleteGuild { guild_id } => {
                if !is_snowflake(&guild_id) {
                    return Next::Continue;
                }
                self.task("sb_guild", move |ctx| async move {
                    ctx.rest.post(&format!("guilds/{guild_id}/delete"), &json!({})).await?;
                    ctx.emit(Event::SbGuildRemoved { guild_id });
                    Ok(())
                });
            }
            Command::SbArchiveThread { channel_id, archived } => {
                if !is_snowflake(&channel_id) {
                    return Next::Continue;
                }
                self.task("sb_channel", move |ctx| async move {
                    let v = ctx.rest.patch(&format!("channels/{channel_id}"), &json!({ "archived": archived })).await?;
                    if let Some(channel) = api::channel_from(&v, None) {
                        ctx.emit(Event::SbChannel { channel });
                    }
                    Ok(())
                });
            }
            Command::SbSetOverwrite { channel_id, id, kind, allow, deny } => {
                if !is_snowflake(&channel_id) || !is_snowflake(&id) || kind > 1 || !api::is_bits(&allow) || !api::is_bits(&deny) {
                    return Next::Continue;
                }
                self.task("sb_channel", move |ctx| async move {
                    // The instance answers 204 and sends CHANNEL_UPDATE over the gateway.
                    ctx.rest.put(&format!("channels/{channel_id}/permissions/{id}"), &json!({ "type": kind, "allow": allow, "deny": deny })).await?;
                    Ok(())
                });
            }
            Command::SbDeleteOverwrite { channel_id, id } => {
                if !is_snowflake(&channel_id) || !is_snowflake(&id) {
                    return Next::Continue;
                }
                self.task("sb_channel", move |ctx| async move {
                    ctx.rest.delete(&format!("channels/{channel_id}/permissions/{id}")).await?;
                    Ok(())
                });
            }
            Command::SbDelete { channel_id, message_id } => {
                if !is_snowflake(&channel_id) || !is_snowflake(&message_id) {
                    return Next::Continue;
                }
                self.task("sb_delete", move |ctx| async move {
                    ctx.rest.delete(&format!("channels/{channel_id}/messages/{message_id}")).await?;
                    ctx.emit(Event::SbMessageDeleted { channel_id, id: message_id });
                    Ok(())
                });
            }
            Command::SbReact { channel_id, message_id, emoji, add } => {
                if !is_snowflake(&channel_id) || !is_snowflake(&message_id) {
                    return Next::Continue;
                }
                let n = chars(&emoji);
                if n == 0 || n > 64 || emoji.chars().any(char::is_control) {
                    return self.reject("sb_react", "That isn't an emoji Arkta can send.");
                }
                self.task("sb_react", move |ctx| async move {
                    let path = format!("channels/{channel_id}/messages/{message_id}/reactions/{}/@me", api::pct_segment(&emoji));
                    if add {
                        ctx.rest.put(&path, &json!({})).await?;
                    } else {
                        ctx.rest.delete(&path).await?;
                    }
                    Ok(())
                });
            }
            Command::SbTyping { channel_id } => {
                if is_snowflake(&channel_id) {
                    let ctx = self.clone();
                    tokio::spawn(async move {
                        let _ = ctx.rest.post(&format!("channels/{channel_id}/typing"), &json!({})).await;
                    });
                }
            }
            Command::SbMedia { key, url, alt } => self.want_media(key, url, alt),
            Command::SbFriendRequest { username, discriminator } => {
                let username = username.trim().to_string();
                let discriminator = discriminator.trim().trim_start_matches('#').to_string();
                if username.is_empty() || chars(&username) > 64 || username.chars().any(char::is_control) {
                    return self.reject("sb_friend", "Enter their username.");
                }
                if discriminator.is_empty() || discriminator.len() > 4 || !discriminator.bytes().all(|b| b.is_ascii_digit()) {
                    return self.reject("sb_friend", "Spacebar needs the four digits after the # too, like name#1234.");
                }
                self.task("sb_friend", move |ctx| async move {
                    ctx.rest
                        .post("users/@me/relationships", &json!({ "username": username, "discriminator": discriminator }))
                        .await
                        .map_err(|e| if e.code == "sb_not_found" { bad("sb_friend", "No one on this instance has that name and number.") } else { e })?;
                    Ok(())
                });
            }
            Command::SbSetRelationship { user_id, kind } => {
                let t = match kind.as_str() {
                    "friend" => 1,
                    "block" => 2,
                    _ => return Next::Continue,
                };
                if !is_snowflake(&user_id) {
                    return Next::Continue;
                }
                self.task("sb_friend", move |ctx| async move {
                    ctx.rest.put(&format!("users/@me/relationships/{user_id}"), &json!({ "type": t })).await?;
                    Ok(())
                });
            }
            Command::SbRemoveRelationship { user_id } => {
                if !is_snowflake(&user_id) {
                    return Next::Continue;
                }
                self.task("sb_friend", move |ctx| async move {
                    ctx.rest.delete(&format!("users/@me/relationships/{user_id}")).await?;
                    Ok(())
                });
            }
            Command::SbJoinInvite { code } => {
                let Some(code) = api::invite_code(&code) else {
                    return self.reject("sb_join", "That doesn't look like an invite code.");
                };
                self.task("sb_join", move |ctx| async move {
                    let v = ctx
                        .rest
                        .post(&format!("invites/{code}"), &json!({}))
                        .await
                        .map_err(|e| if e.code == "sb_not_found" { bad("sb_join", "That invite doesn't exist or has expired.") } else { e })?;
                    let gid = v
                        .get("guild_id")
                        .and_then(Value::as_str)
                        .or_else(|| v.get("guild").and_then(|g| g.get("id")).and_then(Value::as_str))
                        .filter(|g| is_snowflake(g))
                        .ok_or_else(|| bad("sb_join", "The instance didn't say which server you joined."))?;
                    ctx.emit(Event::SbGuildJoined { guild_id: gid.to_string() });
                    Ok(())
                });
            }
            Command::SbCreateGuild { name } => {
                let name = name.trim().to_string();
                if name.is_empty() || chars(&name) > 100 {
                    return self.reject("sb_guild", "A server name needs 1 to 100 characters.");
                }
                self.task("sb_guild", move |ctx| async move {
                    let v = ctx.rest.post("guilds", &json!({ "name": name })).await?;
                    let g = api::guild_from(&v).ok_or_else(|| bad("sb_guild", "The instance didn't create the server."))?;
                    let id = g.id.clone();
                    ctx.want_image("g", &g.id, g.icon.as_deref());
                    if g.channels.is_none() {
                        super::gateway::fetch_channels(&ctx, g.clone());
                    }
                    ctx.emit(Event::SbGuild { guild: g });
                    ctx.emit(Event::SbGuildJoined { guild_id: id });
                    Ok(())
                });
            }
            Command::SbCreateChannel { guild_id, name, kind, parent_id } => {
                if !is_snowflake(&guild_id) || parent_id.as_deref().is_some_and(|p| !is_snowflake(p)) || !matches!(kind, 0 | 2 | 4 | 5) {
                    return Next::Continue;
                }
                let name = name.trim().to_string();
                if name.is_empty() || chars(&name) > 100 {
                    return self.reject("sb_channel", "A channel name needs 1 to 100 characters.");
                }
                self.task("sb_channel", move |ctx| async move {
                    let mut body = json!({ "name": name, "type": kind });
                    if let Some(p) = parent_id.filter(|_| kind != 4) {
                        body["parent_id"] = json!(p);
                    }
                    let v = ctx.rest.post(&format!("guilds/{guild_id}/channels"), &body).await?;
                    if let Some(channel) = api::channel_from(&v, Some(&guild_id)) {
                        ctx.emit(Event::SbChannel { channel });
                    }
                    Ok(())
                });
            }
            Command::SbUpdateChannel { channel_id, name, topic, slowmode, nsfw } => {
                if !is_snowflake(&channel_id) {
                    return Next::Continue;
                }
                let mut body = serde_json::Map::new();
                if let Some(n) = name.map(|n| n.trim().to_string()) {
                    if n.is_empty() || chars(&n) > 100 {
                        return self.reject("sb_channel", "A channel name needs 1 to 100 characters.");
                    }
                    body.insert("name".into(), json!(n));
                }
                if let Some(t) = topic {
                    if chars(&t) > 1024 {
                        return self.reject("sb_channel", "A topic can be at most 1024 characters.");
                    }
                    body.insert("topic".into(), json!(t.trim()));
                }
                if let Some(s) = slowmode {
                    body.insert("rate_limit_per_user".into(), json!(s.min(21_600)));
                }
                if let Some(n) = nsfw {
                    body.insert("nsfw".into(), json!(n));
                }
                if body.is_empty() {
                    return Next::Continue;
                }
                self.task("sb_channel", move |ctx| async move {
                    let v = ctx.rest.patch(&format!("channels/{channel_id}"), &Value::Object(body)).await?;
                    if let Some(channel) = api::channel_from(&v, None) {
                        ctx.emit(Event::SbChannel { channel });
                    }
                    Ok(())
                });
            }
            Command::SbDeleteChannel { channel_id } => {
                if !is_snowflake(&channel_id) {
                    return Next::Continue;
                }
                self.task("sb_channel", move |ctx| async move {
                    let v = ctx.rest.delete(&format!("channels/{channel_id}")).await?;
                    let guild_id = v.get("guild_id").and_then(Value::as_str).map(str::to_string);
                    ctx.emit(Event::SbChannelRemoved { channel_id, guild_id });
                    Ok(())
                });
            }
            Command::SbCreateRole { guild_id, name } => {
                if !is_snowflake(&guild_id) {
                    return Next::Continue;
                }
                let name = name.trim().to_string();
                if name.is_empty() || chars(&name) > 100 {
                    return self.reject("sb_role", "A role name needs 1 to 100 characters.");
                }
                self.task("sb_role", move |ctx| async move {
                    let body = json!({ "name": name, "color": 0, "hoist": false, "mentionable": false });
                    let v = ctx.rest.post(&format!("guilds/{guild_id}/roles"), &body).await?;
                    if let Some(role) = api::role_from(&v) {
                        ctx.emit(Event::SbRole { guild_id, role });
                    }
                    Ok(())
                });
            }
            Command::SbRoleCounts { guild_id } => {
                if !is_snowflake(&guild_id) {
                    return Next::Continue;
                }
                let ctx = self.clone();
                tokio::spawn(async move {
                    // Not every instance has this; without it the counts are left out.
                    if let Ok(v) = ctx.rest.get(&format!("guilds/{guild_id}/roles/member-counts"), &[]).await {
                        let counts = api::role_counts_from(&v);
                        // Everyone has the @everyone role, whose id is the server's.
                        if let Some(total) = counts.get(&guild_id).copied() {
                            ctx.emit(Event::SbRoleCounts { guild_id, total, counts });
                        }
                    }
                });
            }
            Command::SbUpdateRole { guild_id, role_id, name, colors, hoist, permissions } => {
                if !is_snowflake(&guild_id) || !is_snowflake(&role_id) {
                    return Next::Continue;
                }
                let mut body = serde_json::Map::new();
                if let Some(n) = name.map(|n| n.trim().to_string()) {
                    if n.is_empty() || chars(&n) > 100 {
                        return self.reject("sb_role", "A role name needs 1 to 100 characters.");
                    }
                    body.insert("name".into(), json!(n));
                }
                if let Some(c) = colors {
                    if !(1..=3).contains(&c.len()) || c.iter().any(|c| *c > 0xFF_FFFF) {
                        return self.reject("sb_role", "That isn't a colour.");
                    }
                    // Both: the instance keeps them apart, and other clients read either.
                    body.insert("color".into(), json!(c[0]));
                    body.insert("colors".into(), json!({ "primary_color": c[0], "secondary_color": c.get(1), "tertiary_color": c.get(2) }));
                }
                if let Some(h) = hoist {
                    body.insert("hoist".into(), json!(h));
                }
                if let Some(p) = permissions {
                    if p.is_empty() || p.len() > 20 || !p.bytes().all(|b| b.is_ascii_digit()) {
                        return self.reject("sb_role", "Those permissions aren't valid.");
                    }
                    body.insert("permissions".into(), json!(p));
                }
                if body.is_empty() {
                    return Next::Continue;
                }
                self.task("sb_role", move |ctx| async move {
                    let v = ctx.rest.patch(&format!("guilds/{guild_id}/roles/{role_id}"), &Value::Object(body)).await?;
                    if let Some(role) = api::role_from(&v) {
                        ctx.emit(Event::SbRole { guild_id, role });
                    }
                    Ok(())
                });
            }
            Command::SbDeleteRole { guild_id, role_id } => {
                if !is_snowflake(&guild_id) || !is_snowflake(&role_id) || guild_id == role_id {
                    return Next::Continue;
                }
                self.task("sb_role", move |ctx| async move {
                    ctx.rest.delete(&format!("guilds/{guild_id}/roles/{role_id}")).await?;
                    ctx.emit(Event::SbRoleRemoved { guild_id, role_id });
                    Ok(())
                });
            }
            Command::SbMemberRole { guild_id, user_id, role_id, add } => {
                if !is_snowflake(&guild_id) || !is_snowflake(&user_id) || !is_snowflake(&role_id) || guild_id == role_id {
                    return Next::Continue;
                }
                self.task("sb_role", move |ctx| async move {
                    let path = format!("guilds/{guild_id}/members/{user_id}/roles/{role_id}");
                    if add {
                        ctx.rest.put(&path, &json!({})).await?;
                    } else {
                        ctx.rest.delete(&path).await?;
                    }
                    Ok(())
                });
            }
            Command::SbCreateThread { channel_id, message_id, name } => {
                if !is_snowflake(&channel_id) || !is_snowflake(&message_id) {
                    return Next::Continue;
                }
                let name = name.trim().to_string();
                if name.is_empty() || chars(&name) > 100 {
                    return self.reject("sb_thread", "A thread name needs 1 to 100 characters.");
                }
                self.task("sb_thread", move |ctx| async move {
                    let body = json!({ "name": name, "auto_archive_duration": 4320 });
                    let v = ctx.rest.post(&format!("channels/{channel_id}/messages/{message_id}/threads"), &body).await?;
                    let channel = api::channel_from(&v, None).ok_or_else(|| bad("sb_thread", "The instance didn't start the thread."))?;
                    let id = channel.id.clone();
                    ctx.emit(Event::SbChannel { channel });
                    ctx.emit(Event::SbThreadOpened { channel_id: id });
                    Ok(())
                });
            }
            Command::SbVote { channel_id, message_id, answer_ids } => {
                if !is_snowflake(&channel_id)
                    || !is_snowflake(&message_id)
                    || answer_ids.len() > 10
                    || answer_ids.iter().any(|a| a.is_empty() || a.len() > 20 || !a.bytes().all(|b| b.is_ascii_digit()))
                {
                    return Next::Continue;
                }
                self.task("sb_poll", move |ctx| async move {
                    ctx.rest
                        .put(&format!("channels/{channel_id}/polls/{message_id}/answers/@me"), &json!({ "answer_ids": answer_ids }))
                        .await?;
                    Ok(())
                });
            }
            Command::SbGroupDm { user_ids } => {
                if user_ids.is_empty() || user_ids.len() > 9 || user_ids.iter().any(|u| !is_snowflake(u)) {
                    return Next::Continue;
                }
                self.task("sb_dm", move |ctx| async move {
                    let v = ctx.rest.post("users/@me/channels", &json!({ "recipients": user_ids })).await?;
                    let channel = api::channel_from(&v, None).ok_or_else(|| bad("sb_dm", "The instance didn't open the conversation."))?;
                    for r in &channel.recipients {
                        ctx.want_image("u", &r.id, r.avatar.as_deref());
                    }
                    ctx.emit(Event::SbDmOpened { channel });
                    Ok(())
                });
            }
            other => return self.manage(other),
        }
        Next::Continue
    }

    /// Fetch a message image from the instance once per key (`m:…`).
    fn want_media(&self, key: String, url: String, alt: Option<String>) {
        // A channel's icon: key `ci:<channel id>`, url `chicon:<hash>`.
        if let Some(id) = key.strip_prefix("ci:") {
            if let Some(hash) = url.strip_prefix("chicon:").filter(|_| is_snowflake(id)) {
                self.want_image("ci", id, Some(hash));
            }
            return;
        }
        // Custom emoji: the UI asks with key `e:<id>` and url `emoji:<id>`, and
        // the address is built here from the instance's CDN.
        let url = match (key.strip_prefix("e:"), url.strip_prefix("emoji:")) {
            (Some(k), Some(id)) if k == id && is_snowflake(id) => match self.rest.emoji_url(id) {
                Some(u) => u,
                None => return,
            },
            (Some(_), _) | (_, Some(_)) => return,
            _ => url,
        };
        // Stickers the same way: key `st:<id>`, url `sticker:<id>`.
        let url = match (key.strip_prefix("st:"), url.strip_prefix("sticker:")) {
            (Some(k), Some(id)) if k == id => match self.rest.sticker_url(id) {
                Some(u) => u,
                None => return,
            },
            (Some(_), _) | (_, Some(_)) => return,
            _ => url,
        };
        let key_ok = key.len() <= 162
            && (key.strip_prefix("e:").is_some_and(is_snowflake) || key.strip_prefix("st:").is_some_and(is_snowflake))
            || key.len() <= 162
            && key.strip_prefix("m:").is_some_and(|k| {
                !k.is_empty() && k.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b':' | b'_' | b'.' | b'-'))
            });
        if !key_ok {
            return;
        }
        let tries: Vec<String> = std::iter::once(url).chain(alt).filter(|u| self.rest.media_allowed(u)).collect();
        if tries.is_empty() {
            self.emit(Event::SbAvatar { key, data: None });
            return;
        }
        {
            let Ok(mut sent) = self.sent.lock() else { return };
            if sent.contains_key(&key) {
                return;
            }
            sent.insert(key.clone(), String::new());
        }
        let ctx = self.clone();
        tokio::spawn(async move {
            let mut data = None;
            for url in tries {
                // The address without its query: some instances sign it anew each time.
                let what = format!("{key} {}", url.split('?').next().unwrap_or_default());
                data = ctx
                    .picture(what, async {
                        let _permit = ctx.fetches.acquire().await.ok()?;
                        let bytes = ctx.rest.media(&url, crate::avatar::MAX_MEDIA_BYTES).await?;
                        tokio::task::spawn_blocking(move || crate::avatar::media_to_data_uri(&bytes)).await.ok()?.ok()
                    })
                    .await;
                if data.is_some() {
                    break;
                }
            }
            // Only one fetch per key at a time; once answered, the UI may drop the
            // image to save memory and ask for it again later.
            if let Ok(mut sent) = ctx.sent.lock() {
                sent.remove(&key);
            }
            ctx.emit(Event::SbAvatar { key, data });
        });
    }
}
