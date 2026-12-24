// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// More Spacebar pieces: notification settings, the profile editor, files waiting
// to be sent, GIFs, polls, who reacted, signed-in devices, and the server lists
// (emoji, invites, bans). Each sends commands; the instance's answers fill it in.

import { useEffect, useRef, useState } from '@lynx-js/react';
import { Avatar, Btn, Checkbox, Field, Icon, IconBtn, Spinner, isTouch, mo, useHover, usePalette } from './ui';
import { SheetFrame } from './SbSheets';
import { copyText, dropSbFiles, pickSbPicture, type Command, type PickedFile, type SbChannel, type SbGuild, type SbSession, type SbUser } from './xmpp';
import { memberName, muteLabel, muteOn, notifyOf, sizeLabel, userName, userTag, type SbAction, type SbMsg, type SbState } from './sbmodel';

type Send = (c: Command) => void;
type Act = (a: SbAction) => void;

const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

function when(ms?: number | null): string {
  if (!ms) return '';
  // The engine ignores `toLocaleString`'s options, so the time is put together here.
  const d = new Date(ms);
  return `${d.toLocaleDateString()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const OS: Record<string, string> = { macos: 'macOS', darwin: 'macOS', 'mac os x': 'macOS', ios: 'iOS', android: 'Android', linux: 'Linux', windows: 'Windows', win32: 'Windows' };
/** "macos" → "macOS". */
const osName = (s?: string | null) => (s ? OS[s.toLowerCase()] ?? s : s);

/** Several lines of text (the platform's textarea keeps its own height; this one scrolls inside). */
export function TextBox({ id, placeholder, initial, max, rows, onInput, onBlur }: { id: string; placeholder: string; initial: string; max: number; rows: number; onInput: (v: string) => void; onBlur?: () => void }) {
  const [focus, setFocus] = useState(false);
  useEffect(() => {
    // `default-value` isn't applied by every host (see Field).
    if (!initial) return;
    const t = setTimeout(() => lynx.createSelectorQuery().select(`#${id}`).invoke({ method: 'setValue', params: { value: initial } }).exec(), 30);
    return () => clearTimeout(t);
  }, []);
  return (
    <view className={`SbTextBox ${focus ? 'Field-focus' : ''}`}>
      <textarea
        id={id}
        className="SbTextBoxInput"
        placeholder={placeholder}
        maxlength={max}
        style={{ height: `${rows * 18}px` }}
        bindinput={(e: any) => onInput(String(e?.detail?.value ?? ''))}
        bindfocus={() => setFocus(true)}
        bindblur={() => (setFocus(false), onBlur?.())}
      />
    </view>
  );
}

/** Waits for the instance's answer to a change: busy until it is done or refused (20 s at most, pictures take a while). */
export function useAnswer(s: SbState, op: string, onDone?: () => void): { busy: boolean; error: string; start: () => void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const done = s.done[op] ?? 0;
  const failed = s.failed[op]?.n ?? 0;
  const at = useRef({ done, failed });
  useEffect(() => {
    if (at.current.done !== done) {
      setBusy(false);
      setError('');
      if (busy) onDone?.();
    } else if (at.current.failed !== failed) {
      setBusy(false);
      setError(s.failed[op]?.message ?? '');
    }
    at.current = { done, failed };
  }, [done, failed]);
  useEffect(() => {
    if (!busy) return;
    const t = setTimeout(() => (setBusy(false), setError('The instance didn\'t answer. Check your connection and try again.')), 20000);
    return () => clearTimeout(t);
  }, [busy]);
  return { busy, error, start: () => (setBusy(true), setError('')) };
}

/** One choice of several, as a row of pills. */
export function Picks<T extends string | number>({ value, options, onPick }: { value: T | null; options: { value: T; label: string }[]; onPick: (v: T) => void }) {
  return (
    <view className="SbPickRow">
      {options.map((o) => (
        <Pick key={String(o.value)} on={value === o.value} label={o.label} onTap={() => onPick(o.value)} />
      ))}
    </view>
  );
}

/** One choice of a few, as a rounded button. */
export function Pick({ on, label, onTap }: { on: boolean; label: string; onTap: () => void }) {
  const { hover, pressed, bind } = useHover();
  return (
    <view
      {...bind}
      className={`SbPick ${hover && !on ? 'SbPick-hover' : ''} ${pressed ? 'Pressed' : ''}`}
      bindtap={onTap}
      accessibility-element
      accessibility-label={`${label}${on ? ', chosen' : ''}`}
    >
      <text className="SbPickText L1" text-maxline="1">{label}</text>
      <view className={`SbPickOn ${on ? 'SbPickOn-shown' : ''}`}>
        <view className="SbPickTint" />
        <text className="SbPickText SbPickText-on L1" text-maxline="1">{label}</text>
      </view>
    </view>
  );
}

/** Loading, an error, or "nothing here" for a list. */
export function ListNote({ list, error, empty }: { list: unknown[] | null | undefined; error?: string | null; empty: string }) {
  if (error) return <text className="SbPinsEmpty SbTopText-err">{error}</text>;
  if (!list)
    return (
      <view className="SbPinsEmptyRow">
        <Spinner size={12} />
        <text className="SbPinsEmpty">Loading…</text>
      </view>
    );
  return list.length ? null : <text className="SbPinsEmpty">{empty}</text>;
}

// ---------------------------------------------------------------- notifications

