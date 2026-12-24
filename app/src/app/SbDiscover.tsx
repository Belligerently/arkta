// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// "Discover" in the Add a server window: the servers this instance lists publicly, to join
// without an invite.

import { useEffect, useMemo, useState } from '@lynx-js/react';
import { findPublic, num, type SbAction, type SbState } from './sbmodel';
import { ListNote } from './SbExtras';
import { Avatar, Btn, Field, Spinner, isCompact, mo } from './ui';
import type { Command, SbPublicGuild } from './xmpp';

export function Discover({ s, command, act, onView }: { s: SbState; command: (c: Command) => void; act: (a: SbAction) => void; onView: (guildId: string) => void }) {
  const d = s.discover;
  const [query, setQuery] = useState('');
  const [joining, setJoining] = useState<string | null>(null);
  useEffect(() => {
    act({ t: 'discover' });
    command({ type: 'sb_discover', offset: 0 });
    return () => act({ t: 'discover', close: true });
  }, []);
  // The window closes once you're in; a refusal is a notice, and the button comes back.
  useEffect(() => setJoining(null), [s.notices.length]);
  const all = d?.guilds ?? null;
  const list = useMemo(() => (all ? findPublic(all, query) : null), [all, query]);
  const more = () => {
    if (!d?.more || d.loading || !all) return;
    act({ t: 'discover', more: true });
    command({ type: 'sb_discover', offset: all.length });
  };
  return (
    <view className={`DiscBody ${mo('enter-fade')}`}>
      <view className="DiscFind">
        <Field id="sb-disc-q" icon="search" placeholder={`Search ${s.instance}`} onInput={setQuery} />
      </view>
      {!list?.length ? (
        <view className="DiscNone">
          <ListNote list={list} error={d?.error} empty={query ? `No public server here matches “${query.trim()}”.` : `${s.instance} lists no public servers you aren't in already.`} />
        </view>
      ) : (
        <scroll-view className="DiscList" scroll-orientation="vertical" lower-threshold={200} bindscrolltolower={more}>
          {list.map((g) => (
            <Row
              key={g.id}
              g={g}
              src={s.images[`g:${g.id}`]}
              joined={s.guilds.some((x) => x.id === g.id)}
              busy={joining === g.id}
              wait={!!joining && joining !== g.id}
              onView={() => onView(g.id)}
              onJoin={() => {
                setJoining(g.id);
                command({ type: 'sb_join_guild', guild_id: g.id });
              }}
            />
          ))}
          {d?.loading ? (
            <view className="LicWait">
              <Spinner size={14} />
            </view>
          ) : d?.more ? (
            <view className="LicWait">
              <Btn label="Show more" kind="plain" onTap={more} />
            </view>
          ) : null}
        </scroll-view>
      )}
    </view>
  );
}

function Row({ g, src, joined, busy, wait, onJoin, onView }: { g: SbPublicGuild; src?: string; joined: boolean; busy: boolean; wait: boolean; onJoin: () => void; onView: () => void }) {
  const facts = [g.members ? `${num(g.members)} ${g.members === 1 ? 'member' : 'members'}` : '', g.online ? `${num(g.online)} online` : '', isCompact() ? '' : g.category ?? ''].filter(Boolean).join(' · ');
  return (
    <view className="DiscRow">
      <Avatar id={g.id} label={g.name} src={src} size={40} />
      <view className="DiscCopy">
        <text className="DiscName L1" text-maxline="1">
          {g.name}
        </text>
        {facts ? (
          <text className="DiscFacts L1" text-maxline="1">
            {facts}
          </text>
        ) : null}
        {g.description ? (
          <text className="DiscText" text-maxline="2">
            {g.description}
          </text>
        ) : null}
      </view>
      {joined ? <Btn label="Open" kind="secondary" onTap={onView} /> : g.open ? <Btn label={busy ? 'Joining…' : 'Join'} busy={busy} disabled={wait} onTap={onJoin} /> : <text className="DiscInvite">Needs an invite</text>}
    </view>
  );
}
