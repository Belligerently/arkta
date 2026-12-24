// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! What Arkta keeps of a Spacebar account between launches, so it opens
//! without waiting for the network: your servers and channels, the newest
//! messages of recent channels, and pictures.
//!
//! Only for a remembered sign-in, and only while "Keep" is on in Settings.
//! `<app data>/spacebar/<account>/<name>.ark`, sealed with AES-256-GCM like the
//! XMPP history. The key comes from the sign-in token (HKDF-SHA-256), which is
//! in the Keychain/Keystore and never on disk: after signing out, or once the
//! token changes, whatever is left can't be read by anyone. Names are hashes.
//!
//! It only ever shows first what the instance then confirms: everything here is
//! asked for again when the connection is up.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, SystemTime};

use aws_lc_rs::aead::{AES_256_GCM, LessSafeKey, UnboundKey};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::ipc::Event;
use crate::store::{open, seal};

/// Bytes kept on disk per account (nearly all of it pictures); what wasn't used for longest goes first.
const TOTAL_MAX: u64 = 200 * 1024 * 1024;
/// Messages kept per channel (one page).
const PAGE: usize = 50;
/// Anything not used for this long goes.
const MAX_AGE: Duration = Duration::from_secs(30 * 86_400);
const FLUSH_EVERY: Duration = Duration::from_secs(3);

static ON: AtomicBool = AtomicBool::new(true);

pub fn set_on(on: bool) {
    ON.store(on, Ordering::Relaxed);
    if !on {
        clear_all();
    }
}

/// Tests: saved tokens by account (they never touch the Keychain).
#[cfg(test)]
pub static TEST_TOKENS: Mutex<Vec<(String, String)>> = Mutex::new(vec![]);

fn root() -> Option<PathBuf> {
    #[cfg(test)]
    return Some(std::env::temp_dir().join(format!("arkta-sb-cache-test-{}", std::process::id())));
    #[cfg(not(test))]
    crate::store::data_root().map(|d| d.join("spacebar"))
}

/// Delete what is kept, for every account.
pub fn clear_all() {
    if let Some(r) = root() {
        let _ = std::fs::remove_dir_all(r);
    }
}

/// Bytes on disk, every account together.
pub fn size() -> u64 {
    let dirs = root().and_then(|r| std::fs::read_dir(r).ok()).into_iter().flatten().flatten();
    dirs.filter_map(|d| std::fs::read_dir(d.path()).ok())
        .flatten()
        .flatten()
        .filter_map(|f| f.metadata().ok())
        .map(|m| m.len())
        .sum()
}

enum Op {
    /// Your servers and conversations, or your synced settings.
    Whole(&'static str, String),
    Page(String, Vec<Value>),
    Message(String, Value),
    Edited(String, String, String),
    Deleted(String, String),
    Image(String, String),
    Wipe(mpsc::Sender<()>),
}

/// The sealed files of one account.
struct Files {
    dir: PathBuf,
    key: LessSafeKey,
    /// Signed out: nothing is written any more.
    dead: AtomicBool,
}

/// Whose pictures the kept servers and conversations show.
#[derive(Deserialize)]
struct Faces {
    user: Face,
    #[serde(default)]
    guilds: Vec<Sign>,
    #[serde(default)]
    dms: Vec<Talk>,
}
#[derive(Deserialize)]
struct Face {
    id: String,
    avatar: Option<String>,
}
#[derive(Deserialize)]
struct Sign {
    id: String,
    icon: Option<String>,
    banner: Option<String>,
}
#[derive(Deserialize)]
struct Talk {
    #[serde(default)]
    recipients: Vec<Face>,
}

pub struct Cache {
    files: Arc<Files>,
    /// Pictures already handed to the UI this session (key → hash), see `Ctx::want_image`.
    pub shown: Mutex<HashMap<String, String>>,
    /// Channels whose newest page came from the instance this session.
    live: Mutex<HashSet<String>>,
    tx: Mutex<mpsc::Sender<Op>>,
}

struct Len;
impl aws_lc_rs::hkdf::KeyType for Len {
    fn len(&self) -> usize {
        32
    }
}

fn name(what: &str) -> String {
    crate::avatar::hex(&Sha256::digest(what.as_bytes()))
}

/// The account's folder, for removing it without the token.
fn dir_for(account: &str) -> Option<PathBuf> {
    Some(root()?.join(&name(account)[..32]))
}

/// Sign-in removed or ended: delete what was kept for it.
pub fn forget(account: &str) {
    if let Some(d) = dir_for(account) {
        let _ = std::fs::remove_dir_all(d);
    }
}

impl Files {
    fn read(&self, what: &str) -> Option<String> {
        let n = name(what);
        let p = self.dir.join(format!("{n}.ark"));
        let text = open(&self.key, &n, &std::fs::read(&p).ok()?)?;
        // Used now: pruning goes by this.
        if let Ok(f) = std::fs::File::options().append(true).open(&p) {
            let _ = f.set_modified(SystemTime::now());
        }
        Some(text)
    }

