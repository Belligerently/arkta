// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Plugins: things people add to Arkta. The first kind is a theme, a small JSON file with colours
//! and no code (docs/PLUGINS.md). A file is read and checked here, and only what was understood is
//! kept, in `<app data>/plugins/<id>.json`. Kinds that run code will come with their own checks;
//! until then any other kind is refused.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::ipc::Event;

/// The format this version reads.
const FORMAT: u32 = 1;
const MAX_FILE: u64 = 64 * 1024;
const MAX_PLUGINS: usize = 100;
/// WCAG's least for large text; below it a theme can't be read.
const MIN_CONTRAST: f64 = 3.0;

static BUILT_IN: [&str; 3] =
    [include_str!("../assets/themes/fjord.json"), include_str!("../assets/themes/ember.json"), include_str!("../assets/themes/midnight.json")];

/// All `#rrggbb`. What is left out is worked out from the others.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Colors {
    pub background: String,
    pub surface: String,
    pub raised: String,
    pub text: String,
    pub accent: String,
    pub own: String,
    pub danger: String,
    pub warn: String,
    pub ok: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Plugin {
    pub id: String,
    pub name: String,
    pub kind: &'static str,
    pub version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub built_in: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub light: Option<Colors>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dark: Option<Colors>,
}

/// A plugin file as written, before any of it is trusted.
#[derive(Deserialize)]
struct File {
    arkta: u32,
    kind: String,
    id: String,
    name: String,
    version: Option<String>,
    author: Option<String>,
    description: Option<String>,
    light: Option<Given>,
    dark: Option<Given>,
}

#[derive(Deserialize)]
struct Given {
    background: String,
    surface: String,
    text: String,
    accent: String,
    raised: Option<String>,
    own: Option<String>,
    danger: Option<String>,
    warn: Option<String>,
    ok: Option<String>,
}

type Rgb = [u8; 3];

fn rgb(s: &str) -> Option<Rgb> {
    let h = s.strip_prefix('#').filter(|h| h.len() == 6 && h.bytes().all(|b| b.is_ascii_hexdigit()))?;
    let n = u32::from_str_radix(h, 16).ok()?;
    Some([(n >> 16) as u8, (n >> 8) as u8, n as u8])
}

fn hex(c: Rgb) -> String {
    format!("#{:02x}{:02x}{:02x}", c[0], c[1], c[2])
}

/// `t` of the way from one colour to another.
fn mix(a: Rgb, b: Rgb, t: f64) -> Rgb {
    std::array::from_fn(|i| (f64::from(a[i]) + (f64::from(b[i]) - f64::from(a[i])) * t).round() as u8)
}

fn luminance(c: Rgb) -> f64 {
    let l = c.map(|v| {
        let v = f64::from(v) / 255.0;
        if v <= 0.03928 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
    });
    0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2]
}

fn contrast(a: Rgb, b: Rgb) -> f64 {
    let (a, b) = (luminance(a), luminance(b));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

fn colors(g: Given, side: &str) -> Result<Colors, String> {
    let read = |name: &str, v: &str| rgb(v).ok_or_else(|| format!("The {side} theme's “{name}” isn't a colour like #1f7a6d."));
    let or = |name: &str, v: &Option<String>, other: Rgb| v.as_deref().map_or(Ok(other), |v| read(name, v));
    let background = read("background", &g.background)?;
    let surface = read("surface", &g.surface)?;
    let text = read("text", &g.text)?;
    let accent = read("accent", &g.accent)?;
    let dark = side == "dark";
    let raised = or("raised", &g.raised, if dark { mix(surface, text, 0.06) } else { [255; 3] })?;
    for (what, on) in [("background", background), ("surface", surface), ("raised", raised)] {
        if contrast(text, on) < MIN_CONTRAST {
            return Err(format!("The {side} theme's text is too hard to read on its “{what}” colour."));
        }
    }
    let base = |d: Rgb, l: Rgb| if dark { d } else { l };
    Ok(Colors {
        background: hex(background),
        surface: hex(surface),
        raised: hex(raised),
        text: hex(text),
        accent: hex(accent),
        own: hex(or("own", &g.own, if dark { mix(accent, surface, 0.55) } else { accent })?),
        danger: hex(or("danger", &g.danger, base([255, 116, 102], [201, 54, 42]))?),
        warn: hex(or("warn", &g.warn, base([240, 180, 90], [154, 91, 0]))?),
        ok: hex(or("ok", &g.ok, base([85, 194, 122], [47, 127, 74]))?),
    })
}

/// One line of a person's words: no control characters, trimmed, cut.
fn line(s: &str, max: usize) -> String {
    let s: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).take(max).collect();
    s.trim().to_string()
}

