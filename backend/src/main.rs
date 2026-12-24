// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! xmpp-core: standalone XMPP backend for the Lynxtron prototype.
//!
//! Protocol: newline-delimited JSON. Commands on stdin, events on stdout.
//! Diagnostics go to stderr and never include credentials or payloads.

mod avatar;
#[cfg(test)]
mod heap;
mod disco;
mod ipc;
mod keychain;
mod muc;
mod notices;
mod plugins;
mod omemo;
mod resolve;
mod sasl_select;
mod session;
mod spacebar;
mod store;
mod tls;
mod voice;

use ipc::{Command, ConnState, Event};
use session::{SessionCmd, SessionHandle};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::mpsc;

/// Describe a command parse error without echoing any input value (the raw
/// line may contain a password). Missing fields and unknown command types are
/// safe to name; everything else is reported by position only.
fn describe_parse_error(e: &serde_json::Error) -> String {
    let msg = e.to_string();
    for prefix in ["missing field `", "unknown variant `"] {
        if let Some(rest) = msg.strip_prefix(prefix)
            && let Some(name) = rest.split('`').next()
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        {
            let what = if prefix.starts_with("missing") {
                "missing field"
            } else {
                "unknown command"
            };
            return format!("Malformed command: {what} `{name}`");
        }
    }
    format!(
        "Malformed command (line {}, column {})",
        e.line(),
        e.column()
    )
}

fn main() {
    // Before the runtime starts any threads (it may set environment variables).
    tls::init();
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("failed to start the async runtime")
        .block_on(run());
}

