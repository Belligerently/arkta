// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Spacebar sheets: joining or creating a server, channel settings, the role
// editor and small confirmations. Every change goes to the backend as a
// command; the instance's answer (a gateway event) updates the screens.

import { useEffect, useRef, useState } from '@lynx-js/react';
import { Resizing, isCompact, Scrim, Btn, Checkbox, Field, Icon, IconBtn, Spinner, Tabs, mo, usePalette } from './ui';
import type { Command, SbChannel, SbGuild, SbOverwrite, SbRole } from './xmpp';
import { overwritePerms, ROLE_PERMS, VOICE, inviteCode, myTopRole, overwriteBit, roleHas, roleInk, setBit, withOverwriteBit, type SbAction, type SbState, type Tri } from './sbmodel';

import { Discover } from './SbDiscover';
import { SlowPicker } from './SbExtras';

const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

/** Keeps a busy flag on until `done` changes, or for at most 8 s. */
function useBusy(done: unknown): [boolean, (v: boolean) => void] {
  const [busy, setBusy] = useState(false);
  useEffect(() => setBusy(false), [done]);
  useEffect(() => {
    if (!busy) return;
    const t = setTimeout(() => setBusy(false), 8000);
    return () => clearTimeout(t);
  }, [busy]);
  return [busy, setBusy];
}

export function SheetFrame({ title, exiting, onClose, children, wide, tall }: { title: string; exiting: boolean; onClose: () => void; children: any; wide?: boolean; /** Never taller than the screen: put the content in a `SbFormScroll`. */ tall?: boolean }) {
  return (
    <Scrim exiting={exiting} onClose={onClose}>
      <view className={`Sheet ${wide ? 'SbSheetWide' : ''} ${tall ? 'SbSheetTall' : ''} ${exiting ? mo('exit-pop') : mo('enter-pop')}`} catchtap={() => {}}>
        <view className="SheetHead">
          <text className="SheetTitle L1" text-maxline="1">
            {title}
          </text>
          <IconBtn icon="x" onTap={onClose} size={24} />
        </view>
        {children}
      </view>
    </Scrim>
  );
}

/** Yes/no question before something that can't be undone. */
export function ConfirmSheet({
  title,
  body,
  action,
  icon,
  exiting,
  onClose,
  onConfirm,
  extra,
  disabled,
  safe,
}: {
  title: string;
  body: string;
  action: string;
  icon?: 'trash' | 'ban' | 'door' | 'x';
  /** The action isn't destructive (opening a link): an ordinary button. */
  safe?: boolean;
  exiting: boolean;
  onClose: () => void;
  onConfirm: () => void;
  /** Options between the text and the buttons. */
  extra?: any;
  disabled?: boolean;
}) {
  return (
    <SheetFrame title={title} exiting={exiting} onClose={onClose}>
      <view className="SheetBody SbLeaveBody">
        <text className="ExplainText">{body}</text>
        {extra}
        <view className="SbLeaveActions">
          <Btn label="Cancel" kind="secondary" onTap={onClose} />
          <view className="FootGap" />
          <Btn label={action} kind={safe ? 'primary' : 'danger'} icon={icon} disabled={disabled} onTap={onConfirm} />
        </view>
      </view>
    </SheetFrame>
  );
}