const MUTES = [
  { value: 15, label: '15 minutes' },
  { value: 60, label: '1 hour' },
  { value: 480, label: '8 hours' },
  { value: 1440, label: '24 hours' },
  { value: 0, label: 'Until I unmute' },
];
const LEVELS = [
  { value: 0, label: 'Every message', hint: '' },
  { value: 1, label: 'Only mentions', hint: 'Messages that name you, your roles or everyone' },
  { value: 2, label: 'Nothing', hint: 'Mentions still show a number, without a notification' },
];

/** Muting and what notifies, for a server or (with `channel`) one channel or category. */
export function NotifySheet({ s, guild, channel, exiting, onClose, command, onRead }: { s: SbState; guild: SbGuild; channel: SbChannel | null; exiting: boolean; onClose: () => void; command: Send; onRead: (() => void) | null }) {
  const p = usePalette();
  const set = notifyOf(s, guild.id);
  const own = channel ? set.channels.find((c) => c.id === channel.id) : undefined;
  const cur = channel ? own ?? { id: channel.id, muted: false, until: null, level: 3 } : set;
  const muted = muteOn(cur);
  const name = channel ? `${channel.kind === 4 ? '' : '#'}${channel.name ?? 'channel'}` : guild.name;
  const send = (muted: boolean, minutes: number, level: number, keep = false) => {
    if (channel) command({ type: 'sb_notify_channel', guild_id: guild.id, channel_id: channel.id, muted, minutes, level, ...(keep && cur.until ? { until: cur.until } : {}) });
    else if (keep) command({ type: 'sb_notify_guild', guild_id: guild.id, level });
    else command({ type: 'sb_notify_guild', guild_id: guild.id, muted, minutes });
  };
  const serverLevel = LEVELS.find((l) => l.value === set.level)?.label.toLowerCase() ?? '';
  const levels = channel ? [{ value: 3, label: 'Same as the server', hint: `Now: ${serverLevel}` }, ...LEVELS] : LEVELS;
  return (
    <SheetFrame title={`Notifications for ${name}`} exiting={exiting} onClose={onClose} tall>
      <scroll-view className="SbFormScroll" scroll-orientation="vertical">
        <view className="SheetBody SbLeaveBody">
          <text className="LoginLabel SetLabel-first">{muted ? 'Muted' : `Mute ${channel ? (channel.kind === 4 ? 'this category' : 'this channel') : 'this server'} for`}</text>
          {muted ? (
            <view className="SbMutedRow">
              <Icon name="bellOff" color={p.text2} size={15} />
              <text className="SbMutedText">{muteLabel(cur)}</text>
              <Btn label="Unmute" kind="secondary" onTap={() => send(false, 0, cur.level)} />
            </view>
          ) : (
            <Picks value={null} options={MUTES} onPick={(m) => send(true, m, cur.level)} />
          )}
          <text className="SetHint">Muted places stay quiet and don't show unread messages. You still see when a message names you.</text>
          <text className="LoginLabel">Notify me about</text>
          <view className="SbOptions">
            {levels.map((l) => (
              <view key={l.value} className="SbOption" bindtap={() => send(cur.muted, 0, l.value, true)} accessibility-element accessibility-label={l.label}>
                <view className={`SbRadio ${cur.level === l.value ? 'SbRadio-on' : ''}`}>{cur.level === l.value ? <view className="SbRadioDot" /> : null}</view>
                <view className="CheckCopy">
                  <text className="CheckLabel">{l.label}</text>
                  {l.hint ? <text className="CheckHint SbOptionHint">{l.hint}</text> : null}
                </view>
              </view>
            ))}
          </view>
          {channel ? null : (
            <>
              <Checkbox on={set.suppress_everyone} onChange={(v) => command({ type: 'sb_notify_guild', guild_id: guild.id, suppress_everyone: v })} label="Ignore @everyone and @here" />
              <Checkbox on={set.suppress_roles} onChange={(v) => command({ type: 'sb_notify_guild', guild_id: guild.id, suppress_roles: v })} label="Ignore mentions of my roles" />
              <Checkbox on={set.hide_muted} onChange={(v) => command({ type: 'sb_notify_guild', guild_id: guild.id, hide_muted: v })} label="Hide muted channels in the list" />
            </>
          )}
          <view className="SbLeaveActions SbFormActions">
            {onRead ? <Btn label="Mark as read" kind="secondary" icon="checks" onTap={onRead} /> : null}
            {onRead ? <view className="FootGap" /> : null}
            <Btn label="Done" onTap={onClose} />
          </view>
        </view>
      </scroll-view>
    </SheetFrame>
  );
}

// ---------------------------------------------------------------- your profile

const ACCENTS = [0x327ba5, 0x3498db, 0x1abc9c, 0x2ecc71, 0xf1c40f, 0xe67e22, 0xe74c3c, 0xe91e63, 0x9b59b6, 0x607d8b];

/** Your picture, banner, username, pronouns, bio and colour. */
export function ProfileEditor({ s, exiting, onClose, command, act }: { s: SbState; exiting: boolean; onClose: () => void; command: Send; act: Act }) {
  const p = usePalette();
  const me = s.me!;
  const now = s.profile?.userId === me.id ? s.profile.data : undefined;
  // Kept while the sheet leaves (the profile is let go as it closes).
  const last = useRef(now);
  if (now) last.current = now;
  const d = now ?? last.current;
  // It usually takes a moment: the sheet opens filled in, and says it's loading only when that's slow.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 500);
    return () => clearTimeout(t);
  }, []);
  if (!d && !slow && !s.profile?.error) return null;
  return (
    <SheetFrame title="Edit profile" exiting={exiting} onClose={onClose} tall>
      {d ? (
        <ProfileForm s={s} d={d} me={me} p={p} onClose={onClose} command={command} act={act} />
      ) : (
        <view className="SheetBody SbInviteBody">
          {s.profile?.error ? (
            <text className="LoginError">{s.profile.error}</text>
          ) : (
            <view className="SbTopRow">
              <Spinner size={12} />
              <text className="SbTopText">Loading your profile…</text>
            </view>
          )}
        </view>
      )}
    </SheetFrame>
  );
}

