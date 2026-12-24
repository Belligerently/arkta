// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Runs the Spacebar session against a tiny in-process mock of the instance
//! (HTTP + WebSocket on 127.0.0.1). The mock follows the shapes in
//! spacebarchat/server; it is a stand-in for tests, not a real instance.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

use super::voice::mock_server;
use crate::voice::{audio, devices};
use super::{Params, SbCmd, start};
use crate::ipc::{Command, ConnState, Event};

const PASSWORD: &str = "s3cret-pass-word";
const TOKEN: &str = "tok-0123456789";
const NEW_TOKEN: &str = "tok-after-new-password";

/// (method, path, raw body) of every request, plus ("WS", op, data) for gateway sends.
type Log = Arc<Mutex<Vec<(String, String, String)>>>;

struct Mock {
    http_port: u16,
    ws_port: u16,
    logged_out: Arc<AtomicBool>,
    log: Log,
    /// Set: the gateway stops answering heartbeats (a socket that died quietly).
    mute: Arc<AtomicBool>,
    voice: Arc<mock_server::Seen>,
}

impl Mock {
    fn find(&self, method: &str, path: &str) -> Option<String> {
        self.log.lock().unwrap().iter().find(|(m, p, _)| m == method && p == path).map(|(_, _, b)| b.clone())
    }
}

/// A 3×2 red PNG, as the instance's CDN would serve an attachment.
fn png() -> Vec<u8> {
    let img = image::RgbImage::from_pixel(3, 2, image::Rgb([200, 0, 0]));
    let mut out = Vec::new();
    image::DynamicImage::ImageRgb8(img).write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png).unwrap();
    out
}

fn msg(id: &str, author: &str, content: &str) -> Value {
    json!({
        "id": id, "channel_id": "10", "guild_id": "7", "content": content,
        "timestamp": "2026-12-16T10:00:00.000+00:00", "edited_timestamp": null,
        "author": {"id": author, "username": format!("user{author}"), "avatar": null},
        "attachments": []
    })
}

async fn respond(s: &mut TcpStream, status: &str, body: &Value) {
    let b = if body.is_null() { String::new() } else { body.to_string() };
    let r = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{b}",
        b.len()
    );
    let _ = s.write_all(r.as_bytes()).await;
}

async fn http_conn(mut s: TcpStream, http_port: u16, ws_port: u16, logged_out: Arc<AtomicBool>, log: Log) {
    let mut buf = Vec::new();
    let mut tmp = [0u8; 4096];
    let head = loop {
        let n = s.read(&mut tmp).await.unwrap_or(0);
        if n == 0 {
            return;
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&buf[..i]).to_string();
            let len = head
                .lines()
                .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0)))
                .unwrap_or(0);
            while buf.len() < i + 4 + len {
                let n = s.read(&mut tmp).await.unwrap_or(0);
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&tmp[..n]);
            }
            let raw = String::from_utf8_lossy(&buf[i + 4..]).to_string();
            break (head, serde_json::from_slice::<Value>(&buf[i + 4..]).unwrap_or(Value::Null), raw);
        }
    };
    let (head, body, raw) = (head.0, head.1, head.2);
    let first = head.lines().next().unwrap_or("").to_string();
    // A new password hands out a new token; the old one stops working.
    let changed = log.lock().unwrap().iter().any(|(m, p, b)| m == "PATCH" && p == "/api/v9/users/@me" && b.contains("new_password"));
    let has = |t: &str| head.lines().any(|l| l.eq_ignore_ascii_case(&format!("authorization: {t}")));
    let authed = has(NEW_TOKEN) || !changed && has(TOKEN);
    let path = first.split(' ').nth(1).unwrap_or("");
    let method = first.split(' ').next().unwrap_or("");
    log.lock().unwrap().push((method.to_string(), path.to_string(), raw));
    let multipart = head.to_ascii_lowercase().contains("content-type: multipart/form-data");
    match (method, path) {
        ("GET", p) if p == "/media/pic.png" || p.starts_with("/badge-icons/") => {
            let b = png();
            let h = format!("HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", b.len());
            let _ = s.write_all(h.as_bytes()).await;
            let _ = s.write_all(&b).await;
        }
        ("GET", "/.well-known/spacebar/client") => {
            respond(&mut s, "200 OK", &json!({
                "api": {"baseUrl": format!("http://127.0.0.1:{http_port}"), "apiVersions": {"default": "9"}},
                "cdn": {"baseUrl": format!("http://127.0.0.1:{http_port}")},
                "gateway": {"baseUrl": format!("ws://127.0.0.1:{ws_port}")}
            })).await
        }
        ("POST", "/api/v9/auth/login") => {
            let pw = body.get("password").and_then(Value::as_str).unwrap_or("");
            match pw {
                PASSWORD => respond(&mut s, "200 OK", &json!({"token": TOKEN, "user_id": "1"})).await,
                "mfa-account-pw" => respond(&mut s, "200 OK", &json!({"mfa": true, "ticket": "T1", "sms": false, "token": null})).await,
                "stale-token-pw" => respond(&mut s, "200 OK", &json!({"token": "stale"})).await,
                _ => respond(&mut s, "400 Bad Request", &json!({
                    "code": 50035, "message": "Invalid Form Body",
                    "errors": {"login": {"_errors": [{"code": "INVALID_LOGIN", "message": "auth:login.INVALID_LOGIN"}]}}
                })).await,
            }
        }
        ("POST", "/api/v9/auth/mfa/totp") => {
            if body["code"] == "123456" && body["ticket"] == "T1" {
                respond(&mut s, "200 OK", &json!({"token": TOKEN})).await
            } else {
                respond(&mut s, "400 Bad Request", &json!({"code": 60008, "message": "Invalid two-factor code"})).await
            }
        }
        _ if !authed => respond(&mut s, "401 Unauthorized", &json!({"message": "Unauthorized", "code": 0})).await,
        ("GET", "/api/v9/channels/10/messages?limit=50") => {
            // Newest first, like the real API.
            respond(&mut s, "200 OK", &json!([msg("300", "2", "second"), msg("200", "1", "first")])).await
        }
        ("POST", "/api/v9/channels/10/messages") if multipart => {
            let mut m = msg("401", "1", "here it is");
            m["attachments"] = json!([{"id": "900", "filename": "note.txt", "size": 5, "content_type": "text/plain",
                "url": format!("http://127.0.0.1:{http_port}/attachments/10/401/note.txt")}]);
            respond(&mut s, "200 OK", &m).await
        }
        ("POST", "/api/v9/channels/10/messages") => {
            let content = body["content"].as_str().unwrap_or("").to_string();
            respond(&mut s, "200 OK", &msg("400", "1", &content)).await
        }
        ("PATCH", "/api/v9/channels/10/messages/400") => {
            let mut m = msg("400", "1", body["content"].as_str().unwrap_or(""));
            m["edited_timestamp"] = json!("2026-12-16T10:05:00.000+00:00");
            respond(&mut s, "200 OK", &m).await
        }
        ("DELETE", "/api/v9/channels/10/messages/400")
        | ("PUT", "/api/v9/channels/10/messages/250/reactions/%F0%9F%91%8D/@me")
        | ("POST", "/api/v9/channels/10/typing")
        | ("POST", "/api/v9/users/@me/relationships") => respond(&mut s, "204 No Content", &Value::Null).await,
        ("POST", "/api/v9/invites/AbC-1") => respond(&mut s, "200 OK", &json!({"code": "AbC-1", "guild_id": "8", "guild": {"id": "8"}})).await,
        ("GET", "/api/v9/users/@me/mentions?limit=25") => {
            respond(&mut s, "200 OK", &json!([msg("320", "2", "<@1> look"), {"bad": true}])).await
        }
        // `serve_mock`: the lobby's newest message was deleted, so the page ends before `last_message_id`.
        ("GET", "/api/v9/channels/30/messages?limit=50") => {
            let mut m = msg(&id_at(JUNE_2026), "2", "anyone here?");
            (m["channel_id"], m["guild_id"]) = (json!("30"), json!("8"));
            respond(&mut s, "200 OK", &json!([m])).await
        }
        ("POST", p) if p.ends_with("/ack") => respond(&mut s, "200 OK", &json!({"token": null})).await,
        ("POST", "/api/v9/read-states/ack-bulk") => respond(&mut s, "204 No Content", &Value::Null).await,
        ("GET", p) if p.starts_with("/api/v9/users/2/profile?with_mutual_guilds=true") => {
            respond(&mut s, "200 OK", &json!({"user": {"id": "2", "username": "ana", "public_flags": 1 << 9},
                "badges": [{"id": "early", "description": "Early member", "icon": "0123abc", "link": null}], "user_profile": {"bio": "hi"}, "mutual_guilds": [{"id": "8", "nick": null}]})).await
        }
        ("GET", "/api/v9/guilds/7/roles/member-counts") => respond(&mut s, "200 OK", &json!({"7": 1234, "70": 56})).await,
        ("PATCH", "/api/v9/guilds/7/roles/70") => {
            let mut v = json!({"id": "70", "name": "Mods", "color": 15158332, "position": 2, "hoist": true, "permissions": "8192"});
            for (k, x) in body.as_object().unwrap() {
                v[k] = x.clone();
            }
            respond(&mut s, "200 OK", &v).await
        }
        ("PATCH", "/api/v9/users/@me/guilds/7/settings") => {
            // Merged into the stored settings, as the server does.
            let mut v = json!({"guild_id": null, "muted": false, "message_notifications": 1, "channel_overrides": null});
            for (k, x) in body.as_object().unwrap() {
                v[k] = x.clone();
            }
            respond(&mut s, "200 OK", &v).await
        }
        ("PATCH", "/api/v9/users/@me") if body["password"] == "wrong" => {
            respond(&mut s, "400 Bad Request", &json!({"code": 50035, "message": "Invalid Form Body",
                "errors": {"password": {"_errors": [{"code": "INVALID_PASSWORD", "message": "Invalid password"}]}}})).await
        }
        ("PATCH", "/api/v9/users/@me") => {
            let name = body["username"].as_str().unwrap_or("me");
            let mut v = json!({"id": "1", "username": name, "avatar": null, "discriminator": body["discriminator"]});
            if !body["new_password"].is_null() {
                v["newToken"] = json!(NEW_TOKEN);
            }
            respond(&mut s, "200 OK", &v).await
        }
        // (A test puts this in the log.)
        ("GET", "/api/v9/users/@me/settings") if log.lock().unwrap().iter().any(|(k, _, _)| k == "NO SETTINGS") => {
            respond(&mut s, "500 Internal Server Error", &Value::Null).await
        }
        ("GET", "/api/v9/users/@me/settings") => {
            // What was saved last, when serving the app.
            let last = log.lock().unwrap().iter().rev().filter(|(m, p, _)| m == "PATCH" && p == "/api/v9/users/@me/settings").find_map(|(_, _, b)| {
                serde_json::from_str::<Value>(b).ok()?.get_mut("guild_folders").map(Value::take)
            });
            let saved = last.unwrap_or_else(|| json!([{"id": 4, "name": "Fun", "color": 255, "guild_ids": ["7"]}]));
            respond(&mut s, "200 OK", &json!({"status": "online", "custom_status": {"text": "from before", "expires_at": null},
                "guild_folders": saved})).await
        }
        ("PATCH", "/api/v9/users/@me/settings") => respond(&mut s, "200 OK", &body).await,
        ("GET", "/api/v9/users/@me") => {
            respond(&mut s, "200 OK", &json!({"id": "1", "username": "me", "discriminator": "0042", "email": "me@example.org", "verified": true, "mfa_enabled": false})).await
        }
        ("GET", "/api/v9/users/@me/mfa/webauthn/credentials") => respond(&mut s, "200 OK", &json!([{"id": "77", "name": "Blue key"}])).await,
        ("POST", "/api/v9/users/@me/mfa/totp/enable") if body["password"] == PASSWORD => {
            respond(&mut s, "200 OK", &json!({"token": NEW_TOKEN, "backup_codes": [{"code": "aa11bb22", "consumed": false}, {"code": "used", "consumed": true}]})).await
        }
        ("POST", "/api/v9/users/@me/delete" | "/api/v9/users/@me/mfa/totp/enable") => {
            respond(&mut s, "400 Bad Request", &json!({"code": 400, "message": "auth:login.INVALID_PASSWORD"})).await
        }
        ("PATCH", "/api/v9/users/@me/profile") => respond(&mut s, "200 OK", &body).await,
        ("GET", "/api/v9/users/1/profile?with_mutual_guilds=true") => {
            respond(&mut s, "200 OK", &json!({"user": {"id": "1", "username": "me"}, "user_profile": {"bio": "new bio"}})).await
        }
        ("PATCH", "/api/v9/guilds/7/members/@me") => {
            respond(&mut s, "200 OK", &json!({"guild_id": "7", "nick": body["nick"], "user": {"id": "1", "username": "me"}, "roles": [{"id": "70"}]})).await
        }
        ("PATCH", "/api/v9/guilds/7/members/2") => {
            respond(&mut s, "200 OK", &json!({"guild_id": "7", "user": {"id": "2", "username": "ana"}, "roles": [],
                "communication_disabled_until": body["communication_disabled_until"]})).await
        }
        ("GET", "/api/v9/users/@me/notes/2") => respond(&mut s, "200 OK", &json!({"note": "met at the club", "note_user_id": "2"})).await,
        ("PUT", "/api/v9/users/@me/notes/2") | ("DELETE", "/api/v9/guilds/7/bans/9") | ("DELETE", "/api/v9/invites/AbC-1")
        | ("DELETE", "/api/v9/guilds/7/emojis/5") | ("POST", "/api/v9/auth/sessions/logout") => respond(&mut s, "204 No Content", &Value::Null).await,
        ("GET", "/api/v9/discoverable-guilds?offset=0&limit=24") => {
            respond(&mut s, "200 OK", &json!({"total": 3, "offset": 0, "limit": 24, "guilds": [
                {"id": "81", "name": " Gardeners ", "icon": "h81", "description": "Plants, mostly.", "features": ["DISCOVERABLE"],
                 "approximate_member_count": 1200, "approximate_presence_count": 34, "primary_category": {"id": 2, "name": "Hobbies"}},
                {"id": "82", "name": "Closed club", "icon": null, "description": null, "features": []},
                {"id": "../9", "name": "bad"}, null]})).await
        }
        ("PUT", "/api/v9/guilds/81/members/@me") => respond(&mut s, "200 OK", &json!({"guild": {"id": "81"}})).await,
        ("GET", "/api/v9/gifs/search?media_format=gif&locale=en&q=cat+jam") => {
            respond(&mut s, "200 OK", &json!([{"id": "5", "title": "jam", "url": "https://klipy.com/gifs/jam", "gif_src": "https://static.klipy.com/j.gif", "width": 200, "height": 100}])).await
        }
        ("GET", "/api/v9/channels/10/messages/250/reactions/%F0%9F%91%8D?limit=100") => {
            respond(&mut s, "200 OK", &json!([{"id": "2", "username": "ana"}, {"bad": 1}])).await
        }
        ("GET", "/api/v9/guilds/7/bans") => respond(&mut s, "200 OK", &json!([{"reason": "spam", "user": {"id": "9", "username": "mal"}}])).await,
        ("GET", "/api/v9/guilds/7/invites") => respond(&mut s, "200 OK", &json!([{"code": "AbC-1", "channel": {"id": "10"}, "expires_at": null}])).await,
        ("GET", "/api/v9/guilds/7/emojis") => respond(&mut s, "200 OK", &json!([{"id": "5", "name": "blob", "animated": false}])).await,
        ("POST", "/api/v9/guilds/7/emojis") => respond(&mut s, "201 Created", &json!({"id": "5", "name": body["name"]})).await,
        ("GET", "/api/v9/auth/sessions") => {
            respond(&mut s, "200 OK", &json!({"user_sessions": [{"id_hash": crate::avatar::hex(&<sha2::Sha256 as sha2::Digest>::digest(b"S")),
                "approx_last_used_time": "2026-12-20T10:00:00.000Z", "client_info": {"os": "macos", "platform": "Arkta"}}]})).await
        }
        ("GET", p) if p.starts_with("/api/v9/guilds/7/messages/search?") => {
            respond(&mut s, "200 OK", &json!({"total_results": 1, "messages": [[msg("320", "2", "found")]]})).await
        }
        ("POST", "/api/v9/channels/11/messages") => {
            respond(&mut s, "403 Forbidden", &json!({"message": "Missing Permissions", "code": 50013})).await
        }
        ("POST", "/api/v9/auth/logout") => {
            logged_out.store(true, Ordering::SeqCst);
            respond(&mut s, "204 No Content", &Value::Null).await
        }
        _ => respond(&mut s, "404 Not Found", &json!({"message": "Not found"})).await,
    }
}

