// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Spacebar REST: instance discovery, sign-in, and the few endpoints Arkta
//! uses (channels, messages, avatars). Shapes follow spacebarchat/server.
//!
//! Secrets: the password is only ever in a request body, and the token only
//! in the `Authorization` header. Neither appears in any error message.

use std::net::IpAddr;
use std::time::Duration;

use reqwest::{Client, Method, StatusCode, Url};
use serde_json::{Value, json};

use crate::ipc::{
    SbAttachment, SbChannel, SbEmbed, SbEmoji, SbEmbedField, SbGuild, SbListEntry, SbListGroup, SbMember, SbMessage, SbOverwrite, SbPoll,
    SbBadge, SbBanEntry, SbGif, SbInviteEntry, SbNotify, SbNotifyChan, SbPollAnswer, SbPublicGuild, SbReaction, SbRelationship, SbReply, SbRole, SbSession, SbThreadRef, SbUser,
};

/// Spacebar snowflakes use Discord's epoch.
const SNOWFLAKE_EPOCH_MS: u64 = 1_420_070_400_000;
/// Largest REST response body we read.
const MAX_BODY: usize = 8 * 1024 * 1024;
pub const USER_AGENT: &str = concat!("Arkta/", env!("CARGO_PKG_VERSION"), " (prototype)");

#[derive(Debug, Clone, PartialEq)]
pub struct SbError {
    pub code: &'static str,
    pub message: String,
}

impl SbError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        SbError { code, message: message.into() }
    }
}

/// The instance address the user typed, checked and normalised.
#[derive(Debug, Clone)]
pub struct Origin {
    pub base: Url,
    /// `host` or `host:port`; names the instance in the UI and the Keychain.
    pub key: String,
}

impl Origin {
    /// The same address with `api.` in front, for a name that could have one.
    fn api_host(&self) -> Option<Origin> {
        let d = self.base.host_str()?;
        if d.starts_with("api.") || d.starts_with('[') || !d.contains('.') || d.parse::<IpAddr>().is_ok() || is_loopback_host(d) {
            return None;
        }
        let mut base = self.base.clone();
        base.set_host(Some(&format!("api.{d}"))).ok()?;
        Some(Origin { base, key: format!("api.{}", self.key) })
    }
}

pub fn is_loopback_host(host: &str) -> bool {
    let h = host.trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
    h == "localhost"
        || h.ends_with(".localhost")
        || h.parse::<IpAddr>().map(|ip| ip.is_loopback()).unwrap_or(false)
}

/// Plain http/ws is only allowed to this machine; everything else must be TLS.
pub fn check_secure(url: &Url) -> Result<(), SbError> {
    match url.scheme() {
        "https" | "wss" => Ok(()),
        "http" | "ws" if url.host_str().map(is_loopback_host).unwrap_or(false) => Ok(()),
        "http" | "ws" => Err(SbError::new(
            "sb_tls",
            format!(
                "The instance pointed Arkta at {}, which isn't encrypted. Arkta only uses HTTPS (plain HTTP is allowed for localhost only).",
                url.host_str().unwrap_or("an unencrypted address")
            ),
        )),
        _ => Err(SbError::new("sb_instance", "The instance gave an address Arkta can't use.")),
    }
}

pub fn parse_instance(input: &str) -> Result<Origin, String> {
    let s = input.trim().trim_end_matches('/');
    if s.is_empty() {
        return Err("Enter the instance address, like spacebar.chat.".into());
    }
    if s.chars().any(char::is_whitespace) {
        return Err("The instance address can't contain spaces.".into());
    }
    let with_scheme = if s.contains("://") {
        s.to_string()
    } else {
        let hostport = s.split('/').next().unwrap_or(s);
        let host = if hostport.starts_with('[') {
            hostport.split(']').next().unwrap_or(hostport).trim_start_matches('[')
        } else {
            hostport.rsplit_once(':').map(|(h, _)| h).unwrap_or(hostport)
        };
        if is_loopback_host(host) {
            format!("http://{s}")
        } else {
            format!("https://{s}")
        }
    };
    let url = Url::parse(&with_scheme).map_err(|_| "That doesn't look like an instance address.".to_string())?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Leave sign-in details out of the instance address.".into());
    }
    let host = url
        .host_str()
        .ok_or_else(|| "That doesn't look like an instance address.".to_string())?
        .to_ascii_lowercase();
    match url.scheme() {
        "https" => {}
        "http" if is_loopback_host(&host) => {}
        "http" => {
            return Err(
                "Arkta only connects to Spacebar over HTTPS. Plain HTTP is allowed for localhost only.".into(),
            );
        }
        _ => return Err("Use an https:// address.".into()),
    }
    let key = match url.port() {
        Some(p) => format!("{host}:{p}"),
        None => host,
    };
    let mut base = url;
    base.set_path("/");
    base.set_query(None);
    base.set_fragment(None);
    Ok(Origin { base, key })
}

/// Where the instance's API, CDN and gateway live.
#[derive(Debug, Clone)]
pub struct Endpoints {
    /// Ends in `/api/v<N>/`.
    pub api: Url,
    /// Ends in `/`.
    pub cdn: Url,
    pub gateway: Url,
}

fn with_slash(mut u: Url) -> Url {
    if !u.path().ends_with('/') {
        let p = format!("{}/", u.path());
        u.set_path(&p);
    }
    u
}

/// `https://host` or `https://host/api` or `https://host/api/v9` → `https://host/api/v<version>/`.
fn api_url(base: &str, version: &str) -> Result<Url, SbError> {
    let b = base.trim().trim_end_matches('/');
    let root = match b.find("/api") {
        Some(i) if b[i + 4..].is_empty() || b[i + 4..].starts_with('/') => &b[..i],
        _ => b,
    };
    let v: String = version.chars().filter(char::is_ascii_digit).collect();
    let v = if v.is_empty() { "9".to_string() } else { v };
    let u = Url::parse(&format!("{root}/api/v{v}/"))
        .map_err(|_| SbError::new("sb_instance", "The instance gave an API address Arkta can't use."))?;
    check_secure(&u)?;
    Ok(u)
}

fn plain_url(s: &str, what: &str) -> Result<Url, SbError> {
    let u = Url::parse(s.trim())
        .map_err(|_| SbError::new("sb_instance", format!("The instance gave a {what} address Arkta can't use.")))?;
    check_secure(&u)?;
    Ok(with_slash(u))
}

fn str_at<'a>(v: &'a Value, path: &[&str]) -> Option<&'a str> {
    let mut cur = v;
    for k in path {
        cur = cur.get(*k)?;
    }
    cur.as_str().filter(|s| !s.is_empty())
}

fn version_of(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => "9".into(),
    }
}

/// Endpoints from `/.well-known/spacebar/client`.
pub fn endpoints_from_client(v: &Value) -> Result<Endpoints, SbError> {
    let missing = || SbError::new("sb_instance", "The instance's discovery document is incomplete.");
    let api = str_at(v, &["api", "baseUrl"]).ok_or_else(missing)?;
    let ver = version_of(v.get("api").and_then(|a| a.get("apiVersions")).and_then(|a| a.get("default")));
    let cdn = str_at(v, &["cdn", "baseUrl"]).ok_or_else(missing)?;
    let gw = str_at(v, &["gateway", "baseUrl"]).ok_or_else(missing)?;
    Ok(Endpoints {
        api: api_url(api, &ver)?,
        cdn: plain_url(cdn, "CDN")?,
        gateway: plain_url(gw, "gateway")?,
    })
}

/// Endpoints from `policies/instance/domains`.
pub fn endpoints_from_domains(v: &Value) -> Result<Endpoints, SbError> {
    let missing = || SbError::new("sb_instance", "The instance's domain list is incomplete.");
    let api = str_at(v, &["apiEndpoint"]).or_else(|| str_at(v, &["api"])).ok_or_else(missing)?;
    let ver = version_of(v.get("defaultApiVersion"));
    let cdn = str_at(v, &["cdn"]).ok_or_else(missing)?;
    let gw = str_at(v, &["gateway"]).ok_or_else(missing)?;
    Ok(Endpoints {
        api: api_url(api, &ver)?,
        cdn: plain_url(cdn, "CDN")?,
        gateway: plain_url(gw, "gateway")?,
    })
}

/// Turn a reqwest failure into words, without URLs or anything sent.
pub fn net_error(e: &reqwest::Error, host: &str) -> SbError {
    let mut chain = String::new();
    let mut src: Option<&dyn std::error::Error> = Some(e);
    while let Some(s) = src {
        chain.push_str(&s.to_string().to_ascii_lowercase());
        chain.push(' ');
        src = s.source();
    }
    if chain.contains("certificate") || chain.contains("unknownissuer") || chain.contains("cert") && chain.contains("invalid") {
        SbError::new(
            "sb_tls",
            format!("{host}'s certificate could not be verified, so Arkta did not connect."),
        )
    } else if e.is_timeout() {
        SbError::new("sb_network", format!("{host} did not answer in time."))
    } else if chain.contains("dns") || chain.contains("lookup") || chain.contains("nodename nor servname") {
        SbError::new("sb_network", format!("Could not find {host}. Check the address."))
    } else if e.is_connect() {
        SbError::new("sb_network", format!("Could not reach {host}."))
    } else if e.is_redirect() {
        SbError::new("sb_network", format!("{host} redirected too many times."))
    } else {
        SbError::new("sb_network", format!("The connection to {host} failed."))
    }
}

/// First human-readable message in a Spacebar error body.
pub fn error_text(v: &Value) -> Option<String> {
    fn walk(v: &Value) -> Option<(String, Option<String>)> {
        match v {
            Value::Object(m) => {
                if let Some(Value::Array(errs)) = m.get("_errors")
                    && let Some(first) = errs.first()
                    && let Some(msg) = first.get("message").and_then(Value::as_str)
                {
                    let code = first.get("code").and_then(Value::as_str).map(str::to_string);
                    return Some((msg.to_string(), code));
                }
                m.values().find_map(walk)
            }
            _ => None,
        }
    }
    if let Some(errs) = v.get("errors")
        && let Some((msg, code)) = walk(errs)
    {
        return Some(match code.as_deref() {
            Some("INVALID_LOGIN") => "The email, phone number or password is wrong.".into(),
            _ => msg,
        });
    }
    v.get("message").and_then(Value::as_str).map(str::to_string)
}

pub fn is_snowflake(s: &str) -> bool {
    !s.is_empty() && s.len() <= 24 && s.bytes().all(|b| b.is_ascii_digit())
}

/// A URL Arkta may show or open: https, or http to this machine. Clipped to 2000 chars.
/// GIF services (Tenor, Giphy, Klipy) whose images Arkta loads directly; the
/// user chose this over leaving their GIFs as notes. Subdomains included.
const GIF_HOSTS: [&str; 3] = ["tenor.com", "giphy.com", "klipy.com"];

/// Load link-preview pictures from any public site (the user's choice in Settings).
static MEDIA_ANY_SITE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

pub fn set_media_any_site(on: bool) {
    MEDIA_ANY_SITE.store(on, std::sync::atomic::Ordering::Relaxed);
}

/// An address on the public internet: not this machine, the local network, or a
/// reserved range. Pictures from other sites are fetched only from these, so a
/// message can't make Arkta knock on a router or another device on the network.
pub fn is_public_ip(ip: std::net::IpAddr) -> bool {
    use std::net::IpAddr;
    match ip {
        IpAddr::V4(v) => {
            let [a, b, ..] = v.octets();
            !(v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_broadcast()
                || v.is_documentation()
                || v.is_unspecified()
                || v.is_multicast()
                || a == 0
                || a >= 240
                || a == 100 && (64..128).contains(&b)
                || a == 192 && b == 0
                || a == 198 && (18..20).contains(&b))
        }
        IpAddr::V6(v) => {
            if let Some(v4) = v.to_ipv4_mapped() {
                return is_public_ip(IpAddr::V4(v4));
            }
            let s0 = v.segments()[0];
            !(v.is_loopback()
                || v.is_unspecified()
                || v.is_multicast()
                || s0 & 0xfe00 == 0xfc00
                || s0 & 0xffc0 == 0xfe80
                || s0 == 0x2001 && v.segments()[1] == 0x0db8
                || s0 == 0x64 && v.segments()[1] == 0xff9b)
        }
    }
}

/// Resolves names to public addresses only (see `is_public_ip`).
struct PublicOnly;

impl reqwest::dns::Resolve for PublicOnly {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let addrs: Vec<std::net::SocketAddr> = tokio::net::lookup_host((host.as_str(), 443)).await?.filter(|a| is_public_ip(a.ip())).collect();
            if addrs.is_empty() {
                return Err("no public address".into());
            }
            let addrs: reqwest::dns::Addrs = Box::new(addrs.into_iter());
            Ok(addrs)
        })
    }
}