function ProfileForm({ s, d, me, p, onClose, command, act }: { s: SbState; d: NonNullable<NonNullable<SbState['profile']>['data']>; me: SbUser; p: ReturnType<typeof usePalette>; onClose: () => void; command: Send; act: Act }) {
  const start = useRef({ username: me.username, bio: d.bio ?? '', pronouns: d.pronouns ?? '', accent: d.accent_color ?? 0 }).current;
  const form = useRef({ ...start, password: '' });
  const [accent, setAccent] = useState(start.accent);
  const [renaming, setRenaming] = useState(false);
  const [err, setErr] = useState('');
  const save = useAnswer(s, 'sb_profile_edit', onClose);
  const pic = useAnswer(s, 'sb_profile_edit');
  const which = useRef<'form' | 'picture'>('form');
  const picture = async (what: 'avatar' | 'banner') => {
    which.current = 'picture';
    const r = await pickSbPicture({ what });
    if (r.tooBig) act({ t: 'notice', code: 'sb_profile_edit', message: 'That picture is too big (25 MB at most).' });
    if (r.ok) pic.start();
  };
  // Something there already: change it or remove it? Otherwise, straight to choosing one.
  const [choose, setChoose] = useState<'avatar' | 'banner' | null>(null);
  const tapPic = (what: 'avatar' | 'banner') => {
    if (pic.busy) return;
    if (what === 'avatar' ? me.avatar : d.banner) setChoose((c) => (c === what ? null : what));
    else {
      setChoose(null);
      void picture(what);
    }
  };
  const remove = (what: 'avatar' | 'banner') => {
    which.current = 'picture';
    pic.start();
    command(what === 'avatar' ? { type: 'sb_edit_profile', remove_avatar: true } : { type: 'sb_edit_profile', remove_banner: true });
  };
  const go = () => {
    const f = form.current;
    const name = f.username.trim();
    const renamed = name !== start.username;
    if (!name) return setErr('Your username can\'t be empty.');
    if (renamed && !f.password) return setErr('Changing your username needs your password.');
    const c: Command = {
      type: 'sb_edit_profile',
      ...(renamed ? { username: name, password: f.password } : {}),
      ...(f.bio.trim() !== start.bio.trim() ? { bio: f.bio.trim() } : {}),
      ...(f.pronouns.trim() !== start.pronouns ? { pronouns: f.pronouns.trim() } : {}),
      ...(accent !== start.accent ? { accent_color: accent } : {}),
    };
    if (Object.keys(c).length === 1) return onClose();
    setErr('');
    which.current = 'form';
    save.start();
    command(c);
  };
  const shownErr = err || (which.current === 'form' ? save.error : pic.error);
  const avatar = s.images[`u:${me.id}`];
  const banner = s.images[`ub:${me.id}`];
  return (
    <>
      <scroll-view className="SbFormScroll" scroll-orientation="vertical">
        <view className="SheetBody SbLeaveBody SbEdit">
          {/* As on the profile card. Tapping the picture or banner changes it. */}
          <view className="SbEditTop">
            <view
              className="SbEditBanner"
              style={{ backgroundColor: accent ? hex(accent) : p.accent }}
              bindtap={() => tapPic('banner')}
              accessibility-element
              accessibility-label={d.banner ? 'Change or remove your banner' : 'Add a banner'}
            >
              {banner && d.banner ? <image src={banner} mode="aspectFill" className="SbEditBannerImg" /> : null}
              <view className="SbEditBadge SbEditBadge-banner">
                <Icon name="image" color="#ffffff" size={14} />
              </view>
            </view>
            <view className="SbEditAv" bindtap={() => tapPic('avatar')} accessibility-element accessibility-label={me.avatar ? 'Change or remove your picture' : 'Add a picture'}>
              <Avatar id={me.id} label={userName(me)} src={avatar} size={68} />
              <view className="SbEditBadge SbEditBadge-av">{pic.busy ? <Spinner size={12} color="#ffffff" /> : <Icon name="camera" color="#ffffff" size={13} />}</view>
            </view>
          </view>
          {choose ? (
            <view key={choose} className={`SbEditPick ${mo('enter-rise')}`}>
              <Btn label={choose === 'avatar' ? 'Change picture' : 'Change banner'} kind="secondary" icon={choose === 'avatar' ? 'camera' : 'image'} onTap={() => (setChoose(null), void picture(choose))} />
              <view className="SbGap" />
              <Btn label="Remove" kind="danger" icon="trash" onTap={() => (setChoose(null), remove(choose))} />
            </view>
          ) : (
            <text className="SetHint SbEditHint">Tap your picture or banner to change it.</text>
          )}
          <text className="LoginLabel">Username</text>
          <Field
            id="sb-me-name"
            placeholder="Username"
            defaultValue={start.username}
            onInput={(v) => {
              form.current.username = v;
              setRenaming(v.trim() !== start.username);
            }}
            next="sb-me-pro"
          />
          {renaming ? (
            <view className={mo('enter-fade')}>
              <text className="LoginLabel">Password</text>
              <Field id="sb-me-pass" type="password" placeholder="Needed to change your username" onInput={(v) => (form.current.password = v)} />
              <text className="SetHint">Sent to {s.instance} for this change only. Arkta doesn't keep it. You sign in with the new name afterwards.</text>
            </view>
          ) : null}
          <text className="LoginLabel">Pronouns</text>
          <Field id="sb-me-pro" placeholder="Optional" defaultValue={start.pronouns} onInput={(v) => (form.current.pronouns = v)} prev="sb-me-name" />
          <text className="LoginLabel">About me</text>
          <TextBox id="sb-me-bio" placeholder="A few words about you" initial={start.bio} max={1000} rows={4} onInput={(v) => (form.current.bio = v)} />
          <text className="LoginLabel">Profile colour</text>
          <view className="SbHues">
            {ACCENTS.map((c) => (
              <view key={c} className={`SbHue ${accent === c ? 'SbHue-on' : ''}`} bindtap={() => setAccent(c)} accessibility-element accessibility-label={`Colour ${hex(c)}`}>
                <view className="SbHueDot" style={{ backgroundColor: hex(c) }}>{accent === c ? <Icon name="check" color="#ffffff" size={12} stroke={2.6} /> : null}</view>
              </view>
            ))}
          </view>
          <text className="SetHint">Your nickname in a server is changed from your profile there. Everyone on {s.instance} can see this profile.</text>
        </view>
      </scroll-view>
      {/* Always in view, however long the form is. */}
      <view className="SbFormFoot">
        {shownErr ? <text className="LoginError">{shownErr}</text> : null}
        <view className="SbFormFootRow">
          <Btn label="Cancel" kind="secondary" onTap={onClose} />
          <view className="FootGap" />
          <Btn label={save.busy ? 'Saving…' : 'Save'} busy={save.busy} onTap={go} />
        </view>
      </view>
    </>
  );
}