pub fn parse(text: &str) -> Result<Plugin, String> {
    #[derive(Deserialize)]
    struct Head {
        arkta: Option<u32>,
        kind: Option<String>,
    }
    // First only whether it is for this version, so a newer one isn't called broken.
    let head: Head = serde_json::from_str(text).map_err(|_| "That file isn't an Arkta theme.".to_string())?;
    match (head.arkta, head.kind.as_deref()) {
        (None, _) | (_, None) => return Err("That file isn't an Arkta theme.".into()),
        (Some(n), _) if n > FORMAT => return Err("That plugin needs a newer version of Arkta.".into()),
        (_, Some("theme")) => {}
        _ => return Err("This version of Arkta can only add themes.".into()),
    }
    let f: File = serde_json::from_str(text).map_err(|e| format!("The theme file has a mistake: {}.", line(&e.to_string(), 160)))?;
    if f.arkta != FORMAT || f.kind != "theme" {
        return Err("That file isn't an Arkta theme.".into());
    }
    let id_ok = (1..=40).contains(&f.id.len()) && f.id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if !id_ok {
        return Err("The theme's id may only have a-z, 0-9 and dashes, 40 at most.".into());
    }
    let name = line(&f.name, 40);
    if name.is_empty() {
        return Err("The theme has no name.".into());
    }
    if f.light.is_none() && f.dark.is_none() {
        return Err("The theme has no colours: it needs “light”, “dark” or both.".into());
    }
    let some = |s: Option<String>, max: usize| s.map(|s| line(&s, max)).filter(|s| !s.is_empty());
    Ok(Plugin {
        id: f.id,
        name,
        kind: "theme",
        version: some(f.version, 20).unwrap_or_else(|| "1.0".into()),
        author: some(f.author, 60),
        description: some(f.description, 160),
        built_in: false,
        light: f.light.map(|g| colors(g, "light")).transpose()?,
        dark: f.dark.map(|g| colors(g, "dark")).transpose()?,
    })
}

fn built_in() -> Vec<Plugin> {
    BUILT_IN.iter().filter_map(|t| parse(t).ok()).map(|p| Plugin { built_in: true, ..p }).collect()
}

fn folder() -> Option<PathBuf> {
    #[cfg(test)]
    return Some(std::env::temp_dir().join(format!("arkta-plugins-test-{}", std::process::id())));
    #[cfg(not(test))]
    crate::store::data_root().map(|d| d.join("plugins"))
}

fn read(path: &Path) -> Result<Plugin, String> {
    use std::io::Read;
    let f = std::fs::File::open(path).map_err(|_| "That file couldn't be read.".to_string())?;
    let mut text = String::new();
    // (Bounded by what is read, not by the size the file claims.)
    f.take(MAX_FILE + 1).read_to_string(&mut text).map_err(|_| "That file isn't an Arkta theme.".to_string())?;
    if text.len() as u64 > MAX_FILE {
        return Err("That file is too big to be a theme.".into());
    }
    parse(text.trim_start_matches('\u{feff}'))
}

fn added() -> Vec<Plugin> {
    let files = folder().and_then(|d| std::fs::read_dir(d).ok()).into_iter().flatten().flatten().map(|f| f.path());
    let mut all: Vec<Plugin> = files.filter(|p| p.extension().is_some_and(|x| x == "json")).take(MAX_PLUGINS).filter_map(|p| read(&p).ok()).collect();
    all.sort_by_key(|p| p.name.to_lowercase());
    all
}

pub fn list(added_id: Option<String>, error: Option<String>) -> Event {
    let mut plugins = built_in();
    plugins.extend(added());
    Event::Plugins { plugins, added: added_id, error }
}

