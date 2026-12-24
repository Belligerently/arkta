// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { steady } from './steady';
import { Avatar, Collapse, Field, Icon, IconBtn, Spinner, mo, useHover, usePalette, DragBar } from './ui';
import type { ConnState } from './xmpp';
import type { ContactRequest, Invite, Row } from './model';

const SHOW_LABEL: Record<string, string> = { online: 'Online', away: 'Away', xa: 'Away for a while', dnd: 'Do not disturb' };

const STATE_LABEL: Record<ConnState, string> = {
  disconnected: 'Offline',
  connecting: 'Connecting…',
  online: 'Online',
  reconnecting: 'Reconnecting…',
};

const ConvoRow = steady(ConvoRowView);
function ConvoRowView({
  row,
  active,
  avatar,
  index,
  onTap,
}: {
  row: Row;
  active: boolean;
  avatar?: string | null;
  /** Position in its section, for the staggered entrance. */
  index: number;
  onTap: () => void;
}) {
  const p = usePalette();
  const { hover, pressed, bind } = useHover();
  const idle = row.kind === 'room' && row.roomStatus !== 'joined' && row.roomStatus !== 'joining';
  // Bold for anything new; a number only for what pings you (DMs, your nick).
  const unread = row.unread > 0;
  const pings = row.mentions > 0;
  const label = [
    row.title,
    row.kind === 'room' ? 'room' : 'person',
    pings ? `${row.mentions} new for you` : unread ? 'unread messages' : '',
    idle ? 'not joined' : '',
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <view
      {...bind}
      className={`Row ${active ? 'Row-active' : hover ? 'Row-hover' : ''} ${pressed ? 'Pressed-row' : ''} ${mo('enter-row')}`}
      style={{ animationDelay: `${Math.min(index, 10) * 24}ms` }}
      bindtap={onTap}
      accessibility-element
      accessibility-label={label}
    >
      <view style={{ opacity: idle && !active ? 0.55 : 1 }}>
        <Avatar id={row.id} label={row.title} src={avatar} size={24} room={row.kind === 'room'} show={row.show} ring={active ? p.rowActive : undefined} />
      </view>
      <text
        className={`RowTitle ${unread ? 'RowTitle-unread' : ''} ${idle ? 'RowTitle-idle' : ''} ${active ? 'RowTitle-active' : ''} L1`}
        text-maxline="1"
      >
        {row.title}
      </text>
      {row.roomStatus === 'joining' ? <Spinner size={11} /> : null}
      {row.roomStatus === 'error' ? <Icon name="alert" color={p.danger} size={13} /> : null}
      {pings ? (
        <view className={`Count ${mo('enter-badge')}`}>
          <text className="CountText">{row.mentions > 99 ? '99+' : row.mentions}</text>
        </view>
      ) : null}
    </view>
  );
}

function Section({
  title,
  rows,
  active,
  avatars,
  empty,
  addLabel,
  onAdd,
  onOpen,
  open,
  onToggle,
}: {
  title: string;
  rows: Row[];
  active: string | null;
  avatars: Record<string, string | null>;
  empty: string;
  addLabel: string;
  onAdd: () => void;
  onOpen: (r: Row) => void;
  /** Saved across launches (App's `collapsed` list). */
  open: boolean;
  onToggle: () => void;
}) {
  const p = usePalette();
  const head = useHover();
  // While shut, still show that something inside is waiting, like Spacebar's collapsed categories.
  const shutPings = open ? 0 : rows.reduce((n, r) => n + r.mentions, 0);
  const shutUnread = !open && rows.some((r) => r.unread > 0);
  return (
    <view className="Section">
      <view {...head.bind} className="SectionHead">
        <view
          className="SectionToggle"
          bindtap={onToggle}
          accessibility-element
          accessibility-label={`${title}, ${rows.length}, ${open ? 'expanded' : 'collapsed'}`}
        >
          <text className={`SectionTitle ${shutUnread ? 'SectionTitle-unread' : ''}`}>{title.toUpperCase()}</text>
          {rows.length ? <text className="SectionCount">{rows.length}</text> : null}
          {shutPings ? (
            <view className={`Count SectionPings ${mo('enter-badge')}`}>
              <text className="CountText">{shutPings > 99 ? '99+' : shutPings}</text>
            </view>
          ) : null}
          <view className={`SectionChevron ${open ? '' : 'SectionChevron-closed'}`}>
            <Icon name="chevronDown" color={head.hover ? p.text2 : 'transparent'} size={12} stroke={2.2} />
          </view>
        </view>
        <IconBtn icon="plus" size={22} onTap={onAdd} title={addLabel} color={head.hover ? p.text2 : p.text3} />
      </view>
      <Collapse open={open}>
        {() =>
          rows.length === 0 ? (
            <text className="SectionEmpty">{empty}</text>
          ) : (
            rows.map((r, i) => <ConvoRow key={r.id} row={r} index={i} active={active === r.id} avatar={avatars[r.id]} onTap={() => onOpen(r)} />)
          )
        }
      </Collapse>
    </view>
  );
}

