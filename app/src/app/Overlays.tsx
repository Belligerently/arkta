// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { useEffect, useRef, useState } from '@lynx-js/react';
import { Scrim, Avatar, Btn, Checkbox, Chip, Field, Icon, IconBtn, Spinner, Tabs, mo, useHover, usePalette, VAULT_SHORT } from './ui';
import type { IconName } from './icons';
import { SIDE_NAME } from './accounts';
import { SIDE_ICON, otherSides } from './Sides';
import type { AddressInfo, ConnState, DirectoryItem, MyShow, Platform } from './xmpp';
import { normalizeAddress, type Notice } from './model';

let reqSeq = 0;

export interface SheetProps {
  initialTab: 'address' | 'browse';
  exiting: boolean;
  defaultNick: string;
  /** null while discovery is still running. */
  services: string[] | null;
  directory: Record<string, DirectoryItem[] | null>;
  /** Why a service's list failed; the tab then offers Retry. */
  directoryError: Record<string, string>;
  lookups: Record<string, AddressInfo | null>;
  initialText?: string;
  onLookup: (jid: string, requestId: string) => void;
  onBrowse: (service: string) => void;
  onClose: () => void;
  onDirect: (jid: string) => void;
  /** Add a person to your contacts (and ask to see their status). */
  onAddContact?: (jid: string) => void;
  /** Already in your contacts (bare JIDs). */
  contacts?: string[];
  onJoin: (room: string, nick: string, password: string | undefined, remember: boolean, savePassword: boolean) => void;
}

function DirRow({ item, onTap }: { item: DirectoryItem; onTap: () => void }) {
  const { hover, pressed, bind } = useHover();
  const p = usePalette();
  return (
    <view {...bind} className={`DirRow ${hover ? 'DirRow-hover' : ''} ${pressed ? 'Pressed-row' : ''}`} bindtap={onTap}>
      <Avatar id={item.room} label={item.name || item.room} size={24} room />
      <view className="DirInfo">
        <text className="DirName L1" text-maxline="1">
          {item.name || item.room.split('@')[0]}
        </text>
        <text className="DirAddr L1" text-maxline="1">
          {item.room}
        </text>
      </view>
      <Icon name="chevronRight" color={hover ? p.text2 : p.text3} size={14} />
    </view>
  );
}

