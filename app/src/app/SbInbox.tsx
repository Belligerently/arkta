// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// The Spacebar inbox: channels with unread messages (mark them read one by one or all
// at once) and recent messages that mention you, from the instance.

import { useEffect, useState } from '@lynx-js/react';
import { Avatar, Btn, Icon, IconBtn, Spinner, Tabs, mo, useHover, usePalette } from './ui';
import { dmTitle, inboxUnread, memberName, type InboxRow, type SbMsg, type SbState } from './sbmodel';
import { dayLabel } from './model';
import { timeLabel } from './xmpp';

/** Today: the time; earlier: the day. */
const when = (ts: number) => {
  const d = dayLabel(ts);
  return d === 'Today' ? timeLabel(ts) : d;
};

type Tab = 'unread' | 'mentions';

function UnreadRow({ s, row, index, onOpen, onAck }: { s: SbState; row: InboxRow; index: number; onOpen: () => void; onAck: () => void }) {
  const p = usePalette();
  const { hover, pressed, bind } = useHover();
  const { channel: c, guild: g } = row;
  const other = c.recipients[0];
  const title = g ? c.name ?? 'channel' : dmTitle(c);
  return (
    <view
      {...bind}
      className={`SbInboxRow ${hover ? 'Row-hover' : ''} ${pressed ? 'Pressed-row' : ''} ${mo('enter-row')}`}
      style={{ animationDelay: `${Math.min(index, 10) * 18}ms` }}
      bindtap={onOpen}
    >
      {g ? (
        <Avatar id={g.id} label={g.name} src={s.images[`g:${g.id}`]} size={32} room />
      ) : (
        <Avatar id={other?.id ?? c.id} label={title} src={other ? s.images[`u:${other.id}`] : null} size={32} />
      )}
      <view className="SbInboxMain">
        <view className="SbInboxTitleRow">
          {g ? (
            s.images[`ci:${c.id}`] ? (
              <image src={s.images[`ci:${c.id}`]} mode="aspectFill" className="SbInboxChanIcon" />
            ) : (
              <Icon name={c.kind >= 10 && c.kind <= 12 ? 'thread' : 'hash'} color={p.text3} size={13} />
            )
          ) : null}
          <text className={`SbInboxName ${g ? '' : 'SbInboxName-dm'} L1`} text-maxline="1">
            {title}
          </text>
        </view>
        <text className="SbInboxSub L1" text-maxline="1">
          {g ? g.name : c.kind === 3 ? 'Group message' : 'Direct message'}
          {` · ${row.unread >= 50 ? '50+' : row.unread} new`}
        </text>
      </view>
      {row.mentions ? (
        <view className={`Count SbInboxCount ${mo('enter-badge')}`}>
          <text className="CountText">{row.mentions > 99 ? '99+' : row.mentions}</text>
        </view>
      ) : null}
      <view className="SbInboxAck" catchtap={onAck} accessibility-element accessibility-label={`Mark ${title} as read`}>
        <text className="SbInboxAckText">Mark read</text>
      </view>
    </view>
  );
}

function MentionRow({ s, m, render, onJump }: { s: SbState; m: SbMsg; render: (t: string) => string; onJump: () => void }) {
  const { hover, pressed, bind } = useHover();
  const g = s.guilds.find((x) => x.channels?.some((c) => c.id === m.channel));
  const c = g ? g.channels?.find((x) => x.id === m.channel) : s.dms.find((d) => d.id === m.channel);
  const where = g ? `#${c?.name ?? 'channel'} · ${g.name}` : c ? dmTitle(c) : 'A channel you left';
  const name = memberName(s, g?.id, m.author);
  return (
    <view {...bind} className={`SbPin SbInboxHit ${hover ? 'Row-hover' : ''} ${pressed ? 'Pressed-row' : ''}`} bindtap={onJump}>
      <view className="SbPinHead">
        <Avatar id={m.author.id} label={name} src={s.images[`u:${m.author.id}`]} size={20} />
        <text className="SbPinName L1" text-maxline="1">
          {name}
        </text>
        <text className="SbSearchWhere L1" text-maxline="1">
          {where}
        </text>
        <text className="SbTime">{when(m.ts)}</text>
      </view>
      <text className="SbPinText" text-maxline="3">
        {m.content ? render(m.content) : m.attachments.length ? `📎 ${m.attachments[0].filename}` : "A message Arkta can't show here"}
      </text>
    </view>
  );
}

