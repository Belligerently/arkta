// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { useEffect, useMemo, useRef, useState } from '@lynx-js/react';
import { loginArt } from './art';
import { MARK_SVG } from './brand';
import { Btn, Checkbox, Field, IconBtn, Tabs, mo, usePalette, DragBar, isCompact, VAULT, VAULT_SHORT, IS_MOBILE } from './ui';
import type { IconName } from './icons';
import type { ConnState, Platform, SavedAccount, SavedSbAccount } from './xmpp';
import { SIDE_NAME } from './accounts';
import { SbLoginForm, type SbCreds } from './Spacebar';

/** Everything the Spacebar and Harmony parts of the page need. */
export interface SbLoginProps {
  busy: boolean;
  error: string;
  steps: string[];
  mfa: boolean;
  /** The account of the side showing that was used last. */
  saved: Omit<SavedSbAccount, 'others'> | null;
  /** Accounts of that side that can sign in without a password. */
  accounts: Omit<SavedSbAccount, 'others'>[];
  onUse: (a: Omit<SavedSbAccount, 'others'>) => void;
  /** Sides with an account that is signed in, or can be without a password. */
  ready: Platform[];
  onSubmit: (c: SbCreds) => void;
  onMfa: (code: string) => void;
  onCancelMfa: () => void;
  onError: (m: string) => void;
}

export interface Creds {
  jid: string;
  /** Empty when signing in with the password saved in the Keychain. */
  password: string;
  server?: string;
  /** Save the password in the Keychain once the server accepts it. */
  remember: boolean;
  /** Use the password saved in the Keychain (the backend reads it). */
  useSaved?: boolean;
}

type Line = { at: string; text: string; tone?: 'err' | 'dim' };

const clock = () => {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
};

/**
 * Sign-in. A plain form on the left; on wide windows, the session log on the
 * right shows what actually happened (backend start, each attempt, the
 * server's answer), so a failure is never just "auth failed".
 */