/// A picture address on another site that may be fetched: https, a host name or
/// a public IP address, the usual port.
pub fn open_media_url(u: &str) -> bool {
    let Some(url) = safe_url(u).and_then(|u| Url::parse(&u).ok()) else { return false };
    if url.scheme() != "https" || url.port().is_some_and(|p| p != 443) {
        return false;
    }
    let Some(host) = url.host_str() else { return false };
    match host.trim_start_matches('[').trim_end_matches(']').parse::<std::net::IpAddr>() {
        Ok(ip) => is_public_ip(ip),
        Err(_) => host.contains('.') && ![".local", ".internal", ".localhost", ".home.arpa", ".lan"].iter().any(|t| host.ends_with(t)),
    }
}

pub fn safe_url(u: &str) -> Option<String> {
    if u.len() > 2000 {
        return None;
    }
    let url = Url::parse(u).ok()?;
    let ok = match url.scheme() {
        "https" => true,
        "http" => url.host_str().is_some_and(is_loopback_host),
        _ => false,
    };
    (ok && url.username().is_empty() && url.password().is_none()).then(|| url.to_string())
}

/// An invite code from a code or a link (`https://host/invite/AbC`): the last path segment.
pub fn invite_code(input: &str) -> Option<String> {
    let t = input.trim();
    let t = t.split(['?', '#']).next().unwrap_or("");
    if t.split('/').any(|p| p == "." || p == "..") {
        return None;
    }
    let code = t.rsplit('/').find(|p| !p.is_empty())?;
    (code.len() <= 64 && code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')).then(|| code.to_string())
}

/// Percent-encode one path segment (everything but unreserved characters).
pub fn pct_segment(t: &str) -> String {
    let mut out = String::new();
    for b in t.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Content type for an upload, from its extension.
pub fn content_type_for(name: &str) -> &'static str {
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "ogg" => "audio/ogg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "json" => "application/json",
        "txt" | "md" | "log" => "text/plain",
        _ => "application/octet-stream",
    }
}

fn is_hash(s: &str) -> bool {
    !s.is_empty() && s.len() <= 80 && !s.starts_with('.') && !s.contains("..") && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

pub enum LoginResult {
    Token(String),
    Mfa { ticket: String },
}

#[derive(Clone)]
pub struct Rest {
    http: Client,
    /// For images from messages: never follows redirects (they could leave the instance).
    media: Option<Client>,
    /// For link-preview pictures from other sites: public addresses only, no redirects.
    media_open: Option<Client>,
    pub ep: Endpoints,
    /// Host name for messages.
    pub host: String,
    /// Shared by every copy: a new password or two-factor change replaces it (`set_token`).
    token: std::sync::Arc<std::sync::RwLock<Option<String>>>,
}

pub fn http_client() -> Result<Client, SbError> {
    crate::tls::http_builder()
        .user_agent(USER_AGENT)
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(25))
        .redirect(reqwest::redirect::Policy::limited(3))
        .build()
        .map_err(|_| SbError::new("sb_tls", "Could not set up a secure connection."))
}

/// GET a discovery document, `Ok(None)` when it isn't there (404 or not JSON).
async fn get_doc(http: &Client, url: Url, host: &str) -> Result<Option<Value>, SbError> {
    let resp = http.get(url).send().await.map_err(|e| net_error(&e, host))?;
    if !resp.status().is_success() {
        return Ok(None);
    }
    let body = read_capped(resp, host).await?;
    Ok(serde_json::from_slice::<Value>(&body).ok().filter(Value::is_object))
}

async fn read_capped(mut resp: reqwest::Response, host: &str) -> Result<Vec<u8>, SbError> {
    if resp.content_length().is_some_and(|n| n as usize > MAX_BODY) {
        return Err(SbError::new("sb_protocol", format!("{host} sent a reply that was too large.")));
    }
    let mut out = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| net_error(&e, host))? {
        if out.len() + chunk.len() > MAX_BODY {
            return Err(SbError::new("sb_protocol", format!("{host} sent a reply that was too large.")));
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

/// Find the API, CDN and gateway for an instance address.
///
/// Some instances only publish it on their API's host (Harmony: `api.harmony.melodychat.org`, while
/// `harmony.melodychat.org` isn't a web address at all), so that is tried when the plain one has nothing.
pub async fn discover(http: &Client, origin: &Origin) -> Result<Endpoints, SbError> {
    let first = match discover_at(http, origin).await {
        Ok(ep) => return Ok(ep),
        Err(e) => e,
    };
    let nothing_there = first.code == "sb_instance" || first.message.starts_with("Could not find ");
    match origin.api_host().filter(|_| nothing_there) {
        Some(api) => discover_at(http, &api).await.map_err(|_| first),
        None => Err(first),
    }
}

async fn discover_at(http: &Client, origin: &Origin) -> Result<Endpoints, SbError> {
    let host = origin.key.as_str();
    let join = |p: &str| origin.base.join(p).expect("static path");
    if let Some(v) = get_doc(http, join(".well-known/spacebar/client"), host).await? {
        return endpoints_from_client(&v);
    }
    if let Some(v) = get_doc(http, join(".well-known/spacebar"), host).await?
        && let Some(api) = str_at(&v, &["api"])
        && let Ok(api) = plain_url(api, "API")
        && let Ok(domains) = api.join("policies/instance/domains")
        && let Some(d) = get_doc(http, domains, host).await?
    {
        return endpoints_from_domains(&d);
    }
    if let Some(d) = get_doc(http, join("api/policies/instance/domains"), host).await? {
        return endpoints_from_domains(&d);
    }
    Err(SbError::new(
        "sb_instance",
        format!("{host} doesn't look like a Spacebar instance (no /.well-known/spacebar)."),
    ))
}

impl Rest {
    pub fn new(http: Client, ep: Endpoints, host: String) -> Self {
        let media = crate::tls::http_builder()
            .user_agent(USER_AGENT)
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .ok();
        let media_open = crate::tls::http_builder()
            .user_agent(USER_AGENT)
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none())
            .https_only(true)
            .dns_resolver(std::sync::Arc::new(PublicOnly))
            .build()
            .ok();
        Rest { http, media, media_open, ep, host, token: Default::default() }
    }

    pub fn with_token(self, token: String) -> Self {
        self.set_token(token);
        self
    }

    pub fn set_token(&self, token: String) {
        if let Ok(mut t) = self.token.write() {
            *t = Some(token);
        }
    }

    pub fn token(&self) -> Option<String> {
        self.token.read().ok().and_then(|t| t.clone())
    }

    async fn call(&self, method: Method, path: &str, query: &[(&str, String)], body: Option<&Value>) -> Result<(StatusCode, Value), SbError> {
        let mut url = self
            .ep
            .api
            .join(path)
            .map_err(|_| SbError::new("sb_invalid_input", "Bad request path."))?;
        if !query.is_empty() {
            let mut q = url.query_pairs_mut();
            for (k, v) in query {
                q.append_pair(k, v);
            }
        }
        let mut req = self.http.request(method, url);
        if let Some(t) = self.token() {
            req = req.header(reqwest::header::AUTHORIZATION, t);
        }
        if let Some(b) = body {
            req = req.json(b);
        }
        let resp = req.send().await.map_err(|e| net_error(&e, &self.host))?;
        let status = resp.status();
        let bytes = read_capped(resp, &self.host).await?;
        let v = if bytes.is_empty() { Value::Null } else { serde_json::from_slice(&bytes).unwrap_or(Value::Null) };
        Ok((status, v))
    }

    fn status_error(&self, status: StatusCode, v: &Value) -> SbError {
        match status.as_u16() {
            401 => SbError::new("sb_auth", "The instance no longer accepts this sign-in. Sign in again."),
            403 => SbError::new(
                "sb_forbidden",
                error_text(v).unwrap_or_else(|| "You don't have permission to do that here.".into()),
            ),
            404 => SbError::new("sb_not_found", "That channel or message no longer exists."),
            429 => {
                let secs = v.get("retry_after").and_then(Value::as_f64).unwrap_or(0.0).ceil() as u64;
                SbError::new("sb_rate_limited", format!("{} is limiting requests. Try again in {}s.", self.host, secs.max(1)))
            }
            _ => SbError::new(
                "sb_remote",
                error_text(v).unwrap_or_else(|| format!("{} answered with an error (HTTP {}).", self.host, status.as_u16())),
            ),
        }
    }

    pub async fn get(&self, path: &str, query: &[(&str, String)]) -> Result<Value, SbError> {
        let (s, v) = self.call(Method::GET, path, query, None).await?;
        if s.is_success() { Ok(v) } else { Err(self.status_error(s, &v)) }
    }

    pub async fn post(&self, path: &str, body: &Value) -> Result<Value, SbError> {
        let (s, v) = self.call(Method::POST, path, &[], Some(body)).await?;
        if s.is_success() { Ok(v) } else { Err(self.status_error(s, &v)) }
    }

    pub async fn patch(&self, path: &str, body: &Value) -> Result<Value, SbError> {
        let (s, v) = self.call(Method::PATCH, path, &[], Some(body)).await?;
        if s.is_success() { Ok(v) } else { Err(self.status_error(s, &v)) }
    }

    pub async fn put(&self, path: &str, body: &Value) -> Result<Value, SbError> {
        let (s, v) = self.call(Method::PUT, path, &[], Some(body)).await?;
        if s.is_success() { Ok(v) } else { Err(self.status_error(s, &v)) }
    }

    /// POST a multipart form (message with a file). Up to 5 minutes for the upload.
    pub async fn post_multipart(&self, path: &str, form: reqwest::multipart::Form) -> Result<Value, SbError> {
        let url = self
            .ep
            .api
            .join(path)
            .map_err(|_| SbError::new("sb_invalid_input", "Bad request path."))?;
        let mut req = self.http.post(url).multipart(form).timeout(Duration::from_secs(300));
        if let Some(t) = self.token() {
            req = req.header(reqwest::header::AUTHORIZATION, t.as_str());
        }
        let resp = req.send().await.map_err(|e| net_error(&e, &self.host))?;
        let status = resp.status();
        let bytes = read_capped(resp, &self.host).await?;
        let v = if bytes.is_empty() { Value::Null } else { serde_json::from_slice(&bytes).unwrap_or(Value::Null) };
        if status.is_success() { Ok(v) } else { Err(self.status_error(status, &v)) }
    }

    /// Whether a message image comes from the instance (its address, API or CDN,
    /// or a subdomain of one, such as its image proxy), or from the GIF services
    /// Spacebar's GIF picker uses. These are fetched as they are.
    pub fn media_trusted(&self, url: &str) -> bool {
        let Some(u) = safe_url(url).and_then(|u| Url::parse(&u).ok()) else { return false };
        let Some(h) = u.host_str().map(str::to_ascii_lowercase) else { return false };
        let under = |base: &str| {
            let base = base.to_ascii_lowercase();
            h == base || h.strip_suffix(&base).is_some_and(|rest| rest.ends_with('.'))
        };
        let instance = Url::parse(&format!("https://{}/", self.host)).ok();
        let own = [Some(&self.ep.cdn), Some(&self.ep.api), instance.as_ref()]
            .into_iter()
            .flatten()
            .filter_map(|x| x.host_str())
            .any(under);
        own || GIF_HOSTS.iter().any(|g| under(g))
    }

    /// Whether a message image may be fetched: a trusted one (above), or, when
    /// the user allows it, one from any other site by https on a public address
    /// (checked again for each address the name resolves to).
    pub fn media_allowed(&self, url: &str) -> bool {
        self.media_trusted(url) || MEDIA_ANY_SITE.load(std::sync::atomic::Ordering::Relaxed) && open_media_url(url)
    }

    /// Fetch an image from the instance for a message (no token sent, no redirects).
    /// Where a custom emoji's image is (the CDN sniffs PNG/GIF itself).
    pub fn emoji_url(&self, id: &str) -> Option<String> {
        is_snowflake(id).then(|| self.ep.cdn.join(&format!("emojis/{id}")).ok().map(String::from)).flatten()
    }

    /// Where a sticker's picture is.
    pub fn sticker_url(&self, id: &str) -> Option<String> {
        is_snowflake(id).then(|| self.ep.cdn.join(&format!("stickers/{id}")).ok().map(String::from)).flatten()
    }

    pub async fn media(&self, url: &str, cap: usize) -> Option<Vec<u8>> {
        if !self.media_allowed(url) {
            return None;
        }
        let client = if self.media_trusted(url) { self.media.as_ref()? } else { self.media_open.as_ref()? };
        picture_body(client.get(url).send().await.map_err(|_| "no answer"), cap).await.ok()
    }

    pub async fn delete(&self, path: &str) -> Result<Value, SbError> {
        let (s, v) = self.call(Method::DELETE, path, &[], None).await?;
        if s.is_success() { Ok(v) } else { Err(self.status_error(s, &v)) }
    }

    pub async fn login(&self, login: &str, password: &str) -> Result<LoginResult, SbError> {
        let body = json!({ "login": login, "password": password, "undelete": false });
        let (status, v) = self.call(Method::POST, "auth/login", &[], Some(&body)).await?;
        login_result(status, &v, &self.host)
    }

    pub async fn totp(&self, ticket: &str, code: &str) -> Result<String, SbError> {
        let body = json!({ "code": code, "ticket": ticket });
        let (status, v) = self.call(Method::POST, "auth/mfa/totp", &[], Some(&body)).await?;
        if status.is_success()
            && let Some(t) = v.get("token").and_then(Value::as_str).filter(|t| !t.is_empty())
        {
            return Ok(t.to_string());
        }
        Err(SbError::new(
            "sb_mfa",
            match v.get("code").and_then(Value::as_u64) {
                Some(60008) => "That code didn't work. Check your authenticator and try again.".to_string(),
                _ if status.as_u16() == 404 || status.is_server_error() => {
                    "The sign-in took too long. Start again.".to_string()
                }
                _ => error_text(&v).unwrap_or_else(|| "That code didn't work.".into()),
            },
        ))
    }

    /// End the session on the instance (sign out). Best effort.
    pub async fn logout(&self) {
        let body = json!({ "provider": null, "voip_provider": null });
        let _ = tokio::time::timeout(
            Duration::from_secs(5),
            self.call(Method::POST, "auth/logout", &[], Some(&body)),
        )
        .await;
    }

    /// Fetch an avatar, guild icon or banner from the CDN.
    /// `kind`: "avatars" | "icons" | "banners" | "channel-icons".
    pub async fn image(&self, kind: &str, id: &str, hash: &str) -> Result<Vec<u8>, &'static str> {
        // Badge pictures have no owner: their address is the hash alone.
        let badge = kind == "badge-icons";
        if !(badge || is_snowflake(id)) || !is_hash(hash) {
            return Err("bad address");
        }
        let (size, cap) = if kind == "banners" {
            (600, crate::avatar::MAX_BANNER_BYTES)
        } else {
            (128, crate::avatar::MAX_SB_IMAGE_BYTES)
        };
        let path = if badge { format!("{kind}/{hash}") } else { format!("{kind}/{id}/{hash}.png?size={size}") };
        let url = self.ep.cdn.join(&path).map_err(|_| "bad address")?;
        picture_body(self.http.get(url).send().await.map_err(|_| "no answer"), cap).await
    }
}

