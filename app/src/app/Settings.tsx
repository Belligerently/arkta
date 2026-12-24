// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { AudioPicks, type AudioChoice } from './SbVoice';
import type { SbState } from './sbmodel';
import { useEffect, useRef, useState, type ReactNode } from '@lynx-js/react';
import type { IconName } from './icons';
import { PAGE_OUT, useBackClose, usePresence, Scrim, Avatar, Btn, Checkbox, Field, Icon, IconBtn, PALETTE, Tabs, Tick, mo, themeKey, useHover, usePalette, type Look, type Mode, type Palette, isCompact, VAULT, VAULT_SHORT, DEVICE, DESKTOP, IS_MOBILE } from './ui';
import { hideKeyboard } from './gestures';
import { SbAccountPage, type SbAccountProps } from './SbAccount';
import { Licenses } from './Licenses';
import { Plugins } from './Plugins';
import { readSkin, themePalette } from './themes';
import { TermsText } from './Terms';
import { sizeLabel } from './sbmodel';
import { knownUpdate, onGlobal, updateCall, type ConnState, type Settings, type UpdateAnswer } from './xmpp';

export type SettingsPage = 'appearance' | 'account' | 'calls' | 'privacy' | 'plugins' | 'about' | 'licenses';

const PAGES: { id: SettingsPage; label: string; icon: IconName }[] = [
  { id: 'appearance', label: 'Appearance', icon: 'palette' },
  { id: 'account', label: 'Account', icon: 'user' },
  { id: 'calls', label: 'Calls', icon: 'call' },
  { id: 'privacy', label: 'Privacy & security', icon: 'shield' },
  { id: 'plugins', label: 'Plugins', icon: 'puzzle' },
  { id: 'about', label: 'About', icon: 'info' },
  { id: 'licenses', label: 'Open source licences', icon: 'scroll' },
];

/** What the search finds: a setting, other words for it, and its page. */
const INDEX: { label: string; words: string; page: SettingsPage }[] = [
  { label: 'Style', words: 'theme look material you colour color arkta', page: 'appearance' },
  { label: 'Light or dark', words: 'mode night auto theme', page: 'appearance' },
  { label: 'Motion', words: 'animation reduced accessibility', page: 'appearance' },
  { label: 'Notifications', words: 'alerts sound mute pings', page: 'appearance' },
  { label: 'XMPP history', words: 'messages saved delete keep storage', page: 'appearance' },
  { label: 'Servers and messages kept here', words: 'spacebar harmony cache storage offline clear space keep', page: 'appearance' },
  { label: 'XMPP picture', words: 'avatar photo profile pfp', page: 'account' },
  { label: 'Saved password', words: 'forget keychain remember xmpp', page: 'account' },
  { label: 'Username and tag', words: 'name discriminator rename spacebar', page: 'account' },
  { label: 'Email', words: 'mail address spacebar', page: 'account' },
  { label: 'Password', words: 'change spacebar security', page: 'account' },
  { label: 'Two-factor authentication', words: '2fa mfa totp authenticator code backup codes security', page: 'account' },
  { label: 'Security keys', words: 'passkey webauthn yubikey', page: 'account' },
  { label: 'Switch account', words: 'accounts add another multiple', page: 'account' },
  { label: 'Sign out', words: 'log out logout leave', page: 'account' },
  { label: 'Disable or delete account', words: 'close remove', page: 'account' },
  { label: 'Microphone and speakers', words: 'audio device input output headset calls voice', page: 'calls' },
  { label: 'Noise suppression', words: 'background microphone calls voice', page: 'calls' },
  { label: 'Call sounds', words: 'ringtone ring join leave calls voice', page: 'calls' },
  { label: 'Link previews', words: 'embeds pictures ip privacy sites', page: 'privacy' },
  { label: 'Encryption', words: 'omemo e2ee end-to-end keys fingerprint tls', page: 'privacy' },
  { label: 'Themes', words: 'plugins addons extensions colours colors custom fjord ember midnight oled black', page: 'plugins' },
  ...(IS_MOBILE ? [{ label: 'Updates', words: 'version new release download', page: 'about' as const }] : []),
  { label: 'Terms', words: 'tos licence license gpl legal warranty', page: 'about' },
  { label: 'About Arkta', words: 'version backend', page: 'about' },
  { label: 'Open source licences', words: 'licenses libraries third party notices attribution credits mit apache gpl', page: 'licenses' },
];