/// The first message id of a moment.
fn id_at(ms: u64) -> String {
    ((ms - 1_420_070_400_000) << 22).to_string()
}
const JUNE_2026: u64 = 1_780_000_000_000;
const YEAR_2025: u64 = 1_735_700_000_000;

/// For `serve_mock`: a second server, joined in January 2026. Its lobby was never opened (no read
/// state) and its newest message has been deleted; the archive went quiet before you joined; what
/// you acknowledge is remembered for the next connection.
fn add_unread_guild(d: &mut Value, log: &Log) {
    let chan = |id: &str, name: &str, last: String| json!({"id": id, "type": 0, "name": name, "position": 1, "guild_id": "8", "permission_overwrites": [], "last_message_id": last});
    d["guilds"].as_array_mut().unwrap().push(json!({"id": "8", "name": "Town", "owner_id": "2",
        "roles": [{"id": "8", "name": "@everyone", "color": 0, "position": 0, "hoist": false, "permissions": "68608"}],
        "channels": [chan("30", "lobby", id_at(JUNE_2026 + 60_000)), chan("31", "archive", id_at(YEAR_2025))]}));
    d["merged_members"].as_array_mut().unwrap().push(json!([{"roles": [], "joined_at": "2026-01-02T03:04:05.000Z", "guild": {"id": "8"}}]));
    let acks: Vec<_> = log
        .lock()
        .unwrap()
        .iter()
        .filter_map(|(_, p, _)| {
            let (channel, rest) = p.strip_prefix("/api/v9/channels/")?.split_once("/messages/")?;
            Some(json!({"id": channel, "last_message_id": rest.strip_suffix("/ack")?, "mention_count": 0}))
        })
        .collect();
    // The last one of a channel counts.
    let last: std::collections::BTreeMap<String, Value> = acks.into_iter().map(|a| (a["id"].to_string(), a)).collect();
    d["read_state"] = json!({"entries": last.into_values().collect::<Vec<_>>()});
}