/// More of a moving picture than this isn't fetched: only its first frame is shown.
const MOVING_CAP: usize = 8 * 1024 * 1024;

/// A picture's bytes, up to `cap`. A moving one that is longer than `MOVING_CAP` or `cap`, or that
/// stops arriving part-way, is cut off instead of refused: its first frame is at the front, and
/// that is enough to show it.
async fn picture_body(resp: Result<reqwest::Response, &'static str>, cap: usize) -> Result<Vec<u8>, &'static str> {
    let mut resp = resp?;
    if !resp.status().is_success() {
        return Err(if resp.status().is_server_error() || resp.status().as_u16() == 429 { "server trouble" } else { "not there" });
    }
    let long = resp.content_length().is_some_and(|n| n as usize > cap);
    let moves = crate::avatar::moves;
    let mut out: Vec<u8> = Vec::new();
    loop {
        match resp.chunk().await {
            Ok(Some(chunk)) => {
                let room = cap - out.len();
                let over = chunk.len() > room;
                out.extend_from_slice(&chunk[..chunk.len().min(room)]);
                // (Whether it moves is said near the front.)
                if (over || long && out.len() >= 64 * 1024) && !moves(&out) {
                    return Err("too large");
                }
                if over || out.len() >= MOVING_CAP && moves(&out) {
                    return Ok(out);
                }
            }
            Ok(None) => return Ok(out),
            Err(_) if out.len() > 64 * 1024 && moves(&out) => return Ok(out),
            Err(_) => return Err("cut short"),
        }
    }
}

/// An address at one of the GIF services Spacebar's picker uses.
fn is_gif_service(url: &str) -> bool {
    Url::parse(url).ok().and_then(|u| u.host_str().map(str::to_ascii_lowercase)).is_some_and(|h| {
        GIF_HOSTS.iter().any(|g| h.strip_suffix(g).is_some_and(|rest| rest.is_empty() || rest.ends_with('.')))
    })
}

pub fn login_result(status: StatusCode, v: &Value, host: &str) -> Result<LoginResult, SbError> {
    if status.is_success() {
        if let Some(t) = v.get("token").and_then(Value::as_str).filter(|t| !t.is_empty()) {
            return Ok(LoginResult::Token(t.to_string()));
        }
        if v.get("mfa").and_then(Value::as_bool) == Some(true) {
            if v.get("webauthn").is_some_and(|w| !w.is_null()) {
                return Err(SbError::new(
                    "sb_auth",
                    "This account signs in with a security key, which Arkta can't use yet.",
                ));
            }
            if let Some(t) = v.get("ticket").and_then(Value::as_str).filter(|t| !t.is_empty()) {
                return Ok(LoginResult::Mfa { ticket: t.to_string() });
            }
        }
        return Err(SbError::new("sb_protocol", format!("{host} answered the sign-in in a way Arkta doesn't understand.")));
    }
    if v.get("captcha_key").is_some() {
        return Err(SbError::new(
            "sb_captcha",
            "This instance wants a captcha before signing in. Arkta can't show captchas, so sign in once with the instance's web client, or ask its admin.",
        ));
    }
    if status.as_u16() == 429 {
        return Err(SbError::new("sb_rate_limited", format!("{host} is limiting sign-in attempts. Wait a minute and try again.")));
    }
    if status.is_server_error() {
        return Err(SbError::new("sb_remote", format!("{host} had a problem signing you in (HTTP {}).", status.as_u16())));
    }
    Err(SbError::new(
        "sb_auth",
        error_text(v).unwrap_or_else(|| "The instance refused the sign-in.".into()),
    ))
}

// ---- JSON → IPC types (tolerant: Spacebar omits and nulls fields freely) ----

fn s(v: &Value, k: &str) -> Option<String> {
    match v.get(k)? {
        Value::String(x) if !x.is_empty() => Some(x.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

pub fn user_from(v: &Value) -> Option<SbUser> {
    let id = s(v, "id")?;
    Some(SbUser {
        username: s(v, "username").unwrap_or_else(|| "unknown".into()),
        display_name: s(v, "global_name"),
        avatar: s(v, "avatar").filter(|h| is_hash(h)),
        discriminator: s(v, "discriminator").filter(|d| d.len() <= 4 && d.bytes().all(|b| b.is_ascii_digit()) && d.bytes().any(|b| b != b'0')),
        // Some places leave `bot` out but keep the flags (1 << 16: verified bot).
        bot: v.get("bot").and_then(Value::as_bool).unwrap_or(false) || v.get("public_flags").and_then(Value::as_u64).is_some_and(|f| f & (1 << 16) != 0),
        id,
    })
}

/// A friend, block or friend request (`RELATIONSHIP_ADD`, READY.relationships).
pub fn relationship_from(v: &Value) -> Option<SbRelationship> {
    let id = s(v, "id").filter(|i| is_snowflake(i))?;
    let kind = v.get("type").and_then(Value::as_u64).filter(|k| (1..=4).contains(k))? as u8;
    Some(SbRelationship {
        user: v.get("user").and_then(user_from).filter(|u| u.id == id),
        nickname: s(v, "nickname").map(|n| clip(&n, 64)),
        kind,
        id,
    })
}

pub fn channel_from(v: &Value, guild_id: Option<&str>) -> Option<SbChannel> {
    let id = s(v, "id")?;
    let kind = v.get("type").and_then(Value::as_u64).unwrap_or(0).min(255) as u8;
    let recipients = v
        .get("recipients")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|r| user_from(r.get("user").unwrap_or(r))).collect())
        .unwrap_or_default();
    Some(SbChannel {
        guild_id: s(v, "guild_id").or_else(|| guild_id.map(str::to_string)),
        kind,
        name: s(v, "name"),
        topic: s(v, "topic"),
        position: v.get("position").and_then(Value::as_i64).unwrap_or(0),
        parent_id: s(v, "parent_id"),
        recipients,
        last_message_id: s(v, "last_message_id"),
        overwrites: v
            .get("permission_overwrites")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(overwrite_from).collect())
            .unwrap_or_default(),
        archived: v.get("thread_metadata").and_then(|t| t.get("archived")).and_then(Value::as_bool).unwrap_or(false),
        owner_id: s(v, "owner_id").filter(|o| is_snowflake(o)),
        icon: s(v, "icon").filter(|h| is_hash(h)),
        slowmode: v.get("rate_limit_per_user").and_then(Value::as_u64).unwrap_or(0).min(21_600) as u32,
        nsfw: v.get("nsfw").and_then(Value::as_bool).unwrap_or(false),
        id,
    })
}

/// A permission bitfield the UI sent: decimal digits only.
pub fn is_bits(x: &str) -> bool {
    !x.is_empty() && x.len() <= 40 && x.bytes().all(|b| b.is_ascii_digit())
}

/// Search hits: each is `[message]` (Discord sends context messages around the
/// hit; Spacebar sends just the hit), or a bare message.
pub fn search_hits(v: &Value, me: Option<&str>) -> (u32, Vec<SbMessage>) {
    let total = v.get("total_results").and_then(Value::as_u64).unwrap_or(0).min(u32::MAX as u64) as u32;
    let messages = v
        .get("messages")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .take(100)
                .filter_map(|item| match item {
                    Value::Array(group) => group.iter().find(|m| m.get("hit").and_then(Value::as_bool).unwrap_or(false)).or(group.first()),
                    m @ Value::Object(_) => Some(m),
                    _ => None,
                })
                .filter_map(|m| message_from(m, me))
                .collect()
        })
        .unwrap_or_default();
    (total, messages)
}

/// A permission bitfield as a decimal string (sent as string or number).
fn bits(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(x)) if !x.is_empty() && x.len() <= 40 && x.bytes().all(|b| b.is_ascii_digit()) => x.clone(),
        Some(Value::Number(n)) if n.is_u64() => n.to_string(),
        _ => "0".into(),
    }
}

fn overwrite_from(v: &Value) -> Option<SbOverwrite> {
    let kind = match v.get("type") {
        Some(Value::Number(n)) => n.as_u64().unwrap_or(0).min(255) as u8,
        Some(Value::String(t)) if t == "member" || t == "1" => 1,
        Some(Value::String(t)) if t == "role" || t == "0" => 0,
        _ => 0,
    };
    Some(SbOverwrite {
        id: s(v, "id").filter(|i| is_snowflake(i))?,
        kind,
        allow: bits(v.get("allow")),
        deny: bits(v.get("deny")),
    })
}

pub fn role_from(v: &Value) -> Option<SbRole> {
    let rgb = |v: Option<&Value>| v.and_then(Value::as_u64).filter(|c| *c > 0).map(|c| c.min(0xFF_FFFF) as u32);
    let part = |k: &str| rgb(v.get("colors").and_then(|c| c.get(k)));
    // Older clients change `color` alone and leave `colors` behind, so for one plain colour `color` wins.
    let (flat, primary) = (rgb(v.get("color")), part("primary_color"));
    let blend: Vec<u32> = if primary.or(flat).is_some() { [part("secondary_color"), part("tertiary_color")].into_iter().flatten().collect() } else { Vec::new() };
    Some(SbRole {
        id: s(v, "id").filter(|i| is_snowflake(i))?,
        name: s(v, "name").unwrap_or_default(),
        color: if blend.is_empty() { flat.or(primary) } else { primary.or(flat) }.unwrap_or(0),
        blend,
        icon: s(v, "icon").filter(|h| is_hash(h)),
        emoji: s(v, "unicode_emoji").filter(|e| e.chars().count() <= 8),
        position: v.get("position").and_then(Value::as_i64).unwrap_or(0),
        hoist: v.get("hoist").and_then(Value::as_bool).unwrap_or(false),
        permissions: bits(v.get("permissions")),
    })
}

/// `{role id: members}`.
pub fn role_counts_from(v: &Value) -> std::collections::BTreeMap<String, u64> {
    v.as_object().into_iter().flatten().filter(|(id, _)| is_snowflake(id)).filter_map(|(id, n)| Some((id.clone(), n.as_u64()?))).collect()
}

/// The badges of a profile. An icon that is a whole address (some instances) is left out:
/// loading it would tell that site who looks at whom.
pub fn badges_from(v: &Value) -> Vec<SbBadge> {
    v.get("badges")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .take(24)
        .filter_map(|b| {
            let id = clip(&s(b, "id")?, 64);
            Some(SbBadge { description: s(b, "description").map_or_else(|| id.clone(), |d| clip(&d, 120)), icon: s(b, "icon").filter(|h| is_hash(h)), id })
        })
        .collect()
}

pub fn rfc3339_ms(v: Option<&Value>) -> Option<u64> {
    let t = v?.as_str()?;
    chrono::DateTime::parse_from_rfc3339(t).ok().map(|d| d.timestamp_millis().max(0) as u64)
}