export function NewSheet(props: SheetProps) {
  const p = usePalette();
  const service = props.services?.[0];
  const [tab, setTab] = useState<'address' | 'browse'>(props.initialTab);
  const [text, setText] = useState(props.initialText ?? '');
  // Seed for the uncontrolled input; changes only when we set the text ourselves.
  const [seed, setSeed] = useState(props.initialText ?? '');
  const [reqId, setReqId] = useState('');
  const [remember, setRemember] = useState(true);
  const [savePw, setSavePw] = useState(false);
  const [browseService, setBrowseService] = useState(service ?? '');
  const [browseFilter, setBrowseFilter] = useState('');
  const form = useRef({ nick: props.defaultNick, password: '' });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cand = normalizeAddress(text, service);
  const result = reqId ? props.lookups[reqId] : undefined; // undefined: none; null: pending
  const current = result && cand && result.jid === cand.jid ? result : result === null ? null : undefined;

  // Debounced lookup whenever the candidate address changes.
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    if (!cand) {
      setReqId('');
      return;
    }
    timer.current = setTimeout(() => {
      const id = `r${Date.now()}-${++reqSeq}`;
      setReqId(id);
      props.onLookup(cand.jid, id);
    }, 350);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [cand?.jid]);

  useEffect(() => {
    // Not loaded yet, or failed last time: ask (again).
    if (tab === 'browse' && browseService && props.directory[browseService] === undefined && !props.directoryError[browseService]) props.onBrowse(browseService);
  }, [tab, browseService]);
  useEffect(() => {
    if (!browseService && service) setBrowseService(service);
  }, [service]);

  const kind = current?.kind;
  const info = current?.room;
  const join = () => cand && props.onJoin(cand.jid, form.current.nick.trim() || props.defaultNick, form.current.password || undefined, remember, savePw);
  const message = () => cand && props.onDirect(cand.jid);

  let primary: { label: string; run: () => void } | null = null;
  if (current && cand) {
    if (kind === 'account') primary = { label: 'Message', run: message };
    else if (kind === 'room') primary = { label: 'Join room', run: join };
    else if (kind === 'new_room') primary = { label: 'Create room', run: join };
    // The server could not say what it is (timeout, unreachable): let the user decide.
    else if (kind === 'unknown') primary = { label: 'Message anyway', run: message };
  }
  const confirm = () => primary?.run();

  const chips: { label: string; tone?: 'warn' }[] = [];
  if (info?.members_only) chips.push({ label: 'Members only' });
  if (info?.password_protected) chips.push({ label: 'Password' });
  if (info?.moderated) chips.push({ label: 'Moderated' });
  if (info?.nonanonymous) chips.push({ label: 'Addresses visible to all', tone: 'warn' });

  const dir = browseService ? props.directory[browseService] : undefined;
  const dirError = browseService ? props.directoryError[browseService] : undefined;
  const q = browseFilter.trim().toLowerCase();
  const dirItems = (dir ?? []).filter((d) => !q || d.room.includes(q) || (d.name ?? '').toLowerCase().includes(q));

  return (
    <Scrim exiting={!!props.exiting} onClose={props.onClose}>
      <view
        className={`Sheet ${props.exiting ? mo('exit-pop') : mo('enter-pop')}`}
        catchtap={() => {}}
        // Escape from a focused field closes the sheet (keydown bubbles from the input; PC only).
        bindkeydown={(e: any) => (e?.key ?? e?.detail?.key) === 'Escape' && props.onClose()}
      >
        <view className="SheetHead">
          <text className="SheetTitle">New conversation</text>
          <IconBtn icon="x" onTap={props.onClose} size={24} />
        </view>
        <view className="SheetTabs">
          <Tabs
            value={tab}
            onChange={(v) => {
              setSeed(text);
              setTab(v);
            }}
            options={[
              { value: 'address', label: 'Address' },
              { value: 'browse', label: 'Browse rooms' },
            ]}
          />
        </view>

        {tab === 'address' ? (
          <view className="SheetBody">
            <Field
              key={`addr-${seed}`}
              icon="at"
              placeholder="alice@example.org or team@conference.example.org"
              defaultValue={seed}
              autoFocus
              onInput={setText}
              onConfirm={confirm}
            />
            {cand?.guessed ? (
              <text className="Hint">
                Looking for <text className="HintStrong">{cand.jid}</text>
              </text>
            ) : null}

            {!cand ? (
              <view className={`Explain ${mo('enter-fade')}`}>
                <text className="ExplainText">
                  Type a person’s address or a room address. Arkta asks the server which one it is before you start.
                </text>
                {service ? (
                  <text className="ExplainText">
                    Rooms on your server live at <text className="HintStrong">{service}</text>, so you can also type just a room name.
                  </text>
                ) : null}
              </view>
            ) : current === null || current === undefined ? (
              <view className={`Lookup ${mo('enter-fade')}`}>
                <Spinner size={13} />
                <text className="LookupText">Checking {cand.jid}…</text>
              </view>
            ) : kind === 'account' ? (
              <view className={`Result ${mo('enter-rise')}`}>
                <Avatar id={cand.jid} size={36} />
                <view className="ResultInfo">
                  <text className="ResultTitle">{cand.jid}</text>
                  <text className="ResultSub">{props.contacts?.includes(cand.jid) ? 'Person · in your contacts' : 'Person · direct message'}</text>
                </view>
                {props.onAddContact && !props.contacts?.includes(cand.jid) ? (
                  <Btn label="Add to contacts" kind="secondary" onTap={() => props.onAddContact?.(cand.jid)} />
                ) : null}
              </view>
            ) : kind === 'room' || kind === 'new_room' ? (
              <view className={`Result Result-col ${mo('enter-rise')}`}>
                <view className="ResultTop">
                  <Avatar id={cand.jid} label={info?.name || cand.jid} size={36} room />
                  <view className="ResultInfo">
                    <text className="ResultTitle L1" text-maxline="1">
                      {kind === 'new_room' ? cand.jid.split('@')[0] : info?.name || cand.jid.split('@')[0]}
                    </text>
                    <text className="ResultSub L1" text-maxline="1">
                      {kind === 'new_room'
                        ? `New room on ${cand.jid.split('@')[1]}`
                        : `${cand.jid}${typeof info?.occupants === 'number' ? `  ·  ${info.occupants} here` : ''}`}
                    </text>
                  </view>
                </view>
                {kind === 'new_room' ? (
                  <text className="ResultDesc">No room has this name yet. Joining creates it, and you become its owner.</text>
                ) : info?.description ? (
                  <text className="ResultDesc">{info.description}</text>
                ) : null}
                {chips.length ? (
                  <view className="Chips">
                    {chips.map((c) => (
                      <Chip key={c.label} label={c.label} tone={c.tone} />
                    ))}
                  </view>
                ) : null}
                <view className="FormGrid">
                  <view className="FormCell">
                    <text className="Label">NICKNAME</text>
                    <Field key="nick" icon="user" placeholder="Nickname" defaultValue={props.defaultNick} onInput={(v) => (form.current.nick = v)} onConfirm={confirm} />
                  </view>
                  {info?.password_protected ? (
                    <view className="FormCell">
                      <text className="Label">ROOM PASSWORD</text>
                      <Field key="pw" icon="key" type="password" placeholder="Required" onInput={(v) => (form.current.password = v)} onConfirm={confirm} />
                    </view>
                  ) : null}
                </view>
                <Checkbox
                  on={remember}
                  onChange={setRemember}
                  label="Rejoin automatically"
                  hint="Saves a private bookmark on your server. The room password never goes there."
                />
                {info?.password_protected ? (
                  <Checkbox
                    on={savePw}
                    onChange={setSavePw}
                    label="Save the room password"
                    hint={`Kept in the ${VAULT_SHORT} on this device once the room accepts it, so Arkta can rejoin. Removed if the room refuses it or you remove the room.`}
                  />
                ) : null}
              </view>
            ) : (
              <view className={`Result Result-col ${mo('enter-rise')}`}>
                <view className="ResultTop">
                  <Icon name="help" color={p.text2} size={18} />
                  <text className="ResultDesc ResultDesc-flush">{current.note || 'Arkta could not tell what this address is.'}</text>
                </view>
                <view className="Inline">
                  <Btn label="Message as person" kind="secondary" onTap={message} />
                  <view className="FootGap" />
                  <Btn label="Join as room" kind="secondary" onTap={join} />
                </view>
              </view>
            )}
          </view>
        ) : (
          <view className="SheetBody">
            {props.services && props.services.length > 1 ? (
              <view className="ServiceRow">
                {props.services.map((s) => (
                  <view key={s} className={`ServicePill ${s === browseService ? 'ServicePill-on' : ''}`} bindtap={() => setBrowseService(s)}>
                    <text className={`ServiceText ${s === browseService ? 'ServiceText-on' : ''}`}>{s}</text>
                  </view>
                ))}
              </view>
            ) : null}
            {!browseService ? (
              props.services === null ? (
                <view className="Lookup">
                  <Spinner size={13} />
                  <text className="LookupText">Finding your server’s room service…</text>
                </view>
              ) : (
                <text className="ExplainText">
                  Your server does not list a room service. Type a full room address on the Address tab instead.
                </text>
              )
            ) : (
              <view className="Col">
                <Field key="filter" icon="search" placeholder={`Filter rooms on ${browseService}`} onInput={setBrowseFilter} />
                <scroll-view className="DirList" scroll-orientation="vertical">
                  {dirError && dir === undefined ? (
                    <view className={`DirError ${mo('enter-fade')}`}>
                      <text className="DirErrorText">{dirError}</text>
                      <Btn label="Try again" kind="secondary" onTap={() => props.onBrowse(browseService)} />
                    </view>
                  ) : dir === null || dir === undefined ? (
                    <view className="Lookup">
                      <Spinner size={13} />
                      <text className="LookupText">Loading public rooms…</text>
                    </view>
                  ) : dirItems.length === 0 ? (
                    <text className="ExplainText DirEmpty">{q ? 'No rooms match.' : 'This service lists no public rooms.'}</text>
                  ) : (
                    dirItems.map((d) => (
                      <DirRow
                        key={d.room}
                        item={d}
                        onTap={() => {
                          setText(d.room);
                          setSeed(d.room);
                          setTab('address');
                        }}
                      />
                    ))
                  )}
                </scroll-view>
              </view>
            )}
          </view>
        )}

        <view className="SheetFoot">
          <text className="FootNote">{tab === 'address' ? 'OMEMO when they support it' : 'Rooms: not end-to-end encrypted'}</text>
          <Btn label="Cancel" kind="secondary" onTap={props.onClose} />
          {tab === 'address' ? (
            <>
              <view className="FootGap" />
              <Btn label={primary?.label ?? 'Continue'} disabled={!primary} onTap={confirm} />
            </>
          ) : null}
        </view>
      </view>
    </Scrim>
  );
}