async fn ws_conn(s: TcpStream, log: Log, mute: Arc<AtomicBool>, voice_port: u16) {
    // Compressed when asked, as Spacebar does (unless this instance is one that can't).
    let mut packs = false;
    use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
    #[allow(clippy::result_large_err)]
    let look = |r: &Request, a: Response| {
        packs = r.uri().query().is_some_and(|q| q.contains("compress=zlib-stream"));
        Ok(a)
    };
    let Ok(mut ws) = tokio_tungstenite::accept_hdr_async(s, look).await else { return };
    log.lock().unwrap().push(("WS".into(), "compress".into(), packs.to_string()));
    if packs && log.lock().unwrap().iter().any(|(k, _, _)| k == "NOPACK") {
        let frame = tokio_tungstenite::tungstenite::protocol::CloseFrame { code: 4002.into(), reason: "".into() };
        let _ = ws.close(Some(frame)).await;
        return;
    }
    let z = Mutex::new(flate2::Compress::new(flate2::Compression::default(), true));
    let send = |mut v: Value| {
        // The type comes before the data, as from Spacebar.
        let text = match v.as_object_mut().and_then(|o| o.remove("t")) {
            Some(t) => v.to_string().replacen('{', &format!(r#"{{"t":{t},"#), 1),
            None => v.to_string(),
        };
        if packs { Message::Binary(super::gateway::pack(&mut z.lock().unwrap(), text.as_bytes()).into()) } else { Message::Text(text.into()) }
    };
    let _ = ws.send(send(json!({"op": 10, "d": {"heartbeat_interval": 45000}}))).await;
    let Some(Ok(Message::Text(t))) = ws.next().await else { return };
    let ident: Value = serde_json::from_str(&t).unwrap();
    assert_eq!(ident["op"], 2);
    // Arkta says it is online, or the server keeps its session offline.
    assert_eq!(ident["d"]["presence"]["status"], "online");
    log.lock().unwrap().push(("WS".into(), "2 activities".into(), ident["d"]["presence"]["activities"].to_string()));
    if ident["d"]["token"] != TOKEN {
        let _ = ws.close(Some(CloseFrame { code: CloseCode::from(4004), reason: "Authentication failed".into() })).await;
        return;
    }
    let ready = json!({"op": 0, "s": 1, "t": "READY", "d": {
        "v": 9, "session_id": "S",
        "user": {"id": "1", "username": "me", "global_name": "Me", "avatar": null},
        "guilds": [{"id": "7", "name": "Club", "icon": null, "banner": null, "owner_id": "2", "description": "A club",
            "roles": [
                {"id": "7", "name": "@everyone", "color": 0, "position": 0, "hoist": false, "permissions": "3148800"},
                {"id": "70", "name": "Mods", "color": 15158332, "colors": {"primary_color": 15158332, "secondary_color": 10181046, "tertiary_color": null}, "unicode_emoji": "🛡️", "position": 2, "hoist": true, "permissions": "8192"}
            ],
            "channels": [
                {"id": "10", "type": 0, "name": "general", "position": 1, "guild_id": "7", "permission_overwrites": []},
                {"id": "9", "type": 4, "name": "Text", "position": 0, "guild_id": "7"},
                {"id": "12", "type": 2, "name": "Lounge", "position": 3, "guild_id": "7", "permission_overwrites": []},
                {"id": "11", "type": 0, "name": "announcements", "position": 2, "guild_id": "7",
                    "permission_overwrites": [{"id": "7", "type": 0, "allow": "0", "deny": "2048"}]}
            ]}],
        "merged_members": [[{"roles": ["70"], "nick": "Boss", "joined_at": "2026-01-02T03:04:05.000Z", "guild": {"id": "7"}}]],
        "relationships": [
            {"id": "2", "type": 1, "nickname": null, "user": {"id": "2", "username": "ana", "discriminator": "0042"}},
            {"id": "5", "type": 3, "nickname": null, "user": {"id": "5", "username": "eve", "discriminator": "0007"}},
            {"id": "6", "type": 9, "user": {"id": "6", "username": "odd"}}
        ],
        "presences": [{"user": {"id": "2"}, "status": "idle", "activities": []}],
        "user_guild_settings": {"entries": [{"guild_id": "7", "muted": false, "message_notifications": 0, "channel_overrides": [
            {"channel_id": "11", "muted": true, "mute_config": {"end_time": 4102444800000u64, "selected_time_window": -1}, "message_notifications": 3}]}]},
        "private_channels": [{"id": "20", "type": 1, "recipients": [{"id": "2", "username": "ana"}]}]
    }});
    let mut ready = ready;
    if log.lock().unwrap().iter().any(|(k, _, _)| k == "SERVE") {
        add_unread_guild(&mut ready["d"], &log);
        // Posing as a very large account, to measure with.
        if std::env::var_os("ARKTA_MOCK_BIG").is_some() {
            ready["d"]["guilds"].as_array_mut().unwrap().extend(super::gateway::frame_tests::big_guilds());
        }
    }
    let _ = ws.send(send(ready)).await;
    let _ = ws.send(send(json!({"op": 0, "s": 1, "t": "READY_SUPPLEMENTAL", "d": {"guilds": [{"id": "7", "voice_states": [
        {"user_id": "2", "channel_id": "12", "self_mute": true, "self_deaf": false, "mute": false, "deaf": false, "session_id": "other", "token": "someone-elses-voice-token"}
    ]}], "merged_members": []}}))).await;
    // Where you are in voice, as the instance has it.
    let mut in_voice: Option<String> = None;
    let mut live = msg("250", "2", "hello from ana");
    live["guild_id"] = json!("7");
    live["member"] = json!({"roles": ["70"], "nick": null});
    let _ = ws.send(send(json!({"op": 0, "s": 2, "t": "MESSAGE_CREATE", "d": live}))).await;
    let extras = [
        ("RELATIONSHIP_ADD", json!({"id": "8", "type": 4, "user": {"id": "8", "username": "fin", "discriminator": "0001"}})),
        // Your own typing is never shown back to you.
        ("TYPING_START", json!({"channel_id": "10", "user_id": "1", "timestamp": 1})),
        ("TYPING_START", json!({"channel_id": "10", "guild_id": "7", "user_id": "2", "timestamp": 1,
            "member": {"user": {"id": "2", "username": "ana"}, "roles": ["70"]}})),
        ("MESSAGE_REACTION_ADD", json!({"user_id": "1", "channel_id": "10", "message_id": "250", "guild_id": "7", "emoji": {"id": null, "name": "👍"}})),
        ("RELATIONSHIP_REMOVE", json!({"id": "5", "type": 3})),
        ("GUILD_MEMBER_ADD", json!({"guild_id": "7", "user": {"id": "6", "username": "new"}, "roles": []})),
        ("GUILD_MEMBER_REMOVE", json!({"guild_id": "7", "user": {"id": "6", "username": "new"}})),
    ];
    for (i, (t, d)) in extras.into_iter().enumerate() {
        let _ = ws.send(send(json!({"op": 0, "s": 10 + i, "t": t, "d": d}))).await;
    }
    while let Some(Ok(m)) = ws.next().await {
        if let Message::Text(t) = m {
            let v: Value = serde_json::from_str(&t).unwrap_or(Value::Null);
            if v["op"] == 1 {
                log.lock().unwrap().push(("WS".into(), "1".into(), String::new()));
                if mute.load(Ordering::SeqCst) {
                    continue;
                }
                let _ = ws.send(send(json!({"op": 11, "d": {}}))).await;
            }
            if v["op"] == 3 {
                log.lock().unwrap().push(("WS".into(), "3 activities".into(), v["d"]["activities"].to_string()));
                log.lock().unwrap().push(("WS".into(), "3".into(), v["d"]["status"].as_str().unwrap_or("").into()));
                // `serve_mock`: "Do not disturb" makes ana call you, "Idle" makes her give up.
                let call = match v["d"]["status"].as_str() {
                    Some("dnd") => Some(json!("20")),
                    Some("idle") => Some(Value::Null),
                    _ => None,
                };
                if let Some(to) = call.filter(|_| log.lock().unwrap().iter().any(|(k, _, _)| k == "SERVE")) {
                    // Time to leave the app first.
                    tokio::time::sleep(Duration::from_secs(4)).await;
                    let _ = ws.send(send(json!({"op": 0, "s": 5, "t": "VOICE_STATE_UPDATE", "d": {"user_id": "2", "guild_id": null, "channel_id": to, "session_id": "other",
                        "self_mute": false, "self_deaf": false, "mute": false, "deaf": false, "suppress": false, "self_video": false}}))).await;
                }
            }
            if v["op"] == 4 {
                let d = &v["d"];
                log.lock().unwrap().push(("WS".into(), "4".into(), d.to_string()));
                let to = d["channel_id"].as_str().map(str::to_string);
                // A direct message: ana picks up.
                if to.as_deref() == Some("20") && to != in_voice {
                    let _ = ws.send(send(json!({"op": 0, "s": 5, "t": "VOICE_STATE_UPDATE", "d": {"user_id": "2", "guild_id": null, "channel_id": "20", "session_id": "other",
                        "self_mute": false, "self_deaf": false, "mute": false, "deaf": false, "suppress": false, "self_video": false}}))).await;
                }
                let state = json!({"user_id": "1", "guild_id": d["guild_id"], "channel_id": to, "session_id": "S",
                    "self_mute": d["self_mute"], "self_deaf": d["self_deaf"], "mute": false, "deaf": false, "suppress": false, "self_video": false});
                // Leaving is told twice.
                for _ in 0..if to.is_none() { 2 } else { 1 } {
                    let _ = ws.send(send(json!({"op": 0, "s": 5, "t": "VOICE_STATE_UPDATE", "d": state}))).await;
                }
                if to.is_some() && to != in_voice {
                    let _ = ws.send(send(json!({"op": 0, "s": 6, "t": "VOICE_SERVER_UPDATE", "d": {
                        "token": mock_server::TOKEN, "guild_id": d["guild_id"], "channel_id": if d["guild_id"].is_null() { d["channel_id"].clone() } else { Value::Null }, "endpoint": format!("127.0.0.1:{voice_port}")}}))).await;
                }
                in_voice = to;
            }
            // Lazy request: answer like Spacebar's LazyRequest.ts.
            // A second page: only the range Arkta asked for.
            if v["op"] == 14 && v["d"]["channels"]["10"][0][0] == 300 {
                assert_eq!(v["d"]["channels"]["10"], json!([[300, 399], [400, 499], [500, 599]]));
                let page = json!({"op": 0, "s": 4, "t": "GUILD_MEMBER_LIST_UPDATE", "d": {
                    "guild_id": "7", "member_count": 301, "online_count": 2, "groups": [{"id": "offline", "count": 1}],
                    "ops": [{"op": "SYNC", "range": [300, 399], "items": [
                        {"group": {"id": "offline", "count": 1}},
                        {"member": {"user": {"id": "4", "username": "cy"}, "roles": [], "presence": {"status": "offline"}}}
                    ]}, {"op": "SYNC", "range": [400, 499], "items": []}, {"op": "SYNC", "range": [500, 599], "items": []}]
                }});
                let _ = ws.send(send(page)).await;
            } else if v["op"] == 14 && v["d"]["channels"]["10"].is_array() {
                let list = json!({"op": 0, "s": 3, "t": "GUILD_MEMBER_LIST_UPDATE", "d": {
                    "guild_id": "7", "id": "everyone", "member_count": 2, "online_count": 1,
                    "groups": [{"id": "70", "count": 1}, {"id": "offline", "count": 1}],
                    "ops": [{"op": "SYNC", "range": [0, 99], "items": [
                        {"group": {"id": "70", "count": 1}},
                        {"member": {"user": {"id": "2", "username": "ana"}, "roles": ["70"], "presence": {"status": "online",
                            "activities": [{"type": 0, "name": "chess"}, {"type": 4, "name": "Custom Status", "state": "brb", "emoji": {"name": "☕"}}]}}},
                        // A session that never sent a status: the server lists it as online.
                        {"group": {"id": "online", "count": 1}},
                        {"member": {"user": {"id": "3", "username": "bo"}, "roles": [], "presence": {"status": "unknown",
                            "activities": [{"type": 4, "state": "stale"}]}}},
                        {"group": {"id": "offline", "count": 1}},
                        {"member": {"user": {"id": "1", "username": "me"}, "roles": [], "presence": {"status": "offline"}}}
                    ]}, {"op": "SYNC", "range": [100, 199], "items": [
                        {"group": {"id": "70", "count": 1}},
                        {"member": {"user": {"id": "2", "username": "ana"}, "roles": ["70"], "presence": {"status": "online"}}}
                    ]}]
                }});
                let _ = ws.send(send(list)).await;
            }
        }
    }
}

async fn mock() -> Mock {
    let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let ws = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (http_port, ws_port) = (http.local_addr().unwrap().port(), ws.local_addr().unwrap().port());
    let logged_out = Arc::new(AtomicBool::new(false));
    let log: Log = Arc::new(Mutex::new(Vec::new()));
    let (lo, l1, l2) = (logged_out.clone(), log.clone(), log.clone());
    let mute = Arc::new(AtomicBool::new(false));
    let mu = mute.clone();
    let (voice_port, voice) = mock_server::serve().await;
    tokio::spawn(async move {
        while let Ok((s, _)) = http.accept().await {
            tokio::spawn(http_conn(s, http_port, ws_port, lo.clone(), l1.clone()));
        }
    });
    tokio::spawn(async move {
        while let Ok((s, _)) = ws.accept().await {
            tokio::spawn(ws_conn(s, l2.clone(), mu.clone(), voice_port));
        }
    });
    Mock { http_port, ws_port, logged_out, log, mute, voice }
}

fn params(port: u16, password: &str) -> Params {
    Params {
        instance: format!("localhost:{port}"),
        login: "Me@Example.org".into(),
        password: password.into(),
        remember: false,
        use_saved: false,
        keychain: false,
    }
}

struct Events {
    rx: mpsc::UnboundedReceiver<Event>,
    seen: Vec<String>,
}

impl Events {
    /// Wait for the first event matching `f`, keeping every event's JSON.
    async fn until(&mut self, what: &str, f: impl Fn(&Event) -> bool) -> Event {
        loop {
            let ev = tokio::time::timeout(Duration::from_secs(10), self.rx.recv())
                .await
                .unwrap_or_else(|_| panic!("timed out waiting for {what}; saw {:#?}", self.seen))
                .unwrap_or_else(|| panic!("stopped while waiting for {what}; saw {:#?}", self.seen));
            self.seen.push(serde_json::to_string(&ev).unwrap());
            if f(&ev) {
                return ev;
            }
        }
    }

    fn assert_no_secrets(&self) {
        for line in &self.seen {
            assert!(!line.contains(PASSWORD), "password leaked: {line}");
            assert!(!line.contains(TOKEN) && !line.contains(NEW_TOKEN), "token leaked: {line}");
            assert!(!line.contains("a-better-password"), "new password leaked: {line}");
        }
    }
}

fn setup() -> (mpsc::UnboundedSender<Event>, Events) {
    let _ = tokio_xmpp::rustls::crypto::aws_lc_rs::default_provider().install_default();
    let (tx, rx) = mpsc::unbounded_channel();
    (tx, Events { rx, seen: vec![] })
}

#[tokio::test]
async fn signs_in_reads_sends_and_signs_out() {
    let m = mock().await;
    let (tx, mut ev) = setup();
    let h = start(params(m.http_port, PASSWORD), tx).expect("start");

    let ready = ev.until("ready", |e| matches!(e, Event::SbReady { .. })).await;
    let Event::SbReady { user, guilds, dms, members, .. } = ready else { unreachable!() };
    assert_eq!((members[0].guild_id.as_str(), members[0].roles.clone(), members[0].user.id.as_str()), ("7", vec!["70".to_string()], "1"));
    let roles = guilds[0].roles.as_ref().unwrap();
    assert_eq!(roles.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["70", "7"], "highest first");
    assert_eq!((roles[0].color, roles[0].permissions.as_str()), (0xE74C3C, "8192"));
    assert_eq!(guilds[0].owner_id.as_deref(), Some("2"));
    let ann = guilds[0].channels.as_ref().unwrap().iter().find(|c| c.id == "11").unwrap();
    assert_eq!((ann.overwrites[0].kind, ann.overwrites[0].deny.as_str()), (0, "2048"));
    assert_eq!(user.display_name.as_deref(), Some("Me"));
    let ch = guilds[0].channels.as_ref().unwrap();
    assert_eq!(ch.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["9", "10", "11", "12"]);
    assert_eq!(dms[0].recipients[0].username, "ana");
    ev.until("online", |e| matches!(e, Event::SbState { state: ConnState::Online, .. })).await;

    let mem = ev.until("author membership", |e| matches!(e, Event::SbMember { .. })).await;
    let Event::SbMember { member, .. } = mem else { unreachable!() };
    assert_eq!((member.user.id.as_str(), member.roles.clone()), ("2", vec!["70".to_string()]));
    let live = ev.until("live message", |e| matches!(e, Event::SbMessage { .. })).await;
    let Event::SbMessage { message, client_id } = live else { unreachable!() };
    assert_eq!((message.content.as_str(), message.own, client_id), ("hello from ana", false, None));
    ev.until("someone joined", |e| matches!(e, Event::SbMember { member, joined: true } if member.user.id == "6")).await;
    ev.until("someone left", |e| matches!(e, Event::SbMemberRemoved { user_id, left: true, .. } if user_id == "6")).await;

    h.tx.send(SbCmd::Members { guild_id: "7".into(), channel_id: "10".into(), start: 0 }).await.unwrap();
    let list = ev.until("member list", |e| matches!(e, Event::SbMemberList { .. })).await;
    let Event::SbMemberList { entries, groups, member_count, online_count, start, .. } = list else { unreachable!() };
    assert_eq!(start, 0);
    assert_eq!((member_count, online_count, groups.len()), (2, 1, 2));
    assert_eq!(
        entries.iter().map(|e| (e.group.as_str(), e.member.user.username.as_str(), e.status.as_str())).collect::<Vec<_>>(),
        [("70", "ana", "online"), ("online", "bo", "online"), ("offline", "me", "offline")]
    );
    assert_eq!(entries.iter().map(|e| e.activity.as_deref()).collect::<Vec<_>>(), [Some("☕ brb"), Some("stale"), None]);

    h.tx.send(SbCmd::Members { guild_id: "7".into(), channel_id: "10".into(), start: 300 }).await.unwrap();
    let page = ev.until("member list page", |e| matches!(e, Event::SbMemberList { start: 300, .. })).await;
    let Event::SbMemberList { entries, .. } = page else { unreachable!() };
    assert_eq!(entries.iter().map(|e| e.member.user.username.as_str()).collect::<Vec<_>>(), ["cy"]);

    h.tx.send(SbCmd::History { channel_id: "10".into(), before: None, around: None }).await.unwrap();
    let hist = ev.until("history", |e| matches!(e, Event::SbHistory { .. })).await;
    let Event::SbHistory { messages, complete, .. } = hist else { unreachable!() };
    assert_eq!(messages.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["200", "300"], "oldest first");
    assert!(messages[0].own && !messages[1].own);
    assert!(complete);

    h.tx.send(SbCmd::Send { channel_id: "10".into(), body: "hi all".into(), client_id: Some("c1".into()), reply_to: None }).await.unwrap();
    let sent = ev.until("sent", |e| matches!(e, Event::SbMessage { client_id: Some(_), .. })).await;
    let Event::SbMessage { message, client_id } = sent else { unreachable!() };
    assert_eq!((message.content.as_str(), message.own, client_id.as_deref()), ("hi all", true, Some("c1")));

    h.tx.send(SbCmd::Send { channel_id: "11".into(), body: "x".into(), client_id: Some("c2".into()), reply_to: None }).await.unwrap();
    let denied = ev.until("send error", |e| matches!(e, Event::Error { code: "sb_send_failed", .. })).await;
    let Event::Error { message, client_id, .. } = denied else { unreachable!() };
    assert_eq!((message.as_str(), client_id.as_deref()), ("Missing Permissions", Some("c2")));

    h.tx.send(SbCmd::Close { logout: true }).await.unwrap();
    ev.until("disconnected", |e| matches!(e, Event::SbState { state: ConnState::Disconnected, .. })).await;
    assert!(m.logged_out.load(Ordering::SeqCst), "sign-out ends the session on the instance");
    ev.assert_no_secrets();
}

#[tokio::test]
async fn two_factor_retries_until_the_right_code() {
    let m = mock().await;
    let (tx, mut ev) = setup();
    let h = start(params(m.http_port, "mfa-account-pw"), tx).expect("start");
    ev.until("mfa", |e| matches!(e, Event::SbMfaRequired {})).await;
    h.tx.send(SbCmd::Mfa("000000".into())).await.unwrap();
    let bad = ev.until("mfa error", |e| matches!(e, Event::Error { .. })).await;
    assert!(matches!(bad, Event::Error { code: "sb_mfa", .. }));
    ev.until("mfa again", |e| matches!(e, Event::SbMfaRequired {})).await;
    h.tx.send(SbCmd::Mfa("123 456".into())).await.unwrap();
    ev.until("online", |e| matches!(e, Event::SbState { state: ConnState::Online, .. })).await;
    h.tx.send(SbCmd::Close { logout: false }).await.unwrap();
    ev.until("disconnected", |e| matches!(e, Event::SbState { state: ConnState::Disconnected, .. })).await;
    assert!(!m.logged_out.load(Ordering::SeqCst), "closing without sign-out keeps the session");
}

#[tokio::test]
async fn wrong_password_and_rejected_token() {
    let m = mock().await;
    let (tx, mut ev) = setup();
    let _h = start(params(m.http_port, "not-the-password"), tx).expect("start");
    let e = ev.until("auth error", |e| matches!(e, Event::Error { .. })).await;
    let Event::Error { code, message, .. } = e else { unreachable!() };
    assert_eq!((code, message.as_str()), ("sb_auth", "The email, phone number or password is wrong."));
    ev.until("disconnected", |e| matches!(e, Event::SbState { state: ConnState::Disconnected, .. })).await;

    let (tx, mut ev) = setup();
    let _h = start(params(m.http_port, "stale-token-pw"), tx).expect("start");
    let e = ev.until("gateway auth error", |e| matches!(e, Event::Error { .. })).await;
    assert!(matches!(e, Event::Error { code: "sb_auth", .. }), "{e:?}");
}

#[tokio::test]
async fn not_a_spacebar_instance() {
    // Something that answers HTTP but has no discovery documents.
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut s, _)) = l.accept().await {
            tokio::spawn(async move {
                let mut b = [0u8; 2048];
                let _ = s.read(&mut b).await;
                respond(&mut s, "404 Not Found", &Value::Null).await;
            });
        }
    });
    let (tx, mut ev) = setup();
    let _h = start(params(port, PASSWORD), tx).expect("start");
    let e = ev.until("instance error", |e| matches!(e, Event::Error { .. })).await;
    assert!(matches!(e, Event::Error { code: "sb_instance", .. }), "{e:?}");
}