export function Login({
  busy,
  error,
  backend,
  conn,
  steps,
  wide,
  themeIcon,
  onToggleTheme,
  onSubmit,
  onError,
  saved,
  platform,
  onPlatform,
  sb,
  xmppSignedIn,
}: {
  busy: boolean;
  error: string;
  /** Backend version once it answered, else null. */
  backend: string | null;
  conn: ConnState;
  /** Steps of the current attempt, from the backend. */
  steps: string[];
  wide: boolean;
  themeIcon: IconName;
  onToggleTheme: () => void;
  onSubmit: (c: Creds) => void;
  onError: (m: string) => void;
  /** The last account that signed in on this Mac (no password). */
  saved: SavedAccount | null;
  platform: Platform;
  onPlatform: (p: Platform) => void;
  sb: SbLoginProps;
  /** XMPP is signed in (this page is showing for another platform). */
  xmppSignedIn: boolean;
}) {
  const isSb = platform !== 'xmpp';
  // The log and status line follow whichever platform is showing.
  const cur = isSb ? { busy: sb.busy, error: sb.error, steps: sb.steps } : { busy, error, steps };
  const p = usePalette();
  const art = useMemo(() => (wide ? loginArt(p) : ''), [p, wide]);
  const form = useRef({
    jid: saved?.jid ?? '',
    password: '',
    server: saved?.server ?? '',
  });
  const [advanced, setAdvanced] = useState(!!saved?.server);
  const [remember, setRemember] = useState(true);
  // Whether the address in the field has a password saved in the Keychain.
  const savedFor = (jid: string) => !!saved?.remember && jid.trim().toLowerCase() === saved.jid.toLowerCase();
  const [hasSaved, setHasSaved] = useState(savedFor(form.current.jid));
  const [log, setLog] = useState<Line[]>([]);
  const add = (text: string, tone?: Line['tone']) => setLog((l) => [...l.slice(-9), { at: clock(), text, tone }]);

  useEffect(() => {
    add(backend ? `backend xmpp-core ${backend} ready` : 'starting backend…', backend ? undefined : 'dim');
  }, [backend]);
  // Log each new backend step once; a new attempt starts the list over.
  const seen = useRef(0);
  useEffect(() => {
    if (cur.steps.length < seen.current) seen.current = 0;
    for (const step of cur.steps.slice(seen.current)) add(step, 'dim');
    seen.current = cur.steps.length;
  }, [cur.steps]);
  useEffect(() => {
    if (cur.error) add(cur.error, 'err');
  }, [cur.error]);
  useEffect(() => {
    seen.current = cur.steps.length;
  }, [platform]);

  const submit = () => {
    if (busy) return;
    const jid = form.current.jid.trim();
    if (!/^[^@\s]+@[^@\s/]+$/.test(jid)) return onError('Enter your full address, like alice@example.org');
    const useSaved = !form.current.password && savedFor(jid);
    if (!form.current.password && !useSaved) return onError('Enter your password');
    const server = form.current.server.trim() || undefined;
    add(`sign in as ${jid}${server ? ` via ${server}` : ''}${useSaved ? ` (password from ${VAULT_SHORT})` : ''}`);
    onSubmit({
      jid,
      password: form.current.password,
      server,
      remember,
      useSaved,
    });
  };

  const pane = (
    <view className={`LoginPane ${wide ? '' : 'LoginPane-full'} ${isCompact() ? 'LoginPane-compact' : ''}`}>
      <view className="LoginWord">
        <svg className="LoginMark" content={MARK_SVG} />
        <text className="LoginWordText">arkta</text>
      </view>

      <view className="LoginPlatforms">
        <Tabs<Platform>
          value={platform}
          options={(['xmpp', 'spacebar', 'harmony'] as const).map((value) => ({
            value,
            label: SIDE_NAME[value],
            dot: value === 'xmpp' ? xmppSignedIn : sb.ready.includes(value),
          }))}
          onChange={onPlatform}
        />
      </view>

      {isSb ? (
        <view key={platform} className={`Col ${mo('enter-swap')}`}>
          <SbLoginForm
            side={platform}
            busy={sb.busy}
            error={sb.error}
            steps={sb.steps}
            mfa={sb.mfa}
            saved={sb.saved}
            accounts={sb.accounts}
            onUse={sb.onUse}
            onSubmit={sb.onSubmit}
            onMfa={sb.onMfa}
            onCancelMfa={sb.onCancelMfa}
            onError={sb.onError}
            log={add}
          />
        </view>
      ) : (
        <view key="xmpp" className={`Col ${mo('enter-swap')}`}>
          <text className="LoginHead">Sign in</text>
          <text className="LoginSub">Any XMPP account works: your own server or a public one.</text>

          <text className="LoginLabel">Address</text>
          <Field
            id="login-jid"
            placeholder="alice@example.org"
            type="email"
            autoFocus={!saved}
            defaultValue={saved?.jid}
            next="login-pw"
            prev={advanced ? 'login-server' : 'login-pw'}
            onInput={(v) => {
              form.current.jid = v;
              setHasSaved(savedFor(v));
            }}
            onConfirm={submit}
          />
          <text className="LoginLabel">Password</text>
          <Field
            id="login-pw"
            placeholder={hasSaved ? `Saved in your ${VAULT_SHORT}` : 'Password'}
            type="password"
            autoFocus={!!saved && !saved.remember}
            next={advanced ? 'login-server' : 'login-jid'}
            prev="login-jid"
            onInput={(v) => (form.current.password = v)}
            onConfirm={submit}
          />
          {advanced ? (
            <view className={`Col ${mo('enter-fade')}`}>
              <text className="LoginLabel">Server</text>
              <Field
                id="login-server"
                placeholder="host or host:port (found by DNS if empty)"
                defaultValue={saved?.server || undefined}
                next="login-jid"
                prev="login-pw"
                onInput={(v) => (form.current.server = v)}
                onConfirm={submit}
              />
            </view>
          ) : null}

          <Checkbox on={remember} onChange={setRemember} label="Remember password" hint={`Kept in your ${VAULT} once the server accepts it. Signing out removes it.`} />

          {error ? <text className={`LoginError ${mo('enter-fade')}`}>{error}</text> : null}
          {busy && !error && steps.length ? (
            <text className="LoginStep L1" text-maxline="1">
              {steps[steps.length - 1]}
            </text>
          ) : null}

          <view className="LoginActions">
            <Btn label={busy ? 'Signing in…' : 'Sign in'} busy={busy} onTap={submit} />
            <view className="LinkBtn" bindtap={() => setAdvanced(!advanced)}>
              <text className="LinkText">{advanced ? 'Hide server' : 'Server settings'}</text>
            </view>
          </view>

          <view className="LoginFacts">
            <view className="Fact">
              <text className="FactLabel">LINK</text>
              <text className="FactValue">TLS, certificate checked</text>
            </view>
            <view className="Fact">
              <text className="FactLabel">E2EE</text>
              <text className="FactValue">OMEMO in 1:1 chats; not in rooms</text>
            </view>
            <view className="Fact">
              <text className="FactLabel">PASSWORD</text>
              <text className="FactValue">{remember ? `${VAULT}, nowhere else` : 'memory only, not saved'}</text>
            </view>
          </view>
        </view>
      )}
    </view>
  );

  return (
    <view className="LoginRoot">
      <view className={`LoginBody ${mo('enter-fade')}`}>
        {IS_MOBILE ? (
          // A phone held sideways is too short for the form: let it scroll instead of squeezing it.
          <scroll-view className={`LoginScroll ${wide ? 'LoginScroll-side' : 'LoginScroll-full'}`} scroll-orientation="vertical">
            {pane}
          </scroll-view>
        ) : (
          pane
        )}

        {wide ? (
          <view className="LoginArt">
            <svg className={`LoginArtSvg ${mo('enter-fade')}`} content={art} />
            <view className={`LoginLog ${mo('enter-rise')}`}>
              <text className="LoginLogHead">SESSION</text>
              {log.slice(-6).map((l, i) => (
                <view key={`${i}-${l.at}`} className={`LogLine ${mo('enter-fade')}`}>
                  <text className="LogTime">{l.at}</text>
                  <text className={`LogText ${l.tone === 'err' ? 'LogText-err' : l.tone === 'dim' ? 'LogText-dim' : ''}`}>{l.text}</text>
                </view>
              ))}
            </view>
          </view>
        ) : null}
      </view>

      <view className="LoginTop">
        <DragBar className="DragFill DragFill-r40" />
        <IconBtn icon={themeIcon} onTap={onToggleTheme} title="Appearance" />
      </view>
    </view>
  );
}