/// A guild member. Roles may be ids or role objects; @everyone is dropped.
pub fn member_from(v: &Value, guild_id: Option<&str>) -> Option<SbMember> {
    let guild_id = s(v, "guild_id").or_else(|| guild_id.map(str::to_string))?;
    let user = user_from(v.get("user")?)?;
    let roles = v
        .get("roles")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|r| match r {
                    Value::String(id) => Some(id.clone()),
                    Value::Object(_) => s(r, "id"),
                    _ => None,
                })
                .filter(|id| *id != guild_id && is_snowflake(id))
                .collect()
        })
        .unwrap_or_default();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Some(SbMember {
        nick: s(v, "nick"),
        roles,
        joined_at: s(v, "joined_at"),
        timed_out_until: rfc3339_ms(v.get("communication_disabled_until")).filter(|t| *t > now),
        user,
        guild_id,
    })
}

/// GUILD_MEMBER_LIST_UPDATE → groups and members in display order.
/// Only SYNC ops carry whole ranges; others are ignored (Arkta re-asks).
/// guild id, first position, groups, entries, member count, online count.
pub type MemberList = (String, u64, Vec<SbListGroup>, Vec<SbListEntry>, u64, u64);

/// Spacebar's session status as one Arkta shows. "unknown" is what a connected
/// client's session keeps when it never sent a status; Spacebar's server lists those
/// people as online and reports them as online (LazyRequest.ts), so Arkta does too.
pub fn public_status(v: Option<&str>) -> String {
    match v {
        Some(s @ ("online" | "idle" | "dnd")) => s.to_string(),
        Some("unknown") => "online".to_string(),
        _ => "offline".to_string(),
    }
}

/// The custom status, or the first activity, from a presence's `activities`.
pub fn activity_from(presence: Option<&Value>) -> Option<String> {
    let acts = presence?.get("activities")?.as_array()?;
    let pick = acts.iter().find(|a| a.get("type").and_then(Value::as_u64) == Some(4)).or_else(|| acts.first())?;
    let kind = pick.get("type").and_then(Value::as_u64).unwrap_or(0);
    let name = pick.get("name").and_then(Value::as_str).map(str::trim).filter(|t| !t.is_empty());
    let text = match kind {
        4 => {
            let state = pick.get("state").and_then(Value::as_str).map(str::trim).filter(|t| !t.is_empty());
            let emoji = pick.get("emoji").and_then(|e| e.get("name")).and_then(Value::as_str).filter(|e| e.chars().count() <= 4);
            match (emoji, state) {
                (Some(e), Some(t)) => format!("{e} {t}"),
                (None, Some(t)) => t.to_string(),
                (Some(e), None) => e.to_string(),
                (None, None) => return None,
            }
        }
        0 => format!("Playing {}", name?),
        1 => format!("Streaming {}", name?),
        2 => format!("Listening to {}", name?),
        3 => format!("Watching {}", name?),
        5 => format!("Competing in {}", name?),
        _ => name?.to_string(),
    };
    Some(clip(&text, 128))
}

pub fn member_list_from(d: &Value) -> Option<MemberList> {
    let guild_id = s(d, "guild_id")?;
    let groups: Vec<SbListGroup> = d
        .get("groups")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|g| Some(SbListGroup { id: s(g, "id")?, count: g.get("count").and_then(Value::as_u64).unwrap_or(0) }))
                .collect()
        })
        .unwrap_or_default();
    let mut entries: Vec<SbListEntry> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut start: Option<u64> = None;
    for op in d.get("ops").and_then(Value::as_array).into_iter().flatten() {
        if op.get("op").and_then(Value::as_str) != Some("SYNC") {
            continue;
        }
        if let Some(r0) = op.get("range").and_then(|r| r.get(0)).and_then(Value::as_u64) {
            start = Some(start.map_or(r0, |s| s.min(r0)));
        }
        let mut group = "online".to_string();
        for item in op.get("items").and_then(Value::as_array).into_iter().flatten() {
            if let Some(g) = item.get("group") {
                if let Some(id) = s(g, "id") {
                    group = id;
                }
            } else if let Some(m) = item.get("member")
                && let Some(member) = member_from(m, Some(&guild_id))
                && entries.len() < 1000
                && seen.insert(member.user.id.clone())
            {
                let presence = m.get("presence");
                let status = public_status(presence.and_then(|p| p.get("status")).and_then(Value::as_str));
                let activity = if status == "offline" { None } else { activity_from(presence) };
                entries.push(SbListEntry { group: group.clone(), member, status, activity });
            }
        }
    }
    let member_count = d.get("member_count").and_then(Value::as_u64).unwrap_or(entries.len() as u64);
    let online_count = d.get("online_count").and_then(Value::as_u64).unwrap_or(0);
    Some((guild_id, start.unwrap_or(0), groups, entries, member_count, online_count))
}

pub fn guild_from(v: &Value) -> Option<SbGuild> {
    if v.get("unavailable").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let id = s(v, "id")?;
    let props = v.get("properties").unwrap_or(v);
    let channels = v.get("channels").and_then(Value::as_array).map(|a| {
        let mut c: Vec<SbChannel> = a.iter().filter_map(|c| channel_from(c, Some(&id))).collect();
        c.sort_by_key(|c| c.position);
        // Active threads come separately; they are channels with a parent.
        let threads = v.get("threads").and_then(Value::as_array);
        c.extend(threads.into_iter().flatten().take(500).filter_map(|t| channel_from(t, Some(&id))));
        c
    });
    let roles = v.get("roles").and_then(Value::as_array).map(|a| {
        let mut r: Vec<SbRole> = a.iter().filter_map(role_from).collect();
        r.sort_by_key(|r| std::cmp::Reverse(r.position));
        r
    });
    Some(SbGuild {
        name: s(props, "name").unwrap_or_else(|| "Unnamed guild".into()),
        icon: s(props, "icon").filter(|h| is_hash(h)),
        banner: s(props, "banner").filter(|h| is_hash(h)),
        description: s(props, "description"),
        owner_id: s(props, "owner_id"),
        member_count: v.get("member_count").and_then(Value::as_u64),
        roles,
        channels,
        emojis: emojis_from(v.get("emojis")),
        id,
    })
}

/// Custom emoji kept per guild.
pub const MAX_EMOJIS: usize = 500;

pub fn emojis_from(v: Option<&Value>) -> Option<Vec<SbEmoji>> {
    v.and_then(Value::as_array).map(|a| a.iter().take(MAX_EMOJIS).filter_map(emoji_from).collect())
}

fn emoji_from(e: &Value) -> Option<SbEmoji> {
    let id = s(e, "id").filter(|i| !i.is_empty() && i.len() <= 32 && i.bytes().all(|b| b.is_ascii_digit()))?;
    // Names are word characters (as in `:name:`); anything else is skipped.
    let name = s(e, "name").filter(|n| !n.is_empty() && n.len() <= 64 && n.chars().all(|c| c.is_alphanumeric() || c == '_'))?;
    Some(SbEmoji { id, name, animated: e.get("animated").and_then(Value::as_bool).unwrap_or(false) })
}

pub fn snowflake_ms(id: &str) -> u64 {
    id.parse::<u64>().map(|n| (n >> 22) + SNOWFLAKE_EPOCH_MS).unwrap_or(0)
}

/// The smallest message id sent at this time (for searching by date).
pub fn snowflake_at(ms: u64) -> String {
    (ms.saturating_sub(SNOWFLAKE_EPOCH_MS).min(1 << 41) << 22).to_string()
}

/// A mute without an end is stored with this one (2100-01-01): the instance insists on an
/// end time for channels, and other clients read a past one as "no longer muted".
pub const NO_END_MS: u64 = 4_102_444_800_000;

/// `muted` and when it ends. An end in the past means the mute is over.
fn mute_from(v: &Value, now: u64) -> (bool, Option<u64>) {
    if !v.get("muted").and_then(Value::as_bool).unwrap_or(false) {
        return (false, None);
    }
    let cfg = v.get("mute_config");
    let window = cfg.and_then(|c| c.get("selected_time_window")).and_then(Value::as_i64);
    let end = cfg.and_then(|c| c.get("end_time")).and_then(|e| e.as_u64().or_else(|| rfc3339_ms(Some(e))));
    match end {
        // -1 is "until I turn it back on", whatever the end says.
        _ if window == Some(-1) => (true, None),
        None | Some(0) => (true, None),
        Some(e) if e >= NO_END_MS => (true, None),
        Some(e) if e <= now => (false, None),
        Some(e) => (true, Some(e)),
    }
}

/// One guild's notification settings. `channel_overrides` is a list in READY and a map
/// (channel id → settings) in REST answers.
pub fn notify_from(v: &Value, guild_id: Option<&str>, now: u64) -> Option<SbNotify> {
    let guild_id = s(v, "guild_id").or_else(|| guild_id.map(str::to_string)).filter(|g| is_snowflake(g))?;
    let level = |v: &Value, max: u64, or: u8| v.get("message_notifications").and_then(Value::as_u64).filter(|l| *l <= max).map_or(or, |l| l as u8);
    let flag = |k: &str| v.get(k).and_then(Value::as_bool).unwrap_or(false);
    let one = |id: String, c: &Value| {
        let (muted, until) = mute_from(c, now);
        is_snowflake(&id).then(|| SbNotifyChan { id, muted, until, level: level(c, 3, 3) })
    };
    let channels = match v.get("channel_overrides") {
        Some(Value::Array(a)) => a.iter().take(2000).filter_map(|c| one(s(c, "channel_id")?, c)).collect(),
        Some(Value::Object(m)) => m.iter().take(2000).filter_map(|(id, c)| one(id.clone(), c)).collect(),
        _ => vec![],
    };
    let (muted, until) = mute_from(v, now);
    Some(SbNotify {
        guild_id,
        muted,
        until,
        level: level(v, 2, 1),
        suppress_everyone: flag("suppress_everyone"),
        suppress_roles: flag("suppress_roles"),
        hide_muted: flag("hide_muted_channels"),
        channels,
    })
}

/// READY's `user_guild_settings` (`{entries: [...]}`, or a bare list).
pub fn notify_list(v: Option<&Value>) -> Vec<SbNotify> {
    let now = crate::ipc::now_ms();
    let list = v.and_then(|v| v.as_array().or_else(|| v.get("entries").and_then(Value::as_array)));
    list.map(|a| a.iter().take(500).filter_map(|e| notify_from(e, None, now)).collect()).unwrap_or_default()
}

/// The instance's GIF search answer (a list, or `{gifs: [...]}`).
/// The instance's public servers, with their icons' hashes.
pub fn public_guilds(v: &Value) -> Vec<(SbPublicGuild, Option<String>)> {
    let num = |g: &Value, k: &str| g.get(k).and_then(Value::as_u64).unwrap_or(0);
    let one = |g: &Value| {
        Some((
            SbPublicGuild {
                id: s(g, "id").filter(|i| is_snowflake(i))?,
                name: clip(s(g, "name")?.trim(), 100),
                description: s(g, "description").map(|d| clip(d.trim(), 300)).filter(|d| !d.is_empty()),
                members: num(g, "approximate_member_count"),
                online: num(g, "approximate_presence_count"),
                category: g.get("primary_category").and_then(|c| s(c, "name")).map(|n| clip(&n, 40)),
                open: g.get("features").and_then(Value::as_array).is_some_and(|f| f.iter().any(|x| x == "DISCOVERABLE")),
            },
            s(g, "icon"),
        ))
    };
    v.get("guilds").and_then(Value::as_array).map(|a| a.iter().take(100).filter_map(one).collect()).unwrap_or_default()
}

pub fn gifs_from(v: &Value) -> Vec<SbGif> {
    let list = v.as_array().or_else(|| v.get("gifs").and_then(Value::as_array));
    let dim = |g: &Value, k: &str| g.get(k).and_then(Value::as_u64).unwrap_or(0).clamp(1, 4096) as u32;
    list.map(|a| {
        a.iter()
            .take(40)
            .filter_map(|g| {
                let src = ["gif_src", "preview", "src"].iter().find_map(|k| s(g, k).and_then(|u| safe_url(&u)))?;
                Some(SbGif {
                    id: s(g, "id").filter(|i| i.len() <= 64 && i.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))?,
                    title: clip(&s(g, "title").unwrap_or_default(), 100),
                    url: s(g, "url").and_then(|u| safe_url(&u))?,
                    src,
                    width: dim(g, "width"),
                    height: dim(g, "height"),
                })
            })
            .collect()
    })
    .unwrap_or_default()
}

pub fn bans_from(v: &Value) -> Vec<SbBanEntry> {
    let one = |b: &Value| Some(SbBanEntry { user: b.get("user").and_then(user_from)?, reason: s(b, "reason").map(|r| clip(&r, 500)) });
    v.as_array().map(|a| a.iter().take(1000).filter_map(one).collect()).unwrap_or_default()
}