/** Every word typed has to match; names count before other words. */
export function findSettings(query: string) {
  const q = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!q.length) return [];
  const inAll = (t: string) => q.every((w) => t.toLowerCase().includes(w));
  const byName = INDEX.filter((x) => inAll(x.label));
  return [...byName, ...INDEX.filter((x) => !byName.includes(x) && inAll(`${x.label} ${x.words}`))];
}

/** Height of one nav row including its gap; the highlight moves in these steps. */
const NAV_STEP = 38;

function NavItem({ label, icon, on, onTap }: { label: string; icon: IconName; on: boolean; onTap: () => void }) {
  const p = usePalette();
  const { hover, pressed, bind } = useHover();
  return (
    <view {...bind} className={`SetNavItem ${isCompact() ? 'SetNavItem-big' : ''} ${hover && !on ? 'SetNavItem-hover' : ''} ${pressed ? 'Pressed' : ''}`} bindtap={onTap}>
      <Icon name={icon} color={on ? p.text : p.text2} size={isCompact() ? 18 : 15} />
      <text className={`SetNavText ${on ? 'SetNavText-on' : ''}`}>{label}</text>
    </view>
  );
}

/** A miniature of the app drawn in one theme's real colours and shapes. */
function StylePreview({ look, colors: t, short }: { look: Look; colors: Palette; short?: boolean }) {
  const m3 = look === 'm3';
  const r = (n: number) => `${n}px`;
  return (
    <view className={`StylePreview ${short ? 'StylePreview-short' : ''}`} style={{ backgroundColor: t.art.bg, borderRadius: r(m3 ? 16 : 9) }}>
      <view className="PvSide">
        {[0, 1, 2].map((i) => (
          <view
            key={i}
            className="PvRow"
            style={{ backgroundColor: i === 0 ? t.rowActive : 'transparent', borderRadius: r(m3 ? 8 : 4) }}
          >
            <view
              className="PvDot"
              style={{ backgroundColor: i === 0 ? t.accent : t.art.edge, borderRadius: r(m3 ? 4 : 2) }}
            />
            <view className="PvLine" style={{ backgroundColor: t.art.edge }} />
          </view>
        ))}
      </view>
      <view className="PvCanvas" style={{ backgroundColor: t.canvas, borderRadius: r(m3 ? 12 : 6) }}>
        <view
          className="PvBubble"
          style={{ backgroundColor: t.art.card, borderColor: t.art.edge, borderRadius: r(m3 ? 10 : 7), width: '62%' }}
        />
        <view className="PvBubble PvBubble-own" style={{ backgroundColor: t.ink, borderRadius: r(m3 ? 10 : 7), width: '48%' }} />
        <view className="PvBtn" style={{ backgroundColor: t.accent, borderRadius: r(m3 ? 8 : 3) }} />
      </view>
    </view>
  );
}

export function StyleCard({
  look,
  colors,
  short,
  extra,
  name,
  desc,
  on,
  onTap,
}: {
  look: Look;
  colors: Palette;
  /** One card per row: a lower preview. */
  short?: boolean;
  /** Beside the tick. */
  extra?: ReactNode;
  name: string;
  desc: string;
  on: boolean;
  onTap: () => void;
}) {
  const p = usePalette();
  const { hover, pressed, bind } = useHover();
  return (
    <view
      {...bind}
      className={`StyleCard ${on ? 'StyleCard-on' : hover ? 'StyleCard-hover' : ''} ${pressed ? 'Pressed' : ''}`}
      bindtap={onTap}
    >
      <StylePreview look={look} colors={colors} short={short} />
      <view className="StyleMeta">
        <view className="StyleCopy">
          <text className="StyleName">{name}</text>
          <text className="StyleDesc">{desc}</text>
        </view>
        {extra ? <view className="StyleExtra" catchtap={() => {}}>{extra}</view> : null}
        <view className="StyleCheck">
          <Tick on={on} round />
        </view>
      </view>
    </view>
  );
}