/// Check a file and keep what was understood of it. Adding one again replaces it.
pub fn add(path: &Path) -> Result<String, String> {
    let p = read(path)?;
    if built_in().iter().any(|b| b.id == p.id) {
        return Err(format!("“{}” is the id of a theme that comes with Arkta.", p.id));
    }
    let have = added();
    if have.len() >= MAX_PLUGINS && have.iter().all(|x| x.id != p.id) {
        return Err(format!("{MAX_PLUGINS} plugins is the most Arkta keeps. Remove one first."));
    }
    let mut v = serde_json::to_value(&p).map_err(|_| "The theme couldn't be saved.".to_string())?;
    if let Some(o) = v.as_object_mut() {
        o.remove("built_in");
        o.insert("arkta".into(), FORMAT.into());
    }
    let dir = folder().ok_or("The theme couldn't be saved.")?;
    crate::store::write_private(&dir, &format!("{}.json", p.id), v.to_string().as_bytes()).map_err(|_| "The theme couldn't be saved.".to_string())?;
    Ok(p.id)
}

pub fn remove(id: &str) -> Result<(), String> {
    // Only one that is listed, so the id can't lead anywhere else.
    let known = added().iter().any(|p| p.id == id);
    let dir = folder().filter(|_| known).ok_or("That theme isn't there any more.")?;
    std::fs::remove_file(dir.join(format!("{id}.json"))).map_err(|_| "The theme couldn't be removed.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn theme() -> Value {
        json!({"arkta": 1, "kind": "theme", "id": "moss", "name": " Moss\n ", "author": "", "extra": 1,
            "dark": {"background": "#101410", "surface": "#181e18", "text": "#E8F0E8", "accent": "#8fce8f"}})
    }

    #[test]
    fn built_in_themes_are_fine() {
        let b = built_in();
        assert_eq!(b.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["fjord", "ember", "midnight"]);
        assert!(b.iter().all(|p| p.built_in && p.dark.is_some()));
    }

    #[test]
    fn reads_a_theme_and_fills_in_the_rest() {
        let p = parse(&theme().to_string()).unwrap();
        assert_eq!((p.name.as_str(), p.version.as_str(), &p.author, p.light.is_none()), ("Moss", "1.0", &None, true));
        let d = p.dark.unwrap();
        assert_eq!((d.text.as_str(), d.danger.as_str(), d.raised.as_str()), ("#e8f0e8", "#ff7466", "#242b24"));
    }

    #[test]
    fn says_what_is_wrong() {
        let with = |f: fn(&mut Value)| {
            let mut v = theme();
            f(&mut v);
            parse(&v.to_string()).unwrap_err()
        };
        assert!(with(|v| v["arkta"] = json!(2)).contains("newer"));
        assert!(with(|v| v["kind"] = json!("script")).contains("only add themes"));
        assert!(with(|v| v["id"] = json!("../up")).contains("id"));
        assert!(with(|v| v["name"] = json!(" ")).contains("name"));
        assert!(with(|v| v["dark"]["accent"] = json!("red; }")).contains("accent"));
        assert!(with(|v| v["dark"]["text"] = json!("#202020")).contains("hard to read"));
        assert!(with(|v| v["dark"] = Value::Null).contains("no colours"));
        assert!(with(|v| v["dark"] = json!({"text": "#ffffff"})).contains("mistake"));
        assert!(parse("PNG").unwrap_err().contains("isn't an Arkta theme"));
        assert!(parse("{}").unwrap_err().contains("isn't an Arkta theme"));
    }

    #[test]
    fn adds_replaces_and_removes() {
        let dir = folder().unwrap();
        let src = std::env::temp_dir().join(format!("arkta-theme-{}.json", std::process::id()));
        let put = |v: &Value| {
            std::fs::write(&src, v.to_string()).unwrap();
            add(&src)
        };
        assert_eq!(put(&theme()), Ok("moss".into()));
        let mut again = theme();
        again["name"] = json!("Moss 2");
        put(&again).unwrap();
        assert_eq!(added().iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), ["Moss 2"]);
        // Only what was understood is kept.
        assert!(!std::fs::read_to_string(dir.join("moss.json")).unwrap().contains("extra"));
        let mut taken = theme();
        taken["id"] = json!("fjord");
        assert!(put(&taken).is_err());
        std::fs::write(&src, " ".repeat(MAX_FILE as usize + 1)).unwrap();
        assert!(add(&src).unwrap_err().contains("too big"));
        assert!(remove("../moss").is_err() && remove("fjord").is_err());
        assert_eq!(remove("moss"), Ok(()));
        assert!(added().is_empty());
        let _ = std::fs::remove_dir_all(dir);
        let _ = std::fs::remove_file(src);
    }
}
