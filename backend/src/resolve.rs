// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Finding a reachable XMPP server for an account.
//!
//! tokio-xmpp's built-in resolver tries SRV targets in arbitrary order and
//! gives no single TCP connect a timeout, so one unreachable host (e.g. a
//! black-holed IPv6 address) can stall sign-in until the overall timeout.
//! Here we:
//!   * look up `_xmpp-client._tcp.<domain>` with a short DNS timeout and sort
//!     the targets by priority, then weight (RFC 2782), falling back to
//!     `<domain>:5222` when there are none;
//!   * resolve each host with the operating system's resolver (so VPN and
//!     per-domain DNS settings apply);
//!   * race connects to all of a host's addresses with a per-host timeout.
//!
//! The winning address is handed to tokio-xmpp as a fixed address. TLS is
//! still verified against the account's domain, exactly as before.

use std::net::SocketAddr;
use std::time::Duration;

use futures::FutureExt;
use futures::future::select_ok;
use hickory_resolver::TokioResolver;
use hickory_resolver::proto::rr::RData;
use tokio::net::TcpStream;

const SRV_TIMEOUT: Duration = Duration::from_secs(4);
const HOST_LOOKUP_TIMEOUT: Duration = Duration::from_secs(5);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(6);

/// A host to try, in order.
#[derive(Debug, Clone, PartialEq)]
pub struct Target {
    pub host: String,
    pub port: u16,
}

/// Order SRV answers: lowest priority first, then highest weight. A single
/// "." target means the domain explicitly offers no XMPP service.
pub fn order_srv(mut records: Vec<(u16, u16, String, u16)>) -> Result<Vec<Target>, &'static str> {
    if records.len() == 1 && records[0].2.trim_end_matches('.').is_empty() {
        return Err("This domain says it offers no XMPP service (SRV target \".\").");
    }
    records.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.cmp(&a.1)));
    Ok(records
        .into_iter()
        .map(|(_, _, host, port)| Target {
            host: host.trim_end_matches('.').to_string(),
            port,
        })
        .filter(|t| !t.host.is_empty())
        .collect())
}

/// Where to connect: the SRV targets for `domain`, or `domain:5222`.
pub async fn targets(
    domain: &str,
    progress: &(dyn Fn(String) + Send + Sync),
) -> Result<Vec<Target>, String> {
    progress(format!("looking up _xmpp-client._tcp.{domain}"));
    let lookup = async {
        let (_cfg, mut opts) = hickory_resolver::system_conf::read_system_conf().ok()?;
        opts.timeout = Duration::from_secs(2);
        opts.attempts = 1;
        let resolver = TokioResolver::builder_tokio()
            .ok()?
            .with_options(opts)
            .build()
            .ok()?;
        let lookup = resolver
            .srv_lookup(format!("_xmpp-client._tcp.{domain}."))
            .await
            .ok()?;
        let recs: Vec<_> = lookup
            .answers()
            .iter()
            .filter_map(|r| match &r.data {
                RData::SRV(s) => Some((s.priority, s.weight, s.target.to_ascii(), s.port)),
                _ => None,
            })
            .collect();
        Some(recs)
    };
    let found = tokio::time::timeout(SRV_TIMEOUT, lookup)
        .await
        .ok()
        .flatten()
        .unwrap_or_default();
    if found.is_empty() {
        progress(format!("no SRV record; trying {domain}:5222"));
        return Ok(vec![Target {
            host: domain.to_string(),
            port: 5222,
        }]);
    }
    let list = order_srv(found).map_err(str::to_string)?;
    let names: Vec<String> = list
        .iter()
        .map(|t| format!("{}:{}", t.host, t.port))
        .collect();
    progress(format!("servers: {}", names.join(", ")));
    Ok(list)
}

/// Connect to the first reachable target and return its address.
pub async fn reach(
    targets: &[Target],
    progress: &(dyn Fn(String) + Send + Sync),
) -> Result<SocketAddr, String> {
    let mut resolved_any = false;
    for t in targets {
        progress(format!("connecting to {}:{}", t.host, t.port));
        let addrs: Vec<SocketAddr> = match tokio::time::timeout(
            HOST_LOOKUP_TIMEOUT,
            tokio::net::lookup_host((t.host.as_str(), t.port)),
        )
        .await
        {
            Ok(Ok(a)) => a.collect(),
            _ => {
                progress(format!("could not resolve {}", t.host));
                continue;
            }
        };
        if addrs.is_empty() {
            progress(format!("no addresses for {}", t.host));
            continue;
        }
        resolved_any = true;
        let attempts = addrs.iter().map(|a| {
            let a = *a;
            async move {
                match tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(a)).await {
                    Ok(Ok(_)) => Ok(a),
                    _ => Err(()),
                }
            }
            .boxed()
        });
        match select_ok(attempts).await {
            Ok((addr, _)) => {
                progress(format!("reached {} ({addr})", t.host));
                return Ok(addr);
            }
            Err(_) => progress(format!(
                "{}:{} did not answer within {} s",
                t.host,
                t.port,
                CONNECT_TIMEOUT.as_secs()
            )),
        }
    }
    if resolved_any {
        Err("None of this domain's XMPP servers could be reached.".to_string())
    } else {
        Err("Could not find an XMPP server for this domain (DNS lookup failed).".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn srv_sorted_by_priority_then_weight() {
        let got = order_srv(vec![
            (20, 0, "backup.example.org.".into(), 5222),
            (10, 5, "b.example.org.".into(), 5222),
            (10, 50, "a.example.org.".into(), 5223),
        ])
        .unwrap();
        let hosts: Vec<_> = got.iter().map(|t| (t.host.as_str(), t.port)).collect();
        assert_eq!(
            hosts,
            vec![
                ("a.example.org", 5223),
                ("b.example.org", 5222),
                ("backup.example.org", 5222)
            ]
        );
    }

    #[test]
    fn dot_target_means_no_service() {
        assert!(order_srv(vec![(0, 0, ".".into(), 0)]).is_err());
    }

    #[tokio::test]
    async fn unreachable_host_does_not_block_the_next_one() {
        // A local listener stands in for the working server.
        let ok = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = ok.local_addr().unwrap().port();
        let targets = vec![
            // Nothing listens on port 9 locally: refused straight away.
            Target {
                host: "127.0.0.1".into(),
                port: 9,
            },
            Target {
                host: "127.0.0.1".into(),
                port,
            },
        ];
        let start = std::time::Instant::now();
        let addr = reach(&targets, &|_| {}).await.unwrap();
        assert_eq!(addr.port(), port);
        assert!(start.elapsed() < Duration::from_secs(3));
    }
}

#[cfg(test)]
mod live {
    /// DNS + TCP only (no XMPP, no credentials). Run with `--ignored`.
    #[tokio::test]
    #[ignore]
    async fn live_lookup_and_connect() {
        let domain = std::env::var("ARKTA_PROBE_DOMAIN").unwrap_or_else(|_| "jabber.org".into());
        let t0 = std::time::Instant::now();
        let log = |s: String| println!("{:>6} ms  {s}", t0.elapsed().as_millis());
        let targets = super::targets(&domain, &log).await.unwrap();
        let addr = super::reach(&targets, &log).await.unwrap();
        println!("reached {addr} in {} ms", t0.elapsed().as_millis());
    }
}