/** A soft background for a status colour (hex or rgb). */
function tint(c: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(c);
  if (!m) return c;
  const n = parseInt(m[1], 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, 0.16)`;
}

/** Android: Arkta's version and updates from the project's GitHub releases. */
function Updates({ auto, onAuto }: { auto: boolean; onAuto: (v: boolean) => void }) {
  const [ans, setAns] = useState<UpdateAnswer | null>(knownUpdate());
  const [busy, setBusy] = useState<'' | 'check' | 'get'>('');
  const [note, setNote] = useState('');
  const [current, setCurrent] = useState('');
  const [got, setGot] = useState(0);
  useEffect(() => {
    updateCall('app:updateInfo').then((a) => a.current && setCurrent(a.current));
    const offP = onGlobal('app:updateProgress', (d) => typeof d?.got === 'number' && setGot(d.got));
    const offR = onGlobal('app:updateResult', (d) => {
      setBusy('');
      setNote(d?.message || '');
    });
    return () => {
      offP();
      offR();
    };
  }, []);
  const check = () => {
    setBusy('check');
    setNote('');
    updateCall('app:checkUpdate').then((a) => {
      setBusy('');
      setAns(a);
      if (!a.ok) setNote(a.message || 'Couldn\'t check for updates.');
      else if (!a.available) setNote('Arkta is up to date.');
    });
  };
  const install = () => {
    setBusy('get');
    setGot(0);
    setNote('');
    updateCall('app:installUpdate').then((a) => {
      if (!a.ok) {
        setBusy('');
        setNote(a.message || 'The update couldn\'t be installed.');
      } else {
        setNote('Downloaded and checked. Arkta closes while Android installs it; a notification says when it is ready. If Android asks something first, answer it to go on.');
        setBusy('');
      }
    });
  };
  const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`;
  return (
    <>
      <text className="SetLabel">Updates</text>
      <view className="SetFacts">
        <Fact label="VERSION" value={current || '…'} />
        {ans?.ok && ans.available ? <Fact label="NEW" value={`${ans.version}${ans.size ? ` (${mb(ans.size)})` : ''}`} /> : null}
      </view>
      <view className="Inline SetRow">
        {ans?.ok && ans.available ? (
          <Btn label={busy === 'get' ? (got ? `Downloading ${mb(got)}…` : 'Downloading…') : `Update to ${ans.version}`} disabled={!!busy} onTap={install} />
        ) : (
          <Btn label={busy === 'check' ? 'Checking…' : 'Check for updates'} kind="secondary" disabled={!!busy} onTap={check} />
        )}
      </view>
      {note ? <text className="SetHint">{note}</text> : null}
      <Checkbox on={auto} onChange={onAuto} label="Check when Arkta starts" hint="Asks GitHub for the project's latest release. Nothing is downloaded until you tap Update." />
      <text className="SetHint">
        Updates come from this project's GitHub releases. Before Android sees the download, Arkta checks its checksum, that it is Arkta, and that it carries Arkta's release signature. Android may still ask you to confirm, or to let Play Protect scan the new version.      </text>
    </>
  );
}

function Fact({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <view className="SetFact">
      <text className="SetFactLabel">{label}</text>
      <text className={`SetFactValue ${warn ? 'SetFactValue-warn' : ''}`}>{value}</text>
    </view>
  );
}