/** Your private note about someone, on their profile card. */
export function NoteBox({ s, userId, command }: { s: SbState; userId: string; command: Send }) {
  const note = s.notes[userId];
  const v = useRef<string | null>(null);
  const saved = useRef(note);
  saved.current = note;
  useEffect(() => {
    if (note === undefined) command({ type: 'sb_get_note', user_id: userId });
  }, [userId]);
  const save = () => {
    if (v.current === null || v.current === (saved.current ?? '')) return;
    command({ type: 'sb_set_note', user_id: userId, note: v.current });
  };
  // Closing the card keeps what was typed.
  useEffect(() => save, []);
  if (note === undefined) return null;
  return (
    <view className="SbProfileSec">
      <text className="SbProfileLabel">NOTE (ONLY YOU SEE THIS)</text>
      <TextBox id={`sb-note-${userId}`} placeholder="Write a note" initial={note} max={256} rows={2} onInput={(t) => (v.current = t)} onBlur={save} />
    </view>
  );
}

const TIMEOUTS = [
  { value: 1, label: '1 minute' },
  { value: 5, label: '5 minutes' },
  { value: 60, label: '1 hour' },
  { value: 1440, label: '1 day' },
  { value: 10080, label: '1 week' },
];

export function TimeoutSheet({ s, guild, user, exiting, onClose, command }: { s: SbState; guild: SbGuild; user: SbUser; exiting: boolean; onClose: () => void; command: Send }) {
  const [mins, setMins] = useState(5);
  const until = s.members[guild.id]?.[user.id]?.timed_out_until;
  const out = !!until && until > Date.now();
  const name = memberName(s, guild.id, user);
  const w = useAnswer(s, 'sb_timeout', onClose);
  const go = (minutes: number) => {
    w.start();
    command({ type: 'sb_timeout', guild_id: guild.id, user_id: user.id, minutes });
  };
  return (
    <SheetFrame title={out ? `${name} is timed out` : `Time out ${name}`} exiting={exiting} onClose={onClose}>
      <view className="SheetBody SbLeaveBody">
        <text className="ExplainText">{out ? `Until ${when(until)}. They can read ${guild.name} but not write or react.` : `They can read ${guild.name} but not write or react until it ends.`}</text>
        {out ? null : <Picks value={mins} options={TIMEOUTS} onPick={setMins} />}
        {w.error ? <text className="LoginError">{w.error}</text> : null}
        <view className="SbLeaveActions">
          <Btn label="Cancel" kind="secondary" onTap={onClose} />
          <view className="FootGap" />
          <Btn label={out ? 'End time-out' : 'Time out'} kind={out ? 'primary' : 'danger'} icon="clock" busy={w.busy} onTap={() => go(out ? 0 : mins)} />
        </view>
      </view>
    </SheetFrame>
  );
}

// ---------------------------------------------------------------- writing

export type Draft = PickedFile & { spoiler: boolean };

/** Files picked for the next message: look at them, hide them, or take them out. */
export function FileTray({ s, files, onChange }: { s: SbState; files: Draft[]; onChange: (f: Draft[]) => void }) {
  const p = usePalette();
  const drop = (id: string) => {
    dropSbFiles([id]);
    onChange(files.filter((f) => f.id !== id));
  };
  return (
    <scroll-view className={`SbTray ${mo('enter-fade')}`} scroll-orientation="horizontal">
      <view className="SbTrayRow">
        {files.map((f) => {
          const pic = s.images[`f:${f.id}`];
          return (
            <view key={f.id} className={`SbTrayItem ${mo('enter-badge')}`}>
              <view className="SbTrayPic">
                {pic ? <image src={pic} mode="aspectFill" className={`SbTrayImg ${f.spoiler ? 'SbTrayImg-hid' : ''}`} /> : <Icon name={f.image ? 'image' : 'clip'} color={p.text2} size={22} />}
                {f.spoiler ? <text className="SbTraySpoiler">SPOILER</text> : null}
              </view>
              <text className="SbTrayName L1" text-maxline="1">
                {f.filename}
              </text>
              <view className="SbTrayFoot">
                <text className="SbTraySize">{sizeLabel(f.size)}</text>
                <view className="FootGap" />
                <IconBtn icon="eyeOff" size={24} title={f.spoiler ? 'Not a spoiler' : 'Mark as spoiler'} active={f.spoiler} onTap={() => onChange(files.map((x) => (x.id === f.id ? { ...x, spoiler: !x.spoiler } : x)))} />
                <IconBtn icon="trash" size={24} title={`Remove ${f.filename}`} onTap={() => drop(f.id)} />
              </view>
            </view>
          );
        })}
      </view>
    </scroll-view>
  );
}

