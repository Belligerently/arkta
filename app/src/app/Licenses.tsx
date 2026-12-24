// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Settings > Open source licences: every library in this build, with its licence text. The list and
// the texts are in the backend (backend/src/notices.rs), which sends them when asked.

import { useEffect, useMemo, useRef, useState } from '@lynx-js/react';
import { PAGE_OUT, isCompact, usePresence, Btn, Field, Icon, Spinner, mo, useBackClose, useHover, usePalette } from './ui';
import { openUrl, sendCommand, subscribe, type LicenseGroup, type LicenseLib } from './xmpp';

/** Rows drawn at a time; more come as you scroll. */
const PAGE = 40;

/** The part of the list a search leaves: by name or licence. */
export function findLibs(groups: LicenseGroup[], query: string): LicenseGroup[] {
  const q = query.trim().toLowerCase();
  if (!q) return groups;
  return groups.map((g) => ({ ...g, libs: g.libs.filter((l) => l[0].toLowerCase().includes(q) || l[2].toLowerCase().includes(q)) })).filter((g) => g.libs.length);
}

/** A licence text as paragraphs that wrap to the screen instead of at 80 characters. Indented and listed lines keep their own. */
export function paragraphs(text: string): string[] {
  return text
    .split(/\n[ \t]*\n/)
    .map((p) => {
      let out = '';
      for (const raw of p.split('\n')) {
        const l = raw.trim();
        if (!l) continue;
        const own = /^(?:[-*•]|\(?\w{1,3}[.)]|Copyright\b|=+|-+)\s?/i.test(l);
        out += out ? (own ? '\n' : ' ') + l : l;
      }
      return out;
    })
    .filter(Boolean);
}

function Row({ lib, onTap }: { lib: LicenseLib; onTap: () => void }) {
  const p = usePalette();
  const { hover, bind } = useHover();
  return (
    <view className={`LicRow ${hover ? 'LicRow-hover' : ''}`} {...bind} bindtap={onTap} accessibility-element accessibility-label={`${lib[0]}, ${lib[2]}`}>
      <view className="LicCopy">
        <text className="LicName L1" text-maxline="1">
          {lib[0]}
        </text>
        <text className="LicMeta L1" text-maxline="1">
          {[lib[1], lib[2]].filter(Boolean).join(' · ')}
        </text>
      </view>
      <Icon name="chevronRight" color={p.text3} size={13} />
    </view>
  );
}

/** One library: where it comes from and its licence texts, over the list so the list keeps its place. */
function LicensePage({ lib: open, leaving, texts, onBack }: { lib: LicenseLib; leaving: boolean; texts: Record<number, string[]>; onBack: () => void }) {
  const [shown, setShown] = useState(PAGE);
  const ready = open[4].every((id) => texts[id]);
  // One list of paragraphs, with a rule between texts.
  const lines = ready ? open[4].flatMap((id, i) => (i ? [null, ...texts[id]] : texts[id])) : [];
  return (
    <scroll-view key={open[0] + open[1]} className={`LicPage ${mo(isCompact() ? (leaving ? 'exit-page' : 'enter-page') : leaving ? 'exit-fade' : 'enter-tab-right')}`} scroll-orientation="vertical" lower-threshold={400} bindscrolltolower={() => lines.length > shown && setShown(shown + PAGE)}>
      <view className="SetPage">
        <view className="LicBack" bindtap={onBack} accessibility-element accessibility-label="All libraries">
          <BackIcon />
          <text className="LicBackText">All libraries</text>
        </view>
        <text className="LicTitle">{open[0]}</text>
        <text className="LicMeta">{[open[1], open[2]].filter(Boolean).join(' · ')}</text>
        {open[3] ? (
          <view className="SetActions">
            <Btn label="Project page" kind="secondary" icon="external" onTap={() => void openUrl(open[3])} />
          </view>
        ) : null}
        <view className="LicRule" />
        {ready ? (
          lines.slice(0, shown).map((l, i) =>
            l === null ? (
              <view key={i} className="LicRule" />
            ) : (
              <text key={i} className="LicText">
                {l}
              </text>
            )
          )
        ) : (
          <view className="LicWait">
            <Spinner size={14} />
          </view>
        )}
      </view>
    </scroll-view>
  );
}

export function Licenses() {
  const [groups, setGroups] = useState<LicenseGroup[] | null>(null);
  const [texts, setTexts] = useState<Record<number, string[]>>({});
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<LicenseLib | null>(null);
  const [shown, setShown] = useState(PAGE);
  useEffect(
    () =>
      subscribe((ev) => {
        if (ev.type === 'licenses') setGroups(ev.groups);
        else if (ev.type === 'license_text') setTexts((t) => ({ ...t, [ev.id]: paragraphs(ev.text) }));
      }),
    []
  );
  useEffect(() => void sendCommand({ type: 'get_licenses' }), []);
  useBackClose(!!open, () => setOpen(null));
  // The text stays until its page has left.
  const last = useRef(open);
  if (open) last.current = open;
  const openP = usePresence(!!open, isCompact() ? PAGE_OUT : undefined);
  const show = (l: LicenseLib) => {
    setOpen(l);
    for (const id of l[4]) if (!texts[id]) void sendCommand({ type: 'get_license_text', id });
  };
  const found = useMemo(() => findLibs(groups ?? [], query), [groups, query]);
  const count = (groups ?? []).reduce((n, g) => n + (g.id === 'arkta' ? 0 : g.libs.length), 0);

  let left = shown;
  return (
    <view className={`LicAll ${isCompact() ? '' : mo('enter-swap')}`}>
    <scroll-view className="SetScroll" scroll-orientation="vertical" lower-threshold={400} bindscrolltolower={() => left <= 0 && setShown(shown + PAGE)}>
      <view className="SetPage">
        <text className="LicHint">{groups ? `Arkta is made with ${count} open source libraries. Tap one to read its licence.` : 'Arkta is made with open source libraries.'}</text>
        <Field id="lic-search" icon="search" quiet placeholder="Search by name or licence" defaultValue={query} onInput={(v) => (setQuery(v), setShown(PAGE))} />
        {groups ? null : (
          <view className="LicWait">
            <Spinner size={14} />
          </view>
        )}
        {found.map((g) => {
          if (left <= 0) return null;
          const libs = g.libs.slice(0, left);
          left -= g.libs.length;
          return (
            <view key={g.id}>
              <text className="SetLabel">{g.title}</text>
              {libs.map((l) => (
                <Row key={`${l[0]} ${l[1]}`} lib={l} onTap={() => show(l)} />
              ))}
            </view>
          );
        })}
        {groups && !found.length ? <text className="LicHint">No library matches.</text> : null}
      </view>
    </scroll-view>
    {openP.mounted && last.current ? <LicensePage lib={last.current} leaving={openP.state === 'exit'} texts={texts} onBack={() => setOpen(null)} /> : null}
    </view>
  );
}

function BackIcon() {
  const p = usePalette();
  return <Icon name="back" color={p.accent} size={14} />;
}