/**
 * The inbox panel. `full`: phones (the whole screen); otherwise a panel above the account row.
 */
export function InboxPanel({
  s,
  full,
  exiting,
  render,
  onClose,
  onOpen,
  onJump,
  onAck,
  onAckAll,
  onMentions,
}: {
  s: SbState;
  full: boolean;
  exiting: boolean;
  render: (t: string) => string;
  onClose: () => void;
  onOpen: (row: InboxRow) => void;
  onJump: (channelId: string, messageId: string) => void;
  onAck: (rows: InboxRow[]) => void;
  onAckAll: (rows: InboxRow[]) => void;
  /** Load mentions: the first page (null), or older than this message. */
  onMentions: (before: string | null) => void;
}) {
  const p = usePalette();
  const rows = inboxUnread(s);
  const [tab, setTab] = useState<Tab>(rows.length || s.mentionList ? 'unread' : 'mentions');
  const list = s.mentionList;
  useEffect(() => {
    if (tab === 'mentions' && !list) onMentions(null);
  }, [tab]);
  const msgs = list?.messages;
  return (
    <view className={`SbInbox ${full ? 'SbInbox-full' : ''} ${exiting ? mo(full ? 'exit-slide' : 'exit-pop') : mo(full ? 'enter-slide' : 'enter-pop')}`} catchtap={() => {}}>
      <view className="SbPinsHead SbInboxHead">
        <Icon name="bell" color={p.text2} size={15} />
        <text className="SbPinsTitle SbInboxTitle">Inbox</text>
        {tab === 'unread' && rows.length ? (
          <view className="SbInboxAll" bindtap={() => onAckAll(rows)}>
            <Icon name="checks" color={p.accent} size={14} />
            <text className="SbInboxAllText">Mark all read</text>
          </view>
        ) : null}
        <IconBtn icon="x" title="Close" onTap={onClose} />
      </view>
      <view className="SbInboxTabs">
        <Tabs
          value={tab}
          onChange={setTab}
          options={[
            { value: 'unread', label: rows.length ? `Unread · ${rows.length}` : 'Unread' },
            { value: 'mentions', label: 'Mentions' },
          ]}
        />
      </view>
      {tab === 'unread' ? (
        rows.length === 0 ? (
          <view className="SbInboxEmpty">
            <Icon name="check" color={p.ok} size={22} />
            <text className="SbInboxEmptyTitle">You're all caught up</text>
            <text className="SbPinsEmpty SbInboxEmptyText">Channels with new messages show up here.</text>
          </view>
        ) : (
          <scroll-view className="SbInboxList" scroll-orientation="vertical">
            {rows.map((r, i) => (
              <UnreadRow key={r.channel.id} s={s} row={r} index={i} onOpen={() => onOpen(r)} onAck={() => onAck([r])} />
            ))}
            <view className="ListPad" />
          </scroll-view>
        )
      ) : list?.error ? (
        <text className="SbPinsEmpty SbTopText-err">{list.error}</text>
      ) : !msgs ? (
        <view className="SbPinsEmptyRow">
          <Spinner size={12} />
          <text className="SbPinsEmpty">Loading mentions…</text>
        </view>
      ) : msgs.length === 0 ? (
        <view className="SbInboxEmpty">
          <Icon name="at" color={p.text3} size={22} />
          <text className="SbInboxEmptyTitle">No mentions yet</text>
          <text className="SbPinsEmpty SbInboxEmptyText">Messages that mention you, @everyone or one of your roles show up here.</text>
        </view>
      ) : (
        <scroll-view className="SbInboxList" scroll-orientation="vertical">
          {msgs.map((m) => (
            <MentionRow key={m.key} s={s} m={m} render={render} onJump={() => m.id && m.channel && onJump(m.channel, m.id)} />
          ))}
          {!list!.done ? (
            <view className="SbInboxMore">
              {list!.more ? <Spinner size={12} /> : <Btn label="Load older" kind="plain" onTap={() => onMentions(msgs[msgs.length - 1]?.id ?? null)} />}
            </view>
          ) : null}
          <view className="ListPad" />
        </scroll-view>
      )}
    </view>
  );
}