/** GIFs from the instance's own GIF search. Tapping one posts it. */
export function GifPicker({ s, command, act, onPick, onClose }: { s: SbState; command: Send; act: Act; onPick: (url: string) => void; onClose: () => void }) {
  const p = usePalette();
  const typed = useRef('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ask = (q: string) => {
    act({ t: 'gifs', query: q });
    command({ type: 'sb_gifs', query: q });
  };
  useEffect(() => {
    ask('');
    return () => {
      if (timer.current) clearTimeout(timer.current);
      act({ t: 'gifs', query: null });
    };
  }, []);
  const list = s.gifs?.gifs ?? null;
  // Two columns, filled so they stay about equally tall.
  const cols: [NonNullable<typeof list>, NonNullable<typeof list>] = [[], []];
  const tall = [0, 0];
  for (const g of list ?? []) {
    const i = tall[0] <= tall[1] ? 0 : 1;
    cols[i].push(g);
    tall[i] += g.height / g.width;
  }
  return (
    <view className="SbEmojiPicker SbGifs" catchtap={() => {}}>
      <view className="SbGifHead">
        <view className="SbGifField">
          <Field
            id="sb-gif-q"
            icon="search"
            placeholder="Search GIFs"
            autoFocus={!isTouch()}
            onInput={(v) => {
              typed.current = v.trim();
              if (timer.current) clearTimeout(timer.current);
              timer.current = setTimeout(() => ask(typed.current), 450);
            }}
            onConfirm={() => {
              if (timer.current) clearTimeout(timer.current);
              ask(typed.current);
            }}
          />
        </view>
        <IconBtn icon="x" title="Close" size={28} onTap={onClose} />
      </view>
      {s.gifs?.error || !list || !list.length ? (
        <ListNote list={list} error={s.gifs?.error} empty={s.gifs?.query ? `No GIFs for “${s.gifs.query}”.` : 'No GIFs to show.'} />
      ) : (
        <scroll-view className="SbEmojiGrid" scroll-orientation="vertical">
          <view className="SbGifCols">
            {cols.map((c, i) => (
              <view key={i} className="SbGifCol">
                {c.map((g) => (
                  <GifTile key={g.id || g.url} s={s} g={g} command={command} color={p.text3} onTap={() => onPick(g.url)} />
                ))}
              </view>
            ))}
          </view>
        </scroll-view>
      )}
    </view>
  );
}

function GifTile({ s, g, command, color, onTap }: { s: SbState; g: { id: string; title: string; src: string; width: number; height: number }; command: Send; color: string; onTap: () => void }) {
  const k = `m:g:${g.id || g.src}`;
  const data = s.images[k];
  const missing = data === undefined;
  useEffect(() => {
    if (missing) command({ type: 'sb_media', key: k, url: g.src });
  }, [k, missing]);
  // Each column is about 190 px wide.
  const h = Math.max(50, Math.min(240, Math.round((190 * g.height) / g.width)));
  return (
    <view className="SbGif" style={{ height: `${h}px` }} bindtap={onTap} accessibility-element accessibility-label={g.title || 'GIF'}>
      {data ? <image src={data} mode="aspectFill" className="SbMediaImg" /> : data === '' ? <Icon name="alert" color={color} size={14} /> : <Spinner size={12} />}
    </view>
  );
}

const HOURS = [
  { value: 1, label: '1 hour' },
  { value: 4, label: '4 hours' },
  { value: 24, label: '1 day' },
  { value: 72, label: '3 days' },
  { value: 168, label: '1 week' },
];