export function MenuItem({ icon, label, onTap, danger }: { icon: IconName; label: string; onTap: () => void; danger?: boolean }) {
  const p = usePalette();
  const { hover, pressed, bind } = useHover();
  return (
    <view {...bind} className={`MenuItem ${hover ? 'MenuItem-hover' : ''} ${pressed ? 'Pressed' : ''}`} bindtap={onTap}>
      <Icon name={icon} color={hover ? p.menuHoverFg : danger ? p.danger : p.text2} size={14} />
      <text className={`MenuText ${hover ? 'MenuText-hover' : ''}`} style={danger && !hover ? { color: p.danger } : undefined}>
        {label}
      </text>
    </view>
  );
}

export function AccountMenu({
  me,
  avatar,
  conn,
  exiting,
  onSettings,
  onPhoto,
  onOffline,
  onReconnect,
  onSignOut,
  onClose,
  onSwitch,
  show = 'online',
  status,
  onPresence,
  width,
}: {
  /** As wide as the bar it opens from. */
  width: number;
  me: string;
  avatar?: string | null;
  conn: ConnState;
  exiting: boolean;
  /** Your availability and status message (XMPP presence). */
  show?: MyShow;
  status?: string | null;
  onPresence?: (show: MyShow, status: string | null) => void;
  /** Show another platform's screens instead. */
  onSwitch: (p: Platform) => void;
  onSettings: () => void;
  onPhoto: () => void;
  onOffline: () => void;
  onReconnect: () => void;
  onSignOut: () => void;
  onClose: () => void;
}) {
  const p = usePalette();
  const draft = useRef(status ?? '');
  const dots: { st: MyShow; label: string; color: string }[] = [
    { st: 'online', label: 'Available', color: p.ok },
    { st: 'away', label: 'Away', color: p.away },
    { st: 'xa', label: 'Away for a while', color: p.away },
    { st: 'dnd', label: 'Do not disturb', color: p.dnd },
  ];
  const commit = () => {
    const next = draft.current.trim() || null;
    if (next !== (status ?? null)) onPresence?.(show, next);
  };
  return (
    // Closing the menu keeps a status message typed but not confirmed.
    <view
      className="ScrimClear"
      bindtap={() => {
        if (onPresence && conn !== 'disconnected') commit();
        onClose();
      }}
    >
      <view className={`Popover ${exiting ? mo('exit-drop') : mo('enter-drop')}`} style={{ width: `${width}px` }} catchtap={() => {}}>
        <view className="PopHead">
          <view className="PopAvatar" bindtap={onPhoto}>
            <Avatar id={me} src={avatar} size={40} />
          </view>
          <view className="PopInfo">
            <text className="PopName L1" text-maxline="1">
              {me.split('@')[0]}
            </text>
            <text className="PopJid L1" text-maxline="1">
              {me}
            </text>
          </view>
        </view>
        {onPresence && conn !== 'disconnected' ? (
          <>
            <view className="MenuSep" />
            <view className="SbStatusRow">
              {dots.map((d) => (
                <view key={d.st} className={`SbStatusPick ${d.st === show ? 'SbStatusPick-on' : ''}`} bindtap={() => onPresence(d.st, draft.current.trim() || null)}>
                  <view className="StateDot" style={{ backgroundColor: d.color }} />
                  <text className={`SbStatusText ${d.st === show ? 'SbStatusText-on' : ''}`}>{d.label}</text>
                </view>
              ))}
            </view>
            <view className="XStatusField">
              <Field quiet placeholder="Set a status message" defaultValue={status ?? ''} onInput={(v) => (draft.current = v)} onConfirm={commit} />
            </view>
          </>
        ) : null}
        <view className="MenuSep" />
        <MenuItem icon="camera" label="Change profile picture…" onTap={onPhoto} />
        {conn === 'disconnected' ? (
          <MenuItem icon="plug" label="Reconnect" onTap={onReconnect} />
        ) : (
          <MenuItem icon="wifiOff" label="Go offline" onTap={onOffline} />
        )}
        <MenuItem icon="settings" label="Settings…" onTap={onSettings} />
        {otherSides('xmpp').map((x) => (
          <MenuItem key={x} icon={SIDE_ICON[x]} label={`Switch to ${SIDE_NAME[x]}`} onTap={() => onSwitch(x)} />
        ))}
        <view className="MenuSep" />
        <MenuItem icon="logout" label="Sign out" danger onTap={onSignOut} />
      </view>
    </view>
  );
}

