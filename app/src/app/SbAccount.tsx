// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Settings › Account, the Spacebar half: how you sign in, two-factor authentication, security
// keys, the accounts on this device, and closing an account. A password typed here goes to the
// backend for that one change and isn't kept.

import { useEffect, useRef, useState } from '@lynx-js/react';
import { Avatar, Btn, DEVICE, Field, Icon, IconBtn, Spinner, VAULT, VAULT_SHORT, mo, usePalette } from './ui';
import type { IconName } from './icons';
import { sideOf } from './accounts';
import { useAnswer } from './SbExtras';
import { copyText, type Command, type SavedSbAccount } from './xmpp';
import { userName, userTag, type SbAction, type SbState } from './sbmodel';

export interface SbAccountProps {
  s: SbState;
  command: (c: Command) => void;
  act: (a: SbAction) => void;
  saved: SavedSbAccount | null;
  onForget: () => void;
  onSignOut: () => void;
  /** Use another account that is signed in on this device. */
  onUse: (a: Omit<SavedSbAccount, 'others'>) => void;
  /** Take another account off this device. */
  onRemove: (a: Omit<SavedSbAccount, 'others'>) => void;
  onAdd: () => void;
}

type Open = 'username' | 'tag' | 'email' | 'password' | 'mfa' | 'codes' | 'disable' | 'delete' | null;

/** "mara@example.org" → "m•••@example.org": the page may be on a shared screen. */
export function maskEmail(e: string): string {
  const at = e.lastIndexOf('@');
  return at < 1 ? '•••' : `${e.slice(0, 1)}•••${e.slice(at)}`;
}
export const maskPhone = (n: string) => `•••${n.slice(-2)}`;
/** Where an account is, and enough of its login to tell two with the same name apart. */
export const accountPlace = (a: { instance: string; login: string }) => `${a.instance} · ${a.login.includes('@') ? maskEmail(a.login) : a.login}`;
/** Groups of four are easier to copy by hand. */
export const grouped = (secret: string) => secret.match(/.{1,4}/g)?.join(' ') ?? secret;

function Row({ icon, label, value, warn, action, danger, onTap, children }: { icon: IconName; label: string; value?: string; warn?: boolean; action?: string; danger?: boolean; onTap?: () => void; children?: any }) {
  const p = usePalette();
  return (
    <view className="AccRow">
      <view className="AccRowTop" bindtap={onTap}>
        <Icon name={icon} color={danger ? p.danger : p.text2} size={16} />
        <view className="AccCopy">
          <text className={`AccLabel ${danger ? 'AccLabel-danger' : ''}`}>{label}</text>
          {value ? <text className={`AccValue ${warn ? 'AccValue-warn' : ''}`}>{value}</text> : null}
        </view>
        {action ? <text className={`AccAction ${danger ? 'AccAction-danger' : ''}`}>{action}</text> : null}
      </view>
      {children ? <view className={`AccForm ${mo('enter-rise')}`}>{children}</view> : null}
    </view>
  );
}

type FieldDef = { id: string; label: string; placeholder: string; type?: 'text' | 'password' | 'email'; initial?: string };

/** Some fields and a button; shows why the instance refused. */
function Form({ s, op, fields, action, hint, danger, send, onDone }: { s: SbState; op: string; fields: FieldDef[]; action: string; hint?: string; danger?: boolean; /** The command, or what is wrong with the form. */ send: (v: Record<string, string>) => string | (() => void); onDone?: () => void }) {
  const v = useRef<Record<string, string>>(Object.fromEntries(fields.map((f) => [f.id, f.initial ?? '']))).current;
  const [err, setErr] = useState('');
  const w = useAnswer(s, op, onDone);
  const go = () => {
    if (w.busy) return;
    const r = send(v);
    if (typeof r === 'string') return setErr(r);
    setErr('');
    w.start();
    r();
  };
  const id = (i: number) => `acc-${fields[(i + fields.length) % fields.length].id}`;
  return (
    <view className="Col">
      {fields.map((f, i) => (
        <view key={f.id} className="Col">
          <text className="LoginLabel">{f.label}</text>
          <Field id={id(i)} type={f.type} placeholder={f.placeholder} defaultValue={f.initial} onInput={(x) => (v[f.id] = x)} onConfirm={go} next={id(i + 1)} prev={id(i - 1)} />
        </view>
      ))}
      {hint ? <text className="SetHint">{hint}</text> : null}
      {err || w.error ? <text className="LoginError">{err || w.error}</text> : null}
      <view className="SetRow">
        <Btn label={action} kind={danger ? 'danger' : 'primary'} busy={w.busy} onTap={go} />
      </view>
    </view>
  );
}