/** One line of text, e.g. a thread's name. */
export function NameSheet({
  title,
  label,
  placeholder,
  initial,
  action,
  hint,
  exiting,
  onClose,
  onSubmit,
  optional,
}: {
  /** May be left empty. */
  optional?: boolean;
  title: string;
  label: string;
  placeholder: string;
  initial: string;
  action: string;
  hint?: string;
  exiting: boolean;
  onClose: () => void;
  onSubmit: (v: string) => void;
}) {
  const v = useRef(initial);
  const [err, setErr] = useState('');
  const go = () => {
    const t = v.current.trim();
    if (!t && !optional) return setErr('Give it a name.');
    if (Array.from(t).length > (optional ? 32 : 100)) return setErr(`Names can be at most ${optional ? 32 : 100} characters.`);
    onSubmit(t);
  };
  return (
    <SheetFrame title={title} exiting={exiting} onClose={onClose}>
      <view className="SheetBody SbLeaveBody">
        <text className="LoginLabel SetLabel-first">{label}</text>
        <Field id="sb-name-sheet" placeholder={placeholder} defaultValue={initial} autoFocus onInput={(x) => (v.current = x)} onConfirm={go} />
        {hint ? <text className="SetHint">{hint}</text> : null}
        {err ? <text className="LoginError">{err}</text> : null}
        <view className="SbLeaveActions">
          <Btn label="Cancel" kind="secondary" onTap={onClose} />
          <view className="FootGap" />
          <Btn label={action} onTap={go} />
        </view>
      </view>
    </SheetFrame>
  );
}

/** Join a server with an invite, or start a new one. */
export function JoinSheet({
  s,
  exiting,
  onClose,
  command,
  act,
  start,
  onView,
}: {
  s: SbState;
  exiting: boolean;
  onClose: () => void;
  command: (c: Command) => void;
  act: (a: SbAction) => void;
  start: 'find' | 'join' | 'create';
  /** Go to a server you're already in. */
  onView: (guildId: string) => void;
}) {
  const p = usePalette();
  const [tab, setTab] = useState(start);
  const code = useRef('');
  const name = useRef(s.me ? `${s.me.display_name || s.me.username}'s server` : 'My server');
  const [err, setErr] = useState('');
  // The view switches to the new server once the instance sends it.
  const [busy, setBusy] = useBusy(`${s.view}|${s.notices.length}`);
  const join = () => {
    const c = inviteCode(code.current);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(c)) return setErr('Paste an invite link or code, like lynx-7Kq2Wd.');
    setErr('');
    setBusy(true);
    command({ type: 'sb_join_invite', code: c });
  };
  const create = () => {
    const n = name.current.trim();
    if (!n) return setErr('A server needs a name.');
    if (Array.from(n).length > 100) return setErr('Server names can be at most 100 characters.');
    setErr('');
    setBusy(true);
    command({ type: 'sb_create_guild', name: n });
  };
  return (
    <SheetFrame title="Add a server" exiting={exiting} onClose={onClose}>
      <view className="SheetTabs">
        <Tabs
          className="Tabs-fill"
          value={tab}
          onChange={(t) => {
            setTab(t);
            setErr('');
          }}
          options={[
            { value: 'find', label: 'Discover' },
            { value: 'join', label: isCompact() ? 'Invite' : 'Join with an invite' },
            { value: 'create', label: isCompact() ? 'Create' : 'Create my own' },
          ]}
        />
      </view>
      <Resizing at={tab}>
      {tab === 'find' ? (
        <Discover s={s} command={command} act={act} onView={onView} />
      ) : tab === 'join' ? (
        <view key="join" className={`SheetBody JoinBody ${mo('enter-fade')}`}>
          <text className="ExplainText">Paste the invite link or code someone on {s.instance} gave you.</text>
          <Field id="sb-join-code" icon="link" placeholder={`https://${s.instance}/invite/… or a code`} autoFocus onInput={(v) => (code.current = v)} onConfirm={join} />
          {err ? <text className="LoginError">{err}</text> : null}
          <view className="LoginActions">
            <Btn label={busy ? 'Joining…' : 'Join server'} full={isCompact()} busy={busy} onTap={join} />
          </view>
        </view>
      ) : (
        <view key="create" className={`SheetBody JoinBody ${mo('enter-fade')}`}>
          <text className="ExplainText">A new server on {s.instance}, with you as its owner. You can invite people once it's made.</text>
          <text className="LoginLabel">Server name</text>
          <Field id="sb-new-guild" placeholder="Server name" defaultValue={name.current} autoFocus onInput={(v) => (name.current = v)} onConfirm={create} />
          {err ? <text className="LoginError">{err}</text> : null}
          <view className="LoginActions">
            <Btn label={busy ? 'Creating…' : 'Create server'} full={isCompact()} busy={busy} onTap={create} />
          </view>
          <view className="SbSheetNote">
            <Icon name="info" color={p.text3} size={12} />
            <text className="SetHint SbSheetNoteText">Some instances only let staff create servers; the instance will say so if that's the case.</text>
          </view>
        </view>
      )}
      </Resizing>
    </SheetFrame>
  );
}