/// A guild's invites. `expires_at` is RFC 3339 or JavaScript's `Date.toString()`
/// (what Spacebar sends today), read by its date and time parts.
pub fn invites_from(v: &Value) -> Vec<SbInviteEntry> {
    let when = |v: Option<&Value>| {
        rfc3339_ms(v).or_else(|| {
            let t = v?.as_str()?;
            // "Wed Dec 23 2026 10:00:00 GMT+0000 (Coordinated Universal Time)"
            let t = t.split(" (").next()?;
            chrono::DateTime::parse_from_str(t, "%a %b %d %Y %H:%M:%S GMT%z").ok().map(|d| d.timestamp_millis().max(0) as u64)
        })
    };
    let one = |i: &Value| {
        Some(SbInviteEntry {
            code: s(i, "code").and_then(|c| invite_code(&c))?,
            channel_id: i.get("channel").and_then(|c| s(c, "id")).or_else(|| s(i, "channel_id")).filter(|c| is_snowflake(c)),
            inviter: i.get("inviter").and_then(user_from),
            expires: when(i.get("expires_at")),
        })
    };
    v.as_array().map(|a| a.iter().take(1000).filter_map(one).collect()).unwrap_or_default()
}

/// "🇨🇦 H3B 2Y5 Montréal, Quebec, Canada" → "Montréal, Canada". The server writes flag, postcode and
/// city together, and the word "null" or "undefined" for what it doesn't know.
fn place(raw: &str) -> Option<String> {
    let known = |w: &str| w != "null" && w != "undefined" && w.chars().any(char::is_alphabetic);
    let parts: Vec<&str> = raw.split(',').map(str::trim).collect();
    // The city: what follows the flag and the postcode (its parts have digits).
    let words: Vec<&str> = parts.first()?.split_whitespace().collect();
    let from = words.iter().rposition(|w| w.chars().any(|c| c.is_ascii_digit())).map_or(0, |i| i + 1);
    let city = words[from..].iter().filter(|w| known(w)).copied().collect::<Vec<_>>().join(" ");
    let country = if parts.len() > 1 { parts.last().copied().filter(|c| known(c)) } else { None };
    let out: Vec<&str> = [Some(city.as_str()).filter(|c| !c.is_empty()), country].into_iter().flatten().collect();
    (!out.is_empty()).then(|| clip(&out.join(", "), 80))
}

/// `GET auth/sessions`: only the readable parts, never the session ids themselves.
/// `current`: the hash of this connection's session id.
pub fn sessions_from(v: &Value, current: Option<&str>) -> Vec<SbSession> {
    let one = |x: &Value| {
        let id = s(x, "id_hash").filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()))?;
        let info = x.get("client_info").unwrap_or(&Value::Null);
        // The server joins missing parts into the word "undefined".
        let text = |k: &str| s(info, k).map(|t| clip(&t, 120)).filter(|t| !t.starts_with("undefined") && !t.starts_with("null"));
        let own = current == Some(id.as_str());
        Some(SbSession {
            // (Sessions from before 0.5.0 have no name on the server.)
            client: text("platform").unwrap_or_else(|| if own { "Arkta" } else { "Unknown client" }.into()),
            os: text("os"),
            location: s(info, "location").and_then(|l| place(&l)),
            last_used: rfc3339_ms(x.get("approx_last_used_time")).filter(|t| *t > SNOWFLAKE_EPOCH_MS),
            current: own,
            id,
        })
    };
    let mut out: Vec<SbSession> = v.get("user_sessions").and_then(Value::as_array).map(|a| a.iter().take(200).filter_map(one).collect()).unwrap_or_default();
    out.sort_by_key(|x| (!x.current, std::cmp::Reverse(x.last_used)));
    out
}

pub fn message_from(v: &Value, me: Option<&str>) -> Option<SbMessage> {
    let id = s(v, "id")?;
    let channel_id = s(v, "channel_id")?;
    let mut author = v.get("author").and_then(user_from)?;
    author.bot |= s(v, "webhook_id").is_some();
    let timestamp = v
        .get("timestamp")
        .and_then(Value::as_str)
        .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
        .map(|d| d.timestamp_millis().max(0) as u64)
        .unwrap_or_else(|| snowflake_ms(&id));
    let attachments = attachments_from(v);
    let mut content = v.get("content").and_then(Value::as_str).unwrap_or("").to_string();
    let mut attachments = attachments;
    let mut embeds = embeds_from(v);
    // A forwarded message keeps its content in the first snapshot.
    let mut forwarded = false;
    if let Some(snap) = v
        .get("message_snapshots")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(|x| x.get("message"))
    {
        forwarded = true;
        if content.is_empty() {
            content = snap.get("content").and_then(Value::as_str).unwrap_or("").to_string();
        }
        if attachments.is_empty() {
            attachments = attachments_from(snap);
        }
        if embeds.is_empty() {
            embeds = embeds_from(snap);
        }
    }
    let stickers = ["sticker_items", "stickers"]
        .iter()
        .find_map(|k| v.get(*k).and_then(Value::as_array))
        .map(|a| {
            a.iter()
                .filter_map(|x| {
                    Some(crate::ipc::SbSticker {
                        id: s(x, "id").filter(|i| is_snowflake(i))?,
                        name: clip(&s(x, "name")?, 100),
                        drawn: x.get("format_type").and_then(Value::as_u64) == Some(3),
                    })
                })
                .take(3)
                .collect()
        })
        .unwrap_or_default();
    let kind = v.get("type").and_then(Value::as_u64).unwrap_or(0).min(255) as u8;
    let reply = if v.get("message_reference").is_some_and(|r| r.get("message_id").is_some()) && !forwarded {
        Some(match v.get("referenced_message").filter(|r| r.is_object()) {
            Some(r) => SbReply {
                id: s(r, "id"),
                author: r.get("author").and_then(user_from),
                content: clip(r.get("content").and_then(Value::as_str).unwrap_or(""), 200),
            },
            None => SbReply { id: None, author: None, content: String::new() },
        })
    } else {
        None
    };
    let poll = v.get("poll").filter(|p| p.is_object()).map(|p| poll_from(p, me));
    let mentions = v
        .get("mentions")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(user_from).take(50).collect())
        .unwrap_or_default();
    Some(SbMessage {
        own: me == Some(author.id.as_str()),
        guild_id: s(v, "guild_id"),
        content,
        edited: v.get("edited_timestamp").is_some_and(|e| !e.is_null()),
        author,
        timestamp,
        attachments,
        channel_id,
        kind,
        embeds,
        stickers,
        reply,
        forwarded,
        poll,
        mentions,
        reactions: reactions_from(v, me),
        thread: v.get("thread").filter(|t| t.is_object()).and_then(|t| {
            Some(SbThreadRef { id: s(t, "id").filter(|i| is_snowflake(i))?, name: clip(&s(t, "name").unwrap_or_default(), 100) })
        }),
        flags: v.get("flags").and_then(Value::as_u64).unwrap_or(0),
        mention_everyone: v.get("mention_everyone").and_then(Value::as_bool).unwrap_or(false),
        pinned: v.get("pinned").and_then(Value::as_bool).unwrap_or(false) || v.get("pinned_at").is_some_and(|p| !p.is_null()),
        mention_roles: v
            .get("mention_roles")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).filter(|r| is_snowflake(r)).take(50).map(String::from).collect())
            .unwrap_or_default(),
        id,
    })
}

/// A profile's `mutual_guilds` (`[{id, nick}]`): the guild ids, at most 200.
pub fn mutual_guilds(v: &Value) -> Vec<String> {
    v.get("mutual_guilds")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|g| s(g, "id")).filter(|id| is_snowflake(id)).take(200).collect())
        .unwrap_or_default()
}

/// The messages that mention you (`GET users/@me/mentions`): a bare list.
pub fn mention_list(v: &Value, me: Option<&str>) -> Vec<SbMessage> {
    v.as_array().map(|a| a.iter().take(100).filter_map(|m| message_from(m, me)).collect()).unwrap_or_default()
}

/// READY's `read_state`: `{entries: [...]}` (or a bare list on older servers).
/// Each entry's `id` (or `channel_id`) is the channel.
pub fn read_states_from(v: Option<&Value>) -> Vec<crate::ipc::SbReadState> {
    let list = match v {
        Some(Value::Array(a)) => a,
        Some(o) => match o.get("entries").and_then(Value::as_array) {
            Some(a) => a,
            None => return vec![],
        },
        None => return vec![],
    };
    list.iter()
        .take(5000)
        .filter_map(|e| {
            let channel_id = s(e, "channel_id").or_else(|| s(e, "id")).filter(|c| is_snowflake(c))?;
            let last_read = s(e, "last_message_id").or_else(|| s(e, "last_acked_id")).filter(|m| is_snowflake(m));
            let mentions = e.get("mention_count").and_then(Value::as_u64).unwrap_or(0).min(9999) as u32;
            Some(crate::ipc::SbReadState { channel_id, last_read, mentions })
        })
        .collect()
}

fn reactions_from(v: &Value, me: Option<&str>) -> Vec<SbReaction> {
    let Some(a) = v.get("reactions").and_then(Value::as_array) else { return vec![] };
    a.iter()
        .take(20)
        .filter_map(|r| {
            let e = r.get("emoji")?;
            let name = s(e, "name").filter(|n| n.chars().count() <= 64)?;
            let mine = match r.get("me").and_then(Value::as_bool) {
                Some(b) => b,
                None => me.is_some_and(|me| {
                    r.get("user_ids").and_then(Value::as_array).is_some_and(|ids| ids.iter().any(|i| i.as_str() == Some(me)))
                }),
            };
            Some(SbReaction {
                emoji: name,
                emoji_id: s(e, "id").filter(|i| is_snowflake(i)),
                count: r.get("count").and_then(Value::as_u64).unwrap_or(1).min(u32::MAX as u64) as u32,
                me: mine,
            })
        })
        .filter(|r| r.count > 0)
        .collect()
}