const PASS: FieldDef = { id: 'pw', label: 'Current password', placeholder: 'Password', type: 'password' };

function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return <Btn label={done ? 'Copied' : label} kind="secondary" icon={done ? 'check' : 'copy'} onTap={() => void copyText(text).then(setDone)} />;
}

export function SbAccountPage({ s, command, act, saved, onForget, onSignOut, onUse, onRemove, onAdd }: SbAccountProps) {
  const p = usePalette();
  const [open, setOpen] = useState<Open>(null);
  const [shown, setShown] = useState(false);
  const online = s.conn === 'online';
  useEffect(() => {
    if (online) command({ type: 'sb_account' });
  }, [online]);
  useEffect(() => () => act({ t: 'accountDone' }), []);
  const a = s.account?.data;
  const pick = (o: Open) => () => {
    act({ t: 'mfaDone' });
    const next = open === o ? null : o;
    if (next === 'mfa' && a && !a.mfa) command({ type: 'sb_mfa_setup' });
    setOpen(next);
  };
  const close = () => setOpen(null);
  const edit = (c: Omit<Extract<Command, { type: 'sb_edit_account' }>, 'type'>) => () => command({ type: 'sb_edit_account', ...c });
  const word = (o: Open, w: string) => (open === o ? 'Cancel' : w);
  const remember = !!saved?.remember;
  return (
    <>
      <view className="SetAccount">
        <Avatar id={s.me?.id ?? '?'} label={userName(s.me)} src={s.me ? s.images[`u:${s.me.id}`] : null} size={56} />
        <view className="SetAccountInfo">
          <text className="SetAccountName">{userName(s.me)}</text>
          <text className="SetAccountJid">{s.me ? `${userTag(s.me)} on ${s.instance}` : s.instance}</text>
          <text className="SetAccountState">{online ? 'online' : s.conn}</text>
        </view>
      </view>

      {!a ? (
        <view className="AccWait">
          {s.account?.error ? null : <Spinner size={12} />}
          <text className={s.account?.error ? 'LoginError' : 'AccWaitText'}>{s.account?.error ?? (online ? 'Loading your account…' : 'Your account shows once Arkta is connected.')}</text>
        </view>
      ) : (
        <>
          <text className="SetLabel">Sign-in</text>
          <view className="AccCard">
            <Row icon="user" label="Username" value={a.username} action={word('username', 'Change')} onTap={pick('username')}>
              {open === 'username' ? (
                <Form
                  s={s}
                  op="sb_profile_edit"
                  fields={[{ id: 'name', label: 'New username', placeholder: 'Username', initial: a.username }, PASS]}
                  action="Change username"
                  send={(v) => {
                    const name = v.name.trim();
                    if (!name || name === a.username) return 'Type a new username.';
                    return v.pw ? () => command({ type: 'sb_edit_profile', username: name, password: v.pw }) : 'Type your current password.';
                  }}
                  onDone={() => (close(), command({ type: 'sb_account' }))}
                />
              ) : null}
            </Row>
            {a.discriminator ? (
              <Row icon="hash" label="Tag" value={`#${a.discriminator}`} action={word('tag', 'Change')} onTap={pick('tag')}>
                {open === 'tag' ? (
                  <Form
                    s={s}
                    op="sb_account"
                    fields={[{ id: 'tag', label: 'New tag', placeholder: 'Four digits', initial: a.discriminator }, PASS]}
                    action="Change tag"
                    hint="Four digits, from 0001 to 9999. Someone with your username may already have the one you want."
                    send={(v) => (/^\d{4}$/.test(v.tag.trim()) && v.tag.trim() !== '0000' ? edit({ discriminator: v.tag.trim(), password: v.pw }) : 'A tag is four digits, from 0001 to 9999.')}
                    onDone={close}
                  />
                ) : null}
              </Row>
            ) : null}
            <Row icon="mail" label="Email" value={a.email ? `${shown ? a.email : maskEmail(a.email)}${a.verified ? '' : ' (not verified)'}` : 'None'} action={word('email', a.email ? 'Change' : 'Add')} onTap={pick('email')}>
              {open === 'email' ? (
                <Form
                  s={s}
                  op="sb_account"
                  fields={[{ id: 'mail', label: 'New email', placeholder: 'you@example.org', type: 'email' }, PASS]}
                  action="Save email"
                  hint="You sign in with this address from then on."
                  send={(v) => (v.mail.trim() ? edit({ email: v.mail.trim(), password: v.pw }) : 'Type an email address.')}
                  onDone={close}
                />
              ) : null}
            </Row>
            {a.phone ? <Row icon="phone" label="Phone" value={shown ? a.phone : maskPhone(a.phone)} /> : null}
            {a.email || a.phone ? <Row icon="eyeOff" label={shown ? 'Hide email and phone' : 'Show email and phone'} onTap={() => setShown((v) => !v)} /> : null}
            <Row icon="lock" label="Password" action={word('password', 'Change')} onTap={pick('password')}>
              {open === 'password' ? (
                <Form
                  s={s}
                  op="sb_account"
                  fields={[PASS, { id: 'new', label: 'New password', placeholder: 'At least 8 characters', type: 'password' }, { id: 'again', label: 'New password again', placeholder: 'The same once more', type: 'password' }]}
                  action="Change password"
                  hint="Your other devices are signed out. This one stays signed in."
                  send={(v) => (v.new.length < 8 ? 'A new password needs at least 8 characters.' : v.new !== v.again ? "The two new passwords aren't the same." : edit({ new_password: v.new, password: v.pw }))}
                  onDone={close}
                />
              ) : null}
            </Row>
          </view>

          <text className="SetLabel">Two-factor authentication</text>
          <view className="AccCard">
            <Row icon="shield" label="Authenticator app" value={a.mfa ? 'On: signing in also needs a code' : 'Off'} action={s.backupCodes ? undefined : word('mfa', a.mfa ? 'Turn off' : 'Turn on')} onTap={s.backupCodes ? undefined : pick('mfa')}>
              {open === 'mfa' && !s.backupCodes ? (
                a.mfa ? (
                  <Form
                    s={s}
                    op="sb_account"
                    danger
                    fields={[{ id: 'code', label: 'Code', placeholder: 'From your authenticator, or a backup code' }]}
                    action="Turn off"
                    hint="After this, your password alone is enough to sign in."
                    send={(v) => (v.code.trim() ? () => command({ type: 'sb_mfa_disable', code: v.code }) : 'Type a code.')}
                    onDone={close}
                  />
                ) : s.mfaSetup ? (
                  <view className="Col">
                    <text className="AccStep">Scan this with an authenticator app on another device, or copy the key into one on this device. Then type the code it shows.</text>
                    {s.mfaSetup.qr ? (
                      <view className="AccQr">
                        <image src={s.mfaSetup.qr} className="AccQrImg" />
                      </view>
                    ) : null}
                    <text className="AccSecret">{grouped(s.mfaSetup.secret)}</text>
                    <view className="SetRow">
                      <Copy text={s.mfaSetup.secret} label="Copy the key" />
                    </view>
                    <Form
                      s={s}
                      op="sb_account"
                      fields={[{ id: 'code', label: 'Code', placeholder: '123 456' }, PASS]}
                      action="Turn on"
                      send={(v) => (!v.code.trim() ? 'Type the code from your authenticator.' : !v.pw ? 'Type your current password.' : () => command({ type: 'sb_mfa_enable', password: v.pw, secret: s.mfaSetup!.secret, code: v.code }))}
                    />
                  </view>
                ) : (
                  <Spinner size={14} />
                )
              ) : null}
            </Row>
            {a.mfa && !s.backupCodes ? (
              <Row icon="key" label="Backup codes" value="For when you don't have your authenticator" action={word('codes', 'Show')} onTap={pick('codes')}>
                {open === 'codes' ? <Codes s={s} command={command} /> : null}
              </Row>
            ) : null}
            {s.backupCodes ? (
              <Row icon="key" label="Your backup codes" value="Each works once, in place of a code from your authenticator">
                <view className="AccCodes">
                  {s.backupCodes.map((c) => (
                    <text key={c} className="AccCode">
                      {c}
                    </text>
                  ))}
                </view>
                <text className="SetHint">Keep them somewhere safe that isn't this device. Without them or your authenticator you can't sign in.</text>
                <view className="Inline">
                  <Copy text={s.backupCodes.join('\n')} label="Copy" />
                  <view className="FootGap" />
                  <Btn label="Done" onTap={() => (act({ t: 'mfaDone' }), close())} />
                </view>
              </Row>
            ) : null}
          </view>

          <text className="SetLabel">Security keys</text>
          {a.keys.length ? (
            <view className="AccCard">
              {a.keys.map((k) => (
                <KeyRow key={k.id} name={k.name} onRemove={() => command({ type: 'sb_remove_key', id: k.id })} />
              ))}
            </view>
          ) : null}
          <text className="SetHint">{a.keys.length ? '' : 'You have none. '}Arkta can list and remove security keys. Adding one needs a web browser, on {s.instance}'s own site.</text>
        </>
      )}

      <text className="SetLabel">Accounts on {DEVICE}</text>
      <view className="AccCard">
        <view className="AccRow">
          <view className="AccRowTop">
            <Icon name="check" color={p.ok} size={16} />
            <view className="AccCopy">
              <text className="AccLabel">{userName(s.me)}</text>
              <text className="AccValue">{saved ? accountPlace(saved) : s.instance}</text>
            </view>
            <text className="AccAction AccAction-now">In use</text>
          </view>
        </view>
        {(saved?.others ?? []).filter((o) => sideOf(o.instance) === sideOf(s.instance)).map((o) => (
          <OtherRow key={`${o.instance} ${o.login}`} a={o} at={accountPlace(o)} onUse={() => onUse(o)} onRemove={() => onRemove(o)} />
        ))}
        <Row icon="plus" label="Add an account" onTap={onAdd} />
      </view>
      <text className="SetHint">
        {remember
          ? `Signed-in accounts keep a sign-in token in your ${VAULT}, never a password. One account is connected at a time.`
          : `This account isn't remembered, so Arkta can't switch back to it without your password.`}
      </text>
      <view className="SetActions AccActions">
        {remember ? <Btn label="Forget saved sign-in" kind="secondary" onTap={onForget} /> : null}
        {remember ? <view className="FootGap" /> : null}
        <Btn label="Sign out" kind="danger" icon="logout" onTap={onSignOut} />
      </view>
      <text className="SetHint">Signing out ends the session on the instance and removes its token from the {VAULT_SHORT} and everything kept of it on {DEVICE}.</text>

      {a ? (
        <>
          <text className="SetLabel">Close your account</text>
          <view className="AccCard">
            <Row icon="ban" label="Disable account" danger action={word('disable', 'Disable')} onTap={pick('disable')}>
              {open === 'disable' ? <CloseForm s={s} name={a.username} command={command} /> : null}
            </Row>
            <Row icon="trash" label="Delete account" danger action={word('delete', 'Delete')} onTap={pick('delete')}>
              {open === 'delete' ? <CloseForm s={s} name={a.username} command={command} del /> : null}
            </Row>
          </view>
        </>
      ) : null}
    </>
  );
}