export function PollSheet({ exiting, onClose, onSend }: { exiting: boolean; onClose: () => void; onSend: (p: { question: string; answers: string[]; hours: number; multi: boolean }) => void }) {
  const q = useRef('');
  const [rows, setRows] = useState([0, 1]);
  const next = useRef(2);
  const text = useRef<Record<number, string>>({});
  const [hours, setHours] = useState(24);
  const [multi, setMulti] = useState(false);
  const [err, setErr] = useState('');
  const go = () => {
    const answers = rows.map((r) => (text.current[r] ?? '').trim()).filter(Boolean);
    if (!q.current.trim()) return setErr('Ask a question.');
    if (answers.length < 2) return setErr('A poll needs at least two answers.');
    if (Array.from(q.current.trim()).length > 300) return setErr('The question can be at most 300 characters.');
    if (answers.some((a) => Array.from(a).length > 55)) return setErr('Answers can be at most 55 characters.');
    onSend({ question: q.current.trim(), answers, hours, multi });
  };
  return (
    <SheetFrame title="Create a poll" exiting={exiting} onClose={onClose} tall>
      <scroll-view className="SbFormScroll" scroll-orientation="vertical">
        <view className="SheetBody SbLeaveBody">
          <text className="LoginLabel SetLabel-first">Question</text>
          <Field id="sb-poll-q" placeholder="What do you want to ask?" autoFocus onInput={(v) => (q.current = v)} next="sb-poll-0" />
          <text className="LoginLabel">Answers</text>
          {rows.map((r, i) => (
            <view key={r} className="SbPollRow">
              <view className="SbPollField">
                <Field id={`sb-poll-${r}`} placeholder={`Answer ${i + 1}`} onInput={(v) => (text.current[r] = v)} prev={i ? `sb-poll-${rows[i - 1]}` : 'sb-poll-q'} next={rows[i + 1] !== undefined ? `sb-poll-${rows[i + 1]}` : undefined} />
              </view>
              {rows.length > 2 ? <IconBtn icon="x" title="Remove this answer" size={28} onTap={() => setRows(rows.filter((x) => x !== r))} /> : null}
            </view>
          ))}
          {rows.length < 10 ? (
            <view className="Inline">
              <Btn label="Add an answer" kind="plain" icon="plus" onTap={() => setRows([...rows, next.current++])} />
            </view>
          ) : null}
          <text className="LoginLabel">Open for</text>
          <Picks value={hours} options={HOURS} onPick={setHours} />
          <Checkbox on={multi} onChange={setMulti} label="People can pick more than one answer" />
          {err ? <text className="LoginError">{err}</text> : null}
          <view className="SbLeaveActions SbFormActions">
            <Btn label="Cancel" kind="secondary" onTap={onClose} />
            <view className="FootGap" />
            <Btn label="Post poll" icon="poll" onTap={go} />
          </view>
        </view>
      </scroll-view>
    </SheetFrame>
  );
}

/** Who reacted with what. `emojiOf` draws an emoji (custom ones as pictures). */
export function ReactorsSheet({ s, m, guildId, exiting, onClose, onShow, onProfile, emojiOf }: { s: SbState; m: SbMsg | undefined; guildId?: string; exiting: boolean; onClose: () => void; onShow: (emoji: string) => void; onProfile: (id: string) => void; emojiOf: (name: string, id?: string | null) => any }) {
  const r = s.reactors;
  const list = m?.reactions ?? [];
  const wire = (x: { emoji: string; emoji_id?: string | null }) => (x.emoji_id ? `${x.emoji}:${x.emoji_id}` : x.emoji);
  return (
    <SheetFrame title="Reactions" exiting={exiting} onClose={onClose}>
      <view className="SheetBody SbReactorsBody">
        <scroll-view className="SbReactorTabs" scroll-orientation="horizontal">
          <view className="SbReactorTabRow">
            {list.map((x) => (
              <view key={wire(x)} className={`SbReact ${r?.emoji === wire(x) ? 'SbReact-me' : ''}`} bindtap={() => onShow(wire(x))}>
                {emojiOf(x.emoji, x.emoji_id)}
                <text className={`SbReactCount ${r?.emoji === wire(x) ? 'SbReactCount-me' : ''}`}>{x.count}</text>
              </view>
            ))}
          </view>
        </scroll-view>
        <ListNote list={r?.users} error={r?.error} empty="No one has this reaction any more." />
        {r?.users?.length ? (
          <scroll-view className="SbReactorList" scroll-orientation="vertical">
            {r.users.map((u) => (
              <view key={u.id} className="SbMention SbReactor" bindtap={() => onProfile(u.id)}>
                <Avatar id={u.id} label={userName(u)} src={s.images[`u:${u.id}`]} size={24} />
                <text className="SbMentionName L1" text-maxline="1">
                  {memberName(s, guildId, u)}
                </text>
                <text className="SbMentionUser L1" text-maxline="1">
                  @{u.username}
                </text>
              </view>
            ))}
            {r.users.length >= 100 ? <text className="SbPinsEmpty">The first 100 people are shown.</text> : null}
          </scroll-view>
        ) : null}
      </view>
    </SheetFrame>
  );
}

// ---------------------------------------------------------------- devices