    fn write(&self, what: &str, text: String) {
        if self.dead.load(Ordering::Relaxed) || !ON.load(Ordering::Relaxed) {
            return;
        }
        let n = name(what);
        let Some(sealed) = seal(&self.key, &n, text.into_bytes()) else { return };
        let _ = crate::store::write_private(&self.dir, &format!("{n}.ark"), &sealed);
    }

    /// Remove what is old, then the longest unused over the limit.
    fn prune(&self) {
        let now = SystemTime::now();
        let mut files: Vec<(PathBuf, u64, SystemTime)> = std::fs::read_dir(&self.dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|f| {
                let m = f.metadata().ok()?;
                Some((f.path(), m.len(), m.modified().ok()?))
            })
            .collect();
        files.retain(|(p, _, t)| {
            let old = now.duration_since(*t).is_ok_and(|d| d > MAX_AGE);
            if old {
                let _ = std::fs::remove_file(p);
            }
            !old
        });
        files.sort_by_key(|f| f.2);
        let mut total: u64 = files.iter().map(|f| f.1).sum();
        for (p, n, _) in files {
            if total <= TOTAL_MAX {
                break;
            }
            let _ = std::fs::remove_file(p);
            total -= n;
        }
    }
}

impl Cache {
    pub fn new(account: &str, token: &str) -> Option<Arc<Cache>> {
        if !ON.load(Ordering::Relaxed) {
            return None;
        }
        Self::at(dir_for(account)?, account, token)
    }

    /// The same account with a new token: what was kept can't be read with it, so start again.
    pub fn renew(&self, account: &str, token: &str) -> Option<Arc<Cache>> {
        self.wipe();
        Self::at(self.files.dir.clone(), account, token)
    }