function CloseForm({ s, name, command, del }: { s: SbState; name: string; command: (c: Command) => void; del?: boolean }) {
  return (
    <Form
      s={s}
      op="sb_account"
      danger
      fields={[{ id: 'name', label: `Type ${name} to confirm`, placeholder: name }, PASS]}
      action={del ? 'Delete my account' : 'Disable my account'}
      hint={
        del
          ? `Asks ${s.instance} to delete your account. Arkta can't undo it. You can't do this while you own a server: delete it or hand it over first.`
          : `Signs you out everywhere and nobody can sign in to it. Arkta can't turn it back on.`
      }
      send={(v) => (v.name.trim() !== name ? 'Type your username exactly to confirm.' : !v.pw ? 'Type your current password.' : () => command({ type: 'sb_close_account', password: v.pw, delete: !!del, confirm: v.name.trim() }))}
    />
  );
}

function Codes({ s, command }: { s: SbState; command: (c: Command) => void }) {
  const [fresh, setFresh] = useState(false);
  return (
    <view className="Col">
      <view className="SbPickRow">
        {[false, true].map((x) => (
          <view key={String(x)} className={`SbPick ${fresh === x ? 'SbPick-on' : ''}`} bindtap={() => setFresh(x)}>
            <text className={`SbPickText ${fresh === x ? 'SbPickText-on' : ''}`}>{x ? 'Make new codes' : 'Show unused codes'}</text>
          </view>
        ))}
      </view>
      {fresh ? <text className="SetHint">Your old codes stop working.</text> : null}
      <Form s={s} op="sb_account" fields={[PASS]} action={fresh ? 'Make new codes' : 'Show codes'} send={(v) => (v.pw ? () => command({ type: 'sb_backup_codes', password: v.pw, regenerate: fresh }) : 'Type your current password.')} />
    </view>
  );
}