/** A contact request: the same card as a room invite. */
function RequestCard({ req, offline, onAnswer }: { req: ContactRequest; offline: boolean; onAnswer: (accept: boolean) => void }) {
  const p = usePalette();
  return (
    <view className={`Invite ${mo('enter-drop')}`}>
      <view className="InviteTop">
        <Icon name="user" color={p.accent} size={14} />
        <text className="InviteText" text-maxline="2">
          <text className="InviteStrong">{req.jid}</text>
          {' wants to add you as a contact'}
        </text>
      </view>
      {req.status ? (
        <text className="InviteReason" text-maxline="2">
          “{req.status}”
        </text>
      ) : null}
      <view className="InviteActions" style={offline ? { opacity: 0.5 } : undefined}>
        <view className="InviteBtn" bindtap={() => !offline && onAnswer(false)} accessibility-element accessibility-label={`Deny ${req.jid}`}>
          <text className="InviteBtnText">Deny</text>
        </view>
        <view
          className="InviteBtn InviteBtn-primary"
          bindtap={() => !offline && onAnswer(true)}
          accessibility-element
          accessibility-label={`Accept ${req.jid}`}
        >
          <text className="InviteBtnText InviteBtnText-primary">Accept</text>
        </view>
      </view>
    </view>
  );
}

function InviteCard({
  inv,
  title,
  offline,
  onJoin,
  onDismiss,
}: {
  inv: Invite;
  title: string;
  offline: boolean;
  onJoin: () => void;
  onDismiss: () => void;
}) {
  const p = usePalette();
  return (
    <view className={`Invite ${mo('enter-drop')}`}>
      <view className="InviteTop">
        <Icon name="mail" color={p.accent} size={14} />
        <text className="InviteText" text-maxline="2">
          <text className="InviteStrong">{inv.from.split('@')[0]}</text>
          {' invited you to '}
          <text className="InviteStrong">{title}</text>
        </text>
      </view>
      {inv.reason ? (
        <text className="InviteReason" text-maxline="2">
          “{inv.reason}”
        </text>
      ) : null}
      <view className="InviteActions">
        <view className="InviteBtn" bindtap={onDismiss} accessibility-element accessibility-label={`Ignore invite to ${title}`}>
          <text className="InviteBtnText">Ignore</text>
        </view>
        {/* Joining needs a connection; offline it would only fail. */}
        <view
          className="InviteBtn InviteBtn-primary"
          style={offline ? { opacity: 0.5 } : undefined}
          bindtap={() => !offline && onJoin()}
          accessibility-element
          accessibility-label={offline ? `Join ${title} (offline)` : `Join ${title}`}
        >
          <text className="InviteBtnText InviteBtnText-primary">Join</text>
        </view>
      </view>
    </view>
  );
}