    pub(super) fn at(dir: PathBuf, account: &str, token: &str) -> Option<Arc<Cache>> {
        let salt = aws_lc_rs::hkdf::Salt::new(aws_lc_rs::hkdf::HKDF_SHA256, b"arkta-spacebar-cache-v1");
        let mut k = [0u8; 32];
        salt.extract(token.as_bytes()).expand(&[account.as_bytes()], Len).ok()?.fill(&mut k).ok()?;
        let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &k).ok()?);
        let files = Arc::new(Files { dir, key, dead: AtomicBool::new(false) });
        let (tx, rx) = mpsc::channel();
        let f = files.clone();
        // Ends with the session, when the sender goes.
        std::thread::Builder::new().name("sb-cache".into()).spawn(move || worker(&f, &rx)).ok()?;
        Some(Arc::new(Cache { files, shown: Default::default(), live: Default::default(), tx: Mutex::new(tx) }))
    }

    fn send(&self, op: Op) {
        if ON.load(Ordering::Relaxed)
            && !self.files.dead.load(Ordering::Relaxed)
            && let Ok(tx) = self.tx.lock()
        {
            let _ = tx.send(op);
        }
    }

    /// A picture by what it is (`g:<id>:<hash>`, or a media key and address).
    pub fn image(&self, what: &str) -> Option<String> {
        self.files.read(&format!("i:{what}")).filter(|d| d.starts_with("data:image/"))
    }

    pub fn put_image(&self, what: &str, data: &str) {
        self.send(Op::Image(what.into(), data.into()));
    }

    /// The newest messages kept for a channel (nothing once the instance's own have come).
    pub fn history(&self, channel_id: &str) -> Option<Event> {
        if self.live.lock().is_ok_and(|l| l.contains(channel_id)) {
            return None;
        }
        let messages: Vec<Value> = serde_json::from_str(&self.files.read(&format!("c:{channel_id}"))?).ok()?;
        raw(json!({ "type": "sb_history", "channel_id": channel_id, "messages": messages, "complete": false, "cached": true }))
    }

    /// Your servers as they were last time, with their pictures.
    pub fn replay(&self) -> Vec<Event> {
        // (Not built whole: on a big account it is several MB of text and many times that as a tree.)
        let Some(ready) = self.files.read("ready") else { return vec![] };
        let Ok(faces) = serde_json::from_str::<Faces>(&ready) else { return vec![] };
        let mut images: Vec<(&str, String, String)> = vec![];
        let mut want = |kind: &'static str, id: String, hash: Option<String>| images.extend(hash.map(|h| (kind, id, h)));
        want("u", faces.user.id, faces.user.avatar);
        for g in faces.guilds {
            want("g", g.id.clone(), g.icon);
            want("gb", g.id, g.banner);
        }
        for u in faces.dms.into_iter().take(60).flat_map(|d| d.recipients) {
            want("u", u.id, u.avatar);
        }
        let mut out: Vec<Event> = serde_json::value::RawValue::from_string(ready).ok().map(Event::Raw).into_iter().collect();
        if let Some(s) = self.files.read("settings").and_then(|t| serde_json::from_str(&t).ok()) {
            out.extend(raw(s));
        }
        for (kind, id, hash) in images {
            let key = format!("{kind}:{id}");
            let fresh = self.shown.lock().is_ok_and(|mut s| s.insert(key.clone(), hash.clone()).is_none());
            if !fresh {
                continue;
            }
            match self.image(&format!("{key}:{hash}")) {
                Some(data) => out.push(Event::SbAvatar { key, data: Some(data) }),
                // Not kept: fetched as usual once connected.
                None => {
                    if let Ok(mut s) = self.shown.lock() {
                        s.remove(&key);
                    }
                }
            }
        }
        out
    }

    /// Every event of this session on its way to the UI.
    pub fn observe(&self, ev: &Event) {
        let op = match ev {
            Event::SbReady { .. } => serde_json::to_string(ev).ok().and_then(|mut t| {
                t.pop().filter(|c| *c == '}')?;
                t.push_str(r#","cached":true}"#);
                Some(Op::Whole("ready", t))
            }),
            Event::SbSettings { .. } => serde_json::to_string(ev).ok().map(|t| Op::Whole("settings", t)),
            Event::SbHistory { channel_id, before: None, around: None, messages, .. } => {
                if let Ok(mut l) = self.live.lock() {
                    l.insert(channel_id.clone());
                }
                Some(Op::Page(channel_id.clone(), messages.iter().filter_map(|m| serde_json::to_value(m).ok()).collect()))
            }
            Event::SbMessage { message, .. } | Event::SbMessageUpdated { message } => serde_json::to_value(message).ok().map(|v| Op::Message(message.channel_id.clone(), v)),
            Event::SbMessageEdited { channel_id, id, content } => Some(Op::Edited(channel_id.clone(), id.clone(), content.clone())),
            Event::SbMessageDeleted { channel_id, id } => Some(Op::Deleted(channel_id.clone(), id.clone())),
            _ => None,
        };
        if let Some(op) = op {
            self.send(op);
        }
    }

    /// Signed out: delete everything kept for this account and keep nothing more.
    /// Blocking, for a moment.
    pub fn wipe(&self) {
        let (tx, rx) = mpsc::channel();
        self.send(Op::Wipe(tx));
        self.files.dead.store(true, Ordering::Relaxed);
        let _ = rx.recv_timeout(Duration::from_secs(2));
        let _ = std::fs::remove_dir_all(&self.files.dir);
    }
}

fn raw(v: Value) -> Option<Event> {
    serde_json::value::to_raw_value(&v).ok().map(Event::Raw)
}