export function DevicesSheet({ s, exiting, onClose, command, act }: { s: SbState; exiting: boolean; onClose: () => void; command: Send; act: Act }) {
  const p = usePalette();
  const [ask, setAsk] = useState<string | null>(null);
  useEffect(() => {
    act({ t: 'loadList', what: 'sessions' });
    command({ type: 'sb_sessions' });
  }, []);
  const l = s.sessions;
  const list = l?.list ?? [];
  const mine = list.filter((d) => d.current);
  const others = list.filter((d) => !d.current);
  const row = (d: SbSession, i: number) => (
    <view key={d.id} className={`SbDevice ${i ? 'SbDevice-sep' : ''}`}>
      <view className={`SbDeviceIcon ${d.current ? 'SbDeviceIcon-me' : ''}`}>
        <Icon name={/android|ios|phone/i.test(`${d.os} ${d.client}`) ? 'phone' : 'monitor'} color={d.current ? p.accent : p.text2} size={18} />
      </view>
      <view className="SbDeviceInfo">
        <text className="SbDeviceName L1" text-maxline="1">
          {[d.client, osName(d.os)].filter(Boolean).join(' on ')}
        </text>
        <text className="SbDeviceSub L1" text-maxline="1">
          {d.current ? 'Active now' : d.last_used ? `Active ${ago(d.last_used)}` : 'Not used recently'}
        </text>
        {d.location ? (
          <text className="SbDeviceSub L1" text-maxline="1">
            {d.location}
          </text>
        ) : null}
      </view>
      {d.current ? null : ask === d.id ? (
        <Btn label="Confirm" kind="danger" onTap={() => (setAsk(null), command({ type: 'sb_end_session', id: d.id }))} />
      ) : (
        <Btn label="Sign out" kind="secondary" onTap={() => setAsk(d.id)} />
      )}
    </view>
  );
  return (
    <SheetFrame title="Signed-in devices" exiting={exiting} onClose={onClose} tall>
      <scroll-view className="SbFormScroll" scroll-orientation="vertical">
        <view className="SheetBody SbLeaveBody">
          <text className="ExplainText">Where your account is signed in to {s.instance}. Don't recognise one? Sign it out, then change your password.</text>
          <ListNote list={l?.list} error={l?.error} empty="No devices listed." />
          {mine.length ? <text className="SbDeviceHead">THIS DEVICE</text> : null}
          {mine.length ? <view className="SbDeviceCard">{mine.map(row)}</view> : null}
          {others.length ? <text className="SbDeviceHead">OTHER DEVICES</text> : null}
          {others.length ? <view className="SbDeviceCard">{others.map(row)}</view> : null}
          {others.length > 1 && mine.length ? (
            <view className="SbDeviceAll">
              {ask === 'all' ? (
                <>
                  <Btn label="Cancel" kind="secondary" onTap={() => setAsk(null)} />
                  <view className="SbGap" />
                  <Btn label={`Sign out ${others.length} devices`} kind="danger" onTap={() => (setAsk(null), others.forEach((d) => command({ type: 'sb_end_session', id: d.id })))} />
                </>
              ) : (
                <Btn label="Sign out all other devices" kind="danger" onTap={() => setAsk('all')} />
              )}
            </view>
          ) : null}
        </view>
      </scroll-view>
    </SheetFrame>
  );
}

/** "5 minutes ago", "yesterday", or the date once it's more than a month. */
export function ago(t: number, now = Date.now()): string {
  const m = Math.floor((now - t) / 60000);
  const n = (x: number, unit: string) => `${x} ${unit}${x === 1 ? '' : 's'} ago`;
  if (m < 2) return 'just now';
  if (m < 60) return n(m, 'minute');
  if (m < 24 * 60) return n(Math.floor(m / 60), 'hour');
  const d = Math.floor(m / 1440);
  return d === 1 ? 'yesterday' : d <= 30 ? n(d, 'day') : `on ${when(t)}`;
}

// ---------------------------------------------------------------- server settings tabs

/** Change a server's icon and banner (Manage Server). */
export function GuildPictures({ s, guild, act }: { s: SbState; guild: SbGuild; act: Act }) {
  const w = useAnswer(s, 'sb_guild');
  const pick = async (what: 'guild_icon' | 'guild_banner') => {
    const r = await pickSbPicture({ what, guild_id: guild.id });
    if (r.tooBig) act({ t: 'notice', code: 'sb_guild', message: 'That picture is too big (25 MB at most).' });
    if (r.ok) w.start();
  };
  return (
    <view className="SbGuildPics">
      <Btn label="Change icon" kind="secondary" icon="camera" busy={w.busy} onTap={() => pick('guild_icon')} />
      <view className="SbGap" />
      <Btn label="Change banner" kind="secondary" icon="image" busy={w.busy} onTap={() => pick('guild_banner')} />
    </view>
  );
}

export function EmojiTab({ s, guild, command, act, emojiOf }: { s: SbState; guild: SbGuild; command: Send; act: Act; emojiOf: (name: string, id: string) => any }) {
  const p = usePalette();
  const w = useAnswer(s, 'sb_emoji');
  const [editing, setEditing] = useState<string | null>(null);
  const [ask, setAsk] = useState<string | null>(null);
  const name = useRef('');
  const list = guild.emojis ?? [];
  const add = async () => {
    const r = await pickSbPicture({ what: 'emoji', guild_id: guild.id });
    if (r.tooBig) act({ t: 'notice', code: 'sb_emoji', message: 'That picture is too big (25 MB at most).' });
    if (r.ok) w.start();
  };
  const rename = (id: string, old: string) => {
    const n = name.current.trim().replace(/^:|:$/g, '');
    if (n === old) return setEditing(null);
    if (!/^[A-Za-z0-9_]{2,32}$/.test(n)) return act({ t: 'notice', code: 'sb_emoji', message: "An emoji's name needs 2 to 32 letters, digits or underscores." });
    setEditing(null);
    w.start();
    command({ type: 'sb_rename_emoji', guild_id: guild.id, emoji_id: id, name: n });
  };
  return (
    <scroll-view className={`SbRolesList ${mo('enter-fade')}`} scroll-orientation="vertical">
      <view className="SbRolesBar">
        <text className="SetHint SbRolesHint">Named after its file; tap the pencil to rename.</text>
        <Btn label={w.busy ? 'Working…' : 'Add emoji'} kind="secondary" icon="plus" busy={w.busy} onTap={add} />
      </view>
      {list.map((e) => (
        <view key={e.id} className="SbRoleRow SbEmojiRow">
          {emojiOf(e.name, e.id)}
          {editing === e.id ? (
            <view className="SbEmojiEdit">
              <Field id={`sb-emo-${e.id}`} placeholder="Name" defaultValue={e.name} autoFocus onInput={(v) => (name.current = v)} onConfirm={() => rename(e.id, e.name)} />
            </view>
          ) : (
            <text className="SbRoleRowName L1" text-maxline="1">
              :{e.name}:
            </text>
          )}
          {editing === e.id ? (
            <IconBtn icon="check" title="Save the name" onTap={() => rename(e.id, e.name)} />
          ) : ask === e.id ? (
            <Btn label="Delete" kind="danger" onTap={() => (setAsk(null), w.start(), command({ type: 'sb_delete_emoji', guild_id: guild.id, emoji_id: e.id }))} />
          ) : (
            <>
              <IconBtn icon="pencil" title={`Rename ${e.name}`} onTap={() => ((name.current = e.name), setAsk(null), setEditing(e.id))} />
              <IconBtn icon="trash" title={`Delete ${e.name}`} color={p.danger} onTap={() => setAsk(e.id)} />
            </>
          )}
        </view>
      ))}
      {list.length ? null : <text className="SectionEmpty">No custom emoji yet.</text>}
      <view className="ListPad" />
    </scroll-view>
  );
}

