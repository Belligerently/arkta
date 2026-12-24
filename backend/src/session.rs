// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! One XMPP account session, built on tokio-xmpp's `StanzaStream`.
//!
//! We use `StanzaStream::new` with our own connector instead of
//! `tokio_xmpp::Client` because the stock connector retries authentication
//! failures forever without surfacing them. Our connector reuses the
//! library's TLS connectors and SASL `client_login`, but reports failures
//! to the UI and treats bad credentials / first-connect failures as fatal.
//!
//! On top of 1:1 chat the session implements multi-user chat (XEP-0045),
//! bookmarks (XEP-0402), entity capabilities (XEP-0115) with PEP
//! notifications, and avatars (XEP-0084 with XEP-0153 / vCard fallback).

use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures::StreamExt;
use tokio::sync::{Notify, mpsc, oneshot};
use tokio_xmpp::connect::{DnsConfig, ServerConnector, StartTlsServerConnector};
use tokio_xmpp::minidom::{Element, IntoAttributeValue};
use tokio_xmpp::parsers::{
    avatar::{Data as AvatarData, Info as AvatarInfo, Metadata as AvatarMetadata},
    bookmarks2::Conference,
    caps::{Caps, compute_disco, hash_caps},
    delay::Delay,
    disco::{DiscoInfoQuery, DiscoInfoResult, DiscoItemsQuery, Identity},
    hashes::{Algo, Sha1HexAttribute},
    iq::Iq,
    jid::{BareJid, Jid},
    message::{Id as MessageId, Lang, Message, MessageType},
    ping::Ping,
    muc::user::Status as MucStatus,
    ns,
    occupant_id::OccupantId,
    stanza_id::StanzaId,
    presence::{Presence, Show, Type as PresenceType},
    pubsub::{
        ItemId, NodeName, PubSub,
        event::{Event as PubSubEvent, Payload as PubSubPayload},
        pubsub::{Item as PubSubItem, Items, Publish},
    },
    roster::Roster,
    rsm::SetQuery,
    stanza_error::{DefinedCondition, ErrorType, StanzaError},
    vcard::{VCard, VCardQuery},
    vcard_update::VCardUpdate,
};
use tokio_xmpp::stanzastream::{
    Connection, Event as StreamEv, StanzaStage, StanzaState, StanzaStream, StreamEvent,
};
use tokio_xmpp::xmlstream::{StreamHeader, Timeouts};
use tokio_xmpp::{Error as XmppError, Stanza, error::AuthError};

#[cfg(test)]
mod call_tests;
mod calls;
mod e2ee;
mod edits;
mod extras;
mod features;
#[cfg(test)]
mod wake_tests;

use crate::avatar;
use crate::disco::{self, Outcome, Probe, Resolution};
use crate::ipc::{Bookmark, ConnState, Contact, Event, RoomStatus, now_ms};
use crate::muc;

pub enum SessionCmd {
    /// The app came back to the foreground or the network changed (see `Command::Wake`):
    /// check the connection now rather than in minutes.
    Wake,
    Send {
        to: String,
        body: String,
        client_id: Option<String>,
        replace: Option<String>,
        reply: Option<crate::ipc::ReplyTo>,
    },
    GetContacts,
    JoinRoom {
        room: String,
        nick: String,
        password: Option<String>,
        remember: bool,
        save_password: bool,
    },
    LeaveRoom {
        room: String,
        forget: bool,
    },
    SendRoom {
        room: String,
        body: String,
        client_id: Option<String>,
        replace: Option<String>,
        reply: Option<crate::ipc::ReplyTo>,
    },
    SetAvatar {
        path: String,
    },
    GetAvatar {
        jid: String,
    },
    ResolveAddress {
        jid: String,
        request_id: String,
    },
    DiscoverRooms {
        service: Option<String>,
    },
    AnswerSubscription {
        jid: String,
        accept: bool,
    },
    SetPresence {
        show: String,
        status: Option<String>,
    },
    AddContact {
        jid: String,
        name: Option<String>,
    },
    RenameContact {
        jid: String,
        name: String,
    },
    RemoveContact {
        jid: String,
    },
    ChatState {
        to: String,
        state: String,
    },
    LoadHistory {
        jid: String,
        before: Option<String>,
    },
    /// Second-round XMPP commands (files, reactions, retraction, rooms): see session/extras.rs.
    Extra(crate::ipc::Command),
    Close,
}

impl SessionCmd {
    /// The answer to a command that arrives while there is no live stream
    /// (`None`: nothing to say, e.g. a typing notice).
    pub fn offline_event(&self, message: &str) -> Option<Event> {
        Some(match self {
            SessionCmd::ChatState { .. } | SessionCmd::SetPresence { .. } | SessionCmd::Wake => return None,
            SessionCmd::Extra(cmd) => return extras::offline_event(cmd, message),
            SessionCmd::LoadHistory { jid, before } => Event::History {
                jid: jid.clone(),
                before: before.clone(),
                messages: vec![],
                complete: false,
                room: false,
                error: Some(message.to_string()),
            },
            SessionCmd::ResolveAddress { jid, request_id } => Event::AddressInfo {
                request_id: request_id.clone(),
                jid: jid.clone(),
                kind: crate::ipc::AddressKind::Unknown,
                room: None,
                note: Some(message.to_string()),
            },
            SessionCmd::Send { client_id, .. } => Event::Error {
                code: "not_connected",
                message: message.to_string(),
                client_id: client_id.clone(),
                room: None,
                condition: None,
            },
            SessionCmd::SendRoom {
                client_id, room, ..
            } => Event::Error {
                code: "not_connected",
                message: message.to_string(),
                client_id: client_id.clone(),
                room: Some(room.clone()),
                condition: None,
            },
            // The UI puts the room back to "not joined" on this error.
            SessionCmd::JoinRoom { room, .. } | SessionCmd::LeaveRoom { room, .. } => {
                Event::Error {
                    code: "not_connected",
                    message: message.to_string(),
                    client_id: None,
                    room: Some(room.clone()),
                    condition: None,
                }
            }
            // The directory sheet shows this instead of spinning.
            SessionCmd::DiscoverRooms {
                service: Some(service),
            } => Event::RoomDirectory {
                service: service.clone(),
                items: vec![],
                error: Some(message.to_string()),
            },
            _ => Event::error("not_connected", message),
        })
    }
}

/// What the connector reports back to the session loop.
enum ConnectReport {
    Attempting,
    /// A human-readable sign-in step for the UI log. Never contains secrets.
    Progress(String),
    /// SASL succeeded; the stream worker now binds a resource.
    Authenticated,
    Failed {
        code: &'static str,
        message: String,
        fatal: bool,
    },
}

pub struct SessionHandle {
    pub tx: mpsc::Sender<SessionCmd>,
}

/// Validate input and spawn a session. Returns an error event on bad input.
#[allow(clippy::result_large_err)]
pub fn start(
    jid: &str,
    password: String,
    server: Option<String>,
    // A copy of the password to save in the Keychain once the server accepts it.
    save: Option<String>,
    out: mpsc::UnboundedSender<Event>,
) -> Result<SessionHandle, Event> {
    let jid = BareJid::from_str(jid.trim())
        .map_err(|e| Event::error("invalid_input", format!("Invalid JID: {e}")))?;
    if jid.node().is_none() {
        return Err(Event::error(
            "invalid_input",
            "JID must include a user name (user@example.org)",
        ));
    }
    if password.is_empty() {
        return Err(Event::error("invalid_input", "Password is required"));
    }

    let route = match server.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None => Route::Srv(jid.domain().to_string()),
        Some(hp) => {
            let (host, port) = match hp.rsplit_once(':') {
                Some((h, p)) => (
                    h.to_string(),
                    p.parse::<u16>().map_err(|_| {
                        Event::error("invalid_input", "Server port must be a number")
                    })?,
                ),
                None => (hp.to_string(), 5222),
            };
            Route::Host(crate::resolve::Target { host, port })
        }
    };

    let (tx, rx) = mpsc::channel(64);
    tokio::spawn(run(jid, password, route, save, rx, out));
    Ok(SessionHandle { tx })
}

/// Why a login attempt failed. Auth failures carry a ready-made message.
enum LoginFailure {
    Xmpp(XmppError),
    Auth(String),
}

impl From<XmppError> for LoginFailure {
    fn from(e: XmppError) -> Self {
        LoginFailure::Xmpp(e)
    }
}

fn classify_login(e: &LoginFailure) -> (&'static str, String) {
    match e {
        LoginFailure::Auth(m) => ("auth", m.clone()),
        LoginFailure::Xmpp(e) => classify(e),
    }
}

fn classify(e: &XmppError) -> (&'static str, String) {
    match e {
        XmppError::Auth(a) => (
            "auth",
            format!("Authentication failed: {a}. Check your JID and password."),
        ),
        XmppError::Connection(c) => ("tls", format!("Secure connection failed: {c}")),
        XmppError::Io(io) => ("network", format!("Network error: {io}")),
        XmppError::DnsProto(_) | XmppError::DnsNet(_) | XmppError::Idna => (
            "dns",
            "Could not find an XMPP server for this domain (DNS lookup failed)".into(),
        ),
        XmppError::Disconnected => ("network", "The server closed the connection".into()),
        other => ("protocol", format!("Protocol error: {other}")),
    }
}

/// Connect + TLS + SASL, mirroring tokio-xmpp's internal `client_auth`,
/// built only from the crate's public API.
async fn login<C: ServerConnector>(
    server: C,
    jid: &Jid,
    password: &str,
    timeouts: Timeouts,
    progress: &(dyn Fn(String) + Send + Sync),
) -> Result<Connection, LoginFailure> {
    progress(format!(
        "starting TLS (certificate checked for {})",
        jid.domain()
    ));
    let (pending, channel_binding) = server.connect(jid, ns::JABBER_CLIENT, timeouts).await?;
    let (features, stream) = pending.recv_features().await.map_err(XmppError::from)?;
    // See sasl_select: only bind to tls-exporter when the server supports it.
    let channel_binding = crate::sasl_select::channel_binding_for(channel_binding, &features);
    let mech = crate::sasl_select::expected_mechanism(&features.sasl_mechanisms, &channel_binding);
    let offered: Vec<String> = features.sasl_mechanisms.iter().cloned().collect();
    progress(format!(
        "TLS ok; authenticating with {}",
        mech.unwrap_or("?")
    ));
    let creds = sasl::common::Credentials::default()
        .with_username(jid.node().map(|n| n.as_str()).unwrap_or_default())
        .with_password(password)
        .with_channel_binding(channel_binding);
    let stream = match tokio_xmpp::client_login(stream, features.sasl_mechanisms, creds).await {
        Ok(s) => s,
        Err(XmppError::Auth(AuthError::Fail(cond))) => {
            return Err(LoginFailure::Auth(
                crate::sasl_select::auth_failure_message(&cond, mech),
            ));
        }
        Err(XmppError::Auth(AuthError::NoMechanism)) => {
            return Err(LoginFailure::Auth(format!(
                "The server offers no sign-in method Arkta supports (offered: {}).",
                if offered.is_empty() {
                    "none".to_string()
                } else {
                    offered.join(", ")
                }
            )));
        }
        Err(e) => return Err(e.into()),
    };
    let stream = stream
        .send_header(StreamHeader {
            to: Some(Cow::Borrowed(jid.domain().as_str())),
            from: None,
            id: None,
        })
        .await
        .map_err(XmppError::from)?;
    let (features, stream) = stream.recv_features().await.map_err(XmppError::from)?;
    Ok(Connection {
        stream: stream.box_stream(),
        features,
        identity: jid.clone(),
    })
}

/// How to find the server: SRV records for the account's domain, or a host
/// the user typed in "Server settings".
#[derive(Clone)]
enum Route {
    Srv(String),
    Host(crate::resolve::Target),
}

/// Bound on TLS + SASL once a TCP connection is up.
const LOGIN_TIMEOUT: Duration = Duration::from_secs(20);
/// How long a ping sent on wake may go unanswered before the connection is replaced.
const WAKE_PROBE: Duration = Duration::from_secs(8);
/// After SASL, the server must finish binding a resource within this time.
const BIND_TIMEOUT: Duration = Duration::from_secs(20);

