// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Spacebar screens: a guild rail, the channel list, and a flat message view.
// Same theme and motion as the XMPP screens, laid out the way Spacebar
// (Discord-style) communities are organised: guilds → categories → channels.

import { steady } from './steady';
import { useEffect, useMainThreadRef, useMemo, useRef, useState, type MainThreadRef } from '@lynx-js/react';
import { Backdrop, Collapse, Scrim, ScrimLayer, heldTitle, Avatar, Btn, Checkbox, Dock, Field, Icon, IconBtn, ToolBtn, GLIDE_MS, useAppended, useSlow, useStickToBottom, useWindow, useSettled, OPEN_MESSAGES, Spinner, Tabs, mo, usePresence, useHover, usePalette, DragBar, isCompact, IS_MOBILE, VAULT, VAULT_SHORT, screenWidth, isTouch, ActionSheet, DEVICE, MONO, framed, useBackClose, type SheetAction } from './ui';
import { Composer, ComposerBar } from './Conversation';
import { viewImage, viewerReady } from './viewer';
import { SLIDE, barEnter, claimProps, groupClaimProps, hideKeyboard, useSwipe, type Claim, type GestureProps } from './gestures';
import type { MainThread } from '@lynx-js/types';
import { MenuItem, Toasts } from './Overlays';
import {
  copyText,
  glyphs,
  hue,
  openUrl,
  pickSbFiles,
  sendSbFiles,
  dropSbFiles,
  timeLabel,
  type Command,
  type ConnState,
  type SavedSbAccount,
  type SbAttachment,
  type SbChannel,
  type SbEmbed,
  type SbGuild,
  type SbListEntry,
  type SbRelationship,
  type SbRole,
  type SbSticker,
  type SbUser,
  type Show,
} from './xmpp';
import {
  HOME,
  P,
  REL,
  can,
  canIn,
  canHigh,
  MANAGE_THREADS,
  applyMentions,
  typedMentions,
  mentionCandidates,
  CREATE_PUBLIC_THREADS,
  PIN_MESSAGES,
  MODERATE_MEMBERS,
  canHighGuild,
  idCmp,
  toWire,
  canSend,
  channelGroups,
  dmAvatar,
  VOICE,
  channelTitle,
  dmTitle,
  isImage,
  isThread,
  looksLikeUsername,
  MEMBER_PAGE,
  memberGroups,
  myTopRole,
  onlineCount,
  memberName,
  memberRoles,
  readable,
  readableParts,
  memberPerms,
  mentionsYou,
  ackTarget,
  totalMentions,
  type InboxRow,
  type TextPart,
  relationshipWith,
  iconRole,
  inkClass,
  isSelfDm,
  memberTotal,
  nameInk,
  num,
  onlineAll,
  profileBadges,
  roleInk,
  rolePaint,
  roleColor,
  sbTimeline,
  sizeLabel,
  threadsOf,
  typingLine,
  typingNames,
  mentionsIn,
  myStatus,
  imageOnly,
  linkShownAsImage,
  unreadIn,
  userName,
  userTag,
  type SbAction,
  type SbMsg,
  type SbState,
  SEARCH_PAGE,
  emojiOnly,
  overwriteName,
  applyEmoji,
  emojiHints,
  sbPlace,
  type EmojiHint,
  findPerson,
  isMuted,
  isSpoiler,
  parseDay,
  unreadRows,
  customLabel,
  railEntries,
  type RailEntry,
  type SearchFilters,
} from './sbmodel';
import { ChannelSheet, ConfirmSheet, JoinSheet, NameSheet, RoleEditor, RolePicker, SheetFrame } from './SbSheets';
import { Pick, BansTab, DevicesSheet, EmojiTab, FileTray, GifPicker, GuildPictures, InviteOptions, InvitesTab, NoteBox, NotifySheet, PollSheet, ProfileEditor, ReactorsSheet, TimeoutSheet, slowLabel, type Draft } from './SbExtras';
import { FriendsPage } from './SbFriends';
import { ArrangeSheet, FolderTile, folderColor, folderId, folderName, saveServers, type ArrangePage } from './SbServers';
import { atRest, backAtRest, markAtRest, boxAtRest, useRailDrag, type RailDrag } from './raildrag';
import { dropped, joined, railRows } from './railorder';
import { accountPlace } from './SbAccount';
import { StatusSheet, atLabel } from './SbStatus';
import { CallBar, VoiceChannel, VoiceSheet, voiceCtl, type AudioChoice, type VoiceCtl } from './SbVoice';
import { CallBtn } from './calls';
import { InboxPanel } from './SbInbox';
import { Markdown, MdLine, linkHost, mdInline, type MdCtx } from './Md';
import { EmojiHints } from './EmojiHints';
import { emojiGroups, emojiQuery, findEmoji, withEmoji, type StdEmoji } from './emoji';

const STATE_LABEL: Record<ConnState, string> = {
  disconnected: 'Offline',
  connecting: 'Connecting…',
  online: 'Online',
  reconnecting: 'Reconnecting…',
};

/** Only for guild initials on the rail; people get their role colour. */
function nameColor(id: string, dark: boolean) {
  return dark ? `hsl(${hue(id)}, 55%, 72%)` : `hsl(${hue(id)}, 50%, 36%)`;
}

const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

/** Spacebar presence → the avatar's presence dot. */
function showOf(status?: string): Show | undefined {
  if (!status) return undefined;
  if (status === 'online') return 'online';
  if (status === 'idle') return 'away';
  if (status === 'dnd') return 'dnd';
  return 'offline';
}

/** Snowflake → creation time (ms). */
function snowflakeMs(id: string): number {
  try {
    return Number(BigInt(id) >> 22n) + 1420070400000;
  } catch {
    return 0;
  }
}

function dateLabel(ms: number): string {
  if (!ms) return '';
  return new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function guildOf(s: SbState, channelId: string | null): SbGuild | undefined {
  if (!channelId) return undefined;
  return s.guilds.find((g) => g.channels?.some((c) => c.id === channelId));
}

// ---------------------------------------------------------------- rail

const RailItem = steady(RailItemView);
function RailItemView({
  id,
  label,
  src,
  icon,
  active,
  unread,
  mentions,
  index,
  onTap,
  onHold,
  still,
  lit,
}: {
  /** Held down: its menu is open. */
  lit?: boolean;
  id: string;
  label: string;
  src?: string | null;
  icon?: 'chat' | 'at';
  active: boolean;
  /** Any unread: the white pip. */
  unread: number;
  /** Mentions and DMs: the number badge. */
  mentions: number;
  index: number;
  onTap: () => void;
  onHold?: () => void;
  /** Just dropped here: no entrance. */
  still?: boolean;
}) {
  const p = usePalette();
  const { hover, pressed, bind } = useHover();
  const on = active || hover;
  const letters = label
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => glyphs(w, 1))
    .join('')
    .toUpperCase();
  return (
    <view className={`RailSlot ${still ? '' : mo('enter-row')}`} style={{ animationDelay: `${Math.min(index, 10) * 24}ms` }}>
      <view className={`RailPip ${active ? 'RailPip-on' : unread ? 'RailPip-unread' : hover ? 'RailPip-hover' : ''}`} />
      <view
        {...bind}
        className={`RailBtn ${on || lit ? 'RailBtn-on' : ''} ${active ? 'RailBtn-active' : ''} ${pressed ? 'Pressed-icon' : ''}`}
        bindtap={onTap}
        bindlongpress={onHold}
        accessibility-element
        accessibility-label={label}
      >
        {src ? (
          <image src={src} mode="aspectFill" className={`RailImg ${on || lit ? 'RailImg-on' : ''}`} />
        ) : icon ? (
          <Icon name={icon} color={active ? p.onAccent : p.text} size={19} />
        ) : (
          <text className={`RailLetters ${active ? 'RailLetters-active' : ''}`} style={active ? undefined : { color: nameColor(id, p.dark) }}>
            {letters || '?'}
          </text>
        )}
        {lit ? <view className="RailHeld" /> : null}
      </view>
      {mentions && !active ? (
        <view className={`RailBadge ${mo('enter-badge')}`}>
          <text className="CountText">{mentions > 99 ? '99+' : mentions}</text>
        </view>
      ) : null}
    </view>
  );
}

/** A folder of servers: a tile that opens to show them. */
const RailFolder = steady(RailFolderView);
function RailFolderView({ s, folder, open, index, at, drag, landed, onToggle, onView, onHold, onHoldGuild, lit }: { /** What is held down, as `s:<server>` or `f:<folder>`. */ lit: string | null; /** Its row on the bar (railorder.ts). */ at: number; drag: RailDrag; /** Servers dropped somewhere: they do not come in again. */ landed: string[]; s: SbState; folder: Extract<RailEntry, { kind: 'folder' }>; open: boolean; index: number; onToggle: () => void; onView: (id: string) => void; onHold?: () => void; onHoldGuild?: (id: string) => void }) {
  const p = usePalette();
  const { hover, pressed, bind } = useHover();
  const color = folderColor(folder.color, p.accent);
  const inside = folder.guilds.some((g) => g.id === s.view);
  const unread = folder.guilds.reduce((n, g) => n + unreadIn(s, g.id), 0);
  const mentions = folder.guilds.reduce((n, g) => n + mentionsIn(s, g.id), 0);
  return (
    <view className="RailFolder" style={boxAtRest(drag.turn)}>
      {open ? <view className={`RailFolderBg ${mo('enter-fade')}`} style={{ backgroundColor: `${color}33`, ...backAtRest(drag.turn) }} /> : null}
      <view className="RailRow" style={atRest(drag.turn)} {...drag.row(at)}>
      <view className="RailMerge" style={markAtRest(drag.turn)} />
      <view className={`RailSlot ${landed.includes(`f${folder.id}`) ? '' : mo('enter-row')}`} style={{ animationDelay: `${Math.min(index, 10) * 24}ms` }}>
        {open ? null : <view className={`RailPip ${inside ? 'RailPip-on' : unread ? 'RailPip-unread' : hover ? 'RailPip-hover' : ''}`} />}
        <view
          {...bind}
          className={`RailBtn RailFolderBtn ${pressed ? 'Pressed-icon' : ''}`}
          style={{ backgroundColor: open ? 'transparent' : `${color}33` }}
          bindtap={onToggle}
          bindlongpress={onHold}
          accessibility-element
          accessibility-label={`Folder ${folderName(folder)}, ${open ? 'open' : 'closed'}`}
        >
          {open ? <Icon name="folder" color={color} size={22} /> : <FolderTile s={s} guilds={folder.guilds} size={44} />}
          {lit === `f:${folder.id}` ? <view className="RailHeld" /> : null}
        </view>
        {mentions && !open ? (
          <view className={`RailBadge ${mo('enter-badge')}`}>
            <text className="CountText">{mentions > 99 ? '99+' : mentions}</text>
          </view>
        ) : null}
      </view>
      </view>
      {open
        ? folder.guilds.map((g, i) => (
            <view key={g.id} className="RailRow" style={atRest(drag.turn)} {...drag.row(at + 1 + i)}>
            <view className="RailMerge" style={markAtRest(drag.turn)} />
            <RailItem lit={lit === `s:${g.id}`} still={landed.includes(g.id)} id={g.id} label={g.name} src={s.images[`g:${g.id}`]} active={s.view === g.id} unread={unreadIn(s, g.id)} mentions={mentionsIn(s, g.id)} index={i} onTap={() => onView(g.id)} onHold={onHoldGuild && (() => onHoldGuild(g.id))} />
            </view>
          ))
        : null}
    </view>
  );
}

const Rail = steady(RailView);
function RailView({ s, onArrange, held, onView, onSwitch, onAdd, onDiscover, xmppUnread, openFolders, onFolder, onHold, lit }: { /** What is held down, as `s:<server>` or `f:<folder>`. */ lit: string | null; s: SbState; onView: (id: string) => void; onSwitch: () => void; onAdd: () => void; onDiscover: () => void; xmppUnread: number; /** Open folders, as `f:<id>` (kept on this device). */ openFolders: string[]; onFolder: (key: string) => void; /** Held down: a server, or a folder. */ onHold: (at: ArrangePage) => void; /** Dragged into a new order. */ onArrange: (next: RailEntry[]) => void; held: MainThreadRef<boolean> }) {
  const p = usePalette();
  const sw = useHover();
  const add = useHover();
  const find = useHover();
  const entries = railEntries(s.guilds, s.settings?.folders);
  const rows = railRows(entries, (id) => openFolders.includes(`f:${id}`));
  // Kept: one that lost its mark would come in again at the next drop.
  const [landed, setLanded] = useState<string[]>([]);
  const holdRow = (i: number) => {
    const r = rows[i];
    if (r) onHold(r.folder ? { at: 'folder', id: Number(r.id) } : { at: 'server', id: r.id });
  };
  const drag = useRailDrag({
    // Not before your list has come from the instance: a new one would replace it.
    on: !!s.settings && rows.length > 1,
    touch: isTouch(),
    rows,
    held,
    onDrop: (i, to) => {
      if (to.gap === i && to.home === rows[i].home) return;
      setLanded((l) => (l.includes(rows[i].id) ? l : [...l, rows[i].id]));
      onArrange(dropped(entries, rows, i, to));
    },
    onJoin: (i, onto) => {
      const id = folderId();
      setLanded((l) => [...l, rows[i].id, rows[onto].id, `f${id}`]);
      onArrange(joined(entries, rows, i, onto, id));
    },
    onHold: holdRow,
  });
  // With a finger, the menu opens when it lets go: until then it may turn into a drag.
  const taps = !(isTouch() && s.settings && rows.length > 1);
  let row = 0;
  return (
    <view className="SbRail">
      <view className={`SbRailTop ${framed() ? 'SbRailTop-phone' : ''}`}>
        <DragBar className="DragFill" />
      </view>
      <RailItem id={HOME} label="Direct messages" icon="chat" active={s.view === HOME} unread={unreadIn(s, HOME)} mentions={mentionsIn(s, HOME)} index={0} onTap={() => onView(HOME)} />
      <view className="RailSep" />
      <scroll-view className="RailList SwipeScroll" scroll-orientation="vertical" bounces={isTouch()} {...drag.list}>
        {entries.map((e, i) => {
          const at = row;
          row += rows[at].span;
          return e.kind === 'folder' ? (
            <RailFolder
              key={`f${e.id}`}
              s={s}
              folder={e}
              open={openFolders.includes(`f:${e.id}`)}
              index={i + 1}
              at={at}
              drag={drag}
              landed={landed}
              lit={lit}
              onToggle={() => onFolder(`f:${e.id}`)}
              onView={onView}
              onHold={taps ? () => onHold({ at: 'folder', id: e.id }) : undefined}
              onHoldGuild={taps ? (id) => onHold({ at: 'server', id }) : undefined}
            />
          ) : (
            <view key={e.guild.id} className="RailRow" style={atRest(drag.turn)} {...drag.row(at)}>
            <view className="RailMerge" style={markAtRest(drag.turn)} />
            <RailItem
              lit={lit === `s:${e.guild.id}`}
              still={landed.includes(e.guild.id)}
              id={e.guild.id}
              label={e.guild.name}
              src={s.images[`g:${e.guild.id}`]}
              active={s.view === e.guild.id}
              unread={unreadIn(s, e.guild.id)}
              mentions={mentionsIn(s, e.guild.id)}
              index={i + 1}
              onTap={() => onView(e.guild.id)}
              onHold={taps ? () => onHold({ at: 'server', id: e.guild.id }) : undefined}
            />
            </view>
          );
        })}
        <view className="RailSlot">
          <view className="RailPip" />
          <view {...add.bind} className={`RailBtn RailAdd ${add.hover ? 'RailAdd-on' : ''} ${add.pressed ? 'Pressed-icon' : ''}`} bindtap={onAdd}>
            <Icon name="plus" color={add.hover ? p.onAccent : p.ok} size={20} stroke={2.2} />
          </view>
        </view>
        <view className="RailSlot">
          <view className="RailPip" />
          <view {...find.bind} className={`RailBtn RailAdd ${find.hover ? 'RailAdd-on' : ''} ${find.pressed ? 'Pressed-icon' : ''}`} bindtap={onDiscover} accessibility-element accessibility-label="Discover servers">
            <Icon name="compass" color={find.hover ? p.onAccent : p.ok} size={20} />
          </view>
        </view>
      </scroll-view>
      <view className="RailSep" />
      <view {...sw.bind} className={`RailSwitch ${sw.hover ? 'RailSwitch-hover' : ''} ${sw.pressed ? 'Pressed-icon' : ''}`} bindtap={onSwitch}>
        <Icon name="at" color={sw.hover ? p.text : p.text2} size={15} />
        <text className="RailSwitchText">XMPP</text>
        {xmppUnread ? <view className={`SideSwitchDot ${mo('enter-badge')}`} /> : null}
      </view>
    </view>
  );
}

// ---------------------------------------------------------------- channel list

const ChanRow = steady(ChanRowView, { bags: ['threads'] });
function ChanRowView({
  label,
  icon,
  avatar,
  active,
  unread,
  index,
  onTap,
  onSettings,
  thread,
  badge,
  threads,
  img,
  muted,
  onMenu,
  held,
  still,
}: {
  /** It unfolds with its list: no entrance of its own. */
  still?: boolean;
  /** Held down: its menu is open. */
  held?: boolean;
  /** Muted: dimmed, with no unread mark (mentions still show). */
  muted?: boolean;
  /** Long press, or the dots on hover: mark as read, notifications, … */
  onMenu?: () => void;
  label: string;
  icon?: 'hash' | 'info' | 'thread' | 'users';
  /** The channel's own icon (an image), in place of the # icon. */
  img?: string | null;
  avatar?: { id: string; src?: string | null };
  active: boolean;
  unread: number;
  index: number;
  onTap: () => void;
  /** Manage Channels: a gear on hover. */
  onSettings?: () => void;
  /** Indented under its parent channel. */
  thread?: boolean;
  /** The number badge: mentions, DM messages, or pending friend requests. */
  badge?: number;
  /** This channel has threads: a toggle to show or hide them. */
  threads?: { count: number; open: boolean; onToggle: () => void };
}) {
  const p = usePalette();
  const { hover, pressed, bind } = useHover();
  const count = badge ?? 0;
  if (muted) unread = 0;
  unread = unread || count;
  return (
    <view
      {...bind}
      className={`Row SbChan ${thread ? 'SbChan-thread' : ''} ${held ? 'Row-held' : active ? 'Row-active' : hover ? 'Row-hover' : ''} ${pressed ? 'Pressed-row' : ''} ${still ? '' : mo('enter-row')}`}
      style={{ ...(still ? {} : { animationDelay: `${Math.min(index, 12) * 18}ms` }), ...(muted && !active ? { opacity: 0.55 } : {}) }}
      bindtap={onTap}
      bindlongpress={onMenu}
    >
      {avatar ? (
        <Avatar id={avatar.id} label={label} src={avatar.src} size={24} ring={active ? p.rowActive : undefined} />
      ) : img ? (
        <image src={img} mode="aspectFill" className={`SbChanIcon ${active || unread ? '' : 'SbChanIcon-quiet'}`} />
      ) : (
        <Icon name={icon ?? 'hash'} color={active || unread ? p.text : p.text3} size={15} />
      )}
      <text className={`RowTitle ${avatar ? '' : 'SbChanTitle'} ${unread ? 'RowTitle-unread' : ''} ${active ? 'RowTitle-active' : ''} ${!active && !unread ? 'SbChanTitle-quiet' : ''} L1`} text-maxline="1">
        {label}
      </text>
      {onMenu && hover && !isTouch() ? (
        <view className="SbChanGear" catchtap={onMenu} accessibility-element accessibility-label={`More for ${label}`}>
          <Icon name="more" color={p.text2} size={13} />
        </view>
      ) : muted ? (
        <view className="SbChanGear">
          <Icon name="bellOff" color={p.text3} size={12} />
        </view>
      ) : null}
      {onSettings && (hover || active) ? (
        <view className="SbChanGear" catchtap={onSettings}>
          <Icon name="settings" color={p.text2} size={13} />
        </view>
      ) : null}
      {threads ? (
        <view className={`SbThreadToggle ${threads.open ? '' : 'SbThreadToggle-shut'}`} catchtap={threads.onToggle}>
          {threads.open ? null : <text className="SbThreadToggleText">{threads.count}</text>}
          <view className={`SectionChevron ${threads.open ? '' : 'SectionChevron-closed'}`}>
            <Icon name="chevronDown" color={p.text3} size={11} />
          </view>
        </view>
      ) : null}
      {count ? (
        <view className={`Count ${mo('enter-badge')}`}>
          <text className="CountText">{count > 99 ? '99+' : count}</text>
        </view>
      ) : unread && !active ? (
        <view className={`SbUnreadDot ${mo('enter-badge')}`} />
      ) : null}
    </view>
  );
}


/** Guild name (opens the server menu) with its banner underneath. */
function GuildHead({ s, guild, open, onTap }: { s: SbState; guild: SbGuild; open: boolean; onTap: () => void }) {
  const p = usePalette();
  const { hover, pressed, bind } = useHover();
  const banner = s.images[`gb:${guild.id}`];
  return (
    <view className="SbGuildHeadWrap">
      <view {...bind} className={`SbGuildHead ${hover || open ? 'SbGuildHead-on' : ''} ${pressed ? 'Pressed-row' : ''}`} bindtap={onTap}>
        <text className="SbSideTitle L1" text-maxline="1">
          {guild.name}
        </text>
        <view className={`SbGuildChevron ${open ? 'SbGuildChevron-open' : ''}`}>
          <Icon name="chevronDown" color={p.text2} size={13} />
        </view>
      </view>
      {banner ? (
        <view className={`SbBanner ${mo('enter-fade')}`} bindtap={onTap}>
          <image src={banner} mode="aspectFill" className="SbBannerImg" />
        </view>
      ) : null}
    </view>
  );
}

