// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! XMPP message history saved on this computer, so conversations are there
//! again after a restart. Off until the UI sends `history_settings {keep: true}`.
//!
//! Layout: `<app data>/history/<account>/<conversation>.ark`, where both
//! names are SHA-1 hex of the address (no address ever becomes a path). Each
//! file is sealed with AES-256-GCM (`ARKH1`, a random 96-bit nonce, then the
//! ciphertext; the file's name is the associated data, so files can't be
//! swapped between conversations). Inside, the first line says which
//! conversation it is and every other line is one `SavedMsg`. The key is 32
//! random bytes kept in the Keychain (macOS) or the Android Keystore (through
//! the host), never on disk. Without it nothing is written. Plain `.jsonl`
//! files from before 0.2.0 are sealed and removed at the next sign-in.
//! Directories are 0700 and files 0600. Passwords are never here. What is kept
//! of Spacebar is separate: `spacebar/cache.rs`.
//!
//! The store sees every event on its way to the UI (`observe`) and keeps what
//! belongs to the signed-in XMPP account. All file work runs on one thread.

use crate::ipc::{Command, ConnState, Event, HistoryItem, SavedMsg};
use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::sync::mpsc as smpsc;
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

/// Messages kept per conversation (newest).
pub const KEEP: usize = 500;
/// Messages sent to the UI per conversation after sign-in.
pub const EMIT: usize = 50;
/// Conversations sent to the UI after sign-in (most recently changed).
pub const EMIT_CONVERSATIONS: usize = 100;
/// How long changes wait before they're written (they're batched).
const FLUSH_EVERY: Duration = Duration::from_secs(2);
/// Conversations untouched this long leave memory (they stay on disk).
const EVICT_AFTER: Duration = Duration::from_secs(60);

/// The first line of a conversation file.
#[derive(Serialize, Deserialize)]
struct Header {
    chat: String,
    room: bool,
}

/// What the store thread is asked to do.
enum Op {
    Stop,
    Keep(bool),
    Clear,
    Online(String),
    Ev(Box<Event>),
}

static TX: OnceLock<smpsc::Sender<Op>> = OnceLock::new();
static THREAD: std::sync::Mutex<Option<std::thread::JoinHandle<()>>> = std::sync::Mutex::new(None);

/// Start the store thread. `out` carries `cached` events (and problems) to the UI.
pub fn init(out: mpsc::UnboundedSender<Event>) {
    let Some(root) = default_root() else { return };
    let (tx, rx) = smpsc::channel();
    if TX.set(tx).is_err() {
        return;
    }
    let handle = std::thread::Builder::new()
        .name("history".into())
        .spawn(move || Store::new(root).run(rx, out))
        .ok();
    if let Ok(mut t) = THREAD.lock() {
        *t = handle;
    }
}

/// Write what's pending and end the store thread, dropping its event sender
/// (blocking; at most a moment).
pub fn shutdown() {
    send(Op::Stop);
    let handle = THREAD.lock().ok().and_then(|mut t| t.take());
    if let Some(h) = handle {
        let _ = h.join();
    }
}

fn default_root() -> Option<PathBuf> {
    data_root().map(|d| d.join("history"))
}

/// Arkta's data folder (history, OMEMO keys).
pub fn data_root() -> Option<PathBuf> {
    // The Android app passes its private files folder (there is no HOME).
    if let Some(dir) = std::env::var_os("ARKTA_DATA_DIR").map(PathBuf::from).filter(|p| p.is_absolute()) {
        return Some(dir);
    }
    if cfg!(windows) {
        // Not the roaming folder: history and device keys belong to this computer.
        return std::env::var_os("LOCALAPPDATA").map(PathBuf::from).filter(|p| p.is_absolute()).map(|d| d.join("Arkta"));
    }
    let home = std::env::var_os("HOME").map(PathBuf::from)?;
    let base = if cfg!(target_os = "macos") {
        home.join("Library").join("Application Support").join("Arkta")
    } else {
        std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".local").join("share")).join("arkta")
    };
    Some(base)
}