export const Sidebar = steady(SidebarView);
function SidebarView({
  width,
  rooms,
  people,
  invites,
  requests,
  onAnswerRequest,
  collapsed,
  onToggleCollapsed,
  active,
  avatars,
  query,
  onSearch,
  onOpen,
  onNewMessage,
  onJoinRoom,
  onInviteJoin,
  onInviteDismiss,
  me,
  myAvatar,
  conn,
  myShow = 'online',
  myStatus,
  onAccount,
  accountOpen,
  onSwitch,
  switchUnread,
  callBar,
}: {
  /** The call you're in, above your account. */
  callBar?: any;
  width: number;
  rooms: Row[];
  people: Row[];
  invites: Invite[];
  requests: ContactRequest[];
  onAnswerRequest: (jid: string, accept: boolean) => void;
  /** Saved collapsed sections: `x:rooms`, `x:people`. */
  collapsed: string[];
  onToggleCollapsed: (key: string) => void;
  active: string | null;
  avatars: Record<string, string | null>;
  query: string;
  onSearch: (q: string) => void;
  onOpen: (r: Row) => void;
  onNewMessage: () => void;
  onJoinRoom: () => void;
  onInviteJoin: (i: Invite) => void;
  onInviteDismiss: (i: Invite) => void;
  me: string;
  myAvatar?: string | null;
  conn: ConnState;
  /** Your chosen availability and status message (shown while online). */
  myShow?: string;
  myStatus?: string | null;
  onAccount: () => void;
  accountOpen: boolean;
  /** Switch to the Spacebar screens (the mirror of the rail's XMPP button there). */
  onSwitch: () => void;
  /** Mentions and DMs waiting on Spacebar. */
  switchUnread: number;
}) {
  const p = usePalette();
  const acct = useHover();
  const sw = useHover();
  const dot = conn !== 'online' ? (conn === 'disconnected' ? p.text3 : p.away) : myShow === 'dnd' ? p.danger : myShow === 'online' ? p.ok : p.away;
  const stateText = conn === 'online' ? myStatus || SHOW_LABEL[myShow] || 'Online' : STATE_LABEL[conn];
  const searching = query.trim().length > 0;
  return (
    <view className="Sidebar" style={{ width: `${width}px` }}>
      <view className="SidebarTop">
        <DragBar className="DragFill DragFill-r40" />
        <IconBtn icon="compose" onTap={onNewMessage} title="New conversation" />
      </view>
      <view className="SidebarSearch">
        <Field quiet icon="search" placeholder="Search" onInput={onSearch} />
      </view>
      <scroll-view className="SidebarList SwipeScroll" scroll-orientation="vertical">
        {requests.map((r) => (
          <RequestCard key={`req-${r.jid}`} req={r} offline={conn !== 'online'} onAnswer={(ok) => onAnswerRequest(r.jid, ok)} />
        ))}
        {invites.map((i) => (
          <InviteCard
            key={i.room}
            inv={i}
            offline={conn !== 'online'}
            title={i.room.split('@')[0]}
            onJoin={() => onInviteJoin(i)}
            onDismiss={() => onInviteDismiss(i)}
          />
        ))}
        <Section
          title="Rooms"
          rows={rooms}
          active={active}
          avatars={avatars}
          empty={searching ? 'No matching rooms' : 'Join a room to see it here'}
          addLabel="Join a room"
          onAdd={onJoinRoom}
          onOpen={onOpen}
          open={!collapsed.includes('x:rooms')}
          onToggle={() => onToggleCollapsed('x:rooms')}
        />
        <Section
          title="People"
          rows={people}
          active={active}
          avatars={avatars}
          empty={searching ? 'No matching people' : 'Your contacts appear here'}
          addLabel="New message"
          onAdd={onNewMessage}
          onOpen={onOpen}
          open={!collapsed.includes('x:people')}
          onToggle={() => onToggleCollapsed('x:people')}
        />
        <view className="ListPad" />
      </scroll-view>
      {callBar ?? null}
      <view className="SideFoot">
      <view
        {...sw.bind}
        className={`RailSwitch SideSwitch ${sw.hover ? 'RailSwitch-hover' : ''} ${sw.pressed ? 'Pressed-icon' : ''}`}
        bindtap={onSwitch}
        accessibility-element
        accessibility-label={switchUnread ? 'Switch to Spacebar, new mentions' : 'Switch to Spacebar'}
      >
        <Icon name="hash" color={sw.hover ? p.text : p.text2} size={15} />
        <text className="RailSwitchText">SPACEBAR</text>
        {switchUnread ? <view className={`SideSwitchDot ${mo('enter-badge')}`} /> : null}
      </view>
      <view
        {...acct.bind}
        className={`Account SideFootAccount ${acct.hover || accountOpen ? 'Account-hover' : ''} ${acct.pressed ? 'Pressed-row' : ''}`}
        bindtap={onAccount}
        accessibility-element
        accessibility-label={`Account menu, ${me || 'not signed in'}, ${stateText}`}
      >
        <Avatar id={me || '?'} src={myAvatar} size={26} />
        <view className="AccountInfo">
          <text className="AccountName L1" text-maxline="1">
            {me.split('@')[0] || 'Not signed in'}
          </text>
          <view className="AccountState">
            <view className="StateDot" style={{ backgroundColor: dot }} />
            <text className="AccountStateText L1" text-maxline="1">{stateText}</text>
          </view>
        </view>
        <Icon name="chevronUpDown" color={p.text3} size={14} />
      </view>
      </view>
    </view>
  );
}
