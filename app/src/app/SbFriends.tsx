// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Spacebar friends: the Direct messages home when no conversation is open.
// Lists friends, requests and blocks; adds friends by name#1234; starts
// direct and group conversations. All changes are commands to the backend;
// the instance's relationship events update the lists.

import { useRef, useState } from '@lynx-js/react';
import { Avatar, Btn, Field, Icon, IconBtn, Tabs, mo, useHover, usePalette, DragBar, isCompact, IS_MOBILE } from './ui';
import type { Command, SbRelationship, Show } from './xmpp';
import { REL, friendRows, parseTag, userName, userTag, type FriendTab, type SbState } from './sbmodel';

function showOf(status?: string): Show | undefined {
  if (!status) return undefined;
  if (status === 'online') return 'online';
  if (status === 'idle') return 'away';
  if (status === 'dnd') return 'dnd';
  return 'offline';
}

const STATUS: Record<string, string> = { online: 'Online', idle: 'Idle', dnd: 'Do not disturb', offline: 'Offline' };

function FriendRow({
  s,
  r,
  index,
  picking,
  picked,
  onPick,
  onProfile,
  onMessage,
  command,
  onConfirm,
}: {
  s: SbState;
  r: SbRelationship;
  index: number;
  picking: boolean;
  picked: boolean;
  onPick: () => void;
  onProfile: () => void;
  onMessage: () => void;
  command: (c: Command) => void;
  onConfirm: (what: 'remove' | 'block', r: SbRelationship) => void;
}) {
  const p = usePalette();
  const { hover, pressed, bind } = useHover();
  const u = r.user ?? s.users[r.id];
  const name = r.nickname || userName(u);
  const status = s.presence[r.id] ?? 'offline';
  const line =
    r.kind === REL.INCOMING
      ? 'Wants to be your friend'
      : r.kind === REL.OUTGOING
        ? 'Friend request sent'
        : r.kind === REL.BLOCKED
          ? 'Blocked'
          : status !== 'offline' && s.activity[r.id]
            ? s.activity[r.id]
            : STATUS[status] ?? 'Offline';
  return (
    <view
      {...bind}
      className={`SbFriend ${hover ? 'SbFriend-hover' : ''} ${pressed ? 'Pressed-row' : ''} ${mo('enter-row')}`}
      style={{ animationDelay: `${Math.min(index, 12) * 18}ms` }}
      bindtap={picking && r.kind === REL.FRIEND ? onPick : onProfile}
    >
      <Avatar id={r.id} label={name} src={s.images[`u:${r.id}`]} size={36} show={r.kind === REL.FRIEND ? showOf(status) : undefined} halo={r.kind === REL.FRIEND} />
      <view className="SbFriendText">
        <view className="SbFriendNameRow">
          <text className="SbFriendName L1" text-maxline="1">
            {name}
          </text>
          <text className="SbFriendTag L1" text-maxline="1">
            {userTag(u)}
          </text>
        </view>
        <text className="SbFriendNote L1" text-maxline="1">
          {line}
        </text>
      </view>
      {picking ? (
        r.kind === REL.FRIEND ? (
          <view className={`SbCheck ${picked ? 'SbCheck-on' : ''}`}>{picked ? <Icon name="check" color={p.onAccent} size={12} stroke={2.6} /> : null}</view>
        ) : null
      ) : (
        <view className="SbFriendActions" catchtap={() => {}}>
          {r.kind === REL.FRIEND ? (
            <>
              <IconBtn icon="chat" title="Message" onTap={onMessage} />
              <IconBtn icon="x" title="Remove friend" onTap={() => onConfirm('remove', r)} />
            </>
          ) : r.kind === REL.INCOMING ? (
            <>
              <IconBtn icon="check" title="Accept" color={p.ok} onTap={() => command({ type: 'sb_set_relationship', user_id: r.id, kind: 'friend' })} />
              <IconBtn icon="x" title="Ignore" onTap={() => command({ type: 'sb_remove_relationship', user_id: r.id })} />
            </>
          ) : r.kind === REL.OUTGOING ? (
            <IconBtn icon="x" title="Cancel request" onTap={() => command({ type: 'sb_remove_relationship', user_id: r.id })} />
          ) : (
            <Btn label="Unblock" kind="secondary" onTap={() => command({ type: 'sb_remove_relationship', user_id: r.id })} />
          )}
        </view>
      )}
    </view>
  );
}