fn send(op: Op) {
    if let Some(tx) = TX.get() {
        let _ = tx.send(op);
    }
}

/// `history_settings` and `clear_history`, which work signed in or not.
pub fn on_command(cmd: Command, _out: &mpsc::UnboundedSender<Event>) {
    match cmd {
        Command::HistorySettings { keep } => send(Op::Keep(keep)),
        Command::ClearHistory => send(Op::Clear),
        _ => {}
    }
}

/// Every event on its way to the UI: keep the XMPP messages.
pub fn observe(ev: &Event) {
    let Some(tx) = TX.get() else { return };
    let op = match ev {
        Event::ConnectionState { state: ConnState::Online, jid: Some(j) } => Op::Online(bare(j).to_string()),
        Event::MessageReceived { .. }
        | Event::MessageSent { .. }
        | Event::RoomMessage { .. }
        | Event::History { .. }
        | Event::Reactions { .. }
        | Event::Retracted { .. } => Op::Ev(Box::new(ev.clone())),
        _ => return,
    };
    let _ = tx.send(op);
}

fn bare(j: &str) -> &str {
    j.split('/').next().unwrap_or(j)
}

fn hash(s: &str) -> String {
    // The label predates the rename to Arkta; changing it would orphan saved history.
    let d = Sha1::digest(format!("rel\u{61}y-history:{}", s.to_lowercase()).as_bytes());
    d.iter().map(|b| format!("{b:02x}")).collect()
}

struct Conv {
    room: bool,
    msgs: Vec<SavedMsg>,
    dirty: bool,
    touched: Instant,
}

/// The history key: not looked for yet, ready, or not available (nothing is written then).
enum Key {
    Unloaded,
    Ready(LessSafeKey),
    Missing,
}

pub struct Store {
    root: PathBuf,
    keep: bool,
    account: Option<String>,
    convs: HashMap<String, Conv>,
    key: Key,
    /// Where the key comes from (the Keychain or Keystore; tests give one).
    load_key: fn() -> Result<[u8; 32], String>,
    /// Said once per run that history can't be saved.
    told: bool,
}

const MAGIC: &[u8] = b"ARKH1";

/// The device's history key from the Keychain/Keystore, made and saved there the first time.
/// A key that can't be read (as opposed to one that isn't there) is an error: a new one would
/// make everything already saved unreadable.
fn keychain_key() -> Result<[u8; 32], String> {
    let b64 = base64::engine::general_purpose::STANDARD;
    if let Some(saved) = crate::keychain::history_key_load()? {
        let bytes = b64.decode(saved.trim()).map_err(|_| "The saved history key is damaged.".to_string())?;
        return bytes.try_into().map_err(|_| "The saved history key is damaged.".to_string());
    }
    let mut k = [0u8; 32];
    aws_lc_rs::rand::fill(&mut k).map_err(|_| "Could not make a history key.".to_string())?;
    crate::keychain::history_key_store(&b64.encode(k))?;
    Ok(k)
}

fn aad(name: &str) -> Vec<u8> {
    format!("arkta-history-v1:{name}").into_bytes()
}

pub fn seal(key: &LessSafeKey, name: &str, plain: Vec<u8>) -> Option<Vec<u8>> {
    let mut nonce = [0u8; NONCE_LEN];
    aws_lc_rs::rand::fill(&mut nonce).ok()?;
    let mut data = plain;
    key.seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::from(aad(name)), &mut data).ok()?;
    let mut out = Vec::with_capacity(MAGIC.len() + NONCE_LEN + data.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&data);
    Some(out)
}

pub fn open(key: &LessSafeKey, name: &str, sealed: &[u8]) -> Option<String> {
    let rest = sealed.strip_prefix(MAGIC)?;
    if rest.len() < NONCE_LEN {
        return None;
    }
    let (n, ct) = rest.split_at(NONCE_LEN);
    let nonce = Nonce::try_assume_unique_for_key(n).ok()?;
    let mut buf = ct.to_vec();
    let plain = key.open_in_place(nonce, Aad::from(aad(name)), &mut buf).ok()?;
    String::from_utf8(plain.to_vec()).ok()
}