const ChannelPane = steady(ChannelPaneView, { bags: ['ctl'], raw: ['otherBar'] });
function ChannelPaneView({
  s,
  otherBar,
  width,
  menuOpen,
  guildMenuOpen,
  onOpen,
  onMenu,
  onGuildMenu,
  onFriends,
  onChannelSettings,
  onCreateChannel,
  collapsed,
  onToggleCollapsed,
  onMedia,
  inboxOpen,
  onInbox,
  lit,
  onChanMenu,
  heldChan,
  ctl,
  onCall,
  onPerson,
}: {
  otherBar: (strip: boolean) => any;
  ctl: VoiceCtl;
  /** Show the call you're in. */
  onCall: () => void;
  onPerson: (id: string) => void;
  onChanMenu: (c: SbChannel) => void;
  /** The channel whose menu is open on a phone. */
  heldChan: string | null;
  s: SbState;
  /** The highlighted channel: the open one, or on phones the one you came back from. */
  lit: string | null;
  width: number;
  menuOpen: boolean;
  /** Ask the backend for an image (channel icons). */
  onMedia: (key: string, url: string) => void;
  inboxOpen: boolean;
  onInbox: () => void;
  guildMenuOpen: boolean;
  onOpen: (id: string) => void;
  onMenu: () => void;
  onGuildMenu: () => void;
  onFriends: () => void;
  onChannelSettings: (c: SbChannel) => void;
  onCreateChannel: (parentId: string | null) => void;
  /** Collapsed sections, saved across launches: `c:<category id>`, `t:<channel id>`. */
  collapsed: string[];
  onToggleCollapsed: (key: string) => void;
}) {
  const p = usePalette();
  const me = useHover();
  const guild = s.view === HOME ? null : s.guilds.find((g) => g.id === s.view) ?? null;
  const manage = guild ? can(s, guild, null, P.MANAGE_CHANNELS) : false;
  const incoming = Object.values(s.relationships).filter((r) => r.kind === REL.INCOMING).length;
  const all = useMemo(() => (guild ? channelGroups(guild, s, true) : []), [guild, s.members, s.me]);
  const quiet = (id: string) => isMuted(s, id, s.view);
  // "Hide muted channels": gone unless open or naming you.
  const groups =
    guild && s.notify[guild.id]?.hide_muted
      ? all.map((g) => ({ ...g, channels: g.channels.filter((c) => !quiet(c.id) || lit === c.id || !!s.chans[c.id]?.mentions) })).filter((g) => g.channels.length)
      : all;
  const shutSet = useMemo(() => new Set(collapsed), [collapsed]);
  // Your own status; without a connection, how that is going (the text beside it says so).
  const mine = myStatus(s);
  const dot = s.conn === 'online' ? (mine === 'online' ? p.ok : mine === 'idle' ? p.away : mine === 'dnd' ? p.dnd : p.text3) : s.conn === 'disconnected' ? p.text3 : p.away;
  const bell = useHover();
  const pings = totalMentions(s);
  // Channel icons: fetched when their server is opened (the backend skips ones it has).
  useEffect(() => {
    for (const c of guild?.channels ?? []) if (c.icon) onMedia(`ci:${c.id}`, `chicon:${c.icon}`);
  }, [guild?.id, guild?.channels]);
  const unreadHere = (id: string) => (s.chans[id]?.unread ?? 0) > 0 && id !== s.active && !quiet(id);
  let i = 0;
  return (
    <view className="Sidebar SbSide" style={{ width: `${width}px` }}>
      {/* The window buttons sit in this strip; the title goes below them. */}
      <view className={`SbSideTop ${framed() ? 'SbSideTop-phone' : ''}`}>
        <DragBar className="DragFill" />
      </view>
      {guild ? (
        <GuildHead s={s} guild={guild} open={guildMenuOpen} onTap={onGuildMenu} />
      ) : (
        <view className="SbGuildHead">
          <text className="SbSideTitle L1" text-maxline="1">
            Direct messages
          </text>
        </view>
      )}
      <scroll-view key={s.view} className={`SidebarList SwipeScroll ${mo('enter-swap')}`} scroll-orientation="vertical">
        {guild ? (
          guild.channels == null ? (
            <view className="SbSideNote">
              <Spinner size={12} />
              <text className="SectionEmpty">Loading channels…</text>
            </view>
          ) : groups.length === 0 ? (
            <view>
              <text className="SectionEmpty">{all.length ? 'Every channel here is muted and hidden. Change that under Notifications in the server menu.' : 'No channels you can see here.'}</text>
              {manage ? (
                <view className="SbSideAction">
                  <Btn label="Create a channel" kind="plain" icon="plus" onTap={() => onCreateChannel(null)} />
                </view>
              ) : null}
            </view>
          ) : (
            groups.map((g) => {
              const key = g.category?.id ?? '_';
              const shut = shutSet.has(`c:${key}`);
              return (
                <view key={key} className="Section">
                  {g.category ? (
                    <view className="SectionHead">
                      <view className={`SectionToggle ${heldChan && heldChan === g.category.id ? 'Row-held' : ''}`} bindtap={() => onToggleCollapsed(`c:${key}`)} bindlongpress={() => onChanMenu(g.category!)}>
                        {s.images[`ci:${g.category.id}`] ? <image src={s.images[`ci:${g.category.id}`]} mode="aspectFill" className="SbCatIcon" /> : null}
                        <text className="SectionTitle L1" text-maxline="1">
                          {(g.category.name ?? '').toUpperCase()}
                        </text>
                        <view className={`SectionChevron ${shut ? 'SectionChevron-closed' : ''}`}>
                          <Icon name="chevronDown" color={p.text3} size={11} />
                        </view>
                      </view>
                      {manage ? (
                        <view className="SectionAdd" bindtap={() => onChannelSettings(g.category!)}>
                          <Icon name="settings" color={p.text3} size={11} />
                        </view>
                      ) : null}
                      {manage ? (
                        <view className="SectionAdd" bindtap={() => onCreateChannel(g.category!.id)}>
                          <Icon name="plus" color={p.text3} size={12} />
                        </view>
                      ) : null}
                    </view>
                  ) : null}
                  {g.channels.map((c) => {
                    if (c.kind === VOICE) {
                      const inIt = s.call?.channelId === c.id;
                      return (
                        <Collapse key={c.id} open={!shut || inIt}>
                          {() => <VoiceChannel s={s} guild={guild} channel={c} shut={false} onJoin={() => ctl.join(guild, c)} onOpen={onCall} onPerson={onPerson} onMenu={() => onChanMenu(c)} held={heldChan === c.id} onSettings={manage ? () => onChannelSettings(c) : undefined} />}
                        </Collapse>
                      );
                    }
                    const all = threadsOf(guild, c.id);
                    // Hidden threads (the open thread always stays visible). A shut category hides them all.
                    const shutT = shut || shutSet.has(`t:${c.id}`);
                    // Hidden threads still count toward the parent's bold name and badge.
                    const hiddenUnread = shutT ? all.reduce((n, t) => n + (unreadHere(t.id) ? s.chans[t.id].unread : 0), 0) : 0;
                    const hiddenPings = shutT ? all.reduce((n, t) => n + (t.id === s.active ? 0 : s.chans[t.id]?.mentions ?? 0), 0) : 0;
                    // A shut category still shows the open channel and channels with something unread.
                    const stays = !shut || lit === c.id || all.some((t) => t.id === lit) || !!((quiet(c.id) ? s.chans[c.id]?.mentions : s.chans[c.id]?.unread) ?? 0) || !!hiddenUnread || !!hiddenPings;
                    const at = i;
                    i += stays ? 1 + (shutT ? all.filter((t) => t.id === lit).length : all.length) : 0;
                    return (
                      <view key={c.id} className="SbChanGroup">
                        <Collapse open={stays}>
                          {(still) => (
                            <ChanRow
                              still={still}
                              label={c.name ?? 'channel'}
                              icon={c.kind === 5 ? 'info' : 'hash'}
                              img={c.icon ? s.images[`ci:${c.id}`] : null}
                              active={lit === c.id}
                              unread={(s.chans[c.id]?.unread ?? 0) + hiddenUnread}
                              badge={(s.chans[c.id]?.mentions ?? 0) + hiddenPings}
                              index={at}
                              onTap={() => onOpen(c.id)}
                              muted={quiet(c.id)}
                              onMenu={() => onChanMenu(c)}
                              held={heldChan === c.id}
                              onSettings={manage ? () => onChannelSettings(c) : undefined}
                              threads={all.length && !shut ? { count: all.length, open: !shutT, onToggle: () => onToggleCollapsed(`t:${c.id}`) } : undefined}
                            />
                          )}
                        </Collapse>
                        {all.map((t, n) => (
                          <Collapse key={t.id} open={!shutT || t.id === lit}>
                            {(still) => (
                              <ChanRow
                                still={still}
                                label={t.name ?? 'thread'}
                                icon="thread"
                                img={t.icon ? s.images[`ci:${t.id}`] : null}
                                thread
                                active={lit === t.id}
                                unread={s.chans[t.id]?.unread ?? 0}
                                badge={s.chans[t.id]?.mentions ?? 0}
                                index={at + 1 + n}
                                onTap={() => onOpen(t.id)}
                                muted={quiet(t.id)}
                                onMenu={() => onChanMenu(t)}
                                held={heldChan === t.id}
                              />
                            )}
                          </Collapse>
                        ))}
                      </view>
                    );
                  })}
                </view>
              );
            })
          )
        ) : (
          <view className="Section">
            <ChanRow label="Friends" icon="users" active={!lit} unread={0} badge={incoming} index={i++} onTap={onFriends} />
            <view className="SectionHead SbDmHead">
              <text className="SectionTitle">DIRECT MESSAGES</text>
            </view>
            {s.dms.length === 0 ? <text className="SectionEmpty SbSideEmpty">No direct messages yet. Conversations people start with you show up here.</text> : null}
            {s.dms.map((c) => (
              <ChanRow
                key={c.id}
                label={dmTitle(c)}
                avatar={dmAvatar(s, c)}
                active={lit === c.id}
                unread={s.chans[c.id]?.unread ?? 0}
                badge={quiet(c.id) ? 0 : s.chans[c.id]?.mentions ?? 0}
                index={i++}
                onTap={() => onOpen(c.id)}
                muted={quiet(c.id)}
                onMenu={() => onChanMenu(c)}
                held={heldChan === c.id}
              />
            ))}
          </view>
        )}
        <view className="ListPad" />
      </scroll-view>
      <CallBar s={s} ctl={ctl} onOpen={onCall} />
      {otherBar(false)}
      <view {...me.bind} className={`Account ${me.hover || menuOpen ? 'Account-hover' : ''} ${me.pressed ? 'Pressed-row' : ''}`} bindtap={onMenu}>
        <Avatar id={s.me?.id ?? '?'} label={userName(s.me)} src={s.me ? s.images[`u:${s.me.id}`] : null} size={26} />
        <view className="AccountInfo">
          <text className="AccountName L1" text-maxline="1">
            {userName(s.me)}
          </text>
          <view className="AccountState">
            <view className="StateDot" style={{ backgroundColor: dot }} />
            <text className="AccountStateText L1" text-maxline="1">
              {s.conn === 'online' ? s.instance : STATE_LABEL[s.conn]}
            </text>
          </view>
        </view>
        <view
          {...bell.bind}
          className={`SbBell ${bell.hover || inboxOpen ? 'SbBell-on' : ''} ${bell.pressed ? 'Pressed-icon' : ''}`}
          catchtap={onInbox}
          accessibility-element
          accessibility-label={pings ? `Inbox, ${pings} mentions` : 'Inbox'}
        >
          <Icon name="bell" color={bell.hover || inboxOpen ? p.text : p.text2} size={17} />
          {pings ? (
            <view className={`SbBellCount ${mo('enter-badge')}`}>
              <text className="SbBellCountText">{pings > 99 ? '99+' : pings}</text>
            </view>
          ) : null}
        </view>
        <Icon name="chevronUpDown" color={p.text3} size={14} />
      </view>
    </view>
  );
}

// ---------------------------------------------------------------- messages

const FRESH_MS = 4000;

/** System messages (joins, pins, boosts…) as one sentence. */
const SYSTEM: Record<number, (name: string, content: string) => string> = {
  1: (n) => `${n} added someone to the group.`,
  2: (n) => `${n} removed someone from the group.`,
  3: (n) => `${n} started a call.`,
  4: (n, c) => (c ? `${n} renamed the channel to ${c}.` : `${n} renamed the channel.`),
  5: (n) => `${n} changed the channel icon.`,
  6: (n) => `${n} pinned a message to this channel.`,
  7: (n) => `${n} joined the server.`,
  8: (n) => `${n} boosted the server.`,
  9: (n) => `${n} boosted the server to level 1.`,
  10: (n) => `${n} boosted the server to level 2.`,
  11: (n) => `${n} boosted the server to level 3.`,
  12: (n, c) => (c ? `${n} followed ${c} in this channel.` : `${n} followed a channel here.`),
  18: (n, c) => (c ? `${n} started a thread: ${c}` : `${n} started a thread.`),
};

export const isSystem = (kind?: number) => !!kind && kind in SYSTEM;

/** Quick reactions offered on hover. */
const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🎉', '👀', '✅'];

/** What a message line needs to act on its channel. */
interface MsgCtx {
  /** Phones: the message whose tools a long press opened, and how to change it. */
  held?: string | null;
  onHold?: (key: string | null) => void;
  s: SbState;
  channelId: string;
  guild?: SbGuild;
  /** Add reactions, send, delete others' messages, start threads. */
  canReact: boolean;
  canWrite: boolean;
  canManage: boolean;
  canThread: boolean;
  /** Add +1 to an existing reaction (needs only Read Message History). */
  canReactExisting: boolean;
  editing: string | null;
  /** These three take the state from the one drawing, so it is drawn again when names change. */
  render: (t: string, s: SbState) => string;
  /** Message text with mentions highlighted (tap a person to see their profile). */
  /** `size`: the text's size class when it isn't a message's own (a heading). */
  rich: (t: string, s: SbState, size?: string) => any;
  /** Open a link; `masked` when its text hides where it goes, which is asked first. */
  onLink: (url: string, masked: boolean) => void;
  /** A link to a channel or message you can see here: its name, and how to go there. */
  place: MdCtx['place'];
  /** Whether a message mentions you (its group is highlighted). */
  ping: (m: SbMsg, s: SbState) => boolean;
  onReply: (m: SbMsg) => void;
  onEdit: (m: SbMsg) => void;
  onDelete: (m: SbMsg) => void;
  onReact: (m: SbMsg, emoji: string, emojiId: string | null | undefined, add: boolean) => void;
  onThread: (m: SbMsg) => void;
  onOpenThread: (id: string, name: string) => void;
  onVote: (m: SbMsg, answerIds: string[]) => void;
  /** Pin or unpin (needs Pin Messages). */
  canPin: boolean;
  onPin: (m: SbMsg) => void;
  /** Show a message: scroll to it, loading the page around it if needed. */
  onJump: (id: string) => void;
  /** The message just jumped to (briefly highlighted). */
  flash: string | null;
  /** A message that failed to send: send it again, or remove it. */
  onRetry: (m: SbMsg) => void;
  onDiscard: (m: SbMsg) => void;
  media: (key: string, url: string, alt?: string) => void;
  /** Open the full emoji picker for this message. */
  onMoreEmoji: (m: SbMsg) => void;
  /** Show who reacted. */
  onReactors: (m: SbMsg, emoji: string) => void;
  /** Phones: lets a swipe left on a message reply to it (see gestures.tsx). */
  claim?: MainThreadRef<Claim>;
}

/** A custom emoji's image, fetched from the instance's CDN the first time it shows. */
function EmojiImg({ s, media, id, name, size }: { s: SbState; media: (key: string, url: string) => void; id: string; name: string; size: number }) {
  const k = `e:${id}`;
  const data = s.images[k];
  const missing = data === undefined;
  useEffect(() => {
    if (missing) media(k, `emoji:${id}`);
  }, [k, missing]);
  if (data) return <image src={data} mode="aspectFit" accessibility-label={`:${name}:`} style={{ width: `${size}px`, height: `${size}px` }} />;
  if (data === '') return <text className="SbEmojiAlt">:{name}:</text>;
  return <view style={{ width: `${size}px`, height: `${size}px` }} />;
}

/** Emoji picked since Arkta started, newest first. */
const recent: { name: string; id: string | null }[] = [];
function used(name: string, id: string | null) {
  const i = recent.findIndex((r) => r.name === name && r.id === id);
  if (i >= 0) recent.splice(i, 1);
  recent.unshift({ name, id });
  recent.length = Math.min(recent.length, 40);
}

/** A custom emoji in running text (its name until the picture is here). */
function InlineEmoji({ s, media, id, name }: { s: SbState; media: (key: string, url: string) => void; id: string; name: string }) {
  const k = `e:${id}`;
  const data = s.images[k];
  const missing = data === undefined;
  useEffect(() => {
    if (missing) media(k, `emoji:${id}`);
  }, [k, missing]);
  return data ? <image src={data} mode="aspectFit" className="SbInlineEmoji" /> : <text>:{name}:</text>;
}

/** Every emoji to react with or write: this server's own, then your other servers' (writing only), then common ones by group. */
function EmojiPicker({ preview, s, guild, media, onPick: pick, onClose, others, plain }: { preview?: string; s: SbState; /** No servers' own emoji. */ plain?: boolean; guild?: SbGuild; media: (key: string, url: string) => void; onPick: (emoji: string, id: string | null) => void; onClose: () => void; others?: boolean }) {
  const p = usePalette();
  const onPick = (name: string, id: string | null) => {
    used(name, id);
    pick(name, id);
  };
  const elsewhere = others ? s.guilds.filter((g) => g.id !== guild?.id).flatMap((g) => g.emojis ?? []) : [];
  const [start] = useState(() => recent.filter((e) => !plain || !e.id));
  const own = guild?.emojis ?? [];
  const tabs = [...(start.length ? ['Recent'] : []), ...(own.length ? ['Server'] : []), ...(elsewhere.length ? ['Other servers'] : []), ...emojiGroups().map((g) => g.label)];
  const [tab, setTab] = useState(tabs[0]);
  const custom = tab === 'Other servers' ? elsewhere : own;
  const isCustom = tab === 'Server' || tab === 'Other servers';
  // A server can have hundreds: show them a page at a time so they aren't all fetched at once.
  const [shown, setShown] = useState(96);
  const group = emojiGroups().find((g) => g.label === tab);
  // Looking one up by name shows matches from everywhere instead of a tab.
  const [query, setQuery] = useState(preview?.includes('sbfind') ? 'cat' : '');
  const found = useMemo(() => (query ? (plain ? findEmoji(query, 60).map((e) => ({ name: e.names[0], emoji: e.emoji }) as EmojiHint) : emojiHints(query, others ? s.guilds : guild ? [guild] : [], guild?.id, 60)) : []), [query]);
  // The new tab comes in from its side.
  const moved = useRef(0);
  const pickTab = (next: typeof tab) => {
    if (next === tab) return;
    moved.current = tabs.indexOf(next) - tabs.indexOf(tab);
    setTab(next);
    setShown(96);
  };
  return (
    <view className="SbEmojiPicker" catchtap={() => {}}>
      <view className="SbEmojiTabs">
        <scroll-view className="SbEmojiTabScroll" scroll-orientation="horizontal">
          <view className="SbEmojiTabRow">
            {tabs.map((t) => (
              <view key={t} className={`SbEmojiTab ${tab === t ? 'SbEmojiTab-on' : ''}`} bindtap={() => pickTab(t)}>
                <text className={`SbEmojiTabText ${tab === t ? 'SbEmojiTabText-on' : ''}`}>{t === 'Server' ? guild?.name ?? 'Server' : t}</text>
              </view>
            ))}
          </view>
        </scroll-view>
        <IconBtn icon="x" title="Close" size={26} onTap={onClose} />
      </view>
      <view className="SbEmojiFind">
        <Field id="sb-emoji-q" icon="search" placeholder="Search emoji" defaultValue={query} onInput={(v) => setQuery(v.trim().toLowerCase().replace(/^:|:$/g, '').replace(/\s+/g, '_'))} />
      </view>
      <scroll-view
        key={query ? 'find' : tab}
        className={`SbEmojiGrid ${!query && moved.current ? mo(moved.current > 0 ? 'enter-tab-right' : 'enter-tab-left') : ''}`}
        scroll-orientation="vertical"
        lower-threshold={300}
        bindscrolltolower={() => (query ? 0 : isCustom ? custom.length : group?.list.length ?? 0) > shown && setShown(shown + 96)}
      >
        <view className="SbEmojiWrap">
          {query
            ? found.map((h) => (
                <view key={h.id ?? h.emoji} className="SbEmojiCell" accessibility-element accessibility-label={`:${h.name}:`} bindtap={() => onPick(h.emoji ?? h.name, h.id ?? null)}>
                  {h.emoji ? <text className="SbEmojiCellText">{h.emoji}</text> : <EmojiImg s={s} media={media} id={h.id!} name={h.name} size={26} />}
                </view>
              ))
            : tab === 'Recent'
            ? start.map((e) => (
                <view key={`${e.name}${e.id}`} className="SbEmojiCell" bindtap={() => onPick(e.name, e.id)}>
                  {e.id ? <EmojiImg s={s} media={media} id={e.id} name={e.name} size={26} /> : <text className="SbEmojiCellText">{e.name}</text>}
                </view>
              ))
            : isCustom
            ? custom.slice(0, shown).map((e) => (
                <view key={e.id} className="SbEmojiCell" accessibility-element accessibility-label={`:${e.name}:`} bindtap={() => onPick(e.name, e.id)}>
                  <EmojiImg s={s} media={media} id={e.id} name={e.name} size={26} />
                </view>
              ))
            : (group?.list ?? []).slice(0, shown).map((e: StdEmoji) => (
                <view key={e.emoji} className="SbEmojiCell" accessibility-element accessibility-label={`:${e.names[0]}:`} bindtap={() => onPick(e.emoji, null)}>
                  <text className="SbEmojiCellText">{e.emoji}</text>
                </view>
              ))}
        </view>
        {query && !found.length ? <text className="SbEmojiNone">{`No emoji called “${query}”.`}</text> : null}
      </scroll-view>
      {isCustom && !query ? (
        <view className="SbEmojiFoot">
          <Icon name="info" color={p.text3} size={11} />
          <text className="SbEmojiFootText">{custom.length} custom emoji in {tab === 'Server' ? guild?.name ?? 'this server' : 'your other servers'}</text>
        </view>
      ) : null}
    </view>
  );
}

/** An image the backend fetches from the instance (attachment or embed). */
function MediaImage({
  ctx,
  k,
  url,
  w,
  h,
  name,
  open,
  alt,
  play,
  spoiler,
}: {
  /** Covered until tapped. */
  spoiler?: boolean;
  ctx: MsgCtx;
  k: string;
  url: string;
  w?: number | null;
  h?: number | null;
  name?: string;
  open?: string | null;
  /** Where else the picture is, if `url` gives nothing. */
  alt?: string;
  /** A video's still: a play button on top, and a tap opens `open`. */
  play?: boolean;
}) {
  const p = usePalette();
  const data = ctx.s.images[k];
  const [shown, setShown] = useState(!spoiler);
  // Also asks again if the image was dropped to save memory while this stayed on screen.
  const missing = data === undefined;
  useEffect(() => {
    if (missing) ctx.media(k, url, alt);
  }, [k, missing]);
  // It couldn't be loaded: a line with the link, not an empty box of the picture's size.
  if (data === '' && shown) return <NoPicture name={name} open={open ?? url} video={play} />;
  // Fit within 360×260, keeping the shape when the size is known.
  const ratio = w && h ? w / h : 16 / 10;
  // On a phone, no wider than the message column (the avatar takes about 80px).
  const cap = isCompact() && screenWidth() > 0 ? Math.max(120, Math.min(360, screenWidth() - 92)) : 360;
  let bw = Math.min(cap, w ?? cap);
  let bh = bw / ratio;
  if (bh > 260) {
    bh = 260;
    bw = bh * ratio;
  }
  bw = Math.max(80, Math.round(bw));
  bh = Math.max(60, Math.round(bh));
  return (
    <view
      className="SbMedia"
      style={{ width: `${bw}px`, height: `${bh}px` }}
      bindtap={!shown ? () => setShown(true) : play && open ? () => openUrl(open) : data && viewerReady() ? () => viewImage({ src: data, url: open ?? url, name }) : open ? () => openUrl(open) : undefined}
    >
      {!shown ? (
        <view className="SbMediaNote" accessibility-element accessibility-label="Spoiler, tap to show">
          <Icon name="eyeOff" color={p.text2} size={15} />
          <text className="SbMediaNoteText SbMediaCover">SPOILER</text>
        </view>
      ) : data ? (
        <image src={data} mode="aspectFill" className={`SbMediaImg ${mo('enter-fade')}`} />
      ) : (
        <view className="SbMediaNote">
          <Spinner size={12} />
        </view>
      )}
      {play ? (
        <view className="SbPlay">
          <Icon name="play" color="#ffffff" size={22} />
        </view>
      ) : null}
    </view>
  );
}

function NoPicture({ name, open, video }: { name?: string; open?: string | null; video?: boolean }) {
  const p = usePalette();
  const { hover, bind } = useHover();
  return (
    <view {...bind} className={`SbNoPic ${hover && open ? 'SbNoPic-hover' : ''}`} bindtap={open ? () => openUrl(open) : undefined} accessibility-element accessibility-label={`${video ? 'Video' : 'Picture'} that didn't load${name ? `, ${name}` : ''}`}>
      <Icon name="alert" color={p.text3} size={13} />
      <text className="SbNoPicText L1" text-maxline="1">
        {`${video ? 'Video' : 'Picture'} didn't load${name ? ` · ${name}` : ''}`}
      </text>
      {open ? <Icon name="external" color={hover ? p.text : p.text3} size={12} /> : null}
    </view>
  );
}

/** A sticker: its picture, or its name when there is none to show. */
function Sticker({ st, ctx }: { st: SbSticker; ctx: MsgCtx }) {
  const p = usePalette();
  const k = `st:${st.id}`;
  const data = ctx.s.images[k];
  const ask = data === undefined && !st.drawn;
  useEffect(() => {
    if (ask) ctx.media(k, `sticker:${st.id}`);
  }, [k, ask]);
  if (st.drawn || data === '')
    return (
      <view className="SbSticker">
        <Icon name="sparkle" color={p.text2} size={12} />
        <text className="SbStickerText">Sticker: {st.name}</text>
      </view>
    );
  return (
    <view className="SbStickerPic" accessibility-element accessibility-label={`Sticker: ${st.name}`}>
      {data ? <image src={data} mode="aspectFit" className={`SbStickerImg ${mo('enter-fade')}`} /> : <Spinner size={12} />}
    </view>
  );
}

