#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 The Arkta contributors
"""Writes THIRD_PARTY_NOTICES.md: every library Arkta ships, its licence, and
the licence texts themselves (each distinct text once).

Run after a build, so the caches it reads are filled:
    python3 scripts/third-party-notices.py

Sources, all local:
- Rust crates: `cargo metadata` for the macOS and Android targets, and each
  crate's own LICENSE*/COPYING*/NOTICE* files from the cargo registry.
- The UI runtime and desktop host from npm (app/node_modules): only the
  packages whose code ships in the app, not build tools.
- Android libraries: the release runtime classpath from Gradle and each
  library's POM in the Gradle cache.
"""
import gzip
import hashlib
import json
import os
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "THIRD_PARTY_NOTICES.md")
# The same for the app itself (Settings > Open source licences), read by backend/src/notices.rs.
APP_OUT = os.path.join(ROOT, "backend", "assets", "notices.json.gz")
TOOLS = os.environ.get("ANDROID_TOOLS", "/Users/zac/Documents/Codex/2026-12-04/referenced-chatgpt-conversation-this-is-an-3/work/android")
GRADLE_CACHE = os.path.expanduser("~/.gradle/caches/modules-2/files-2.1")
LICENSE_FILE = re.compile(r"^(LICEN[CS]E|COPYING|NOTICE|COPYRIGHT|UNLICENSE)([-_.].*)?$", re.I)

# npm packages whose code ends up in what Arkta ships (the rest are build tools).
NPM_SHIPPED = ["@lynx-js/react", "preact", "@lynx-js/lynx-runtime", "@lynx-js/lynx-core", "@lynx-js/lynxtron"]
NPM_SHIPPED_PREFIX = ["@lynx-js/lynxtron-runtime-"]

# Licences that a POM names without a text we can find locally.
MIT_FRESCO = """MIT License

Copyright (c) Facebook, Inc. and its affiliates.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
"""
MIT_TEMPLATE = MIT_FRESCO.replace("Copyright (c) Facebook, Inc. and its affiliates.", "Copyright (c) The Lynxtron Authors")

texts = {}  # hash -> text
missing = []  # (row, authors): packages that ship no licence file
used_by = defaultdict(list)  # hash -> ["name version", ...]
rows = {"rust": [], "npm": [], "android": [], "template": [], "data": []}


def add_text(text, who):
    t = text.replace("\r\n", "\n").strip() + "\n"
    h = hashlib.sha256(re.sub(r"\s+", " ", t).encode()).hexdigest()[:12]
    texts.setdefault(h, t)
    used_by[h].append(who)
    return h


def files_in(d):
    try:
        return sorted(f for f in os.listdir(d) if LICENSE_FILE.match(f) and os.path.isfile(os.path.join(d, f)))
    except OSError:
        return []


def apache_text():
    for h, t in texts.items():
        if "Apache License" in t and "Version 2.0, January 2004" in t and "END OF TERMS AND CONDITIONS" in t:
            return t
    return None


def standard_text(spdx, authors):
    """The licence text for a package that ships none: an MPL-2.0 or Apache-2.0
    text taken from another package, or the MIT/ISC template with its authors."""
    out = []
    holders = ", ".join(a.split(" <")[0] for a in authors) or "the authors"
    if "MPL-2.0" in spdx:
        t = next((t for t in texts.values() if "Mozilla Public License Version 2.0" in t), None)
        if t:
            out.append(t)
    elif "MIT" in spdx:
        out.append(MIT_FRESCO.replace("Facebook, Inc. and its affiliates.", holders))
        if "Apache-2.0" in spdx and apache_text():
            out.append(apache_text())
    elif "ISC" in spdx:
        out.append(f"""ISC License

Copyright (c) {holders}

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
""")
    elif "Apache-2.0" in spdx and apache_text():
        out.append(apache_text())
    return out