/// Same message? (By id, archive id, room id, or same text from the same side within two minutes.)
#[allow(clippy::too_many_arguments)]
fn same(m: &SavedMsg, id: Option<&str>, aid: Option<&str>, sid: Option<&str>, own: bool, sender: &str, body: &str, ts: u64) -> bool {
    (aid.is_some() && m.aid.as_deref() == aid)
        || (sid.is_some() && m.sid.as_deref() == sid)
        || (id.is_some() && m.id.as_deref() == id && m.own == own)
        || (m.own == own && m.sender == sender && m.body == body && m.ts.abs_diff(ts) < 120_000)
}

impl Store {
    pub fn new(root: PathBuf) -> Self {
        Store { root, keep: false, account: None, convs: HashMap::new(), key: Key::Unloaded, load_key: keychain_key, told: false }
    }

    /// The key, looked for once (this can show a Keychain prompt, so only when history is kept).
    fn key(&mut self) -> Option<&LessSafeKey> {
        if matches!(self.key, Key::Unloaded) {
            self.key = match (self.load_key)().ok().and_then(|k| UnboundKey::new(&AES_256_GCM, &k).ok()) {
                Some(k) => Key::Ready(LessSafeKey::new(k)),
                None => Key::Missing,
            };
        }
        match &self.key {
            Key::Ready(k) => Some(k),
            _ => None,
        }
    }