const KIND_LABEL: Record<number, string> = { 0: 'Text', 2: 'Voice', 5: 'Announcements', 4: 'Category' };

/** Create a channel, or rename / delete one (Manage Channels). */
export function ChannelSheet({
  guild,
  channel,
  parentId,
  exiting,
  onClose,
  onDelete,
  command,
  canPerms,
  nameOf,
  startPerms,
}: {
  /** Design preview: open on the Permissions tab. */
  startPerms?: boolean;
  guild: SbGuild;
  /** You can edit this channel's permission overwrites (Manage Roles). */
  canPerms?: boolean;
  /** Who an overwrite applies to. */
  nameOf?: (o: SbOverwrite) => string;
  /** null: create a new one. */
  channel: SbChannel | null;
  parentId?: string | null;
  exiting: boolean;
  onClose: () => void;
  onDelete: (c: SbChannel) => void;
  command: (c: Command) => void;
}) {
  const p = usePalette();
  const [kind, setKind] = useState<'0' | '2' | '5' | '4'>(channel ? (String(channel.kind) as '0') : '0');
  const [parent, setParent] = useState<string | null>(channel ? channel.parent_id ?? null : parentId ?? null);
  const form = useRef({ name: channel?.name ?? '', topic: channel?.topic ?? '' });
  const [err, setErr] = useState('');
  const [slow, setSlow] = useState(channel?.slowmode ?? 0);
  const [nsfw, setNsfw] = useState(!!channel?.nsfw);
  const [busy, setBusy] = useBusy(`${channel?.name}|${channel?.topic}|${channel?.slowmode}|${channel?.nsfw}|${(guild.channels ?? []).length}`);
  const cats = (guild.channels ?? []).filter((c) => c.kind === 4);
  const [tab, setTab] = useState<'general' | 'perms'>(startPerms && canPerms ? 'perms' : 'general');
  const save = () => {
    // Spacebar keeps text channel names lower-case with dashes, like Discord.
    let name = form.current.name.trim();
    if (kind !== '4' && kind !== '2') name = name.toLowerCase().replace(/\s+/g, '-');
    if (!name) return setErr('Give the channel a name.');
    if (Array.from(name).length > 100) return setErr('Channel names can be at most 100 characters.');
    setErr('');
    if (channel) {
      const topic = form.current.topic.trim();
      const change = {
        ...(name !== channel.name ? { name } : {}),
        ...(topic !== (channel.topic ?? '') ? { topic } : {}),
        ...(slow !== (channel.slowmode ?? 0) ? { slowmode: slow } : {}),
        ...(nsfw !== !!channel.nsfw ? { nsfw } : {}),
      };
      if (!Object.keys(change).length) return onClose();
      setBusy(true);
      command({ type: 'sb_update_channel', channel_id: channel.id, ...change });
    } else {
      setBusy(true);
      command({ type: 'sb_create_channel', guild_id: guild.id, name, kind: Number(kind), ...(kind !== '4' && parent ? { parent_id: parent } : {}) });
    }
  };
  // A new channel shows up in the list: close then.
  const count = useRef((guild.channels ?? []).length);
  useEffect(() => {
    if (!channel && (guild.channels ?? []).length > count.current) onClose();
    count.current = (guild.channels ?? []).length;
  }, [(guild.channels ?? []).length]);
  return (
    <SheetFrame title={channel ? `${channel.kind === VOICE || channel.kind === 4 ? '' : '#'}${channel.name ?? 'channel'} settings` : 'Create a channel'} exiting={exiting} onClose={onClose} wide={tab === 'perms'}>
      {channel && canPerms ? (
        <view className="SbSheetTabs">
          <Tabs
            value={tab}
            onChange={setTab}
            options={[
              { value: 'general', label: 'General' },
              { value: 'perms', label: 'Permissions' },
            ]}
          />
        </view>
      ) : null}
      {channel && canPerms && tab === 'perms' ? (
        <PermsEditor guild={guild} channel={channel} command={command} nameOf={nameOf ?? ((o) => o.id)} />
      ) : (
      <view className="SheetBody">
        {channel ? null : (
          <>
            <text className="LoginLabel SetLabel-first">Type</text>
            <Tabs
              value={kind}
              onChange={setKind}
              options={[
                { value: '0', label: 'Text' },
                { value: '2', label: 'Voice' },
                { value: '5', label: 'Announcements' },
                { value: '4', label: 'Category' },
              ]}
            />
          </>
        )}
        <text className={`LoginLabel ${channel ? 'SetLabel-first' : ''}`}>{kind === '4' ? 'Category name' : 'Channel name'}</text>
        <Field id="sb-chan-name" icon={kind === '4' ? undefined : kind === '2' ? 'speaker' : 'hash'} placeholder={kind === '4' ? 'New category' : kind === '2' ? 'New voice channel' : 'new-channel'} defaultValue={form.current.name} autoFocus onInput={(v) => (form.current.name = v)} onConfirm={save} next={channel && channel.kind !== 4 && channel.kind !== VOICE ? 'sb-chan-topic' : undefined} />
        {channel && channel.kind !== 4 && channel.kind !== VOICE ? (
          <>
            <text className="LoginLabel">Topic</text>
            <Field id="sb-chan-topic" placeholder="What this channel is for" defaultValue={form.current.topic} onInput={(v) => (form.current.topic = v)} onConfirm={save} prev="sb-chan-name" />
            <text className="LoginLabel">Slow mode: one message each</text>
            <SlowPicker value={slow} onPick={setSlow} />
            <Checkbox on={nsfw} onChange={setNsfw} label="For adults only" />
          </>
        ) : null}
        {!channel && kind !== '4' && cats.length ? (
          <>
            <text className="LoginLabel">Category</text>
            <view className="SbPickRow">
              {[null, ...cats].map((c) => (
                <view key={c?.id ?? '_'} className={`SbPick ${parent === (c?.id ?? null) ? 'SbPick-on' : ''}`} bindtap={() => setParent(c?.id ?? null)}>
                  <text className={`SbPickText ${parent === (c?.id ?? null) ? 'SbPickText-on' : ''} L1`} text-maxline="1">
                    {c ? c.name ?? 'category' : 'None'}
                  </text>
                </view>
              ))}
            </view>
          </>
        ) : null}
        {err ? <text className="LoginError">{err}</text> : null}
        <view className="LoginActions">
          <Btn label={busy ? 'Saving…' : channel ? 'Save changes' : `Create ${KIND_LABEL[Number(kind)].toLowerCase()} ${kind === '4' ? '' : 'channel'}`.trim()} busy={busy} onTap={save} />
          <view className="FootGap" />
          {channel ? <Btn label={channel.kind === 4 ? 'Delete category' : 'Delete channel'} kind="danger" icon="trash" onTap={() => onDelete(channel)} /> : null}
        </view>
      </view>
      )}
    </SheetFrame>
  );
}