async fn run() {
    tokio_xmpp::rustls::crypto::aws_lc_rs::default_provider()
        .install_default()
        .expect("failed to install rustls crypto provider");

    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Event>();

    // stdout writer: one JSON object per line, written as it is built (some are several MB).
    // A thread of its own: leaving never has to wait for it.
    let (written, writer) = tokio::sync::oneshot::channel::<()>();
    std::thread::spawn(move || {
        use std::io::Write;
        let mut stdout = std::io::BufWriter::with_capacity(16 << 10, std::io::stdout().lock());
        while let Some(ev) = out_rx.blocking_recv() {
            // XMPP history saved on this computer (when the user keeps it).
            store::observe(&ev);
            // (An event that can't be written leaves a broken line, which the host skips.)
            let _ = serde_json::to_writer(&mut stdout, &ev);
            if stdout.write_all(b"\n").and_then(|()| stdout.flush()).is_err() {
                break;
            }
        }
        let _ = written.send(());
    });

    store::init(out_tx.clone());
    #[cfg(target_os = "android")]
    keychain::android_set_host(Some(out_tx.clone()));
    let _ = out_tx.send(Event::Ready {
        version: env!("CARGO_PKG_VERSION"),
    });

    let mut session: Option<SessionHandle> = None;
    let mut sb: Option<spacebar::SbHandle> = None;
    let mut lines = BufReader::new(tokio::io::stdin()).lines();

    loop {
        let line = match lines.next_line().await {
            Ok(Some(l)) => l,
            // stdin closed: the host went away, shut down.
            Ok(None) | Err(_) => break,
        };
        if line.trim().is_empty() {
            continue;
        }
        let cmd = match serde_json::from_str::<Command>(&line) {
            Ok(c) => c,
            Err(e) => {
                // Report the location only; never echo the raw line, it may
                // contain a password.
                let _ = out_tx.send(Event::error("invalid_input", describe_parse_error(&e)));
                continue;
            }
        };
        match cmd {
            Command::Connect {
                jid,
                password,
                server,
                remember_password,
                use_saved_password,
            } => {
                if let Some(old) = session.take() {
                    let _ = old.tx.send(SessionCmd::Close).await;
                }
                let account = keychain::account_for(&jid);
                let password = if use_saved_password {
                    let a = account.clone();
                    match tokio::task::spawn_blocking(move || keychain::load(&a)).await {
                        Ok(Ok(Some(pw))) => pw,
                        found => {
                            let ev = match found {
                                Ok(Err(msg)) => Event::error("keychain", msg),
                                _ => Event::error(
                                    "no_saved_password",
                                    "There is no saved password for this address. Type it to sign in.",
                                ),
                            };
                            let _ = out_tx.send(ev);
                            let _ = out_tx.send(Event::PasswordSaved { jid: account, saved: false });
                            let _ = out_tx.send(Event::ConnectionState {
                                state: ConnState::Disconnected,
                                jid: None,
                            });
                            continue;
                        }
                    }
                } else {
                    password
                };
                // The user unticked "Remember password": drop any old copy
                // (once the address is known to be valid, below).
                let forget_old = !remember_password && !use_saved_password;
                // Saved only after the server accepts it, so a typo is never kept.
                let save = (remember_password && !use_saved_password).then(|| password.clone());
                match session::start(&jid, password, server, save, out_tx.clone()) {
                    Ok(h) => {
                        session = Some(h);
                        if forget_old {
                            let a = account.clone();
                            if let Ok(Ok(())) = tokio::task::spawn_blocking(move || keychain::forget(&a)).await {
                                let _ = out_tx.send(Event::PasswordSaved { jid: account, saved: false });
                            }
                        }
                    }
                    Err(ev) => {
                        let _ = out_tx.send(ev);
                        let _ = out_tx.send(Event::ConnectionState {
                            state: ConnState::Disconnected,
                            jid: None,
                        });
                    }
                }
            }
            Command::Disconnect => match session.take() {
                Some(h) => {
                    let _ = h.tx.send(SessionCmd::Close).await;
                }
                None => {
                    let _ = out_tx.send(Event::ConnectionState {
                        state: ConnState::Disconnected,
                        jid: None,
                    });
                }
            },
            Command::SendMessage {
                to,
                body,
                client_id,
                replace,
                reply,
            } => {
                let body = body.trim_end().to_string();
                if body.is_empty() {
                    continue;
                }
                match &session {
                    Some(h)
                        if h.tx
                            .send(SessionCmd::Send {
                                to,
                                body,
                                client_id: client_id.clone(),
                                replace,
                                reply,
                            })
                            .await
                            .is_ok() => {}
                    _ => {
                        let _ = out_tx.send(Event::Error {
                            code: "not_connected",
                            message: "Not connected".into(),
                            client_id,
                            room: None,
                            condition: None,
                        });
                    }
                }
            }
            Command::ForgetPassword { jid } => {
                let account = keychain::account_for(&jid);
                let a = account.clone();
                match tokio::task::spawn_blocking(move || keychain::forget(&a)).await {
                    Ok(Ok(())) => {
                        let _ = out_tx.send(Event::PasswordSaved { jid: account, saved: false });
                    }
                    Ok(Err(msg)) => {
                        let _ = out_tx.send(Event::error("keychain", msg));
                    }
                    Err(_) => {
                        let _ = out_tx.send(Event::error("keychain", format!("The {} request failed.", keychain::VAULT)));
                    }
                }
            }
            Command::Ping => {
                let _ = out_tx.send(Event::Pong {
                    version: env!("CARGO_PKG_VERSION"),
                });
            }
            Command::GetPlugins => {
                let _ = out_tx.send(plugins::list(None, None));
            }
            Command::PluginAdd { path } => {
                let _ = out_tx.send(match plugins::add(std::path::Path::new(&path)) {
                    Ok(id) => plugins::list(Some(id), None),
                    Err(e) => plugins::list(None, Some(e)),
                });
            }
            Command::PluginRemove { id } => {
                let _ = out_tx.send(plugins::list(None, plugins::remove(&id).err()));
            }
            Command::GetLicenses => {
                let _ = out_tx.send(Event::Licenses { groups: notices::groups() });
            }
            Command::GetLicenseText { id } => {
                let _ = out_tx.send(Event::LicenseText { id, text: notices::text(id).unwrap_or_default() });
            }
            Command::Wake => {
                // Best effort: a full queue means the session is busy, so not asleep.
                if let Some(h) = &sb {
                    let _ = h.tx.try_send(spacebar::SbCmd::Wake);
                }
                if let Some(h) = &session {
                    let _ = h.tx.try_send(SessionCmd::Wake);
                }
            }
            Command::GetContacts => {
                forward(&session, &out_tx, SessionCmd::GetContacts, None, None).await
            }
            Command::JoinRoom {
                room,
                nick,
                password,
                remember,
                save_password,
            } => {
                let r = Some(room.clone());
                forward(
                    &session,
                    &out_tx,
                    SessionCmd::JoinRoom {
                        room,
                        nick,
                        password,
                        remember,
                        save_password,
                    },
                    None,
                    r,
                )
                .await
            }
            Command::LeaveRoom { room, forget } => {
                let r = Some(room.clone());
                forward(
                    &session,
                    &out_tx,
                    SessionCmd::LeaveRoom { room, forget },
                    None,
                    r,
                )
                .await
            }
            Command::SendRoomMessage {
                room,
                body,
                client_id,
                replace,
                reply,
            } => {
                let body = body.trim_end().to_string();
                if body.is_empty() {
                    continue;
                }
                let (c, r) = (client_id.clone(), Some(room.clone()));
                forward(
                    &session,
                    &out_tx,
                    SessionCmd::SendRoom {
                        room,
                        body,
                        client_id,
                        replace,
                        reply,
                    },
                    c,
                    r,
                )
                .await
            }
            Command::SetAvatar { path } => {
                forward(
                    &session,
                    &out_tx,
                    SessionCmd::SetAvatar { path },
                    None,
                    None,
                )
                .await
            }
            Command::GetAvatar { jid } => {
                forward(&session, &out_tx, SessionCmd::GetAvatar { jid }, None, None).await
            }
            Command::ResolveAddress { jid, request_id } => {
                forward(
                    &session,
                    &out_tx,
                    SessionCmd::ResolveAddress { jid, request_id },
                    None,
                    None,
                )
                .await
            }
            Command::SbConnect {
                instance,
                login,
                password,
                remember,
                use_saved,
            } => {
                if let Some(old) = sb.take() {
                    old.replace().await;
                }
                let p = spacebar::Params {
                    instance,
                    login,
                    password,
                    remember,
                    use_saved,
                    keychain: true,
                };
                match spacebar::start(p, out_tx.clone()) {
                    Ok(h) => sb = Some(h),
                    Err(ev) => {
                        let _ = out_tx.send(ev);
                        let _ = out_tx.send(Event::SbState {
                            state: ConnState::Disconnected,
                            user: None,
                            instance: None,
                        });
                    }
                }
            }
            Command::SbMfa { code } => {
                sb_forward(&sb, &out_tx, spacebar::SbCmd::Mfa(code)).await;
            }
            Command::SbDisconnect { forget } => match sb.take() {
                Some(h) => {
                    let _ = h.tx.send(spacebar::SbCmd::Close { logout: forget }).await;
                }
                None => {
                    let _ = out_tx.send(Event::SbState {
                        state: ConnState::Disconnected,
                        user: None,
                        instance: None,
                    });
                }
            },
            Command::SbForgetToken { instance, login } => {
                let key = spacebar::api::parse_instance(&instance).map(|o| o.key).unwrap_or(instance);
                let account = keychain::sb_account(&login, &key);
                if let Some(h) = &sb {
                    h.forget(&account);
                }
                let forget = move || {
                    spacebar::cache::forget(&account);
                    keychain::sb_forget(&account)
                };
                match tokio::task::spawn_blocking(forget).await {
                    Ok(Ok(())) => {
                        let _ = out_tx.send(Event::SbTokenSaved {
                            instance: key,
                            login: login.trim().to_lowercase(),
                            saved: false,
                        });
                    }
                    Ok(Err(msg)) => {
                        let _ = out_tx.send(Event::error("sb_keychain", msg));
                    }
                    Err(_) => {
                        let _ = out_tx.send(Event::error("sb_keychain", format!("The {} request failed.", keychain::VAULT)));
                    }
                }
            }
            Command::SbSend {
                channel_id,
                body,
                client_id,
                reply_to,
            } => {
                let body = body.trim_end().to_string();
                if body.is_empty() {
                    continue;
                }
                let c = client_id.clone();
                if !sb_forward(
                    &sb,
                    &out_tx,
                    spacebar::SbCmd::Send {
                        channel_id: channel_id.clone(),
                        body,
                        client_id,
                        reply_to,
                    },
                )
                .await
                {
                    let _ = out_tx.send(Event::Error {
                        code: "sb_send_failed",
                        message: "Not signed in to Spacebar.".into(),
                        client_id: c,
                        room: Some(channel_id),
                        condition: None,
                    });
                }
            }
            Command::SbHistory { channel_id, before, around } => {
                // The newest messages from last time show while the instance's are on their way.
                if before.is_none()
                    && around.is_none()
                    && let Some(h) = &sb
                    && let Some(ev) = h.kept_history(&channel_id).await
                {
                    let _ = out_tx.send(ev);
                }
                sb_forward(&sb, &out_tx, spacebar::SbCmd::History { channel_id, before, around }).await;
            }
            Command::SbMembers { guild_id, channel_id, start } => {
                sb_forward(&sb, &out_tx, spacebar::SbCmd::Members { guild_id, channel_id, start }).await;
            }
            Command::SbProfile { user_id, guild_id } => {
                sb_forward(&sb, &out_tx, spacebar::SbCmd::Profile { user_id, guild_id }).await;
            }
            Command::SbCreateInvite { channel_id, max_age, max_uses } => {
                sb_forward(&sb, &out_tx, spacebar::SbCmd::CreateInvite { channel_id, max_age, max_uses }).await;
            }
            Command::SbLeaveGuild { guild_id } => {
                sb_forward(&sb, &out_tx, spacebar::SbCmd::LeaveGuild { guild_id }).await;
            }
            Command::SbUpdateGuild { guild_id, name, description } => {
                sb_forward(&sb, &out_tx, spacebar::SbCmd::UpdateGuild { guild_id, name, description }).await;
            }
            Command::SbOpenDm { user_id } => {
                sb_forward(&sb, &out_tx, spacebar::SbCmd::OpenDm { user_id }).await;
            }
            cmd @ (Command::SbSendFiles { .. } | Command::SbSendPoll { .. }) => {
                let (client_id, room) = match &cmd {
                    Command::SbSendFiles { client_id, channel_id, .. } | Command::SbSendPoll { client_id, channel_id, .. } => (client_id.clone(), Some(channel_id.clone())),
                    _ => (None, None),
                };
                if !sb_forward(&sb, &out_tx, spacebar::SbCmd::Ui(cmd)).await {
                    let _ = out_tx.send(Event::Error { code: "sb_send_failed", message: "Not signed in to Spacebar.".into(), client_id, room, condition: None });
                }
            }
            cmd @ (Command::SbEdit { .. }
            | Command::SbNotifyGuild { .. }
            | Command::SbNotifyChannel { .. }
            | Command::SbEditProfile { .. }
            | Command::SbSetPicture { .. }
            | Command::SbSetNick { .. }
            | Command::SbGetNote { .. }
            | Command::SbSetNote { .. }
            | Command::SbFilePreview { .. }
            | Command::SbGifs { .. }
            | Command::SbDiscover { .. }
            | Command::SbJoinGuild { .. }
            | Command::SbReactors { .. }
            | Command::SbTimeout { .. }
            | Command::SbBans { .. }
            | Command::SbUnban { .. }
            | Command::SbInvites { .. }
            | Command::SbDeleteInvite { .. }
            | Command::SbRenameEmoji { .. }
            | Command::SbDeleteEmoji { .. }
            | Command::SbSessions
            | Command::SbEndSession { .. }
            | Command::SbDelete { .. }
            | Command::SbReact { .. }
            | Command::SbTyping { .. }
            | Command::SbMedia { .. }
            | Command::SbFriendRequest { .. }
            | Command::SbSetRelationship { .. }
            | Command::SbRemoveRelationship { .. }
            | Command::SbJoinInvite { .. }
            | Command::SbCreateGuild { .. }
            | Command::SbCreateChannel { .. }
            | Command::SbUpdateChannel { .. }
            | Command::SbDeleteChannel { .. }
            | Command::SbCreateRole { .. }
            | Command::SbUpdateRole { .. }
            | Command::SbRoleCounts { .. }
            | Command::SbDeleteRole { .. }
            | Command::SbMemberRole { .. }
            | Command::SbCreateThread { .. }
            | Command::SbVote { .. }
            | Command::SbSetStatus { .. }
            | Command::SbVoiceJoin { .. }
            | Command::SbVoiceLeave
            | Command::SbVoiceMute { .. }
            | Command::SbVoiceVolume { .. }
            | Command::SbVoiceUse { .. }
            | Command::SbSetCustomStatus { .. }
            | Command::SbSetFolders { .. }
            | Command::SbAccount
            | Command::SbEditAccount { .. }
            | Command::SbMfaSetup
            | Command::SbMfaEnable { .. }
            | Command::SbMfaDisable { .. }
            | Command::SbBackupCodes { .. }
            | Command::SbRemoveKey { .. }
            | Command::SbCloseAccount { .. }
            | Command::SbGroupDm { .. }
            | Command::SbAck { .. }
            | Command::SbAckBulk { .. }
            | Command::SbMentions { .. }
            | Command::SbPins { .. }
            | Command::SbPin { .. }
            | Command::SbKick { .. }
            | Command::SbBan { .. }
            | Command::SbSearch { .. }
            | Command::SbDeleteGuild { .. }
            | Command::SbArchiveThread { .. }
            | Command::SbSetOverwrite { .. }
            | Command::SbDeleteOverwrite { .. }) => {
                // Typing and image fetches are silent when signed out.
                let quiet = matches!(cmd, Command::SbTyping { .. } | Command::SbMedia { .. } | Command::SbFilePreview { .. } | Command::SbGetNote { .. });
                if quiet {
                    if let Some(h) = &sb {
                        let _ = h.tx.send(spacebar::SbCmd::Ui(cmd)).await;
                    }
                } else {
                    sb_forward(&sb, &out_tx, spacebar::SbCmd::Ui(cmd)).await;
                }
            }
            Command::AnswerSubscription { jid, accept } => {
                forward(
                    &session,
                    &out_tx,
                    SessionCmd::AnswerSubscription { jid, accept },
                    None,
                    None,
                )
                .await
            }
            Command::DiscoverRooms { service } => {
                forward(
                    &session,
                    &out_tx,
                    SessionCmd::DiscoverRooms { service },
                    None,
                    None,
                )
                .await
            }
            Command::SetPresence { show, status } => {
                forward(&session, &out_tx, SessionCmd::SetPresence { show, status }, None, None).await
            }
            Command::AddContact { jid, name } => {
                forward(&session, &out_tx, SessionCmd::AddContact { jid, name }, None, None).await
            }
            Command::RenameContact { jid, name } => {
                forward(&session, &out_tx, SessionCmd::RenameContact { jid, name }, None, None).await
            }
            Command::RemoveContact { jid } => {
                forward(&session, &out_tx, SessionCmd::RemoveContact { jid }, None, None).await
            }
            Command::ChatState { to, state } => {
                forward(&session, &out_tx, SessionCmd::ChatState { to, state }, None, None).await
            }
            Command::LoadHistory { jid, before } => {
                forward(&session, &out_tx, SessionCmd::LoadHistory { jid, before }, None, None).await
            }
            // ---- XMPP second round: owned by the XMPP work (session/extras.rs, store.rs) ----
            cmd @ (Command::HistorySettings { .. } | Command::ClearHistory) => store::on_command(cmd, &out_tx),
            Command::CallSettings { noise, sounds } => {
                voice::NOISE.store(noise, std::sync::atomic::Ordering::Relaxed);
                voice::SOUNDS.store(sounds, std::sync::atomic::Ordering::Relaxed);
            }
            Command::CallRing { tone, output } => {
                let tone = match tone.as_deref() {
                    Some("in") => Some(voice::audio::Tone::Ring),
                    Some("out") => Some(voice::audio::Tone::Ringback),
                    _ => None,
                };
                voice::ring(tone, output);
            }
            // Both platforms' calls use the same ones. Asking the system can take a moment.
            Command::SbVoiceDevices => {
                let out = out_tx.clone();
                tokio::task::spawn_blocking(move || {
                    let (inputs, outputs) = voice::devices::list();
                    let _ = out.send(Event::SbVoiceDevices { inputs, outputs });
                });
            }
            Command::MediaSettings { any_site } => spacebar::api::set_media_any_site(any_site),
            Command::CacheSettings { keep } => spacebar::cache::set_on(keep),
            Command::SbCache { clear } => {
                let out = out_tx.clone();
                tokio::task::spawn_blocking(move || {
                    if clear {
                        spacebar::cache::clear_all();
                    }
                    let _ = out.send(Event::SbCache { bytes: spacebar::cache::size() });
                });
            }
            #[cfg(target_os = "android")]
            Command::HostSecrets { items } => keychain::android_seed(items),
            #[cfg(not(target_os = "android"))]
            Command::HostSecrets { .. } => {}
            cmd @ (Command::SendFile { .. }
            | Command::GetMedia { .. }
            | Command::SendReaction { .. }
            | Command::Retract { .. }
            | Command::InviteToRoom { .. }
            | Command::Moderate { .. }
            | Command::SetSubject { .. }
            | Command::XCallStart { .. }
            | Command::XCallAnswer { .. }
            | Command::XCallEnd
            | Command::XCallMute { .. }
            | Command::XCallUse { .. }
            | Command::OmemoChat { .. }
            | Command::OmemoSet { .. }
            | Command::OmemoTrust { .. }) => {
                let quiet = matches!(cmd, Command::GetMedia { .. } | Command::OmemoChat { .. });
                let c = if let Command::SendFile { client_id, .. } = &cmd { client_id.clone() } else { None };
                if quiet {
                    if let Some(h) = &session {
                        let _ = h.tx.send(SessionCmd::Extra(cmd)).await;
                    } else if let Command::GetMedia { key, .. } = cmd {
                        let _ = out_tx.send(Event::Media { key, data: None });
                    }
                } else {
                    forward(&session, &out_tx, SessionCmd::Extra(cmd), c, None).await
                }
            }
        }
    }

    if let Some(h) = sb.take() {
        let _ = h.tx.send(spacebar::SbCmd::Close { logout: false }).await;
    }
    if let Some(h) = session.take() {
        let _ = h.tx.send(SessionCmd::Close).await;
        // Give the session a moment to send </stream:stream>.
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    }
    // The history thread holds a sender too: stop it (it writes what's pending)
    // so the writer sees the channel close and finishes.
    let _ = tokio::task::spawn_blocking(store::shutdown).await;
    #[cfg(target_os = "android")]
    keychain::android_set_host(None);
    drop(out_tx);
    // Never hang on exit, whatever else still holds a sender.
    let _ = tokio::time::timeout(std::time::Duration::from_secs(3), writer).await;
}