    /// Seal the plain files left from before encryption, then remove them.
    fn seal_old_files(&mut self, dir: &Path) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        let old: Vec<PathBuf> = entries.filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "jsonl")).collect();
        let Some(key) = self.key() else { return };
        for p in old {
            let Some(name) = p.file_stem().and_then(|n| n.to_str()).map(str::to_string) else { continue };
            let Some((h, msgs)) = std::fs::read_to_string(&p).ok().and_then(|t| parse(&t)) else { continue };
            if write_file(&dir.join(format!("{name}.ark")), key, &name, &h, &msgs).is_ok() {
                let _ = std::fs::remove_file(&p);
            }
        }
    }

    fn run(mut self, rx: smpsc::Receiver<Op>, out: mpsc::UnboundedSender<Event>) {
        let mut last_flush = Instant::now();
        loop {
            match rx.recv_timeout(FLUSH_EVERY) {
                Ok(Op::Stop) => {
                    self.flush();
                    return;
                }
                Ok(Op::Keep(k)) => self.set_keep(k),
                Ok(Op::Clear) => {
                    if let Err(e) = self.clear() {
                        let _ = out.send(Event::error("history", e));
                    }
                }
                Ok(Op::Online(acct)) => {
                    for ev in self.sign_in(&acct) {
                        let _ = out.send(ev);
                    }
                }
                Ok(Op::Ev(ev)) => self.apply(*ev),
                Err(smpsc::RecvTimeoutError::Timeout) => {}
                Err(smpsc::RecvTimeoutError::Disconnected) => {
                    self.flush();
                    return;
                }
            }
            if last_flush.elapsed() >= FLUSH_EVERY {
                self.flush();
                self.evict();
                last_flush = Instant::now();
            }
        }
    }

    pub fn set_keep(&mut self, keep: bool) {
        if !keep {
            // Stop: what is already saved stays until it's deleted.
            self.flush();
            self.convs.clear();
        }
        self.keep = keep;
    }

    /// Delete everything saved, for every account.
    pub fn clear(&mut self) -> Result<(), String> {
        self.convs.clear();
        match std::fs::remove_dir_all(&self.root) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("Could not delete the saved XMPP history.".into()),
        }
    }

    fn account_dir(&self) -> Option<PathBuf> {
        self.account.as_ref().map(|a| self.root.join(hash(a)))
    }

    /// Signed in as `acct`: the saved conversations to show (newest messages of each).
    pub fn sign_in(&mut self, acct: &str) -> Vec<Event> {
        if self.account.as_deref() != Some(acct) {
            self.flush();
            self.convs.clear();
            self.account = Some(acct.to_string());
        }
        if !self.keep {
            return vec![];
        }
        let Some(dir) = self.account_dir() else { return vec![] };
        if self.key().is_none() {
            if self.told {
                return vec![];
            }
            self.told = true;
            return vec![Event::error(
                "history",
                "Saved history is off for now: Arkta couldn't get its encryption key from this device's secure storage.",
            )];
        }
        self.seal_old_files(&dir);
        let Ok(entries) = std::fs::read_dir(&dir) else { return vec![] };
        let mut files: Vec<(std::time::SystemTime, PathBuf)> = entries
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|x| x == "ark"))
            .filter_map(|p| Some((std::fs::metadata(&p).ok()?.modified().ok()?, p)))
            .collect();
        files.sort_by_key(|f| std::cmp::Reverse(f.0));
        files.truncate(EMIT_CONVERSATIONS);
        let mut out = Vec::new();
        let Some(key) = self.key() else { return vec![] };
        for (_, p) in files {
            if let Some((h, msgs)) = read_file(&p, key) {
                let start = msgs.len().saturating_sub(EMIT);
                out.push(Event::Cached { jid: h.chat, room: h.room, messages: msgs[start..].to_vec() });
            }
        }
        out
    }

    fn conv(&mut self, chat: &str, room: bool) -> Option<&mut Conv> {
        let dir = self.account_dir()?;
        if !self.convs.contains_key(chat) {
            let path = dir.join(format!("{}.ark", hash(chat)));
            let key = self.key()?;
            let (room, msgs) = read_file(&path, key).map(|(h, m)| (h.room, m)).unwrap_or((room, vec![]));
            self.convs.insert(chat.to_string(), Conv { room, msgs, dirty: false, touched: Instant::now() });
        }
        let c = self.convs.get_mut(chat)?;
        c.touched = Instant::now();
        Some(c)
    }

    /// Only touch a conversation already saved or loaded (reactions, retractions).
    fn existing(&mut self, chat: &str) -> Option<&mut Conv> {
        let dir = self.account_dir()?;
        if !self.convs.contains_key(chat) && !dir.join(format!("{}.ark", hash(chat))).exists() {
            return None;
        }
        self.conv(chat, false)
    }

    pub fn apply(&mut self, ev: Event) {
        if !self.keep || self.account.is_none() {
            return;
        }
        match ev {
            Event::MessageReceived { id, from, body, timestamp, own, replace, reply, attachment, muc_pm, e2ee, .. } => {
                let chat = if muc_pm { from } else { bare(&from).to_string() };
                let sender = if own { self.account.clone().unwrap_or_default() } else { chat.clone() };
                self.add(&chat, false, SavedMsg { id, sender, own, body, ts: timestamp, reply, attachment, e2ee, ..Default::default() }, replace);
            }
            Event::MessageSent { id, to, body, timestamp, attachment, replace, reply, e2ee, .. } => {
                let sender = self.account.clone().unwrap_or_default();
                self.add(&to, false, SavedMsg { id: Some(id), sender, own: true, body, ts: timestamp, reply, attachment, e2ee, ..Default::default() }, replace);
            }
            Event::RoomMessage { room, nick, body, sid, occupant_id, replace, reply, attachment, id, timestamp, own, .. } => {
                self.add(&room, true, SavedMsg { id, sid, occ: occupant_id, sender: nick, own, body, ts: timestamp, reply, attachment, ..Default::default() }, replace);
            }
            Event::History { jid, messages, room, .. } => self.add_history(&jid, room, messages),
            Event::Reactions { chat, sender, id, emojis, .. } => {
                let Some(c) = self.existing(&chat) else { return };
                let room = c.room;
                if let Some(m) = c.msgs.iter_mut().rev().find(|m| if room { m.sid.as_deref() == Some(&id) } else { m.id.as_deref() == Some(&id) }) {
                    if emojis.is_empty() {
                        m.reactions.remove(&sender);
                    } else {
                        m.reactions.insert(sender, emojis);
                    }
                    c.dirty = true;
                }
            }
            Event::Retracted { chat, sender, id, occupant_id, .. } => {
                let Some(c) = self.existing(&chat) else { return };
                let room = c.room;
                if let Some(m) = c.msgs.iter_mut().rev().find(|m| {
                    (if room { m.sid.as_deref() == Some(&id) } else { m.id.as_deref() == Some(&id) })
                        && m.sender == sender
                        && (m.occ.is_none() || occupant_id.is_none() || m.occ == occupant_id)
                }) {
                    m.retracted = true;
                    m.body.clear();
                    m.attachment = None;
                    m.reactions.clear();
                    m.reply = None;
                    c.dirty = true;
                }
            }
            _ => {}
        }
    }

    fn add(&mut self, chat: &str, room: bool, m: SavedMsg, replace: Option<String>) {
        if chat.is_empty() {
            return;
        }
        let Some(c) = self.conv(chat, room) else { return };
        if let Some(r) = replace
            && let Some(t) = c.msgs.iter_mut().rev().find(|x| x.id.as_deref() == Some(&r) && x.own == m.own && x.sender == m.sender)
        {
            t.body = m.body;
            t.edited = true;
            c.dirty = true;
            return;
        }
        // A copy we have (the room's echo of our message, a carbon): fill in what it adds.
        if let Some(x) = c.msgs.iter_mut().rev().take(200).find(|x| same(x, m.id.as_deref(), m.aid.as_deref(), m.sid.as_deref(), m.own, &m.sender, &m.body, m.ts)) {
            if x.sid.is_none() && m.sid.is_some() {
                x.sid = m.sid;
                c.dirty = true;
            }
            if x.attachment.is_none() && m.attachment.is_some() {
                x.attachment = m.attachment;
                c.dirty = true;
            }
            return;
        }
        insert_sorted(&mut c.msgs, m);
        if c.msgs.len() > KEEP {
            let cut = c.msgs.len() - KEEP;
            c.msgs.drain(..cut);
        }
        c.dirty = true;
    }

    fn add_history(&mut self, chat: &str, room: bool, items: Vec<HistoryItem>) {
        if items.is_empty() {
            return;
        }
        let Some(c) = self.conv(chat, room) else { return };
        for h in items {
            if let Some(r) = &h.replace
                && let Some(t) = c.msgs.iter_mut().rev().find(|x| x.id.as_deref() == Some(r) && x.own == h.own && x.sender == h.sender)
            {
                t.body = h.body;
                t.edited = true;
                c.dirty = true;
                continue;
            }
            let sid = room.then(|| h.id.clone());
            if let Some(x) = c.msgs.iter_mut().find(|x| same(x, h.msg_id.as_deref(), Some(&h.id), sid.as_deref(), h.own, &h.sender, &h.body, h.timestamp)) {
                if x.aid.is_none() {
                    x.aid = Some(h.id);
                    c.dirty = true;
                }
                continue;
            }
            insert_sorted(
                &mut c.msgs,
                SavedMsg {
                    id: h.msg_id,
                    aid: Some(h.id),
                    sid,
                    sender: h.sender,
                    own: h.own,
                    body: h.body,
                    ts: h.timestamp,
                    edited: h.replace.is_some(),
                    reply: h.reply,
                    attachment: h.attachment,
                    e2ee: h.e2ee,
                    ..Default::default()
                },
            );
            c.dirty = true;
        }
        if c.msgs.len() > KEEP {
            let cut = c.msgs.len() - KEEP;
            c.msgs.drain(..cut);
        }
    }

    pub fn flush(&mut self) {
        let Some(dir) = self.account_dir() else { return };
        let dirty: Vec<String> = self.convs.iter().filter(|(_, c)| c.dirty).map(|(k, _)| k.clone()).collect();
        if dirty.is_empty() {
            return;
        }
        if self.key().is_none() || make_private_dir(&self.root).is_err() || make_private_dir(&dir).is_err() {
            return;
        }
        let Key::Ready(key) = &self.key else { return };
        for chat in dirty {
            let Some(c) = self.convs.get_mut(&chat) else { continue };
            let name = hash(&chat);
            if write_file(&dir.join(format!("{name}.ark")), key, &name, &Header { chat: chat.clone(), room: c.room }, &c.msgs).is_ok() {
                c.dirty = false;
            }
        }
    }

    fn evict(&mut self) {
        self.convs.retain(|_, c| c.dirty || c.touched.elapsed() < EVICT_AFTER);
    }
}