function Embed({ e, ctx, k }: { e: SbEmbed; ctx: MsgCtx; k: string }) {
  const p = usePalette();
  const host = e.url ? e.url.replace(/^https?:\/\//i, '').split(/[/?#]/)[0] : undefined;
  if (imageOnly(e) && !e.provider) {
    return <MediaImage ctx={ctx} k={k} url={e.image!} alt={e.image_alt} w={e.width} h={e.height} name={host} open={e.url ?? e.image} play={e.video && !!e.url} />;
  }
  const blocked = e.media && !e.image && !e.thumb;
  const side = e.thumb ? <SideThumb ctx={ctx} k={`${k}:t`} url={e.thumb} alt={e.thumb_alt} open={e.url} /> : null;
  return (
    <view className={`SbEmbed ${e.video ? 'SbEmbed-video' : ''}`} style={{ borderLeftColor: e.color ? hex(e.color) : p.text3 }}>
      <view className="SbEmbedRow">
        <view className="SbEmbedBody">
          {e.provider ? (
            <text className="SbEmbedProvider L1" text-maxline="1">
              {e.provider}
            </text>
          ) : null}
          {e.author ? (
            <text className="SbEmbedAuthor L1" text-maxline="1">
              {e.author}
            </text>
          ) : null}
          {e.title ? (
            <text className={`SbEmbedTitle ${e.url ? 'SbEmbedTitle-link' : ''}`} bindtap={e.url ? () => openUrl(e.url!) : undefined}>
              {e.url ? ctx.render(e.title, ctx.s) : mdInline(e.title, mdCtx(ctx))}
            </text>
          ) : null}
          {e.url && !e.title && !e.description ? (
            <text className="SbEmbedUrl" text-maxline="2" bindtap={() => openUrl(e.url!)}>
              {e.url}
            </text>
          ) : null}
          {e.description ? <Md text={e.description} ctx={ctx} cls="SbEmbedText" /> : null}
          {e.fields.map((f, i) => (
            <view key={i} className="SbEmbedField">
              <text className="SbEmbedFieldName">{ctx.render(f.name, ctx.s)}</text>
              <Md text={f.value} ctx={ctx} cls="SbEmbedText" />
            </view>
          ))}
        </view>
        {side}
      </view>
      {e.image ? (
        <view className="SbEmbedMedia">
          <MediaImage ctx={ctx} k={k} url={e.image} alt={e.image_alt} w={e.width} h={e.height} name={host} open={e.url ?? e.image} play={e.video && !!e.url} />
        </view>
      ) : blocked ? (
        <text className="SbEmbedNote">{e.video ? 'Video' : 'Picture'} from another site. Arkta loads these only from {ctx.s.instance} and GIF services; Settings › Privacy & security can allow any site.</text>
      ) : null}
      {e.footer ? (
        <text className="SbEmbedFoot" text-maxline="2">
          {e.footer}
        </text>
      ) : null}
    </view>
  );
}

/** A link preview's small picture, beside its text. */
function SideThumb({ ctx, k, url, alt, open }: { ctx: MsgCtx; k: string; url: string; alt?: string; open?: string | null }) {
  const data = ctx.s.images[k];
  const missing = data === undefined;
  useEffect(() => {
    if (missing) ctx.media(k, url, alt);
  }, [k, missing]);
  if (data === '') return null;
  return (
    <view className="SbEmbedThumb" bindtap={open ? () => openUrl(open) : undefined}>
      {data ? <image src={data} mode="aspectFill" className={`SbEmbedThumbImg ${mo('enter-fade')}`} /> : null}
    </view>
  );
}

function FileRow({ a }: { a: SbAttachment }) {
  const p = usePalette();
  const { hover, bind } = useHover();
  return (
    <view {...bind} className={`SbFile ${a.url ? 'SbFile-link' : ''} ${hover && a.url ? 'SbFile-hover' : ''}`} bindtap={a.url ? () => openUrl(a.url!) : undefined}>
      <Icon name="clip" color={p.text2} size={13} />
      <text className="SbFileName L1" text-maxline="1">
        {a.filename.replace(/^SPOILER_/, '')}
      </text>
      {isSpoiler(a) ? <text className="SbFileSize">spoiler</text> : null}
      <text className="SbFileSize">{sizeLabel(a.size)}</text>
      {a.url ? <Icon name="external" color={hover ? p.text : p.text3} size={12} /> : null}
    </view>
  );
}

function Poll({ m, ctx }: { m: SbMsg; ctx: MsgCtx }) {
  const p = usePalette();
  const poll = m.poll!;
  const total = poll.answers.reduce((n, a) => n + a.count, 0);
  const ended = !!poll.finalized || (!!poll.expires && poll.expires < Date.now());
  const vote = (id: string) => {
    if (ended || !m.id) return;
    const mine = poll.answers.filter((a) => a.me).map((a) => a.id);
    const next = poll.multi ? (mine.includes(id) ? mine.filter((x) => x !== id) : [...mine, id]) : mine.includes(id) ? [] : [id];
    ctx.onVote(m, next);
  };
  return (
    <view className="SbPoll">
      <view className="SbPollHead">
        <Icon name="poll" color={p.text2} size={13} />
        <text className="SbPollQ SbPollQ-head">{poll.question || 'Poll'}</text>
      </view>
      {poll.answers.map((a) => {
        const pct = total ? Math.round((a.count / total) * 100) : 0;
        return (
          <view key={a.id} className={`SbPollA ${a.me ? 'SbPollA-me' : ''} ${ended ? '' : 'SbPollA-live'}`} bindtap={() => vote(a.id)}>
            <view className="SbPollBar" style={{ width: `${pct}%` }} />
            <view className={`SbPollTick ${a.me ? 'SbPollTick-on' : ''}`}>{a.me ? <Icon name="check" color={p.onAccent} size={10} stroke={2.6} /> : null}</view>
            <text className="SbPollAText">{a.text}</text>
            <text className="SbPollCount">{total ? `${a.count} · ${pct}%` : ''}</text>
          </view>
        );
      })}
      <text className="SbEmbedNote">
        {total} {total === 1 ? 'vote' : 'votes'}
        {poll.multi ? ' · pick any' : ''}
        {ended ? ' · voting has ended' : poll.expires ? ` · ends ${new Date(poll.expires).toLocaleString()}` : ''}
      </text>
    </view>
  );
}

function Reactions({ m, ctx }: { m: SbMsg; ctx: MsgCtx }) {
  const list = m.reactions ?? [];
  if (!list.length) return null;
  return (
    <view className="SbReacts">
      {list.map((r) => (
        <view
          key={r.emoji_id ?? r.emoji}
          className={`SbReact ${r.me ? 'SbReact-me' : ''} ${mo('enter-badge')}`}
          catchlongpress={() => ctx.onReactors(m, r.emoji_id ? `${r.emoji}:${r.emoji_id}` : r.emoji)}
          bindtap={() => (r.me || ctx.canReactExisting) && m.id && ctx.onReact(m, r.emoji, r.emoji_id, !r.me)}
        >
          {r.emoji_id ? <EmojiImg s={ctx.s} media={ctx.media} id={r.emoji_id} name={r.emoji} size={16} /> : <text className="SbReactEmoji">{r.emoji}</text>}
          <text className={`SbReactCount ${r.me ? 'SbReactCount-me' : ''}`}>{r.count}</text>
        </view>
      ))}
    </view>
  );
}

/** Text pieces as inline text: mentions get their own colour; tapping a person opens them. */
function richNodes(parts: TextPart[], onUser?: (id: string) => void, emoji?: (id: string, name: string, key: number) => any, size = ''): any {
  if (!parts.some((x) => x.kind)) return parts.map((x) => x.text).join('');
  return parts.map((x, i) =>
    x.kind === 'emoji' ? (
      emoji ? emoji(x.id!, x.text.slice(1, -1), i) : x.text
    ) : x.kind ? (
      // A view in the line: Lynx draws a piece of text's own background with square corners.
      <view key={i} className={`SbPill ${size} ${IS_MOBILE ? "" : "SbPill-desk"}`} bindtap={x.kind === 'user' && onUser ? () => onUser(x.id!) : undefined}>
        <text className={`SbPillText ${size}`} text-maxline="1">
          {x.text}
        </text>
      </view>
    ) : (
      x.text
    )
  );
}


const mdCtx = (ctx: MsgCtx): MdCtx => ({ leaf: (t, size) => ctx.rich(t, ctx.s, size), plain: (t) => ctx.render(t, ctx.s), onLink: ctx.onLink, place: ctx.place });

/** Message (or embed) text with Spacebar's markdown. */
function Md({ text, ctx, cls }: { text: string; ctx: MsgCtx; cls: string }) {
  return <Markdown text={text} cls={cls} ctx={mdCtx(ctx)} />;
}

function Line({ m, ctx }: { m: SbMsg; ctx: MsgCtx }) {
  const p = usePalette();
  const fresh = useRef(Date.now() - m.ts < FRESH_MS).current;
  const { hover, bind } = useHover();
  const [picking, setPicking] = useState(false);
  const slow = useSlow(m.status === 'pending');
  const embeds = m.embeds ?? [];
  // Only emoji (custom ones as images, unicode ones as text): shown large.
  const jumbo = m.content && !m.attachments.length ? emojiOnly(m.content) : null;
  const text = m.content && !jumbo && !linkShownAsImage(m.content, embeds) ? m.content : '';
  const stickers = m.stickers ?? [];
  const empty = !text && !jumbo && !embeds.length && !stickers.length && !m.poll && !m.attachments.length;
  const live = m.status === 'sent' && !!m.id;
  const mineOrManage = m.own || ctx.canManage;
  const editing = ctx.editing === m.id;
  return (
    <view
      {...bind}
      {...claimProps(ctx.claim, m.key, live && ctx.canWrite)}
      catchlongpress={isTouch() && live ? () => ctx.onHold?.(m.key) : undefined}
      id={m.id ? `sbm-${m.id}` : undefined}
      className={`SbLine ${slow ? 'SbLine-pending' : ''} ${ctx.held === m.key ? (isTouch() ? 'SbLine-held' : 'SbLine-hover') : hover && live && !isTouch() ? 'SbLine-hover' : ''} ${editing ? 'SbLine-editing' : ''} ${ctx.flash && ctx.flash === m.id ? 'SbLine-flash' : ''} ${fresh ? mo('enter-fade') : ''}`}
    >
      {ctx.claim && live && ctx.canWrite ? (
        <view className="SwipeReply">
          <Icon name="reply" color={p.text2} size={18} />
        </view>
      ) : null}
      {m.forwarded ? (
        <view className="SbFwd">
          <Icon name="chevronRight" color={p.text3} size={11} />
          <text className="SbFwdText">Forwarded</text>
        </view>
      ) : null}
      {text ? <Md text={text} ctx={ctx} cls={`SbText ${m.status === 'failed' ? 'SbText-failed' : ''} ${m.forwarded ? 'SbText-fwd' : ''}`} /> : null}
      {jumbo ? (
        <view className="SbJumbo">
          {jumbo.map((e, i) => (
            <view key={i} className="SbJumboCell">
              {'id' in e ? (
                <EmojiImg s={ctx.s} media={ctx.media} id={e.id} name={e.name} size={jumbo.length > 9 ? 30 : 44} />
              ) : (
                <text className="SbJumboText" style={{ fontSize: jumbo.length > 9 ? '26px' : '38px', lineHeight: jumbo.length > 9 ? '32px' : '46px' }}>
                  {e.text}
                </text>
              )}
            </view>
          ))}
        </view>
      ) : null}
      {m.attachments.map((a, i) =>
        isImage(a) ? (
          <MediaImage key={a.id ?? i} ctx={ctx} k={`m:a:${a.id ?? `${m.key}-${i}`}`} url={a.url!} w={a.width} h={a.height} name={a.filename} open={a.url} spoiler={isSpoiler(a)} />
        ) : (
          <FileRow key={`${i}-${a.filename}`} a={a} />
        )
      )}
      {embeds.map((e, i) => (
        <Embed key={i} e={e} ctx={ctx} k={`m:e:${m.id ?? m.key}:${i}`} />
      ))}
      {m.poll ? <Poll m={m} ctx={ctx} /> : null}
      {stickers.map((st, i) => (
        <Sticker key={i} st={st} ctx={ctx} />
      ))}
      {m.thread ? (
        <view className="SbThreadChip" bindtap={() => ctx.onOpenThread(m.thread!.id, m.thread!.name)}>
          <Icon name="thread" color={p.accent} size={13} />
          <text className="SbThreadName L1" text-maxline="1">
            {m.thread.name}
          </text>
          <text className="SbThreadOpen">Open thread</text>
        </view>
      ) : null}
      <Reactions m={m} ctx={ctx} />
      {empty ? <text className="SbMeta">This message has content Arkta can't show yet.</text> : null}
      {m.status === 'failed' ? (
        <view className="SbFailedRow">
          <text className="SbMeta SbMeta-failed">not sent</text>
          {m.attachments.length ? null : (
            <text className="SbFailedAct" accessibility-label="Send again" bindtap={() => ctx.onRetry(m)}>
              Send again
            </text>
          )}
          <text className="SbFailedAct" accessibility-label="Remove this message" bindtap={() => ctx.onDiscard(m)}>
            Remove
          </text>
        </view>
      ) : m.edited || (m.status === 'pending' && m.attachments.length) ? (
        <text className="SbMeta">{m.status === 'pending' ? 'uploading…' : 'edited'}</text>
      ) : null}
      {(hover || picking) && live && !isTouch() ? (
        <view className={`SbTools ${mo('enter-fade')}`} catchtap={() => ctx.onHold?.(null)}>
          {picking ? (
            <>
              {QUICK.map((e) => (
                <ToolBtn key={e} emoji={e} label={`React ${e}`} onTap={() => (ctx.onReact(m, e, null, true), setPicking(false))} />
              ))}
              <ToolBtn icon="plus" size={14} label="More emoji" onTap={() => (ctx.onMoreEmoji(m), setPicking(false))} />
              <ToolBtn icon="x" size={14} label="Close" onTap={() => setPicking(false)} />
            </>
          ) : (
            <>
              {ctx.canReact ? (
                <ToolBtn icon="smile" label="React" onTap={() => setPicking(true)} />
              ) : null}
              {ctx.canWrite ? (
                <ToolBtn icon="reply" label="Reply" onTap={() => ctx.onReply(m)} />
              ) : null}
              {ctx.canThread && !m.thread ? (
                <ToolBtn icon="thread" label="Start thread" onTap={() => ctx.onThread(m)} />
              ) : null}
              {ctx.canPin && (m.kind ?? 0) !== 6 ? (
                <ToolBtn icon="pin" label={m.pinned ? 'Unpin' : 'Pin'} color={m.pinned ? p.accent : undefined} onTap={() => ctx.onPin(m)} />
              ) : null}
              {m.own && !m.poll ? (
                <ToolBtn icon="pencil" label="Edit" onTap={() => ctx.onEdit(m)} />
              ) : null}
              {mineOrManage ? (
                <ToolBtn icon="trash" label="Delete" color={p.danger} onTap={() => ctx.onDelete(m)} />
              ) : null}
              <ToolBtn icon="more" label="More" onTap={() => ctx.onHold?.(m.key)} />
            </>
          )}
        </view>
      ) : null}
    </view>
  );
}

function SysLine({ m, name, onProfile }: { m: SbMsg; name: string; onProfile: () => void }) {
  const p = usePalette();
  const say = SYSTEM[m.kind ?? 0] ?? ((n: string) => `${n} did something Arkta can't show yet.`);
  return (
    <view className={`SbSys ${mo('enter-fade')}`}>
      <view className="SbSysIcon">
        <Icon name={m.kind === 7 ? 'plus' : m.kind === 6 ? 'pin' : m.kind === 18 ? 'thread' : 'info'} color={m.kind === 7 ? p.ok : p.text2} size={13} />
      </view>
      <text className="SbSysText" bindtap={onProfile}>
        {say(name, m.content)}
      </text>
      <text className="SbTime">{timeLabel(m.ts)}</text>
    </view>
  );
}

/** Marks bots (and webhooks) beside their name. */
function BotTag({ s, u }: { s: SbState; u: SbUser | null | undefined }) {
  if (!u || !(u.bot || s.users[u.id]?.bot)) return null;
  return (
    <view className="SbBot" accessibility-element accessibility-label="Bot">
      <text className="SbBotText">BOT</text>
    </view>
  );
}

/** The icon of someone's role (a picture, or an emoji), beside their name. */
function RoleMark({ s, role }: { s: SbState; role: SbRole | undefined }) {
  const src = role?.icon ? s.images[`ri:${role.id}`] : null;
  if (!role || !(src || role.emoji)) return null;
  return src ? (
    <image src={src} mode="aspectFit" className="SbRoleMark" accessibility-label={`Role: ${role.name}`} />
  ) : (
    <text className="SbRoleEmoji" accessibility-label={`Role: ${role.name}`}>
      {role.emoji}
    </text>
  );
}

function Crown({ size = 13 }: { size?: number }) {
  return (
    <view className="SbCrown" accessibility-element accessibility-label="Owns this server">
      <Icon name="crown" color="#e0a021" size={size} stroke={2.2} />
    </view>
  );
}

const MsgGroup = steady(MsgGroupView, { bags: ['ctx'] });
function MsgGroupView({ ctx, author, msgs, onProfile }: { ctx: MsgCtx; author: SbUser; msgs: SbMsg[]; onProfile: (userId: string) => void }) {
  const p = usePalette();
  const { s, guild } = ctx;
  const name = memberName(s, guild?.id, author);
  const first = msgs[0];
  if (isSystem(first.kind)) return <SysLine m={first} name={name} onProfile={() => onProfile(author.id)} />;
  const mem = guild ? s.members[guild.id]?.[author.id] : undefined;
  const ink = nameInk(guild, mem);
  const reply = first.reply;
  const replyName = reply?.author ? memberName(s, guild?.id, reply.author) : null;
  const replyInk = reply?.author && guild ? nameInk(guild, s.members[guild.id]?.[reply.author.id]) : null;
  return (
    // Holding the name, the picture or the reply line is holding the first message.
    <view {...groupClaimProps(ctx.claim, first.key, ctx.canWrite)} catchlongpress={isTouch() && first.status === 'sent' && first.id ? () => ctx.onHold?.(first.key) : undefined} className={`SbGroup ${ctx.ping(first, s) ? 'SbGroup-ping' : ''}`}>
      {reply ? (
        <view className="SbReply" bindtap={reply.id ? () => ctx.onJump(reply.id!) : undefined} accessibility-element accessibility-label="Show the message this replies to">
          <view className="SbReplyHook" />
          {reply.author ? (
            <view catchtap={() => onProfile(reply.author!.id)}>
              <Avatar id={reply.author.id} label={replyName} src={s.images[`u:${reply.author.id}`]} size={16} />
            </view>
          ) : null}
          <text className={`SbReplyName${inkClass(replyInk)}`} style={replyInk ?? undefined} catchtap={reply.author ? () => onProfile(reply.author!.id) : undefined}>
            {replyName ?? 'Original message was deleted'}
          </text>
          <BotTag s={s} u={reply.author} />
          {reply.author ? (
            <text className="SbReplyText L1" text-maxline="1">
              {reply.content ? ctx.render(reply.content, s) : 'Click to see attachment'}
            </text>
          ) : null}
        </view>
      ) : null}
      <view className="SbGroupRow">
        <view className="SbGroupMain">
          <view className="SbGroupHead">
            <text className={`SbAuthor L1${inkClass(ink)}`} style={ink ?? { color: p.text }} text-maxline="1" bindtap={() => onProfile(author.id)}>
              {name}
            </text>
            <RoleMark s={s} role={iconRole(guild, mem)} />
            <BotTag s={s} u={author} />
            <text className="SbTime">{timeLabel(first.ts)}</text>
          </view>
          {msgs.map((m) => (
            <Line key={m.key} m={m} ctx={ctx} />
          ))}
        </view>
        {/* After the messages, which reach under it. */}
        <view className="SbGroupAvatar" bindtap={() => onProfile(author.id)}>
          <Avatar id={author.id} label={name} src={s.images[`u:${author.id}`]} size={34} />
        </view>
      </view>
    </view>
  );
}

const heightOf = (e: any): number => Number(e?.detail?.height ?? e?.params?.height ?? 0) || 0;

/** The channel's pinned messages, newest pin first. */
function PinsPanel({ s, ctx, pins, exiting, onClose, onJump }: { exiting: boolean; s: SbState; ctx: MsgCtx; pins: NonNullable<SbState['pins']>; onClose: () => void; onJump: (id: string) => void }) {
  const p = usePalette();
  const list = pins.messages;
  useBackClose(!exiting, onClose);
  return (
    <view className={`SbPins ${mo(exiting ? 'exit-pop' : 'enter-pop')}`}>
      <view className="SbPinsHead">
        <Icon name="pin" color={p.text2} size={14} />
        <text className="SbPinsTitle">Pinned messages</text>
        <IconBtn icon="x" title="Close" onTap={onClose} />
      </view>
      {pins.error ? (
        <text className="SbPinsEmpty SbTopText-err">{pins.error}</text>
      ) : !list ? (
        <view className="SbPinsEmptyRow">
          <Spinner size={12} />
          <text className="SbPinsEmpty">Loading pins…</text>
        </view>
      ) : list.length === 0 ? (
        <text className="SbPinsEmpty">No pinned messages here yet.{ctx.canPin ? isTouch() ? ' Hold a message and choose Pin message.' : ' Hover a message and choose the pin.' : ''}</text>
      ) : (
        <scroll-view className="SbPinsList" scroll-orientation="vertical">
          {list.map((m) => (
            <view key={m.key} className="SbPin">
              <view className="SbPinHead">
                <Avatar id={m.author.id} label={memberName(s, ctx.guild?.id, m.author)} src={s.images[`u:${m.author.id}`]} size={20} />
                <text className="SbPinName L1" text-maxline="1">
                  {memberName(s, ctx.guild?.id, m.author)}
                </text>
                <text className="SbTime">{timeLabel(m.ts)}</text>
              </view>
              <text className="SbPinText" text-maxline="3">
                {m.content ? ctx.render(m.content, s) : m.attachments.length ? `📎 ${m.attachments[0].filename}` : 'A message Arkta can\'t show here'}
              </text>
              <view className="SbPinActs">
                {m.id ? (
                  <text className="SbFailedAct SbPinAct" bindtap={() => onJump(m.id!)}>
                    Jump
                  </text>
                ) : null}
                {ctx.canPin && m.id ? (
                  <text className="SbFailedAct SbPinAct" bindtap={() => ctx.onPin({ ...m, pinned: true })}>
                    Unpin
                  </text>
                ) : null}
              </view>
            </view>
          ))}
        </scroll-view>
      )}
    </view>
  );
}

/** Search this server's messages; a result opens its channel at the message. */
function SearchPanel({ s, ctx, guild, channelId, onClose, onSearch, onOpen }: {
  s: SbState;
  ctx: MsgCtx;
  guild: SbGuild;
  channelId: string;
  onClose: () => void;
  onSearch: (query: string, offset: number, f: SearchFilters) => void;
  onOpen: (channel: string, id: string) => void;
}) {
  const p = usePalette();
  const q = s.search;
  const typed = useRef(q?.query ?? '');
  const [here, setHere] = useState(false);
  const [mine, setMine] = useState(false);
  const [oldest, setOldest] = useState(false);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState('');
  const from = useRef('');
  const days = useRef({ after: '', before: '' });
  const go = () => {
    const t = typed.current.trim();
    const f: SearchFilters = { channel: here ? channelId : null, mine, oldest };
    if (more && from.current.trim()) {
      f.author = findPerson(s, guild.id, from.current);
      if (!f.author) return setErr(`Arkta hasn't seen anyone called “${from.current.trim()}” here. Use their username.`);
    }
    if (more && days.current.after.trim()) {
      f.after = parseDay(days.current.after);
      if (!f.after) return setErr('Write dates as year-month-day, like 2026-12-23.');
    }
    if (more && days.current.before.trim()) {
      f.before = parseDay(days.current.before);
      if (!f.before) return setErr('Write dates as year-month-day, like 2026-12-23.');
    }
    if (!t && !f.author && !f.mine && !f.after && !f.before) return setErr('Type a word, or choose a filter.');
    setErr('');
    onSearch(t, 0, f);
  };
  const page = (offset: number) => q && onSearch(q.query, offset, q.filters ?? {});
  const list = q?.messages;
  const chanName = (cid: string) => guild.channels?.find((c) => c.id === cid)?.name ?? 'channel';
  return (
    <view className={`SbPins SbSearch ${mo('enter-pop')}`}>
      <view className="SbPinsHead">
        <Icon name="search" color={p.text2} size={14} />
        <text className="SbPinsTitle">Search {guild.name}</text>
        <IconBtn icon="x" title="Close" onTap={onClose} />
      </view>
      <view className="SbSearchBar">
        <Field id="sb-search" icon="search" placeholder="Words in a message" defaultValue={typed.current} autoFocus onInput={(v) => (typed.current = v)} onConfirm={go} />
        <view className="SbPickRow SbSearchOpts">
          {[
            { label: `Only #${chanName(channelId)}`, on: here, set: setHere },
            { label: 'Mentions me', on: mine, set: setMine },
            { label: 'Oldest first', on: oldest, set: setOldest },
            { label: 'Person and dates', on: more, set: setMore },
          ].map((o) => (
            <view key={o.label} className={`SbPick ${o.on ? 'SbPick-on' : ''}`} bindtap={() => o.set(!o.on)} accessibility-element accessibility-label={o.label}>
              <text className={`SbPickText ${o.on ? 'SbPickText-on' : ''} L1`} text-maxline="1">
                {o.label}
              </text>
            </view>
          ))}
        </view>
        {more ? (
          <view className={mo('enter-fade')}>
            <Field id="sb-search-from" icon="user" placeholder="From (username)" onInput={(v) => (from.current = v)} onConfirm={go} next="sb-search-after" />
            <view className="SbSearchDates">
              <view className="SbPollField">
                <Field id="sb-search-after" placeholder="Since 2026-12-01" onInput={(v) => (days.current.after = v)} onConfirm={go} prev="sb-search-from" next="sb-search-before" />
              </view>
              <view className="SbGap" />
              <view className="SbPollField">
                <Field id="sb-search-before" placeholder="Before 2026-12-23" onInput={(v) => (days.current.before = v)} onConfirm={go} prev="sb-search-after" />
              </view>
            </view>
          </view>
        ) : null}
        {err ? <text className="LoginError">{err}</text> : null}
        <view className="SbSearchGo">
          <Btn label="Search" onTap={go} />
        </view>
      </view>
      {!q || q.idle ? (
        <text className="SbPinsEmpty">Spacebar matches the words anywhere in a message.</text>
      ) : q.error ? (
        <text className="SbPinsEmpty SbTopText-err">{q.error}</text>
      ) : !list ? (
        <view className="SbPinsEmptyRow">
          <Spinner size={12} />
          <text className="SbPinsEmpty">Searching…</text>
        </view>
      ) : list.length === 0 ? (
        <text className="SbPinsEmpty">{q.query ? `Nothing matches “${q.query}”.` : 'Nothing matches those filters.'}</text>
      ) : (
        <scroll-view className="SbSearchList" style={{ height: `${Math.min(340, 34 + list.length * 84 + (q.total > SEARCH_PAGE ? 44 : 0))}px` }} scroll-orientation="vertical">
          <text className="SbSearchCount">
            {q.total === 1 ? '1 result' : `${q.total} results`}
            {q.total > SEARCH_PAGE ? ` · ${q.offset + 1}–${q.offset + list.length}` : ''}
          </text>
          {list.map((m) => (
            <view key={m.key} className="SbPin SbSearchHit" bindtap={() => m.id && onOpen(m.channel ?? channelId, m.id)}>
              <view className="SbPinHead">
                <Avatar id={m.author.id} label={memberName(s, guild.id, m.author)} src={s.images[`u:${m.author.id}`]} size={20} />
                <text className="SbPinName L1" text-maxline="1">
                  {memberName(s, guild.id, m.author)}
                </text>
                <text className="SbSearchWhere L1" text-maxline="1">
                  #{chanName(m.channel ?? channelId)}
                </text>
                <text className="SbTime">{dateLabel(m.ts)}</text>
              </view>
              <text className="SbPinText" text-maxline="3">
                {m.content ? ctx.render(m.content, s) : m.attachments.length ? `📎 ${m.attachments[0].filename}` : "A message Arkta can't show here"}
              </text>
            </view>
          ))}
          {q.total > SEARCH_PAGE ? (
            <view className="SbSearchPager">
              {q.offset > 0 ? <Btn label="Previous" kind="plain" onTap={() => page(Math.max(0, q.offset - SEARCH_PAGE))} /> : null}
              <view className="FootGap" />
              {q.offset + list.length < q.total ? <Btn label="Next" kind="plain" onTap={() => page(q.offset + SEARCH_PAGE)} /> : null}
            </view>
          ) : null}
        </scroll-view>
      )}
    </view>
  );
}

/** Bar above the message box: replying to someone, or editing. */
/** Files per message (the instance's limit is 10 unless its admin changed it). */
const MAX_FILES = 10;
const PREVIEW_FILES: Draft[] = [
  { id: 'p1', filename: 'harbour-at-dusk.jpg', size: 2481152, image: true, spoiler: false },
  { id: 'p2', filename: 'ending.png', size: 812000, image: true, spoiler: true },
  { id: 'p3', filename: 'release-notes.pdf', size: 48213, image: false, spoiler: false },
];

const SbConvo = steady(SbConvoView);
function SbConvoView({
  s,
  id,
  membersOpen,
  onToggleMembers,
  onSend,
  onOlder,
  onProfile,
  onE2eeInfo,
  command,
  act,
  preview,
  onAskDelete,
  onAskLink,
  onGoTo,
  onJumpTo,
  onAskThread,
  onBack,
  claim,
  replyHook,
  standby,
  onNotify,
  onCall,
}: {
  /** The bell in the header: this channel's notifications. */
  onNotify?: () => void;
  /** Direct messages: call, or show the call going on here. */
  onCall?: () => void;
  /** Phones: back to the channel list (shows a back button). */
  onBack?: () => void;
  /** Phones: swipe a message to reply (the swipe itself is handled by the panel around this). */
  claim?: MainThreadRef<Claim>;
  replyHook?: { current: ((key: string) => void) | null };
  /** Phones: waiting off-screen to be swiped in from the list. Not being read: no read marks. */
  standby?: boolean;
  s: SbState;
  id: string;
  membersOpen: boolean;
  onToggleMembers: () => void;
  onSend: (body: string, replyTo?: SbMsg) => void;
  onOlder: () => void;
  onProfile: (userId: string) => void;
  onE2eeInfo: () => void;
  command: (c: Command) => void;
  act: (a: SbAction) => void;
  /** The design preview's flags ('' when live). */
  preview: string;
  onAskDelete: (channelId: string, m: SbMsg) => void;
  /** A link whose text hides where it goes: ask before opening it. */
  onAskLink: (url: string) => void;
  /** Open a channel, or a message in one, that a link points to. */
  onGoTo: (guild: string | null, channel: string) => void;
  onJumpTo: (guild: string | null, channel: string, message: string) => void;
  onAskThread: (channelId: string, m: SbMsg) => void;
}) {
  const p = usePalette();
  const info = channelTitle(s, id);
  const guild = info.guild;
  const ch = s.chans[id];
  const msgs = ch?.messages ?? [];
  const myRoles = guild && s.me ? s.members[guild.id]?.[s.me.id]?.roles : undefined;
  const ping = (m: SbMsg, v = s) => mentionsYou(v, m, guild?.id);
  const keys = useMemo(() => msgs.map((m) => m.key), [msgs]);
  const win = useWindow(keys, !!ch?.jumped);
  const settled = useSettled(msgs.length > 0);
  const items = useMemo(() => sbTimeline(win.start ? msgs.slice(win.start) : msgs, Date.now(), ch?.newAfter ?? null, ping), [msgs, win.start, ch?.newAfter, s.me?.id, myRoles]);
  const authors = useMemo(() => msgs.map((m) => m.author), [msgs]);
  const render = (t: string, v = s) => readable(t, v, authors);
  const rich = (t: string, v = s, size?: string) => richNodes(readableParts(t, v, authors, guild?.id), onProfile, (eid, name, key) => <InlineEmoji key={key} s={v} media={(k, url) => command({ type: 'sb_media', key: k, url })} id={eid} name={name} />, size);
  const onLink = (url: string, masked: boolean) => (masked ? onAskLink(url) : openUrl(url));
  // A link to a channel or message on this instance goes there instead of to the browser.
  const place = (url: string) => {
    const at = sbPlace(s, url);
    if (!at) return null;
    return {
      label: `${at.label}${at.message ? ' › message' : ''}`,
      open: () => (at.message ? onJumpTo(at.guild, at.channel, at.message) : onGoTo(at.guild, at.channel)),
    };
  };
  const mdx: MdCtx = { leaf: (t, size) => rich(t, s, size), plain: (t) => render(t), onLink, place };
  // The channel's topic, whole.
  const [topic, setTopic] = useState(preview.includes('sbtopic'));
  const topicP = usePresence(topic && !!info.topic);
  const topicText = useRef(info.topic);
  if (info.topic) topicText.current = info.topic;
  const dm = info.kind === 1 || info.kind === 3;
  const thread = isThread(info.kind);
  const title = info.title;
  const dmChan = dm ? s.dms.find((d) => d.id === id) : undefined;
  const lastKey = msgs.length ? msgs[msgs.length - 1].key : '';
  const writable = canSend(s, id);
  const parent = thread && guild ? guild.channels?.find((c) => c.id === guild.channels?.find((x) => x.id === id)?.parent_id) : undefined;

  const [replyTo, setReplyTo] = useState<SbMsg | null>(preview.includes('sbreply') ? msgs.filter((m) => !m.own && m.content).slice(-1)[0] ?? null : null);
  // The full emoji picker, for this message.
  const [emojiFor, setEmojiFor] = useState<SbMsg | null>(preview.includes('sbemoji') ? msgs.filter((m) => m.id).slice(-1)[0] ?? null : null);
  const emojiChan = useRef(id);
  useEffect(() => {
    if (emojiChan.current !== id) setEmojiFor(null);
    emojiChan.current = id;
  }, [id]);
  // Threads: archived, and whether you may archive (its starter, or Manage Threads).
  const self = guild?.channels?.find((c) => c.id === id);
  const archived = thread && !!self?.archived;
  const mayArchive = thread && (self?.owner_id === s.me?.id || canHigh(s, id, MANAGE_THREADS));
  const setArchived = (v: boolean) => {
    command({ type: 'sb_archive_thread', channel_id: id, archived: v });
    if (preview && self) act({ t: 'event', ev: { type: 'sb_channel', channel: { ...self, archived: v } } });
  };
  // Search (one server at a time).
  const searchOpen = !!guild && s.search?.guild === guild.id;
  const search = (query: string, offset: number, f: SearchFilters) => {
    if (!guild) return;
    act({ t: 'search', guild: guild.id, query, offset, filters: f });
    command({
      type: 'sb_search',
      guild_id: guild.id,
      query,
      offset,
      ...(f.channel ? { channel_id: f.channel } : {}),
      ...(f.author ? { author_id: f.author.id } : {}),
      ...(f.mine && s.me ? { mentions: s.me.id } : {}),
      ...(f.after ? { after: f.after } : {}),
      ...(f.before ? { before: f.before } : {}),
      ...(f.oldest ? { oldest: true } : {}),
    });
  };
  const openAt = (channel: string, mid: string) => {
    const have = !!s.chans[channel]?.messages.some((m) => m.id === mid);
    act({ t: 'search', guild: guild?.id ?? '', query: null });
    act({ t: 'openAt', channel, id: mid, fetch: !have });
    if (!have) command({ type: 'sb_history', channel_id: channel, around: mid });
  };
  const [editing, setEditing] = useState<SbMsg | null>(preview.includes('sbedit') ? msgs.filter((m) => m.own && m.content).slice(-1)[0] ?? null : null);
  // Typing notices: at most one every 8 s while writing.
  const lastTyping = useRef(0);
  const typed = (v: string) => {
    if (!v.trim() || editing || preview) return;
    const now = Date.now();
    if (now - lastTyping.current < 8000) return;
    lastTyping.current = now;
    command({ type: 'sb_typing', channel_id: id });
  };
  const [now, setNow] = useState(Date.now());
  const typingHere = typingNames(s, id, guild?.id, now);
  useEffect(() => {
    if (!s.typing[id]) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [!!s.typing[id]]);

  const [flash, setFlash] = useState<string | null>(null);
  // Phones: the message whose tools a long press opened. A tap that arrives
  // right after the long press (the finger lifting) doesn't close them.
  const [held, setHeld] = useState<string | null>(null);
  const heldAt = useRef(0);
  function hold(key: string | null, now = false) {
    if (key) heldAt.current = Date.now();
    else if (!now && Date.now() - heldAt.current < 450) return;
    setHeld(key);
  }
  const ctx: MsgCtx = {
    rich,
    onLink,
    place,
    ping,
    claim,
    held,
    onHold: hold,
    s,
    channelId: id,
    guild,
    canReact: dm || canIn(s, id, P.ADD_REACTIONS),
    canWrite: writable,
    canManage: !dm && canIn(s, id, P.MANAGE_MESSAGES),
    // Spacebar checks Create Public Threads (bit 35) for threads started from a message.
    canThread: !dm && !thread && writable && (info.kind === 0 || info.kind === 5) && canHigh(s, id, CREATE_PUBLIC_THREADS),
    canReactExisting: dm || canIn(s, id, P.READ_MESSAGE_HISTORY),
    onRetry: (m) => {
      act({ t: 'discard', key: m.key });
      const r = m.reply?.id ? s.chans[id]?.messages.find((x) => x.id === m.reply!.id) : undefined;
      onSend(
        m.content,
        r ?? (m.reply?.id ? { key: m.reply.id, id: m.reply.id, author: m.reply.author ?? m.author, own: false, content: m.reply.content, ts: 0, edited: false, attachments: [], status: 'sent' } : undefined)
      );
    },
    onDiscard: (m) => act({ t: 'discard', key: m.key }),
    editing: editing?.id ?? null,
    render,
    onReply: (m) => {
      stopEditing();
      setReplyTo(m);
    },
    onEdit: (m) => {
      setReplyTo(null);
      setEditing(m);
    },
    onDelete: (m) => onAskDelete(id, m),
    onReact: (m, emoji, emojiId, add) => {
      if (!m.id) return;
      const wire = emojiId ? `${emoji}:${emojiId}` : emoji;
      command({ type: 'sb_react', channel_id: id, message_id: m.id, emoji: wire, add });
      if (preview) act({ t: 'event', ev: { type: 'sb_reaction', channel_id: id, message_id: m.id, emoji, emoji_id: emojiId ?? null, user_id: s.me?.id ?? '', add, me: true } });
    },
    onThread: (m) => onAskThread(id, m),
    onOpenThread: (tid, name) => {
      if (guild && !guild.channels?.some((c) => c.id === tid)) {
        act({ t: 'event', ev: { type: 'sb_channel', channel: { id: tid, guild_id: guild.id, kind: 11, name, parent_id: id, position: 0, recipients: [] } } });
      }
      act({ t: 'event', ev: { type: 'sb_thread_opened', channel_id: tid } });
    },
    onVote: (m, answerIds) => {
      if (!m.id) return;
      command({ type: 'sb_vote', channel_id: id, message_id: m.id, answer_ids: answerIds });
      if (preview && m.poll) {
        for (const a of m.poll.answers) {
          const want = answerIds.includes(a.id);
          if (want !== a.me) act({ t: 'event', ev: { type: 'sb_poll_vote', channel_id: id, message_id: m.id, answer_id: a.id, user_id: s.me?.id ?? '', add: want, me: true } });
        }
      }
    },
    media: (key, url, alt) => command({ type: 'sb_media', key, url, alt }),
    onMoreEmoji: (m) => (setPanel(null), setEmojiFor(m)),
    onReactors: (m, emoji) => {
      if (!m.id) return;
      act({ t: 'reactors', at: { channelId: id, messageId: m.id, emoji } });
      command({ type: 'sb_reactors', channel_id: id, message_id: m.id, emoji });
    },
    // Pin Messages is bit 51, above the 32-bit range.
    canPin: dm || canHigh(s, id, PIN_MESSAGES),
    onPin: (m) => {
      if (!m.id) return;
      command({ type: 'sb_pin', channel_id: id, message_id: m.id, pin: !m.pinned });
      if (preview) act({ t: 'event', ev: { type: 'sb_message_updated', message: { ...toWire(m, id), pinned: !m.pinned } } });
    },
    onJump: (mid) => {
      if (msgs.some((m) => m.id === mid)) {
        scrollToMsg(mid);
        return;
      }
      act({ t: 'loading', id });
      command({ type: 'sb_history', channel_id: id, around: mid });
    },
    flash,
  };
  // A swipe left on a message (seen by the panel around this conversation) replies to it.
  if (replyHook)
    replyHook.current = (key) => {
      const m = msgs.find((x) => x.key === key && x.status === 'sent' && !!x.id);
      if (m && writable) ctx.onReply(m);
    };

  // Mark the channel read on the instance (so other devices agree) a moment after new messages show.
  // Up to the channel's own last message, too: when that one was deleted, the instance still counts from it.
  const newestId = useMemo(() => {
    if (!ch?.loaded || ch.error) return null;
    return ackTarget(s, id, self ?? dmChan);
  }, [msgs, ch?.loaded, ch?.error, id]);
  const behind = !!newestId && (!ch?.lastRead || idCmp(newestId, ch.lastRead) > 0);
  useEffect(() => {
    if (standby || !behind || !newestId || s.hidden || ch?.jumped || s.conn !== 'online') return;
    const t = setTimeout(() => {
      command({ type: 'sb_ack', channel_id: id, message_id: newestId });
      act({ t: 'event', ev: { type: 'sb_ack', channel_id: id, message_id: newestId } });
    }, 800);
    return () => clearTimeout(t);
  }, [id, newestId, behind, s.hidden, !!ch?.jumped, s.conn, !!standby]);

  // Pinned messages: fetch when the panel opens or the pins change; close it when the channel changes.
  const pinsOpen = s.pins?.channel === id;
  const pinsP = usePresence(pinsOpen);
  const lastPins = useRef(s.pins);
  if (pinsOpen) lastPins.current = s.pins;
  const pinsVersion = pinsOpen ? s.pins!.version : 0;
  useEffect(() => {
    if (!pinsOpen) return;
    if (preview) {
      const pinned = msgs.filter((m) => m.pinned).reverse().map((m) => toWire(m, id));
      act({ t: 'event', ev: { type: 'sb_pins', channel_id: id, messages: pinned } });
    } else command({ type: 'sb_pins', channel_id: id });
  }, [pinsOpen, pinsVersion]);
  useEffect(() => {
    if (s.pins && s.pins.channel !== id) act({ t: 'pins', channel: null });
  }, [id]);

  // Jumping: scroll the target into view once it has rendered, and highlight it briefly.
  const scrollToMsg = (mid: string) => {
    win.include(mid);
    setTimeout(() => {
      lynx.createSelectorQuery().select(`#sbm-${mid}`).invoke({ method: 'scrollIntoView', params: { scrollIntoViewOptions: { block: 'center', behavior: 'smooth' } } }).exec();
    }, 120);
    setFlash(mid);
    setTimeout(() => setFlash((f) => (f === mid ? null : f)), 2200);
  };
  const jumpTo = ch?.jumpTo ?? null;
  const jumpReady = !!jumpTo && msgs.some((m) => m.id === jumpTo);
  useEffect(() => {
    if (!jumpTo || !jumpReady) return;
    scrollToMsg(jumpTo);
    act({ t: 'jumpDone', channel: id });
  }, [jumpTo, jumpReady]);
  const toPresent = () => {
    act({ t: 'loading', id });
    command({ type: 'sb_history', channel_id: id });
  };

  // @mention suggestions: what follows the last "@" being typed, and the names picked so far.
  const draft = useRef('');
  const picked = useRef<Record<string, string>>({});
  const [mentionQ, setMentionQ] = useState<string | null>(preview.includes('sbmention') ? '' : null);
  const [fill, setFill] = useState<{ key: string; text: string } | null>(null);
  // The same for emoji, by what follows a ":".
  const [hintQ, setHintQ] = useState<string | null>(preview.includes('sbhint') ? 'heart' : null);
  const hints = useMemo(() => (hintQ === null ? [] : emojiHints(hintQ, s.guilds, guild?.id)), [hintQ, s.guilds, guild?.id]);
  const suggestions = useMemo(() => (mentionQ === null ? [] : mentionCandidates(s, id, mentionQ, authors)), [mentionQ, id, s.members, s.lists, authors]);
  const onDraft = (v: string) => {
    draft.current = v;
    const m = /(^|\s)@([^\s@<>]{0,32})$/.exec(v);
    setMentionQ(m ? m[2] : null);
    setHintQ(m ? null : emojiQuery(v));
    typed(v);
  };
  const pickHint = (h: EmojiHint) => {
    const text = withEmoji(draft.current, h.emoji ?? `:${h.name}:`);
    used(h.emoji ?? h.name, h.id ?? null);
    draft.current = text;
    setHintQ(null);
    setFill({ key: `h${Date.now()}`, text });
  };
  const pickMention = (u: SbUser) => {
    const text = draft.current.replace(/@([^\s@<>]{0,32})$/, `@${u.username} `);
    picked.current = { ...picked.current, [u.username]: u.id };
    draft.current = text;
    setMentionQ(null);
    setFill({ key: `m${Date.now()}`, text });
  };

  // Leaving an edit without saving: empty the box, or the old text stays there as a draft.
  function stopEditing() {
    if (editing) setFill({ key: `clear-${Date.now()}`, text: '' });
    setEditing(null);
  }
  // Files for the next message, and what is open above the box: the + menu, emoji or GIFs.
  const [files, setFiles] = useState<Draft[]>(preview.includes('sbtray') ? PREVIEW_FILES : []);
  const [panel, setPanel] = useState<'plus' | 'emoji' | 'gif' | null>(preview.includes('sbplus') ? 'plus' : preview.includes('sbgifs') ? 'gif' : preview.includes('sbwrite') ? 'emoji' : null);
  useBackClose(!!panel || !!emojiFor, () => (setPanel(null), setEmojiFor(null)));
  const [poll, setPoll] = useState(preview.includes('sbpoll'));
  const pollP = usePresence(poll);
  useBackClose(poll, () => setPoll(false));
  useBackClose(topic, () => setTopic(false));
  // They float over the messages, just above the box, so opening one doesn't move the chat.
  const panelNow = emojiFor ? ('react' as const) : panel;
  const panelP = usePresence(!!panelNow, 150);
  const shownPanel = useRef(panelNow);
  if (panelNow) shownPanel.current = panelNow;
  const reactFor = useRef(emojiFor);
  if (emojiFor) reactFor.current = emojiFor;
  const [footH, setFootH] = useState(60);
  const mayAttach = dm || canIn(s, id, P.ATTACH_FILES);
  // Leaving the channel forgets files that weren't sent.
  const filesRef = useRef(files);
  filesRef.current = files;
  useEffect(() => () => dropSbFiles(filesRef.current.map((f) => f.id)), []);
  const newKey = () => `c${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const send = (raw: string) => {
    const body = applyEmoji(applyMentions(raw, { ...typedMentions(s, id, raw, authors), ...picked.current }), s.guilds, guild?.id);
    picked.current = {};
    setMentionQ(null);
    setHintQ(null);
    if (editing?.id) {
      if (body && body !== editing.content) command({ type: 'sb_edit', channel_id: id, message_id: editing.id, body });
      if (preview) act({ t: 'event', ev: { type: 'sb_message_edited', channel_id: id, id: editing.id, content: body } });
      stopEditing();
      return;
    }
    if (ch?.jumped) toPresent();
    setPanel(null);
    if (files.length && s.me) {
      const key = newKey();
      const r = replyTo;
      const attachments = files.map((f) => ({ filename: f.filename, size: f.size }));
      act({ t: 'outgoing', channel: id, msg: { key, author: s.me, own: true, content: body, ts: Date.now(), edited: false, attachments, status: 'pending', reply: r?.id ? { id: r.id, author: r.author, content: r.content.slice(0, 200) } : null } });
      if (!preview)
        sendSbFiles({ channel_id: id, files: files.map((f) => ({ id: f.id, spoiler: f.spoiler })), body, client_id: key, ...(r?.id ? { reply_to: r.id } : {}) }).then((ok) => !ok && act({ t: 'failed', key }));
      setFiles([]);
    } else onSend(body, replyTo ?? undefined);
    setReplyTo(null);
  };
  const attach = async () => {
    setPanel(null);
    if (files.length >= MAX_FILES) return act({ t: 'notice', code: 'sb_send_failed', message: `A message can have up to ${MAX_FILES} files.` });
    const r = await pickSbFiles(MAX_FILES - files.length);
    if (r.files.length) setFiles((cur) => [...cur, ...r.files.map((f) => ({ ...f, spoiler: false }))].slice(0, MAX_FILES));
    if (r.tooBig) act({ t: 'notice', code: 'sb_send_failed', message: `${r.tooBig === 1 ? 'One file was' : `${r.tooBig} files were`} left out: Arkta can send files up to 25 MB.` });
    if (r.extra) act({ t: 'notice', code: 'sb_send_failed', message: `${r.extra === 1 ? 'One file was' : `${r.extra} files were`} left out: a message can have up to ${MAX_FILES}.` });
  };
  /** Add to the end of what is being written. */
  const write = (text: string) => {
    const next = draft.current && !/\s$/.test(draft.current) ? `${draft.current} ${text} ` : `${draft.current}${text} `;
    draft.current = next;
    setFill({ key: `e${Date.now()}`, text: next });
  };
  // Slow mode: how long until you may write again (people who manage the channel aren't held).
  const slow = dm || canIn(s, id, P.MANAGE_MESSAGES) || canIn(s, id, P.MANAGE_CHANNELS) ? 0 : self?.slowmode ?? 0;
  const lastMine = slow ? msgs.reduce((n, m) => (m.own && m.status !== 'failed' ? Math.max(n, m.ts) : n), 0) : 0;
  const slowLeft = slow && lastMine ? Math.max(0, Math.ceil((lastMine + slow * 1000 - Date.now()) / 1000)) : 0;
  useEffect(() => {
    if (!slowLeft) return;
    const t = setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(t);
  }, [slowLeft, now]);
  // People you blocked: their messages stay folded until you ask.
  const [unfolded, setUnfolded] = useState<Record<string, boolean>>({});

  // Short conversations sit at the bottom, like a chat: a spacer above the
  // messages fills whatever the messages don't.
  const [viewH, setViewH] = useState(0);
  const [contentH, setContentH] = useState(0);
  const spacer = Math.max(0, viewH - contentH);
  // Follow new messages and resizes only while the reader is at the bottom.
  // Scrolling (or pulling) up to the top loads older messages, as the button does.
  const olderRef = useRef<() => void>(() => {});
  const stick = useStickToBottom('sbtimeline', () => olderRef.current(), msgs[win.start]?.key ?? '', lastKey);
  // Asked for by the reader (not the pages that load by themselves): drawn as soon as they're here.
  const wantOlder = useRef(false);
  const older = () => {
    if (standby || !ch) return;
    if (win.start) {
      stick.holdPlace();
      if (win.more()) return;
    }
    if (win.start || ch.loading || ch.complete || ch.error || s.conn !== 'online') return;
    wantOlder.current = true;
    onOlder();
  };
  useEffect(() => {
    if (!wantOlder.current || !win.start) return;
    wantOlder.current = false;
    stick.holdPlace();
    win.more();
  }, [msgs.length]);
  // A window tall enough to show everything drawn: there's nothing to scroll, so draw more.
  useEffect(() => {
    if (win.start && viewH > 0 && contentH > 0 && contentH < viewH * 1.3) win.more();
  }, [win.start, viewH, contentH]);
  olderRef.current = older;
  // Opening a channel loads about three pages (OPEN_MESSAGES), then more on demand.
  const named = ch ? ch.messages.reduce((n, m) => (m.id ? n + 1 : n), 0) : 0;
  const autoAt = useRef<Record<string, number>>({});
  useEffect(() => {
    if (!ch || !ch.loaded || ch.jumped || named >= OPEN_MESSAGES || autoAt.current[id] === named) return;
    if (standby || s.conn !== 'online' || ch.loading || ch.complete || ch.error) return;
    autoAt.current[id] = named;
    onOlder();
  }, [id, named, ch?.loading, ch?.complete, ch?.loaded, !!ch?.jumped, !!standby, s.conn]);
  const lastOwn = msgs.length ? msgs[msgs.length - 1].own : false;
  const appended = useAppended();
  // Short conversations have nothing to scroll: there the spacer closes smoothly instead.
  const [ease, setEase] = useState(false);
  useEffect(() => {
    if (!ease) return;
    const t = setTimeout(() => setEase(false), GLIDE_MS + 200);
    return () => clearTimeout(t);
  }, [ease, lastKey]);
  useEffect(() => {
    const added = appended(id, msgs.map((m) => m.key));
    if (!lastKey) return;
    if (added && spacer > 0) {
      setEase(true);
      stick.settle(GLIDE_MS + 150);
    }
    else if (stick.pinned() || lastOwn) added ? stick.arrive() : stick.toBottom(true);
  }, [lastKey]);

  const replyName = replyTo ? memberName(s, guild?.id, replyTo.author) : '';
  // Mounted while waiting off-screen: it never plays its entrance (it slides in as a whole).
  const calm = useRef(!!standby).current;
  // Phones: the message a long press opened the sheet for (the design preview: `hold`).
  const heldKey = held ?? (preview.includes('hold') ? msgs.filter((m) => m.id && m.content).slice(-1)[0]?.key ?? null : null);
  const heldMsg = heldKey ? msgs.find((m) => m.key === heldKey && m.status === 'sent' && !!m.id) ?? null : null;
  return (
    <view className={`Convo SbConvo ${calm ? '' : mo('enter-swap')}`}>
      <view className="Header">
        <DragBar className="DragFill DragFill-r260" />
        {onBack ? <IconBtn icon="back" onTap={onBack} size={36} title="Back" /> : null}
        {dm && dmChan ? (
          <Avatar id={dmAvatar(s, dmChan).id} label={title} src={dmAvatar(s, dmChan).src} size={28} />
        ) : (
          <view className="SbHash">
            <Icon name={thread ? 'thread' : info.kind === 5 ? 'info' : 'hash'} color={p.text2} size={18} />
          </view>
        )}
        <view className="HeaderInfo">
          <text className="HeaderTitle L1" text-maxline="1">
            {title}
          </text>
          {!dm && !thread && info.topic ? (
            <view bindtap={() => setTopic(true)} accessibility-element accessibility-label="Channel topic">
              <MdLine text={info.topic} ctx={mdx} cls="HeaderSub SbTopic L1" />
            </view>
          ) : (
            <text className="HeaderSub L1" text-maxline="1">
              {dm ? `direct message · ${s.instance}` : thread ? `thread in #${parent?.name ?? 'channel'}` : `${guild?.name ?? ''} · ${s.instance}`}
            </text>
          )}
        </view>
        {thread && parent ? <IconBtn icon="hash" title={`Back to #${parent.name}`} onTap={() => act({ t: 'open', id: parent.id })} /> : null}
        <view className="Transport" bindtap={onE2eeInfo}>
          <Icon name="lockOpen" color={p.warn} size={12} />
          <text className="TransportText">{isCompact() ? 'No E2EE' : 'Not end-to-end encrypted'}</text>
        </view>
        {mayArchive ? <IconBtn icon="archive" active={archived} onTap={() => setArchived(!archived)} title={archived ? 'Unarchive thread' : 'Archive thread'} /> : null}
        {guild ? (
          <IconBtn
            icon="search"
            active={searchOpen}
            onTap={() => {
              if (searchOpen) act({ t: 'search', guild: guild.id, query: null });
              else {
                act({ t: 'pins', channel: null });
                act({ t: 'search', guild: guild.id, query: '' });
              }
            }}
            title="Search this server"
          />
        ) : null}
        {onCall ? <CallBtn on={s.call?.channelId === id} onTap={onCall} /> : null}
        <IconBtn icon="pin" active={pinsOpen} onTap={() => (act({ t: 'search', guild: guild?.id ?? '', query: null }), act({ t: 'pins', channel: pinsOpen ? null : id }))} title="Pinned messages" />
        {onNotify && !isCompact() ? <IconBtn icon={isMuted(s, id, guild?.id ?? HOME) ? 'bellOff' : 'bell'} onTap={onNotify} title="Notifications" /> : null}
        {guild ? <IconBtn icon="users" active={membersOpen} onTap={onToggleMembers} title="Members" /> : null}
      </view>
      {searchOpen && guild ? (
        <SearchPanel
          s={s}
          ctx={ctx}
          guild={guild}
          channelId={id}
          onClose={() => act({ t: 'search', guild: guild.id, query: null })}
          onSearch={search}
          onOpen={openAt}
        />
      ) : null}
      {pinsP.mounted && lastPins.current ? (
        <PinsPanel
          s={s}
          ctx={ctx}
          exiting={pinsP.state === 'exit'}
          pins={lastPins.current}
          onClose={() => act({ t: 'pins', channel: null })}
          onJump={(mid) => {
            act({ t: 'pins', channel: null });
            ctx.onJump(mid);
          }}
        />
      ) : null}

      <scroll-view
        id="sbtimeline"
        className="Timeline SbTimeline SwipeScroll"
        scroll-orientation="vertical"
        {...stick.view}
        bindlayoutchange={(e: any) => {
          setViewH(heightOf(e));
          stick.view.bindlayoutchange(e);
        }}
        upper-threshold={8}
        bindtap={held ? () => hold(null) : panelNow ? () => (setPanel(null), setEmojiFor(null)) : undefined}
      >
        <view className={ease ? 'SbSpacer-ease' : ''} style={{ height: `${spacer}px` }} />
        <view
          className="SbContent"
          style={settled}
          {...stick.content}
          bindlayoutchange={(e: any) => {
            setContentH(heightOf(e));
            stick.content.bindlayoutchange(e);
          }}
        >
          <view className="SbTop">
            {!ch || (ch.loading && (!msgs.length || wantOlder.current)) ? (
              <view className="SbTopRow">
                <Spinner size={12} />
                <text className="SbTopText">Loading messages…</text>
              </view>
            ) : ch.error && !win.start ? (
              <view className="SbTopRow">
                <Icon name="alert" color={p.danger} size={13} />
                <text className="SbTopText SbTopText-err">{ch.error}</text>
                <view className="FootGap" />
                <Btn label="Try again" kind="plain" onTap={() => (stick.holdPlace(), onOlder())} />
              </view>
            ) : ch.complete && !win.start ? (
              <view className={`SbStart ${mo('enter-fade')}`}>
                <view className="SbStartIcon">
                  <Icon name={dm ? 'chat' : thread ? 'thread' : 'hash'} color={p.text2} size={22} />
                </view>
                <text className="SbStartTitle">{dm ? title : thread ? title : `Welcome to #${title}`}</text>
                <text className="SbStartBody">
                  {dm ? `This is the beginning of your messages with ${title}.` : thread ? `The start of this thread in #${parent?.name ?? 'channel'}.` : `This is the start of #${title}.`} Messages are encrypted on the way to the instance (TLS), not end to end.
                </text>
              </view>
            ) : (
              <view className="SbTopRow">
                <Btn label="Load earlier messages" kind="secondary" onTap={older} />
              </view>
            )}
          </view>
          {items.map((it) =>
            it.t === 'new' ? (
              <view key={it.key} className="SbNew">
                <view className="SbNewLine" />
                <text className="SbNewText">NEW</text>
              </view>
            ) : it.t === 'day' ? (
              <view key={it.key} className="SbDay">
                <view className="SbDayLine" />
                <text className="SbDayText">{it.label}</text>
                <view className="SbDayLine" />
              </view>
            ) : (
              s.relationships[it.author.id]?.kind === REL.BLOCKED && !unfolded[it.key] ? (
                <view key={it.key} className="SbFolded" bindtap={() => setUnfolded((u) => ({ ...u, [it.key]: true }))}>
                  <Icon name="ban" color={p.text3} size={12} />
                  <text className="SbFoldedText">{it.msgs.length === 1 ? 'A message' : `${it.msgs.length} messages`} from someone you blocked. Tap to show.</text>
                </view>
              ) : (
                <MsgGroup key={it.key} ctx={ctx} author={it.author} msgs={it.msgs} onProfile={onProfile} />
              )
            )
          )}
          <view className="TimelinePad" />
        </view>
      </scroll-view>

      {ch?.jumped ? (
        <view className={`SbPresent ${mo('enter-fade')}`}>
          <text className="SbPresentText">You're viewing older messages</text>
          <Btn label="Jump to present" kind="plain" onTap={toPresent} />
        </view>
      ) : null}
      <view className="SbTyping">
        {typingHere.length ? (
          <>
            <view className="SbTypingDots">
              <view className="SbTypingDot" />
              <view className="SbTypingDot SbTypingDot-2" />
              <view className="SbTypingDot SbTypingDot-3" />
            </view>
            <text className="SbTypingText L1" text-maxline="1">
              {typingLine(typingHere)}
            </text>
          </>
        ) : null}
        <view className="FootGap" />
        {self?.slowmode && writable ? (
          <text className="SbTypingText L1" text-maxline="1">
            {slowLeft ? `Slow mode: ${slowLeft} s left` : `Slow mode: ${slowLabel(self.slowmode)}`}
          </text>
        ) : null}
      </view>
      {writable ? (
        <view className="SbFoot" bindlayoutchange={(e: any) => setFootH(heightOf(e))}>
        <Composer
          enabled={s.conn === 'online'}
          placeholder={
            s.conn !== 'online'
              ? 'Offline. Reconnecting…'
              : editing
                ? 'Edit your message'
                : dm
                  ? `Message ${title}`
                  : thread
                    ? `Message the thread ${title}`
                    : `Message #${title}`
          }
          onSend={send}
          onInput={onDraft}
          plus={editing ? undefined : { open: panel === 'plus', onTap: () => (setEmojiFor(null), setPanel((v) => (v === 'plus' ? null : 'plus'))) }}
          right={[
            <view
              key="emoji"
              className={`AttachBtn SbEmojiBtn ${panel === 'emoji' ? 'AttachBtn-on' : ''}`}
              bindtap={() => (setEmojiFor(null), setPanel((v) => (v === 'emoji' ? null : 'emoji')))}
              accessibility-element
              accessibility-label="Emoji"
              ignore-focus
            >
              <Icon name="smile" color={p.text2} size={16} />
            </view>,
          ]}
          ready={files.length > 0 && !editing}
          held={slowLeft > 0 && !editing}
          prefill={editing ? { key: editing.key, text: editing.content } : fill}
          above={
            <>
            {files.length && !editing ? <FileTray s={s} files={files} onChange={setFiles} /> : null}
            {suggestions.length ? (
              <view className={`SbMentions ${mo('enter-fade')}`}>
                <text className="SbMentionsHead">MEMBERS{mentionQ ? ` MATCHING @${mentionQ.toUpperCase()}` : ''}</text>
                {suggestions.map((u) => (
                  <view key={u.id} className="SbMention" bindtap={() => pickMention(u)} accessibility-element accessibility-label={`Mention ${userName(u)}`}>
                    <Avatar id={u.id} label={userName(u)} src={s.images[`u:${u.id}`]} size={22} />
                    <text className="SbMentionName L1" text-maxline="1">
                      {memberName(s, guild?.id, u)}
                    </text>
                    <text className="SbMentionUser L1" text-maxline="1">
                      @{u.username}
                    </text>
                  </view>
                ))}
              </view>
            ) : mentionQ !== null ? (
              <view className={`SbMentions ${mo('enter-fade')}`}>
                <text className="SbMentionsHead">{mentionQ ? `NO ONE HERE MATCHES @${mentionQ.toUpperCase()}` : 'NO ONE ELSE HERE TO MENTION'}</text>
              </view>
            ) : hints.length && hintQ ? (
              <EmojiHints q={hintQ} list={hints} onPick={pickHint} picture={(h) => <EmojiImg s={s} media={ctx.media} id={h.id!} name={h.name} size={20} />} />
            ) : editing ? (
              <ComposerBar icon="pencil" label="Editing your message" detail="Enter saves" onCancel={stopEditing} />
            ) : replyTo ? (
              <ComposerBar icon="reply" label={`Replying to ${replyName}`} detail={replyTo.content ? render(replyTo.content) : 'an attachment'} onCancel={() => setReplyTo(null)} />
            ) : null}
            </>
          }
        />
        </view>
      ) : (
        <view className="SbNoSend">
          <Icon name="shield" color={p.text3} size={14} />
          <text className="SbNoSendText">You can't send messages here</text>
        </view>
      )}
      {panelP.mounted ? (
        <view
          key={shownPanel.current ?? ''}
          className={`SbPanel ${shownPanel.current === 'plus' ? 'SbPanel-left' : ''} ${mo(panelP.state === 'exit' ? 'exit-panel' : 'enter-panel')}`}
          style={{ bottom: `${footH}px`, maxHeight: `${Math.max(120, viewH + 10)}px` }}
        >
          {shownPanel.current === 'plus' ? (
            <view className="SbPlus">
              {mayAttach ? <Btn label="Files" kind="secondary" icon="clip" onTap={attach} /> : null}
              {mayAttach ? <view className="SbGap" /> : null}
              <Btn label="GIF" kind="secondary" icon="image" onTap={() => setPanel('gif')} />
              <view className="SbGap" />
              <Btn label="Poll" kind="secondary" icon="poll" onTap={() => (setPanel(null), setPoll(true))} />
            </view>
          ) : shownPanel.current === 'gif' ? (
            <GifPicker
            s={s}
            command={command}
            act={act}
            onClose={() => setPanel(null)}
            onPick={(url) => {
              if (slowLeft) return;
              setPanel(null);
              onSend(url, replyTo ?? undefined);
              setReplyTo(null);
            }}
          />
          ) : shownPanel.current === 'emoji' ? (
            <EmojiPicker preview={preview} s={s} guild={guild} media={ctx.media} others onClose={() => setPanel(null)} onPick={(name, eid) => write(eid ? `:${name}:` : name)} />
          ) : reactFor.current ? (
            <EmojiPicker
              s={s}
              guild={guild}
              media={ctx.media}
              onClose={() => setEmojiFor(null)}
              onPick={(emoji, eid) => {
                const m = reactFor.current!;
                const existing = (m.reactions ?? []).find((r) => (eid ? r.emoji_id === eid : !r.emoji_id && r.emoji === emoji));
                if (!existing?.me) ctx.onReact(m, emoji, eid, true);
                setEmojiFor(null);
              }}
            />
          ) : null}
        </view>
      ) : null}
      <ActionSheet
        open={!!heldMsg}
        title={heldMsg ? heldTitle(memberName(s, guild?.id, heldMsg.author), heldMsg.content ? ctx.render(heldMsg.content, s) : heldMsg.attachments[0]?.filename) : undefined}
        reactions={heldMsg && ctx.canReact ? QUICK.slice(0, 6) : undefined}
        onReact={(e) => {
          if (!heldMsg) return;
          const r = (heldMsg.reactions ?? []).find((x) => !x.emoji_id && x.emoji === e);
          ctx.onReact(heldMsg, e, null, !r?.me);
        }}
        onMoreEmoji={heldMsg && ctx.canReact ? () => ctx.onMoreEmoji(heldMsg) : undefined}
        actions={heldMsg ? sbActions(heldMsg, ctx) : []}
        onClose={(chosen) => hold(null, chosen)}
      />
      {/* Their own backdrop: the screen's comes after this chat, so it would lie over them. */}
      <ScrimLayer.Provider value="convo">
        <Backdrop layer="convo" />
        {topicP.mounted && topicText.current ? (
          <SheetFrame title={`#${title}`} exiting={topicP.state === 'exit'} onClose={() => setTopic(false)} tall>
            <scroll-view className="SbFormScroll" scroll-orientation="vertical">
              <view className="SbTopicBody">
                <Markdown text={topicText.current} ctx={mdx} cls="SbText" />
              </view>
            </scroll-view>
          </SheetFrame>
        ) : null}
        {pollP.mounted ? (
          <PollSheet
            exiting={pollP.state === 'exit'}
            onClose={() => setPoll(false)}
            onSend={(x) => {
              setPoll(false);
              command({ type: 'sb_send_poll', channel_id: id, client_id: newKey(), ...x });
            }}
          />
        ) : null}
      </ScrimLayer.Provider>
    </view>
  );
}