export function SettingsSheet({
  exiting,
  initialPage = 'appearance',
  onList,
  settings,
  mode,
  chosenMode,
  onChange,
  onClose,
  me,
  avatar,
  conn,
  backendVersion,
  onPhoto,
  onSignOut,
  passwordSaved,
  onForgetPassword,
  sb,
  sbName,
  xmppSignedIn,
  onClearHistory,
  cacheBytes,
  onCache,
  audio,
  devices,
  onAudio,
  onDevices,
}: {
  /** Chosen for calls, and what there is to choose from. */
  audio: AudioChoice;
  devices: SbState['voiceDevices'];
  onAudio: (a: AudioChoice) => void;
  onDevices: () => void;
  exiting: boolean;
  initialPage?: SettingsPage;
  settings: Settings;
  /** The light/dark mode in effect (Auto resolved), for the previews. */
  mode: Mode;
  /** The same before a theme with only one side changed it. */
  chosenMode: Mode;
  onChange: (s: Settings) => void;
  onClose: () => void;
  me: string;
  avatar?: string | null;
  conn: ConnState;
  backendVersion: string;
  onPhoto: () => void;
  onSignOut: () => void;
  /** Delete the XMPP history saved on this computer (shows when given). */
  onClearHistory?: () => void;
  /** This account's password is saved in the macOS Keychain. */
  passwordSaved: boolean;
  onForgetPassword: () => void;
  /** The Spacebar session, when signed in. */
  sb: SbAccountProps | null;
  /** What the Spacebar side is called now: "Spacebar" or "Harmony". */
  sbName: string;
  /** What is kept of Spacebar here, in bytes (null: not known yet), and deleting it. */
  cacheBytes: number | null;
  onCache: (clear: boolean) => void;
  xmppSignedIn: boolean;
  /** Phones: whether the list of pages shows, and whether the page slides to get there. */
  onList: (list: boolean, slide: boolean) => void;
}) {
  const p = usePalette();
  const [page, setPage] = useState<SettingsPage>(initialPage);
  // Phones: the page list first, then one page with a back button.
  const compact = isCompact();
  // Phones start at the list of pages, unless a certain page was asked for.
  const [navShown, setNavShown] = useState(initialPage === 'appearance');
  const index = PAGES.findIndex((x) => x.id === page);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => onChange({ ...settings, [k]: v });
  useEffect(() => onCache(false), []);
  // The page slides over the list and off it again; one opened directly is simply there.
  const slides = useRef(false);
  const pageP = usePresence(!navShown, PAGE_OUT);
  const showList = (list: boolean) => {
    if (!compact) return;
    if (!list) hideKeyboard('set-search');
    slides.current = true;
    setNavShown(list);
    onList(list, true);
  };
  useEffect(() => onList(navShown, false), []);
  useBackClose(compact && !navShown && !exiting, () => showList(true));
  useEffect(() => {
    if (page === 'calls') onDevices();
  }, [page]);
  // Find a setting by its name or what it is about.
  const skin = readSkin(settings.skin)?.[mode];
  const styleOf = (look: Look) => (skin ? themePalette(skin, look, mode) : PALETTE[themeKey(look, mode)]);
  const [query, setQuery] = useState('');
  const hits = findSettings(query);

  return (
    <Scrim exiting={exiting} onClose={onClose} full={compact}>
      <view className={`Settings ${compact ? 'Settings-full' : ''} ${exiting ? mo('exit-pop') : mo('enter-pop')}`} catchtap={() => {}}>
        <view className={`SetNav ${compact ? 'SetNav-full' : ''}`}>
          {compact ? (
            <view className="SetTop SetTop-nav">
              <text className="SetTitle">Settings</text>
              <IconBtn icon="x" onTap={onClose} size={36} title="Close" />
            </view>
          ) : (
            <text className="SetNavTitle">Settings</text>
          )}
          <view className="SetSearch">
            <Field id="set-search" icon="search" quiet placeholder="Search settings" onInput={setQuery} onConfirm={() => hits[0] && (setPage(hits[0].page), showList(false))} />
          </view>
          {query.trim() ? (
            <scroll-view className="SetHits" scroll-orientation="vertical">
              {hits.map((h) => (
                <view key={h.label} className="SetHit" bindtap={() => (hideKeyboard('set-search'), setPage(h.page), showList(false))}>
                  <text className="SetHitText">{h.label}</text>
                  <text className="SetHitPage">{PAGES.find((x) => x.id === h.page)!.label}</text>
                </view>
              ))}
              {hits.length ? null : <text className="SetHitNone">No setting matches.</text>}
            </scroll-view>
          ) : (
          <view className="SetNavList">
            {compact ? null : <view className="SetNavThumb" style={{ transform: `translateY(${index * NAV_STEP}px)` }} />}
            {PAGES.map((x) => (
              <NavItem
                key={x.id}
                label={x.label}
                icon={x.icon}
                on={!compact && x.id === page}
                onTap={() => {
                  setPage(x.id);
                  showList(false);
                }}
              />
            ))}
          </view>
          )}
        </view>

        {compact && !pageP.mounted ? null : (
        <view className={`SetBody ${compact ? `SetBody-full ${pageP.state === 'exit' ? mo('exit-page') : slides.current ? mo('enter-page') : ''}` : ''}`}>
          <view className="SetTop">
            {compact ? <IconBtn icon="back" onTap={() => showList(true)} size={36} title="Back" /> : null}
            <text className="SetTitle">{PAGES[index].label}</text>
            <IconBtn icon="x" onTap={onClose} size={compact ? 36 : 28} title="Close" />
          </view>
          {page === 'licenses' ? (
            <Licenses />
          ) : (
          <scroll-view className="SetScroll" scroll-orientation="vertical">
            <view key={page} className={`SetPage ${compact ? '' : mo('enter-swap')}`}>
              {page === 'plugins' ? <Plugins settings={settings} mode={chosenMode} onSkin={(v) => set('skin', v)} /> : null}
              {page === 'appearance' ? (
                <>
                  <text className="SetLabel">Style</text>
                  <view className="StyleCards">
                    <StyleCard
                      look="arkta"
                      colors={styleOf('arkta')}
                      name="Arkta"
                      desc="Warm paper and ink, one signal colour."
                      on={settings.look === 'arkta'}
                      onTap={() => set('look', 'arkta')}
                    />
                    <view className="StyleGap" />
                    <StyleCard
                      look="m3"
                      colors={styleOf('m3')}
                      name="Material 3 Expressive"
                      desc="Tonal colour, big rounded shapes."
                      on={settings.look === 'm3'}
                      onTap={() => set('look', 'm3')}
                    />
                  </view>

                  <text className="SetLabel">Light or dark</text>
                  <Tabs
                    value={settings.mode}
                    onChange={(v) => set('mode', v)}
                    options={[
                      { value: 'system', label: 'Auto' },
                      { value: 'light', label: 'Light' },
                      { value: 'dark', label: 'Dark' },
                    ]}
                  />
                  <text className="SetHint">{IS_MOBILE ? "Auto follows your phone's dark theme setting." : `Auto follows ${DESKTOP === 'darwin' ? 'your macOS appearance' : DESKTOP === 'win32' ? "Windows' app mode" : "your desktop's dark style (GNOME's setting)"}.`}</text>
                  {readSkin(settings.skin) && !readSkin(settings.skin)![chosenMode] ? <text className="SetHint">The theme in use (Plugins) only comes in {mode}, so {mode} shows whatever is chosen here.</text> : null}

                  <text className="SetLabel">Motion</text>
                  <Tabs
                    value={settings.motion}
                    onChange={(v) => set('motion', v)}
                    options={[
                      { value: 'full', label: 'Full' },
                      { value: 'reduced', label: 'Reduced' },
                    ]}
                  />
                  <text className="SetHint">
                    Reduced replaces sliding, scaling and bouncing with short fades.
                  </text>

                  <text className="SetLabel">Notifications</text>
                  <Tabs
                    value={settings.notify ?? 'text'}
                    onChange={(v) => set('notify', v)}
                    options={[
                      { value: 'text', label: 'With text' },
                      { value: 'names', label: 'Names only' },
                      { value: 'off', label: 'Off' },
                    ]}
                  />
                  <text className="SetHint">
                    {IS_MOBILE ? 'For direct messages and mentions, while Arkta is in the background and still connected. Android may stop it after a while in the background; there is no push service yet.' : "For direct messages and mentions, while Arkta isn't the front window." + (DESKTOP === 'darwin' ? ' The dock icon counts them either way.' : '')}
                  </text>

                  <text className="SetLabel">XMPP history on {DEVICE}</text>
                  <Tabs
                    value={settings.history ?? 'keep'}
                    onChange={(v) => set('history', v)}
                    options={[
                      { value: 'keep', label: 'Keep' },
                      { value: 'off', label: "Don't keep" },
                    ]}
                  />
                  <text className="SetHint">
                    Keeps the last 500 messages of each XMPP conversation between sessions, encrypted, in files only {IS_MOBILE ? 'Arkta' : 'your user account'} can read. The key is kept in the {VAULT_SHORT}. Choosing Don't keep stops saving but leaves what's already saved: delete it below.
                  </text>
                  {onClearHistory ? (
                    <view className="SetRow">
                      <Btn label="Delete saved history" kind="danger" onTap={onClearHistory} />
                    </view>
                  ) : null}

                  <text className="SetLabel">{sbName} on {DEVICE}</text>
                  <Tabs
                    value={settings.cache ?? 'keep'}
                    onChange={(v) => set('cache', v)}
                    options={[
                      { value: 'keep', label: 'Keep' },
                      { value: 'off', label: "Don't keep" },
                    ]}
                  />
                  <text className="SetHint">
                    Keeps your servers, the newest messages of channels you opened and pictures, so they show at once and load less. Encrypted; only for accounts that stay signed in. At most 200 MB per account, and what you haven't seen for 30 days goes. Signing out or choosing Don't keep deletes it.
                  </text>
                  {(settings.cache ?? 'keep') === 'keep' ? (
                    <view className="SetRow SetCache">
                      <text className="SetCacheText">{cacheBytes === null ? '' : cacheBytes ? `Using ${sizeLabel(cacheBytes)}` : 'Nothing kept yet'}</text>
                      {cacheBytes ? <Btn label="Clear" kind="secondary" onTap={() => onCache(true)} /> : null}
                    </view>
                  ) : null}
                </>
              ) : null}

              {page === 'calls' ? (
                <>
                  <AudioPicks devices={devices} audio={audio} onPick={onAudio} />
                  <text className="SetHint">{IS_MOBILE ? 'Automatic uses a headset when one is connected, and the loudspeaker otherwise.' : 'Automatic follows what your system uses.'} A change counts from the next call; in a call, choose in its own window.</text>

                  <text className="SetLabel">Noise suppression</text>
                  <Tabs
                    value={settings.noise ?? 'on'}
                    onChange={(v) => set('noise', v)}
                    options={[
                      { value: 'on', label: 'On' },
                      { value: 'off', label: 'Off' },
                    ]}
                  />
                  <text className="SetHint">Takes fans, traffic and typing out of your microphone. Turn it off for music.</text>

                  <text className="SetLabel">Call sounds</text>
                  <Tabs
                    value={settings.sounds ?? 'on'}
                    onChange={(v) => set('sounds', v)}
                    options={[
                      { value: 'on', label: 'On' },
                      { value: 'off', label: 'Off' },
                    ]}
                  />
                  <text className="SetHint">Rings when someone calls, and plays a short sound when people join or leave your call. Calls only reach you while Arkta is running and connected.</text>
                </>
              ) : null}

              {page === 'account' ? (
                <>
                  <text className="SetLabel SetLabel-first">XMPP</text>
                  {xmppSignedIn ? (
                    <>
                      <view className="SetAccount">
                        <view className="SetAvatar" bindtap={onPhoto}>
                          <Avatar id={me} src={avatar} size={56} />
                        </view>
                        <view className="SetAccountInfo">
                          <text className="SetAccountName">{me.split('@')[0]}</text>
                          <text className="SetAccountJid">{me}</text>
                          <text className="SetAccountState">{conn === 'online' ? 'online' : conn}</text>
                        </view>
                      </view>
                      <view className="SetPwRow">
                        <view className="SetPwIcon" style={passwordSaved ? { backgroundColor: tint(p.ok) } : undefined}>
                          <Icon name="key" color={passwordSaved ? p.ok : p.text2} size={15} />
                        </view>
                        <text className="SetPwText">
                          {passwordSaved
                            ? `Password saved in your ${VAULT}. Arkta signs in with it when it opens.`
                            : 'Password not saved. You type it each time Arkta opens.'}
                        </text>
                        {passwordSaved ? <Btn label="Forget" kind="secondary" onTap={onForgetPassword} /> : null}
                      </view>
                      <view className="SetActions">
                        <Btn label="Change picture…" kind="secondary" icon="camera" onTap={onPhoto} />
                        <view className="FootGap" />
                        <Btn label="Sign out" kind="danger" icon="logout" onTap={onSignOut} />
                      </view>
                      <text className="SetHint">
                        Your picture is published to your server (XEP-0084) so contacts can see it. Signing out also
                        removes the saved password.
                      </text>
                    </>
                  ) : (
                    <text className="SetHint">Not signed in. Switch to XMPP from the profile menu to sign in.</text>
                  )}

                  <text className="SetLabel">{sbName}</text>
                  {sb ? (
                    <SbAccountPage {...sb} />
                  ) : (
                    <text className="SetHint">Not signed in. Switch to {sbName} from the profile menu to sign in.</text>
                  )}
                </>
              ) : null}

              {page === 'privacy' ? (
                <>
                  <view className="SetFacts">
                    <Fact label="LINK" value="TLS to your server, certificate checked" />
                    <Fact label="E2EE" value="OMEMO in 1:1 chats when the contact supports it; not in rooms" />
                    <Fact label="OMEMO KEYS" value={`on ${DEVICE}, encrypted with a key in the ${VAULT_SHORT}`} />
                    <Fact
                      label="PASSWORD"
                      value={
                        passwordSaved
                          ? IS_MOBILE ? 'encrypted on this phone with a key held in the Android Keystore; nowhere else' : `saved in your ${VAULT} (encrypted, tied to your login); nowhere else`
                          : 'kept in memory only, not saved'
                      }
                    />
                    <Fact label="ROOMS" value={`room passwords only if you tick Save when joining, in the ${VAULT_SHORT}; never in bookmarks`} />
                    <Fact label="HISTORY" value={`encrypted on ${DEVICE} (AES-256-GCM), key in the ${VAULT_SHORT}`} />
                  </view>
                  <text className="SetLabel">{sbName}</text>
                  <view className="SetFacts">
                    <Fact label="LINK" value="HTTPS and WSS to the instance, certificate checked" />
                    <Fact label="E2EE" value={`none: ${sbName} has no end-to-end encryption`} warn />
                    <Fact
                      label="SAVED"
                      value={sb?.saved?.remember ? `the instance's sign-in token, in your ${VAULT}; never the password` : 'nothing; the password is used once and dropped'}
                    />
                    <Fact label="KEPT" value={(settings.cache ?? 'keep') === 'keep' ? `servers, newest messages and pictures, encrypted on ${DEVICE} (AES-256-GCM); gone when you sign out` : 'nothing'} />
                  </view>
                  <text className="SetLabel">{sbName} link previews</text>
                  <Tabs
                    value={settings.previews ?? 'any'}
                    onChange={(v) => set('previews', v)}
                    options={[
                      { value: 'any', label: 'Any site' },
                      { value: 'instance', label: 'Server only' },
                    ]}
                  />
                  <text className="SetHint">
                    Pictures in link previews (a video's still, an article's thumbnail) usually come from the site linked, which then sees your IP address, as when you open a page. Arkta fetches them only over HTTPS from public addresses, never from your network. Server only loads them from {sbName === 'Harmony' ? 'Harmony' : 'your Spacebar instance'} and GIF services; other previews show their text.
                  </text>
                  <text className="SetHint">
                    XMPP: 1:1 chats are end-to-end encrypted with OMEMO when the contact's app publishes OMEMO devices (the
                    lock in the chat's header says which). The servers can't read those messages, but still see who you talk to
                    and when; reactions, deletions, receipts, typing notices and files are not encrypted. Rooms and private
                    messages in rooms are not end-to-end encrypted: TLS protects them on the way, and the servers involved can
                    read them. Compare fingerprints in a chat's lock sheet to verify a contact.
                  </text>
                  <text className="SetHint">
                    Arkta's Application Support folder holds your appearance settings, the last XMPP address you
                    signed in with (and its server, if you set one), and the instance and email or phone of your {sbName} accounts. Never a
                    password or token: those are only ever in the {VAULT_SHORT}, and only if you asked Arkta to remember them. Saved XMPP history is encrypted with a key that is also kept only in the {VAULT_SHORT}; what is kept of {sbName} is encrypted with one made from its sign-in token.
                  </text>
                </>
              ) : null}

              {page === 'about' && IS_MOBILE ? <Updates auto={(settings.updates ?? 'auto') === 'auto'} onAuto={(v) => set('updates', v ? 'auto' : 'manual')} /> : null}
              {page === 'about' ? (
                <view className="SetFacts">
                  <Fact label="APP" value="Arkta (alpha)" />
                  <Fact label="UI" value="Lynx (ReactLynx) in Lynxtron" />
                  <Fact label="BACKEND" value={backendVersion ? `xmpp-core ${backendVersion} (Rust, tokio-xmpp)` : 'not running'} />
                  <Fact label="XEPS" value="0030 0045 0059 0084 0115 0153 0249 0402" />
                  <Fact label="SPACEBAR" value="REST API v9 + JSON gateway (Rust: reqwest, tokio-tungstenite)" />
                </view>
              ) : null}
              {page === 'about' ? (
                <>
                  <text className="SetLabel">Terms</text>
                  <TermsText />
                </>
              ) : null}
            </view>
          </scroll-view>
          )}
        </view>
        )}
      </view>
    </Scrim>
  );
}