const SWATCHES = [0, 0x1abc9c, 0x2ecc71, 0x3498db, 0x9b59b6, 0xe91e63, 0xf1c40f, 0xe67e22, 0xe74c3c, 0x95a5a6, 0x607d8b, 0x11806a];

/** The same colours cut to `n`, or filled up with ones not used yet. */
function withColors(colors: number[], n: number): number[] {
  const out = colors.slice(0, n);
  if (n > 1 && !out[0]) out[0] = 0x3498db;
  for (const c of [0x9b59b6, 0xe91e63, 0x1abc9c]) if (out.length < n && !out.includes(c)) out.push(c);
  return out;
}

/** Edit one role: name, colour, listed separately, permissions, delete. */
export function RoleEditor({
  s,
  guild,
  role,
  onBack,
  onDelete,
  command,
}: {
  s: SbState;
  guild: SbGuild;
  role: SbRole;
  onBack: () => void;
  onDelete: (r: SbRole) => void;
  command: (c: Command) => void;
}) {
  const p = usePalette();
  const everyone = role.id === guild.id;
  // You can only edit roles below your own highest one (the owner edits all).
  const locked = role.position >= myTopRole(s, guild) && guild.owner_id !== s.me?.id;
  const name = useRef(role.name);
  const colors = [role.color, ...(role.blend ?? [])];
  const update = (patch: { name?: string; colors?: number[]; hoist?: boolean; permissions?: string }) =>
    command({ type: 'sb_update_role', guild_id: guild.id, role_id: role.id, ...patch });
  const saveName = () => {
    const n = name.current.trim();
    if (n && n !== role.name && Array.from(n).length <= 100) update({ name: n });
  };
  return (
    <scroll-view className={`SbRolesList ${mo('enter-fade')}`} scroll-orientation="vertical">
      <view className="SbRoleEdit">
        <view className="SbRoleEditHead" bindtap={onBack}>
          <view className="SbBackChevron">
            <Icon name="chevronDown" color={p.text2} size={13} />
          </view>
          <text className="SbRoleBack">All roles</text>
        </view>
        {locked ? (
          <view className="SbSheetNote">
            <Icon name="shield" color={p.text3} size={12} />
            <text className="SetHint SbSheetNoteText">This role is at or above your highest role, so you can't change it.</text>
          </view>
        ) : null}
        {everyone ? (
          <text className="ExplainText">@everyone: the permissions every member has, before other roles add to them.</text>
        ) : (
          <>
            <text className="LoginLabel SetLabel-first">Role name</text>
            <Field key={role.id} id="sb-role-name" placeholder="Role name" defaultValue={role.name} onInput={(v) => (name.current = v)} onConfirm={saveName} />
            <view className="LoginActions SbRoleNameSave">
              <Btn label="Save name" kind="secondary" disabled={locked} onTap={saveName} />
            </view>
            <text className="LoginLabel">Colour</text>
            <Tabs
              value={String(colors.length)}
              onChange={(n) => !locked && update({ colors: withColors(colors, Number(n)) })}
              options={[
                { value: '1', label: 'Solid' },
                { value: '2', label: 'Gradient' },
                { value: '3', label: 'Three' },
              ]}
            />
            {colors.length > 1 ? (
              <text className="SbRolePreview L1 Glow" text-maxline="1" style={roleInk(role)}>
                {role.name}
              </text>
            ) : null}
            {colors.map((cur, i) => (
              <view key={i} className="SbSwatches SbSwatchRow">
                {/* "None" only for a role with one colour. */}
                {SWATCHES.filter((c) => c || colors.length === 1).map((c) => (
                  <view
                    key={c}
                    className={`SbSwatch ${cur === c ? 'SbSwatch-on' : ''}`}
                    style={{ backgroundColor: c ? hex(c) : p.ring }}
                    bindtap={() => !locked && cur !== c && update({ colors: colors.map((x, j) => (j === i ? c : x)) })}
                  >
                    {cur === c ? <Icon name="check" color={c ? '#ffffff' : p.text} size={13} stroke={2.4} /> : null}
                  </view>
                ))}
              </view>
            ))}
            <view className="SbRoleToggle">
              <Checkbox on={role.hoist} label="Show members with this role separately" hint="They get their own group in the member list." onChange={(v) => !locked && update({ hoist: v })} />
            </view>
          </>
        )}
        <text className="LoginLabel">Permissions</text>
        {ROLE_PERMS.map((x) => (
          <view key={x.bit} className="SbRoleToggle">
            <Checkbox
              on={roleHas(role.permissions, x.bit)}
              label={x.label}
              hint={x.hint || undefined}
              onChange={(v) => !locked && update({ permissions: setBit(role.permissions, x.bit, v) })}
            />
          </view>
        ))}
        <text className="SetHint">Changes save as you make them. Other permissions keep their current values.</text>
        {!everyone && !locked ? (
          <view className="SbServerLeave">
            <Btn label="Delete role" kind="danger" icon="trash" onTap={() => onDelete(role)} />
          </view>
        ) : null}
        <view className="ListPad" />
      </view>
    </scroll-view>
  );
}