/** Phones: what the long-press sheet offers for a message (the same as the desktop's hover tools, plus Copy). */
function sbActions(m: SbMsg, ctx: MsgCtx): SheetAction[] {
  const out: SheetAction[] = [];
  if (ctx.canWrite) out.push({ icon: 'reply', label: 'Reply', onTap: () => ctx.onReply(m) });
  if (m.own && !m.poll) out.push({ icon: 'pencil', label: 'Edit message', onTap: () => ctx.onEdit(m) });
  if (ctx.canThread && !m.thread) out.push({ icon: 'thread', label: 'Start a thread', onTap: () => ctx.onThread(m) });
  if (ctx.canPin && (m.kind ?? 0) !== 6) out.push({ icon: 'pin', label: m.pinned ? 'Unpin message' : 'Pin message', accent: m.pinned, onTap: () => ctx.onPin(m) });
  if (m.reactions?.length) out.push({ icon: 'users', label: 'Who reacted', onTap: () => ctx.onReactors(m, m.reactions![0].emoji_id ? `${m.reactions![0].emoji}:${m.reactions![0].emoji_id}` : m.reactions![0].emoji) });
  if (m.content) out.push({ icon: 'copy', label: 'Copy text', onTap: () => void copyText(m.content) });
  if (m.id) out.push({ icon: 'key', label: 'Copy message ID', onTap: () => void copyText(m.id!) });
  if (m.own || ctx.canManage) out.push({ icon: 'trash', label: 'Delete message', danger: true, onTap: () => ctx.onDelete(m) });
  return out;
}