function Toast({ n, onDismiss, onUpdate }: { n: Notice; onDismiss: () => void; onUpdate?: () => void }) {
  const p = usePalette();
  const update = n.code === 'update';
  const calm = update || n.code === 'info';
  return (
    <view className={`Toast ${n.closing ? mo('exit-drop') : mo('enter-drop')}`}
      bindtap={() => {
        onDismiss();
        if (update) onUpdate?.();
      }}
    >
      <Icon name={update ? 'download' : calm ? 'info' : 'alert'} color={update ? p.accent : calm ? p.text2 : p.danger} size={15} />
      <view className="ToastBody">
        <text className="ToastTitle">{TITLES[n.code] ?? 'Something went wrong'}</text>
        <text className="ToastText">{n.message}</text>
      </view>
    </view>
  );
}

export function Toasts({ notices, onDismiss, onUpdate }: { notices: Notice[]; onDismiss: (id: number) => void; /** Tapping "Update available" opens the update page. */ onUpdate?: () => void }) {
  if (notices.length === 0) return null;
  return (
    <view className="Toasts">
      {notices.map((n) => (
        <Toast key={n.id} n={n} onDismiss={() => onDismiss(n.id)} onUpdate={onUpdate} />
      ))}
    </view>
  );
}

const TITLES: Record<string, string> = {
  info: 'About encryption',
  update: 'Update available',
  auth: 'Authentication failed',
  tls: 'Secure connection failed',
  network: 'Network problem',
  dns: 'Server not found',
  room: 'Room',
  avatar: 'Profile picture',
  send_failed: 'Message not sent',
  not_connected: 'Not connected',
  remote: 'Server reported an error',
  invalid_input: 'Check your input',
  backend: 'Backend',
  protocol: 'Protocol error',
  sb_send_failed: 'Message not sent',
  sb_forbidden: 'Not allowed here',
  sb_rate_limited: 'Slow down',
  sb_network: 'Network problem',
  sb_auth: 'Signed out',
  get sb_keychain() {
    return VAULT_SHORT;
  },
  sb_not_connected: 'Not signed in',
  sb_not_found: 'Not found',
  sb_remote: 'Instance reported an error',
  sb_protocol: 'Protocol error',
  sb_tls: 'Secure connection failed',
};
