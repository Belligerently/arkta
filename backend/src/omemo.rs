// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! OMEMO 0.3 end-to-end encryption for 1:1 chats (XEP-0384 as deployed:
//! `eu.siacs.conversations.axolotl`, what Conversations, Gajim, Dino and Monal
//! speak).
//!
//! The cryptography is Signal's own `libsignal-protocol` (X3DH and the Double
//! Ratchet, version 3 sessions without Kyber), plus AES-128-GCM from aws-lc for
//! the message payload. Nothing here implements a cryptographic primitive.
//!
//! What this module keeps for one account: its identity key pair, device id,
//! signed prekey, 100 one-time prekeys, the Signal sessions, and for every
//! contact (and our own other devices) the device ids they publish, each
//! device's identity key and how far you trust it. Trust is "blind trust before
//! verification", as in Conversations: a contact's devices are trusted until
//! you verify one of them; after that, new devices wait for your decision.
//!
//! It's all saved in one file sealed with AES-256-GCM, whose key is kept in the
//! Keychain (macOS) or the Android Keystore, never on disk. Without that key
//! OMEMO is off for the session (and Arkta says why) rather than starting a new
//! identity over a saved one.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use async_trait::async_trait;
use aws_lc_rs::aead::{AES_128_GCM, AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use base64::Engine;
use libsignal_protocol::{
    self as sig, CiphertextMessageType, Direction, GenericSignedPreKey, IdentityChange, IdentityKey,
    IdentityKeyPair, KeyPair, KyberPreKeyId, KyberPreKeyRecord, PreKeyBundle, PreKeyId, PreKeyRecord,
    PreKeySignalMessage, ProtocolAddress, PublicKey, SessionRecord, SignalMessage, SignalProtocolError,
    SignedPreKeyId, SignedPreKeyRecord, Timestamp, UsePQRatchet,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio_xmpp::parsers::legacy_omemo as lo;

pub const NS: &str = "eu.siacs.conversations.axolotl";
pub const DEVICELIST: &str = "eu.siacs.conversations.axolotl.devicelist";
const BUNDLES: &str = "eu.siacs.conversations.axolotl.bundles:";
/// One-time prekeys kept published.
pub const PREKEYS: u32 = 100;
/// The text other clients show if they can't read OMEMO.
pub const FALLBACK: &str = "I sent you an OMEMO encrypted message but your client doesn't seem to support that.";

pub fn bundle_node(device: u32) -> String {
    format!("{BUNDLES}{device}")
}

/// How far a device is trusted. Messages are only encrypted for `Blind` and `Verified` devices.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Trust {
    /// Trusted without checking (blind trust before verification).
    Blind,
    /// You compared its fingerprint.
    Verified,
    /// New after you verified one of the contact's devices, or its key changed: you decide.
    Undecided,
    /// You said not to trust it.
    Distrusted,
}

impl Trust {
    pub fn sendable(self) -> bool {
        matches!(self, Trust::Blind | Trust::Verified)
    }
    pub fn name(self) -> &'static str {
        match self {
            Trust::Blind => "trusted",
            Trust::Verified => "verified",
            Trust::Undecided => "undecided",
            Trust::Distrusted => "distrusted",
        }
    }
}