function SbWelcome({ s }: { s: SbState }) {
  const guild = s.view === HOME ? null : s.guilds.find((g) => g.id === s.view);
  return (
    <view className="Welcome">
      <view className="WelcomeTop">
        <DragBar className="DragFill" />
      </view>
      <view key={s.view} className={`WelcomeCenter ${mo('enter-swap')}`}>
        <text className="WelcomeTitle">{guild ? guild.name : 'Spacebar'}</text>
        <text className="WelcomeBody">{guild ? guild.description || 'Pick a channel on the left.' : 'Pick a conversation, or a server from the rail.'}</text>
        <view className="WelcomeFacts">
          <view className="Fact">
            <text className="FactLabel">ACCOUNT</text>
            <text className="FactValue">{s.me ? `${s.me.username} on ${s.instance}` : s.instance}</text>
          </view>
          <view className="Fact">
            <text className="FactLabel">LINK</text>
            <text className="FactValue">{s.conn === 'online' ? 'TLS to the instance, certificate checked' : s.conn}</text>
          </view>
          <view className="Fact">
            <text className="FactLabel">SERVERS</text>
            <text className="FactValue">
              {s.guilds.length} {s.guilds.length === 1 ? 'server' : 'servers'}, {s.dms.length} direct {s.dms.length === 1 ? 'message' : 'messages'}
            </text>
          </view>
          <view className="Fact">
            <text className="FactLabel">E2EE</text>
            <text className="FactValue FactValue-warn">not available on Spacebar</text>
          </view>
        </view>
      </view>
    </view>
  );
}

// ---------------------------------------------------------------- members

const STATUS_LABEL: Record<string, string> = { online: 'Online', idle: 'Idle', dnd: 'Do not disturb', offline: 'Offline' };

const MemberRow = steady(MemberRowView);
function MemberRowView({ s, guild, e, index, onTap }: { s: SbState; guild: SbGuild; e: SbListEntry; index: number; onTap: () => void }) {
  const p = usePalette();
  const { hover, pressed, bind } = useHover();
  const uid = e.member.user.id;
  const away = e.status === 'offline';
  const ink = nameInk(guild, e.member);
  const name = e.member.nick || userName(e.member.user);
  const note = away ? null : s.activity[uid];
  return (
    <view
      {...bind}
      className={`Member SbMember ${hover ? 'Member-hover' : ''} ${pressed ? 'Pressed-row' : ''} ${mo('enter-row')}`}
      style={{ animationDelay: `${Math.min(index, 14) * 16}ms`, opacity: away && !hover ? 0.45 : 1 }}
      bindtap={onTap}
    >
      <Avatar id={uid} label={name} src={s.images[`u:${uid}`]} size={34} show={showOf(e.status)} halo />
      <view className="SbMemberText">
        <view className="SbNameRow">
          <text className={`SbMemberName L1${inkClass(ink)}`} style={ink ?? { color: p.text }} text-maxline="1">
            {name}
          </text>
          {guild.owner_id === uid ? <Crown /> : null}
          <RoleMark s={s} role={iconRole(guild, e.member)} />
          <BotTag s={s} u={e.member.user} />
        </view>
        {note ? (
          <text className="SbMemberNote L1" text-maxline="1">
            {note}
          </text>
        ) : null}
      </view>
    </view>
  );
}

const MemberPanel = steady(MemberPanelView);
function MemberPanelView({
  s,
  guild,
  className,
  onProfile,
  onMore,
  onClose,
  gesture,
}: {
  /** Phones: close the panel (shows a back button). */
  onClose?: () => void;
  /** Phones: swipe right to close (see gestures.tsx). */
  gesture?: GestureProps;
  s: SbState;
  guild: SbGuild;
  className: string;
  onProfile: (id: string) => void;
  /** Ask for the next page of members, starting at `start`. */
  onMore: (start: number) => void;
}) {
  const p = usePalette();
  const list = s.lists[guild.id];
  const more = !!list && list.entries.length < list.memberCount && list.next < list.memberCount + MEMBER_PAGE;
  // One request per page: remember which page was asked for.
  const [asked, setAsked] = useState(-1);
  const loadMore = () => {
    if (!list || !more || asked === list.next) return;
    setAsked(list.next);
    onMore(list.next);
  };
  const groups = useMemo(() => memberGroups(guild, list, s), [guild, list, s.presence, s.members]);
  const online = useMemo(() => onlineCount(list, s), [list, s.presence]);
  // Collapsed sections, per server, for this session.
  const [shut, setShut] = useState<Record<string, boolean>>({});
  // Some instances never answer the member-list request.
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (list) return;
    const t = setTimeout(() => setLate(true), 9000);
    return () => clearTimeout(t);
  }, [guild.id, !!list]);
  let i = 0;
  return (
    <view {...gesture} className={`Members SbMembers ${className}`}>
      <view className="PanelTop">
        {onClose ? <IconBtn icon="back" onTap={onClose} size={36} title="Back" /> : null}
        <text className="PanelTitle">Members</text>
        <view className="FootGap" />
        {list ? (
          <view className="SbOnline">
            <view className="StateDot" style={{ backgroundColor: p.ok }} />
            <text className="PanelCount">
              {`${num(online)}${onlineAll(list) ? '' : '+'} online · ${num(list.memberCount)}`}
            </text>
          </view>
        ) : null}
      </view>
      <scroll-view className="MembersScroll SwipeScroll" scroll-orientation="vertical" lower-threshold={240} bindscrolltolower={loadMore}>
        {!list ? (
          <view className="SbSideNote">
            {late ? null : <Spinner size={12} />}
            <text className="SectionEmpty">{late ? `${s.instance} didn't send a member list.` : 'Loading members…'}</text>
          </view>
        ) : (
          groups.map((g) => {
            const key = `${guild.id}:${g.id}`;
            const closed = !!shut[key];
            return (
              <view key={g.id} className="MemberSection">
                <view className="SbMemberHead" bindtap={() => setShut({ ...shut, [key]: !closed })}>
                  <text className="MemberSectionLabel SbMemberLabel L1" text-maxline="1">
                    {`${g.label.toUpperCase()} — ${num(g.count)}`}
                  </text>
                  <view className={`SectionChevron ${closed ? 'SectionChevron-closed' : ''}`}>
                    <Icon name="chevronDown" color={p.text3} size={11} />
                  </view>
                </view>
                {closed
                  ? null
                  : g.entries.map((e) => <MemberRow key={e.member.user.id} s={s} guild={guild} e={e} index={i++} onTap={() => onProfile(e.member.user.id)} />)}
              </view>
            );
          })
        )}
        {more ? (
          <view className="SbMembersMore">
            <text className="SectionEmpty SbMembersMoreText">
              {`Showing ${num(list!.entries.length)} of ${num(list!.memberCount)} members.`}
            </text>
            {asked === list!.next ? (
              <Spinner size={12} />
            ) : (
              <Btn label="Load more" kind="plain" onTap={loadMore} />
            )}
          </view>
        ) : null}
        <view className="ListPad" />
      </scroll-view>
    </view>
  );
}

// ---------------------------------------------------------------- profile card