# --- Rust ---
def rust():
    seen = {}
    for target in ["aarch64-apple-darwin", "aarch64-linux-android"]:
        out = subprocess.run(
            ["cargo", "metadata", "--format-version", "1", "--filter-platform", target],
            cwd=os.path.join(ROOT, "backend"), capture_output=True, text=True, check=True,
        ).stdout
        m = json.loads(out)
        ids = {n["id"] for n in m["resolve"]["nodes"]}
        for p in m["packages"]:
            if p["id"] in ids and p["source"]:
                seen[(p["name"], p["version"])] = p
    for (name, ver), p in sorted(seen.items()):
        d = os.path.dirname(p["manifest_path"])
        who = f"{name} {ver}"
        hs = []
        found = files_in(d)
        # A crate from a git checkout (libsignal) may keep its licence at the repository root.
        if not found and p["source"].startswith("git+"):
            top = d
            while not found and os.path.dirname(top) != top and not os.path.isdir(os.path.join(top, ".git")):
                top = os.path.dirname(top)
                found = files_in(top)
            d = top if found else d
        for f in found:
            with open(os.path.join(d, f), encoding="utf-8", errors="replace") as fh:
                hs.append(add_text(fh.read(), who))
        rows["rust"].append((name, ver, p.get("license") or "?", p.get("repository") or "", hs))
        if not hs:
            missing.append((rows["rust"][-1], p.get("authors") or []))
    # One crate of a project may lack the text its sisters carry (same repository, same licence).
    for row, authors in missing[:]:
        name, ver, lic, repo, hs = row
        kin = next((r for r in rows["rust"] if repo and r[3] == repo and r[2] == lic and r[4]), None)
        if kin:
            hs += [add_text(texts[h], f"{name} {ver}") for h in kin[4]]
            missing.remove((row, authors))


# --- npm ---
def npm():
    nm = os.path.join(ROOT, "app", "node_modules")
    names = list(NPM_SHIPPED)
    for pre in NPM_SHIPPED_PREFIX:
        scope, rest = pre.split("/", 1)
        for d in sorted(os.listdir(os.path.join(nm, scope))):
            if d.startswith(rest):
                names.append(f"{scope}/{d}")
    for n in names:
        d = os.path.join(nm, n)
        if not os.path.isdir(d):
            continue
        with open(os.path.join(d, "package.json"), encoding="utf-8") as fh:
            j = json.load(fh)
        who = f"{j.get('name', n)} {j.get('version', '')}"
        lic = j.get("license") or ("Apache-2.0" if n == "@lynx-js/react" else "?")
        hs = []
        for f in files_in(d):
            with open(os.path.join(d, f), encoding="utf-8", errors="replace") as fh:
                hs.append(add_text(fh.read(), who))
        repo = j.get("repository")
        repo = repo.get("url", "") if isinstance(repo, dict) else (repo or j.get("homepage", ""))
        rows["npm"].append((j.get("name", n), j.get("version", ""), lic, repo, hs))
        if not hs:
            a = j.get("author")
            missing.append((rows["npm"][-1], [a.get("name", "") if isinstance(a, dict) else (a or "The Lynxtron Authors")]))


# --- Android ---
def pom_licenses(group, name, version, depth=0):
    d = os.path.join(GRADLE_CACHE, group, name, version)
    if not os.path.isdir(d) or depth > 3:
        return [], ""
    for h in os.listdir(d):
        pom = os.path.join(d, h, f"{name}-{version}.pom")
        if os.path.isfile(pom):
            break
    else:
        return [], ""
    ns = {"m": "http://maven.apache.org/POM/4.0.0"}
    try:
        root = ET.parse(pom).getroot()
    except ET.ParseError:
        return [], ""
    find = (lambda e, p: e.find(p, ns)) if root.tag.startswith("{") else (lambda e, p: e.find(p.replace("m:", "")))
    findall = (lambda e, p: e.findall(p, ns)) if root.tag.startswith("{") else (lambda e, p: e.findall(p.replace("m:", "")))
    lic = [(x.findtext("m:name", "", ns) if root.tag.startswith("{") else x.findtext("name", "")).strip() for x in findall(root, "m:licenses/m:license")]
    url_el = find(root, "m:url")
    url = url_el.text.strip() if url_el is not None and url_el.text else ""
    if not lic:
        par = find(root, "m:parent")
        if par is not None:
            g = (find(par, "m:groupId").text or "").strip()
            a = (find(par, "m:artifactId").text or "").strip()
            v = (find(par, "m:version").text or "").strip()
            lic, purl = pom_licenses(g, a, v, depth + 1)
            url = url or purl
    return [l for l in lic if l], url