const TRI: { v: Tri; icon: string; label: string }[] = [
  { v: 'deny', icon: 'x', label: 'Deny' },
  { v: 'inherit', icon: 'chevronUpDown', label: 'Inherit' },
  { v: 'allow', icon: 'check', label: 'Allow' },
];

/** Channel permission overwrites: who gets what here, on top of their roles. */
function PermsEditor({ guild, channel, command, nameOf }: { guild: SbGuild; channel: SbChannel; command: (c: Command) => void; nameOf: (o: SbOverwrite) => string }) {
  const p = usePalette();
  const list = channel.overwrites ?? [];
  // @everyone first, then roles by position, then members.
  const pos = (o: SbOverwrite) => (o.id === guild.id ? -1e9 : o.kind === 0 ? -(guild.roles?.find((r) => r.id === o.id)?.position ?? 0) : 1e9);
  const sorted = [...list].sort((a, b) => pos(a) - pos(b));
  const [sel, setSel] = useState<string>(sorted[0]?.id ?? guild.id);
  const [adding, setAdding] = useState(false);
  // Edits in progress, per overwrite, until saved.
  const [draft, setDraft] = useState<Record<string, { allow: string; deny: string; kind: 0 | 1 }>>({});
  const [busy, setBusy] = useBusy(JSON.stringify(list));
  const cur = sorted.find((o) => o.id === sel);
  const d = draft[sel] ?? (cur ? { allow: cur.allow, deny: cur.deny, kind: cur.kind as 0 | 1 } : sel === guild.id ? { allow: '0', deny: '0', kind: 0 as const } : null);
  const dirty = !!draft[sel] && (!cur || draft[sel].allow !== cur.allow || draft[sel].deny !== cur.deny);
  const set = (index: number, v: Tri) => d && setDraft({ ...draft, [sel]: { ...withOverwriteBit(d, index, v), kind: d.kind } });
  const addable = (guild.roles ?? []).filter((r) => r.id !== guild.id && !list.some((o) => o.id === r.id) && !draft[r.id]);
  const rows: { id: string; name: string; kind: number; pending: boolean }[] = [
    ...(sorted.some((o) => o.id === guild.id) || draft[guild.id] ? [] : [{ id: guild.id, name: '@everyone', kind: 0, pending: true }]),
    ...sorted.map((o) => ({ id: o.id, name: nameOf(o), kind: o.kind, pending: false })),
    ...Object.keys(draft)
      .filter((id) => id !== guild.id && !list.some((o) => o.id === id))
      .map((id) => ({ id, name: guild.roles?.find((r) => r.id === id)?.name ?? 'Role', kind: 0, pending: true })),
  ];
  const save = () => {
    if (!d) return;
    setBusy(true);
    command({ type: 'sb_set_overwrite', channel_id: channel.id, id: sel, kind: d.kind, allow: d.allow, deny: d.deny });
    const { [sel]: _, ...rest } = draft;
    setDraft(rest);
  };
  return (
    <view className="SbPerms">
      <scroll-view className="SbPermsWho" scroll-orientation="vertical">
        {rows.map((r) => (
          <view key={r.id} className={`SbPermsWhoRow ${sel === r.id ? 'SbPermsWhoRow-on' : ''}`} bindtap={() => setSel(r.id)}>
            <Icon name={r.kind === 1 ? 'user' : 'shield'} color={sel === r.id ? p.accent : p.text3} size={13} />
            <text className={`SbPermsWhoName ${sel === r.id ? 'SbPermsWhoName-on' : ''} L1`} text-maxline="1">
              {r.name}
            </text>
          </view>
        ))}
        <view className="SbPermsWhoRow" bindtap={() => setAdding(!adding)}>
          <Icon name="plus" color={p.text2} size={13} />
          <text className="SbPermsWhoName">Add a role</text>
        </view>
        {adding ? (
          <RolePicker
            roles={addable}
            onPick={(r) => {
              setDraft({ ...draft, [r.id]: { allow: '0', deny: '0', kind: 0 } });
              setSel(r.id);
              setAdding(false);
            }}
            onClose={() => setAdding(false)}
          />
        ) : null}
      </scroll-view>
      <view className="SbPermsMain">
        <scroll-view className="SbPermsList" scroll-orientation="vertical">
          {d
            ? overwritePerms(channel.kind).map((x) => {
                const v = overwriteBit(d, x.index);
                return (
                  <view key={x.index} className="SbPermRow">
                    <text className="SbPermLabel L1" text-maxline="1">
                      {x.label}
                    </text>
                    <view className="SbTri">
                      {TRI.map((t) => (
                        <view
                          key={t.v}
                          accessibility-label={`${x.label}: ${t.label}`}
                          className={`SbTriBtn ${v === t.v ? `SbTriBtn-${t.v}` : ''}`}
                          bindtap={() => set(x.index, t.v)}
                        >
                          <Icon name={t.icon} color={v === t.v ? (t.v === 'inherit' ? p.text : '#ffffff') : p.text3} size={12} />
                        </view>
                      ))}
                    </view>
                  </view>
                );
              })
            : null}
        </scroll-view>
        <view className="SbPermsFoot">
          {cur && sel !== guild.id ? (
            <Btn label="Remove" kind="secondary" icon="trash" onTap={() => (setBusy(true), command({ type: 'sb_delete_overwrite', channel_id: channel.id, id: sel }))} />
          ) : null}
          <view className="FootGap" />
          <Btn label={busy ? 'Saving…' : 'Save'} busy={busy} disabled={!dirty} onTap={save} />
        </view>
      </view>
    </view>
  );
}

/** A small "add a role" picker for the profile card. */
export function RolePicker({ roles, onPick, onClose }: { roles: SbRole[]; onPick: (r: SbRole) => void; onClose: () => void }) {
  const p = usePalette();
  return (
    <view className={`SbRolePicker ${mo('enter-drop')}`}>
      {roles.length === 0 ? (
        <text className="SectionEmpty">No other roles you can give.</text>
      ) : (
        roles.map((r) => (
          <view key={r.id} className="SbRolePick" bindtap={() => onPick(r)}>
            <view className="SbRoleDot" style={{ backgroundColor: r.color ? hex(r.color) : p.text3 }} />
            <text className="SbRoleName SbRolePickName L1" text-maxline="1">
              {r.name}
            </text>
          </view>
        ))
      )}
      <view className="SbRolePick" bindtap={onClose}>
        <text className="SbRoleName SbRoleCancel">Cancel</text>
      </view>
    </view>
  );
}

export function BusyRow({ text }: { text: string }) {
  return (
    <view className="SbTopRow">
      <Spinner size={12} />
      <text className="SbTopText">{text}</text>
    </view>
  );
}