function ProfileCard({
  s,
  exiting,
  onClose,
  onMessage,
  command,
  onConfirm,
  onModerate,
  onGuild,
  onEdit,
  onNick,
  onTimeout,
  onLink,
}: {
  /** A link in their profile whose text hides where it goes: ask before opening it. */
  onLink: (url: string) => void;
  /** Edit your own profile. */
  onEdit: () => void;
  onNick: (guildId: string, user: SbUser, nick: string) => void;
  onTimeout: (guildId: string, user: SbUser) => void;
  s: SbState;
  exiting: boolean;
  onClose: () => void;
  /** Open a mutual server. */
  onGuild: (guildId: string) => void;
  onMessage: (userId: string) => void;
  command: (c: Command) => void;
  onConfirm: (what: 'remove' | 'block', r: SbRelationship) => void;
  onModerate: (what: 'kick' | 'ban', guildId: string, user: SbUser) => void;
}) {
  const p = usePalette();
  const [picker, setPicker] = useState(false);
  const [permsOpen, setPermsOpen] = useState(false);
  const [allMutual, setAllMutual] = useState(false);
  const pr = s.profile;
  const last = useRef(pr);
  if (pr) last.current = pr;
  const cur = last.current;
  if (!cur) return null;
  const d = cur.data;
  const u = d?.user ?? s.users[cur.userId];
  const guild = cur.guildId ? s.guilds.find((g) => g.id === cur.guildId) : undefined;
  // The gateway's copy is the newer one (a nickname, role or time-out just changed).
  const live = guild ? s.members[guild.id]?.[cur.userId] : undefined;
  const member = live ? { ...live, joined_at: live.joined_at ?? d?.member?.joined_at } : d?.member;
  const roles = memberRoles(guild, member ?? undefined);
  const color = roleColor(guild, member ?? undefined);
  const banner = s.images[`ub:${cur.userId}`];
  const name = u ? memberName(s, guild?.id, u) : 'Unknown';
  const isMe = s.me?.id === cur.userId;
  const status = s.presence[cur.userId];
  const joined = member?.joined_at ? Date.parse(member.joined_at) : 0;
  const render = (t: string) => readable(t, s);
  const rel = relationshipWith(s, cur.userId);
  // Giving roles: Manage Roles, and only roles below your own highest.
  const manageRoles = !!guild && !!member && can(s, guild, null, P.MANAGE_ROLES);
  const top = guild ? myTopRole(s, guild) : -1;
  const givable = guild && member ? (guild.roles ?? []).filter((r) => r.id !== guild.id && !member.roles.includes(r.id) && r.position < top) : [];
  const relEntry: SbRelationship = { id: cur.userId, kind: rel, user: u ?? null };
  // Kick and ban: the permission, and a highest role above theirs (the owner can't be removed).
  const theirTop = guild && member ? Math.max(0, ...(guild.roles ?? []).filter((r) => member.roles.includes(r.id)).map((r) => r.position)) : 0;
  const outranks = !!guild && !!member && !isMe && guild.owner_id !== cur.userId && top > theirTop;
  const mayKick = outranks && can(s, guild!, null, P.KICK_MEMBERS);
  const mayBan = outranks && can(s, guild!, null, P.BAN_MEMBERS);
  const mayTime = outranks && canHighGuild(guild!, s, MODERATE_MEMBERS);
  const mayNick = !!guild && !!member && (isMe ? can(s, guild, null, P.CHANGE_NICKNAME) || can(s, guild, null, P.MANAGE_NICKNAMES) : outranks && can(s, guild, null, P.MANAGE_NICKNAMES));
  const timedOut = !!member?.timed_out_until && member.timed_out_until > Date.now();
  const perms = guild && member ? memberPerms(guild, cur.userId, member.roles) : null;
  const badges = d ? profileBadges(d) : [];
  const ink = nameInk(guild, member ?? undefined);
  const mutual = isMe ? [] : (d?.mutual_guilds ?? []).map((id) => s.guilds.find((g) => g.id === id)).filter((g): g is SbGuild => !!g);
  const mutualShown = allMutual ? mutual : mutual.slice(0, 4);
  return (
    <Scrim exiting={exiting} onClose={onClose}>
      <view className={`SbProfile ${exiting ? mo('exit-pop') : mo('enter-pop')}`} catchtap={() => {}}>
        {/* Scrolls when a long bio makes the card taller than the window. */}
        <scroll-view className="SbProfileScroll" scroll-orientation="vertical">
          <view className="SbProfileInner">
        {banner ? (
          <image src={banner} mode="aspectFill" className="SbProfileBanner" />
        ) : (
          <view className="SbProfileBanner" style={{ backgroundColor: d?.accent_color ? hex(d.accent_color) : color ?? p.accent }} />
        )}
        <view className="SbProfileAv">
          <Avatar id={cur.userId} label={name} src={s.images[`u:${cur.userId}`]} size={80} show={showOf(status)} halo />
        </view>
        <view className="SbProfileBody">
          <view className="SbNameRow">
            <text className={`SbProfileName${inkClass(ink)}`} style={ink ?? undefined} text-maxline="2">
              {name}
            </text>
            {guild && guild.owner_id === cur.userId ? <Crown size={17} /> : null}
            <BotTag s={s} u={u} />
          </view>
          <text className="SbProfileUser L1" text-maxline="1">
            {u ? userTag(u) : cur.userId}
            {d?.pronouns ? ` · ${d.pronouns}` : ''}
            {rel === REL.FRIEND ? ' · Friend' : rel === REL.BLOCKED ? ' · Blocked' : ''}
          </text>
          {badges.length ? (
            <view className="SbBadges">
              {badges.map((b) => (
                <view key={b.id} className={`SbBadge ${mo('enter-fade')}`} accessibility-element accessibility-label={`Badge: ${b.description}`}>
                  {b.icon && s.images[`b:${b.icon}`] ? (
                    <image src={s.images[`b:${b.icon}`]} mode="aspectFit" className="SbBadgeImg" />
                  ) : (
                    <Icon name={b.id === 'flag0' || b.id === 'flag18' ? 'shield' : 'sparkle'} color={p.accent} size={13} />
                  )}
                  <text className="SbBadgeText L1" text-maxline="1">
                    {b.description}
                  </text>
                </view>
              ))}
            </view>
          ) : null}
          <view className="SbProfileStatus">
            <view className="StateDot" style={{ backgroundColor: status === 'online' ? p.ok : status === 'idle' ? p.away : status === 'dnd' ? p.dnd : p.text3 }} />
            <text className="SbProfileStatusText" text-maxline="2">
              {STATUS_LABEL[status ?? 'offline'] ?? 'Offline'}
              {status && status !== 'offline' && s.activity[cur.userId] ? ` · ${s.activity[cur.userId]}` : ''}
            </text>
          </view>
          {cur.error ? (
            <text className="SbProfileErr">{cur.error}</text>
          ) : !d ? (
            <view className="SbTopRow SbProfileLoading">
              <Spinner size={12} />
              <text className="SbTopText">Loading profile…</text>
            </view>
          ) : null}
          {d?.bio ? (
            <view className="SbProfileSec">
              <text className="SbProfileLabel">ABOUT ME</text>
              <Markdown
                text={d.bio}
                cls="SbProfileText"
                ctx={{
                  leaf: (t, size) => richNodes(readableParts(t, s, [], guild?.id), undefined, (eid, name, key) => <InlineEmoji key={key} s={s} media={(k, url) => command({ type: 'sb_media', key: k, url })} id={eid} name={name} />, size),
                  plain: render,
                  onLink: (url, masked) => (masked ? onLink(url) : openUrl(url)),
                }}
              />
            </view>
          ) : null}
          {joined || u ? (
            <view className="SbProfileSec">
              <text className="SbProfileLabel">MEMBER SINCE</text>
              <view className="SbProfileDates">
                {u ? <text className="SbProfileText">{`${s.instance}: ${dateLabel(snowflakeMs(u.id))}`}</text> : null}
                {joined && guild ? <text className="SbProfileText">{`${guild.name}: ${dateLabel(joined)}`}</text> : null}
              </view>
            </view>
          ) : null}
          {roles.length || (manageRoles && givable.length) ? (
            <view className="SbProfileSec">
              <text className="SbProfileLabel">{roles.length === 1 ? 'ROLE' : 'ROLES'}</text>
              <view className="SbRoles">
                {roles.map((r) => (
                  <view key={r.id} className="SbRoleChip">
                    {manageRoles && r.position < top ? (
                      <view className="SbRoleX" bindtap={() => command({ type: 'sb_member_role', guild_id: guild!.id, user_id: cur.userId, role_id: r.id, add: false })}>
                        <Icon name="x" color={r.color ? hex(r.color) : p.text2} size={10} stroke={2.4} />
                      </view>
                    ) : (
                      <view className="SbRoleDot" style={r.color ? rolePaint(r) : { backgroundColor: p.text3 }} />
                    )}
                    <RoleMark s={s} role={r} />
                    <text className="SbRoleName L1" text-maxline="1">
                      {r.name}
                    </text>
                  </view>
                ))}
                {manageRoles && givable.length ? (
                  <view className="SbRoleChip SbRoleAdd" bindtap={() => setPicker((v) => !v)}>
                    <Icon name="plus" color={p.text2} size={11} />
                    <text className="SbRoleName">Add role</text>
                  </view>
                ) : null}
              </view>
              {picker ? (
                <RolePicker
                  roles={givable}
                  onClose={() => setPicker(false)}
                  onPick={(r) => {
                    setPicker(false);
                    command({ type: 'sb_member_role', guild_id: guild!.id, user_id: cur.userId, role_id: r.id, add: true });
                  }}
                />
              ) : null}
            </view>
          ) : null}
          {perms && guild ? (
            <view className="SbProfileSec">
              <view className="SbPermHead" bindtap={perms.all === 'owner' ? undefined : () => setPermsOpen((v) => !v)}>
                <Icon name="key" color={p.text3} size={13} />
                <text className="SbPermText L1" text-maxline="1">
                  {perms.all === 'owner'
                    ? `Owns ${guild.name}: every permission`
                    : perms.all === 'admin'
                      ? `Administrator in ${guild.name}`
                      : `${perms.names.length === 1 ? '1 permission' : `${perms.names.length} permissions`} in ${guild.name}`}
                </text>
                {perms.all === 'owner' || !perms.names.length ? null : (
                  <view className={`SectionChevron ${permsOpen ? '' : 'SectionChevron-closed'}`}>
                    <Icon name="chevronDown" color={p.text3} size={12} />
                  </view>
                )}
              </view>
              {permsOpen && perms.names.length ? (
                <view className={`SbRoles SbPermList ${mo('enter-fade')}`}>
                  {perms.names.map((n) => (
                    <view key={n} className="SbRoleChip SbPermChip">
                      <text className="SbRoleName SbPermName">{n}</text>
                    </view>
                  ))}
                </view>
              ) : null}
              {permsOpen ? <text className="SetHint SbPermHint">From their roles. A channel can add or take away some of these.</text> : null}
            </view>
          ) : null}
          {mutual.length ? (
            <view className="SbProfileSec">
              <text className="SbProfileLabel">{`MUTUAL SERVERS · ${mutual.length}`}</text>
              {mutualShown.map((g) => (
                <view key={g.id} className="SbMutual" bindtap={() => onGuild(g.id)}>
                  <Avatar id={g.id} label={g.name} src={s.images[`g:${g.id}`]} size={24} room />
                  <text className="SbMutualName L1" text-maxline="1">
                    {g.name}
                  </text>
                  <Icon name="chevronRight" color={p.text3} size={12} />
                </view>
              ))}
              {mutual.length > mutualShown.length ? (
                <text className="SbFailedAct SbMutualMore" bindtap={() => setAllMutual(true)}>
                  {`Show all ${mutual.length}`}
                </text>
              ) : null}
            </view>
          ) : null}
          {!isMe && u && d ? <NoteBox key={cur.userId} s={s} userId={cur.userId} command={command} /> : null}
          <view className="SbProfileActions">
            {isMe ? (
              <view className="SbProfileMain">
                <Btn full label="Edit profile" icon="pencil" onTap={onEdit} />
              </view>
            ) : null}
            {!isMe && u && rel !== REL.BLOCKED ? (
              <view className="SbProfileMain">
                <Btn full label="Message" icon="chat" onTap={() => onMessage(cur.userId)} />
              </view>
            ) : null}
            {!isMe && u ? (
              <view className={rel === REL.BLOCKED ? 'SbProfileMain' : 'SbProfileAct'}>
                {rel === REL.FRIEND ? (
                  <Btn label="Remove" kind="secondary" icon="x" onTap={() => onConfirm('remove', relEntry)} />
                ) : rel === REL.INCOMING ? (
                  <Btn label="Accept" kind="secondary" icon="userCheck" onTap={() => command({ type: 'sb_set_relationship', user_id: cur.userId, kind: 'friend' })} />
                ) : rel === REL.OUTGOING ? (
                  <Btn label="Pending" kind="secondary" icon="clock" onTap={() => command({ type: 'sb_remove_relationship', user_id: cur.userId })} />
                ) : rel === REL.BLOCKED ? (
                  <Btn full label="Unblock" kind="secondary" onTap={() => command({ type: 'sb_remove_relationship', user_id: cur.userId })} />
                ) : (
                  <Btn label="Add friend" kind="secondary" icon="userPlus" onTap={() => command({ type: 'sb_set_relationship', user_id: cur.userId, kind: 'friend' })} />
                )}
              </view>
            ) : null}
          </view>
          {rel === REL.OUTGOING ? <text className="SetHint">Friend request sent. Tap "Pending" to cancel it.</text> : null}
          {!isMe && u && rel !== REL.BLOCKED ? (
            <view className="SbProfileMod">
              <view className="SbProfileMain">
                <Btn full label="Block" kind="danger" icon="ban" onTap={() => onConfirm('block', relEntry)} />
              </view>
            </view>
          ) : null}
          {u && guild && (mayNick || mayTime) ? (
            <view className="SbProfileMod">
              {mayNick ? (
                <view className="SbProfileMain">
                  <Btn full label={member?.nick ? 'Change nickname' : 'Set a nickname'} kind="secondary" onTap={() => onNick(guild.id, u, member?.nick ?? '')} />
                </view>
              ) : null}
              {mayTime ? (
                <view className={mayNick ? 'SbProfileAct' : 'SbProfileMain'}>
                  <Btn full={!mayNick} label={timedOut ? 'Timed out' : 'Time out'} kind="secondary" icon="clock" onTap={() => onTimeout(guild.id, u)} />
                </view>
              ) : null}
            </view>
          ) : null}
          {u && guild && (mayKick || mayBan) ? (
            <view className="SbProfileMod">
              {mayKick ? (
                <view className="SbProfileMain">
                  <Btn full label={`Kick from ${guild.name}`} kind="secondary" onTap={() => onModerate('kick', guild.id, u)} />
                </view>
              ) : null}
              {mayBan ? (
                <view className={mayKick ? 'SbProfileAct' : 'SbProfileMain'}>
                  <Btn full={!mayKick} label="Ban" kind="danger" icon="ban" onTap={() => onModerate('ban', guild.id, u)} />
                </view>
              ) : null}
            </view>
          ) : null}
        </view>
          </view>
        </scroll-view>
        <view className="SbProfileClose">
          <IconBtn icon="x" onTap={onClose} size={26} />
        </view>
      </view>
    </Scrim>
  );
}

// ---------------------------------------------------------------- menus and sheets

function SbMenu({
  s,
  exiting,
  left,
  width,
  onSettings,
  onSwitch,
  onSignOut,
  onProfile,
  onClose,
  onStatus,
  onEdit,
  onDevices,
  onCustom,
  onClearCustom,
}: {
  onCustom: () => void;
  onClearCustom: () => void;
  onEdit: () => void;
  onDevices: () => void;
  s: SbState;
  exiting: boolean;
  left: number;
  /** As wide as the bar it opens from. */
  width: number;
  onSettings: () => void;
  onSwitch: () => void;
  onSignOut: () => void;
  onProfile: () => void;
  onClose: () => void;
  onStatus: (st: 'online' | 'idle' | 'dnd' | 'invisible') => void;
}) {
  const p = usePalette();
  const mine = myStatus(s);
  const custom = s.settings?.custom;
  const dots: { st: 'online' | 'idle' | 'dnd' | 'invisible'; label: string; color: string }[] = [
    { st: 'online', label: 'Online', color: p.ok },
    { st: 'idle', label: 'Idle', color: p.away },
    { st: 'dnd', label: 'Do not disturb', color: p.dnd },
    { st: 'invisible', label: 'Invisible', color: p.text3 },
  ];
  return (
    <view className="ScrimClear" bindtap={onClose}>
      <view className={`Popover ${exiting ? mo('exit-drop') : mo('enter-drop')}`} style={{ left: `${left}px`, width: `${width}px` }} catchtap={() => {}}>
        <view className="PopHead" bindtap={onProfile}>
          <Avatar id={s.me?.id ?? '?'} label={userName(s.me)} src={s.me ? s.images[`u:${s.me.id}`] : null} size={40} />
          <view className="PopInfo">
            <text className="PopName L1" text-maxline="1">
              {userName(s.me)}
            </text>
            <text className="PopJid L1" text-maxline="1">
              {s.me ? `${userTag(s.me)} · ${s.instance}` : s.instance}
            </text>
          </view>
        </view>
        <view className="MenuSep" />
        <view className="SbStatusRow">
          {dots.map((d) => {
            const on = d.st === mine;
            return (
              <view key={d.st} className={`SbStatusPick ${on ? 'SbStatusPick-on' : ''}`} bindtap={() => onStatus(d.st)}>
                <view className="StateDot" style={{ backgroundColor: d.color }} />
                <text className={`SbStatusText ${on ? 'SbStatusText-on' : ''}`}>{d.label}</text>
              </view>
            );
          })}
        </view>
        <view className="MenuSep" />
        {custom ? (
          <view className="SbCustom">
            <view className="SbCustomMain" bindtap={onCustom} accessibility-element accessibility-label={`Custom status: ${customLabel(custom)}. Change`}>
              <text className="SbCustomText" text-maxline="2">
                {customLabel(custom)}
              </text>
              {custom.expires_at ? <text className="SbCustomEnds">Clears {atLabel(custom.expires_at, Date.now())}</text> : null}
            </view>
            <IconBtn icon="x" size={24} title="Clear status" onTap={onClearCustom} />
          </view>
        ) : (
          <MenuItem icon="smile" label="Set a custom status…" onTap={onCustom} />
        )}
        <view className="MenuSep" />
        <MenuItem icon="user" label="View my profile" onTap={onProfile} />
        <MenuItem icon="pencil" label="Edit profile" onTap={onEdit} />
        <MenuItem icon="monitor" label="Signed-in devices" onTap={onDevices} />
        <MenuItem icon="at" label="Switch to XMPP" onTap={onSwitch} />
        <MenuItem icon="settings" label="Settings…" onTap={onSettings} />
        <view className="MenuSep" />
        <MenuItem icon="logout" label="Sign out of Spacebar" danger onTap={onSignOut} />
      </view>
    </view>
  );
}

function GuildMenu({
  s,
  guild,
  exiting,
  left,
  top,
  onInvite,
  onSettings,
  onLeave,
  onClose,
  onCreateChannel,
  onNotify,
  onRead,
  onArrange,
}: {
  onArrange: () => void;
  onNotify: () => void;
  onRead: (() => void) | null;
  s: SbState;
  guild: SbGuild;
  exiting: boolean;
  left: number;
  top: number;
  onInvite: (() => void) | null;
  onSettings: () => void;
  onLeave: () => void;
  onClose: () => void;
  onCreateChannel: () => void;
}) {
  const owner = !!s.me && guild.owner_id === s.me.id;
  const manage = can(s, guild, null, P.MANAGE_CHANNELS);
  return (
    <view className="ScrimClear" bindtap={onClose}>
      <view className={`Popover SbGuildMenu ${exiting ? mo('exit-drop') : mo('enter-drop')}`} style={{ left: `${left}px`, top: `${top}px` }} catchtap={() => {}}>
        {onRead ? <MenuItem icon="checks" label="Mark as read" onTap={onRead} /> : null}
        <MenuItem icon="bell" label="Notifications" onTap={onNotify} />
        {onInvite ? <MenuItem icon="plus" label="Invite people" onTap={onInvite} /> : null}
        <MenuItem icon="settings" label="Server settings" onTap={onSettings} />
        <MenuItem icon="folder" label="Arrange servers" onTap={onArrange} />
        {manage ? <MenuItem icon="hash" label="Create channel" onTap={onCreateChannel} /> : null}
        {owner ? null : (
          <>
            <view className="MenuSep" />
            <MenuItem icon="door" label="Leave server" danger onTap={onLeave} />
          </>
        )}
      </view>
    </view>
  );
}

type ServerTab = 'overview' | 'roles' | 'emoji' | 'invites' | 'bans';

function ServerSheet({
  s,
  guild,
  exiting,
  onClose,
  onSave,
  onLeave,
  onDelete,
  command,
  onDeleteRole,
  startRole,
  startTab,
  act,
}: {
  startTab?: ServerTab;
  act: (a: SbAction) => void;
  s: SbState;
  guild: SbGuild;
  exiting: boolean;
  onClose: () => void;
  onSave: (name: string, description: string) => void;
  onLeave: () => void;
  /** Delete the server (owner only). */
  onDelete: () => void;
  command: (c: Command) => void;
  onDeleteRole: (r: SbRole) => void;
  /** Design preview: open the Roles tab on this role. */
  startRole?: string;
}) {
  const p = usePalette();
  const [tab, setTab] = useState<ServerTab>(startTab ?? (startRole ? 'roles' : 'overview'));
  const manage = can(s, guild, null, P.MANAGE_GUILD);
  const manageRoles = can(s, guild, null, P.MANAGE_ROLES);
  const [roleId, setRoleId] = useState<string | null>(startRole ?? null);
  const editing = roleId ? (guild.roles ?? []).find((r) => r.id === roleId) : undefined;
  // A role created here opens in the editor when it arrives.
  const waitNew = useRef<number | null>(null);
  useEffect(() => {
    if (waitNew.current === null) return;
    const roles = guild.roles ?? [];
    if (roles.length > waitNew.current) {
      const newest = roles.slice().sort((a, b) => (a.id.length - b.id.length || (a.id < b.id ? -1 : 1)))[roles.length - 1];
      setRoleId(newest.id);
      waitNew.current = null;
    }
  }, [(guild.roles ?? []).length]);
  const form = useRef({ name: guild.name, description: guild.description ?? '' });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  // The instance answers a save with a guild update.
  useEffect(() => setSaving(false), [guild.name, guild.description]);
  useEffect(() => {
    if (!saving) return;
    const t = setTimeout(() => setSaving(false), 8000);
    return () => clearTimeout(t);
  }, [saving]);
  const owner = guild.owner_id ? s.users[guild.owner_id] ?? s.members[guild.id]?.[guild.owner_id]?.user : undefined;
  const mine = s.me ? s.members[guild.id]?.[s.me.id] : undefined;
  const list = s.lists[guild.id];
  const total = memberTotal(s, guild);
  // The instance counts members and roles for this sheet; what was loaded of the list stands in on ones that can't.
  useEffect(() => {
    if (s.conn !== 'online') return;
    command({ type: 'sb_role_counts', guild_id: guild.id });
    if (guild.owner_id && !owner) command({ type: 'sb_profile', user_id: guild.owner_id, guild_id: guild.id });
  }, [guild.id]);
  const counts = new Map<string, number>(Object.entries(s.roleCounts[guild.id] ?? {}));
  if (!counts.size && list && list.entries.length >= list.memberCount) for (const e of list.entries) for (const r of e.member.roles) counts.set(r, (counts.get(r) ?? 0) + 1);
  const banner = s.images[`gb:${guild.id}`];
  const save = () => {
    const name = form.current.name.trim();
    if (!name) return setErr('A server needs a name.');
    setErr('');
    setSaving(true);
    onSave(name, form.current.description.trim());
  };
  return (
    <SheetFrame title="Server settings" exiting={exiting} onClose={onClose} wide>
      <view className="SbServerHead">
        {banner ? <image src={banner} mode="aspectFill" className="SbServerBanner" /> : null}
        <view className="SbServerId">
          <view className="SbServerIcon">
            {s.images[`g:${guild.id}`] ? (
              <image src={s.images[`g:${guild.id}`]} mode="aspectFill" className="SbServerIconImg" />
            ) : (
              <text className="RailLetters" style={{ color: nameColor(guild.id, p.dark) }}>
                {glyphs(guild.name, 2).toUpperCase()}
              </text>
            )}
          </view>
          <view className="SbServerName">
            <text className="SbProfileName L1" text-maxline="1">
              {guild.name}
            </text>
            <text className="SbProfileUser L1" text-maxline="1">
              {total === null ? '' : `${num(total)} ${total === 1 ? 'member' : 'members'} · `}created {dateLabel(snowflakeMs(guild.id))}
            </text>
          </view>
        </view>
      </view>
      <view className="SheetTabs">
        <Tabs
          className="SbServerTabs"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'overview' as ServerTab, label: isCompact() ? 'About' : 'Overview' },
            { value: 'roles' as ServerTab, label: `Roles${guild.roles && !isCompact() ? ` · ${guild.roles.length}` : ''}` },
            ...(can(s, guild, null, P.MANAGE_EMOJI) ? [{ value: 'emoji' as ServerTab, label: 'Emoji' }] : []),
            ...(manage ? [{ value: 'invites' as ServerTab, label: 'Invites' }] : []),
            ...(can(s, guild, null, P.BAN_MEMBERS) ? [{ value: 'bans' as ServerTab, label: 'Bans' }] : []),
          ]}
        />
      </view>
      {tab === 'overview' ? (
        <view key="ov" className={`SheetBody SbServerBody ${mo('enter-fade')}`}>
          {manage ? (
            <>
              <GuildPictures s={s} guild={guild} act={act} />
              <text className="LoginLabel">Server name</text>
              <Field id="sb-guild-name" placeholder="Server name" defaultValue={guild.name} onInput={(v) => (form.current.name = v)} onConfirm={save} next="sb-guild-desc" />
              <text className="LoginLabel">Description</text>
              <Field
                id="sb-guild-desc"
                placeholder="What this server is about"
                defaultValue={guild.description ?? ''}
                onInput={(v) => (form.current.description = v)}
                onConfirm={save}
                prev="sb-guild-name"
              />
              {err ? <text className="LoginError">{err}</text> : null}
              <view className="LoginActions">
                <Btn label={saving ? 'Saving…' : 'Save changes'} busy={saving} onTap={save} />
              </view>
            </>
          ) : (
            <view className="SbProfileSec SbProfileSec-first">
              <text className="SbProfileLabel">DESCRIPTION</text>
              <text className="SbProfileText">{guild.description || 'No description.'}</text>
            </view>
          )}
          <view className="WelcomeFacts SbServerFacts">
            <view className="Fact">
              <text className="FactLabel">OWNER</text>
              <view className="SbNameRow SbOwner">
                {guild.owner_id ? <Crown /> : null}
                <text className="FactValue">{owner ? memberName(s, guild.id, owner) : guild.owner_id ? 'someone not loaded yet' : 'none'}</text>
              </view>
            </view>
            <view className="Fact">
              <text className="FactLabel">ROLES</text>
              <text className="FactValue" text-maxline="2">
                {mine ? memberRoles(guild, mine).map((r) => r.name).join(', ') || 'none' : 'unknown'}
              </text>
            </view>
            <view className="Fact">
              <text className="FactLabel">ACCESS</text>
              <text className="FactValue">{manage ? 'you can edit this server' : 'view only'}</text>
            </view>
          </view>
          <text className="SetHint">Channels are added from the server menu and edited with the gear beside them.</text>
          {s.me && guild.owner_id !== s.me.id ? (
            <view className="SbServerLeave">
              <Btn label="Leave server" kind="danger" icon="door" onTap={onLeave} />
            </view>
          ) : s.me ? (
            <view className="SbServerLeave">
              <Btn label="Delete server" kind="danger" icon="trash" onTap={onDelete} />
            </view>
          ) : null}
        </view>
      ) : tab === 'emoji' ? (
        <EmojiTab key="emoji" s={s} guild={guild} command={command} act={act} emojiOf={(name, id) => <EmojiImg s={s} media={(key, url) => command({ type: 'sb_media', key, url })} id={id} name={name} size={24} />} />
      ) : tab === 'invites' ? (
        <InvitesTab key="inv" s={s} guild={guild} command={command} act={act} />
      ) : tab === 'bans' ? (
        <BansTab key="bans" s={s} guild={guild} command={command} act={act} />
      ) : editing && manageRoles ? (
        <RoleEditor key={editing.id} s={s} guild={guild} role={editing} command={command} onBack={() => setRoleId(null)} onDelete={(r) => (setRoleId(null), onDeleteRole(r))} />
      ) : (
        <scroll-view key="roles" className={`SbRolesList ${mo('enter-fade')}`} scroll-orientation="vertical">
          {manageRoles ? (
            <view className="SbRolesBar">
              <text className="SetHint SbRolesHint">Tap a role to edit it. Higher roles come first.</text>
              <Btn
                label="Create role"
                kind="secondary"
                icon="plus"
                onTap={() => {
                  waitNew.current = (guild.roles ?? []).length;
                  command({ type: 'sb_create_role', guild_id: guild.id, name: 'new role' });
                }}
              />
            </view>
          ) : null}
          {manageRoles ? (
            <view className="SbRoleRow SbRoleRow-tap" bindtap={() => setRoleId(guild.id)}>
              <view className="SbRoleDotBig" style={{ backgroundColor: p.text3 }} />
              <text className="SbRoleRowName L1" text-maxline="1">
                @everyone
              </text>
              <text className="MemberTag">default permissions</text>
              <Icon name="chevronRight" color={p.text3} size={13} />
            </view>
          ) : null}
          {(guild.roles ?? [])
            .filter((r) => r.id !== guild.id)
            .map((r) => (
              <view key={r.id} className={`SbRoleRow ${manageRoles ? 'SbRoleRow-tap' : ''}`} bindtap={manageRoles ? () => setRoleId(r.id) : undefined}>
                <view className="SbRoleDotBig" style={r.color ? rolePaint(r) : { backgroundColor: p.text3 }} />
                <text className={`SbRoleRowName L1${r.blend?.length ? ' Glow' : ''}`} style={r.color ? roleInk(r) : undefined} text-maxline="1">
                  {r.name}
                </text>
                <RoleMark s={s} role={r} />
                {r.hoist ? <text className="MemberTag">listed separately</text> : null}
                {counts.size ? <text className="SbRoleCount">{num(counts.get(r.id) ?? 0)}</text> : null}
                {manageRoles ? <Icon name="chevronRight" color={p.text3} size={13} /> : null}
              </view>
            ))}
          {!(guild.roles ?? []).some((r) => r.id !== guild.id) ? <text className="SectionEmpty">This server has no roles besides @everyone.</text> : null}
          <view className="ListPad" />
        </scroll-view>
      )}
    </SheetFrame>
  );
}

function InviteSheet({ s, exiting, onClose, onNew }: { s: SbState; exiting: boolean; onClose: () => void; onNew: (channelId: string, age: number, uses: number) => void }) {
  const p = usePalette();
  const last = useRef(s.invite);
  if (s.invite) last.current = s.invite;
  const inv = last.current;
  const [copied, setCopied] = useState(false);
  if (!inv) return null;
  const guild = guildOf(s, inv.channelId);
  const chan = guild?.channels?.find((c) => c.id === inv.channelId);
  return (
    <SheetFrame title={`Invite people to ${guild?.name ?? 'this server'}`} exiting={exiting} onClose={onClose}>
      <view className="SheetBody SbInviteBody">
        {inv.error ? (
          <view className="SbTopRow SbInviteRow">
            <Icon name="alert" color={p.danger} size={13} />
            <text className="SbTopText SbTopText-err">{inv.error}</text>
          </view>
        ) : !inv.code ? (
          <view className="SbTopRow SbInviteRow">
            <Spinner size={12} />
            <text className="SbTopText">Creating an invite…</text>
          </view>
        ) : (
          <>
            <text className="ExplainText">Share this code. People enter it in their Spacebar app to join, landing in #{chan?.name ?? 'channel'}.</text>
            <view className={`SbInviteCode ${mo('enter-pop')}`}>
              <text className="SbInviteCodeText L1" text-maxline="1">
                {inv.code}
              </text>
              <Btn
                label={copied ? 'Copied' : 'Copy'}
                kind={copied ? 'secondary' : 'primary'}
                icon={copied ? 'check' : undefined}
                onTap={() => copyText(inv.code ?? '').then((ok) => setCopied(ok))}
              />
            </view>
            <text className="SetHint">For {s.instance}.</text>
          </>
        )}
        <InviteOptions onNew={(age, uses) => (setCopied(false), onNew(inv.channelId, age, uses))} />
      </view>
    </SheetFrame>
  );
}

function LeaveSheet({ guild, exiting, onClose, onLeave }: { guild: SbGuild; exiting: boolean; onClose: () => void; onLeave: () => void }) {
  return (
    <SheetFrame title={`Leave ${guild.name}?`} exiting={exiting} onClose={onClose}>
      <view className="SheetBody SbLeaveBody">
        <text className="ExplainText">You won't see its channels any more. To come back you'll need a new invite.</text>
        <view className="SbLeaveActions">
          <Btn label="Cancel" kind="secondary" onTap={onClose} />
          <view className="FootGap" />
          <Btn label="Leave server" kind="danger" icon="door" onTap={onLeave} />
        </view>
      </view>
    </SheetFrame>
  );
}

// ---------------------------------------------------------------- shell