#[test]
fn rejects_bad_input_before_connecting() {
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        let (tx, _ev) = setup();
        let mut p = params(1, "");
        assert!(start(Params { password: String::new(), ..params(1, "") }, tx.clone()).is_err());
        p.password = "x".into();
        p.instance = "http://example.org".into();
        assert!(start(p, tx).is_err());
    });
}

#[tokio::test]
async fn friends_reactions_files_and_more() {
    use crate::ipc::Command;
    let m = mock().await;
    let (tx, mut ev) = setup();
    let h = start(params(m.http_port, PASSWORD), tx).expect("start");
    let ui = |c: Command| SbCmd::Ui(c);

    let ready = ev.until("ready", |e| matches!(e, Event::SbReady { .. })).await;
    let Event::SbReady { relationships, .. } = ready else { unreachable!() };
    assert_eq!(
        relationships.iter().map(|r| (r.id.as_str(), r.kind)).collect::<Vec<_>>(),
        [("2", 1), ("5", 3)],
        "unknown relationship types are dropped"
    );
    assert_eq!(relationships[0].user.as_ref().unwrap().discriminator.as_deref(), Some("0042"));
    let p = ev.until("ready presence", |e| matches!(e, Event::SbPresence { .. })).await;
    assert!(matches!(p, Event::SbPresence { ref user_id, ref status, .. } if user_id == "2" && status == "idle"), "{p:?}");

    let r = ev.until("relationship add", |e| matches!(e, Event::SbRelationship { .. })).await;
    assert!(matches!(r, Event::SbRelationship { ref relationship } if relationship.id == "8" && relationship.kind == 4));
    let t = ev.until("typing", |e| matches!(e, Event::SbTyping { .. })).await;
    let Event::SbTyping { channel_id, user_id, user } = t else { unreachable!() };
    assert_eq!((channel_id.as_str(), user_id.as_str(), user.map(|u| u.username)), ("10", "2", Some("ana".into())), "own typing skipped");
    let r = ev.until("reaction", |e| matches!(e, Event::SbReaction { .. })).await;
    assert!(matches!(r, Event::SbReaction { ref emoji, add: true, me: true, ref message_id, .. } if emoji == "👍" && message_id == "250"));
    ev.until("relationship removed", |e| matches!(e, Event::SbRelationshipRemoved { user_id } if user_id == "5")).await;

    // Reply.
    h.tx.send(SbCmd::Send { channel_id: "10".into(), body: "re".into(), client_id: Some("c1".into()), reply_to: Some("250".into()) }).await.unwrap();
    ev.until("reply sent", |e| matches!(e, Event::SbMessage { client_id: Some(_), .. })).await;
    let body: Value = serde_json::from_str(&m.find("POST", "/api/v9/channels/10/messages").unwrap()).unwrap();
    assert_eq!(body["message_reference"], json!({"message_id": "250", "channel_id": "10"}));

    // A file, with a caption and a reply.
    let dir = std::env::temp_dir().join(format!("arkta-sb-test-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("note.txt");
    std::fs::write(&file, b"hello").unwrap();
    h.tx.send(ui(Command::SbSendFiles {
        channel_id: "10".into(),
        files: vec![crate::ipc::SbFile { path: file.to_string_lossy().into_owned(), spoiler: false }],
        body: "here it is".into(),
        client_id: Some("f1".into()),
        reply_to: Some("250".into()),
    }))
    .await
    .unwrap();
    let sent = ev.until("file sent", |e| matches!(e, Event::SbMessage { client_id: Some(c), .. } if c == "f1")).await;
    let Event::SbMessage { message, .. } = sent else { unreachable!() };
    assert_eq!(message.attachments[0].filename, "note.txt");
    assert!(message.attachments[0].url.as_deref().unwrap().ends_with("/attachments/10/401/note.txt"));
    let raw = m.log.lock().unwrap().iter().rev().find(|(_, p, b)| p == "/api/v9/channels/10/messages" && b.contains("payload_json")).unwrap().2.clone();
    assert!(raw.contains("name=\"files[0]\"; filename=\"note.txt\"") && raw.contains("Content-Type: text/plain") && raw.contains("hello"));
    assert!(raw.contains(r#""attachments":[{"filename":"note.txt","id":"0"}]"#) || raw.contains(r#""id":"0""#));
    assert!(raw.contains(r#""message_reference""#) && raw.contains("here it is"));
    // A folder is refused before anything is sent.
    h.tx.send(ui(Command::SbSendFiles { channel_id: "10".into(), files: vec![crate::ipc::SbFile { path: dir.to_string_lossy().into_owned(), spoiler: false }], body: String::new(), client_id: Some("f2".into()), reply_to: None }))
        .await
        .unwrap();
    ev.until("folder refused", |e| matches!(e, Event::Error { code: "sb_send_failed", client_id: Some(c), .. } if c == "f2")).await;
    let _ = std::fs::remove_dir_all(&dir);

    // Edit, react (percent-encoded), delete, typing.
    h.tx.send(ui(Command::SbEdit { channel_id: "10".into(), message_id: "400".into(), body: "fixed".into() })).await.unwrap();
    let ed = ev.until("edited", |e| matches!(e, Event::SbMessageUpdated { message } if message.id == "400")).await;
    assert!(matches!(ed, Event::SbMessageUpdated { ref message } if message.edited && message.content == "fixed"));
    h.tx.send(ui(Command::SbReact { channel_id: "10".into(), message_id: "250".into(), emoji: "👍".into(), add: true })).await.unwrap();
    h.tx.send(ui(Command::SbDelete { channel_id: "10".into(), message_id: "400".into() })).await.unwrap();
    ev.until("deleted", |e| matches!(e, Event::SbMessageDeleted { id, .. } if id == "400")).await;
    h.tx.send(ui(Command::SbTyping { channel_id: "10".into() })).await.unwrap();

    // Images: only from the instance itself.
    let url = format!("http://127.0.0.1:{}/media/pic.png", m.http_port);
    h.tx.send(ui(Command::SbMedia { key: "m:a:900".into(), url: url.clone(), alt: None })).await.unwrap();
    let img = ev.until("media", |e| matches!(e, Event::SbAvatar { key, .. } if key == "m:a:900")).await;
    assert!(matches!(img, Event::SbAvatar { data: Some(ref d), .. } if d.starts_with("data:image/jpeg;base64,")));
    h.tx.send(ui(Command::SbMedia { key: "m:e:1".into(), url: "https://tracker.example/pixel.png".into(), alt: None })).await.unwrap();
    let img = ev.until("third-party media", |e| matches!(e, Event::SbAvatar { key, .. } if key == "m:e:1")).await;
    assert!(matches!(img, Event::SbAvatar { data: None, .. }));
    // The first address has nothing: the spare one is used. Stickers have an address of their own.
    let gone = url.replace("pic.png", "gone.png");
    h.tx.send(ui(Command::SbMedia { key: "m:e:2".into(), url: gone, alt: Some(url) })).await.unwrap();
    let img = ev.until("spare media", |e| matches!(e, Event::SbAvatar { key, .. } if key == "m:e:2")).await;
    assert!(matches!(img, Event::SbAvatar { data: Some(_), .. }));
    h.tx.send(ui(Command::SbMedia { key: "st:6".into(), url: "sticker:6".into(), alt: None })).await.unwrap();
    ev.until("sticker", |e| matches!(e, Event::SbAvatar { key, .. } if key == "st:6")).await;
    assert!(m.find("GET", "/stickers/6").is_some());

    // Friends and invites.
    h.tx.send(ui(Command::SbFriendRequest { username: "ana".into(), discriminator: "#42".into() })).await.unwrap();
    h.tx.send(ui(Command::SbFriendRequest { username: "ana".into(), discriminator: String::new() })).await.unwrap();
    let e = ev.until("friend error", |e| matches!(e, Event::Error { code: "sb_friend", .. })).await;
    assert!(matches!(e, Event::Error { ref message, .. } if message.contains("four digits")));
    h.tx.send(ui(Command::SbJoinInvite { code: "../x".into() })).await.unwrap();
    ev.until("bad invite", |e| matches!(e, Event::Error { code: "sb_join", .. })).await;
    h.tx.send(ui(Command::SbJoinInvite { code: "https://spacebar.example/invite/AbC-1".into() })).await.unwrap();
    ev.until("joined", |e| matches!(e, Event::SbGuildJoined { guild_id } if guild_id == "8")).await;
    let fr: Value = serde_json::from_str(&m.find("POST", "/api/v9/users/@me/relationships").unwrap()).unwrap();
    assert_eq!(fr, json!({"username": "ana", "discriminator": "42"}));

    // Status goes over the gateway.
    h.tx.send(ui(Command::SbSetStatus { status: "dnd".into() })).await.unwrap();
    for _ in 0..50 {
        if m.find("WS", "3").is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(m.find("WS", "3").as_deref(), Some("dnd"));

    // The inbox: recent mentions, and marking several channels read at once.
    h.tx.send(ui(Command::SbMentions { before: None })).await.unwrap();
    let e = ev.until("mentions", |e| matches!(e, Event::SbMentions { .. })).await;
    let Event::SbMentions { messages, error, before } = e else { unreachable!() };
    assert_eq!((messages.len(), messages[0].id.as_str(), error, before), (1, "320", None, None));
    h.tx.send(ui(Command::SbAckBulk {
        read_states: vec![
            crate::ipc::SbAckEntry { channel_id: "10".into(), message_id: "300".into() },
            crate::ipc::SbAckEntry { channel_id: "x".into(), message_id: "1".into() },
            crate::ipc::SbAckEntry { channel_id: "11".into(), message_id: "310".into() },
        ],
    }))
    .await
    .unwrap();
    ev.until("acked", |e| matches!(e, Event::SbAck { channel_id, .. } if channel_id == "11")).await;
    let bulk: Value = serde_json::from_str(&m.find("POST", "/api/v9/read-states/ack-bulk").unwrap()).unwrap();
    assert_eq!(bulk["read_states"].as_array().map(Vec::len), Some(2), "a bad channel id is left out");
    assert_eq!(bulk["read_states"][1], json!({"channel_id": "11", "message_id": "310", "read_state_type": 0}));
    // Profiles ask for mutual servers.
    h.tx.send(SbCmd::Profile { user_id: "2".into(), guild_id: None }).await.unwrap();
    let e = ev.until("profile", |e| matches!(e, Event::SbProfile { .. })).await;
    assert!(matches!(e, Event::SbProfile { ref mutual_guilds, .. } if mutual_guilds == &vec!["8".to_string()]), "{e:?}");
    assert!(m.find("PUT", "/api/v9/channels/10/messages/250/reactions/%F0%9F%91%8D/@me").is_some());
    assert!(m.find("POST", "/api/v9/channels/10/typing").is_some());

    h.tx.send(SbCmd::Close { logout: false }).await.unwrap();
    ev.until("disconnected", |e| matches!(e, Event::SbState { state: ConnState::Disconnected, .. })).await;
    ev.assert_no_secrets();
}

/// 0.4.0: the requests must match the server's `schemas.json` (it refuses extra or missing fields).
#[tokio::test]
async fn settings_profile_files_and_server_tools() {
    use crate::ipc::{Command, SbFile, Secret};
    let m = mock().await;
    let (tx, mut ev) = setup();
    let h = start(params(m.http_port, PASSWORD), tx).expect("start");
    let send = async |c: Command| h.tx.send(SbCmd::Ui(c)).await.unwrap();
    let sent = |method: &str, path: &str| -> Value { serde_json::from_str(&m.find(method, path).unwrap_or_else(|| panic!("no {method} {path}"))).unwrap() };

    let Event::SbReady { notify, .. } = ev.until("ready", |e| matches!(e, Event::SbReady { .. })).await else { unreachable!() };
    assert_eq!((notify.len(), notify[0].level, notify[0].channels[0].muted, notify[0].channels[0].until), (1, 0, true, None));

    // Mute a server for good, then a channel.
    send(Command::SbNotifyGuild { guild_id: "7".into(), muted: Some(true), minutes: 0, level: None, suppress_everyone: Some(true), suppress_roles: None, hide_muted: None }).await;
    let Event::SbNotify { settings } = ev.until("muted", |e| matches!(e, Event::SbNotify { .. })).await else { unreachable!() };
    assert!(settings.muted && settings.until.is_none() && settings.suppress_everyone && settings.guild_id == "7");
    let b = sent("PATCH", "/api/v9/users/@me/guilds/7/settings");
    assert_eq!(b, json!({"muted": true, "mute_config": {"end_time": 4_102_444_800_000u64, "selected_time_window": -1}, "suppress_everyone": true}));
    m.log.lock().unwrap().clear();
    send(Command::SbNotifyChannel { guild_id: "7".into(), channel_id: "10".into(), muted: false, minutes: 0, until: None, level: 2 }).await;
    let Event::SbNotify { settings } = ev.until("channel", |e| matches!(e, Event::SbNotify { .. })).await else { unreachable!() };
    assert_eq!((settings.channels[0].id.as_str(), settings.channels[0].level, settings.channels[0].muted), ("10", 2, false));
    assert_eq!(
        sent("PATCH", "/api/v9/users/@me/guilds/7/settings"),
        json!({"channel_overrides": {"10": {"channel_id": "10", "muted": false, "mute_config": {"end_time": 0, "selected_time_window": 0}, "message_notifications": 2}}})
    );

    // Profile: a wrong password is reported and nothing else is changed.
    let edit = |username: Option<&str>, password: Option<&str>| Command::SbEditProfile {
        username: username.map(Into::into),
        password: password.map(|p| Secret(p.into())),
        bio: Some("new bio".into()),
        pronouns: Some("they/them".into()),
        accent_color: Some(0x3498db),
        remove_avatar: false,
        remove_banner: true,
    };
    send(edit(Some("newme"), Some("wrong"))).await;
    let e = ev.until("refused", |e| matches!(e, Event::Error { code: "sb_profile_edit", .. })).await;
    assert!(matches!(e, Event::Error { ref message, .. } if message.contains("password")), "{e:?}");
    assert!(m.find("PATCH", "/api/v9/users/@me/profile").is_none());
    send(edit(Some("newme"), None)).await;
    ev.until("password needed", |e| matches!(e, Event::Error { code: "sb_profile_edit", .. })).await;
    send(edit(None, None)).await;
    ev.until("saved", |e| matches!(e, Event::SbDone { op: "sb_profile_edit" })).await;
    assert_eq!(sent("PATCH", "/api/v9/users/@me/profile"), json!({"bio": "new bio", "pronouns": "they/them", "accent_color": 0x3498db, "banner": null}));
    ev.until("fresh profile", |e| matches!(e, Event::SbProfile { bio, .. } if bio == "new bio")).await;

    // Pictures and several files.
    let dir = std::env::temp_dir().join(format!("arkta-sb-many-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let (pic, txt) = (dir.join("pic.png"), dir.join("note.txt"));
    std::fs::write(&pic, png()).unwrap();
    std::fs::write(&txt, b"hello").unwrap();
    let path = |p: &std::path::Path| p.to_string_lossy().into_owned();
    m.log.lock().unwrap().clear();
    send(Command::SbSetPicture { what: "avatar".into(), path: path(&pic), guild_id: None, name: None }).await;
    ev.until("avatar saved", |e| matches!(e, Event::SbDone { op: "sb_profile_edit" })).await;
    assert!(sent("PATCH", "/api/v9/users/@me")["avatar"].as_str().unwrap().starts_with("data:image/jpeg;base64,"));
    send(Command::SbSetPicture { what: "emoji".into(), path: path(&pic), guild_id: Some("7".into()), name: Some("blob".into()) }).await;
    let Event::SbEmojis { emojis, .. } = ev.until("emoji", |e| matches!(e, Event::SbEmojis { .. })).await else { unreachable!() };
    assert_eq!(emojis[0].name, "blob");
    assert!(sent("POST", "/api/v9/guilds/7/emojis")["image"].as_str().unwrap().starts_with("data:image/png"));
    send(Command::SbFilePreview { key: "f:1".into(), path: path(&pic) }).await;
    ev.until("preview", |e| matches!(e, Event::SbAvatar { key, data: Some(_) } if key == "f:1")).await;
    let file = |p: &std::path::Path, spoiler| SbFile { path: path(p), spoiler };
    send(Command::SbSendFiles { channel_id: "10".into(), files: vec![file(&pic, true), file(&txt, false)], body: "two".into(), client_id: Some("m1".into()), reply_to: None }).await;
    ev.until("files sent", |e| matches!(e, Event::SbMessage { client_id: Some(c), .. } if c == "m1")).await;
    let raw = m.find("POST", "/api/v9/channels/10/messages").unwrap();
    assert!(raw.contains("name=\"files[0]\"; filename=\"SPOILER_pic.png\"") && raw.contains("name=\"files[1]\"; filename=\"note.txt\""), "{raw}");
    // One bad file: nothing is sent, and the message says which.
    std::fs::write(&txt, b"").unwrap();
    send(Command::SbSendFiles { channel_id: "10".into(), files: vec![file(&pic, false), file(&txt, false)], body: String::new(), client_id: Some("m2".into()), reply_to: None }).await;
    let e = ev.until("refused", |e| matches!(e, Event::Error { client_id: Some(c), .. } if c == "m2")).await;
    assert!(matches!(e, Event::Error { ref message, .. } if message.contains("note.txt")));
    let _ = std::fs::remove_dir_all(&dir);

    // Nickname, note, time-out.
    send(Command::SbSetNick { guild_id: "7".into(), user_id: "1".into(), nick: " Chief ".into() }).await;
    ev.until("nick", |e| matches!(e, Event::SbMember { member, .. } if member.nick.as_deref() == Some("Chief") && member.roles == ["70"])).await;
    send(Command::SbGetNote { user_id: "2".into() }).await;
    ev.until("note", |e| matches!(e, Event::SbNote { note, .. } if note == "met at the club")).await;
    send(Command::SbTimeout { guild_id: "7".into(), user_id: "2".into(), minutes: 10 }).await;
    ev.until("timed out", |e| matches!(e, Event::SbMember { member, .. } if member.user.id == "2" && member.timed_out_until.is_some())).await;

    // A poll, GIFs, who reacted.
    m.log.lock().unwrap().clear();
    let poll = |answers: &[&str]| Command::SbSendPoll { channel_id: "10".into(), question: "Tea?".into(), answers: answers.iter().map(|a| a.to_string()).collect(), hours: 24, multi: true, client_id: Some("p1".into()) };
    send(poll(&["yes", " "])).await;
    ev.until("too few answers", |e| matches!(e, Event::Error { code: "sb_send_failed", .. })).await;
    send(poll(&["yes", "no"])).await;
    ev.until("poll sent", |e| matches!(e, Event::SbMessage { client_id: Some(c), .. } if c == "p1")).await;
    assert_eq!(
        sent("POST", "/api/v9/channels/10/messages")["poll"],
        json!({"question": {"text": "Tea?"}, "answers": [{"answer_id": 1, "poll_media": {"text": "yes"}}, {"answer_id": 2, "poll_media": {"text": "no"}}],
            "duration": 24, "allow_multiselect": true, "layout_type": 1})
    );
    // Public servers: listed with what the page shows, and joined without an invite.
    send(Command::SbDiscover { offset: 0 }).await;
    let e = ev.until("public servers", |e| matches!(e, Event::SbDiscover { .. })).await;
    let Event::SbDiscover { offset: 0, guilds, more: false, error: None } = e else { panic!("{e:?}") };
    assert_eq!(guilds.len(), 2);
    assert_eq!((guilds[0].name.as_str(), guilds[0].members, guilds[0].online, guilds[0].category.as_deref(), guilds[0].open), ("Gardeners", 1200, 34, Some("Hobbies"), true));
    assert!(!guilds[1].open && guilds[1].description.is_none());
    send(Command::SbJoinGuild { guild_id: "81".into() }).await;
    ev.until("joined a public server", |e| matches!(e, Event::SbGuildJoined { guild_id } if guild_id == "81")).await;
    send(Command::SbJoinGuild { guild_id: "82".into() }).await;
    ev.until("needs an invite", |e| matches!(e, Event::Error { code: "sb_join", message, .. } if message.contains("invite"))).await;
    send(Command::SbDiscover { offset: 24 }).await;
    ev.until("no such list", |e| matches!(e, Event::SbDiscover { offset: 24, error: Some(_), .. })).await;
    send(Command::SbGifs { query: "cat jam".into() }).await;
    ev.until("gifs", |e| matches!(e, Event::SbGifs { gifs, error: None, .. } if gifs.len() == 1)).await;
    send(Command::SbGifs { query: String::new() }).await;
    ev.until("no gif service", |e| matches!(e, Event::SbGifs { error: Some(_), .. })).await;
    send(Command::SbReactors { channel_id: "10".into(), message_id: "250".into(), emoji: "👍".into() }).await;
    ev.until("reactors", |e| matches!(e, Event::SbReactors { users, .. } if users.len() == 1)).await;

    // Filters alone are a search.
    send(Command::SbSearch { guild_id: "7".into(), query: String::new(), channel_id: None, offset: 0, author_id: Some("2".into()), mentions: None, after: Some(1_798_020_000_000), before: None, oldest: true }).await;
    ev.until("found", |e| matches!(e, Event::SbSearch { messages, .. } if messages.len() == 1)).await;
    let asked = m.log.lock().unwrap().iter().find(|(_, p, _)| p.contains("messages/search?")).unwrap().1.clone();
    assert!(asked.contains("author_id=2") && asked.contains("min_id=") && asked.contains("sort_order=asc") && !asked.contains("content"), "{asked}");

    // Running a server.
    send(Command::SbRoleCounts { guild_id: "7".into() }).await;
    ev.until("role counts", |e| matches!(e, Event::SbRoleCounts { total: 1234, counts, .. } if counts["70"] == 56)).await;
    send(Command::SbUpdateRole { guild_id: "7".into(), role_id: "70".into(), name: None, colors: Some(vec![1, 2]), hoist: None, permissions: None }).await;
    ev.until("role", |e| matches!(e, Event::SbRole { .. })).await;
    assert_eq!(sent("PATCH", "/api/v9/guilds/7/roles/70"), json!({"color": 1, "colors": {"primary_color": 1, "secondary_color": 2, "tertiary_color": null}}));
    send(Command::SbUpdateRole { guild_id: "7".into(), role_id: "70".into(), name: None, colors: Some(vec![]), hoist: None, permissions: None }).await;
    ev.until("no colour", |e| matches!(e, Event::Error { code: "sb_role", .. })).await;
    send(Command::SbBans { guild_id: "7".into() }).await;
    ev.until("bans", |e| matches!(e, Event::SbBans { bans, .. } if bans[0].reason.as_deref() == Some("spam"))).await;
    send(Command::SbUnban { guild_id: "7".into(), user_id: "9".into() }).await;
    ev.until("bans again", |e| matches!(e, Event::SbBans { .. })).await;
    assert!(m.find("DELETE", "/api/v9/guilds/7/bans/9").is_some());
    send(Command::SbDeleteInvite { guild_id: "7".into(), code: "AbC-1".into() }).await;
    ev.until("invites", |e| matches!(e, Event::SbInvites { invites, .. } if invites.len() == 1)).await;
    send(Command::SbSessions).await;
    let Event::SbSessions { sessions, .. } = ev.until("devices", |e| matches!(e, Event::SbSessions { .. })).await else { unreachable!() };
    assert!(sessions[0].current, "this connection is recognised by its READY session id");
    send(Command::SbEndSession { id: "c".repeat(64) }).await;
    ev.until("device out", |e| matches!(e, Event::SbSessions { .. })).await;
    assert_eq!(sent("POST", "/api/v9/auth/sessions/logout"), json!({"session_id_hashes": ["c".repeat(64)]}));

    h.tx.send(SbCmd::Close { logout: false }).await.unwrap();
    ev.until("disconnected", |e| matches!(e, Event::SbState { state: ConnState::Disconnected, .. })).await;
    ev.assert_no_secrets();
}

/// Not a test: serves the mock instance for a while, to try the app itself against it.
/// `ARKTA_MOCK_PORTS=<file> cargo test --release serve_mock -- --ignored`; the file gets both ports.
#[tokio::test]
#[ignore]
async fn serve_mock() {
    let m = mock().await;
    let ws = m.ws_port;
    m.log.lock().unwrap().push(("SERVE".into(), String::new(), String::new()));
    if let Ok(f) = std::env::var("ARKTA_MOCK_PORTS") {
        std::fs::write(f, format!("{} {ws}", m.http_port)).unwrap();
    }
    // What was marked read, for whoever runs this (`-- --nocapture`).
    let mut seen = 0;
    for _ in 0..1200 {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let log = m.log.lock().unwrap();
        for (_, p, _) in log[seen..].iter().filter(|(_, p, _)| p.ends_with("/ack")) {
            println!("read: {p}");
        }
        seen = log.len();
    }
}

/// Settings that didn't load must not come back as "no folders" and wipe the real ones.
#[tokio::test]
async fn unknown_folders_are_not_replaced() {
    use crate::ipc::{Command, SbFolder};
    let m = mock().await;
    m.log.lock().unwrap().push(("NO SETTINGS".into(), String::new(), String::new()));
    let (tx, mut ev) = setup();
    let h = start(params(m.http_port, PASSWORD), tx).expect("start");
    ev.until("online", |e| {
        assert!(!matches!(e, Event::SbSettings { .. }), "nothing is known yet");
        matches!(e, Event::SbState { state: ConnState::Online, .. })
    })
    .await;
    m.log.lock().unwrap().retain(|(k, _, _)| k != "NO SETTINGS");
    let set = || SbCmd::Ui(Command::SbSetFolders { folders: vec![SbFolder { id: None, name: None, color: None, guild_ids: vec!["7".into()] }] });
    h.tx.send(set()).await.unwrap();
    ev.until("refused", |e| matches!(e, Event::Error { code: "sb_settings", .. })).await;
    // The refusal asks again; the instance's own folders arrive.
    ev.until("settings", |e| matches!(e, Event::SbSettings { settings } if settings.folders[0].id == Some(4))).await;
    assert!(m.find("PATCH", "/api/v9/users/@me/settings").is_none());
    h.tx.send(set()).await.unwrap();
    ev.until("saved", |e| matches!(e, Event::SbSettings { settings } if settings.folders[0].id.is_none())).await;
}

/// 0.5.0: synced settings and the account page.
#[tokio::test]
async fn status_folders_and_account() {
    use crate::ipc::{Command, SbFolder, Secret};
    let m = mock().await;
    let (tx, mut ev) = setup();
    let h = start(params(m.http_port, PASSWORD), tx).expect("start");
    let send = async |c: Command| h.tx.send(SbCmd::Ui(c)).await.unwrap();
    let sent = |method: &str, path: &str| -> Value { serde_json::from_str(&m.find(method, path).unwrap_or_else(|| panic!("no {method} {path}"))).unwrap() };
    let pw = |p: &str| Secret(p.into());

    // What the instance keeps arrives after READY, and identify already said it.
    let Event::SbSettings { settings } = ev.until("settings", |e| matches!(e, Event::SbSettings { .. })).await else { unreachable!() };
    assert_eq!((settings.custom.unwrap().text.as_str(), settings.folders[0].id, settings.folders[0].color), ("from before", Some(4), Some(255)));
    let said: Value = serde_json::from_str(&m.find("WS", "2 activities").unwrap()).unwrap();
    assert_eq!(said[0]["state"], "from before");
    ev.until("online", |e| matches!(e, Event::SbState { state: ConnState::Online, .. })).await;

    // A custom status that ends by itself.
    let end = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64 + 700;
    send(Command::SbSetCustomStatus { text: " at   lunch ".into(), emoji: Some("🍜".into()), expires_at: Some(end) }).await;
    ev.until("set", |e| matches!(e, Event::SbSettings { settings } if settings.custom.as_ref().is_some_and(|c| c.text == "at lunch"))).await;
    ev.until("ended", |e| matches!(e, Event::SbSettings { settings } if settings.custom.is_none())).await;
    for _ in 0..50 {
        if m.log.lock().unwrap().iter().filter(|(_, p, _)| p == "/api/v9/users/@me/settings").count() >= 3 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(sent("PATCH", "/api/v9/users/@me/settings"), json!({"custom_status": {"text": "at lunch", "emoji_name": "🍜", "expires_at": end}}));
    let said: Vec<String> = m.log.lock().unwrap().iter().filter(|(k, op, _)| k == "WS" && op == "3 activities").map(|(_, _, b)| b.clone()).collect();
    assert_eq!(said.len(), 2);
    assert_eq!(serde_json::from_str::<Value>(&said[0]).unwrap()[0], json!({"name": "Custom Status", "type": 4, "state": "at lunch", "emoji": {"name": "🍜"}}));
    assert_eq!(said[1], "[]");

    // Folders: a server is only ever in one place.
    m.log.lock().unwrap().clear();
    let f = |id: Option<u64>, g: &[&str]| SbFolder { id, name: None, color: None, guild_ids: g.iter().map(|x| x.to_string()).collect() };
    send(Command::SbSetFolders { folders: vec![f(None, &["8"]), f(Some(9), &["7", "8"])] }).await;
    ev.until("folders", |e| matches!(e, Event::SbSettings { settings } if settings.folders.len() == 2 && settings.folders[1].guild_ids == ["7"])).await;

    // The account page.
    send(Command::SbAccount).await;
    let Event::SbAccount { account: Some(a), .. } = ev.until("account", |e| matches!(e, Event::SbAccount { .. })).await else { unreachable!() };
    assert_eq!((a.email.as_deref(), a.discriminator.as_deref(), a.verified, a.mfa, a.keys[0].name.as_str()), (Some("me@example.org"), Some("0042"), true, false, "Blue key"));
    let edit = |email: Option<&str>, tag: Option<&str>, new: Option<&str>, p: Option<&str>| Command::SbEditAccount {
        password: p.map(pw),
        email: email.map(Into::into),
        discriminator: tag.map(Into::into),
        new_password: new.map(pw),
    };
    for bad in [
        edit(Some("nope"), None, None, Some(PASSWORD)),
        edit(None, Some("12"), None, Some(PASSWORD)),
        edit(None, None, Some("short"), Some(PASSWORD)),
        edit(Some("a@b.org"), None, None, None),
        // Deleting needs the username typed out.
        Command::SbCloseAccount { password: pw(PASSWORD), delete: true, confirm: "Me".into() },
    ] {
        send(bad).await;
        ev.until("refused", |e| matches!(e, Event::Error { code: "sb_account", .. })).await;
    }
    assert!(m.find("PATCH", "/api/v9/users/@me").is_none() && m.find("POST", "/api/v9/users/@me/delete").is_none());
    send(Command::SbCloseAccount { password: pw("wrong"), delete: true, confirm: "me".into() }).await;
    let e = ev.until("wrong password", |e| matches!(e, Event::Error { code: "sb_account", .. })).await;
    assert!(matches!(e, Event::Error { ref message, .. } if message == "That password isn't right."), "{e:?}");

    // Two-factor: a secret, then a code from it.
    send(Command::SbMfaSetup).await;
    let Event::SbMfaSetup { secret, qr } = ev.until("setup", |e| matches!(e, Event::SbMfaSetup { .. })).await else { unreachable!() };
    assert!(qr.is_some());
    send(Command::SbMfaEnable { password: pw(PASSWORD), secret, code: "123 456".into() }).await;
    ev.until("codes", |e| matches!(e, Event::SbBackupCodes { codes } if codes == &["aa11bb22"])).await;
    assert_eq!(sent("POST", "/api/v9/users/@me/mfa/totp/enable")["code"], "123456");
    ev.until("two-factor on", |e| matches!(e, Event::SbDone { op: "sb_account" })).await;
    ev.until("account after", |e| matches!(e, Event::SbAccount { account: Some(_), .. })).await;

    // A new password brings a new token, which everything after it uses.
    m.log.lock().unwrap().clear();
    send(edit(None, Some("0777"), Some("a-better-password"), Some(PASSWORD))).await;
    ev.until("changed", |e| matches!(e, Event::SbDone { op: "sb_account" })).await;
    assert_eq!(sent("PATCH", "/api/v9/users/@me"), json!({"discriminator": "0777", "new_password": "a-better-password", "password": PASSWORD}));
    ev.until("account again", |e| matches!(e, Event::SbAccount { account: Some(_), error: None })).await;

    h.tx.send(SbCmd::Close { logout: false }).await.unwrap();
    ev.until("disconnected", |e| matches!(e, Event::SbState { state: ConnState::Disconnected, .. })).await;
    ev.assert_no_secrets();
}

#[tokio::test]
async fn an_instance_that_cannot_compress_is_asked_plainly() {
    let m = mock().await;
    m.log.lock().unwrap().push(("NOPACK".into(), String::new(), String::new()));
    let (tx, mut ev) = setup();
    let _h = start(params(m.http_port, PASSWORD), tx).expect("start");
    ev.until("ready", |e| matches!(e, Event::SbReady { .. })).await;
    let asked: Vec<String> = m.log.lock().unwrap().iter().filter(|(k, p, _)| k == "WS" && p == "compress").map(|(_, _, b)| b.clone()).collect();
    assert_eq!(asked, ["true", "false"]);
}

#[tokio::test]
async fn wake_checks_the_gateway_and_reconnects_a_dead_one() {
    let m = mock().await;
    let (tx, mut ev) = setup();
    let h = start(params(m.http_port, PASSWORD), tx).expect("start");
    ev.until("online", |e| matches!(e, Event::SbState { state: ConnState::Online, .. })).await;
    let beats = || m.log.lock().unwrap().iter().filter(|(k, op, _)| k == "WS" && op == "1").count();

    // A healthy socket: the wake sends a heartbeat at once, it is answered, nothing else happens.
    h.tx.send(SbCmd::Wake).await.unwrap();
    let quiet_until = tokio::time::Instant::now() + Duration::from_secs(7);
    while let Ok(Some(e)) = tokio::time::timeout_at(quiet_until, ev.rx.recv()).await {
        assert!(!matches!(e, Event::SbState { state: ConnState::Reconnecting, .. }), "a healthy socket was dropped");
    }
    // The wake's heartbeat, then the 5 s check's (the regular one is 22 s away).
    assert_eq!(beats(), 2, "heartbeats sent");

    // A socket that died quietly: no answer within the probe, so it reconnects and comes back.
    m.mute.store(true, Ordering::SeqCst);
    let asked = tokio::time::Instant::now();
    h.tx.send(SbCmd::Wake).await.unwrap();
    ev.until("reconnecting", |e| matches!(e, Event::SbState { state: ConnState::Reconnecting, .. })).await;
    assert!(asked.elapsed() < Duration::from_secs(7), "noticed within the probe, not the heartbeat interval");
    m.mute.store(false, Ordering::SeqCst);
    // Woken again while waiting to retry: it reconnects at once.
    h.tx.send(SbCmd::Wake).await.unwrap();
    ev.until("ready again", |e| matches!(e, Event::SbReady { .. })).await;
    ev.until("online again", |e| matches!(e, Event::SbState { state: ConnState::Online, .. })).await;

    h.tx.send(SbCmd::Close { logout: false }).await.unwrap();
    ev.until("disconnected", |e| matches!(e, Event::SbState { state: ConnState::Disconnected, .. })).await;
    ev.assert_no_secrets();
}

#[tokio::test]
async fn a_saved_sign_in_starts_from_what_was_kept() {
    let m = mock().await;
    let account = crate::keychain::sb_account("Me@Example.org", &format!("localhost:{}", m.http_port));
    super::cache::TEST_TOKENS.lock().unwrap().push((account.clone(), TOKEN.into()));
    let saved = || Params { use_saved: true, password: String::new(), ..params(m.http_port, "") };
    let history = || SbCmd::History { channel_id: "10".into(), before: None, around: None };
    let kind = |e: &Event| serde_json::from_str::<Value>(&serde_json::to_string(e).unwrap()).unwrap();

    // The first time there is nothing to show before the instance answers.
    let (tx, mut ev) = setup();
    let h = start(saved(), tx).expect("start");
    ev.until("online", |e| matches!(e, Event::SbState { state: ConnState::Online, .. })).await;
    assert!(!ev.seen.iter().any(|l| l.contains("cached")));
    h.tx.send(history()).await.unwrap();
    ev.until("history", |e| matches!(e, Event::SbHistory { .. })).await;
    assert!(h.kept_history("10").await.is_none(), "never older messages over the instance's own");
    h.tx.send(SbCmd::Close { logout: false }).await.unwrap();
    ev.until("closed", |e| matches!(e, Event::SbState { state: ConnState::Disconnected, .. })).await;
    drop(h);
    tokio::time::sleep(Duration::from_millis(300)).await;

    // The next time, servers and messages are there first; then the instance's.
    let (tx, mut ev) = setup();
    let h = start(saved(), tx).expect("start");
    let first = ev.until("kept servers", |e| matches!(e, Event::Raw(_))).await;
    let first = kind(&first);
    assert_eq!((first["type"].as_str(), first["cached"].as_bool(), first["guilds"][0]["id"].as_str()), (Some("sb_ready"), Some(true), Some("7")));
    let page = kind(&h.kept_history("10").await.expect("kept messages"));
    assert!(page["messages"].as_array().unwrap().iter().any(|x| x["id"] == "300"));
    assert!(!ev.seen.iter().any(|l| l.contains("\"online\",\"user\"")));
    ev.until("ready", |e| matches!(e, Event::SbReady { .. })).await;
    ev.until("online", |e| matches!(e, Event::SbState { state: ConnState::Online, .. })).await;

    // Signing out leaves nothing behind.
    h.tx.send(SbCmd::Close { logout: true }).await.unwrap();
    ev.until("closed", |e| matches!(e, Event::SbState { state: ConnState::Disconnected, .. })).await;
    assert!(h.kept_history("10").await.is_none());
    let (tx, mut ev) = setup();
    let _h = start(saved(), tx).expect("start");
    ev.until("online again", |e| matches!(e, Event::SbState { state: ConnState::Online, .. })).await;
    assert!(!ev.seen.iter().any(|l| l.contains("cached")));
    ev.assert_no_secrets();
}

/// A whole call: join, hear yourself come back as someone else, mute, lose the voice server and
/// get it back, leave. Sound is made up and recorded; the connection is a real one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_voice_call_from_start_to_end() {
    let _turn = devices::TURN.lock().await;
    let played: Arc<Mutex<Vec<i16>>> = Default::default();
    let p = played.clone();
    *devices::FAKE.lock().unwrap() = Some(Arc::new(move || Box::new(audio::fake::Fake { tone: 440.0, played: p.clone(), rate: 48_000 })));
    let m = mock().await;
    let (tx, mut ev) = setup();
    let h = start(params(m.http_port, PASSWORD), tx).expect("start");
    ev.until("online", |e| matches!(e, Event::SbState { state: ConnState::Online, .. })).await;

    // Who is in voice already, with nothing that isn't ours to show.
    let states = ev.until("voice states", |e| matches!(e, Event::SbVoiceStates { .. })).await;
    let Event::SbVoiceStates { states } = states else { unreachable!() };
    assert_eq!((states.len(), states[0].user_id.as_str(), states[0].channel_id.as_deref(), states[0].muted), (1, "2", Some("12"), true));

    let state = |want: &'static str| move |e: &Event| matches!(e, Event::SbVoice { state, .. } if *state == want);
    h.tx.send(SbCmd::Ui(Command::SbVoiceJoin { guild_id: Some("7".into()), channel_id: "12".into(), muted: false, deafened: false, input: None, output: None, volumes: Default::default() })).await.unwrap();
    ev.until("joining", state("joining")).await;
    ev.until("my voice state", |e| matches!(e, Event::SbVoiceState { state } if state.user_id == "1" && state.channel_id.as_deref() == Some("12"))).await;
    let c = ev.until("connected", state("connected")).await;
    let Event::SbVoice { guild_id, channel_id, error, .. } = c else { unreachable!() };
    assert_eq!((guild_id.as_deref(), channel_id.as_deref(), error), (Some("7"), Some("12"), None));

    ev.until("ana speaking", |e| matches!(e, Event::SbSpeaking { user_id, on: true } if user_id == "2")).await;
    // Before that, and maybe even before the connection: you.
    assert!(ev.seen.iter().any(|l| l.contains(r#""sb_speaking","user_id":"1","on":true"#)));
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let hz = {
        let p = played.lock().unwrap();
        audio::fake::pitch(&p[p.len() - 24_000..], 48_000)
    };
    assert!((hz - 440.0).abs() < 15.0, "what comes back is what was said: {hz} Hz");
    assert_eq!(m.voice.speaking.lock().unwrap().last(), Some(&1));

    // Muted: nobody hears you any more, and the instance is told.
    h.tx.send(SbCmd::Ui(Command::SbVoiceMute { muted: true, deafened: false })).await.unwrap();
    ev.until("silence", |e| matches!(e, Event::SbSpeaking { user_id, on: false } if user_id == "2")).await;
    assert!(m.log.lock().unwrap().iter().any(|(_, op, d)| op == "4" && d.contains("\"self_mute\":true") && d.contains("\"12\"")));
    h.tx.send(SbCmd::Ui(Command::SbVoiceMute { muted: false, deafened: false })).await.unwrap();
    ev.until("speaking again", |e| matches!(e, Event::SbSpeaking { user_id, on: true } if user_id == "2")).await;

    // The voice server goes away; the call comes back without being asked.
    m.voice.crashes.store(1, Ordering::SeqCst);
    ev.until("reconnecting", state("reconnecting")).await;
    ev.until("connected again", state("connected")).await;
    assert_eq!(m.voice.calls.load(Ordering::SeqCst), 2);

    // Turned all the way down, she still speaks, but not for you.
    let loud = |p: &Mutex<Vec<i16>>| {
        let p = p.lock().unwrap();
        p[p.len() - 9_600..].iter().map(|s| s.unsigned_abs()).max().unwrap()
    };
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert!(loud(&played) > 1000);
    h.tx.send(SbCmd::Ui(Command::SbVoiceVolume { user_id: "2".into(), percent: 0 })).await.unwrap();
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(loud(&played), 0);

    h.tx.send(SbCmd::Ui(Command::SbVoiceLeave)).await.unwrap();
    let end = ev.until("idle", state("idle")).await;
    assert!(matches!(end, Event::SbVoice { error: None, channel_id: None, .. }));
    ev.until("left", |e| matches!(e, Event::SbVoiceState { state } if state.user_id == "1" && state.channel_id.is_none())).await;
    // Really gone: no more sound arrives.
    tokio::time::sleep(Duration::from_millis(300)).await;
    let n = m.voice.packets.load(Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(m.voice.packets.load(Ordering::SeqCst), n);
    for line in &ev.seen {
        assert!(!line.contains(mock_server::TOKEN) && !line.contains("someone-elses"), "voice token leaked: {line}");
    }
    // A call in a direct message: no server, and the voice server says when the other one goes.
    let dm = Command::SbVoiceJoin { guild_id: None, channel_id: "20".into(), muted: false, deafened: false, input: None, output: None, volumes: [("2".to_string(), 50)].into() };
    m.voice.leaves.store(1, Ordering::SeqCst);
    h.tx.send(SbCmd::Ui(dm)).await.unwrap();
    ev.until("ana picked up", |e| matches!(e, Event::SbVoiceState { state } if state.user_id == "2" && state.channel_id.as_deref() == Some("20") && state.guild_id.is_none())).await;
    let c = ev.until("connected in the conversation", state("connected")).await;
    assert!(matches!(c, Event::SbVoice { guild_id: None, channel_id: Some(c), .. } if c == "20"));
    ev.until("ana speaking there", |e| matches!(e, Event::SbSpeaking { user_id, on: true } if user_id == "2")).await;
    ev.until("ana hung up", |e| matches!(e, Event::SbVoiceState { state } if state.user_id == "2" && state.channel_id.is_none())).await;
    ev.assert_no_secrets();
    *devices::FAKE.lock().unwrap() = None;
}