export function InvitesTab({ s, guild, command, act }: { s: SbState; guild: SbGuild; command: Send; act: Act }) {
  const [copied, setCopied] = useState('');
  useEffect(() => {
    act({ t: 'loadList', what: 'invites', guild: guild.id });
    command({ type: 'sb_invites', guild_id: guild.id });
  }, [guild.id]);
  const l = s.invites[guild.id];
  return (
    <scroll-view className={`SbRolesList ${mo('enter-fade')}`} scroll-orientation="vertical">
      <ListNote list={l?.list} error={l?.error} empty="No invites. Make one from the server menu." />
      {(l?.list ?? []).map((i) => (
        <view key={i.code} className="SbDevice SbDevice-line">
          <view className="SbDeviceInfo SbDeviceInfo-first">
            <text className="SbDeviceName L1" text-maxline="1">
              {i.code}
            </text>
            <text className="SbDeviceSub" text-maxline="2">
              {[i.channel_id ? `#${guild.channels?.find((c) => c.id === i.channel_id)?.name ?? 'channel'}` : '', i.inviter ? `by ${memberName(s, guild.id, i.inviter)}` : '', i.expires ? `expires ${when(i.expires)}` : 'never expires'].filter(Boolean).join(' · ')}
            </text>
          </view>
          <IconBtn icon={copied === i.code ? 'check' : 'copy'} title="Copy the code" onTap={() => copyText(i.code).then((ok) => ok && setCopied(i.code))} />
          <Btn label="Revoke" kind="danger" onTap={() => command({ type: 'sb_delete_invite', guild_id: guild.id, code: i.code })} />
        </view>
      ))}
      <view className="ListPad" />
    </scroll-view>
  );
}

export function BansTab({ s, guild, command, act }: { s: SbState; guild: SbGuild; command: Send; act: Act }) {
  useEffect(() => {
    act({ t: 'loadList', what: 'bans', guild: guild.id });
    command({ type: 'sb_bans', guild_id: guild.id });
  }, [guild.id]);
  const l = s.bans[guild.id];
  return (
    <scroll-view className={`SbRolesList ${mo('enter-fade')}`} scroll-orientation="vertical">
      <ListNote list={l?.list} error={l?.error} empty="No one is banned here." />
      {(l?.list ?? []).map((b) => (
        <view key={b.user.id} className="SbDevice SbDevice-line">
          <Avatar id={b.user.id} label={userName(b.user)} src={s.images[`u:${b.user.id}`]} size={26} />
          <view className="SbDeviceInfo">
            <text className="SbDeviceName L1" text-maxline="1">
              {userTag(b.user)}
            </text>
            <text className="SbDeviceSub" text-maxline="2">
              {b.reason || 'No reason given'}
            </text>
          </view>
          <Btn label="Unban" kind="secondary" onTap={() => command({ type: 'sb_unban', guild_id: guild.id, user_id: b.user.id })} />
        </view>
      ))}
      <view className="ListPad" />
    </scroll-view>
  );
}

// ---------------------------------------------------------------- invites and slow mode

const AGES = [
  { value: 1800, label: '30 minutes' },
  { value: 3600, label: '1 hour' },
  { value: 86400, label: '1 day' },
  { value: 604800, label: '1 week' },
  { value: 0, label: 'Never' },
];
const USES = [
  { value: 0, label: 'No limit' },
  { value: 1, label: 'Once' },
  { value: 5, label: '5' },
  { value: 25, label: '25' },
  { value: 100, label: '100' },
];

/** How long an invite lasts and how often it works; asking for a different one makes a new invite. */
export function InviteOptions({ onNew }: { onNew: (age: number, uses: number) => void }) {
  const [age, setAge] = useState(86400);
  const [uses, setUses] = useState(0);
  const pick = (a: number, u: number) => {
    setAge(a);
    setUses(u);
    onNew(a, u);
  };
  return (
    <>
      <text className="LoginLabel">Expires after</text>
      <Picks value={age} options={AGES} onPick={(a) => pick(a, uses)} />
      <text className="LoginLabel">Can be used</text>
      <Picks value={uses} options={USES} onPick={(u) => pick(age, u)} />
      <text className="SetHint">Each choice makes a new code. Codes you already shared keep working until they expire.</text>
    </>
  );
}

const SLOW = [0, 5, 10, 30, 60, 300, 900, 3600, 21600];
export const slowLabel = (n: number) => (n === 0 ? 'Off' : n < 60 ? `${n} s` : n < 3600 ? `${Math.round(n / 60)} min` : `${Math.round(n / 3600)} h`);

export function SlowPicker({ value, onPick }: { value: number; onPick: (n: number) => void }) {
  const all = SLOW.includes(value) ? SLOW : [...SLOW, value].sort((a, b) => a - b);
  return <Picks value={value} options={all.map((n) => ({ value: n, label: slowLabel(n) }))} onPick={onPick} />;
}