export const SbShell = steady(SbShellView, { raw: ['otherBar'] });
function SbShellView({
  s,
  width,
  preview,
  menu,
  menuExiting,
  act,
  command,
  onView,
  onOpen,
  onSend,
  onOlder,
  onMenu,
  onCloseMenu,
  onSettings,
  onSwitch,
  xmppUnread,
  onSignOut,
  onE2eeInfo,
  onDismiss,
  onUpdate,
  collapsed,
  onToggleCollapsed,
  backRef,
  onBackState,
  onChatState,
  audio,
  onAudio,
  onVolume,
  endOther,
  otherBar,
}: {
  onVolume: (id: string, percent: number) => void;
  /** Ends the XMPP call before you join one here. */
  endOther: () => void;
  /** The bar of an XMPP call that is going on. */
  otherBar: (strip: boolean) => any;
  /** The microphone and speakers chosen for calls. */
  audio: AudioChoice;
  onAudio: (a: AudioChoice) => void;
  /** Phones: what the system back button does here (set every render). */
  backRef?: { current: { can: boolean; go: () => void } };
  /** Phones: whether back has something to close here (a channel, the friends page, members). */
  onBackState?: (can: boolean) => void;
  /** Phones: the chat (or a page in its place) covers the list. */
  onChatState?: (shown: boolean) => void;
  s: SbState;
  width: number;
  /** Unread XMPP conversations: shows a dot on the "XMPP" switch. */
  xmppUnread: number;
  /** Saved collapsed sidebar sections: `c:<category id>`, `t:<channel id>`. */
  collapsed: string[];
  onToggleCollapsed: (key: string) => void;
  /** The design preview's flags ('' when live). */
  preview: string;
  menu: boolean;
  menuExiting: boolean;
  /** Reducer actions (profile card, invite). */
  act: (a: SbAction) => void;
  /** Backend commands (never sent in the design preview). */
  command: (c: Command) => void;
  onView: (id: string) => void;
  onOpen: (id: string) => void;
  onSend: (body: string, replyTo?: SbMsg) => void;
  onOlder: () => void;
  onMenu: () => void;
  onCloseMenu: () => void;
  onSettings: () => void;
  onSwitch: () => void;
  onSignOut: () => void;
  onE2eeInfo: () => void;
  onDismiss: (id: number) => void;
  onUpdate: () => void;
}) {
  const sideW = Math.round(Math.min(260, Math.max(200, width * 0.2)));
  const viewGuild = s.view === HOME ? undefined : s.guilds.find((g) => g.id === s.view);
  const activeGuild = guildOf(s, s.active);
  const [membersOpen, setMembersOpen] = useState(true);
  const [guildMenu, setGuildMenu] = useState(preview.includes('sbguildmenu'));
  const [server, setServer] = useState<string | null>(preview.includes('sbserver') || preview.includes('sbroleedit') ? viewGuild?.id ?? null : null);
  const [leave, setLeave] = useState<string | null>(null);
  // The profile editor uses the same loaded profile as the card, which stays closed under it.
  const forEdit = useRef(false);
  const [editMe, setEditMe] = useState(false);
  if (editMe) forEdit.current = true;
  else if (!s.profile) forEdit.current = false;
  const guildMenuP = usePresence(guildMenu && !!viewGuild);
  const serverP = usePresence(!!server);
  const leaveP = usePresence(!!leave);
  const profileP = usePresence(!!s.profile && !forEdit.current);
  const inviteP = usePresence(!!s.invite);
  const lastServer = useRef<string | null>(null);
  if (server) lastServer.current = server;
  const lastLeave = useRef<string | null>(null);
  if (leave) lastLeave.current = leave;
  const serverGuild = s.guilds.find((g) => g.id === lastServer.current);
  const leaveGuild = s.guilds.find((g) => g.id === lastLeave.current);

  // Add a server (join / create), channel settings, confirmations, thread names.
  // The inbox (bell): unread channels and recent mentions.
  const [inbox, setInbox] = useState(preview.includes('sbinbox'));
  const inboxP = usePresence(inbox, 280);
  useEffect(() => {
    if (inbox) return;
    // Forget the mentions once it has closed (they're fetched fresh next time).
    const t = setTimeout(() => act({ t: 'mentions', close: true }), 400);
    return () => clearTimeout(t);
  }, [inbox]);
  // Notification settings (a server, or one of its channels), your profile, devices, nicknames, time-outs.
  const [notifyFor, setNotifyFor] = useState<{ guildId: string; channelId: string | null } | null>(preview.includes('sbnotify') && viewGuild ? { guildId: viewGuild.id, channelId: preview.includes('sbnotifychan') ? '31' : null } : null);
  const notifyP = usePresence(!!notifyFor);
  const lastNotify = useRef(notifyFor);
  if (notifyFor) lastNotify.current = notifyFor;
  const editMeP = usePresence(editMe);
  const [devices, setDevices] = useState(preview.includes('sbdevices'));
  const devicesP = usePresence(devices);
  const [nickFor, setNickFor] = useState<{ guildId: string; user: SbUser; nick: string } | null>(null);
  const nickP = usePresence(!!nickFor);
  const lastNick = useRef(nickFor);
  if (nickFor) lastNick.current = nickFor;
  const [timeFor, setTimeFor] = useState<{ guildId: string; user: SbUser } | null>(null);
  const timeP = usePresence(!!timeFor);
  const lastTime = useRef(timeFor);
  if (timeFor) lastTime.current = timeFor;
  const reactorsP = usePresence(!!s.reactors);
  const lastReactors = useRef(s.reactors);
  if (s.reactors) lastReactors.current = s.reactors;
  // Your custom status; the order of your servers, and folders.
  // The call you're in.
  const [callOpen, setCallOpen] = useState(preview.includes('sbcallsheet'));
  const callP = usePresence(callOpen);
  const ctl = voiceCtl(s, act, command, audio, endOther);
  const [customOpen, setCustomOpen] = useState(preview.includes('sbstatus'));
  const customP = usePresence(customOpen);
  const [arrange, setArrange] = useState<ArrangePage | null>(
    preview.includes('sbarrange') ? { at: 'list' } : preview.includes('sbfolderedit') ? { at: 'folder', id: 11 } : preview.includes('sbfoldernew') ? { at: 'new' } : preview.includes('sbguildpage') ? { at: 'server', id: '7' } : null
  );
  const arrangeP = usePresence(!!arrange);
  const lastArrange = useRef(arrange);
  if (arrange) lastArrange.current = arrange;
  // A server or folder held down on the rail.
  const [held, setHeld] = useState<ArrangePage | null>(null);
  const lastHeld = useRef(held);
  if (held) lastHeld.current = held;
  const heldAt = lastHeld.current;
  const heldGuild = heldAt?.at === 'server' ? s.guilds.find((g) => g.id === heldAt.id) : undefined;
  // A channel, category or conversation's own menu (long press, or the dots on hover).
  const [chanMenu, setChanMenu] = useState<SbChannel | null>(null);
  const editProfile = () => {
    if (!s.me) return;
    // The form starts from the profile as the instance has it.
    setEditMe(true);
    act({ t: 'profile', userId: s.me.id });
    command({ type: 'sb_profile', user_id: s.me.id });
  };
  useEffect(() => {
    if (preview.includes('sbmyform')) editProfile();
    if (preview.includes('sbreactors')) {
      const m = s.chans['31']?.messages.find((x) => x.reactions?.length && x.id);
      const r = m?.reactions?.[0];
      if (m && r) {
        const emoji = r.emoji_id ? `${r.emoji}:${r.emoji_id}` : r.emoji;
        act({ t: 'reactors', at: { channelId: '31', messageId: m.id!, emoji } });
        command({ type: 'sb_reactors', channel_id: '31', message_id: m.id!, emoji });
      }
    }
  }, []);
  const [join, setJoin] = useState<'find' | 'join' | null>(preview.includes('sbfindservers') ? 'find' : preview.includes('sbjoin') ? 'join' : null);
  const lastJoin = useRef<'find' | 'join'>('join');
  if (join) lastJoin.current = join;
  const joinP = usePresence(!!join);
  type ChanSheet = { guildId: string; channel: SbChannel | null; parentId: string | null };
  const [chanSheet, setChanSheet] = useState<ChanSheet | null>(
    preview.includes('sbnewchan') && viewGuild
      ? { guildId: viewGuild.id, channel: null, parentId: '30' }
      : preview.includes('sbperms') && viewGuild
        ? { guildId: viewGuild.id, channel: viewGuild.channels?.find((c) => c.id === '22') ?? null, parentId: null }
        : null
  );
  const chanP = usePresence(!!chanSheet);
  const lastChan = useRef<ChanSheet | null>(null);
  if (chanSheet) lastChan.current = chanSheet;
  type Confirm =
    | { kind: 'msg'; channelId: string; m: SbMsg }
    | { kind: 'channel'; c: SbChannel }
    | { kind: 'role'; guildId: string; r: SbRole }
    | { kind: 'remove' | 'block'; r: SbRelationship }
    | { kind: 'kick' | 'ban'; guildId: string; user: SbUser }
    | { kind: 'guild'; g: SbGuild }
    | { kind: 'link'; url: string };
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  // Ban: days of their messages to delete. Deleting a server: its name, typed.
  const [banDays, setBanDays] = useState<'0' | '1' | '7'>('0');
  const typedName = useRef('');
  const [nameOk, setNameOk] = useState(false);
  useEffect(() => {
    setBanDays('0');
    typedName.current = '';
    setNameOk(false);
  }, [confirm]);
  const confirmP = usePresence(!!confirm);
  const lastConfirm = useRef<Confirm | null>(null);
  if (confirm) lastConfirm.current = confirm;
  const [threadAsk, setThreadAsk] = useState<{ channelId: string; m: SbMsg } | null>(null);
  const threadP = usePresence(!!threadAsk);
  const lastThread = useRef<{ channelId: string; m: SbMsg } | null>(null);
  if (threadAsk) lastThread.current = threadAsk;

  // A joined or created server opens: close the sheet then (not on first render).
  const joinView = useRef(s.view);
  useEffect(() => {
    if (joinView.current !== s.view) setJoin(null);
    joinView.current = s.view;
  }, [s.view]);
  // Typing indicators expire after 10 s.
  const anyTyping = Object.keys(s.typing).length > 0;
  useEffect(() => {
    if (!anyTyping) return;
    const t = setInterval(() => act({ t: 'typingTick', now: Date.now() }), 2000);
    return () => clearInterval(t);
  }, [anyTyping]);

  const isPreview = !!preview;
  const fakeEvent = (ev: import('./xmpp').BackendEvent) => isPreview && setTimeout(() => act({ t: 'event', ev }), 300);
  const confirmNow = () => {
    const c = confirm;
    setConfirm(null);
    if (!c) return;
    if (c.kind === 'msg' && c.m.id) {
      command({ type: 'sb_delete', channel_id: c.channelId, message_id: c.m.id });
      fakeEvent({ type: 'sb_message_deleted', channel_id: c.channelId, id: c.m.id });
    } else if (c.kind === 'channel') {
      command({ type: 'sb_delete_channel', channel_id: c.c.id });
      setChanSheet(null);
      fakeEvent({ type: 'sb_channel_removed', channel_id: c.c.id, guild_id: c.c.guild_id });
    } else if (c.kind === 'role') {
      command({ type: 'sb_delete_role', guild_id: c.guildId, role_id: c.r.id });
      fakeEvent({ type: 'sb_role_removed', guild_id: c.guildId, role_id: c.r.id });
    } else if (c.kind === 'kick' || c.kind === 'ban') {
      command(c.kind === 'kick' ? { type: 'sb_kick', guild_id: c.guildId, user_id: c.user.id } : { type: 'sb_ban', guild_id: c.guildId, user_id: c.user.id, delete_days: Number(banDays) });
      act({ t: 'closeProfile' });
      fakeEvent({ type: 'sb_member_removed', guild_id: c.guildId, user_id: c.user.id });
    } else if (c.kind === 'guild') {
      command({ type: 'sb_delete_guild', guild_id: c.g.id });
      setServer(null);
      fakeEvent({ type: 'sb_guild_removed', guild_id: c.g.id });
    } else if (c.kind === 'link') {
      openUrl(c.url);
    } else if (c.kind === 'remove') {
      command({ type: 'sb_remove_relationship', user_id: c.r.id });
    } else if (c.kind === 'block') {
      command({ type: 'sb_set_relationship', user_id: c.r.id, kind: 'block' });
      act({ t: 'closeProfile' });
    }
  };
  const confirmText = (c: Confirm): { title: string; body: string; action: string; icon?: 'trash' | 'ban' | 'x' } => {
    if (c.kind === 'msg') return { title: 'Delete message?', body: c.m.content ? `“${readable(c.m.content, s).slice(0, 160)}” will be deleted for everyone.` : 'This message will be deleted for everyone.', action: 'Delete', icon: 'trash' };
    if (c.kind === 'channel') return { title: `Delete ${c.c.kind === 4 ? '' : '#'}${c.c.name ?? 'channel'}?`, body: c.c.kind === 4 ? 'The category goes; its channels stay, without a category.' : 'Its messages go with it, for everyone. This can’t be undone.', action: 'Delete', icon: 'trash' };
    if (c.kind === 'role') return { title: `Delete the ${c.r.name} role?`, body: 'Everyone who has it loses it, and the permissions it gave.', action: 'Delete role', icon: 'trash' };
    if (c.kind === 'link') {
      const host = linkHost(c.url);
      return { title: `Open ${host}?`, body: `The link's text doesn't show where it goes. It opens ${c.url.length > 300 ? `${c.url.slice(0, 300)}…` : c.url} in your browser.`, action: 'Open link' };
    }
    if (c.kind === 'guild') return { title: `Delete ${c.g.name}?`, body: `${c.g.name} goes for everyone: its channels, messages, roles and invites. This can’t be undone. Type the server’s name to confirm.`, action: 'Delete server', icon: 'trash' };
    if ('user' in c) {
      const who = memberName(s, c.guildId, c.user);
      const where = s.guilds.find((g) => g.id === c.guildId)?.name ?? 'this server';
      return c.kind === 'kick'
        ? { title: `Kick ${who}?`, body: `${who} leaves ${where}. They can come back with an invite.`, action: 'Kick', icon: 'x' }
        : { title: `Ban ${who}?`, body: `${who} is removed from ${where} and can't rejoin, even with an invite, until someone with Ban Members lifts it.`, action: 'Ban', icon: 'ban' };
    }
    const name = userName(c.r.user ?? s.users[c.r.id]);
    if (c.kind === 'remove') return { title: `Remove ${name}?`, body: `You won’t be friends with ${name} any more. You can still message each other if you share a server.`, action: 'Remove friend', icon: 'x' };
    return { title: `Block ${name}?`, body: `${name} can’t message you or send you friend requests. They aren’t told.`, action: 'Block', icon: 'ban' };
  };
  const setStatus = (st: 'online' | 'idle' | 'dnd' | 'invisible') => {
    command({ type: 'sb_set_status', status: st });
    if (s.settings) act({ t: 'event', ev: { type: 'sb_settings', settings: { ...s.settings, status: st } } });
    else if (s.me) act({ t: 'event', ev: { type: 'sb_presence', user_id: s.me.id, status: st === 'invisible' ? 'offline' : st, activity: s.activity[s.me.id] ?? null } });
  };
  const messageUser = (userId: string) => {
    const existing = s.dms.find((d) => d.kind === 1 && d.recipients.length === 1 && d.recipients[0].id === userId);
    act({ t: 'closeProfile' });
    if (existing) {
      onView(HOME);
      onOpen(existing.id);
    } else command({ type: 'sb_open_dm', user_id: userId });
  };

  // Inbox actions.
  const ackRows = (rows: InboxRow[], bulk: boolean) => {
    const entries = rows.map((r) => ({ channel_id: r.channel.id, message_id: ackTarget(s, r.channel.id, r.channel) })).filter((e): e is { channel_id: string; message_id: string } => !!e.message_id);
    if (!entries.length) return;
    if (bulk && entries.length > 1) command({ type: 'sb_ack_bulk', read_states: entries });
    else for (const e of entries) command({ type: 'sb_ack', ...e });
    // Shown read straight away; the instance's answer changes nothing.
    for (const e of entries) act({ t: 'event', ev: { type: 'sb_ack', ...e } });
  };
  const inboxOpen = (r: InboxRow) => {
    setInbox(false);
    onView(r.guild?.id ?? HOME);
    onOpen(r.channel.id);
  };
  const inboxJump = (channel: string, mid: string) => {
    const g = guildOf(s, channel);
    setInbox(false);
    onView(g?.id ?? HOME);
    const have = !!s.chans[channel]?.messages.some((m) => m.id === mid);
    act({ t: 'openAt', channel, id: mid, fetch: !have });
    if (!have) command({ type: 'sb_history', channel_id: channel, around: mid });
  };
  const loadMentions = (before: string | null) => {
    act({ t: 'mentions', before });
    command({ type: 'sb_mentions', ...(before ? { before } : {}) });
  };

  // Phones: one screen at a time. Rail + channels, then the channel (or the
  // friends page), then the member list over it.
  const compact = isCompact();
  const [friendsShown, setFriendsShown] = useState(false);
  const [mobileMembers, setMobileMembers] = useState(false);
  useEffect(() => setMobileMembers(false), [s.active]);
  // Phones: what Back closes first, topmost first.
  const closeTop: (() => void) | null = confirm
    ? () => setConfirm(null)
    : held
      ? () => setHeld(null)
      : arrange
      ? () => setArrange(null)
      : callOpen && !s.profile
      ? () => setCallOpen(false)
      : customOpen
      ? () => setCustomOpen(false)
      : chanMenu
      ? () => setChanMenu(null)
      : nickFor
        ? () => setNickFor(null)
        : timeFor
          ? () => setTimeFor(null)
          : threadAsk
            ? () => setThreadAsk(null)
            : editMe
              ? () => (setEditMe(false), act({ t: 'closeProfile' }))
              : s.profile
                ? () => act({ t: 'closeProfile' })
                : s.reactors
                  ? () => act({ t: 'reactors', at: null })
                  : devices
                    ? () => setDevices(false)
                    : notifyFor
                      ? () => setNotifyFor(null)
                      : chanSheet
                        ? () => setChanSheet(null)
                        : join
                          ? () => setJoin(null)
                          : leave
                            ? () => setLeave(null)
                            : s.invite
                              ? () => act({ t: 'closeInvite' })
                              : server
                                ? () => setServer(null)
                                : guildMenu
                                  ? () => setGuildMenu(false)
                                  : null;
  const mainShown = !compact || !!s.active || (friendsShown && s.view === HOME);
  const showMembers = !!((compact ? mobileMembers : membersOpen) && activeGuild && s.active);
  const backCan = !!closeTop || (compact && (inbox || mobileMembers || !!s.active || friendsShown));
  if (backRef)
    backRef.current = {
      can: backCan,
      go: () => {
        if (closeTop) closeTop();
        else if (inbox) setInbox(false);
        else if (mobileMembers) setMobileMembers(false);
        else if (s.active) act({ t: 'close' });
        else setFriendsShown(false);
      },
    };
  useEffect(() => onBackState?.(backCan), [backCan]);
  const covered = compact && (mainShown || inbox);
  useEffect(() => onChatState?.(covered), [covered]);
  const membersP = usePresence(showMembers, 280);
  const lastMembersGuild = useRef<SbGuild | undefined>(undefined);
  if (showMembers) lastMembersGuild.current = activeGuild;
  const panelGuild = lastMembersGuild.current;
  const inline = width >= 1080;

  // Phone gestures, as in Discord's app (gestures.tsx): the chat slides right to show the channel
  // list under it, and the list slides left back to the last channel; a swipe left starting on a
  // message replies to it, elsewhere in a server channel it opens the member list, which slides
  // right to close.
  const gestures = compact && isTouch();
  const claim = useMainThreadRef<Claim>(null);
  const replyHook = useRef<((key: string) => void) | null>(null);
  const lastHere = s.lastIn[s.view];
  const toList = () => {
    hideKeyboard();
    setTimeout(() => {
      if (s.active) act({ t: 'close' });
      else setFriendsShown(false);
    }, 170);
  };
  const mainSwipe = useSwipe({
    on: gestures && mainShown,
    width,
    onRight: toList,
    followsRight: true,
    onLeft: activeGuild && s.active && !mobileMembers ? () => setMobileMembers(true) : undefined,
    bars: true,
    claim,
    onReply: (key) => replyHook.current?.(key),
  });
  // Swipe left on the list: the last channel slides in under the finger (a stand-in with its
  // header until it opens), then opens in place without a second entrance.
  const peekRef = useMainThreadRef<MainThread.Element | null>(null);
  const [slidIn, setSlidIn] = useState(false);
  useEffect(() => {
    if (!mainShown) setSlidIn(false);
  }, [mainShown]);
  const railHeld = useMainThreadRef(false);
  const listSwipe = useSwipe({
    held: railHeld,
    on: gestures && !mainShown && !!lastHere,
    width,
    peek: peekRef,
    bars: true,
    onLeft: () => {
      if (!lastHere) return;
      hideKeyboard();
      setSlidIn(true);
      barEnter.skip = true;
      onOpen(lastHere);
    },
  });
  // The chat a swipe left would open, already rendered off-screen to the right so the swipe moves
  // the real thing (nothing is swapped or faded in when it lands).
  const standby =
    gestures && !mainShown && lastHere && (s.view === HOME ? s.dms.some((d) => d.id === lastHere) : s.guilds.find((g) => g.id === s.view)?.channels?.some((c) => c.id === lastHere))
      ? lastHere
      : null;
  // Going back to the list: what was open stays while it slides away, together with the bar strips.
  // (A channel often goes on as the stand-in; the Friends page and threads have none.)
  const page = s.active ?? (compact && mainShown ? 'friends' : null);
  const lastPage = useRef(page);
  if (page) lastPage.current = page;
  const [, pageGone] = useState(0);
  useEffect(() => {
    if (page || !lastPage.current) return;
    const t = setTimeout(() => {
      lastPage.current = null;
      pageGone((n) => n + 1);
    }, 240);
    return () => clearTimeout(t);
  }, [page]);
  const leaving = gestures && !page ? lastPage.current : null;
  /** The page is off to the right (or on its way there), with the list in front. */
  const aside = !!standby || !!leaving;
  const convoId = s.active ?? (leaving ? (leaving === 'friends' ? null : leaving) : standby);
  const [membersSwiped, setMembersSwiped] = useState(false);
  useEffect(() => {
    if (showMembers) setMembersSwiped(false);
  }, [showMembers]);
  const membersSwipe = useSwipe({
    on: gestures && showMembers,
    width,
    onRight: () => {
      setMembersSwiped(true);
      setTimeout(() => setMobileMembers(false), 170);
    },
    followsRight: true,
    catches: true,
  });

  // Ask for the member list when the panel shows a guild we have no list for.
  const listKnown = !!(activeGuild && s.lists[activeGuild.id]);
  useEffect(() => {
    if (showMembers && activeGuild && s.active && !listKnown && s.conn === 'online') {
      command({ type: 'sb_members', guild_id: activeGuild.id, channel_id: s.active, start: 0 });
    }
  }, [showMembers, activeGuild?.id, listKnown, s.conn]);

  // Close the guild menu when the view changes.
  const firstView = useRef(true);
  useEffect(() => {
    if (firstView.current) {
      firstView.current = false;
      return;
    }
    setGuildMenu(false);
  }, [s.view]);

  const profile = (userId: string, g = activeGuild ?? viewGuild) => {
    act({ t: 'profile', userId, guildId: g?.id });
    command({ type: 'sb_profile', user_id: userId, guild_id: g?.id });
  };

  /** What a long press on a channel, category or conversation offers. */
  const chanActions = (c: SbChannel): SheetAction[] => {
    const g = viewGuild;
    const out: SheetAction[] = [];
    const rows = unreadRows(s, g?.id ?? HOME, c.id);
    if (c.kind === VOICE) out.push({ icon: 'chat', label: 'Open chat', onTap: () => onOpen(c.id) });
    if (rows.length) out.push({ icon: 'checks', label: 'Mark as read', onTap: () => ackRows(rows, true) });
    if (c.kind !== 4 && c.kind !== VOICE) out.push({ icon: 'pin', label: 'Pinned messages', onTap: () => (onOpen(c.id), act({ t: 'pins', channel: c.id })) });
    if (g) {
      out.push({ icon: isMuted(s, c.id, g.id) ? 'bellOff' : 'bell', label: 'Notifications', onTap: () => setNotifyFor({ guildId: g.id, channelId: c.id }) });
      if (!isThread(c.kind) && can(s, g, null, P.MANAGE_CHANNELS)) out.push({ icon: 'settings', label: c.kind === 4 ? 'Category settings' : 'Channel settings', onTap: () => setChanSheet({ guildId: g.id, channel: c, parentId: null }) });
    } else {
      const off = s.mutedDms.includes(c.id);
      out.push({ icon: off ? 'bell' : 'bellOff', label: off ? `Unmute on ${DEVICE}` : `Mute on ${DEVICE}`, onTap: () => onToggleCollapsed(`m:${c.id}`) });
    }
    out.push({ icon: 'key', label: c.kind === 4 ? 'Copy category ID' : 'Copy channel ID', onTap: () => void copyText(c.id) });
    return out;
  };

  const inviteChannel = (g: SbGuild): SbChannel | undefined => {
    const visible = channelGroups(g, s).flatMap((x) => x.channels);
    const here = visible.find((c) => c.id === s.active);
    const pick = here ?? visible[0];
    return pick && can(s, g, pick, P.CREATE_INSTANT_INVITE) ? pick : undefined;
  };
  const menuInvite = viewGuild ? inviteChannel(viewGuild) : undefined;
  /** The channel list, without the rail. */
  const listW = compact ? Math.max(200, width - 72) : sideW;

  return (
    <ScrimLayer.Provider value="sb">
    <view className={`Shell ${compact ? 'Shell-phone' : ''} ${mo('enter-shell')}`}>
      {(() => {
        const list = (
        <>
      <Rail s={s} onView={(id) => (setFriendsShown(false), onView(id))} onSwitch={onSwitch} onAdd={() => setJoin('join')} onDiscover={() => setJoin('find')} xmppUnread={xmppUnread} openFolders={collapsed} onFolder={onToggleCollapsed} onHold={setHeld} lit={held?.at === 'server' ? `s:${held.id}` : held?.at === 'folder' ? `f:${held.id}` : null} held={railHeld} onArrange={(next) => saveServers(s, next, act, command)} />
      <ChannelPane
        s={s}
        ctl={ctl}
        otherBar={otherBar}
        onCall={() => setCallOpen(true)}
        onPerson={(id) => profile(id, viewGuild)}
        lit={s.active ?? (compact ? s.lastIn[s.view] ?? null : null)}
        width={listW}
        menuOpen={menu}
        guildMenuOpen={guildMenu}
        onOpen={onOpen}
        onMenu={onMenu}
        onGuildMenu={() => setGuildMenu((v) => !v)}
        onFriends={() => (act({ t: 'friends' }), setFriendsShown(true))}
        onChanMenu={setChanMenu}
        heldChan={isTouch() ? chanMenu?.id ?? null : null}
        onChannelSettings={(c) => viewGuild && setChanSheet({ guildId: viewGuild.id, channel: c, parentId: null })}
        onCreateChannel={(parentId) => viewGuild && setChanSheet({ guildId: viewGuild.id, channel: null, parentId })}
        collapsed={collapsed}
        onToggleCollapsed={onToggleCollapsed}
        onMedia={(key, url) => command({ type: 'sb_media', key, url })}
        inboxOpen={inbox}
        onInbox={() => (menu && onCloseMenu(), setInbox((v) => !v))}
      />
        </>
        );
        // Phones keep the list under the chat, so sliding the chat away shows it.
        return compact ? (
          <view {...listSwipe} className="PhoneList">
            {list}
          </view>
        ) : (
          list
        );
      })()}
      {compact && !mainShown ? (
        <Toasts notices={s.notices} onDismiss={onDismiss} onUpdate={onUpdate} />
      ) : null}
      {compact && !mainShown && !aside ? null : (
      <view
        {...(aside ? { 'main-thread:ref': peekRef } : mainSwipe)}
        className={`Main ${compact ? `Main-compact Main-over ${slidIn || aside ? '' : mo('enter-page')}` : ''}`}
        style={compact && gestures ? { transform: `translateX(${aside ? width : 0}px)`, transition: SLIDE } : undefined}
      >
        {preview ? (
          <view className="PreviewBar">
            <text className="PreviewText">Design preview with fixture data. Not connected to any server.</text>
          </view>
        ) : null}
        {compact ? <CallBar s={s} ctl={ctl} onOpen={() => setCallOpen(true)} strip /> : null}
        {compact ? otherBar(true) : null}
        {s.conn !== 'online' ? (
          <view className={`Banner ${mo('enter-fade')}`}>
            {s.conn === 'disconnected' ? null : <Spinner size={11} />}
            <text className="BannerText">{s.conn === 'reconnecting' ? s.cached ? `Can't reach ${s.instance} yet. Showing what was kept.` : `Lost the connection to ${s.instance}. Reconnecting…` : 'Connecting…'}</text>
          </view>
        ) : null}
        <view className="MainRow">
          {convoId ? (
            <SbConvo
              key={convoId}
              s={s}
              id={convoId}
              standby={!s.active}
              membersOpen={showMembers}
              onToggleMembers={() => (compact ? setMobileMembers((v) => !v) : setMembersOpen((v) => !v))}
              onBack={compact ? () => act({ t: 'close' }) : undefined}
              onSend={onSend}
              onOlder={onOlder}
              onProfile={profile}
              onE2eeInfo={onE2eeInfo}
              command={command}
              act={act}
              preview={preview}
              onAskDelete={(channelId, m) => setConfirm({ kind: 'msg', channelId, m })}
              onAskLink={(url) => setConfirm({ kind: 'link', url })}
              onGoTo={(g, c) => {
                onView(g ?? HOME);
                onOpen(c);
              }}
              onJumpTo={(_, c, m) => inboxJump(c, m)}
              onAskThread={(channelId, m) => setThreadAsk({ channelId, m })}
              claim={gestures ? claim : undefined}
              replyHook={replyHook}
              onCall={s.dms.some((d) => d.id === convoId && !isSelfDm(d, s.me?.id)) ? () => (s.call?.channelId === convoId ? setCallOpen(true) : ctl.join(null, s.dms.find((d) => d.id === convoId)!)) : undefined}
              onNotify={() => (activeGuild && s.active ? setNotifyFor({ guildId: activeGuild.id, channelId: s.active }) : s.active && onToggleCollapsed(`m:${s.active}`))}
            />
          ) : s.view === HOME || leaving === 'friends' ? (
            <FriendsPage
              s={s}
              command={command}
              onProfile={profile}
              onMessage={messageUser}
              onConfirm={(what, r) => setConfirm({ kind: what, r })}
              onBack={compact ? () => setFriendsShown(false) : undefined}
            />
          ) : (
            <SbWelcome s={s} />
          )}
          {membersP.mounted && panelGuild ? (
            inline ? (
              <Dock open={membersP.state !== 'exit'}>
                <MemberPanel
                  s={s}
                  guild={panelGuild}
                  className={`Members-inline ${membersP.state === 'exit' ? mo('exit-dock') : mo('enter-dock')}`}
                  onProfile={profile}
                  onMore={(start) => activeGuild && s.active && command({ type: 'sb_members', guild_id: activeGuild.id, channel_id: s.active, start })}
                />
              </Dock>
            ) : (
              <MemberPanel
                s={s}
                guild={panelGuild}
                className={`Members-float ${compact ? 'Members-full' : ''} ${membersP.state === 'exit' ? (membersSwiped ? '' : mo('exit-slide')) : mo('enter-slide')}`}
                onClose={compact ? () => setMobileMembers(false) : undefined}
                gesture={membersSwipe}
                onProfile={profile}
                onMore={(start) => activeGuild && s.active && command({ type: 'sb_members', guild_id: activeGuild.id, channel_id: s.active, start })}
              />
            )
          ) : null}
        </view>
        {aside ? null : <Toasts notices={s.notices} onDismiss={onDismiss} onUpdate={onUpdate} />}
      </view>
      )}
      {inboxP.mounted ? (
        <view className={compact ? 'SbInboxLayer' : 'ScrimClear SbInboxLayer'} bindtap={compact ? undefined : () => setInbox(false)}>
          <InboxPanel
            s={s}
            full={compact}
            exiting={inboxP.state === 'exit'}
            render={(t) => readable(t, s)}
            onClose={() => setInbox(false)}
            onOpen={inboxOpen}
            onJump={inboxJump}
            onAck={(rows) => ackRows(rows, false)}
            onAckAll={(rows) => ackRows(rows, true)}
            onMentions={loadMentions}
          />
        </view>
      ) : null}
      <Backdrop layer="sb" />
      {menu ? (
        <SbMenu
          s={s}
          exiting={menuExiting}
          left={72 + 8}
          width={Math.max(240, listW - 16)}
          onSettings={onSettings}
          onSwitch={onSwitch}
          onSignOut={onSignOut}
          onProfile={() => {
            onCloseMenu();
            if (s.me) profile(s.me.id);
          }}
          onClose={onCloseMenu}
          onEdit={() => (onCloseMenu(), editProfile())}
          onDevices={() => (onCloseMenu(), setDevices(true))}
          onStatus={(st) => {
            onCloseMenu();
            setStatus(st);
          }}
          onCustom={() => (onCloseMenu(), setCustomOpen(true))}
          onClearCustom={() => {
            command({ type: 'sb_set_custom_status', text: '' });
            if (s.settings) act({ t: 'event', ev: { type: 'sb_settings', settings: { ...s.settings, custom: null } } });
          }}
        />
      ) : null}
      {guildMenuP.mounted && viewGuild ? (
        <GuildMenu
          s={s}
          guild={viewGuild}
          exiting={guildMenuP.state === 'exit'}
          left={72 + 10}
          top={82}
          onInvite={
            menuInvite
              ? () => {
                  setGuildMenu(false);
                  act({ t: 'invite', channelId: menuInvite.id });
                  command({ type: 'sb_create_invite', channel_id: menuInvite.id });
                }
              : null
          }
          onSettings={() => {
            setGuildMenu(false);
            setServer(viewGuild.id);
          }}
          onArrange={() => {
            setGuildMenu(false);
            setArrange({ at: 'list' });
          }}
          onLeave={() => {
            setGuildMenu(false);
            setLeave(viewGuild.id);
          }}
          onClose={() => setGuildMenu(false)}
          onNotify={() => (setGuildMenu(false), setNotifyFor({ guildId: viewGuild.id, channelId: null }))}
          onRead={unreadRows(s, viewGuild.id).length ? () => (setGuildMenu(false), ackRows(unreadRows(s, viewGuild.id), true)) : null}
          onCreateChannel={() => {
            setGuildMenu(false);
            setChanSheet({ guildId: viewGuild.id, channel: null, parentId: null });
          }}
        />
      ) : null}
      {serverP.mounted && serverGuild ? (
        <ServerSheet
          s={s}
          guild={serverGuild}
          exiting={serverP.state === 'exit'}
          onClose={() => setServer(null)}
          onSave={(name, description) => {
            const body: { name?: string; description?: string } = {};
            if (name !== serverGuild.name) body.name = name;
            if (description !== (serverGuild.description ?? '')) body.description = description;
            if (body.name === undefined && body.description === undefined) return;
            command({ type: 'sb_update_guild', guild_id: serverGuild.id, ...body });
          }}
          onLeave={() => {
            setServer(null);
            setLeave(serverGuild.id);
          }}
          onDelete={() => setConfirm({ kind: 'guild', g: serverGuild })}
          command={command}
          onDeleteRole={(r) => setConfirm({ kind: 'role', guildId: serverGuild.id, r })}
          startRole={preview.includes('sbroleedit') ? '901' : undefined}
          startTab={(['emoji', 'invites', 'bans'] as const).find((t) => preview.includes(`sbserver${t}`))}
          act={act}
        />
      ) : null}
      {leaveP.mounted && leaveGuild ? (
        <LeaveSheet
          guild={leaveGuild}
          exiting={leaveP.state === 'exit'}
          onClose={() => setLeave(null)}
          onLeave={() => {
            command({ type: 'sb_leave_guild', guild_id: leaveGuild.id });
            setLeave(null);
          }}
        />
      ) : null}
      {inviteP.mounted ? <InviteSheet s={s} exiting={inviteP.state === 'exit'} onClose={() => act({ t: 'closeInvite' })} onNew={(channelId, age, uses) => (act({ t: 'invite', channelId }), command({ type: 'sb_create_invite', channel_id: channelId, max_age: age, max_uses: uses }))} /> : null}
      {notifyP.mounted && lastNotify.current
        ? (() => {
            const at = lastNotify.current;
            const g = s.guilds.find((x) => x.id === at.guildId);
            const c = at.channelId ? g?.channels?.find((x) => x.id === at.channelId) ?? null : null;
            if (!g || (at.channelId && !c)) return null;
            const rows = unreadRows(s, g.id, at.channelId ?? undefined);
            return <NotifySheet s={s} guild={g} channel={c} exiting={notifyP.state === 'exit'} onClose={() => setNotifyFor(null)} command={command} onRead={rows.length ? () => ackRows(rows, true) : null} />;
          })()
        : null}
      {editMeP.mounted && s.me ? <ProfileEditor s={s} exiting={editMeP.state === 'exit'} onClose={() => (setEditMe(false), act({ t: 'closeProfile' }))} command={command} act={act} /> : null}
      {devicesP.mounted ? <DevicesSheet s={s} exiting={devicesP.state === 'exit'} onClose={() => setDevices(false)} command={command} act={act} /> : null}
      {reactorsP.mounted && lastReactors.current ? (
        <ReactorsSheet
          s={s}
          m={s.chans[lastReactors.current.channelId]?.messages.find((x) => x.id === lastReactors.current!.messageId)}
          guildId={guildOf(s, lastReactors.current.channelId)?.id}
          exiting={reactorsP.state === 'exit'}
          onClose={() => act({ t: 'reactors', at: null })}
          onShow={(emoji) => {
            const at = lastReactors.current!;
            act({ t: 'reactors', at: { ...at, emoji } });
            command({ type: 'sb_reactors', channel_id: at.channelId, message_id: at.messageId, emoji });
          }}
          onProfile={(uid) => (act({ t: 'reactors', at: null }), profile(uid))}
          emojiOf={(name, eid) => (eid ? <EmojiImg s={s} media={(key, url) => command({ type: 'sb_media', key, url })} id={eid} name={name} size={16} /> : <text className="SbReactEmoji">{name}</text>)}
        />
      ) : null}
      <ActionSheet
        open={!!held}
        title={heldGuild?.name ?? (heldAt?.at === 'folder' ? 'Folder' : undefined)}
        onClose={() => setHeld(null)}
        actions={[
          ...(heldGuild
            ? [
                ...(unreadRows(s, heldGuild.id).length ? [{ icon: 'checks' as const, label: 'Mark as read', onTap: () => ackRows(unreadRows(s, heldGuild.id), true) }] : []),
                { icon: 'bell' as const, label: 'Notifications', onTap: () => setNotifyFor({ guildId: heldGuild.id, channelId: null }) },
                { icon: 'folder' as const, label: 'Move or put in a folder', onTap: () => heldAt && setArrange(heldAt) },
              ]
            : [{ icon: 'pencil' as const, label: 'Edit folder', onTap: () => heldAt && setArrange(heldAt) }]),
          { icon: 'grip' as const, label: 'Arrange servers', onTap: () => setArrange({ at: 'list' }) },
        ]}
      />
      {arrangeP.mounted && lastArrange.current ? <ArrangeSheet s={s} start={lastArrange.current} exiting={arrangeP.state === 'exit'} onClose={() => setArrange(null)} command={command} act={act} /> : null}
      {callP.mounted ? <VoiceSheet s={s} ctl={ctl} audio={audio} onVolume={onVolume} exiting={callP.state === 'exit'} onAudio={onAudio} onClose={() => setCallOpen(false)} onPerson={(id) => (setCallOpen(false), profile(id, s.guilds.find((g) => g.id === s.call?.guildId)))} command={command} /> : null}
      {customP.mounted ? (
        <StatusSheet
          s={s}
          exiting={customP.state === 'exit'}
          onClose={() => setCustomOpen(false)}
          command={command}
          act={act}
          picker={(onPick, onClose) => <EmojiPicker s={s} media={(key, url) => command({ type: 'sb_media', key, url })} plain onPick={(e) => onPick(e)} onClose={onClose} />}
        />
      ) : null}
      <ActionSheet open={!!chanMenu} title={chanMenu ? (viewGuild ? `${chanMenu.kind === 4 || chanMenu.kind === VOICE ? '' : '#'}${chanMenu.name ?? 'channel'}` : dmTitle(chanMenu)) : undefined} actions={chanMenu ? chanActions(chanMenu) : []} onClose={() => setChanMenu(null)} />
      {profileP.mounted ? (
        <ProfileCard
          s={s}
          exiting={profileP.state === 'exit'}
          onClose={() => act({ t: 'closeProfile' })}
          onGuild={(gid) => {
            act({ t: 'closeProfile' });
            onView(gid);
          }}
          onMessage={messageUser}
          command={command}
          onConfirm={(what, r) => setConfirm({ kind: what, r })}
          onModerate={(what, guildId, user) => setConfirm({ kind: what, guildId, user })}
          onLink={(url) => setConfirm({ kind: 'link', url })}
          onEdit={editProfile}
          onNick={(guildId, user, nick) => setNickFor({ guildId, user, nick })}
          onTimeout={(guildId, user) => setTimeFor({ guildId, user })}
        />
      ) : null}
      {nickP.mounted && lastNick.current ? (
        <NameSheet
          key={`nick-${lastNick.current.user.id}`}
          title={lastNick.current.user.id === s.me?.id ? 'Your nickname' : `Nickname for ${userName(lastNick.current.user)}`}
          label={`Nickname in ${s.guilds.find((g) => g.id === lastNick.current!.guildId)?.name ?? 'this server'}`}
          placeholder={userName(lastNick.current.user)}
          initial={lastNick.current.nick}
          action="Save"
          hint="Only for this server. Leave it empty to use the account's own name."
          optional
          exiting={nickP.state === 'exit'}
          onClose={() => setNickFor(null)}
          onSubmit={(nick) => {
            if (nickFor && nick !== nickFor.nick) command({ type: 'sb_set_nick', guild_id: nickFor.guildId, user_id: nickFor.user.id, nick });
            setNickFor(null);
          }}
        />
      ) : null}
      {timeP.mounted && lastTime.current && s.guilds.some((g) => g.id === lastTime.current!.guildId) ? (
        <TimeoutSheet s={s} guild={s.guilds.find((g) => g.id === lastTime.current!.guildId)!} user={lastTime.current.user} exiting={timeP.state === 'exit'} onClose={() => setTimeFor(null)} command={command} />
      ) : null}
      {joinP.mounted ? <JoinSheet s={s} exiting={joinP.state === 'exit'} onClose={() => setJoin(null)} command={command} act={act} start={lastJoin.current} onView={(id) => (setJoin(null), onView(id))} /> : null}
      {chanP.mounted && lastChan.current
        ? (() => {
            const g = s.guilds.find((x) => x.id === lastChan.current!.guildId);
            if (!g) return null;
            const live = lastChan.current.channel ? g.channels?.find((c) => c.id === lastChan.current!.channel!.id) ?? lastChan.current.channel : null;
            return (
              <ChannelSheet
                key={live?.id ?? 'new'}
                guild={g}
                channel={live}
                parentId={lastChan.current.parentId}
                exiting={chanP.state === 'exit'}
                onClose={() => setChanSheet(null)}
                onDelete={(c) => setConfirm({ kind: 'channel', c })}
                command={command}
                canPerms={!!live && can(s, g, live, P.MANAGE_ROLES)}
                startPerms={preview.includes('sbperms')}
                nameOf={(o) => overwriteName(s, g, o)}
              />
            );
          })()
        : null}
      {threadP.mounted && lastThread.current ? (
        <NameSheet
          title="Start a thread"
          label="Thread name"
          placeholder="What it's about"
          initial={(lastThread.current.m.content ? readable(lastThread.current.m.content, s) : 'New thread').replace(/\s+/g, ' ').slice(0, 60)}
          action="Create thread"
          hint="The thread opens under this message; people in the channel can join it."
          exiting={threadP.state === 'exit'}
          onClose={() => setThreadAsk(null)}
          onSubmit={(name) => {
            const t = threadAsk;
            setThreadAsk(null);
            if (!t?.m.id) return;
            command({ type: 'sb_create_thread', channel_id: t.channelId, message_id: t.m.id, name });
            const g = guildOf(s, t.channelId);
            if (isPreview && g) {
              fakeEvent({ type: 'sb_channel', channel: { id: t.m.id, guild_id: g.id, kind: 11, name, parent_id: t.channelId, position: 0, recipients: [] } });
              setTimeout(() => act({ t: 'event', ev: { type: 'sb_thread_opened', channel_id: t.m.id! } }), 450);
            }
          }}
        />
      ) : null}
      {confirmP.mounted && lastConfirm.current
        ? (() => {
            const t = confirmText(lastConfirm.current);
            const c = lastConfirm.current;
            const extra =
              c.kind === 'ban' ? (
                <view className="SbConfirmExtra">
                  <text className="LoginLabel">Delete their messages</text>
                  <Tabs
                    value={banDays}
                    onChange={setBanDays}
                    options={[
                      { value: '0', label: 'Keep them' },
                      { value: '1', label: 'Last day' },
                      { value: '7', label: 'Last 7 days' },
                    ]}
                  />
                </view>
              ) : c.kind === 'guild' ? (
                <view className="SbConfirmExtra">
                  <Field
                    id="sb-del-guild"
                    placeholder={c.g.name}
                    autoFocus
                    onInput={(v) => {
                      typedName.current = v;
                      setNameOk(v.trim() === c.g.name.trim());
                    }}
                    onConfirm={() => nameOk && confirmNow()}
                  />
                </view>
              ) : null;
            return (
              <ConfirmSheet
                title={t.title}
                body={t.body}
                action={t.action}
                icon={t.icon}
                extra={extra}
                disabled={c.kind === 'guild' && !nameOk}
                safe={c.kind === 'link'}
                exiting={confirmP.state === 'exit'}
                onClose={() => setConfirm(null)}
                onConfirm={() => (c.kind !== 'guild' || nameOk) && confirmNow()}
              />
            );
          })()
        : null}
    </view>
    </ScrimLayer.Provider>
  );
}