/// Keeps the newest page of the channels looked at this session and writes what changed.
fn worker(c: &Files, rx: &mpsc::Receiver<Op>) {
    let mut pages: HashMap<String, Vec<Value>> = HashMap::new();
    let mut order: Vec<String> = vec![];
    let mut dirty: HashSet<String> = HashSet::new();
    let mut written = 0u32;
    c.prune();
    let flush = |pages: &HashMap<String, Vec<Value>>, dirty: &mut HashSet<String>| {
        for ch in dirty.drain() {
            if let Some(t) = pages.get(&ch).and_then(|p| serde_json::to_string(p).ok()) {
                c.write(&format!("c:{ch}"), t);
            }
        }
    };
    let mut last = std::time::Instant::now();
    loop {
        let op = rx.recv_timeout(FLUSH_EVERY);
        let ended = matches!(op, Err(mpsc::RecvTimeoutError::Disconnected));
        match op {
            Ok(Op::Whole(what, v)) => c.write(what, v),
            Ok(Op::Page(ch, mut m)) => {
                m.drain(..m.len().saturating_sub(PAGE));
                order.retain(|x| x != &ch);
                order.push(ch.clone());
                // Only the latest channels stay in memory; the rest are on disk.
                if order.len() > 30 {
                    flush(&pages, &mut dirty);
                    pages.remove(&order.remove(0));
                }
                pages.insert(ch.clone(), m);
                dirty.insert(ch);
            }
            Ok(Op::Message(ch, v)) => {
                if let Some(p) = pages.get_mut(&ch) {
                    match p.iter_mut().find(|m| m["id"] == v["id"]) {
                        Some(m) => *m = v,
                        None => p.push(v),
                    }
                    p.drain(..p.len().saturating_sub(PAGE));
                    dirty.insert(ch);
                }
            }
            Ok(Op::Edited(ch, id, text)) => {
                if let Some(m) = pages.get_mut(&ch).and_then(|p| p.iter_mut().find(|m| m["id"] == id.as_str())) {
                    m["content"] = json!(text);
                    m["edited"] = json!(true);
                    dirty.insert(ch);
                }
            }
            Ok(Op::Deleted(ch, id)) => match pages.get_mut(&ch) {
                Some(p) => {
                    p.retain(|m| m["id"] != id.as_str());
                    dirty.insert(ch);
                }
                // A channel not opened this session: what is kept of it may hold the message.
                None => {
                    let _ = std::fs::remove_file(c.dir.join(format!("{}.ark", name(&format!("c:{ch}")))));
                }
            },
            Ok(Op::Image(what, data)) => {
                c.write(&format!("i:{what}"), data);
                written += 1;
                if written.is_multiple_of(300) {
                    c.prune();
                }
            }
            Ok(Op::Wipe(done)) => {
                let _ = std::fs::remove_dir_all(&c.dir);
                let _ = done.send(());
                return;
            }
            Err(_) => {}
        }
        if ended || last.elapsed() >= FLUSH_EVERY {
            flush(&pages, &mut dirty);
            last = std::time::Instant::now();
        }
        if ended {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("arkta-sb-cache-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    fn wait(what: &str, f: impl Fn() -> bool) {
        for _ in 0..400 {
            if f() {
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        panic!("never: {what}");
    }

    fn json_of(e: &Event) -> Value {
        serde_json::from_str(&serde_json::to_string(e).unwrap()).unwrap()
    }

    #[test]
    fn keeps_pages_and_pictures_sealed_with_the_token() {
        let d = at("keep");
        let c = Cache::at(d.clone(), "me on chat", "token-a").unwrap();
        let page = |n: usize| (0..n).map(|i| json!({"id": i.to_string(), "content": format!("secret words {i}")})).collect::<Vec<_>>();
        c.send(Op::Page("10".into(), page(60)));
        c.send(Op::Message("10".into(), json!({"id": "100", "content": "new"})));
        c.send(Op::Edited("10".into(), "59".into(), "changed".into()));
        c.send(Op::Deleted("10".into(), "58".into()));
        c.put_image("g:7:abc", "data:image/png;base64,AAAA");
        c.send(Op::Whole("ready", json!({"type": "sb_ready", "cached": true, "user": {"id": "1", "avatar": null},
            "guilds": [{"id": "7", "icon": "abc", "banner": "gone"}], "dms": []}).to_string()));
        wait("written", || c.history("10").is_some() && c.files.read("ready").is_some());

        let h = json_of(&c.history("10").unwrap());
        let m = h["messages"].as_array().unwrap();
        assert_eq!((h["type"].as_str(), h["cached"].as_bool(), m.len()), (Some("sb_history"), Some(true), 49));
        assert_eq!((m[48]["content"].as_str(), m[47]["content"].as_str()), (Some("new"), Some("changed")));
        let events: Vec<Value> = c.replay().iter().map(json_of).collect();
        assert_eq!((events.len(), events[0]["type"].as_str(), events[1]["key"].as_str()), (2, Some("sb_ready"), Some("g:7")));
        assert!(c.shown.lock().unwrap().contains_key("g:7") && !c.shown.lock().unwrap().contains_key("gb:7"));

        // Nothing readable on disk, and nothing for another token.
        for f in std::fs::read_dir(&d).unwrap().flatten() {
            let b = std::fs::read(f.path()).unwrap();
            assert!(!b.windows(6).any(|w| w == b"secret" || w == b"sb_rea"));
        }
        let other = Cache::at(d.clone(), "me on chat", "token-b").unwrap();
        assert!(other.history("10").is_none() && other.replay().is_empty());

        c.wipe();
        assert!(!d.exists());
        c.send(Op::Page("10".into(), page(1)));
        std::thread::sleep(Duration::from_millis(50));
        assert!(c.history("10").is_none());
    }
}