fn insert_sorted(list: &mut Vec<SavedMsg>, m: SavedMsg) {
    let at = list.iter().rposition(|x| x.ts <= m.ts).map(|i| i + 1).unwrap_or(0);
    list.insert(at, m);
}

fn make_private_dir(p: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(p)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Write a conversation, sealed (`name` is the file's name without `.ark`).
fn write_file(path: &Path, key: &LessSafeKey, name: &str, header: &Header, msgs: &[SavedMsg]) -> std::io::Result<()> {
    let mut plain = Vec::new();
    serde_json::to_writer(&mut plain, header)?;
    plain.push(b'\n');
    for m in msgs {
        serde_json::to_writer(&mut plain, m)?;
        plain.push(b'\n');
    }
    let sealed = seal(key, name, plain).ok_or_else(|| std::io::Error::other("seal"))?;
    replace_file(path, &sealed)
}

/// Write a file only this user can read, whole or not at all.
fn replace_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    {
        let mut o = std::fs::OpenOptions::new();
        o.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            o.mode(0o600);
        }
        let mut f = o.open(&tmp)?;
        f.write_all(bytes)?;
        f.flush()?;
    }
    std::fs::rename(&tmp, path)
}

/// The same, in a private folder that is made if needed.
pub fn write_private(dir: &Path, name: &str, bytes: &[u8]) -> std::io::Result<()> {
    if !dir.is_dir() {
        make_private_dir(dir)?;
    }
    replace_file(&dir.join(name), bytes)
}