def android():
    env = dict(os.environ, JAVA_HOME=os.path.join(TOOLS, "jdk/Contents/Home"), ANDROID_HOME=os.path.join(TOOLS, "sdk"))
    gradle = os.environ.get("GRADLE", os.path.join(TOOLS, "gradle-8.13/bin/gradle"))
    out = subprocess.run([gradle, "--no-daemon", "-q", ":app:dependencies", "--configuration", "releaseRuntimeClasspath"],
                         cwd=os.path.join(ROOT, "android"), env=env, capture_output=True, text=True).stdout
    coords = set()
    for m in re.finditer(r"([\w.-]+):([\w.-]+):([\w.+-]+)(?: -> ([\w.+-]+))?", out):
        g, a, v, to = m.groups()
        coords.add((g, a, to or v))
    apache = apache_text()
    for g, a, v in sorted(coords):
        lic, url = pom_licenses(g, a, v)
        who = f"{g}:{a} {v}"
        name = ", ".join(lic) or "?"
        hs = []
        if any("Apache" in l for l in lic) and apache:
            hs.append(add_text(apache, who))
        if g.startswith("com.facebook.") and any("MIT" in l for l in lic):
            hs.append(add_text(MIT_FRESCO, who))
        extra = os.path.join(ROOT, "LICENSES", "third-party", f"{a}.txt")
        if os.path.isfile(extra):
            # A licence text kept in the repository because no cache has it
            # (taken from the library's own repository at that version).
            with open(extra, encoding="utf-8") as fh:
                hs.append(add_text(fh.read(), who))
        rows["android"].append((f"{g}:{a}", v, name, url, hs))


def write_app_copy():
    """The list and texts as the app shows them. Texts are referred to by position."""
    with open(os.path.join(ROOT, "LICENSE"), encoding="utf-8") as fh:
        own = fh.read()
    order = {h: i + 1 for i, h in enumerate(texts)}
    titles = [("rust", "Rust libraries"), ("npm", "Interface and desktop host"), ("android", "Android libraries"), ("template", "Project template"), ("data", "Emoji names")]
    groups = [{"id": "arkta", "title": "Arkta", "libs": [["Arkta", "", "GPL-3.0-or-later", "https://github.com/Belligerently/arkta", [0]]]}]
    for key, title in titles:
        libs = [[n, v, lic, repo if repo.startswith("http") else "", [order[h] for h in dict.fromkeys(hs)]] for n, v, lic, repo, hs in rows[key]]
        if libs:
            groups.append({"id": key, "title": title, "libs": libs})
    data = json.dumps({"groups": groups, "texts": [own] + list(texts.values())}, ensure_ascii=False, separators=(",", ":")).encode()
    os.makedirs(os.path.dirname(APP_OUT), exist_ok=True)
    with open(APP_OUT, "wb") as fh:
        # No name or time inside, so the same notices give the same file.
        fh.write(gzip.compress(data, 9, mtime=0))
    print(f"{APP_OUT}: {len(data) // 1024} KB, {os.path.getsize(APP_OUT) // 1024} KB compressed; longest text {max(len(t) for t in texts.values()) // 1024} KB")