// ---------------------------------------------------------------- sign-in form

export interface SbCreds {
  instance: string;
  login: string;
  password: string;
  remember: boolean;
  useSaved?: boolean;
}

/** Public instances to choose with a tap. Any other is typed in. */
const INSTANCES = [
  { name: 'spacebar.chat', host: 'spacebar.chat' },
  { name: 'Harmony', host: 'harmony.melodychat.org' },
];

/** The Spacebar half of the sign-in page (fields, facts). */
export function SbLoginForm({
  busy,
  error,
  steps,
  mfa,
  saved,
  accounts,
  onUse,
  onSubmit,
  onMfa,
  onCancelMfa,
  onError,
  log,
}: {
  busy: boolean;
  error: string;
  steps: string[];
  mfa: boolean;
  saved: SavedSbAccount | null;
  accounts: Omit<SavedSbAccount, 'others'>[];
  onUse: (a: Omit<SavedSbAccount, 'others'>) => void;
  onSubmit: (c: SbCreds) => void;
  onMfa: (code: string) => void;
  onCancelMfa: () => void;
  onError: (m: string) => void;
  log: (text: string, tone?: 'err' | 'dim') => void;
}) {
  const form = useRef({ instance: saved?.instance ?? '', login: saved?.login ?? '', password: '', code: '' });
  // Which of the known instances is in the box (none typed: the first).
  const hostOf = (v: string) => v.trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/$/, '') || INSTANCES[0].host;
  const [host, setHost] = useState(hostOf(form.current.instance));
  const pickHost = (h: string) => {
    if (busy) return;
    form.current.instance = h;
    setHost(h);
    setHasSaved(savedFor(h, form.current.login));
    lynx.createSelectorQuery().select('#sb-instance').invoke({ method: 'setValue', params: { value: h } }).exec();
  };
  const [remember, setRemember] = useState(true);
  const savedFor = (instance: string, login: string) =>
    !!saved?.remember &&
    instance.trim().toLowerCase() === saved.instance.toLowerCase() &&
    login.trim().toLowerCase() === saved.login.toLowerCase();
  const [hasSaved, setHasSaved] = useState(savedFor(form.current.instance, form.current.login));

  const submit = () => {
    if (busy) return;
    const instance = form.current.instance.trim() || 'spacebar.chat';
    const login = form.current.login.trim();
    if (!login) return onError('Enter the email or phone number on your account');
    const useSaved = !form.current.password && savedFor(instance, login);
    if (!form.current.password && !useSaved) return onError('Enter your password');
    log(`sign in to ${instance} as ${login}${useSaved ? ' (saved sign-in)' : ''}`);
    onSubmit({ instance, login, password: form.current.password, remember, useSaved });
  };

  const verify = () => {
    if (busy) return;
    const code = form.current.code.replace(/[\s-]/g, '');
    if (!code) return onError('Enter the code from your authenticator app');
    log('sending authenticator code');
    onMfa(code);
  };

  if (mfa) {
    return (
      <view className={`Col ${mo('enter-fade')}`}>
        <text className="LoginHead">Two-step sign-in</text>
        <text className="LoginSub">Enter the 6-digit code from your authenticator app, or one of your backup codes.</text>
        <text className="LoginLabel">Code</text>
        <Field id="sb-code" placeholder="123 456" autoFocus onInput={(v) => (form.current.code = v)} onConfirm={verify} />
        {error ? <text className={`LoginError ${mo('enter-fade')}`}>{error}</text> : null}
        <view className="LoginActions">
          <Btn label={busy ? 'Checking…' : 'Verify'} busy={busy} onTap={verify} />
          <view className="LinkBtn" bindtap={onCancelMfa}>
            <text className="LinkText">Start over</text>
          </view>
        </view>
      </view>
    );
  }

  return (
    <view className="Col">
      <text className="LoginHead">Sign in</text>
      <text className="LoginSub">Any Spacebar instance: spacebar.chat, Harmony, or one you run yourself.</text>
      {accounts.length && !busy ? (
        <view className="LoginAccounts">
          {accounts.map((a) => (
            <view key={`${a.instance} ${a.login}`} className="LoginAccount" bindtap={() => onUse(a)} accessibility-element accessibility-label={`Continue as ${a.name ?? a.login}`}>
              <Avatar id={a.login} label={a.name ?? a.login} size={30} />
              <view className="LoginAccountCopy">
                <text className="LoginAccountName L1" text-maxline="1">{a.name ?? a.login}</text>
                <text className="LoginAccountAt L1" text-maxline="1">{accountPlace(a)}</text>
              </view>
              <text className="AccAction">Continue</text>
            </view>
          ))}
        </view>
      ) : null}

      <text className="LoginLabel">Instance</text>
      <Field
        id="sb-instance"
        placeholder="spacebar.chat"
        defaultValue={saved?.instance}
        autoFocus={!saved}
        next="sb-login"
        prev="sb-pw"
        onInput={(v) => {
          form.current.instance = v;
          setHost(hostOf(v));
          setHasSaved(savedFor(v, form.current.login));
        }}
        onConfirm={submit}
      />
      <view className="LoginPicks">
        {INSTANCES.map((x) => (
          <Pick key={x.host} label={x.name} on={host === x.host} onTap={() => pickHost(x.host)} />
        ))}
      </view>
      <text className="LoginLabel">Email or phone</text>
      <Field
        id="sb-login"
        placeholder="you@example.org"
        type="text"
        defaultValue={saved?.login}
        next="sb-pw"
        prev="sb-instance"
        onInput={(v) => {
          form.current.login = v;
          setHasSaved(savedFor(form.current.instance || 'spacebar.chat', v));
        }}
        onConfirm={submit}
      />
      <text className="LoginLabel">Password</text>
      <Field
        id="sb-pw"
        placeholder={hasSaved ? `Signed in before: saved in your ${VAULT_SHORT}` : 'Password'}
        type="password"
        autoFocus={!!saved && !saved.remember}
        next="sb-instance"
        prev="sb-login"
        onInput={(v) => (form.current.password = v)}
        onConfirm={submit}
      />

      <Checkbox
        on={remember}
        onChange={setRemember}
        label="Stay signed in"
        hint={`Keeps the instance's sign-in token in your ${VAULT} (never your password). Signing out removes it.`}
      />

      {error ? <text className={`LoginError ${mo('enter-fade')}`}>{error}</text> : null}
      {error && looksLikeUsername(form.current.login) ? (
        <text className={`LoginHint ${mo('enter-fade')}`}>
          Spacebar signs in with the email or phone number on your account, not your username. If your account has no email, add one in the instance's web client first.
        </text>
      ) : null}
      {busy && !error && steps.length ? (
        <text className="LoginStep L1" text-maxline="1">
          {steps[steps.length - 1]}
        </text>
      ) : null}

      <view className="LoginActions">
        <Btn label={busy ? 'Signing in…' : 'Sign in'} busy={busy} onTap={submit} />
      </view>

      <view className="LoginFacts">
        <view className="Fact">
          <text className="FactLabel">LINK</text>
          <text className="FactValue">HTTPS + WSS, certificate checked</text>
        </view>
        <view className="Fact">
          <text className="FactLabel">E2EE</text>
          <text className="FactValue FactValue-warn">not available on Spacebar</text>
        </view>
        <view className="Fact">
          <text className="FactLabel">SAVED</text>
          <text className="FactValue">{remember ? `sign-in token in ${VAULT}` : 'memory only, nothing saved'}</text>
        </view>
      </view>
    </view>
  );
}