export function FriendsPage({
  s,
  command,
  onProfile,
  onMessage,
  onConfirm,
  onBack,
}: {
  /** Phones: back to the conversation list (shows a back button). */
  onBack?: () => void;
  s: SbState;
  command: (c: Command) => void;
  onProfile: (userId: string) => void;
  onMessage: (userId: string) => void;
  onConfirm: (what: 'remove' | 'block', r: SbRelationship) => void;
}) {
  const p = usePalette();
  const compact = isCompact();
  const [tab, setTab] = useState<FriendTab | 'add'>('online');
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const tag = useRef('');
  const [err, setErr] = useState('');
  const [sent, setSent] = useState('');
  const incoming = Object.values(s.relationships).filter((r) => r.kind === REL.INCOMING).length;
  const rows = tab === 'add' ? [] : friendRows(s, tab);
  const mine = userTag(s.me);
  const send = () => {
    const t = parseTag(tag.current);
    if (!t) {
      setSent('');
      return setErr(`Type their name and number, like ${mine.includes('#') ? mine : 'name#1234'}. Spacebar needs both.`);
    }
    setErr('');
    setSent(`${t.username}#${t.discriminator}`);
    command({ type: 'sb_friend_request', username: t.username, discriminator: t.discriminator });
  };
  const empty: Record<string, string> = {
    online: 'None of your friends are online right now.',
    all: "No friends yet. Add someone with their name and number, or from their profile.",
    pending: 'No friend requests.',
    blocked: "You haven't blocked anyone.",
  };
  return (
    <view className={`Convo ${mo('enter-swap')}`}>
      <view className="Header SbFriendsHead">
        <DragBar className="DragFill DragFill-r260" />
        {onBack ? <IconBtn icon="back" onTap={onBack} size={36} title="Back" /> : null}
        <Icon name="users" color={p.text2} size={18} />
        <text className="HeaderTitle SbFriendsTitle">Friends</text>
        {compact ? null : (
        <view className="SbFriendsTabsWrap">
          <Tabs
            className="SbFriendsTabs"
            value={tab}
            onChange={(t) => {
              setTab(t);
              setPicking(false);
              setPicked([]);
            }}
            options={[
              { value: 'online', label: 'Online' },
              { value: 'all', label: 'All' },
              { value: 'pending', label: incoming ? `Pending · ${incoming}` : 'Pending' },
              { value: 'blocked', label: 'Blocked' },
              { value: 'add', label: IS_MOBILE ? 'Add' : 'Add friend' },
            ]}
          />
        </view>
        )}
      </view>
      {compact ? (
        <scroll-view className="SbFriendsTabsRow" scroll-orientation="horizontal">
          <Tabs
            className="SbFriendsTabs"
            value={tab}
            onChange={(t) => {
              setTab(t);
              setPicking(false);
              setPicked([]);
            }}
            options={[
              { value: 'online', label: 'Online' },
              { value: 'all', label: 'All' },
              { value: 'pending', label: incoming ? `Pending · ${incoming}` : 'Pending' },
              { value: 'blocked', label: 'Blocked' },
              { value: 'add', label: IS_MOBILE ? 'Add' : 'Add friend' },
            ]}
          />
        </scroll-view>
      ) : null}
      {tab === 'add' ? (
        <view key="add" className={`SbFriendsAdd ${mo('enter-fade')}`}>
          <text className="SbFriendsAddTitle">Add a friend</text>
          <text className="ExplainText">
            Enter their name and number on {s.instance}.{mine ? ` Yours is ${mine}.` : ''} They get a request they can accept.
          </text>
          <view className="SbFriendsAddRow">
            <view className="SbFriendsAddField">
              <Field id="sb-add-friend" icon="userPlus" placeholder="name#1234" autoFocus onInput={(v) => (tag.current = v)} onConfirm={send} />
            </view>
            <Btn label="Send request" onTap={send} />
          </view>
          {err ? <text className="LoginError">{err}</text> : sent ? <text className="SetHint">Sending a request to {sent}… It shows under Pending once the instance accepts it.</text> : null}
        </view>
      ) : (
        <scroll-view key={tab} className={`SbFriendsList ${mo('enter-fade')}`} scroll-orientation="vertical">
          <view className="SbFriendsBar">
            <text className="SectionTitle">
              {tab.toUpperCase()} — {rows.length}
            </text>
            <view className="FootGap" />
            {tab === 'online' || tab === 'all' ? (
              picking ? (
                <>
                  <Btn label="Cancel" kind="plain" onTap={() => (setPicking(false), setPicked([]))} />
                  <Btn
                    label={picked.length ? `Start group (${picked.length + 1})` : 'Pick friends'}
                    disabled={!picked.length}
                    onTap={() => {
                      command({ type: 'sb_group_dm', user_ids: picked });
                      setPicking(false);
                      setPicked([]);
                    }}
                  />
                </>
              ) : rows.length ? (
                <Btn label="New group" kind="plain" icon="plus" onTap={() => setPicking(true)} />
              ) : null
            ) : null}
          </view>
          {rows.length === 0 ? <text className="SectionEmpty SbFriendsEmpty">{empty[tab]}</text> : null}
          {rows.map((r, i) => (
            <FriendRow
              key={r.id}
              s={s}
              r={r}
              index={i}
              picking={picking}
              picked={picked.includes(r.id)}
              onPick={() => setPicked((xs) => (xs.includes(r.id) ? xs.filter((x) => x !== r.id) : xs.length >= 9 ? xs : [...xs, r.id]))}
              onProfile={() => onProfile(r.id)}
              onMessage={() => onMessage(r.id)}
              command={command}
              onConfirm={onConfirm}
            />
          ))}
          <view className="ListPad" />
        </scroll-view>
      )}
    </view>
  );
}