/// A sealed conversation file: its header and messages (bad lines are skipped). `None` if it
/// isn't there or doesn't open with this key.
fn read_file(path: &Path, key: &LessSafeKey) -> Option<(Header, Vec<SavedMsg>)> {
    let name = path.file_stem()?.to_str()?;
    let text = open(key, name, &std::fs::read(path).ok()?)?;
    parse(&text)
}

fn parse(text: &str) -> Option<(Header, Vec<SavedMsg>)> {
    let mut lines = text.lines();
    let header: Header = serde_json::from_str(lines.next()?).ok()?;
    let mut msgs: Vec<SavedMsg> = lines.filter_map(|l| serde_json::from_str(l).ok()).collect();
    if msgs.len() > KEEP {
        msgs.drain(..msgs.len() - KEEP);
    }
    Some((header, msgs))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> PathBuf {
        let p = std::env::temp_dir().join(format!("arkta-store-test-{}-{}", std::process::id(), crate::ipc::now_ms() ^ rand_bits()));
        let _ = std::fs::remove_dir_all(&p);
        p
    }

    fn test_key() -> Result<[u8; 32], String> {
        Ok([7; 32])
    }

    /// A store with a fixed key (the real one is in the Keychain).
    fn store(root: PathBuf) -> Store {
        Store { load_key: test_key, ..Store::new(root) }
    }

    fn rand_bits() -> u64 {
        use std::hash::{BuildHasher, Hasher};
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u8(1);
        h.finish()
    }

    fn received(from: &str, id: &str, body: &str, ts: u64) -> Event {
        Event::MessageReceived {
            id: Some(id.into()),
            from: from.into(),
            body: body.into(),
            timestamp: ts,
            delayed: false,
            own: false,
            carbon: false,
            replace: None,
            reply: None,
            attachment: None,
            muc_pm: false,
            e2ee: Some("omemo".into()),
        }
    }

    #[test]
    fn keeps_nothing_until_asked() {
        let root = tmp();
        let mut s = store(root.clone());
        assert!(s.sign_in("me@example.org").is_empty());
        s.apply(received("ana@example.org/x", "a", "hi", 1));
        s.flush();
        assert!(!root.exists());
    }

    #[test]
    fn saves_edits_reactions_retractions_and_reloads() {
        let root = tmp();
        let mut s = store(root.clone());
        s.set_keep(true);
        s.sign_in("me@example.org");
        s.apply(received("ana@example.org/x", "a", "hi", 1000));
        s.apply(received("ana@example.org/x", "a", "hi", 1000)); // a repeat
        s.apply(Event::MessageSent { id: "b".into(), client_id: None, to: "ana@example.org".into(), body: "yo".into(), timestamp: 2000, attachment: None, replace: None, reply: None, e2ee: Some("omemo".into()) });
        s.apply(Event::MessageSent { id: "c".into(), client_id: None, to: "ana@example.org".into(), body: "yo!".into(), timestamp: 3000, attachment: None, replace: Some("b".into()), reply: None, e2ee: Some("omemo".into()) });
        s.apply(Event::Reactions { chat: "ana@example.org".into(), sender: "ana@example.org".into(), id: "b".into(), emojis: vec!["👍".into()], own: false });
        // Someone else can't delete ana's message.
        s.apply(Event::Retracted { chat: "ana@example.org".into(), sender: "eve@example.org".into(), id: "a".into(), own: false, occupant_id: None });
        s.flush();
        // Private: 0700 directories, 0600 files, and no address in any name.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let acct = root.join(hash("me@example.org"));
            assert_eq!(std::fs::metadata(&acct).unwrap().permissions().mode() & 0o777, 0o700);
            let f = std::fs::read_dir(&acct).unwrap().next().unwrap().unwrap().path();
            assert_eq!(std::fs::metadata(&f).unwrap().permissions().mode() & 0o777, 0o600);
            assert!(!f.to_string_lossy().contains("ana"));
            // Sealed: no message text or address in the file.
            let raw = std::fs::read(&f).unwrap();
            assert!(raw.starts_with(MAGIC));
            assert!(!String::from_utf8_lossy(&raw).contains("ana") && !String::from_utf8_lossy(&raw).contains("yo!"));
        }
        let mut again = store(root.clone());
        again.set_keep(true);
        let evs = again.sign_in("me@example.org");
        let Some(Event::Cached { jid, room, messages }) = evs.first() else { panic!("{evs:?}") };
        assert_eq!((jid.as_str(), *room, messages.len()), ("ana@example.org", false, 2));
        assert_eq!(messages[1].body, "yo!");
        assert!(messages[1].edited);
        assert_eq!(messages[1].reactions.get("ana@example.org").map(|v| v.len()), Some(1));
        assert!(!messages[0].retracted);
        // The end-to-end mark is kept with the message.
        assert_eq!(messages[0].e2ee.as_deref(), Some("omemo"));
        // The real sender can.
        again.apply(Event::Retracted { chat: "ana@example.org".into(), sender: "ana@example.org".into(), id: "a".into(), own: false, occupant_id: None });
        again.flush();
        let mut third = store(root.clone());
        third.set_keep(true);
        let Some(Event::Cached { messages, .. }) = third.sign_in("me@example.org").into_iter().next() else { panic!() };
        assert!(messages[0].retracted && messages[0].body.is_empty());
        // Another account sees nothing of this one.
        assert!(third.sign_in("other@example.org").is_empty());
        third.clear().unwrap();
        assert!(!root.exists());
    }

    #[test]
    fn rooms_merge_echoes_and_archive_and_cap() {
        let root = tmp();
        let mut s = store(root.clone());
        s.set_keep(true);
        s.sign_in("me@example.org");
        let rm = |sid: &str, body: &str, ts: u64| Event::RoomMessage {
            room: "team@conf.example.org".into(),
            nick: "ana".into(),
            body: body.into(),
            sid: Some(sid.into()),
            occupant_id: None,
            replace: None,
            reply: None,
            attachment: None,
            id: None,
            client_id: None,
            timestamp: ts,
            own: false,
            delayed: false,
        };
        for i in 0..(KEEP + 20) as u64 {
            s.apply(rm(&format!("s{i}"), &format!("m{i}"), 1000 + i));
        }
        // The archive's copy of one we have (its archive id is the room's id).
        s.apply(Event::History {
            jid: "team@conf.example.org".into(),
            before: None,
            messages: vec![HistoryItem { id: format!("s{}", KEEP + 19), msg_id: None, sender: "ana".into(), own: false, body: "x".into(), timestamp: 1, replace: None, reply: None, attachment: None, e2ee: None }],
            complete: true,
            room: true,
            error: None,
        });
        s.flush();
        let mut again = store(root.clone());
        again.set_keep(true);
        let Some(Event::Cached { room, messages, .. }) = again.sign_in("me@example.org").into_iter().next() else { panic!() };
        assert!(room);
        assert_eq!(messages.len(), EMIT);
        assert_eq!(messages.last().unwrap().body, format!("m{}", KEEP + 19));
        let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &[7; 32]).unwrap());
        let all = read_file(&root.join(hash("me@example.org")).join(format!("{}.ark", hash("team@conf.example.org"))), &key).unwrap().1;
        assert_eq!(all.len(), KEEP);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn seals_old_plain_files_and_refuses_a_wrong_key_or_swapped_file() {
        let root = tmp();
        let acct = root.join(hash("me@example.org"));
        make_private_dir(&root).unwrap();
        make_private_dir(&acct).unwrap();
        // A plain file as 0.1.x wrote it.
        let name = hash("ana@example.org");
        let old = acct.join(format!("{name}.jsonl"));
        std::fs::write(&old, "{\"chat\":\"ana@example.org\",\"room\":false}\n{\"sender\":\"ana@example.org\",\"own\":false,\"body\":\"old hi\",\"ts\":5}\n").unwrap();
        let mut s = store(root.clone());
        s.set_keep(true);
        let evs = s.sign_in("me@example.org");
        let Some(Event::Cached { messages, .. }) = evs.first() else { panic!("{evs:?}") };
        assert_eq!(messages[0].body, "old hi");
        assert!(!old.exists());
        let sealed = acct.join(format!("{name}.ark"));
        assert!(!String::from_utf8_lossy(&std::fs::read(&sealed).unwrap()).contains("old hi"));
        // Another key opens nothing.
        let other = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &[8; 32]).unwrap());
        assert!(read_file(&sealed, &other).is_none());
        // A file moved to another conversation's name doesn't open either.
        let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &[7; 32]).unwrap());
        let moved = acct.join(format!("{}.ark", hash("bo@example.org")));
        std::fs::copy(&sealed, &moved).unwrap();
        assert!(read_file(&moved, &key).is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn writes_nothing_without_a_key() {
        fn no_key() -> Result<[u8; 32], String> {
            Err("no".into())
        }
        let root = tmp();
        let mut s = Store { load_key: no_key, ..Store::new(root.clone()) };
        s.set_keep(true);
        let evs = s.sign_in("me@example.org");
        assert!(matches!(evs.first(), Some(Event::Error { .. })), "{evs:?}");
        assert!(s.sign_in("me@example.org").is_empty(), "said once");
        s.apply(received("ana@example.org/x", "a", "hi", 1));
        s.flush();
        assert!(!root.exists());
    }
}