mod b64 {
    use base64::Engine;
    use serde::{Deserialize, Deserializer, Serializer};
    const E: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;
    pub fn serialize<S: Serializer>(v: &[u8], s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&E.encode(v))
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
        let s = String::deserialize(d)?;
        E.decode(s).map_err(serde::de::Error::custom)
    }
    pub mod opt {
        use super::*;
        pub fn serialize<S: Serializer>(v: &Option<Vec<u8>>, s: S) -> Result<S::Ok, S::Error> {
            match v {
                Some(b) => s.serialize_some(&E.encode(b)),
                None => s.serialize_none(),
            }
        }
        pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Vec<u8>>, D::Error> {
            Option::<String>::deserialize(d)?.map(|s| E.decode(s).map_err(serde::de::Error::custom)).transpose()
        }
    }
    pub mod map {
        use super::*;
        use std::collections::BTreeMap;
        pub fn serialize<K: serde::Serialize + Ord, S: Serializer>(v: &BTreeMap<K, Vec<u8>>, s: S) -> Result<S::Ok, S::Error> {
            use serde::ser::SerializeMap;
            let mut m = s.serialize_map(Some(v.len()))?;
            for (k, b) in v {
                m.serialize_entry(k, &E.encode(b))?;
            }
            m.end()
        }
        pub fn deserialize<'de, K: serde::Deserialize<'de> + Ord, D: Deserializer<'de>>(d: D) -> Result<BTreeMap<K, Vec<u8>>, D::Error> {
            let raw = BTreeMap::<K, String>::deserialize(d)?;
            raw.into_iter().map(|(k, s)| E.decode(s).map(|b| (k, b)).map_err(serde::de::Error::custom)).collect()
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Dev {
    /// The device's identity key (33 bytes, as published), once known.
    #[serde(default, with = "b64::opt", skip_serializing_if = "Option::is_none")]
    pub key: Option<Vec<u8>>,
    pub trust: Trust,
    /// In the contact's current device list.
    pub active: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Peer {
    #[serde(default)]
    pub devices: BTreeMap<u32, Dev>,
    /// Your choice for this chat; `None` = on when they publish devices.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
}

impl Peer {
    /// Trust for a device whose key we just learned.
    fn first_trust(&self) -> Trust {
        if self.devices.values().any(|d| d.trust == Trust::Verified) { Trust::Undecided } else { Trust::Blind }
    }
}

/// What's saved (one sealed file per account).
#[derive(Serialize, Deserialize)]
struct Saved {
    v: u32,
    device_id: u32,
    registration_id: u32,
    #[serde(with = "b64")]
    identity: Vec<u8>,
    signed_id: u32,
    #[serde(with = "b64::map")]
    signed: BTreeMap<u32, Vec<u8>>,
    #[serde(with = "b64::map")]
    prekeys: BTreeMap<u32, Vec<u8>>,
    next_prekey: u32,
    #[serde(with = "b64::map")]
    sessions: BTreeMap<String, Vec<u8>>,
    peers: BTreeMap<String, Peer>,
}

// ───────────── libsignal stores (in memory; the whole state is saved as one file) ─────────────

fn addr_key(a: &ProtocolAddress) -> String {
    format!("{} {}", a.name(), u32::from(a.device_id()))
}

struct Ids {
    pair: IdentityKeyPair,
    registration_id: u32,
    peers: BTreeMap<String, Peer>,
}

#[async_trait(?Send)]
impl sig::IdentityKeyStore for Ids {
    async fn get_identity_key_pair(&self) -> sig::error::Result<IdentityKeyPair> {
        Ok(self.pair)
    }
    async fn get_local_registration_id(&self) -> sig::error::Result<u32> {
        Ok(self.registration_id)
    }
    async fn save_identity(&mut self, a: &ProtocolAddress, identity: &IdentityKey) -> sig::error::Result<IdentityChange> {
        let peer = self.peers.entry(a.name().to_string()).or_default();
        let first = peer.first_trust();
        let key = identity.serialize().to_vec();
        let dev = peer.devices.entry(a.device_id().into()).or_insert(Dev { key: None, trust: first, active: false });
        Ok(match &dev.key {
            Some(k) if *k == key => IdentityChange::NewOrUnchanged,
            Some(_) => {
                dev.key = Some(key);
                dev.trust = Trust::Undecided;
                IdentityChange::ReplacedExisting
            }
            None => {
                dev.key = Some(key);
                dev.trust = first;
                IdentityChange::NewOrUnchanged
            }
        })
    }
    async fn is_trusted_identity(&self, a: &ProtocolAddress, identity: &IdentityKey, _: Direction) -> sig::error::Result<bool> {
        // The ratchet only refuses a device whose key changed under the same id; which devices
        // get messages is decided by `Trust` (see `Omemo::targets`).
        let known = self.peers.get(a.name()).and_then(|p| p.devices.get(&a.device_id().into())).and_then(|d| d.key.as_ref());
        Ok(known.is_none_or(|k| k[..] == identity.serialize()[..]))
    }
    async fn get_identity(&self, a: &ProtocolAddress) -> sig::error::Result<Option<IdentityKey>> {
        let known = self.peers.get(a.name()).and_then(|p| p.devices.get(&a.device_id().into())).and_then(|d| d.key.clone());
        known.map(|k| IdentityKey::decode(&k)).transpose()
    }
}

#[derive(Default)]
struct Sessions(BTreeMap<String, Vec<u8>>);

#[async_trait(?Send)]
impl sig::SessionStore for Sessions {
    async fn load_session(&self, a: &ProtocolAddress) -> sig::error::Result<Option<SessionRecord>> {
        self.0.get(&addr_key(a)).map(|b| SessionRecord::deserialize(b)).transpose()
    }
    async fn store_session(&mut self, a: &ProtocolAddress, record: &SessionRecord) -> sig::error::Result<()> {
        self.0.insert(addr_key(a), record.serialize()?);
        Ok(())
    }
}

#[derive(Default)]
struct PreKeys(BTreeMap<u32, Vec<u8>>);

#[async_trait(?Send)]
impl sig::PreKeyStore for PreKeys {
    async fn get_pre_key(&self, id: PreKeyId) -> sig::error::Result<PreKeyRecord> {
        let b = self.0.get(&id.into()).ok_or(SignalProtocolError::InvalidPreKeyId)?;
        PreKeyRecord::deserialize(b)
    }
    async fn save_pre_key(&mut self, id: PreKeyId, record: &PreKeyRecord) -> sig::error::Result<()> {
        self.0.insert(id.into(), record.serialize()?);
        Ok(())
    }
    async fn remove_pre_key(&mut self, id: PreKeyId) -> sig::error::Result<()> {
        self.0.remove(&id.into());
        Ok(())
    }
}

#[derive(Default)]
struct Signed(BTreeMap<u32, Vec<u8>>);

#[async_trait(?Send)]
impl sig::SignedPreKeyStore for Signed {
    async fn get_signed_pre_key(&self, id: SignedPreKeyId) -> sig::error::Result<SignedPreKeyRecord> {
        let b = self.0.get(&id.into()).ok_or(SignalProtocolError::InvalidSignedPreKeyId)?;
        SignedPreKeyRecord::deserialize(b)
    }
    async fn save_signed_pre_key(&mut self, id: SignedPreKeyId, record: &SignedPreKeyRecord) -> sig::error::Result<()> {
        self.0.insert(id.into(), record.serialize()?);
        Ok(())
    }
}

/// OMEMO 0.3 has no Kyber keys.
struct NoKyber;

#[async_trait(?Send)]
impl sig::KyberPreKeyStore for NoKyber {
    async fn get_kyber_pre_key(&self, _: KyberPreKeyId) -> sig::error::Result<KyberPreKeyRecord> {
        Err(SignalProtocolError::InvalidKyberPreKeyId)
    }
    async fn save_kyber_pre_key(&mut self, _: KyberPreKeyId, _: &KyberPreKeyRecord) -> sig::error::Result<()> {
        Err(SignalProtocolError::InvalidKyberPreKeyId)
    }
    async fn mark_kyber_pre_key_used(&mut self, _: KyberPreKeyId) -> sig::error::Result<()> {
        Ok(())
    }
}

// ───────────── the account ─────────────

/// A decrypted message.
#[derive(Debug, PartialEq)]
pub struct Decrypted {
    /// `None`: a key-transport message (it only moves the session on).
    pub body: Option<String>,
    pub device: u32,
    pub trust: Trust,
    /// It used one of our one-time prekeys: republish the bundle and answer it.
    pub used_prekey: bool,
}

#[derive(Debug, PartialEq)]
pub enum DecryptError {
    /// Not encrypted for this device (or one of our own messages from this device).
    NotForUs,
    /// Sent from this device (an archive copy or a reflection): we already have it.
    Own,
    /// A message already decrypted (seen again in the server's history).
    Duplicate,
    Failed(String),
}

#[derive(Debug, PartialEq)]
pub enum EncryptError {
    /// The contact publishes no OMEMO devices (or none we could reach).
    NoDevices,
    /// They have devices, but none you trust.
    NoTrusted,
    Failed(String),
}

pub struct Omemo {
    own: String,
    device_id: u32,
    signed_id: u32,
    next_prekey: u32,
    ids: Ids,
    sessions: Sessions,
    prekeys: PreKeys,
    signed: Signed,
    kyber: NoKyber,
    /// Changed since last saved.
    pub dirty: bool,
}

fn rng() -> rand::rngs::ThreadRng {
    rand::rng()
}

fn random_u32(max: u32) -> u32 {
    let mut b = [0u8; 4];
    aws_lc_rs::rand::fill(&mut b).expect("system random");
    1 + u32::from_le_bytes(b) % (max - 1)
}

fn failed(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Hex of a published 33-byte identity key without its type byte, in groups of 8 (as Conversations shows it).
pub fn fingerprint(key: &[u8]) -> String {
    let k = if key.len() == 33 { &key[1..] } else { key };
    let hex: String = k.iter().map(|b| format!("{b:02x}")).collect();
    hex.as_bytes().chunks(8).map(|c| String::from_utf8_lossy(c).into_owned()).collect::<Vec<_>>().join(" ")
}

impl Omemo {
    /// A new identity for `own` (bare JID): device id, keys, 100 prekeys.
    pub fn create(own: &str) -> Result<Self, String> {
        let pair = IdentityKeyPair::generate(&mut rng());
        let mut o = Omemo {
            own: own.to_lowercase(),
            device_id: random_u32(0x7fff_ffff),
            signed_id: 1,
            next_prekey: 1,
            ids: Ids { pair, registration_id: random_u32(16380), peers: BTreeMap::new() },
            sessions: Sessions::default(),
            prekeys: PreKeys::default(),
            signed: Signed::default(),
            kyber: NoKyber,
            dirty: true,
        };
        o.new_signed_prekey()?;
        o.top_up_prekeys()?;
        Ok(o)
    }

    fn new_signed_prekey(&mut self) -> Result<(), String> {
        let kp = KeyPair::generate(&mut rng());
        let sig = self.ids.pair.private_key().calculate_signature(&kp.public_key.serialize(), &mut rng()).map_err(failed)?;
        let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        let rec = SignedPreKeyRecord::new(self.signed_id.into(), Timestamp::from_epoch_millis(now), &kp, &sig);
        self.signed.0.insert(self.signed_id, rec.serialize().map_err(failed)?);
        Ok(())
    }

    /// Make one-time prekeys until there are `PREKEYS`. Returns whether any were made.
    pub fn top_up_prekeys(&mut self) -> Result<bool, String> {
        let mut made = false;
        while (self.prekeys.0.len() as u32) < PREKEYS {
            let id = self.next_prekey;
            self.next_prekey = if self.next_prekey >= 0x00ff_fffe { 1 } else { self.next_prekey + 1 };
            if self.prekeys.0.contains_key(&id) {
                continue;
            }
            let rec = PreKeyRecord::new(id.into(), &KeyPair::generate(&mut rng()));
            self.prekeys.0.insert(id, rec.serialize().map_err(failed)?);
            made = true;
        }
        self.dirty |= made;
        Ok(made)
    }

    pub fn device_id(&self) -> u32 {
        self.device_id
    }

    pub fn own_fingerprint(&self) -> String {
        fingerprint(&self.ids.pair.identity_key().serialize())
    }

    /// Our bundle, for `eu.siacs.conversations.axolotl.bundles:<device id>`.
    pub fn bundle(&self) -> Result<lo::Bundle, String> {
        let spk = SignedPreKeyRecord::deserialize(self.signed.0.get(&self.signed_id).ok_or("no signed prekey")?).map_err(failed)?;
        let mut keys = vec![];
        for (id, b) in &self.prekeys.0 {
            let rec = PreKeyRecord::deserialize(b).map_err(failed)?;
            keys.push(lo::PreKeyPublic { pre_key_id: *id, data: rec.public_key().map_err(failed)?.serialize().to_vec() });
        }
        Ok(lo::Bundle {
            signed_pre_key_public: Some(lo::SignedPreKeyPublic {
                signed_pre_key_id: Some(self.signed_id),
                data: spk.public_key().map_err(failed)?.serialize().to_vec(),
            }),
            signed_pre_key_signature: Some(lo::SignedPreKeySignature { data: spk.signature().map_err(failed)?.to_vec() }),
            identity_key: Some(lo::IdentityKey { data: self.ids.pair.identity_key().serialize().to_vec() }),
            prekeys: Some(lo::Prekeys { keys }),
        })
    }

    pub fn peer(&self, jid: &str) -> Option<&Peer> {
        self.ids.peers.get(&jid.to_lowercase())
    }

    /// A device list from PEP. Our own device is never in our own peers. Returns whether it changed.
    pub fn set_device_list(&mut self, jid: &str, ids: &[u32]) -> bool {
        let jid = jid.to_lowercase();
        let own = jid == self.own;
        let me = self.device_id;
        let peer = self.ids.peers.entry(jid).or_default();
        let first = peer.first_trust();
        let mut changed = false;
        for (id, d) in peer.devices.iter_mut() {
            let on = ids.contains(id);
            changed |= d.active != on;
            d.active = on;
        }
        for id in ids {
            if own && *id == me {
                continue;
            }
            if !peer.devices.contains_key(id) {
                peer.devices.insert(*id, Dev { key: None, trust: first, active: true });
                changed = true;
            }
        }
        self.dirty |= changed;
        changed
    }

    /// Devices of `jid` (active, not distrusted) we have no session with yet: fetch their bundles.
    pub fn missing_sessions(&self, jid: &str) -> Vec<u32> {
        let jid = jid.to_lowercase();
        let Some(peer) = self.ids.peers.get(&jid) else { return vec![] };
        peer.devices
            .iter()
            .filter(|(_, d)| d.active && d.trust != Trust::Distrusted)
            .filter(|(id, _)| !self.sessions.0.contains_key(&format!("{jid} {id}")))
            .map(|(id, _)| *id)
            .collect()
    }

    /// Start a session with `jid`'s `device` from its published bundle.
    pub fn process_bundle(&mut self, jid: &str, device: u32, b: &lo::Bundle) -> Result<(), String> {
        let jid = jid.to_lowercase();
        let ik = b.identity_key.as_ref().ok_or("The bundle has no identity key.")?;
        let spk = b.signed_pre_key_public.as_ref().ok_or("The bundle has no signed prekey.")?;
        let sig = b.signed_pre_key_signature.as_ref().ok_or("The bundle has no signature.")?;
        let keys = b.prekeys.as_ref().map(|p| &p.keys[..]).unwrap_or(&[]);
        if keys.is_empty() {
            return Err("The bundle has no prekeys.".into());
        }
        let mut pick = [0u8; 4];
        aws_lc_rs::rand::fill(&mut pick).map_err(|_| "random")?;
        let pk = &keys[u32::from_le_bytes(pick) as usize % keys.len()];
        let identity = IdentityKey::decode(&ik.data).map_err(failed)?;
        // A device whose key changed under the same id: start over, and ask you again.
        let key = identity.serialize().to_vec();
        if let Some(d) = self.ids.peers.get_mut(&jid).and_then(|p| p.devices.get_mut(&device))
            && d.key.as_ref().is_some_and(|k| *k != key)
        {
            d.key = Some(key);
            d.trust = Trust::Undecided;
            self.sessions.0.remove(&format!("{jid} {device}"));
        }
        let bundle = PreKeyBundle::new(
            0,
            device.into(),
            Some((pk.pre_key_id.into(), PublicKey::deserialize(&pk.data).map_err(failed)?)),
            spk.signed_pre_key_id.unwrap_or(0).into(),
            PublicKey::deserialize(&spk.data).map_err(failed)?,
            sig.data.clone(),
            identity,
        )
        .map_err(failed)?;
        let addr = ProtocolAddress::new(jid, device.into());
        futures::executor::block_on(sig::process_prekey_bundle(
            &addr,
            &mut self.sessions,
            &mut self.ids,
            &bundle,
            SystemTime::now(),
            &mut rng(),
            UsePQRatchet::No,
        ))
        .map_err(|e| match e {
            SignalProtocolError::SignatureValidationFailed => "The bundle's signature is wrong.".to_string(),
            e => failed(e),
        })?;
        self.dirty = true;
        Ok(())
    }

    /// Devices a message to `peer` is encrypted for: theirs and our own other ones, trusted,
    /// active, with a session.
    fn targets(&self, peer: &str) -> Result<Vec<(String, u32)>, EncryptError> {
        let peer = peer.to_lowercase();
        let has_session = |jid: &str, id: u32| self.sessions.0.contains_key(&format!("{jid} {id}"));
        let theirs = self.ids.peers.get(&peer);
        let active: Vec<(u32, &Dev)> = theirs.map(|p| p.devices.iter().filter(|(_, d)| d.active).map(|(i, d)| (*i, d)).collect()).unwrap_or_default();
        if active.is_empty() {
            return Err(EncryptError::NoDevices);
        }
        let mut out: Vec<(String, u32)> = active.iter().filter(|(i, d)| d.trust.sendable() && has_session(&peer, *i)).map(|(i, _)| (peer.clone(), *i)).collect();
        if out.is_empty() {
            let reachable = active.iter().any(|(i, _)| has_session(&peer, *i));
            return Err(if reachable || active.iter().any(|(_, d)| !d.trust.sendable()) { EncryptError::NoTrusted } else { EncryptError::NoDevices });
        }
        if peer != self.own
            && let Some(mine) = self.ids.peers.get(&self.own)
        {
            for (i, d) in &mine.devices {
                if d.active && d.trust.sendable() && has_session(&self.own, *i) {
                    out.push((self.own.clone(), *i));
                }
            }
        }
        Ok(out)
    }

    /// Encrypt `body` for `peer` (and our other devices). `None` makes a key-transport message
    /// for exactly `only` (to answer a prekey message).
    pub fn encrypt(&mut self, peer: &str, body: Option<&str>, only: Option<u32>) -> Result<lo::Encrypted, EncryptError> {
        let targets = match only {
            Some(d) => vec![(peer.to_lowercase(), d)],
            None => self.targets(peer)?,
        };
        let mut key = [0u8; 16];
        let mut iv = [0u8; 12];
        aws_lc_rs::rand::fill(&mut key).map_err(|_| EncryptError::Failed("random".into()))?;
        aws_lc_rs::rand::fill(&mut iv).map_err(|_| EncryptError::Failed("random".into()))?;
        let (payload, tag) = match body {
            Some(text) => {
                let k = LessSafeKey::new(UnboundKey::new(&AES_128_GCM, &key).map_err(|_| EncryptError::Failed("key".into()))?);
                let mut data = text.as_bytes().to_vec();
                let tag = k
                    .seal_in_place_separate_tag(Nonce::assume_unique_for_key(iv), Aad::empty(), &mut data)
                    .map_err(|_| EncryptError::Failed("seal".into()))?;
                (Some(data), tag.as_ref().to_vec())
            }
            None => (None, vec![0u8; 16]),
        };
        let mut material = key.to_vec();
        material.extend_from_slice(&tag);
        let mut keys = vec![];
        for (jid, dev) in targets {
            let addr = ProtocolAddress::new(jid, dev.into());
            let m = futures::executor::block_on(sig::message_encrypt(&material, &addr, &mut self.sessions, &mut self.ids, SystemTime::now(), &mut rng()))
                .map_err(|e| EncryptError::Failed(failed(e)))?;
            keys.push(lo::Key { rid: dev, prekey: m.message_type() == CiphertextMessageType::PreKey, data: m.serialize().to_vec() });
        }
        self.dirty = true;
        Ok(lo::Encrypted {
            header: lo::Header { sid: self.device_id, keys, iv: lo::IV { data: iv.to_vec() } },
            payload: payload.map(|data| lo::Payload { data }),
        })
    }

    /// Decrypt a message from `from` (bare JID; our own for copies of what our other devices sent).
    pub fn decrypt(&mut self, from: &str, e: &lo::Encrypted) -> Result<Decrypted, DecryptError> {
        let from = from.to_lowercase();
        let sid = e.header.sid;
        if from == self.own && sid == self.device_id {
            return Err(DecryptError::Own);
        }
        let Some(k) = e.header.keys.iter().find(|k| k.rid == self.device_id) else { return Err(DecryptError::NotForUs) };
        let addr = ProtocolAddress::new(from.clone(), sid.into());
        // A prekey message starts (or restarts) a session. Some clients don't mark it, so a key
        // that parses as one is treated as one.
        if let Ok(m) = PreKeySignalMessage::try_from(&k.data[..]).map_err(|_| ()).and_then(|m| if k.prekey || SignalMessage::try_from(&k.data[..]).is_err() { Ok(m) } else { Err(()) }) {
            let material = futures::executor::block_on(sig::message_decrypt_prekey(
                &m,
                &addr,
                &mut self.sessions,
                &mut self.ids,
                &mut self.prekeys,
                &self.signed,
                &mut self.kyber,
                &mut rng(),
                UsePQRatchet::No,
            ))
            .map_err(map_decrypt)?;
            self.dirty = true;
            let mut d = self.finish(&from, sid, &material, e)?;
            d.used_prekey = true;
            return Ok(d);
        }
        self.decrypt_signal(&addr, &from, sid, &k.data, e)
    }

    fn decrypt_signal(&mut self, addr: &ProtocolAddress, from: &str, sid: u32, data: &[u8], e: &lo::Encrypted) -> Result<Decrypted, DecryptError> {
        let m = SignalMessage::try_from(data).map_err(|e| DecryptError::Failed(failed(e)))?;
        let material = futures::executor::block_on(sig::message_decrypt_signal(&m, addr, &mut self.sessions, &mut self.ids, &mut rng())).map_err(map_decrypt)?;
        self.dirty = true;
        self.finish(from, sid, &material, e)
    }

    fn finish(&mut self, from: &str, sid: u32, material: &[u8], e: &lo::Encrypted) -> Result<Decrypted, DecryptError> {
        let trust = self.ids.peers.get(from).and_then(|p| p.devices.get(&sid)).map(|d| d.trust).unwrap_or(Trust::Undecided);
        let Some(payload) = e.payload.as_ref() else {
            return Ok(Decrypted { body: None, device: sid, trust, used_prekey: false });
        };
        // key ‖ tag (current clients), or a bare key with the tag at the end of the payload.
        let (key, mut data) = match material.len() {
            32 => {
                let mut d = payload.data.clone();
                d.extend_from_slice(&material[16..]);
                (&material[..16], d)
            }
            16 => (material, payload.data.clone()),
            _ => return Err(DecryptError::Failed("unexpected key length".into())),
        };
        if e.header.iv.data.len() != NONCE_LEN {
            return Err(DecryptError::Failed("This message uses an old 16-byte IV, which Arkta can't read.".into()));
        }
        let k = LessSafeKey::new(UnboundKey::new(&AES_128_GCM, key).map_err(|_| DecryptError::Failed("key".into()))?);
        let nonce = Nonce::try_assume_unique_for_key(&e.header.iv.data).map_err(|_| DecryptError::Failed("iv".into()))?;
        let plain = k.open_in_place(nonce, Aad::empty(), &mut data).map_err(|_| DecryptError::Failed("The message was changed or damaged on the way.".into()))?;
        let body = String::from_utf8(plain.to_vec()).map_err(|_| DecryptError::Failed("not text".into()))?;
        Ok(Decrypted { body: Some(body), device: sid, trust, used_prekey: false })
    }

    pub fn set_trust(&mut self, jid: &str, device: u32, trust: Trust) -> bool {
        let Some(d) = self.ids.peers.get_mut(&jid.to_lowercase()).and_then(|p| p.devices.get_mut(&device)) else { return false };
        if d.key.is_none() {
            return false;
        }
        d.trust = trust;
        self.dirty = true;
        true
    }

    pub fn set_enabled(&mut self, jid: &str, on: Option<bool>) {
        self.ids.peers.entry(jid.to_lowercase()).or_default().enabled = on;
        self.dirty = true;
    }

    /// Whether messages to `jid` are encrypted: your choice, or on when they publish devices.
    pub fn enabled(&self, jid: &str) -> bool {
        match self.peer(jid) {
            Some(Peer { enabled: Some(on), .. }) => *on,
            // Once they've had devices it stays on, even if the list is later empty: a server
            // can't switch encryption off by hiding them. Only the user can.
            Some(p) => !p.devices.is_empty(),
            None => false,
        }
    }

    /// What the UI shows for a chat: their devices and our other ones.
    pub fn view(&self, jid: &str) -> crate::ipc::OmemoChat {
        let jid_l = jid.to_lowercase();
        let list = |who: &str, own: bool| -> Vec<crate::ipc::OmemoDevice> {
            self.ids
                .peers
                .get(who)
                .map(|p| {
                    p.devices
                        .iter()
                        .filter(|(_, d)| d.active || d.trust == Trust::Verified)
                        .map(|(id, d)| crate::ipc::OmemoDevice {
                            id: *id,
                            fingerprint: d.key.as_deref().map(fingerprint),
                            trust: d.trust.name(),
                            active: d.active,
                            own,
                        })
                        .collect()
                })
                .unwrap_or_default()
        };
        let mut devices = list(&jid_l, false);
        if jid_l != self.own {
            devices.extend(list(&self.own, true));
        }
        crate::ipc::OmemoChat {
            jid: jid.to_string(),
            enabled: self.enabled(jid),
            choice: self.peer(jid).and_then(|p| p.enabled),
            available: self.peer(jid).is_some_and(|p| p.devices.values().any(|d| d.active)),
            devices,
        }
    }

    // ───── saving ─────

    fn to_saved(&self) -> Saved {
        Saved {
            v: 1,
            device_id: self.device_id,
            registration_id: self.ids.registration_id,
            identity: self.ids.pair.serialize().to_vec(),
            signed_id: self.signed_id,
            signed: self.signed.0.clone(),
            prekeys: self.prekeys.0.clone(),
            next_prekey: self.next_prekey,
            sessions: self.sessions.0.clone(),
            peers: self.ids.peers.clone(),
        }
    }

    fn from_saved(own: &str, s: Saved) -> Result<Self, String> {
        Ok(Omemo {
            own: own.to_lowercase(),
            device_id: s.device_id,
            signed_id: s.signed_id,
            next_prekey: s.next_prekey,
            ids: Ids { pair: IdentityKeyPair::try_from(&s.identity[..]).map_err(failed)?, registration_id: s.registration_id, peers: s.peers },
            sessions: Sessions(s.sessions),
            prekeys: PreKeys(s.prekeys),
            signed: Signed(s.signed),
            kyber: NoKyber,
            dirty: false,
        })
    }
}

fn map_decrypt(e: SignalProtocolError) -> DecryptError {
    match e {
        SignalProtocolError::DuplicatedMessage(..) => DecryptError::Duplicate,
        SignalProtocolError::UntrustedIdentity(_) => DecryptError::Failed("The sender's device key changed. Check their fingerprints.".into()),
        SignalProtocolError::InvalidPreKeyId => DecryptError::Failed("It used a prekey this device no longer has.".into()),
        SignalProtocolError::SessionNotFound(_) | SignalProtocolError::InvalidMessage(..) => DecryptError::Failed("There's no working session with the sender's device.".into()),
        e => DecryptError::Failed(failed(e)),
    }
}

// ───────────── the file ─────────────

const MAGIC: &[u8] = b"ARKO1";

/// Where an account's OMEMO file lives (no address ever becomes a path).
pub fn path_for(root: &Path, own: &str) -> PathBuf {
    let d = Sha256::digest(format!("arkta-omemo:{}", own.to_lowercase()).as_bytes());
    let name: String = d.iter().take(16).map(|b| format!("{b:02x}")).collect();
    root.join(format!("{name}.ark"))
}

fn aad(path: &Path) -> Vec<u8> {
    format!("arkta-omemo-v1:{}", path.file_stem().and_then(|s| s.to_str()).unwrap_or("")).into_bytes()
}

/// The device's OMEMO key from the Keychain/Keystore, made there the first time. A key that
/// can't be read is an error: a new one would make the saved identity unreadable.
pub fn keychain_key() -> Result<[u8; 32], String> {
    let b64 = base64::engine::general_purpose::STANDARD;
    if let Some(saved) = crate::keychain::omemo_key_load()? {
        let bytes = b64.decode(saved.trim()).map_err(|_| "The saved OMEMO key is damaged.".to_string())?;
        return bytes.try_into().map_err(|_| "The saved OMEMO key is damaged.".to_string());
    }
    let mut k = [0u8; 32];
    aws_lc_rs::rand::fill(&mut k).map_err(|_| "Could not make an OMEMO key.".to_string())?;
    crate::keychain::omemo_key_store(&b64.encode(k))?;
    Ok(k)
}

/// Load the account's OMEMO state, or make a new identity if there is none yet. An existing
/// file that won't open is an error (never replaced: that would lose the identity).
pub fn load_or_create(path: &Path, own: &str, key: &[u8; 32]) -> Result<Omemo, String> {
    let k = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, key).map_err(|_| "key")?);
    match std::fs::read(path) {
        Ok(sealed) => {
            let rest = sealed.strip_prefix(MAGIC).ok_or("Arkta's OMEMO file is damaged.")?;
            if rest.len() < NONCE_LEN {
                return Err("Arkta's OMEMO file is damaged.".into());
            }
            let (n, ct) = rest.split_at(NONCE_LEN);
            let mut buf = ct.to_vec();
            let plain = k
                .open_in_place(Nonce::try_assume_unique_for_key(n).map_err(|_| "nonce")?, Aad::from(aad(path)), &mut buf)
                .map_err(|_| "Arkta couldn't open its OMEMO keys with the key in this device's secure storage.")?;
            let saved: Saved = serde_json::from_slice(plain).map_err(|_| "Arkta's OMEMO file is damaged.")?;
            Omemo::from_saved(own, saved)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Omemo::create(own),
        Err(_) => Err("Arkta couldn't read its OMEMO file.".into()),
    }
}

/// Save (sealed, written to a temporary file then renamed, 0600 in a 0700 folder).
pub fn save(path: &Path, o: &mut Omemo, key: &[u8; 32]) -> Result<(), String> {
    let k = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, key).map_err(|_| "key")?);
    let mut data = serde_json::to_vec(&o.to_saved()).map_err(failed)?;
    let mut nonce = [0u8; NONCE_LEN];
    aws_lc_rs::rand::fill(&mut nonce).map_err(|_| "random")?;
    k.seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::from(aad(path)), &mut data).map_err(|_| "seal")?;
    let mut out = MAGIC.to_vec();
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&data);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(failed)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
        }
    }
    let tmp = path.with_extension("tmp");
    {
        use std::io::Write;
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp).map_err(failed)?;
        f.write_all(&out).map_err(failed)?;
        f.flush().map_err(failed)?;
    }
    std::fs::rename(&tmp, path).map_err(failed)?;
    o.dirty = false;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn publish(o: &Omemo) -> lo::Bundle {
        // Through XML, as it would travel.
        let el: tokio_xmpp::minidom::Element = o.bundle().unwrap().into();
        lo::Bundle::try_from(el).unwrap()
    }

    fn wire(e: lo::Encrypted) -> lo::Encrypted {
        let el: tokio_xmpp::minidom::Element = e.into();
        lo::Encrypted::try_from(el).unwrap()
    }

    fn pair() -> (Omemo, Omemo) {
        let mut a = Omemo::create("alice@example.org").unwrap();
        let mut b = Omemo::create("Bob@example.org").unwrap();
        a.set_device_list("bob@example.org", &[b.device_id()]);
        b.set_device_list("alice@example.org", &[a.device_id()]);
        (a, b)
    }

    #[test]
    fn a_conversation_both_ways_through_published_bundles() {
        let (mut a, mut b) = pair();
        // Devices known, no session yet: nothing to encrypt for.
        assert_eq!(a.encrypt("bob@example.org", Some("x"), None), Err(EncryptError::NoDevices));
        assert_eq!(a.missing_sessions("bob@example.org"), vec![b.device_id()]);
        a.process_bundle("bob@example.org", b.device_id(), &publish(&b)).unwrap();
        assert!(a.missing_sessions("bob@example.org").is_empty());
        let before = b.prekeys.0.len();
        let m = wire(a.encrypt("bob@example.org", Some("hej Bob ✨"), None).unwrap());
        assert!(m.header.keys[0].prekey);
        assert_eq!(m.header.iv.data.len(), 12);
        let d = b.decrypt("alice@example.org", &m).unwrap();
        assert_eq!(d.body.as_deref(), Some("hej Bob ✨"));
        assert!(d.used_prekey);
        assert_eq!(d.trust, Trust::Blind);
        // The one-time prekey is gone, and is replaced.
        assert_eq!(b.prekeys.0.len(), before - 1);
        assert!(b.top_up_prekeys().unwrap());
        assert_eq!(b.prekeys.0.len() as u32, PREKEYS);
        // Bob answers the prekey message, then replies; Alice's next message is a normal one.
        let kt = wire(b.encrypt("alice@example.org", None, Some(a.device_id())).unwrap());
        assert!(kt.payload.is_none());
        assert_eq!(a.decrypt("bob@example.org", &kt).unwrap().body, None);
        let r = wire(b.encrypt("alice@example.org", Some("hi"), None).unwrap());
        assert_eq!(a.decrypt("bob@example.org", &r).unwrap().body.as_deref(), Some("hi"));
        let m2 = a.encrypt("bob@example.org", Some("again"), None).unwrap();
        assert!(!m2.header.keys[0].prekey);
        assert_eq!(b.decrypt("alice@example.org", &m2).unwrap().body.as_deref(), Some("again"));
        // Seen again (the server's history): a duplicate, not an error to show.
        assert_eq!(b.decrypt("alice@example.org", &m2), Err(DecryptError::Duplicate));
    }

    #[test]
    fn tampering_and_strangers_are_refused() {
        let (mut a, mut b) = pair();
        a.process_bundle("bob@example.org", b.device_id(), &publish(&b)).unwrap();
        let mut m = a.encrypt("bob@example.org", Some("secret"), None).unwrap();
        m.payload.as_mut().unwrap().data[0] ^= 1;
        assert!(matches!(b.decrypt("alice@example.org", &m), Err(DecryptError::Failed(_))));
        // Not for this device.
        let mut c = Omemo::create("carol@example.org").unwrap();
        c.set_device_list("bob@example.org", &[b.device_id()]);
        c.process_bundle("bob@example.org", b.device_id(), &publish(&b)).unwrap();
        let to_bob = c.encrypt("bob@example.org", Some("hi"), None).unwrap();
        assert_eq!(a.decrypt("carol@example.org", &to_bob), Err(DecryptError::NotForUs));
        // A bundle with a forged signature doesn't start a session.
        let mut bad = publish(&b);
        bad.signed_pre_key_signature.as_mut().unwrap().data[3] ^= 1;
        let mut d = Omemo::create("dave@example.org").unwrap();
        d.set_device_list("bob@example.org", &[b.device_id()]);
        assert!(d.process_bundle("bob@example.org", b.device_id(), &bad).is_err());
        // Our own message seen again is ours, not an error.
        let mine = a.encrypt("bob@example.org", Some("x"), None).unwrap();
        assert_eq!(a.decrypt("alice@example.org", &mine), Err(DecryptError::Own));
    }

    #[test]
    fn blind_trust_until_a_device_is_verified() {
        let (mut a, b) = pair();
        a.process_bundle("bob@example.org", b.device_id(), &publish(&b)).unwrap();
        assert!(a.enabled("bob@example.org"));
        let view = a.view("bob@example.org");
        assert_eq!(view.devices.len(), 1);
        assert_eq!(view.devices[0].trust, "trusted");
        assert_eq!(view.devices[0].fingerprint.as_ref().unwrap().len(), 64 + 7);
        assert!(a.set_trust("bob@example.org", b.device_id(), Trust::Verified));
        // A new device after verifying waits for a decision, and gets nothing meanwhile.
        let b2 = Omemo::create("bob@example.org").unwrap();
        a.set_device_list("bob@example.org", &[b.device_id(), b2.device_id()]);
        a.process_bundle("bob@example.org", b2.device_id(), &publish(&b2)).unwrap();
        let m = a.encrypt("bob@example.org", Some("x"), None).unwrap();
        assert_eq!(m.header.keys.iter().map(|k| k.rid).collect::<Vec<_>>(), vec![b.device_id()]);
        // Distrusting the only usable one leaves nothing to send to: never plaintext.
        a.set_trust("bob@example.org", b.device_id(), Trust::Distrusted);
        assert_eq!(a.encrypt("bob@example.org", Some("x"), None), Err(EncryptError::NoTrusted));
        // Nor does an emptied device list (which a server could fake) bring plaintext back.
        a.set_device_list("bob@example.org", &[]);
        assert!(a.enabled("bob@example.org"));
        assert_eq!(a.encrypt("bob@example.org", Some("x"), None), Err(EncryptError::NoDevices));
        // Turning it off is your explicit choice.
        a.set_enabled("bob@example.org", Some(false));
        assert!(!a.enabled("bob@example.org"));
        // Nobody publishing devices: off unless you said otherwise.
        assert!(!a.enabled("nobody@example.org"));
        assert_eq!(a.encrypt("nobody@example.org", Some("x"), None), Err(EncryptError::NoDevices));
    }

    #[test]
    fn own_other_devices_get_a_copy() {
        let (mut a, b) = pair();
        let a2 = Omemo::create("alice@example.org").unwrap();
        a.set_device_list("alice@example.org", &[a.device_id(), a2.device_id()]);
        assert_eq!(a.missing_sessions("alice@example.org"), vec![a2.device_id()]);
        a.process_bundle("bob@example.org", b.device_id(), &publish(&b)).unwrap();
        a.process_bundle("alice@example.org", a2.device_id(), &publish(&a2)).unwrap();
        let m = a.encrypt("bob@example.org", Some("x"), None).unwrap();
        let mut rids: Vec<u32> = m.header.keys.iter().map(|k| k.rid).collect();
        rids.sort();
        let mut want = vec![b.device_id(), a2.device_id()];
        want.sort();
        assert_eq!(rids, want);
    }

    #[test]
    fn saved_and_loaded_sealed() {
        let dir = std::env::temp_dir().join(format!("arkta-omemo-test-{}", random_u32(u32::MAX)));
        let path = path_for(&dir, "Alice@example.org");
        let key = [5u8; 32];
        let (mut a, mut b) = pair();
        a.process_bundle("bob@example.org", b.device_id(), &publish(&b)).unwrap();
        save(&path, &mut a, &key).unwrap();
        assert!(!a.dirty);
        let raw = std::fs::read(&path).unwrap();
        assert!(raw.starts_with(MAGIC));
        assert!(!String::from_utf8_lossy(&raw).contains("bob@example.org"));
        let mut again = load_or_create(&path, "alice@example.org", &key).unwrap();
        assert_eq!(again.device_id(), a.device_id());
        assert_eq!(again.own_fingerprint(), a.own_fingerprint());
        let m = again.encrypt("bob@example.org", Some("after a restart"), None).unwrap();
        assert_eq!(b.decrypt("alice@example.org", &m).unwrap().body.as_deref(), Some("after a restart"));
        // The wrong key doesn't open it, and the file is left alone.
        assert!(load_or_create(&path, "alice@example.org", &[6u8; 32]).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), raw);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
