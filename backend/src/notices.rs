// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! The open source libraries in Arkta and their licence texts, for the licences page in Settings.
//! `assets/notices.json.gz` is written by `scripts/third-party-notices.py`; it stays compressed
//! until someone opens the page.

use std::io::Read;

use serde::{Deserialize, Serialize};

static NOTICES: &[u8] = include_bytes!("../assets/notices.json.gz");

/// A library: name, version, licence, web address, and which texts it comes with.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Lib(pub String, pub String, pub String, pub String, pub Vec<usize>);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Group {
    pub id: String,
    pub title: String,
    pub libs: Vec<Lib>,
}

#[derive(Deserialize)]
struct Notices {
    groups: Vec<Group>,
    texts: Vec<String>,
}

fn read() -> Notices {
    let mut json = String::new();
    // Both are part of the program, checked by the test below.
    let _ = flate2::read::GzDecoder::new(NOTICES).read_to_string(&mut json);
    serde_json::from_str(&json).unwrap_or(Notices { groups: Vec::new(), texts: Vec::new() })
}

/// The libraries this build has: a computer's has no Android libraries, a phone's no desktop host.
pub fn groups() -> Vec<Group> {
    let mut g = read().groups;
    if cfg!(target_os = "android") {
        for x in &mut g {
            x.libs.retain(|l| !l.0.contains("lynxtron"));
        }
    } else {
        g.retain(|x| x.id != "android");
    }
    g.retain(|x| !x.libs.is_empty());
    g
}

pub fn text(id: usize) -> Option<String> {
    read().texts.into_iter().nth(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_library_has_a_licence_and_its_text() {
        let n = read();
        assert!(n.texts[0].contains("GNU GENERAL PUBLIC LICENSE"));
        assert_eq!(n.groups[0].libs[0].0, "Arkta");
        let libs: Vec<&Lib> = n.groups.iter().flat_map(|g| &g.libs).collect();
        assert!(libs.len() > 400);
        for l in libs {
            assert!(!l.2.is_empty() && l.2 != "?", "{} has no licence", l.0);
            assert!(!l.4.is_empty(), "{} has no licence text", l.0);
            assert!(l.4.iter().all(|t| *t < n.texts.len()));
        }
        assert!(groups().iter().all(|g| g.id != "android") || cfg!(target_os = "android"));
        assert!(text(usize::MAX).is_none());
    }

    /// The list is checked against what the program is really built from.
    #[test]
    fn no_dependency_is_left_out() {
        let lock = include_str!("../Cargo.toml");
        let deps = lock.split("[dependencies]").nth(1).unwrap_or("").split("\n[").next().unwrap_or("");
        let rust = read().groups.into_iter().find(|g| g.id == "rust").unwrap().libs;
        for line in deps.lines().filter(|l| !l.trim_start().starts_with('#') && l.contains('=')) {
            let key = line.split('=').next().unwrap().trim();
            if key.contains(' ') || line.starts_with(char::is_whitespace) {
                continue;
            }
            let name = line.split("package = \"").nth(1).and_then(|x| x.split('"').next()).unwrap_or(key);
            assert!(rust.iter().any(|l| l.0 == name), "{name} is missing: run scripts/third-party-notices.py");
        }
    }
}