def main():
    rust()
    npm()
    for row, authors in missing:
        for t in standard_text(row[2], authors):
            row[4].append(add_text(t, f"{row[0]} {row[1]}"))
    rows["template"].append(("create-lynxtron project template", "", "MIT (file headers: Apache-2.0)", "https://www.npmjs.com/package/@lynx-js/create-lynxtron",
                             [add_text(MIT_TEMPLATE, "create-lynxtron template")] + ([add_text(apache_text(), "create-lynxtron template")] if apache_text() else [])))
    with open(os.path.join(ROOT, "LICENSES", "third-party", "gemoji.txt"), encoding="utf-8") as fh:
        rows["data"].append(("gemoji", "8.1.0", "MIT", "https://github.com/wooorm/gemoji", [add_text(fh.read(), "gemoji 8.1.0")]))
    if "--no-android" not in sys.argv:
        android()
    unknown = [r for k in rows for r in rows[k] if r[2] in ("?", "")]
    no_text = [r for k in ("rust", "npm") for r in rows[k] if not r[4]]
    L = ["# Third-party notices", "",
         "Arkta is free software under the GNU General Public License, version 3 or later",
         "(see [LICENSE](LICENSE)). It ships the libraries below, each under its own",
         "licence, all compatible with GPL-3.0. Generated by `scripts/third-party-notices.py`;",
         "don't edit by hand.", "",
         "The backend links libsignal (`libsignal-protocol` and its sibling crates, from",
         "github.com/signalapp/libsignal), which is under the GNU Affero General Public License,",
         "version 3 only. Section 13 of the GPL-3.0 allows this combination: Arkta's own code",
         "stays GPL-3.0-or-later, and the AGPL-3.0's terms also apply to the combined program",
         "(in particular its section 13 on use over a network). The source of every release is",
         "at github.com/Belligerently/arkta.", ""]
    for key, title in [("rust", "Rust backend (crates.io)"), ("npm", "UI runtime and desktop host (npm)"),
                       ("android", "Android app (Maven)"), ("template", "Project template"), ("data", "Emoji names")]:
        if not rows[key]:
            continue
        L += [f"## {title}", "", "| Library | Version | Licence | Texts |", "|---|---|---|---|"]
        for name, ver, lic, repo, hs in rows[key]:
            link = f"[{name}]({repo})" if repo.startswith("http") else name
            L.append(f"| {link} | {ver} | {lic} | {' '.join(f'[{h[:6]}](#t-{h})' for h in dict.fromkeys(hs)) or '—'} |")
        L.append("")
    textless = [r for k in rows for r in rows[k] if not r[4]]
    if textless:
        L += ["**Licence text not found in the local caches** (add it before a release):", ""]
        L += [f"- {r[0]} {r[1]} ({r[2]}): {r[3] or 'no address given'}" for r in textless]
        L.append("")
        print("Licence text missing for:", ", ".join(f"{r[0]} {r[1]}" for r in textless))
    L += ["## Licence texts", ""]
    for h, t in texts.items():
        users = sorted(set(used_by[h]))
        shown = ", ".join(users[:12]) + (f" and {len(users) - 12} more" if len(users) > 12 else "")
        L += [f'<a id="t-{h}"></a>', f"### {h[:6]}", "", f"Used by: {shown}", "", "```text", t.rstrip(), "```", ""]
    with open(OUT, "w", encoding="utf-8") as fh:
        fh.write("\n".join(L))
    write_app_copy()
    total = sum(len(v) for v in rows.values())
    print(f"{OUT}: {total} libraries, {len(texts)} distinct licence texts, {os.path.getsize(OUT) // 1024} KB")
    if unknown:
        print("No licence found for:", ", ".join(f"{r[0]} {r[1]}" for r in unknown))
    if no_text:
        print("No licence text file for:", ", ".join(f"{r[0]} {r[1]}" for r in no_text))


if __name__ == "__main__":
    main()