/// Hand a command to the Spacebar session. Returns false (after reporting
/// `sb_not_connected` for commands other than sends) when there is none.
async fn sb_forward(
    sb: &Option<spacebar::SbHandle>,
    out: &mpsc::UnboundedSender<Event>,
    cmd: spacebar::SbCmd,
) -> bool {
    let is_send = matches!(cmd, spacebar::SbCmd::Send { .. } | spacebar::SbCmd::Ui(Command::SbSendFiles { .. } | Command::SbSendPoll { .. }));
    if let Some(h) = sb
        && h.tx.send(cmd).await.is_ok()
    {
        return true;
    }
    if !is_send {
        let _ = out.send(Event::error("sb_not_connected", "Not signed in to Spacebar."));
    }
    false
}

/// Hand a command to the live session, or report `not_connected`.
async fn forward(
    session: &Option<SessionHandle>,
    out: &mpsc::UnboundedSender<Event>,
    cmd: SessionCmd,
    client_id: Option<String>,
    room: Option<String>,
) {
    let cmd = match session {
        Some(h) => match h.tx.send(cmd).await {
            Ok(()) => return,
            Err(e) => e.0,
        },
        None => cmd,
    };
    let Some(ev) = cmd.offline_event("Not connected") else {
        return;
    };
    let ev = match ev {
        Event::Error { code, message, .. } => Event::Error {
            code,
            message,
            client_id,
            room,
            condition: None,
        },
        other => other,
    };
    let _ = out.send(ev);
}

#[cfg(test)]
mod parse_error_tests {
    use super::describe_parse_error;
    use crate::ipc::Command;

    fn err(line: &str) -> String {
        describe_parse_error(
            &serde_json::from_str::<Command>(line)
                .err()
                .expect("must fail"),
        )
    }

    #[test]
    fn names_missing_field() {
        assert_eq!(
            err(r#"{"type":"join_room","room":"a@b"}"#),
            "Malformed command: missing field `nick`"
        );
    }

    #[test]
    fn never_echoes_values() {
        let m = err(r#"{"type":"connect","jid":"a@b","password":12345678}"#);
        assert!(!m.contains("12345678"), "{m}");
        let m = err(r#"{"type":"join_room","room":"a@b","nick":"n","password":["hunter2"]}"#);
        assert!(!m.contains("hunter2"), "{m}");
    }
}