fn make_connector(
    route: Route,
    jid: Jid,
    password: String,
    ever_online: Arc<AtomicBool>,
    reports: mpsc::UnboundedSender<ConnectReport>,
    wake: Arc<Notify>,
) -> Connector {
    Box::new(move |_pref, mut slot: oneshot::Sender<Connection>| {
        let (route, jid, password) = (route.clone(), jid.clone(), password.clone());
        let (ever_online, reports, wake) = (ever_online.clone(), reports.clone(), wake.clone());
        tokio::spawn(async move {
            let mut delay = Duration::from_secs(1);
            loop {
                let _ = reports.send(ConnectReport::Attempting);
                let rep = reports.clone();
                let progress = move |s: String| {
                    let _ = rep.send(ConnectReport::Progress(s));
                };
                let attempt = async {
                    let targets = match &route {
                        Route::Srv(domain) => crate::resolve::targets(domain, &progress)
                            .await
                            .map_err(|m| ("dns", m))?,
                        Route::Host(t) => vec![t.clone()],
                    };
                    let addr = crate::resolve::reach(&targets, &progress)
                        .await
                        .map_err(|m| ("network", m))?;
                    let server = StartTlsServerConnector::from(DnsConfig::Addr {
                        addr: addr.to_string(),
                    });
                    match tokio::time::timeout(
                        LOGIN_TIMEOUT,
                        login(server, &jid, &password, Timeouts::default(), &progress),
                    )
                    .await
                    {
                        Ok(Ok(conn)) => Ok(conn),
                        Ok(Err(e)) => Err(classify_login(&e)),
                        Err(_) => Err((
                            "network",
                            format!(
                                "The server at {addr} did not finish TLS and sign-in within {} s.",
                                LOGIN_TIMEOUT.as_secs()
                            ),
                        )),
                    }
                }
                .await;
                let (code, message) = match attempt {
                    Ok(conn) => {
                        progress("signed in; starting session (resource binding)".into());
                        let _ = reports.send(ConnectReport::Authenticated);
                        let _ = slot.send(conn);
                        return;
                    }
                    Err(e) => e,
                };
                // Bad credentials are always fatal; so is any failure before
                // we have ever been online (the user is on the login screen).
                let fatal = code == "auth" || !ever_online.load(Ordering::SeqCst);
                let _ = reports.send(ConnectReport::Failed {
                    code,
                    message,
                    fatal,
                });
                if fatal {
                    // Keep the slot alive until the session drops the stream,
                    // so the stream worker does not treat it as a crash.
                    slot.closed().await;
                    return;
                }
                tokio::select! {
                    _ = tokio::time::sleep(delay) => {}
                    _ = slot.closed() => return,
                    // Back in the app or on a new network: try now, and start the back-off over.
                    _ = wake.notified() => {
                        delay = Duration::from_secs(1);
                        continue;
                    }
                }
                delay = (delay * 2).min(Duration::from_secs(30));
            }
        });
    })
}

// ───────────────────────────── session state ─────────────────────────────

const CAPS_NODE: &str = "urn:arkta:client";
const IQ_TIMEOUT: Duration = Duration::from_secs(20);
/// Outgoing chat ids remembered for matching bounces.
const DM_SENT_KEEP: usize = 500;
const PUBLISH_TIMEOUT: Duration = Duration::from_secs(40);
/// Address detection should feel interactive; give up on disco sooner.
const DISCO_TIMEOUT: Duration = Duration::from_secs(10);

/// What an outstanding IQ request was for.
enum Pending {
    Roster,
    Bookmarks,
    BookmarkWrite {
        room: String,
    },
    AvatarMeta {
        jid: String,
        key: String,
    },
    AvatarData {
        jid: String,
        id: String,
        key: String,
    },
    VCard {
        jid: String,
        key: String,
        explicit: bool,
    },
    PublishData {
        png: Vec<u8>,
        id: String,
        size: u32,
    },
    PublishMeta {
        png: Vec<u8>,
        id: String,
    },
    RoomConfig {
        room: String,
    },
    /// disco#info on the address being resolved.
    Resolve {
        request_id: String,
        input: String,
        jid: BareJid,
    },
    /// disco#info on its domain, when the first probe was not conclusive.
    ResolveDomain {
        request_id: String,
        input: String,
        jid: BareJid,
        target: Probe,
    },
    /// disco#items on the account's server (MUC service discovery).
    ServiceItems {
        batch: u64,
    },
    /// disco#info on one item of the server.
    ServiceInfo {
        batch: u64,
        jid: String,
    },
    /// disco#items on a MUC service (public room list).
    Directory {
        service: String,
    },
    /// disco#info on a room we just joined.
    JoinedRoomInfo {
        room: BareJid,
    },
    /// Turning on message carbons (XEP-0280); failure just means no carbons.
    Carbons,
    /// A roster add / rename / remove.
    RosterSet {
        jid: String,
        what: &'static str,
    },
    /// A history page (XEP-0313), by query id.
    Mam {
        qid: String,
    },
    /// A moderation request (muc#admin): what it was, for the error.
    Admin {
        what: String,
    },
    /// An upload slot request (XEP-0363).
    Upload(extras::UploadJob),
    /// Someone's OMEMO device list (ours included).
    OmemoList {
        jid: String,
    },
    /// Something about a call; `what`: initiate | accept | info | bye.
    Call {
        sid: String,
        what: &'static str,
    },
    /// The server's STUN and TURN servers.
    CallHelpers,
    /// One device's OMEMO bundle.
    OmemoBundle {
        jid: String,
        device: u32,
    },
    /// Publishing our OMEMO device list or bundle (`options`: with open access).
    OmemoPublish {
        node: String,
        payload: Element,
        options: bool,
    },
}

impl Pending {
    fn is_disco(&self) -> bool {
        matches!(
            self,
            Pending::Resolve { .. }
                | Pending::ResolveDomain { .. }
                | Pending::ServiceItems { .. }
                | Pending::ServiceInfo { .. }
                | Pending::Directory { .. }
                | Pending::JoinedRoomInfo { .. }
        )
    }
}

/// An in-flight MUC service discovery.
struct ServiceScan {
    batch: u64,
    remaining: usize,
    found: Vec<String>,
    /// List the rooms of every service found when done.
    browse: bool,
}