fn poll_from(p: &Value, _me: Option<&str>) -> SbPoll {
    let results = p.get("results");
    let counts: Vec<&Value> = results
        .and_then(|r| r.get("answer_counts"))
        .and_then(Value::as_array)
        .map(|a| a.iter().collect())
        .unwrap_or_default();
    let answers = p
        .get("answers")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .take(10)
                .enumerate()
                .filter_map(|(i, x)| {
                    let text = x.get("poll_media").and_then(|m| m.get("text")).and_then(Value::as_str)?;
                    let id = s(x, "answer_id").filter(|i| is_snowflake(i)).unwrap_or_else(|| (i + 1).to_string());
                    let c = counts.iter().find(|c| s(c, "id").as_deref() == Some(id.as_str()));
                    Some(SbPollAnswer {
                        text: clip(text, 100),
                        count: c.and_then(|c| c.get("count")).and_then(Value::as_u64).unwrap_or(0).min(u32::MAX as u64) as u32,
                        me: c.and_then(|c| c.get("me_voted")).and_then(Value::as_bool).unwrap_or(false),
                        id,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    SbPoll {
        question: clip(p.get("question").and_then(|q| q.get("text")).and_then(Value::as_str).unwrap_or(""), 300),
        answers,
        multi: p.get("allow_multiselect").and_then(Value::as_bool).unwrap_or(false),
        expires: rfc3339_ms(p.get("expiry")),
        finalized: results.and_then(|r| r.get("is_finalized")).and_then(Value::as_bool).unwrap_or(false),
    }
}

pub fn clip(t: &str, max: usize) -> String {
    match t.char_indices().nth(max) {
        Some((i, _)) => format!("{}…", &t[..i]),
        None => t.to_string(),
    }
}

fn attachments_from(v: &Value) -> Vec<SbAttachment> {
    v.get("attachments")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|x| {
                    let dim = |k: &str| x.get(k).and_then(Value::as_u64).filter(|n| *n > 0 && *n <= 100_000).map(|n| n as u32);
                    Some(SbAttachment {
                        id: s(x, "id").unwrap_or_default(),
                        filename: clip(&s(x, "filename")?, 200),
                        size: x.get("size").and_then(Value::as_u64).unwrap_or(0),
                        url: s(x, "url").and_then(|u| safe_url(&u)).or_else(|| s(x, "proxy_url").and_then(|u| safe_url(&u))),
                        content_type: s(x, "content_type").filter(|c| c.len() <= 100 && c.is_ascii()),
                        width: dim("width"),
                        height: dim("height"),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn embeds_from(v: &Value) -> Vec<SbEmbed> {
    let Some(a) = v.get("embeds").and_then(Value::as_array) else { return vec![] };
    a.iter()
        .take(10)
        .filter_map(|e| {
            let text = |k: &str| e.get(k).and_then(Value::as_str).filter(|t| !t.trim().is_empty());
            let sub = |k: &str, f: &str| e.get(k).and_then(|x| x.get(f)).and_then(Value::as_str).filter(|t| !t.trim().is_empty());
            let pic = |k: &str| e.get(k).filter(|m| m.is_object());
            // The instance's own copy first, the site's as a spare. GIF services the other way
            // round: a resized copy may have lost its movement.
            let pic_urls = |m: &Value| {
                let (copy, own) = (s(m, "proxy_url").and_then(|u| safe_url(&u)), s(m, "url").and_then(|u| safe_url(&u)));
                let (first, spare) = if own.as_deref().is_some_and(is_gif_service) { (own, copy) } else { (copy, own) };
                match first {
                    Some(f) => (Some(f.clone()), spare.filter(|x| *x != f)),
                    None => (spare, None),
                }
            };
            let dim = |m: &Value, k: &str| m.get(k).and_then(Value::as_u64).map(|n| n.min(10_000) as u32).filter(|n| *n > 0);
            let kind = text("type").filter(|t| t.len() <= 16 && t.bytes().all(|b| b.is_ascii_lowercase())).map(str::to_string);
            let video = kind.as_deref() == Some("video") || pic("video").is_some() && kind.as_deref() != Some("gifv");
            let title = text("title").map(|t| clip(t, 256));
            let description = text("description").map(|t| clip(t, 4000));
            // The thumbnail is drawn large for pictures, videos and GIFs, and for a
            // preview with no text; beside the text otherwise (an article's).
            let thumb_big = matches!(kind.as_deref(), Some("image" | "gifv" | "video")) || video || title.is_none() && description.is_none();
            let big = pic("image").or_else(|| pic("thumbnail").filter(|_| thumb_big));
            let thumb = if big.is_none() || pic("image").is_some() && !thumb_big { pic("thumbnail").filter(|_| !thumb_big) } else { None };
            let (thumb, thumb_alt) = thumb.map_or((None, None), pic_urls);
            let (image, image_alt) = big.map_or((None, None), pic_urls);
            let embed = SbEmbed {
                color: e.get("color").and_then(Value::as_u64).map(|c| c.min(0xFF_FFFF) as u32),
                author: sub("author", "name").map(|t| clip(t, 256)),
                title,
                url: text("url").filter(|u| u.starts_with("https://") || u.starts_with("http://")).map(|t| clip(t, 500)),
                description,
                fields: e
                    .get("fields")
                    .and_then(Value::as_array)
                    .map(|f| {
                        f.iter()
                            .take(25)
                            .filter_map(|x| {
                                Some(SbEmbedField {
                                    name: clip(x.get("name").and_then(Value::as_str)?, 256),
                                    value: clip(x.get("value").and_then(Value::as_str).unwrap_or(""), 1024),
                                })
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
                footer: sub("footer", "text").map(|t| clip(t, 2048)),
                media: ["image", "video", "thumbnail"].iter().any(|k| e.get(*k).is_some_and(Value::is_object)),
                image,
                image_alt,
                width: big.and_then(|m| dim(m, "width")),
                height: big.and_then(|m| dim(m, "height")),
                provider: sub("provider", "name").map(|t| clip(t, 256)),
                thumb,
                thumb_alt,
                video,
                kind,
            };
            let empty = embed.author.is_none()
                && embed.title.is_none()
                && embed.description.is_none()
                && embed.fields.is_empty()
                && embed.footer.is_none()
                && embed.url.is_none()
                && embed.provider.is_none()
                && !embed.media;
            (!empty).then_some(embed)
        })
        .collect()
}

/// A request body that reads `path` from disk as it is sent: exactly `size` bytes, in 64 KiB
/// pieces. If the file turns out shorter, the body ends with an error, so the request fails
/// instead of sending something cut short.
pub async fn file_body(path: &std::path::Path, size: u64) -> std::io::Result<reqwest::Body> {
    Ok(reqwest::Body::wrap_stream(file_stream(path, size).await?))
}

async fn file_stream(
    path: &std::path::Path,
    size: u64,
) -> std::io::Result<impl futures::Stream<Item = std::io::Result<tokio_util::bytes::Bytes>> + Send + 'static> {
    use futures::StreamExt;
    use tokio::io::AsyncReadExt;
    let f = tokio::fs::File::open(path).await?;
    let reader = tokio_util::io::ReaderStream::with_capacity(f.take(size), 64 * 1024);
    let stream = futures::stream::unfold((reader, 0u64, false), move |(mut r, sent, done)| async move {
        if done {
            return None;
        }
        match r.next().await {
            Some(Ok(b)) => {
                let n = sent + b.len() as u64;
                Some((Ok(b), (r, n, false)))
            }
            Some(Err(e)) => Some((Err(e), (r, sent, true))),
            None if sent < size => Some((Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "file shrank")), (r, sent, true))),
            None => None,
        }
    });
    Ok(stream)
}

#[cfg(test)]
mod tests {
    async fn read_all(path: &std::path::Path, size: u64) -> Result<Vec<u8>, Vec<u8>> {
        use futures::StreamExt;
        let mut st = Box::pin(file_stream(path, size).await.unwrap());
        let mut out = Vec::new();
        while let Some(c) = st.next().await {
            match c {
                Ok(c) => out.extend_from_slice(&c),
                Err(_) => return Err(out),
            }
        }
        Ok(out)
    }

    #[tokio::test]
    async fn file_body_sends_the_file_and_fails_if_it_is_shorter() {
        let p = std::env::temp_dir().join(format!("arkta-body-{}", std::process::id()));
        std::fs::write(&p, b"hello").unwrap();
        assert_eq!(read_all(&p, 5).await, Ok(b"hello".to_vec()));
        assert_eq!(read_all(&p, 3).await, Ok(b"hel".to_vec()));
        assert!(read_all(&p, 9).await.is_err());
        let _ = std::fs::remove_file(&p);
    }


    use super::*;

    #[test]
    fn the_api_host_of_an_instance() {
        let api = |s: &str| parse_instance(s).unwrap().api_host().map(|o| (o.base.to_string(), o.key));
        assert_eq!(api("harmony.melodychat.org"), Some(("https://api.harmony.melodychat.org/".into(), "api.harmony.melodychat.org".into())));
        assert_eq!(api("chat.example:8443"), Some(("https://api.chat.example:8443/".into(), "api.chat.example:8443".into())));
        for s in ["api.chat.example", "localhost:3001", "127.0.0.1:3001", "192.168.1.4", "[::1]:80"] {
            assert_eq!(api(s), None, "{s}");
        }
    }

    /// Asks the real Harmony where its API is. Signs in to nothing.
    #[tokio::test]
    #[ignore = "uses the network"]
    async fn finds_harmony() {
        let ep = discover(&http_client().unwrap(), &parse_instance("harmony.melodychat.org").unwrap()).await.unwrap();
        assert_eq!((ep.api.as_str(), ep.gateway.host_str()), ("https://api.harmony.melodychat.org/api/v9/", Some("gateway.harmony.melodychat.org")));
        let e = discover(&http_client().unwrap(), &parse_instance("example.com").unwrap()).await.unwrap_err();
        assert!(e.message.starts_with("example.com"), "{}", e.message);
    }

    #[test]
    fn notification_settings_from_ready_and_rest() {
        let now = 1_800_000_000_000;
        // READY: a list of overrides; REST: a map by channel id.
        let ready = json!({"entries": [
            {"guild_id": "7", "muted": true, "mute_config": null, "message_notifications": 0, "suppress_everyone": true, "hide_muted_channels": true,
             "channel_overrides": [
                {"channel_id": "10", "muted": true, "mute_config": {"end_time": 1, "selected_time_window": 900}, "message_notifications": 3},
                {"channel_id": "bad", "muted": true}
             ]},
            {"muted": true}
        ]});
        let l = notify_list(Some(&ready));
        assert_eq!(l.len(), 1, "an entry without its guild is skipped");
        assert!(l[0].muted && l[0].until.is_none() && l[0].level == 0 && l[0].suppress_everyone && l[0].hide_muted && !l[0].suppress_roles);
        assert_eq!(l[0].channels.len(), 1);
        assert!(!l[0].channels[0].muted, "a mute that ran out is over");
        let rest = json!({"message_notifications": 9, "muted": false, "channel_overrides": {
            "10": {"channel_id": "10", "muted": true, "mute_config": {"end_time": now + 5000, "selected_time_window": 5}, "message_notifications": 2},
            "11": {"channel_id": "11", "muted": true, "mute_config": {"end_time": NO_END_MS, "selected_time_window": -1}, "message_notifications": 1}
        }});
        let n = notify_from(&rest, Some("7"), now).unwrap();
        assert_eq!(n.level, 1, "an unknown level is the default");
        let by = |id: &str| n.channels.iter().find(|c| c.id == id).unwrap();
        assert_eq!((by("10").muted, by("10").until, by("10").level), (true, Some(now + 5000), 2));
        assert_eq!((by("11").muted, by("11").until), (true, None));
        // Other clients store the end as text.
        let t = json!({"muted": true, "mute_config": {"end_time": "2027-01-16T00:00:00.000Z"}});
        assert_eq!(notify_from(&t, Some("7"), now).unwrap().until, Some(1_800_057_600_000));
        assert!(notify_from(&json!({}), None, now).is_none());
    }

    #[test]
    fn device_list_hides_session_ids() {
        let h = "a".repeat(64);
        let v = json!({"user_sessions": [
            {"id_hash": "b".repeat(64), "approx_last_used_time": "2026-12-20T10:00:00.000Z", "client_info": {"os": "linux", "platform": "Firefox 1", "location": "undefined, undefined"}},
            {"id_hash": h, "id": "SECRET", "approx_last_used_time": "1970-01-01T00:00:00.000Z", "client_info": {"platform": "undefined"}},
            {"id_hash": "short"}
        ]});
        let l = sessions_from(&v, Some(&h));
        assert_eq!(l.len(), 2);
        assert!(l[0].current && l[0].last_used.is_none() && l[0].client == "Arkta", "this device first");
        for (raw, want) in [
            ("🇨🇦 H3B 2Y5 Montréal, Quebec, Canada", Some("Montréal, Canada")),
            ("🇨🇦 null null, null, Canada", Some("Canada")),
            ("🇺🇸 10001 New York, New York, United States", Some("New York, United States")),
            ("undefined undefined undefined, undefined, undefined", None),
            ("", None),
        ] {
            assert_eq!(place(raw).as_deref(), want, "{raw}");
        }
        assert_eq!((l[1].client.as_str(), l[1].location.as_deref(), l[1].os.as_deref()), ("Firefox 1", None, Some("linux")));
        assert!(!serde_json::to_string(&l).unwrap().contains("SECRET"));
    }

    #[test]
    fn invites_gifs_and_dates() {
        let v = json!([
            {"code": "AbC", "channel": {"id": "10"}, "inviter": {"id": "2", "username": "ana"}, "expires_at": "Wed Dec 23 2026 10:00:00 GMT+0000 (Coordinated Universal Time)"},
            {"code": "xyz", "expires_at": null},
            {"code": "../no"}
        ]);
        let l = invites_from(&v);
        assert_eq!(l.len(), 2);
        assert_eq!((l[0].expires, l[0].channel_id.as_deref()), (Some(1_798_020_000_000), Some("10")));
        assert_eq!(l[1].expires, None);
        let g = gifs_from(&json!([
            {"id": "5", "title": "hi", "url": "https://klipy.com/gifs/hi", "src": "https://static.klipy.com/a.mp4", "gif_src": "https://static.klipy.com/a.gif", "width": 0, "height": 100},
            {"id": "6", "url": "javascript:x", "gif_src": "https://static.klipy.com/a.gif"}
        ]));
        assert_eq!(g.len(), 1);
        assert_eq!((g[0].src.as_str(), g[0].width), ("https://static.klipy.com/a.gif", 1));
        // Ids made for searching by date land on that date.
        assert_eq!(snowflake_ms(&snowflake_at(1_798_020_000_000)), 1_798_020_000_000);
        assert_eq!(snowflake_at(5), "0");
    }

    #[test]
    fn other_sites_only_on_public_addresses() {
        assert!(open_media_url("https://i.ytimg.com/vi/abc/hqdefault.jpg"));
        assert!(open_media_url("https://93.184.215.14/a.png"));
        for bad in [
            "http://i.ytimg.com/a.jpg",
            "https://i.ytimg.com:8443/a.jpg",
            "https://192.168.1.1/a.png",
            "https://10.0.0.8/a.png",
            "https://127.0.0.1/a.png",
            "https://169.254.169.254/latest",
            "https://100.100.1.1/a.png",
            "https://[::1]/a.png",
            "https://[fd00::1]/a.png",
            "https://[::ffff:192.168.0.1]/a.png",
            "https://router/a.png",
            "https://printer.local/a.png",
            "https://u:p@example.com/a.png",
        ] {
            assert!(!open_media_url(bad), "{bad}");
        }
        assert!(is_public_ip("2606:4700::1".parse().unwrap()));
        assert!(!is_public_ip("fe80::1".parse().unwrap()));
    }

    #[test]
    fn link_previews_place_their_pictures() {
        let one = |e: Value| embeds_from(&json!({"embeds": [e]})).remove(0);
        // An article: the thumbnail sits beside the text.
        let e = one(json!({"type": "article", "title": "News", "description": "d", "url": "https://n.example/a",
            "provider": {"name": "News Co"}, "thumbnail": {"url": "https://n.example/t.jpg", "width": 400, "height": 300}}));
        assert_eq!((e.image, e.thumb.as_deref(), e.provider.as_deref(), e.video), (None, Some("https://n.example/t.jpg"), Some("News Co"), false));
        // A video: the still is drawn large, and it's marked as a video.
        let e = one(json!({"type": "video", "title": "Clip", "url": "https://www.youtube.com/watch?v=x", "provider": {"name": "YouTube"},
            "thumbnail": {"url": "https://i.ytimg.com/vi/x/hq.jpg", "width": 480, "height": 360}, "video": {"url": "https://www.youtube.com/embed/x"}}));
        assert_eq!((e.image.as_deref(), e.thumb, e.video, e.width), (Some("https://i.ytimg.com/vi/x/hq.jpg"), None, true, Some(480)));
        // A picture link: large.
        let e = one(json!({"type": "image", "url": "https://p.example/a.png", "thumbnail": {"url": "https://p.example/a.png"}}));
        assert_eq!((e.image.as_deref(), e.kind.as_deref()), (Some("https://p.example/a.png"), Some("image")));
        // Both: the image large, the thumbnail beside the text.
        let e = one(json!({"type": "rich", "title": "T", "image": {"url": "https://p.example/big.png"}, "thumbnail": {"url": "https://p.example/small.png"}}));
        assert_eq!((e.image.as_deref(), e.thumb.as_deref()), (Some("https://p.example/big.png"), Some("https://p.example/small.png")));
        // A provider alone is still worth showing; an odd type is dropped.
        let e = one(json!({"type": "Weird<Type>", "provider": {"name": "reddit"}}));
        assert_eq!((e.kind, e.provider.as_deref()), (None, Some("reddit")));
    }

    #[test]
    fn mutual_guilds_and_mentions_parse() {
        let v = json!({"mutual_guilds": [{"id": "10", "nick": null}, {"id": "x"}, {"nick": "a"}]});
        assert_eq!(mutual_guilds(&v), vec!["10".to_string()]);
        assert!(mutual_guilds(&json!({})).is_empty());
        let list = json!([{"id": "5", "channel_id": "7", "author": {"id": "1", "username": "a"}, "content": "<@2> hi", "timestamp": "2026-01-01T00:00:00Z"}, {"bad": true}]);
        let m = mention_list(&list, Some("2"));
        assert_eq!((m.len(), m[0].channel_id.as_str()), (1, "7"));
        assert!(mention_list(&json!({"message": "x"}), None).is_empty());
    }

    #[test]
    fn bots_and_webhooks_are_marked() {
        let bot = |v: Value| user_from(&v).unwrap().bot;
        assert!(bot(json!({"id": "1", "username": "ci", "bot": true})));
        assert!(bot(json!({"id": "1", "username": "ci", "public_flags": 1 << 16})));
        assert!(!bot(json!({"id": "1", "username": "ana", "bot": false, "public_flags": 64})));
        let msg = |hook: Value| json!({"id": "5", "channel_id": "7", "author": {"id": "1", "username": "a"}, "content": "x", "webhook_id": hook});
        assert!(message_from(&msg(json!("9")), None).unwrap().author.bot);
        let plain = message_from(&msg(Value::Null), None).unwrap().author;
        assert!(!plain.bot);
        assert!(serde_json::to_value(&plain).unwrap().get("bot").is_none());
    }

    #[test]
    fn channel_icon_is_a_hash() {
        let c = channel_from(&json!({"id": "8", "type": 0, "icon": "abc123"}), Some("1")).unwrap();
        assert_eq!(c.icon.as_deref(), Some("abc123"));
        for (icon, ok) in [("a_9f-1.png", true), ("https://x/y.png", false), ("../../users", false), (".hidden", false), ("a..b", false)] {
            let c = channel_from(&json!({"id": "8", "type": 0, "icon": icon}), Some("1")).unwrap();
            assert_eq!(c.icon.is_some(), ok, "{icon}");
        }
    }

    #[test]
    fn read_states_take_entries_or_a_bare_list() {
        let v = json!({"entries": [
            {"id": "10", "last_message_id": "900", "mention_count": 2},
            {"channel_id": "11", "last_message_id": null},
            {"id": "bad", "last_message_id": "1"}
        ], "partial": false});
        let r = read_states_from(Some(&v));
        assert_eq!(r.len(), 2);
        assert_eq!((r[0].channel_id.as_str(), r[0].last_read.as_deref(), r[0].mentions), ("10", Some("900"), 2));
        assert_eq!((r[1].channel_id.as_str(), r[1].last_read.as_deref()), ("11", None));
        assert_eq!(read_states_from(Some(&json!([{"id": "12", "last_message_id": "5"}]))).len(), 1);
        assert!(read_states_from(None).is_empty());
    }

    #[test]
    fn message_keeps_which_pings_the_server_allowed() {
        let v = json!({
            "id": "5", "channel_id": "10", "content": "@everyone <@&70>", "timestamp": "2026-01-02T03:04:05.000Z",
            "author": {"id": "2", "username": "ana"},
            "mention_everyone": false, "mention_roles": ["70", "not-an-id"]
        });
        let m = message_from(&v, Some("1")).unwrap();
        assert!(!m.mention_everyone);
        assert_eq!(m.mention_roles, vec!["70".to_string()]);
    }

    #[test]
    fn invite_codes_and_segments() {
        assert_eq!(invite_code("AbC-1").as_deref(), Some("AbC-1"));
        assert_eq!(invite_code(" https://spacebar.chat/invite/AbC-1/?x=1 ").as_deref(), Some("AbC-1"));
        assert_eq!(invite_code("../x"), None);
        assert_eq!(invite_code("a b"), None);
        assert_eq!(invite_code(""), None);
        assert_eq!(pct_segment("👍"), "%F0%9F%91%8D");
        assert_eq!(pct_segment("blob:123"), "blob%3A123");
        assert_eq!(pct_segment("../"), "..%2F");
        assert_eq!(safe_url("https://cdn.example/a.png").as_deref(), Some("https://cdn.example/a.png"));
        assert_eq!(safe_url("http://cdn.example/a.png"), None);
        assert!(safe_url("http://localhost:3001/a.png").is_some());
        assert_eq!(safe_url("javascript:alert(1)"), None);
        assert_eq!(safe_url("https://u:p@cdn.example/a.png"), None);
    }

    #[test]
    fn reactions_threads_polls_and_relationships() {
        let v = json!({
            "id": "5", "channel_id": "1", "author": {"id": "2", "username": "a", "discriminator": "0000"}, "content": "", "flags": 32,
            "reactions": [
                {"count": 2, "emoji": {"id": null, "name": "👍"}, "user_ids": ["1", "2"]},
                {"count": 1, "emoji": {"id": "9", "name": "blob"}, "me": false, "user_ids": ["1"]},
                {"count": 1, "emoji": {"id": null, "name": null}}
            ],
            "thread": {"id": "5", "name": "Talk", "type": 11},
            "poll": {"question": {"text": "Lunch?"}, "allow_multiselect": true, "expiry": "2026-12-20T00:00:00.000Z",
                "answers": [{"answer_id": 1, "poll_media": {"text": "Pizza"}}, {"answer_id": 2, "poll_media": {"text": "Soup"}}],
                "results": {"is_finalized": false, "answer_counts": [{"id": 2, "count": 3, "me_voted": true}]}},
            "attachments": [{"id": "7", "filename": "a.png", "size": 10, "width": 4, "height": 3, "content_type": "image/png",
                "url": "https://cdn.example/attachments/1/5/a.png"}],
            "embeds": [{"title": "T", "thumbnail": {"url": "https://other.example/t.png", "proxy_url": "https://cdn.example/proxy/t.png"}}]
        });
        let m = message_from(&v, Some("1")).unwrap();
        // The instance's copy first, except at GIF services (a copy may have stopped moving).
        assert_eq!((m.embeds[0].thumb.as_deref(), m.embeds[0].thumb_alt.as_deref()), (Some("https://cdn.example/proxy/t.png"), Some("https://other.example/t.png")));
        let g = json!([{"type": "image", "url": "https://klipy.com/gifs/a", "thumbnail": {"url": "https://static.klipy.com/a.gif", "proxy_url": "https://cdn.example/proxy/a.gif"}}]);
        let e = &embeds_from(&json!({ "embeds": g }))[0];
        assert_eq!((e.image.as_deref(), e.image_alt.as_deref()), (Some("https://static.klipy.com/a.gif"), Some("https://cdn.example/proxy/a.gif")));
        assert_eq!(m.author.discriminator, None, "0000 means no discriminator");
        assert_eq!(m.reactions.len(), 2);
        assert!(m.reactions[0].me && m.reactions[0].count == 2);
        assert!(!m.reactions[1].me, "an explicit `me` wins");
        assert_eq!(m.reactions[1].emoji_id.as_deref(), Some("9"));
        assert_eq!(m.thread, Some(SbThreadRef { id: "5".into(), name: "Talk".into() }));
        assert_eq!(m.flags, 32);
        let p = m.poll.unwrap();
        assert!(p.multi && !p.finalized && p.expires.is_some());
        assert_eq!(p.answers.iter().map(|a| (a.id.as_str(), a.count, a.me)).collect::<Vec<_>>(), [("1", 0, false), ("2", 3, true)]);
        let a = &m.attachments[0];
        assert_eq!((a.id.as_str(), a.width, a.content_type.as_deref()), ("7", Some(4), Some("image/png")));
        assert_eq!(m.embeds[0].thumb.as_deref(), Some("https://cdn.example/proxy/t.png"), "beside the title");
        let r = relationship_from(&json!({"id": "3", "type": 2, "user": {"id": "3", "username": "x", "discriminator": "0420"}})).unwrap();
        assert_eq!((r.kind, r.user.unwrap().discriminator.as_deref()), (2, Some("0420")));
        assert!(relationship_from(&json!({"id": "3", "type": 5})).is_none());
        let partial = relationship_from(&json!({"id": "3", "type": 1, "nickname": "pal"})).unwrap();
        assert!(partial.user.is_none());
        let g = guild_from(&json!({"id": "7", "name": "G", "channels": [{"id": "10", "type": 0}],
            "threads": [{"id": "11", "type": 11, "parent_id": "10", "name": "t"}]})).unwrap();
        assert_eq!(g.channels.unwrap().iter().map(|c| (c.id.as_str(), c.kind)).collect::<Vec<_>>(), [("10", 0), ("11", 11)]);
    }

    #[test]
    fn search_hits_unwrap_groups_and_bare_messages() {
        let author = json!({"id": "3", "username": "bo"});
        let v = json!({"total_results": 42, "messages": [
            [{"id": "10", "channel_id": "7", "author": author, "content": "context"}, {"id": "11", "channel_id": "7", "author": author, "content": "lunch", "hit": true}],
            [{"id": "12", "channel_id": "7", "author": author, "content": "lunch again"}],
            {"id": "13", "channel_id": "8", "author": author, "content": "bare"},
            "junk"
        ]});
        let (total, m) = search_hits(&v, None);
        assert_eq!(total, 42);
        assert_eq!(m.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["11", "12", "13"]);
        assert_eq!(search_hits(&json!({}), None), (0, vec![]));
    }

    #[test]
    fn guild_emoji_and_archived_threads() {
        let g = json!({"id": "1", "name": "G", "emojis": [
            {"id": "50", "name": "party_cat", "animated": true},
            {"id": "51", "name": "ok"},
            {"id": "x", "name": "bad_id"},
            {"id": "52", "name": "has space"},
            {"id": "53", "name": ""}
        ]});
        let e = guild_from(&g).unwrap().emojis.unwrap();
        assert_eq!(e.len(), 2);
        assert_eq!((e[0].name.as_str(), e[0].animated), ("party_cat", true));
        assert!(!e[1].animated);
        assert_eq!(guild_from(&json!({"id": "1", "name": "G"})).unwrap().emojis, None, "no list: keep the old one");
        let t = channel_from(&json!({"id": "9", "type": 11, "thread_metadata": {"archived": true}}), Some("1")).unwrap();
        assert!(t.archived);
        assert!(!channel_from(&json!({"id": "9", "type": 11}), Some("1")).unwrap().archived);
        assert!(is_bits("1024") && !is_bits("") && !is_bits("-1") && !is_bits(&"9".repeat(41)));
    }

    #[test]
    fn gif_and_proxy_hosts() {
        let ep = Endpoints {
            api: Url::parse("https://api.rory.server.spacebar.chat/api/v9/").unwrap(),
            cdn: Url::parse("https://cdn.rory.server.spacebar.chat/").unwrap(),
            gateway: Url::parse("wss://gateway.rory.server.spacebar.chat/").unwrap(),
        };
        let r = Rest::new(http_client().unwrap(), ep, "spacebar.chat".into());
        // The instance's own image proxy, on a subdomain of the address you signed in with.
        assert!(r.media_allowed("https://imagor.rory.server.spacebar.chat/abc/498x280/media.tenor.com/x.gif"));
        assert!(r.media_allowed("https://media1.tenor.com/m/abc/cat.gif"));
        assert!(r.media_allowed("https://media4.giphy.com/media/abc/giphy.gif"));
        assert!(r.media_allowed("https://static.klipy.com/x.gif"));
        assert!(!r.media_trusted("https://nottenor.com/x.gif"));
        assert!(!r.media_trusted("https://tenor.com.evil.example/x.gif"));
        assert!(!r.media_trusted("https://evilspacebar.chat/x.png"));
        assert!(!r.media_trusted("http://media.tenor.com/x.gif"), "never plain http");
    }

    #[test]
    fn media_hosts() {
        let ep = Endpoints {
            api: Url::parse("https://api.chat.example/api/v9/").unwrap(),
            cdn: Url::parse("https://cdn.chat.example/").unwrap(),
            gateway: Url::parse("wss://gw.chat.example/").unwrap(),
        };
        let r = Rest::new(http_client().unwrap(), ep, "chat.example".into());
        assert!(r.media_allowed("https://cdn.chat.example/attachments/1/2/a.png"));
        assert!(r.media_allowed("https://chat.example/x.png"));
        assert!(!r.media_trusted("https://tracker.example/pixel.png"));
        assert!(!r.media_trusted("http://cdn.chat.example/a.png"), "no plain http off this machine");
        assert!(!r.media_trusted("https://cdn.chat.example.evil.example/a.png"));
    }

    #[test]
    fn instance_addresses() {
        let o = parse_instance("Spacebar.Chat").unwrap();
        assert_eq!(o.base.as_str(), "https://spacebar.chat/");
        assert_eq!(o.key, "spacebar.chat");
        let o = parse_instance("localhost:3001").unwrap();
        assert_eq!(o.base.as_str(), "http://localhost:3001/");
        assert_eq!(o.key, "localhost:3001");
        let o = parse_instance("https://chat.example.org/some/path").unwrap();
        assert_eq!(o.base.as_str(), "https://chat.example.org/");
        assert!(parse_instance("http://chat.example.org").is_err(), "plain http to a remote host");
        assert!(parse_instance("https://user:pw@example.org").is_err());
        assert!(parse_instance("").is_err());
        assert!(parse_instance("ftp://example.org").is_err());
    }

    #[test]
    fn discovery_documents() {
        let v = json!({
            "api": {"baseUrl": "https://api.example.org", "apiVersions": {"default": "9", "active": ["9"]}},
            "cdn": {"baseUrl": "https://cdn.example.org"},
            "gateway": {"baseUrl": "wss://gw.example.org"}
        });
        let e = endpoints_from_client(&v).unwrap();
        assert_eq!(e.api.as_str(), "https://api.example.org/api/v9/");
        assert_eq!(e.cdn.as_str(), "https://cdn.example.org/");
        assert_eq!(e.gateway.as_str(), "wss://gw.example.org/");

        let v = json!({"apiEndpoint": "https://x.org/api/v9", "cdn": "https://x.org", "gateway": "wss://x.org", "defaultApiVersion": "9"});
        assert_eq!(endpoints_from_domains(&v).unwrap().api.as_str(), "https://x.org/api/v9/");

        // A remote instance can't downgrade Arkta to plain ws.
        let v = json!({"apiEndpoint": "https://x.org/api", "cdn": "https://x.org", "gateway": "ws://x.org"});
        assert_eq!(endpoints_from_domains(&v).unwrap_err().code, "sb_tls");
        // ...but a local test server can.
        let v = json!({"apiEndpoint": "http://localhost:3001/api", "cdn": "http://localhost:3001", "gateway": "ws://localhost:3001"});
        assert!(endpoints_from_domains(&v).is_ok());
    }

    #[test]
    fn login_answers() {
        let ok = login_result(StatusCode::OK, &json!({"token": "t", "user_id": "1"}), "h").unwrap();
        assert!(matches!(ok, LoginResult::Token(t) if t == "t"));
        let mfa = login_result(StatusCode::OK, &json!({"mfa": true, "ticket": "abc", "token": null}), "h").unwrap();
        assert!(matches!(mfa, LoginResult::Mfa { ticket } if ticket == "abc"));
        let e = login_result(StatusCode::OK, &json!({"mfa": true, "ticket": "abc", "webauthn": "{}"}), "h").err().unwrap();
        assert_eq!(e.code, "sb_auth");
        let e = login_result(StatusCode::BAD_REQUEST, &json!({"captcha_key": ["captcha-required"], "captcha_sitekey": "x"}), "h").err().unwrap();
        assert_eq!(e.code, "sb_captcha");
        let bad = json!({"code": 50035, "message": "Invalid Form Body", "errors": {"login": {"_errors": [{"code": "INVALID_LOGIN", "message": "auth:login.INVALID_LOGIN"}]}}});
        let e = login_result(StatusCode::BAD_REQUEST, &bad, "h").err().unwrap();
        assert_eq!((e.code, e.message.as_str()), ("sb_auth", "The email, phone number or password is wrong."));
        let e = login_result(StatusCode::BAD_REQUEST, &json!({"message": "This account is scheduled for deletion.", "code": 20011}), "h").err().unwrap();
        assert_eq!(e.message, "This account is scheduled for deletion.");
    }

    #[test]
    fn messages_and_guilds() {
        let m = json!({
            "id": "1234567890123456789", "channel_id": "42", "guild_id": "7",
            "author": {"id": "9", "username": "ana", "global_name": "Ana", "avatar": "abc123"},
            "content": "hi", "timestamp": "2026-12-16T10:00:00.000Z", "edited_timestamp": null,
            "attachments": [{"filename": "a.png", "size": 10}]
        });
        let msg = message_from(&m, Some("9")).unwrap();
        assert!(msg.own && !msg.edited);
        assert_eq!(msg.timestamp, 1_797_415_200_000);
        assert_eq!(msg.author.display_name.as_deref(), Some("Ana"));
        assert_eq!(msg.attachments.len(), 1);
        assert!(!message_from(&m, Some("8")).unwrap().own);

        let g = json!({"id": "7", "name": "Club", "icon": null, "channels": [
            {"id": "2", "type": 0, "name": "general", "position": 1},
            {"id": "1", "type": 4, "name": "Text", "position": 0}
        ]});
        let g = guild_from(&g).unwrap();
        let ch = g.channels.unwrap();
        assert_eq!(ch[0].id, "1");
        assert_eq!(ch[1].guild_id.as_deref(), Some("7"));
        assert!(guild_from(&json!({"id": "8", "unavailable": true})).is_none());

        let dm = json!({"id": "5", "type": 1, "recipients": [{"id": "3", "username": "bo"}]});
        assert_eq!(channel_from(&dm, None).unwrap().recipients[0].username, "bo");
    }

    #[test]
    fn messages_without_plain_text() {
        let author = json!({"id": "2", "username": "bot"});
        // Embed only (bots and bridges).
        let m = message_from(&json!({"id": "1", "channel_id": "5", "author": author, "content": "",
            "embeds": [{"title": "Release 1.2", "description": "Notes", "color": 255, "fields": [{"name": "Size", "value": "3 MB"}],
                        "footer": {"text": "ci"}, "image": {"url": "https://x/y.png"}}, {}]}), None).unwrap();
        assert_eq!(m.embeds.len(), 1, "empty embeds dropped");
        assert_eq!((m.embeds[0].title.as_deref(), m.embeds[0].color, m.embeds[0].media), (Some("Release 1.2"), Some(255), true));
        assert_eq!(m.embeds[0].fields[0].value, "3 MB");
        // Forwarded: content lives in the snapshot.
        let m = message_from(&json!({"id": "2", "channel_id": "5", "author": author, "content": "",
            "message_reference": {"message_id": "9", "type": 1},
            "message_snapshots": [{"message": {"content": "original words", "attachments": [{"filename": "a.txt", "size": 3}]}}]}), None).unwrap();
        assert!(m.forwarded && m.reply.is_none());
        assert_eq!((m.content.as_str(), m.attachments.len()), ("original words", 1));
        // Reply, sticker, poll, member join.
        let m = message_from(&json!({"id": "3", "channel_id": "5", "author": author, "content": "yes", "type": 19,
            "message_reference": {"message_id": "1"}, "referenced_message": {"id": "1", "author": {"id": "4", "username": "ana"}, "content": "coffee?"},
            "sticker_items": [{"id": "6", "name": "wave"}], "mentions": [{"id": "4", "username": "ana"}]}), None).unwrap();
        let r = m.reply.unwrap();
        assert_eq!((r.author.unwrap().username.as_str(), r.content.as_str(), m.kind), ("ana", "coffee?", 19));
        assert_eq!((m.stickers[0].name.as_str(), m.stickers[0].id.as_str(), m.mentions[0].id.as_str()), ("wave", "6", "4"));
        let m = message_from(&json!({"id": "4", "channel_id": "5", "author": author, "content": "",
            "poll": {"question": {"text": "Lunch?"}, "answers": [{"poll_media": {"text": "Pizza"}}, {"poll_media": {"text": "Soup"}}]}}), None).unwrap();
        assert_eq!(m.poll.unwrap().answers.iter().map(|a| a.text.as_str()).collect::<Vec<_>>(), ["Pizza", "Soup"]);
        let m = message_from(&json!({"id": "5", "channel_id": "5", "author": author, "content": "", "type": 7}), None).unwrap();
        assert_eq!(m.kind, 7);
        // Deleted original of a reply.
        let m = message_from(&json!({"id": "6", "channel_id": "5", "author": author, "content": "hm",
            "message_reference": {"message_id": "1"}, "referenced_message": null}), None).unwrap();
        assert!(m.reply.unwrap().author.is_none());
    }

    #[test]
    fn members_and_roles() {
        let m = member_from(&json!({"guild_id": "7", "user": {"id": "2", "username": "ana"},
            "roles": [{"id": "7"}, {"id": "70"}, "71", "bad"], "communication_disabled_until": "2000-01-01T00:00:00Z"}), None).unwrap();
        assert_eq!(m.roles, ["70", "71"], "@everyone and junk dropped");
        assert!(m.timed_out_until.is_none(), "past timeouts ignored");
        assert!(member_from(&json!({"user": {"id": "2"}}), None).is_none(), "needs a guild");
        let r = role_from(&json!({"id": "70", "name": "Mods", "color": 999999999, "permissions": 8})).unwrap();
        assert_eq!((r.color, r.permissions.as_str()), (0xFF_FFFF, "8"));
        // Gradients. A plain colour goes by `color`, as older clients change only that one.
        let look = |v: Value| role_from(&v).map(|r| (r.color, r.blend)).unwrap();
        assert_eq!(look(json!({"id": "70", "color": 5, "colors": {"primary_color": 1, "secondary_color": 2, "tertiary_color": null}})), (1, vec![2]));
        assert_eq!(look(json!({"id": "70", "color": 0, "colors": {"primary_color": 1, "secondary_color": 2, "tertiary_color": 3}})), (1, vec![2, 3]));
        assert_eq!(look(json!({"id": "70", "color": 5, "colors": {"primary_color": 1}})), (5, vec![]));
        assert_eq!(look(json!({"id": "70", "color": 0, "colors": {"primary_color": 9, "secondary_color": 0}})), (9, vec![]));
        assert_eq!(look(json!({"id": "70", "color": 0, "colors": {"primary_color": 0, "secondary_color": 2}})), (0, vec![]));
        let b = badges_from(&json!({"badges": [{"id": "early", "description": "Early member", "icon": "abc123", "link": "https://x"},
            {"id": "away", "description": "", "icon": "https://else.where/x.png"}, {"description": "no id"}]}));
        assert_eq!(b.iter().map(|b| (b.id.as_str(), b.description.as_str(), b.icon.as_deref())).collect::<Vec<_>>(), [("early", "Early member", Some("abc123")), ("away", "away", None)]);
        assert_eq!(role_counts_from(&json!({"7": 40, "70": 3, "x": 1, "71": "2"})).into_iter().collect::<Vec<_>>(), [("7".to_string(), 40), ("70".to_string(), 3)]);
        let c = channel_from(&json!({"id": "1", "type": 0, "permission_overwrites": [
            {"id": "70", "type": "role", "allow": "1024", "deny": "0"}, {"id": "x", "type": 0, "allow": "0", "deny": "0"}]}), Some("7")).unwrap();
        assert_eq!(c.overwrites.len(), 1);
        assert_eq!((c.overwrites[0].kind, c.overwrites[0].allow.as_str()), (0, "1024"));
    }

    #[test]
    fn rejects_odd_ids_and_hashes() {
        assert!(is_snowflake("1234"));
        assert!(!is_snowflake("12/../34"));
        assert!(!is_hash("../x"));
        let u = user_from(&json!({"id": "1", "username": "x", "avatar": "../../etc"})).unwrap();
        assert_eq!(u.avatar, None);
    }
}