function KeyRow({ name, onRemove }: { name: string; onRemove: () => void }) {
  const [sure, setSure] = useState(false);
  return (
    <Row icon="key" label={name || 'Security key'} action={sure ? 'Cancel' : 'Remove'} onTap={() => setSure((v) => !v)}>
      {sure ? (
        <view className="Col">
          <text className="SetHint">You can't sign in with this key any more.</text>
          <view className="SetRow">
            <Btn label="Remove key" kind="danger" onTap={() => (setSure(false), onRemove())} />
          </view>
        </view>
      ) : null}
    </Row>
  );
}

function OtherRow({ a, at, onUse, onRemove }: { a: Omit<SavedSbAccount, 'others'>; at: string; onUse: () => void; onRemove: () => void }) {
  const p = usePalette();
  const [sure, setSure] = useState(false);
  return (
    <view className="AccRow">
      <view className="AccRowTop" bindtap={onUse} accessibility-element accessibility-label={`Switch to ${a.name ?? a.login}, ${at}`}>
        <Icon name="user" color={p.text2} size={16} />
        <view className="AccCopy">
          <text className="AccLabel">{a.name ?? a.login}</text>
          <text className="AccValue">{at}</text>
        </view>
        <view className="AccSwitch">
          <text className="AccAction">Switch</text>
          <view catchtap={() => {}}>
            <IconBtn icon={sure ? 'x' : 'trash'} title={sure ? 'Cancel' : `Remove from ${DEVICE}`} onTap={() => setSure((v) => !v)} />
          </view>
        </view>
      </view>
      {sure ? (
        <view className={`AccForm ${mo('enter-rise')}`}>
          <text className="SetHint">Removes its saved sign-in from {DEVICE}. You need its password to add it again.</text>
          <view className="SetRow">
            <Btn label="Remove" kind="danger" onTap={onRemove} />
          </view>
        </view>
      ) : null}
    </view>
  );
}