/// Results of blocking work fed back into the session loop.
enum Internal {
    PublishAvatar(avatar::Prepared),
    AvatarFailed(String),
    Uploaded(extras::Uploaded),
    /// From the connection of a call (by its id); an error is why it ended.
    Call(String, Result<crate::voice::peer::PeerNews, &'static str>),
}

/// Run a short blocking call (the Keychain) from the session task without stalling the runtime.
fn blocking<T>(f: impl FnOnce() -> T) -> T {
    match tokio::runtime::Handle::try_current().map(|h| h.runtime_flavor()) {
        Ok(tokio::runtime::RuntimeFlavor::MultiThread) => tokio::task::block_in_place(f),
        _ => f(),
    }
}

struct Room {
    nick: String,
    /// In memory to rejoin after a reconnect; also in the Keychain/Keystore if you chose to save it.
    password: Option<String>,
    /// Save the password once the room accepts it.
    save_pw: bool,
    /// The password came from the Keychain/Keystore (a rejection removes it there).
    saved_pw: bool,
    joined: bool,
    name: Option<String>,
    /// Occupants' real addresses, where the room shows them (for bans).
    real: HashMap<String, BareJid>,
}

type ResourcePresence = (u8, &'static str, Option<String>);

struct Ctx {
    own: BareJid,
    out: mpsc::UnboundedSender<Event>,
    internal: mpsc::UnboundedSender<Internal>,
    online: Arc<AtomicBool>,
    pending: HashMap<String, (Pending, Instant)>,
    counter: u64,
    rooms: BTreeMap<BareJid, Room>,
    /// Outgoing groupchat message id → UI client_id (matched on reflection).
    room_sent: HashMap<String, Option<String>>,
    /// Outgoing chat message id → UI client_id, so a bounce can mark the
    /// right bubble failed. Newest `DM_SENT_KEEP` only.
    dm_sent: HashMap<String, Option<String>>,
    dm_sent_order: std::collections::VecDeque<String>,
    /// Roster subscription state per bare JID ("none", "to", "from", "both").
    roster: HashMap<String, String>,
    bookmarks: BTreeMap<BareJid, Conference>,
    /// bare JID → resource → (rank, show, status)
    presence: HashMap<String, HashMap<String, ResourcePresence>>,
    shown: HashMap<String, (&'static str, Option<String>)>,
    avatars: Arc<Mutex<avatar::Cache>>,
    disco: DiscoInfoResult,
    caps: Caps,
    /// disco#info of domains, cached for the session (address detection).
    domain_info: HashMap<String, disco::Info>,
    /// MUC services of the account's server, once discovered.
    services: Option<Vec<String>>,
    scan: Option<ServiceScan>,
    /// Your chosen availability (`online` | `away` | `xa` | `dnd`) and status.
    my_show: &'static str,
    my_status: Option<String>,
    /// People who sent us chat states (we may send ours to them).
    chat_peers: HashSet<String>,
    /// History requests waiting for their end.
    mam: HashMap<String, features::MamQuery>,
    /// The server's upload service (XEP-0363) and its size limit, once found.
    upload: Option<(String, Option<u64>)>,
    /// OMEMO (see `e2ee.rs`).
    e2ee: e2ee::E2ee,
    /// The call you're in, or that rings.
    call: Option<calls::Call>,
    /// This connection's full address.
    bound: Option<String>,
}

fn our_disco() -> DiscoInfoResult {
    let features = [
        ns::DISCO_INFO,
        ns::CAPS,
        ns::MUC,
        // Typing notices (XEP-0085) and delivery receipts (XEP-0184).
        ns::CHATSTATES,
        ns::RECEIPTS,
        // Corrections (XEP-0308) and replies (XEP-0461).
        ns::MESSAGE_CORRECT,
        edits::NS_REPLY,
        // Reactions (XEP-0444), retraction (XEP-0424) and shared links (XEP-0066).
        ns::REACTIONS,
        extras::NS_RETRACT,
        ns::OOB,
        "urn:xmpp:avatar:metadata+notify",
        "urn:xmpp:bookmarks:1+notify",
        // OMEMO device lists of contacts (and our own other devices).
        "eu.siacs.conversations.axolotl.devicelist+notify",
    ];
    let features = features.iter().chain(&calls::FEATURES);
    DiscoInfoResult {
        node: None,
        identities: vec![Identity::new("client", "pc", "en", "Arkta")],
        features: features.map(|f| f.to_string()).collect(),
        extensions: vec![],
    }
}

fn show_of(p: &Presence) -> (u8, &'static str) {
    match p.show {
        Some(Show::Chat) => (5, "chat"),
        None => (4, "online"),
        Some(Show::Away) => (3, "away"),
        Some(Show::Xa) => (2, "xa"),
        Some(Show::Dnd) => (1, "dnd"),
    }
}

fn status_of(p: &Presence) -> Option<String> {
    p.statuses
        .get(&Lang::default())
        .or_else(|| p.statuses.values().next())
        .cloned()
        .filter(|s| !s.is_empty())
}

fn first_body(m: &Message) -> Option<String> {
    m.bodies
        .get(&Lang::default())
        .or_else(|| m.bodies.values().next())
        .cloned()
}

fn vcard_update(payloads: &[Element]) -> Option<VCardUpdate> {
    payloads
        .iter()
        .find(|p| p.is("x", ns::VCARD_UPDATE))
        .and_then(|p| VCardUpdate::try_from(p.clone()).ok())
}

fn roster_items(r: Roster) -> Vec<Contact> {
    r.items
        .into_iter()
        .map(|i| Contact {
            jid: i.jid.to_string(),
            pending: i.ask == tokio_xmpp::parsers::roster::Ask::Subscribe,
            name: i.name,
            subscription: format!("{:?}", i.subscription).to_lowercase(),
        })
        .collect()
}

fn pubsub_items(payload: Option<Element>) -> Vec<PubSubItem> {
    match payload.map(PubSub::try_from) {
        Some(Ok(PubSub::Items(items))) => items.items,
        _ => vec![],
    }
}

fn items_query(node: &str, id: Option<String>, max: Option<u32>) -> PubSub {
    PubSub::Items(Items {
        max_items: max,
        node: NodeName(node.to_string()),
        subid: None,
        items: id
            .map(|id| {
                vec![PubSubItem {
                    id: Some(ItemId(id)),
                    publisher: None,
                    payload: None,
                }]
            })
            .unwrap_or_default(),
    })
}

impl Ctx {
    fn new(
        own: BareJid,
        out: mpsc::UnboundedSender<Event>,
        internal: mpsc::UnboundedSender<Internal>,
        online: Arc<AtomicBool>,
    ) -> Self {
        let disco = our_disco();
        let hash = hash_caps(&compute_disco(&disco), Algo::Sha_1).expect("sha-1 is supported");
        Ctx {
            own,
            out,
            internal,
            online,
            pending: HashMap::new(),
            counter: 0,
            rooms: BTreeMap::new(),
            room_sent: HashMap::new(),
            dm_sent: HashMap::new(),
            dm_sent_order: std::collections::VecDeque::new(),
            roster: HashMap::new(),
            bookmarks: BTreeMap::new(),
            presence: HashMap::new(),
            shown: HashMap::new(),
            avatars: Arc::new(Mutex::new(avatar::Cache::default())),
            caps: Caps::new(CAPS_NODE, hash),
            disco,
            domain_info: HashMap::new(),
            services: None,
            scan: None,
            my_show: "online",
            my_status: None,
            chat_peers: HashSet::new(),
            mam: HashMap::new(),
            upload: None,
            e2ee: e2ee::E2ee::default(),
            call: None,
            bound: None,
        }
    }

    fn emit(&self, ev: Event) {
        let _ = self.out.send(ev);
    }

    fn room_error(
        &self,
        room: &BareJid,
        message: impl Into<String>,
        client_id: Option<String>,
        condition: Option<String>,
    ) {
        self.emit(Event::Error {
            code: "room",
            message: message.into(),
            client_id,
            room: Some(room.to_string()),
            condition,
        });
    }

    fn next_id(&mut self, prefix: &str) -> String {
        self.counter += 1;
        format!("{prefix}-{}-{}", now_ms(), self.counter)
    }

    async fn send(&self, stream: &mut StanzaStream, st: impl Into<Stanza>) {
        stream.send(Box::new(st.into())).await;
    }

    async fn iq(
        &mut self,
        stream: &mut StanzaStream,
        prefix: &str,
        build: impl FnOnce(String) -> Iq,
        p: Pending,
    ) {
        let id = self.next_id(prefix);
        let timeout = match p {
            Pending::PublishData { .. } | Pending::PublishMeta { .. } => PUBLISH_TIMEOUT,
            ref d if d.is_disco() => DISCO_TIMEOUT,
            _ => IQ_TIMEOUT,
        };
        self.pending
            .insert(id.clone(), (p, Instant::now() + timeout));
        self.send(stream, build(id)).await;
    }

    fn begin_fetch(&self, key: &str) -> bool {
        self.avatars
            .lock()
            .unwrap()
            .inflight
            .insert(key.to_string())
    }

    fn end_fetch(&self, key: &str) {
        self.avatars.lock().unwrap().inflight.remove(key);
    }

    /// Decode an untrusted avatar off the async runtime, cache and emit it.
    fn process_avatar(&self, jid: String, bytes: Vec<u8>, expected: Option<String>, key: String) {
        let cache = self.avatars.clone();
        let out = self.out.clone();
        tokio::task::spawn_blocking(move || {
            let hash = avatar::sha1_hex(&bytes);
            let result = match &expected {
                Some(e) if !e.eq_ignore_ascii_case(&hash) => Err("hash mismatch".to_string()),
                _ => avatar::incoming_to_data_uri(&bytes),
            };
            let mut c = cache.lock().unwrap();
            c.inflight.remove(&key);
            match result {
                Ok(uri) => {
                    c.by_hash.insert(hash.clone(), uri.clone());
                    c.by_jid.insert(jid.clone(), Some(hash));
                    drop(c);
                    let _ = out.send(Event::Avatar {
                        jid,
                        data: Some(uri),
                    });
                }
                Err(e) => eprintln!("[xmpp-core] avatar rejected: {e}"),
            }
        });
    }

    fn set_no_avatar(&self, jid: &str) {
        let changed = {
            let mut c = self.avatars.lock().unwrap();
            c.by_jid.insert(jid.to_string(), None) != Some(None)
        };
        if changed {
            self.emit(Event::Avatar {
                jid: jid.to_string(),
                data: None,
            });
        }
    }

    /// Use a known hash if we already decoded it. Returns true if handled.
    fn use_cached_hash(&self, jid: &str, hash: &str) -> bool {
        let mut c = self.avatars.lock().unwrap();
        if c.by_jid.get(jid) == Some(&Some(hash.to_string())) && c.by_hash.contains_key(hash) {
            return true;
        }
        if let Some(uri) = c.by_hash.get(hash).cloned() {
            c.by_jid.insert(jid.to_string(), Some(hash.to_string()));
            drop(c);
            self.emit(Event::Avatar {
                jid: jid.to_string(),
                data: Some(uri),
            });
            return true;
        }
        false
    }

    // ───────────── avatars ─────────────

    async fn on_avatar_metadata(
        &mut self,
        stream: &mut StanzaStream,
        jid: String,
        md: AvatarMetadata,
    ) {
        self.avatars.lock().unwrap().pep.insert(jid.clone());
        // Prefer an inline PNG; then any inline image (url-only infos are hosted elsewhere).
        let info: Option<&AvatarInfo> = md
            .infos
            .iter()
            .find(|i| i.url.is_none() && i.type_ == "image/png")
            .or_else(|| md.infos.iter().find(|i| i.url.is_none()));
        let Some(info) = info else {
            self.set_no_avatar(&jid);
            return;
        };
        let Some(id) = info.id.clone().into_attribute_value() else {
            return;
        };
        if self.use_cached_hash(&jid, &id) {
            return;
        }
        let key = format!("data:{jid}#{id}");
        if !self.begin_fetch(&key) {
            return;
        }
        let to = Jid::from_str(&jid).ok();
        let query = items_query(ns::AVATAR_DATA, Some(id.clone()), None);
        self.iq(
            stream,
            "avd",
            |iid| {
                let iq = Iq::from_get(iid, query);
                match to {
                    Some(t) => iq.with_to(t),
                    None => iq,
                }
            },
            Pending::AvatarData { jid, id, key },
        )
        .await;
    }

    async fn fetch_vcard(&mut self, stream: &mut StanzaStream, jid: String, explicit: bool) {
        let key = format!("vcard:{jid}");
        if !self.begin_fetch(&key) {
            return;
        }
        let Ok(to) = Jid::from_str(&jid) else {
            self.end_fetch(&key);
            return;
        };
        self.iq(
            stream,
            "vc",
            |id| Iq::from_get(id, VCardQuery).with_to(to),
            Pending::VCard { jid, key, explicit },
        )
        .await;
    }

    /// Explicit `get_avatar`: re-emit from cache, else fetch.
    async fn get_avatar(&mut self, stream: &mut StanzaStream, jid: String) {
        let Ok(parsed) = Jid::from_str(jid.trim()) else {
            self.emit(Event::error("invalid_input", "Invalid JID for avatar"));
            return;
        };
        let jid = parsed.to_string();
        let cached = self.avatars.lock().unwrap().uri_for(&jid);
        if let Some(data) = cached {
            self.emit(Event::Avatar { jid, data });
            return;
        }
        let is_room_thing = self.rooms.contains_key(&parsed.to_bare());
        if parsed.resource().is_some() || is_room_thing {
            self.fetch_vcard(stream, jid, true).await;
            return;
        }
        let key = format!("meta:{jid}");
        if !self.begin_fetch(&key) {
            return;
        }
        let query = items_query(ns::AVATAR_METADATA, None, Some(1));
        self.iq(
            stream,
            "avm",
            |id| Iq::from_get(id, query).with_to(parsed),
            Pending::AvatarMeta { jid, key },
        )
        .await;
    }

    /// XEP-0153 hint in a presence (contacts and room occupants).
    async fn on_vcard_hint(&mut self, stream: &mut StanzaStream, jid: String, update: VCardUpdate) {
        if self.avatars.lock().unwrap().pep.contains(&jid) {
            return;
        }
        let Some(photo) = update.photo else {
            return; // no <photo/>: client not ready to advertise, keep what we have
        };
        match photo.data {
            None => self.set_no_avatar(&jid),
            Some(h) => {
                let hash = avatar::hex(&h);
                if !self.use_cached_hash(&jid, &hash) {
                    self.fetch_vcard(stream, jid, false).await;
                }
            }
        }
    }

    async fn on_set_avatar(&mut self, stream: &mut StanzaStream, p: avatar::Prepared) {
        let data = AvatarData {
            data: p.png.clone(),
        };
        let query = PubSub::Publish {
            publish: Publish {
                node: NodeName(ns::AVATAR_DATA.to_string()),
                items: vec![PubSubItem {
                    id: Some(ItemId(p.id.clone())),
                    publisher: None,
                    payload: Some(data.into()),
                }],
            },
            publish_options: None,
        };
        self.iq(
            stream,
            "pubd",
            |id| Iq::from_set(id, query),
            Pending::PublishData {
                png: p.png,
                id: p.id,
                size: p.size,
            },
        )
        .await;
    }

    // ───────────── rooms ─────────────

    async fn join_room(
        &mut self,
        stream: &mut StanzaStream,
        room: &str,
        nick: &str,
        password: Option<String>,
        remember: bool,
        save_password: bool,
    ) {
        let room = match muc::parse_room(room) {
            Ok(r) => r,
            Err(e) => return self.emit(Event::error("invalid_input", e)),
        };
        let typed = password.filter(|p| !p.is_empty());
        let save_pw = save_password && typed.is_some();
        // No password given: the one you saved for this room, if any.
        let (password, saved_pw) = match typed {
            Some(p) => (Some(p), false),
            None => {
                let (own, r) = (self.own.to_string(), room.to_string());
                match blocking(move || crate::keychain::room_load(&own, &r)) {
                    Some(p) => (Some(p), true),
                    None => (None, false),
                }
            }
        };
        let presence = match muc::join_presence(&room, nick, password.as_deref()) {
            Ok(p) => p,
            Err(e) => return self.room_error(&room, e, None, None),
        };
        let nick = nick.trim().to_string();
        let name = self.bookmarks.get(&room).and_then(|b| b.name.clone());
        if let Some(r) = self.rooms.get(&room)
            && r.joined
            && r.nick == nick
        {
            self.emit(Event::RoomState {
                room: room.to_string(),
                state: RoomStatus::Joined,
                nick: Some(nick),
                name,
            });
            return;
        }
        self.rooms.insert(
            room.clone(),
            Room {
                nick: nick.clone(),
                password: password.clone(),
                save_pw,
                saved_pw,
                joined: false,
                name: name.clone(),
                real: HashMap::new(),
            },
        );
        self.emit(Event::RoomState {
            room: room.to_string(),
            state: RoomStatus::Joining,
            nick: Some(nick.clone()),
            name: name.clone(),
        });
        self.send(stream, presence).await;
        // Joining a bookmarked room the user left turns its autojoin back on.
        if !remember
            && let Some(conf) = self.bookmarks.get(&room).filter(|c| !c.autojoin).cloned()
        {
            self.set_autojoin(stream, &room, conf, true).await;
        } else if remember {
            // Room passwords are never written to server-side bookmarks; they
            // stay in memory for this session's rejoins only.
            let query = muc::bookmark_publish(&room, &nick, name, None);
            let r = room.to_string();
            self.iq(
                stream,
                "bm",
                |id| Iq::from_set(id, query),
                Pending::BookmarkWrite { room: r },
            )
            .await;
        }
    }

    async fn leave_room(&mut self, stream: &mut StanzaStream, room: &str, forget: bool) {
        let room = match muc::parse_room(room) {
            Ok(r) => r,
            Err(e) => return self.emit(Event::error("invalid_input", e)),
        };
        if let Some(r) = self.rooms.remove(&room)
            && let Some(p) = muc::leave_presence(&room, &r.nick)
        {
            self.send(stream, p).await;
        }
        // Leaving for good: its saved password goes too.
        if forget {
            let (own, r) = (self.own.to_string(), room.to_string());
            blocking(move || crate::keychain::room_forget(&own, &r));
        }
        self.emit(Event::RoomState {
            room: room.to_string(),
            state: RoomStatus::Left,
            nick: None,
            name: None,
        });
        if !forget
            && let Some(conf) = self.bookmarks.get(&room).filter(|c| c.autojoin).cloned()
        {
            // Keep the bookmark, but don't rejoin it at the next sign-in.
            self.set_autojoin(stream, &room, conf, false).await;
        }
        if forget {
            self.bookmarks.remove(&room);
            self.emit_bookmarks();
            let query = muc::bookmark_retract(&room);
            let r = room.to_string();
            self.iq(
                stream,
                "bmr",
                |id| Iq::from_set(id, query),
                Pending::BookmarkWrite { room: r },
            )
            .await;
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn send_room(
        &mut self,
        stream: &mut StanzaStream,
        room: &str,
        body: String,
        client_id: Option<String>,
        replace: Option<String>,
        reply: Option<crate::ipc::ReplyTo>,
        extra: Vec<Element>,
        _attachment: Option<crate::ipc::XAttachment>,
    ) {
        let room = match muc::parse_room(room) {
            Ok(r) => r,
            Err(e) => {
                return self.emit(Event::Error {
                    code: "invalid_input",
                    message: e,
                    client_id,
                    room: None,
                    condition: None,
                });
            }
        };
        if !self.rooms.get(&room).is_some_and(|r| r.joined) {
            return self.room_error(&room, "You are not in this room.", client_id, None);
        }
        let id = self.next_id("gc");
        let (text, extras) = edits::outgoing(&body, replace.as_deref(), reply.as_ref());
        let mut msg = Message::new_with_type(MessageType::Groupchat, Some(Jid::from(room.clone()))).with_payloads(extras).with_payloads(extra);
        msg.id = Some(MessageId(id.clone()));
        msg.bodies.insert(Lang::default(), text);
        self.room_sent.insert(id, client_id.clone());
        let mut token = stream.send(Box::new(msg.into())).await;
        let out = self.out.clone();
        let room_s = room.to_string();
        tokio::spawn(async move {
            let ok = matches!(
                tokio::time::timeout(Duration::from_secs(60), token.wait_for(StanzaStage::Sent))
                    .await,
                Ok(Some(StanzaState::Sent { .. } | StanzaState::Acked { .. }))
            );
            if !ok {
                let _ = out.send(Event::Error {
                    code: "send_failed",
                    message: "Message not sent: connection problem".into(),
                    client_id,
                    room: Some(room_s),
                    condition: None,
                });
            }
        });
    }

    /// Rewrite a bookmark with autojoin on or off, keeping its other fields.
    async fn set_autojoin(
        &mut self,
        stream: &mut StanzaStream,
        room: &BareJid,
        mut conf: Conference,
        autojoin: bool,
    ) {
        conf.autojoin = autojoin;
        self.bookmarks.insert(room.clone(), conf.clone());
        self.emit_bookmarks();
        let query = muc::bookmark_set(room, conf);
        let r = room.to_string();
        self.iq(
            stream,
            "bm",
            |id| Iq::from_set(id, query),
            Pending::BookmarkWrite { room: r },
        )
        .await;
    }

    fn emit_bookmarks(&self) {
        let items = self
            .bookmarks
            .iter()
            .map(|(room, c)| Bookmark {
                room: room.to_string(),
                name: c.name.clone(),
                nick: c.nick.as_ref().map(|n| n.to_string()),
                autojoin: c.autojoin,
            })
            .collect();
        self.emit(Event::Bookmarks { items });
    }

    async fn autojoin(&mut self, stream: &mut StanzaStream) {
        let default_nick = self
            .own
            .node()
            .map(|n| n.to_string())
            .unwrap_or_else(|| "me".into());
        let todo: Vec<(String, String, Option<String>)> = self
            .bookmarks
            .iter()
            .filter(|(room, c)| c.autojoin && !self.rooms.contains_key(*room))
            .map(|(room, c)| {
                let nick = c
                    .nick
                    .as_ref()
                    .map(|n| n.to_string())
                    .unwrap_or_else(|| default_nick.clone());
                (room.to_string(), nick, c.password.clone())
            })
            .collect();
        for (room, nick, pw) in todo {
            self.join_room(stream, &room, &nick, pw, false, false).await;
        }
    }

    async fn on_room_presence(&mut self, stream: &mut StanzaStream, room: BareJid, p: Presence) {
        let Some(nick) = p
            .from
            .as_ref()
            .and_then(|f| f.resource())
            .map(|r| r.to_string())
        else {
            return;
        };
        if muc::is_error_presence(&p) {
            let cond = muc::stanza_error(&p.payloads).map(|e| e.defined_condition);
            let message = muc::join_error_message(cond.as_ref());
            let joined = self.rooms.get(&room).is_some_and(|r| r.joined);
            // A saved password the room now refuses is of no use: remove it.
            if !joined
                && matches!(cond, Some(DefinedCondition::NotAuthorized))
                && self.rooms.get(&room).is_some_and(|r| r.saved_pw)
            {
                let (own, r) = (self.own.to_string(), room.to_string());
                blocking(move || crate::keychain::room_forget(&own, &r));
            }
            let condition = cond.as_ref().map(muc::condition_name);
            self.room_error(&room, message, None, condition);
            if !joined {
                self.rooms.remove(&room);
                self.emit(Event::RoomState {
                    room: room.to_string(),
                    state: RoomStatus::Error,
                    nick: None,
                    name: None,
                });
            }
            return;
        }
        let Some(user) = muc::muc_user(&p.payloads) else {
            return;
        };
        let available = p.type_ != PresenceType::Unavailable;
        let our_nick = self
            .rooms
            .get(&room)
            .map(|r| r.nick.clone())
            .unwrap_or_default();
        let is_self = muc::has_status(&user, MucStatus::SelfPresence) || nick == our_nick;
        let item = user.items.first();

        if is_self {
            if available {
                let mut announce = None;
                let mut save = None;
                if let Some(r) = self.rooms.get_mut(&room) {
                    r.nick = nick.clone();
                    if !r.joined {
                        r.joined = true;
                        announce = Some(r.name.clone());
                    }
                    // The room took the password: now it may be saved, as you asked.
                    if r.save_pw {
                        r.save_pw = false;
                        save = r.password.clone();
                    }
                }
                if let Some(pw) = save {
                    let (own, rm) = (self.own.to_string(), room.to_string());
                    if let Err(e) = blocking(move || crate::keychain::room_store(&own, &rm, &pw)) {
                        self.room_error(&room, e.replace("the password", "the room password"), None, None);
                    }
                }
                if let Some(name) = announce {
                    self.emit(Event::RoomState {
                        room: room.to_string(),
                        state: RoomStatus::Joined,
                        nick: Some(nick.clone()),
                        name,
                    });
                    let to = Jid::from(room.clone());
                    self.iq(
                        stream,
                        "rinfo",
                        |id| Iq::from_get(id, DiscoInfoQuery { node: None }).with_to(to),
                        Pending::JoinedRoomInfo { room: room.clone() },
                    )
                    .await;
                }
                if muc::has_status(&user, MucStatus::RoomHasBeenCreated) {
                    let r = room.clone();
                    self.iq(
                        stream,
                        "cfg",
                        |id| muc::instant_room_config(id, &r),
                        Pending::RoomConfig {
                            room: room.to_string(),
                        },
                    )
                    .await;
                }
            } else if muc::has_status(&user, MucStatus::NewNick) {
                if let (Some(r), Some(new)) =
                    (self.rooms.get_mut(&room), item.and_then(|i| i.nick.clone()))
                {
                    r.nick = new;
                }
            } else if self.rooms.remove(&room).is_some() {
                if let Some(reason) = muc::removal_message(&user) {
                    self.room_error(&room, reason, None, None);
                }
                self.emit(Event::RoomState {
                    room: room.to_string(),
                    state: RoomStatus::Left,
                    nick: None,
                    name: None,
                });
                return;
            }
        }

        if let Some(r) = self.rooms.get_mut(&room) {
            match item.and_then(|i| i.jid.as_ref()).map(|j| j.to_bare()) {
                Some(j) if available => {
                    r.real.insert(nick.clone(), j);
                }
                _ => {
                    r.real.remove(&nick);
                }
            }
        }
        self.emit(Event::Occupant {
            room: room.to_string(),
            nick: nick.clone(),
            jid: item
                .and_then(|i| i.jid.as_ref())
                .map(|j| j.to_bare().to_string()),
            role: item
                .map(|i| muc::role_str(&i.role))
                .unwrap_or("none")
                .to_string(),
            affiliation: item
                .map(|i| muc::affiliation_str(&i.affiliation))
                .unwrap_or("none")
                .to_string(),
            available,
            is_self,
        });

        if available && let Some(update) = vcard_update(&p.payloads) {
            self.on_vcard_hint(stream, format!("{room}/{nick}"), update)
                .await;
        }
    }

    fn on_room_message(&mut self, room: &BareJid, m: Message) {
        let nick = m
            .from
            .as_ref()
            .and_then(|f| f.resource())
            .map(|r| r.to_string())
            .unwrap_or_default();
        if m.type_ == MessageType::Error && m.id.as_ref().is_some_and(|i| i.0.starts_with("subj-")) {
            let why = match muc::stanza_error(&m.payloads).map(|e| e.defined_condition) {
                Some(DefinedCondition::Forbidden) => "only moderators can change it here",
                _ => "the room refused",
            };
            self.emit(Event::error("remote", format!("Could not change the topic: {why}.")));
            return;
        }
        if m.type_ == MessageType::Error {
            // A bounced groupchat message, or a private message to an occupant.
            let client_id =
                m.id.as_ref()
                    .and_then(|i| self.room_sent.remove(&i.0).or_else(|| self.dm_sent.remove(&i.0)))
                    .flatten();
            let cond = muc::stanza_error(&m.payloads).map(|e| e.defined_condition);
            let condition = cond.as_ref().map(muc::condition_name);
            let why = match cond {
                Some(DefinedCondition::Forbidden) => "you may not speak in this room",
                Some(DefinedCondition::NotAcceptable) => "you are not in this room any more",
                _ => "the room rejected it",
            };
            // A message error, not a join error: the UI marks the bubble and
            // shows a notice, but must not treat the room as refusing entry.
            self.emit(Event::Error {
                code: "send_failed",
                message: format!("Message not delivered: {why}."),
                client_id,
                room: Some(room.to_string()),
                condition,
            });
            return;
        }
        if m.type_ != MessageType::Groupchat || !self.rooms.contains_key(room) {
            return;
        }
        if let Some(sp) = extras::special(&m) {
            let our_nick = self.rooms.get(room).map(|r| r.nick.as_str()).unwrap_or("");
            let own = !nick.is_empty() && nick == our_nick;
            let occupant_id = m
                .payloads
                .iter()
                .find(|p| p.is("occupant-id", ns::OID))
                .and_then(|p| OccupantId::try_from(p.clone()).ok())
                .map(|o| o.id);
            if nick.is_empty() {
                return;
            }
            let chat = room.to_string();
            self.emit(match sp {
                extras::Special::React { id, emojis } => Event::Reactions { chat, sender: nick, id, emojis, own },
                extras::Special::Retract { id } => Event::Retracted { chat, sender: nick, id, own, occupant_id },
            });
            return;
        }
        let body = first_body(&m);
        if body.is_none() {
            if let Some(subject) = m
                .subjects
                .get(&Lang::default())
                .or_else(|| m.subjects.values().next())
            {
                self.emit(Event::RoomSubject {
                    room: room.to_string(),
                    subject: subject.clone(),
                    nick: Some(nick).filter(|n| !n.is_empty()),
                });
            }
            return;
        }
        let delay = m
            .payloads
            .iter()
            .find(|p| p.is("delay", ns::DELAY))
            .and_then(|p| Delay::try_from(p.clone()).ok());
        // Only the room's own stamps are trusted: anyone could add one "by" someone else.
        let sid = m
            .payloads
            .iter()
            .filter(|p| p.is("stanza-id", ns::SID))
            .filter_map(|p| StanzaId::try_from(p.clone()).ok())
            .find(|s| s.by.to_bare() == *room && s.by.resource().is_none())
            .map(|s| s.id);
        let occupant_id = m
            .payloads
            .iter()
            .find(|p| p.is("occupant-id", ns::OID))
            .and_then(|p| OccupantId::try_from(p.clone()).ok())
            .map(|o| o.id);
        let attachment = extras::attachment(&m);
        let extra = edits::incoming(&m, body.unwrap_or_default());
        let id = m.id.map(|i| i.0);
        let client_id = id.as_ref().and_then(|i| self.room_sent.remove(i)).flatten();
        let our_nick = self.rooms.get(room).map(|r| r.nick.as_str()).unwrap_or("");
        let own = client_id.is_some() || (!nick.is_empty() && nick == our_nick);
        self.emit(Event::RoomMessage {
            room: room.to_string(),
            nick,
            body: extra.body,
            sid,
            occupant_id,
            replace: extra.replace,
            reply: extra.reply,
            attachment,
            id,
            client_id,
            timestamp: delay
                .as_ref()
                .map(|d| d.stamp.0.timestamp_millis().max(0) as u64)
                .unwrap_or_else(now_ms),
            own,
            delayed: delay.is_some(),
        });
    }

    // ───────────── discovery: addresses, services, directories ─────────────

    async fn disco_info(&mut self, stream: &mut StanzaStream, to: Jid, p: Pending) {
        self.iq(
            stream,
            "dinfo",
            |id| Iq::from_get(id, DiscoInfoQuery { node: None }).with_to(to),
            p,
        )
        .await;
    }

    async fn disco_items(
        &mut self,
        stream: &mut StanzaStream,
        to: Jid,
        max: Option<usize>,
        p: Pending,
    ) {
        let rsm = max.map(|m| SetQuery {
            max: Some(m),
            after: None,
            before: None,
            index: None,
        });
        self.iq(
            stream,
            "ditems",
            |id| Iq::from_get(id, DiscoItemsQuery { node: None, rsm }).with_to(to),
            p,
        )
        .await;
    }

    fn emit_resolution(&self, request_id: String, input: String, r: Resolution) {
        self.emit(Event::AddressInfo {
            request_id,
            jid: input,
            kind: r.kind,
            room: r.room,
            note: r.note,
        });
    }

    async fn resolve_address(
        &mut self,
        stream: &mut StanzaStream,
        input: String,
        request_id: String,
    ) {
        let Ok(jid) = BareJid::from_str(input.trim()) else {
            return self.emit_resolution(
                request_id,
                input,
                Resolution::unknown("Not a valid address"),
            );
        };
        // A room we are in needs no round trip for its kind, but its info
        // may be stale; asking again is cheap and keeps one code path.
        self.disco_info(
            stream,
            Jid::from(jid.clone()),
            Pending::Resolve {
                request_id,
                input,
                jid,
            },
        )
        .await;
    }

    async fn discover_rooms(&mut self, stream: &mut StanzaStream, service: Option<String>) {
        match service.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) => match BareJid::from_str(s) {
                Ok(svc) => self.browse(stream, svc.to_string()).await,
                Err(_) => self.emit(Event::error(
                    "invalid_input",
                    "Invalid room service address",
                )),
            },
            None => match self.services.clone() {
                Some(list) => {
                    self.emit(Event::RoomServices {
                        services: list.clone(),
                    });
                    for svc in list {
                        self.browse(stream, svc).await;
                    }
                }
                None => self.scan_services(stream, true).await,
            },
        }
    }

    async fn browse(&mut self, stream: &mut StanzaStream, service: String) {
        let Ok(to) = Jid::from_str(&service) else {
            return;
        };
        self.disco_items(
            stream,
            to,
            Some(disco::MAX_DIRECTORY_ITEMS),
            Pending::Directory { service },
        )
        .await;
    }

    /// Find the MUC services next to the account's server: disco#items on
    /// the domain, then disco#info on each item.
    async fn scan_services(&mut self, stream: &mut StanzaStream, browse: bool) {
        if let Some(scan) = self.scan.as_mut() {
            scan.browse |= browse;
            return;
        }
        self.counter += 1;
        let batch = self.counter;
        self.scan = Some(ServiceScan {
            batch,
            remaining: 1,
            found: vec![],
            browse,
        });
        let domain = Jid::from(BareJid::from_parts(None, self.own.domain()));
        self.disco_items(stream, domain, None, Pending::ServiceItems { batch })
            .await;
    }

    async fn scan_step(&mut self, stream: &mut StanzaStream, batch: u64, found: Option<String>) {
        let Some(scan) = self.scan.as_mut().filter(|s| s.batch == batch) else {
            return;
        };
        scan.remaining = scan.remaining.saturating_sub(1);
        scan.found.extend(found);
        if scan.remaining > 0 {
            return;
        }
        let Some(mut scan) = self.scan.take() else {
            return;
        };
        scan.found.sort();
        scan.found.dedup();
        self.services = Some(scan.found.clone());
        self.emit(Event::RoomServices {
            services: scan.found.clone(),
        });
        if scan.browse {
            for svc in scan.found {
                self.browse(stream, svc).await;
            }
        }
    }

    async fn on_disco(&mut self, stream: &mut StanzaStream, pending: Pending, outcome: Outcome) {
        match pending {
            Pending::Resolve {
                request_id,
                input,
                jid,
            } => {
                let target = disco::probe(outcome);
                if jid.node().is_none()
                    && let Probe::Info(i) = &target
                {
                    self.domain_info.insert(jid.to_string(), i.clone());
                }
                if let Some(r) = disco::classify(&jid, &target, None) {
                    return self.emit_resolution(request_id, input, r);
                }
                let domain = jid.domain().to_string();
                if let Some(info) = self.domain_info.get(&domain).cloned() {
                    let r = disco::classify(&jid, &target, Some(&Probe::Info(info)))
                        .unwrap_or_else(|| Resolution::unknown("Could not check this address."));
                    return self.emit_resolution(request_id, input, r);
                }
                let to = Jid::from(BareJid::from_parts(None, jid.domain()));
                self.disco_info(
                    stream,
                    to,
                    Pending::ResolveDomain {
                        request_id,
                        input,
                        jid,
                        target,
                    },
                )
                .await;
            }
            Pending::ResolveDomain {
                request_id,
                input,
                jid,
                target,
            } => {
                let domain = disco::probe(outcome);
                if let Probe::Info(i) = &domain {
                    self.domain_info.insert(jid.domain().to_string(), i.clone());
                }
                let r = disco::classify(&jid, &target, Some(&domain))
                    .unwrap_or_else(|| Resolution::unknown("Could not check this address."));
                self.emit_resolution(request_id, input, r);
            }
            Pending::ServiceItems { batch } => {
                let items = match outcome {
                    Outcome::Ok(Some(el)) => disco::parse_items(&el),
                    _ => vec![],
                };
                let own_domain = self.own.domain().to_string();
                let mut probes: Vec<String> = items
                    .into_iter()
                    .filter_map(|(jid, _)| BareJid::new(&jid).ok())
                    .filter(|j| j.node().is_none() && j.domain().as_str() != own_domain)
                    .map(|j| j.to_string())
                    .collect();
                probes.sort();
                probes.dedup();
                probes.truncate(disco::MAX_SERVICE_PROBES);
                if let Some(scan) = self.scan.as_mut().filter(|s| s.batch == batch) {
                    scan.remaining += probes.len();
                }
                for jid in probes {
                    if let Ok(to) = Jid::from_str(&jid) {
                        self.disco_info(stream, to, Pending::ServiceInfo { batch, jid })
                            .await;
                    } else {
                        self.scan_step(stream, batch, None).await;
                    }
                }
                self.scan_step(stream, batch, None).await;
            }
            Pending::ServiceInfo { batch, jid } => {
                let probe = disco::probe(outcome);
                if let Probe::Info(i) = &probe
                    && i.features.contains(ns::HTTP_UPLOAD)
                    && self.upload.is_none()
                {
                    self.upload = Some((jid.clone(), extras::upload_limit(i)));
                }
                let found = match probe {
                    Probe::Info(i) if i.is_text_conference() => {
                        self.domain_info.insert(jid.clone(), i);
                        Some(jid)
                    }
                    _ => None,
                };
                self.scan_step(stream, batch, found).await;
            }
            Pending::Directory { service } => match outcome {
                Outcome::Ok(payload) => {
                    let items = payload
                        .as_ref()
                        .map(disco::directory_items)
                        .unwrap_or_default();
                    self.emit(Event::RoomDirectory {
                        service,
                        items,
                        error: None,
                    });
                }
                Outcome::Failed(_) => self.emit(Event::RoomDirectory {
                    error: Some(format!("Could not list the rooms on {service}.")),
                    service,
                    items: vec![],
                }),
                Outcome::Timeout => self.emit(Event::RoomDirectory {
                    error: Some(format!("{service} did not answer the room list request.")),
                    service,
                    items: vec![],
                }),
            },
            Pending::JoinedRoomInfo { room } => {
                let Probe::Info(i) = disco::probe(outcome) else {
                    return;
                };
                if !i.is_conference() {
                    return;
                }
                let info = i.room_info();
                let mut renamed = None;
                if let Some(r) = self.rooms.get_mut(&room)
                    && r.name.is_none()
                    && info.name.is_some()
                {
                    r.name = info.name.clone();
                    if r.joined {
                        renamed = Some(r.nick.clone());
                    }
                }
                if let Some(nick) = renamed {
                    self.emit(Event::RoomState {
                        room: room.to_string(),
                        state: RoomStatus::Joined,
                        nick: Some(nick),
                        name: info.name.clone(),
                    });
                }
                self.emit(Event::RoomInfo {
                    room: room.to_string(),
                    info,
                });
            }
            _ => {}
        }
    }

    // ───────────── PEP ─────────────

    async fn on_pep(&mut self, stream: &mut StanzaStream, from: BareJid, ev: PubSubEvent) {
        let PubSubPayload::Items {
            node,
            published,
            retracted,
        } = ev.payload
        else {
            return;
        };
        match node.0.as_str() {
            ns::AVATAR_METADATA => {
                if let Some(md) = published
                    .into_iter()
                    .next()
                    .and_then(|i| i.payload)
                    .and_then(|p| AvatarMetadata::try_from(p).ok())
                {
                    self.on_avatar_metadata(stream, from.to_string(), md).await;
                }
            }
            crate::omemo::DEVICELIST => {
                let list = published
                    .into_iter()
                    .next()
                    .and_then(|i| i.payload)
                    .and_then(|p| tokio_xmpp::parsers::legacy_omemo::DeviceList::try_from(p).ok());
                if list.is_some() {
                    self.on_omemo_list(stream, from.as_str(), e2ee::ListAnswer::List(list)).await;
                }
            }
            ns::BOOKMARKS2 if from == self.own => {
                for item in published {
                    if let Some((room, conf)) = muc::parse_bookmark(
                        item.id.as_ref().map(|i| i.0.as_str()),
                        item.payload.as_ref(),
                    ) {
                        self.bookmarks.insert(room, conf);
                    }
                }
                for id in retracted {
                    if let Ok(room) = BareJid::new(&id.0) {
                        self.bookmarks.remove(&room);
                    }
                }
                self.emit_bookmarks();
                self.autojoin(stream).await;
            }
            _ => {}
        }
    }

    // ───────────── contact presence ─────────────

    async fn on_contact_presence(&mut self, stream: &mut StanzaStream, bare: BareJid, p: Presence) {
        if bare == self.own {
            return;
        }
        let jid = bare.to_string();
        let resource = p
            .from
            .as_ref()
            .and_then(|f| f.resource())
            .map(|r| r.to_string())
            .unwrap_or_default();
        match p.type_ {
            PresenceType::None => {
                let (rank, show) = show_of(&p);
                self.presence
                    .entry(jid.clone())
                    .or_default()
                    .insert(resource, (rank, show, status_of(&p)));
                if let Some(update) = vcard_update(&p.payloads) {
                    self.on_vcard_hint(stream, jid.clone(), update).await;
                }
            }
            PresenceType::Unavailable => {
                if let Some(m) = self.presence.get_mut(&jid) {
                    m.remove(&resource);
                }
            }
            PresenceType::Subscribe => {
                // Someone we already share presence with: approve silently
                // (this is how a request we sent is completed on their side).
                if matches!(self.roster.get(&jid).map(String::as_str), Some("from" | "both")) {
                    self.answer_subscription(stream, jid, true).await;
                } else {
                    self.emit(Event::SubscriptionRequest {
                        jid,
                        status: status_of(&p),
                    });
                }
                return;
            }
            _ => return,
        }
        self.emit_presence(&jid);
    }

    /// Approve or refuse a contact request. Approving also asks to see
    /// their presence, unless we already do.
    async fn answer_subscription(&mut self, stream: &mut StanzaStream, jid: String, accept: bool) {
        let Ok(bare) = BareJid::from_str(jid.trim()) else {
            return self.emit(Event::error("invalid_input", "Invalid contact address"));
        };
        if bare == self.own {
            return;
        }
        let to = Jid::from(bare.clone());
        let kind = if accept {
            PresenceType::Subscribed
        } else {
            PresenceType::Unsubscribed
        };
        self.send(stream, Presence::new(kind).with_to(to.clone())).await;
        let sub = self.roster.get(bare.as_str()).map(String::as_str);
        if accept && !matches!(sub, Some("to" | "both")) {
            self.send(stream, Presence::new(PresenceType::Subscribe).with_to(to))
                .await;
        }
    }

    fn emit_presence(&mut self, jid: &str) {
        let best = self
            .presence
            .get(jid)
            .and_then(|m| m.values().max_by_key(|(rank, _, _)| *rank))
            .map(|(_, show, status)| (*show, status.clone()))
            .unwrap_or(("offline", None));
        if self.shown.get(jid) != Some(&best) {
            self.shown.insert(jid.to_string(), best.clone());
            self.emit(Event::Presence {
                jid: jid.to_string(),
                show: best.0,
                status: best.1,
            });
        }
    }

    // ───────────── IQ results ─────────────

    async fn on_iq_response(
        &mut self,
        stream: &mut StanzaStream,
        id: &str,
        result: Result<Option<Element>, StanzaError>,
    ) {
        let Some((pending, _)) = self.pending.remove(id) else {
            return;
        };
        if pending.is_disco() {
            let outcome = match result {
                Ok(payload) => Outcome::Ok(payload),
                Err(e) => Outcome::Failed(muc::condition_name(&e.defined_condition)),
            };
            return self.on_disco(stream, pending, outcome).await;
        }
        match (pending, result) {
            (Pending::Roster, Ok(payload)) => {
                let items = payload
                    .and_then(|p| Roster::try_from(p).ok())
                    .map(roster_items)
                    .unwrap_or_default();
                self.roster = items
                    .iter()
                    .map(|c| (c.jid.clone(), c.subscription.clone()))
                    .collect();
                self.emit(Event::Contacts { items });
            }
            (Pending::Roster, Err(_)) => {
                self.emit(Event::error(
                    "remote",
                    "The server does not provide a contact roster",
                ));
            }
            (Pending::Bookmarks, Ok(payload)) => {
                self.bookmarks.clear();
                for item in pubsub_items(payload) {
                    if let Some((room, conf)) = muc::parse_bookmark(
                        item.id.as_ref().map(|i| i.0.as_str()),
                        item.payload.as_ref(),
                    ) {
                        self.bookmarks.insert(room, conf);
                    }
                }
                self.emit_bookmarks();
                self.autojoin(stream).await;
            }
            (Pending::Bookmarks, Err(_)) => {
                // item-not-found simply means "no bookmarks yet".
                self.emit_bookmarks();
            }
            (Pending::BookmarkWrite { .. }, Ok(_)) => {}
            (Pending::BookmarkWrite { room }, Err(_)) => {
                // A notice only: the room itself is fine.
                self.emit(Event::error(
                    "room",
                    format!("Could not update the bookmark for {room}."),
                ));
            }
            (Pending::AvatarMeta { jid, key }, Ok(payload)) => {
                self.end_fetch(&key);
                let md = pubsub_items(payload)
                    .into_iter()
                    .next()
                    .and_then(|i| i.payload)
                    .and_then(|p| AvatarMetadata::try_from(p).ok());
                match md {
                    Some(md) => self.on_avatar_metadata(stream, jid, md).await,
                    None => self.fetch_vcard(stream, jid, true).await,
                }
            }
            (Pending::AvatarMeta { jid, key }, Err(_)) => {
                self.end_fetch(&key);
                self.fetch_vcard(stream, jid, true).await;
            }
            (Pending::AvatarData { jid, id, key }, Ok(payload)) => {
                let data = pubsub_items(payload)
                    .into_iter()
                    .find(|i| i.id.as_ref().is_some_and(|x| x.0 == id))
                    .and_then(|i| i.payload)
                    .and_then(|p| AvatarData::try_from(p).ok());
                match data {
                    Some(d) => self.process_avatar(jid, d.data, Some(id), key),
                    None => self.end_fetch(&key),
                }
            }
            (Pending::AvatarData { key, .. }, Err(_)) => self.end_fetch(&key),
            (Pending::VCard { jid, key, explicit }, Ok(payload)) => {
                let photo = payload
                    .and_then(|p| VCard::try_from(p).ok())
                    .and_then(|v| v.photo)
                    .map(|p| p.binval.data)
                    .filter(|d| !d.is_empty());
                match photo {
                    Some(bytes) => self.process_avatar(jid, bytes, None, key),
                    None => {
                        self.end_fetch(&key);
                        self.set_no_avatar(&jid);
                    }
                }
                let _ = explicit;
            }
            (Pending::VCard { jid, key, explicit }, Err(_)) => {
                self.end_fetch(&key);
                if explicit {
                    self.set_no_avatar(&jid);
                }
            }
            (Pending::PublishData { png, id, size }, Ok(_)) => {
                let Ok(sha) = Sha1HexAttribute::from_str(&id) else {
                    return;
                };
                let md = AvatarMetadata {
                    infos: vec![AvatarInfo {
                        bytes: png.len() as u32,
                        width: Some(size as u16),
                        height: Some(size as u16),
                        id: sha,
                        type_: "image/png".into(),
                        url: None,
                    }],
                };
                let query = PubSub::Publish {
                    publish: Publish {
                        node: NodeName(ns::AVATAR_METADATA.to_string()),
                        items: vec![PubSubItem {
                            id: Some(ItemId(id.clone())),
                            publisher: None,
                            payload: Some(md.into()),
                        }],
                    },
                    publish_options: None,
                };
                self.iq(
                    stream,
                    "pubm",
                    |iid| Iq::from_set(iid, query),
                    Pending::PublishMeta { png, id },
                )
                .await;
            }
            (Pending::PublishMeta { png, id }, Ok(_)) => {
                let own = self.own.to_string();
                self.avatars.lock().unwrap().pep.insert(own.clone());
                self.process_avatar(own, png, Some(id), "publish".into());
            }
            (Pending::PublishData { .. } | Pending::PublishMeta { .. }, Err(e)) => {
                let why = match e.defined_condition {
                    DefinedCondition::FeatureNotImplemented
                    | DefinedCondition::ServiceUnavailable => {
                        "your server does not support avatars (PEP)"
                    }
                    DefinedCondition::NotAcceptable | DefinedCondition::ResourceConstraint => {
                        "the image is too large for your server"
                    }
                    _ => "the server rejected it",
                };
                self.emit(Event::error(
                    "avatar",
                    format!("Could not set your avatar: {why}."),
                ));
            }
            (Pending::Carbons, _) => {}
            (Pending::RosterSet { .. }, Ok(_)) => {}
            (Pending::RosterSet { jid, what }, Err(e)) => self.roster_failed(&jid, what, Some(&e)),
            (Pending::Mam { qid }, r) => self.on_mam_done(&qid, r.map_err(Some)),
            (Pending::Admin { .. }, Ok(_)) => {}
            (Pending::Admin { what }, Err(e)) => self.admin_done(&what, Some(&e)),
            (Pending::Upload(job), r) => self.on_slot(job, r.map_err(Some)),
            (Pending::Call { .. }, Ok(_)) => {}
            (Pending::Call { sid, what }, Err(_)) => self.on_call_error(stream, &sid, what).await,
            (Pending::CallHelpers, r) => self.on_call_helpers(r.ok().flatten()),
            (Pending::OmemoList { jid }, r) => {
                let answer = match r {
                    Ok(p) => match pubsub_items(p).into_iter().next().and_then(|i| i.payload) {
                        None => e2ee::ListAnswer::List(None),
                        Some(p) => tokio_xmpp::parsers::legacy_omemo::DeviceList::try_from(p).map_or(e2ee::ListAnswer::Refused, |l| e2ee::ListAnswer::List(Some(l))),
                    },
                    Err(e) if e.defined_condition == DefinedCondition::ItemNotFound => e2ee::ListAnswer::List(None),
                    Err(_) => e2ee::ListAnswer::Refused,
                };
                self.on_omemo_list(stream, &jid, answer).await;
            }
            (Pending::OmemoBundle { jid, device }, r) => {
                let b = r.ok().and_then(|p| pubsub_items(p).into_iter().next()).and_then(|i| i.payload).and_then(|p| tokio_xmpp::parsers::legacy_omemo::Bundle::try_from(p).ok());
                self.on_omemo_bundle(stream, jid, device, b).await;
            }
            (Pending::OmemoPublish { node, payload, options }, r) => self.on_omemo_published(stream, node, payload, options, r.is_ok()).await,
            (Pending::RoomConfig { .. }, Ok(_)) => {}
            (Pending::RoomConfig { room }, Err(e)) => {
                if let Ok(r) = BareJid::new(&room) {
                    self.room_error(
                        &r,
                        "The room was created but could not be unlocked.",
                        None,
                        Some(muc::condition_name(&e.defined_condition)),
                    );
                }
            }
            // Handled by `on_disco` above.
            (_, _) => {}
        }
    }

    /// Expire IQs that never got an answer.
    async fn sweep(&mut self, stream: &mut StanzaStream) {
        let now = Instant::now();
        let expired: Vec<String> = self
            .pending
            .iter()
            .filter(|(_, (_, deadline))| *deadline <= now)
            .map(|(id, _)| id.clone())
            .collect();
        for id in expired {
            let Some((p, _)) = self.pending.remove(&id) else {
                continue;
            };
            match p {
                Pending::AvatarMeta { key, .. } | Pending::AvatarData { key, .. } => {
                    self.end_fetch(&key)
                }
                Pending::VCard { jid, key, explicit } => {
                    self.end_fetch(&key);
                    if explicit {
                        self.set_no_avatar(&jid);
                    }
                }
                Pending::PublishData { .. } | Pending::PublishMeta { .. } => {
                    self.emit(Event::error(
                        "avatar",
                        "Could not set your avatar: the server did not answer.",
                    ))
                }
                d if d.is_disco() => self.on_disco(stream, d, Outcome::Timeout).await,
                Pending::Call { sid, what } => self.on_call_error(stream, &sid, what).await,
                Pending::Mam { qid } => self.on_mam_done(&qid, Err(None)),
                Pending::Admin { what } => self.admin_done(&what, None),
                Pending::Upload(job) => self.on_slot(job, Err(None)),
                Pending::RosterSet { jid, what } => self.roster_failed(&jid, what, None),
                Pending::OmemoList { jid } => self.on_omemo_list(stream, &jid, e2ee::ListAnswer::Silent).await,
                Pending::OmemoBundle { jid, device } => self.on_omemo_bundle(stream, jid, device, None).await,
                Pending::OmemoPublish { node, payload, options } => self.on_omemo_published(stream, node, payload, options, false).await,
                _ => {}
            }
        }
        if std::mem::take(&mut self.e2ee.republish) {
            if let Some(a) = self.e2ee.acct.as_mut() {
                let _ = a.top_up_prekeys();
            }
            self.omemo_save();
            self.omemo_publish_bundle(stream).await;
        }
    }

    // ───────────── stream lifecycle ─────────────

    async fn on_online(&mut self, stream: &mut StanzaStream, bound_jid: String) {
        self.online.store(true, Ordering::SeqCst);
        self.bound = Some(bound_jid.clone());
        // Presence state from a previous stream is stale.
        let stale: Vec<String> = self.shown.keys().cloned().collect();
        self.presence.clear();
        for jid in stale {
            self.emit_presence(&jid);
        }
        // Available presence (with caps, so the server sends PEP notifications),
        // carrying the availability and status the user chose.
        self.send_own_presence(stream).await;
        self.emit(Event::OwnPresence { show: self.my_show, status: self.my_status.clone() });
        self.enable_carbons(stream).await;
        // History requests from the previous stream will never finish.
        let stale: Vec<String> = self.mam.keys().cloned().collect();
        for qid in stale {
            self.on_mam_done(&qid, Err(None));
        }
        self.emit(Event::ConnectionState {
            state: ConnState::Online,
            jid: Some(bound_jid),
        });
        self.iq(
            stream,
            "roster",
            |id| {
                Iq::from_get(
                    id,
                    Roster {
                        ver: None,
                        items: vec![],
                    },
                )
            },
            Pending::Roster,
        )
        .await;
        let q = items_query(ns::BOOKMARKS2, None, None);
        self.iq(stream, "bms", |id| Iq::from_get(id, q), Pending::Bookmarks)
            .await;
        let own = self.own.to_string();
        self.get_avatar(stream, own).await;
        self.omemo_start(stream).await;
        if self.services.is_none() {
            self.scan_services(stream, false).await;
        }
        // Rejoin rooms after a reconnect without stream resumption.
        let rooms: Vec<(BareJid, String, Option<String>)> = self
            .rooms
            .iter()
            .map(|(r, x)| (r.clone(), x.nick.clone(), x.password.clone()))
            .collect();
        for (room, nick, password) in rooms {
            if let Some(r) = self.rooms.get_mut(&room) {
                r.joined = false;
            }
            if let Ok(p) = muc::join_presence(&room, &nick, password.as_deref()) {
                self.emit(Event::RoomState {
                    room: room.to_string(),
                    state: RoomStatus::Joining,
                    nick: Some(nick),
                    name: self.rooms.get(&room).and_then(|r| r.name.clone()),
                });
                self.send(stream, p).await;
            }
        }
    }

    async fn on_command(&mut self, stream: &mut StanzaStream, cmd: SessionCmd) {
        let online = self.online.load(Ordering::SeqCst);
        match cmd {
            SessionCmd::Close | SessionCmd::Wake => unreachable!("handled by the loop"),
            // Reconnecting: remember the room; `on_online` joins it.
            SessionCmd::JoinRoom {
                room, nick, password, save_password, ..
            } if !online => match muc::parse_room(&room) {
                Ok(r) => {
                    let name = self.bookmarks.get(&r).and_then(|b| b.name.clone());
                    self.rooms.insert(
                        r.clone(),
                        Room {
                            nick: nick.trim().to_string(),
                            password,
                            save_pw: save_password,
                            saved_pw: false,
                            joined: false,
                            name: name.clone(),
                            real: HashMap::new(),
                        },
                    );
                    self.emit(Event::RoomState {
                        room: r.to_string(),
                        state: RoomStatus::Joining,
                        nick: Some(nick.trim().to_string()),
                        name,
                    });
                }
                Err(e) => self.emit(Event::error("invalid_input", e)),
            },
            // Reconnecting: don't rejoin it. (A bookmark can't be changed
            // until we're back; the UI only offers "Remove" while online.)
            SessionCmd::LeaveRoom { room, .. } if !online => {
                if let Ok(r) = muc::parse_room(&room) {
                    self.rooms.remove(&r);
                    self.emit(Event::RoomState {
                        room: r.to_string(),
                        state: RoomStatus::Left,
                        nick: None,
                        name: None,
                    });
                }
            }
            // Reconnecting: keep the choice; `on_online` sends it.
            SessionCmd::SetPresence { show, status } if !online => self.set_own(&show, status),
            // Hanging up works without a connection, and what's said meanwhile goes out later.
            SessionCmd::Extra(crate::ipc::Command::XCallEnd) => self.call_end(stream).await,
            SessionCmd::Extra(crate::ipc::Command::XCallMute { muted, deafened }) => self.call_mute(stream, muted, deafened).await,
            SessionCmd::Extra(crate::ipc::Command::XCallUse { input, output }) => self.call_use(crate::voice::audio::Choice { input, output }),
            _ if !online => {
                if let Some(ev) = cmd.offline_event("Not connected yet") {
                    self.emit(ev);
                }
            }
            SessionCmd::ResolveAddress { jid, request_id } => {
                self.resolve_address(stream, jid, request_id).await
            }
            SessionCmd::DiscoverRooms { service } => self.discover_rooms(stream, service).await,
            SessionCmd::AnswerSubscription { jid, accept } => {
                self.answer_subscription(stream, jid, accept).await
            }
            SessionCmd::SetPresence { show, status } => {
                self.set_own(&show, status);
                self.send_own_presence(stream).await;
            }
            SessionCmd::AddContact { jid, name } => self.add_contact(stream, jid, name).await,
            SessionCmd::RenameContact { jid, name } => {
                let sub = tokio_xmpp::parsers::roster::Subscription::None;
                self.edit_roster(stream, &jid, Some(name), sub, "rename").await;
            }
            SessionCmd::RemoveContact { jid } => {
                let sub = tokio_xmpp::parsers::roster::Subscription::Remove;
                self.edit_roster(stream, &jid, None, sub, "remove").await;
            }
            SessionCmd::ChatState { to, state } => self.send_chat_state(stream, to, state).await,
            SessionCmd::LoadHistory { jid, before } => self.load_history(stream, jid, before).await,
            SessionCmd::Extra(cmd) => self.on_extra(stream, cmd).await,
            SessionCmd::GetContacts => {
                self.iq(
                    stream,
                    "roster",
                    |id| {
                        Iq::from_get(
                            id,
                            Roster {
                                ver: None,
                                items: vec![],
                            },
                        )
                    },
                    Pending::Roster,
                )
                .await;
            }
            SessionCmd::Send {
                to,
                body,
                client_id,
                replace,
                reply,
            } => self.send_chat_job(stream, e2ee::OutJob { to, body, client_id, replace, reply, extra: vec![], attachment: None }).await,
            SessionCmd::JoinRoom {
                room,
                nick,
                password,
                remember,
                save_password,
            } => {
                self.join_room(stream, &room, &nick, password, remember, save_password)
                    .await
            }
            SessionCmd::LeaveRoom { room, forget } => self.leave_room(stream, &room, forget).await,
            SessionCmd::SendRoom {
                room,
                body,
                client_id,
                replace,
                reply,
            } => self.send_room(stream, &room, body, client_id, replace, reply, vec![], None).await,
            SessionCmd::GetAvatar { jid } => self.get_avatar(stream, jid).await,
            SessionCmd::SetAvatar { path } => {
                let tx = self.internal.clone();
                tokio::task::spawn_blocking(move || {
                    let msg = match std::fs::metadata(&path) {
                        Err(_) => Err("Could not read the selected image file.".to_string()),
                        Ok(m) if !m.is_file() => {
                            Err("The selected item is not a file.".to_string())
                        }
                        Ok(m) if m.len() > avatar::MAX_FILE_BYTES => {
                            Err("The image file is larger than 10 MB.".to_string())
                        }
                        Ok(_) => std::fs::read(&path)
                            .map_err(|_| "Could not read the selected image file.".to_string())
                            .and_then(|b| avatar::prepare_for_publish(&b)),
                    };
                    let _ = tx.send(match msg {
                        Ok(p) => Internal::PublishAvatar(p),
                        Err(e) => Internal::AvatarFailed(e),
                    });
                });
            }
        }
    }

    /// Send a 1:1 message now (`encrypt`: OMEMO, which `e2ee::send_chat_job` decided).
    async fn send_chat_now(&mut self, stream: &mut StanzaStream, job: e2ee::OutJob, encrypt: bool) {
        let e2ee::OutJob { to, body, client_id, replace, reply, extra, attachment } = job;
        if encrypt && attachment.is_some() {
            return self.emit(Event::Error {
                code: "e2ee",
                message: "Files can't be sent end-to-end encrypted yet. Turn off encryption for this chat to send it unencrypted.".into(),
                client_id,
                room: None,
                condition: None,
            });
        }
        let to_jid = match Jid::from_str(to.trim()) {
            Ok(j) => j,
            Err(e) => {
                return self.emit(Event::Error {
                    code: "invalid_input",
                    message: format!("Invalid recipient JID: {e}"),
                    client_id,
                    room: None,
                    condition: None,
                });
            }
        };
        let id = self.next_id("msg");
        self.dm_sent.insert(id.clone(), client_id.clone());
        self.dm_sent_order.push_back(id.clone());
        while self.dm_sent_order.len() > DM_SENT_KEEP {
            if let Some(old) = self.dm_sent_order.pop_front() {
                self.dm_sent.remove(&old);
            }
        }
        // A private message to a room occupant: a full JID inside a room we're in.
        let pm = to_jid.resource().is_some() && self.rooms.contains_key(&to_jid.to_bare());
        let to_jid = if to_jid.resource().is_some() && !pm { Jid::from(to_jid.to_bare()) } else { to_jid };
        let (text, extras) = edits::outgoing(&body, replace.as_deref(), reply.as_ref());
        let mut msg = Message::chat(Some(to_jid.clone())).with_payloads(self.outgoing_payloads(&to_jid)).with_payloads(extras).with_payloads(extra);
        if pm {
            msg.payloads.push(Element::builder("x", ns::MUC_USER).build());
        }
        let reply_ref = reply.as_ref().map(|r| crate::ipc::ReplyRef { id: r.id.clone(), to: r.to.clone() });
        msg.id = Some(MessageId(id.clone()));
        if encrypt {
            match self.omemo_seal(to_jid.to_bare().as_str(), &text) {
                Ok(parts) => {
                    msg.payloads.extend(parts);
                    msg.bodies.insert(Lang::default(), crate::omemo::FALLBACK.into());
                }
                Err(message) => {
                    return self.emit(Event::Error { code: "e2ee", message, client_id, room: None, condition: None });
                }
            }
        } else {
            msg.bodies.insert(Lang::default(), text);
        }
        let e2ee = encrypt.then(|| "omemo".to_string());
        let mut token = stream.send(Box::new(msg.into())).await;
        let out = self.out.clone();
        tokio::spawn(async move {
            // Report only once the stanza was really written to the TLS
            // transport (it may wait in the queue while offline).
            let (code, message) = match tokio::time::timeout(
                Duration::from_secs(60),
                token.wait_for(StanzaStage::Sent),
            )
            .await
            {
                Ok(Some(StanzaState::Sent { .. })) | Ok(Some(StanzaState::Acked { .. })) => {
                    let _ = out.send(Event::MessageSent {
                        id,
                        client_id,
                        to: to_jid.to_string(),
                        body,
                        timestamp: now_ms(),
                        attachment,
                        replace,
                        reply: reply_ref,
                        e2ee,
                    });
                    return;
                }
                Ok(Some(StanzaState::Failed { error })) => (
                    "send_failed",
                    format!("Message not sent: {}", error.into_io_error()),
                ),
                Err(_) => (
                    "send_failed",
                    "Message not sent: still offline after 60 s".to_string(),
                ),
                _ => (
                    "send_failed",
                    "Message not sent: connection dropped".to_string(),
                ),
            };
            let _ = out.send(Event::Error {
                code,
                message,
                client_id,
                room: None,
                condition: None,
            });
        });
    }

    async fn on_stanza(&mut self, stream: &mut StanzaStream, st: Stanza) {
        match st {
            Stanza::Message(m) => self.on_message(stream, m).await,
            Stanza::Presence(p) => {
                let Some(bare) = p.from.as_ref().map(|f| f.to_bare()) else {
                    return;
                };
                if self.rooms.contains_key(&bare) {
                    self.on_room_presence(stream, bare, p).await;
                } else {
                    self.on_contact_presence(stream, bare, p).await;
                }
            }
            Stanza::Iq(iq) => match iq {
                Iq::Result { id, payload, .. } => {
                    self.on_iq_response(stream, &id, Ok(payload)).await
                }
                Iq::Error { id, error, .. } => self.on_iq_response(stream, &id, Err(error)).await,
                Iq::Set {
                    from, id, payload, ..
                } => {
                    // Roster push (RFC 6121 §2.1.6): accept only from our own account.
                    let from_self = from.as_ref().is_none_or(|f| f.to_bare() == self.own);
                    if payload.is("jingle", ns::JINGLE) {
                        self.on_jingle(stream, from, id, payload).await;
                    } else if from_self && payload.is("query", ns::ROSTER) {
                        let reply = Iq::from_result(id, None::<Roster>)
                            .with_to(Jid::from(self.own.clone()));
                        self.send(stream, reply).await;
                        self.iq(
                            stream,
                            "roster",
                            |id| {
                                Iq::from_get(
                                    id,
                                    Roster {
                                        ver: None,
                                        items: vec![],
                                    },
                                )
                            },
                            Pending::Roster,
                        )
                        .await;
                    } else {
                        reply_unsupported(stream, from, id).await;
                    }
                }
                Iq::Get {
                    from, id, payload, ..
                } => {
                    if payload.is("query", ns::DISCO_INFO) {
                        let node = DiscoInfoQuery::try_from(payload).ok().and_then(|q| q.node);
                        let mut info = self.disco.clone();
                        info.node = node;
                        let mut reply = Iq::from_result(id, Some(info));
                        if let Some(f) = from {
                            reply = reply.with_to(f);
                        }
                        self.send(stream, reply).await;
                    } else {
                        reply_unsupported(stream, from, id).await;
                    }
                }
            },
        }
    }

    async fn on_message(&mut self, stream: &mut StanzaStream, m: Message) {
        // Server history pages and carbon copies are wrapped messages.
        if self.on_mam_result(&m) || self.on_carbon(stream, &m).await {
            return;
        }
        // PEP notifications (avatars, bookmarks).
        if let Some(ev) = m
            .payloads
            .iter()
            .find(|p| p.is("event", ns::PUBSUB_EVENT))
            .and_then(|p| PubSubEvent::try_from(p.clone()).ok())
        {
            let from = m
                .from
                .as_ref()
                .map(|f| f.to_bare())
                .unwrap_or_else(|| self.own.clone());
            self.on_pep(stream, from, ev).await;
            return;
        }
        if m.type_ != MessageType::Groupchat && self.on_call_message(stream, &m, false, features::delayed_ms(&m)).await {
            return;
        }
        let from_bare = m.from.as_ref().map(|f| f.to_bare());
        if let Some(room) = from_bare.as_ref().filter(|b| self.rooms.contains_key(*b)) {
            // A private message from an occupant (XEP-0045 §7.5): its own
            // conversation, keyed by the occupant's full JID.
            let from_occupant = m.from.as_ref().is_some_and(|f| f.resource().is_some());
            if from_occupant && matches!(m.type_, MessageType::Chat | MessageType::Normal) {
                self.on_chat(stream, m, false).await;
                return;
            }
            // Groupchat traffic, room errors.
            let room = room.clone();
            self.on_room_message(&room, m);
            return;
        }
        if let Some(inv) = disco::parse_invite(&m) {
            // Invitations to rooms we are already in are noise.
            if !self.rooms.contains_key(&inv.room) && inv.from != self.own {
                self.emit(Event::RoomInvite {
                    room: inv.room.to_string(),
                    from: inv.from.to_string(),
                    reason: inv.reason,
                    password: inv.password,
                });
            }
            return;
        }
        match m.type_ {
            MessageType::Error => {
                let from = m.from.as_ref().map(|f| f.to_bare().to_string()).unwrap_or_default();
                // The bounce carries our message id: mark that bubble failed.
                let client_id = m
                    .id
                    .as_ref()
                    .and_then(|i| self.dm_sent.remove(&i.0))
                    .flatten();
                let why = muc::stanza_error(&m.payloads)
                    .map(|e| match e.defined_condition {
                        DefinedCondition::ServiceUnavailable
                        | DefinedCondition::ItemNotFound
                        | DefinedCondition::RemoteServerNotFound => "the address does not exist or does not accept messages",
                        DefinedCondition::Forbidden | DefinedCondition::NotAllowed => "you are not allowed to message this address",
                        DefinedCondition::RemoteServerTimeout => "their server did not answer",
                        _ => "the server returned an error",
                    })
                    .unwrap_or("the server returned an error");
                self.emit(Event::Error {
                    code: if client_id.is_some() { "send_failed" } else { "remote" },
                    message: format!("Not delivered to {from}: {why}."),
                    client_id,
                    room: None,
                    condition: None,
                });
            }
            MessageType::Groupchat => {}
            _ => self.on_chat(stream, m, false).await,
        }
    }
}

type Connector = Box<dyn FnMut(Option<String>, oneshot::Sender<Connection>) + Send + 'static>;

/// What a connector shares with the session loop.
struct Links {
    ever_online: Arc<AtomicBool>,
    reports: mpsc::UnboundedSender<ConnectReport>,
    wake: Arc<Notify>,
}

async fn run(
    jid: BareJid,
    password: String,
    route: Route,
    save: Option<String>,
    cmds: mpsc::Receiver<SessionCmd>,
    out: mpsc::UnboundedSender<Event>,
) {
    let account = Jid::from(jid.clone());
    // (The password stays in this task's memory for reconnects, as it does in the connector.)
    let connector = move |l: &Links| {
        make_connector(route.clone(), account.clone(), password.clone(), l.ever_online.clone(), l.reports.clone(), l.wake.clone())
    };
    run_with(jid, save, cmds, out, connector).await
}

/// The session loop, with the network side (`connector`) passed in so tests can use an
/// in-memory server.
async fn run_with(
    jid: BareJid,
    mut save: Option<String>,
    mut cmds: mpsc::Receiver<SessionCmd>,
    out: mpsc::UnboundedSender<Event>,
    mut connector: impl FnMut(&Links) -> Connector,
) {
    let ever_online = Arc::new(AtomicBool::new(false));
    let (rep_tx, mut reports) = mpsc::unbounded_channel();
    let links = Links { ever_online: ever_online.clone(), reports: rep_tx, wake: Arc::new(Notify::new()) };
    let wake = links.wake.clone();
    // A fresh stream, for the start and for replacing one that died quietly.
    let mut new_stream = || StanzaStream::new(connector(&links), 16);
    let mut stream = new_stream();
    // Bound and not suspended: the only time a ping can tell us anything.
    let mut live = false;
    // A ping sent on wake: its id and when to give up on it.
    let mut probe: Option<(String, tokio::time::Instant)> = None;
    let (internal_tx, mut internal) = mpsc::unbounded_channel();
    let mut ctx = Ctx::new(jid.clone(), out.clone(), internal_tx, ever_online.clone());
    let mut sweep = tokio::time::interval(Duration::from_secs(5));
    // Set when SASL succeeded on the first sign-in; cleared once online.
    let mut bind_deadline: Option<tokio::time::Instant> = None;
    let _ = out.send(Event::ConnectionState {
        state: ConnState::Connecting,
        jid: Some(jid.to_string()),
    });

    loop {
        tokio::select! {
            rep = reports.recv() => match rep {
                Some(ConnectReport::Attempting) => {
                    live = false;
                    if ever_online.load(Ordering::SeqCst) {
                        let _ = out.send(Event::ConnectionState { state: ConnState::Reconnecting, jid: None });
                    }
                }
                Some(ConnectReport::Progress(step)) => {
                    let _ = out.send(Event::LoginProgress { step });
                }
                Some(ConnectReport::Authenticated) => {
                    if !ever_online.load(Ordering::SeqCst) {
                        bind_deadline = Some(tokio::time::Instant::now() + BIND_TIMEOUT);
                    }
                    // "Remember password": the server has just accepted it.
                    if let Some(pw) = save.take() {
                        let account = crate::keychain::account_for(&jid.to_string());
                        let out = out.clone();
                        tokio::task::spawn_blocking(move || {
                            let ev = match crate::keychain::store(&account, &pw) {
                                Ok(()) => Event::PasswordSaved { jid: account, saved: true },
                                Err(msg) => Event::error("keychain", msg),
                            };
                            drop(pw);
                            let _ = out.send(ev);
                        });
                    }
                }
                Some(ConnectReport::Failed { code, message, fatal }) => {
                    let _ = out.send(Event::error(code, message));
                    if fatal {
                        break;
                    }
                    let _ = out.send(Event::ConnectionState { state: ConnState::Reconnecting, jid: None });
                }
                None => {}
            },
            cmd = cmds.recv() => match cmd {
                None | Some(SessionCmd::Close) => {
                    if live {
                        ctx.call_end(&mut stream).await;
                    }
                    let _ = tokio::time::timeout(Duration::from_secs(5), stream.close()).await;
                    let _ = out.send(Event::ConnectionState { state: ConnState::Disconnected, jid: None });
                    return;
                }
                Some(SessionCmd::Wake) => {
                    if live && probe.is_none() {
                        // The socket may have died while the app was frozen in the background
                        // or the network changed; tokio-xmpp would only notice after minutes of
                        // silence. Ping the server (XEP-0199): any answer, even an error, will do.
                        let id = ctx.next_id("wake");
                        let iq = Iq::from_get(id.clone(), Ping).with_to(Jid::from(jid.domain().to_owned()));
                        stream.send(Box::new(iq.into())).await;
                        probe = Some((id, tokio::time::Instant::now() + WAKE_PROBE));
                    } else if !live {
                        // Waiting to reconnect: stop waiting.
                        wake.notify_waiters();
                    }
                }
                Some(cmd) => ctx.on_command(&mut stream, cmd).await,
            },
            Some(msg) = internal.recv() => match msg {
                Internal::PublishAvatar(p) => {
                    if ever_online.load(Ordering::SeqCst) {
                        ctx.on_set_avatar(&mut stream, p).await;
                    } else {
                        let _ = out.send(Event::error("not_connected", "Not connected"));
                    }
                }
                Internal::AvatarFailed(e) => {
                    let _ = out.send(Event::error("avatar", format!("Could not set your avatar: {e}")));
                }
                Internal::Uploaded(u) => ctx.on_uploaded(&mut stream, u).await,
                Internal::Call(sid, news) => ctx.on_call_news(&mut stream, sid, news).await,
            },
            _ = sweep.tick() => {
                ctx.sweep(&mut stream).await;
                ctx.sweep_call(&mut stream).await;
            }
            _ = async {
                match &probe {
                    Some((_, d)) => tokio::time::sleep_until(*d).await,
                    None => std::future::pending::<()>().await,
                }
            } => {
                // No answer: the connection is dead. Drop it (closing would wait on the dead
                // socket) and start a new one; `on_online` rejoins rooms as after any reconnect.
                probe = None;
                live = false;
                let _ = out.send(Event::ConnectionState { state: ConnState::Reconnecting, jid: None });
                stream = new_stream();
            }
            _ = async {
                match bind_deadline {
                    Some(d) => tokio::time::sleep_until(d).await,
                    None => std::future::pending::<()>().await,
                }
            } => {
                let _ = out.send(Event::error(
                    "protocol",
                    format!(
                        "The server accepted your password but did not finish starting the session within {} s (resource binding).",
                        BIND_TIMEOUT.as_secs()
                    ),
                ));
                break;
            }
            ev = stream.next() => match ev {
                None => {
                    let _ = out.send(Event::error("network", "Connection closed"));
                    break;
                }
                Some(StreamEv::Stream(StreamEvent::Reset { bound_jid, .. })) => {
                    bind_deadline = None;
                    live = true;
                    probe = None;
                    ctx.on_online(&mut stream, bound_jid.to_string()).await;
                }
                Some(StreamEv::Stream(StreamEvent::Resumed)) => {
                    live = true;
                    probe = None;
                    let _ = out.send(Event::ConnectionState { state: ConnState::Online, jid: None });
                }
                Some(StreamEv::Stream(StreamEvent::Suspended)) => {
                    live = false;
                    probe = None;
                    let _ = out.send(Event::ConnectionState { state: ConnState::Reconnecting, jid: None });
                }
                Some(StreamEv::Stanza(st)) => {
                    if let (Some((want, _)), Stanza::Iq(Iq::Result { id, .. } | Iq::Error { id, .. })) = (&probe, &st)
                        && id == want
                    {
                        probe = None;
                        continue;
                    }
                    ctx.on_stanza(&mut stream, st).await
                }
            },
        }
    }
    // Fatal path: drop the stream (cancels reconnects) and report offline.
    drop(stream);
    let _ = out.send(Event::ConnectionState {
        state: ConnState::Disconnected,
        jid: None,
    });
    // Drain remaining commands so the handle owner sees a closed channel.
    while let Some(cmd) = cmds.recv().await {
        if let SessionCmd::Close = cmd {
            break;
        }
        if let Some(ev) = cmd.offline_event("Not connected") {
            let _ = out.send(ev);
        }
    }
}

async fn reply_unsupported(stream: &mut StanzaStream, from: Option<Jid>, id: String) {
    let err = StanzaError::new(
        ErrorType::Cancel,
        DefinedCondition::ServiceUnavailable,
        "en",
        "Not supported by this client",
    );
    let mut reply = Iq::from_error(id, err);
    if let Some(f) = from {
        reply = reply.with_to(f);
    }
    stream.send(Box::new(reply.into())).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caps_hash_is_stable_and_features_advertised() {
        let d = our_disco();
        assert!(d.features.contains("urn:xmpp:avatar:metadata+notify"));
        assert!(d.features.contains("urn:xmpp:bookmarks:1+notify"));
        assert!(d.features.contains(ns::MUC));
        let a = hash_caps(&compute_disco(&d), Algo::Sha_1).unwrap();
        let b = hash_caps(&compute_disco(&our_disco()), Algo::Sha_1).unwrap();
        assert_eq!(a, b);
    }

    #[test]
    fn show_ranking_prefers_available() {
        let mut away = Presence::available();
        away.show = Some(Show::Away);
        assert!(show_of(&Presence::available()).0 > show_of(&away).0);
        assert_eq!(show_of(&away).1, "away");
    }

    #[test]
    fn offline_answers_name_the_room_or_service() {
        let join = SessionCmd::JoinRoom {
            room: "r@muc.example.org".into(),
            nick: "me".into(),
            password: None,
            remember: false,
            save_password: false,
        };
        let Some(Event::Error { code, room, .. }) = join.offline_event("Not connected") else {
            panic!()
        };
        assert_eq!(code, "not_connected");
        assert_eq!(room.as_deref(), Some("r@muc.example.org"));

        let list = SessionCmd::DiscoverRooms {
            service: Some("muc.example.org".into()),
        };
        let Some(Event::RoomDirectory { service, items, error }) = list.offline_event("Not connected")
        else {
            panic!()
        };
        assert_eq!(service, "muc.example.org");
        assert!(items.is_empty());
        assert_eq!(error.as_deref(), Some("Not connected"));
    }

    #[test]
    fn items_query_targets_node_and_item() {
        let PubSub::Items(i) = items_query(ns::AVATAR_DATA, Some("abc".into()), None) else {
            panic!()
        };
        assert_eq!(i.node.0, ns::AVATAR_DATA);
        assert_eq!(i.items[0].id.as_ref().unwrap().0, "abc");
    }
}
