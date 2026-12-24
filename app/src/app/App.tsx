// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors
// Based on the create-lynxtron project template (MIT, The Lynxtron Authors); see THIRD_PARTY_NOTICES.md.

import { useCallback, useEffect, useMainThreadRef, useMemo, useReducer, useRef, useState } from '@lynx-js/react';
import { BarFillsCtx, SLIDE, barEnter, hideKeyboard, useSwipe, type BarFills, type Claim } from './gestures';
import type { MainThread } from '@lynx-js/types';
import { ImageViewer, setViewer, type Viewing } from './viewer';
import './App.css';
import './xmpp-extra.css';
import { linkHost } from './Md';
import { DEFAULT_SETTINGS, NO_INSETS, bare, getInsets, insetsOf, notify, onGlobal, openUrl, pickAvatar, setBackState, setSystemBars, pickXmppFile, setBadge, saveAccount, saveCollapsed, saveSbAccount, saveSettings, sendCommand, snapshot, subscribe, updateCall, type BackendEvent, type Command, type Platform, type SavedAccount, type SavedSbAccount, type Settings, type Insets } from './xmpp';
import { nowUsing, dropAccount, patchAccount, sameAccount, withAccount, HARMONY_HOST, SIDE_NAME, accountsOn, sideName, sideOf, type SbSide } from './accounts';
import { TERMS_VERSION, TermsScreen } from './Terms';
import { HOME, isSbEvent, mentionsIn, readVolumes, sbInitial, sbReduce, userName, writeVolumes, type SbMsg } from './sbmodel';
import { SbShell, type SbCreds } from './Spacebar';
import type { SideLink } from './Sides';
import { sbNotice, xmppNotice } from './notifications';
import { IncomingCall, useCalls, XCallBar, XCallSheet } from './calls';
import { CallBar } from './SbVoice';
import { displayName, initialState, isPm, mediaAutoload, meIn, nextSeq, reduce, refId, replyTo, roomTitle, rows as buildRows, xmppPings, type Invite, type Msg, type Row } from './model';
import { BASE_VARS } from './themebase';
import { readSkin, skinMode, themePalette, themeVars } from './themes';
import { Backdrop, BarSheets, Btn, Dock, MOTION, PAGE_OUT, PALETTE, Spinner, ThemeCtx, mo, setReducedMotion, themeKey, usePresence, type Mode, setPreviewHover, DragBar, IS_MOBILE, setCompact, setTouch, setDesktop, DEVICE, isTouch, closeLastBack, useBacks, veil } from './ui';
import { SettingsSheet, type SettingsPage } from './Settings';
import { Login, type Creds } from './Login';
import { Sidebar } from './Sidebar';
import { ContactPanel, Conversation, Members, type ModAction } from './Conversation';
import { ConfirmSheet } from './SbSheets';
import { OmemoSheet } from './Omemo';
import { AccountMenu, NewSheet, Toasts } from './Overlays';
import { previewCall, previewDirectory, previewHistory, previewResolve, previewSbAnswer, previewSbState, previewState } from './preview';

// Password lives only in this JS heap for in-session reconnects; never
// persisted here. ("Remember password" is handled by the backend, which keeps
// it in the macOS Keychain and never sends it back to the UI.)
let sessionCreds: Creds | null = null;
// The same for Spacebar: kept only while signing in (the instance trades the
// password for a token, which the backend holds; the UI never sees it).
let sbCreds: SbCreds | null = null;
let previewMode = '';
// The cover of a change of platform: `enter-veil` and `exit-veil`, and a little for them to start.
const COVER_IN = 190;
const COVER_OUT = 280;

function send(cmd: Command) {
  // The design preview never talks to the backend.
  if (previewMode) return Promise.resolve(true);
  return sendCommand(cmd);
}

const callSettings = (s: Partial<Settings>): Command => ({ type: 'call_settings', noise: (s.noise ?? 'on') === 'on', sounds: (s.sounds ?? 'on') === 'on' });

type SheetReq = { tab: 'address' | 'browse'; text?: string };
/** A question before something that can't be undone (XMPP side). */
type ConfirmReq = { title: string; body: string; action: string; icon?: 'trash' | 'ban' | 'door' | 'x'; /** Nothing is lost by it: an ordinary button. */ safe?: boolean; run: () => void };

const noBar = () => null;
const NO_STEPS: string[] = [];

export function App() {
  const [s, dispatch] = useReducer(reduce, initialState);
  const [sb, sbDispatch] = useReducer(sbReduce, sbInitial);
  const [sbSaved, setSbSavedState] = useState<SavedSbAccount | null>(null);
  const sbSavedRef = useRef<SavedSbAccount | null>(null);
  const setSbSaved = (a: SavedSbAccount | null, persist = true) => {
    sbSavedRef.current = a;
    setSbSavedState(a);
    if (a && persist && !previewMode) saveSbAccount(a);
  };
  const [sbMenu, setSbMenu] = useState(false);
  const sbMenuP = usePresence(sbMenu);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  // Collapsed Spacebar categories (`c:<id>`), hidden threads (`t:<channel id>`) and XMPP sections (`x:rooms`, `x:people`), saved.
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const toggleCollapsed = useCallback((key: string) => {
    setCollapsed((cur) => {
      const next = cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key];
      if (!previewMode) saveCollapsed(next);
      return next;
    });
  }, []);
  // Conversations muted on this device are kept in the same list, as `m:<id>`.
  useEffect(() => sbDispatch({ t: 'mutedDms', ids: collapsed.filter((k) => k.startsWith('m:')).map((k) => k.slice(2)) }), [collapsed]);
  // The last account that signed in here (address, server, password saved?).
  const [saved, setSavedState] = useState<SavedAccount | null>(null);
  const savedRef = useRef<SavedAccount | null>(null);
  // Signing in to one more Spacebar account.
  const [adding, setAdding] = useState(false);
  // A saved sign-in is on its way (at launch, or going to another account): say so, not the sign-in page.
  const [boot, setBoot] = useState(false);
  useEffect(() => {
    if (!boot) return;
    const t = setTimeout(() => setBoot(false), 8000);
    return () => clearTimeout(t);
  }, [boot]);
  // What waits until the terms are accepted (signing in with what is saved).
  const begin = useRef<(() => void) | null>(null);
  // Login mounts again once the snapshot arrives, so it can prefill.
  const [loaded, setLoaded] = useState(false);
  const setSaved = (a: SavedAccount | null, persist = true) => {
    savedRef.current = a;
    setSavedState(a);
    if (a && persist && !previewMode) saveAccount(a);
  };
  // Only so that screens drawn before the host answered are drawn again with its system's words.
  const [, setOs] = useState<string | undefined>();
  const [systemTheme, setSystemTheme] = useState<Mode>('light');
  const [settingsOpen, setSettingsOpen] = useState<SettingsPage | null>(null);
  const lastSettingsPage = useRef<SettingsPage>('appearance');
  const [width, setWidth] = useState(1180);
  const [height, setHeight] = useState(800);
  const [query, setQuery] = useState('');
  const [sheet, setSheet] = useState<SheetReq | null>(null);
  const lastSheet = useRef<SheetReq>({ tab: 'address' });
  const [account, setAccount] = useState(false);
  const [membersOpen, setMembersOpen] = useState(true);
  // Phones: one screen at a time. The details panel covers the chat, so it starts closed.
  const compact = width < 640;
  setCompact(compact, width);
  const [mobileDetails, setMobileDetails] = useState(false);
  const [preview, setPreview] = useState('');
  setTouch(preview.split(',').includes('phone'));
  const scheduled = useRef(new Set<number>());
  const [confirm, setConfirm] = useState<ConfirmReq | null>(null);
  const lastConfirm = useRef<ConfirmReq | null>(null);
  if (confirm) lastConfirm.current = confirm;
  const confirmP = usePresence(!!confirm);
  // The encryption sheet of a 1:1 chat (its bare JID).
  const [omemoFor, setOmemoFor] = useState<string | null>(null);
  const lastOmemo = useRef<string | null>(null);
  if (omemoFor) lastOmemo.current = omemoFor;
  const omemoP = usePresence(!!omemoFor);

  const chosenMode: Mode = settings.mode === 'system' ? systemTheme : settings.mode;
  // A theme from a plugin (Settings › Plugins) may have only a light or a dark side.
  const skin = useMemo(() => readSkin(settings.skin), [settings.skin]);
  const mode = skinMode(skin, chosenMode);
  const theme = themeKey(settings.look, mode);
  const skinColors = skin?.[mode];
  const palette = useMemo(() => (skinColors ? themePalette(skinColors, settings.look, mode) : PALETTE[theme]), [skinColors, theme]);
  setReducedMotion(settings.motion === 'reduced');
  if (sheet) lastSheet.current = sheet;
  if (settingsOpen) lastSettingsPage.current = settingsOpen;
  const sheetP = usePresence(!!sheet);
  const accountP = usePresence(account);
  const settingsP = usePresence(!!settingsOpen);
  // Phones: Settings show their list of pages (not a page).
  // Phones: whether Settings shows its list or a page (which may slide in), for the strips behind the bars.
  const [settingsAt, setSettingsAt] = useState({ list: true, slide: false });
  const settingsPageP = usePresence(!settingsAt.list, PAGE_OUT);
  useEffect(() => {
    if (!settingsP.mounted) setSettingsAt({ list: true, slide: false });
  }, [settingsP.mounted]);
  // Keep the last details panel around while it slides out.
  // `room` unset: a person's details.
  const lastMembers = useRef<{ id: string; room?: import('./model').Room } | null>(null);
  const membersP = usePresence(!!(s.signedIn && s.active && (compact ? mobileDetails : membersOpen)), MOTION.base);
  // Phone gestures, as in Discord's app (gestures.tsx): the chat slides right to show the list
  // under it, the list slides left back to the last chat, a swipe left on a bubble replies to it
  // and elsewhere opens the details, which slide right to close.
  const gestures = compact && isTouch();
  const claim = useMainThreadRef<Claim>(null);
  const replyHook = useRef<((key: string) => void) | null>(null);
  const lastChat = useRef<{ id: string; kind: 'dm' | 'room' } | null>(null);
  if (s.active) lastChat.current = { id: s.active, kind: s.chats[s.active]?.kind ?? (s.rooms[s.active] ? 'room' : 'dm') };
  const chatSwipe = useSwipe({
    on: gestures && !!s.signedIn && !!s.active,
    width,
    onRight: () => {
      hideKeyboard();
      setTimeout(() => dispatch({ t: 'close' }), 170);
    },
    followsRight: true,
    onLeft: s.active && !mobileDetails ? () => setMobileDetails(true) : undefined,
    bars: true,
    claim,
    onReply: (key) => replyHook.current?.(key),
  });
  // Swipe left on the list: the last chat slides in under the finger, then opens in place.
  const peekRef = useMainThreadRef<MainThread.Element | null>(null);
  const [slidIn, setSlidIn] = useState(false);
  useEffect(() => {
    if (!s.active) setSlidIn(false);
  }, [s.active]);
  const listSwipe = useSwipe({
    on: gestures && !!s.signedIn && !s.active && !!lastChat.current,
    width,
    peek: peekRef,
    bars: true,
    onLeft: () => {
      if (!lastChat.current) return;
      setSlidIn(true);
      barEnter.skip = true;
      open(lastChat.current.id, lastChat.current.kind);
    },
  });
  const [detailsSwiped, setDetailsSwiped] = useState(false);
  useEffect(() => {
    if (mobileDetails) setDetailsSwiped(false);
  }, [mobileDetails]);
  const detailsSwipe = useSwipe({
    on: gestures && mobileDetails,
    width,
    onRight: () => {
      setDetailsSwiped(true);
      setTimeout(() => setMobileDetails(false), 170);
    },
    followsRight: true,
    catches: true,
  });
  // Phones: pictures open full screen (viewer.tsx) instead of in the browser.
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const lastViewing = useRef<Viewing | null>(null);
  if (viewing) lastViewing.current = viewing;
  const viewerP = usePresence(!!viewing, MOTION.base);
  setViewer(compact && isTouch() ? setViewing : null);
  // Typing notices sent for the open DM: when the last "composing" went, and the pause timer.
  // Your chosen availability. The backend keeps it across automatic reconnects;
  // after "Go offline" and "Reconnect" (a new session) it is sent again.
  const wantPresence = useRef<{ show: import('./xmpp').MyShow; status: string | null } | null>(null);
  const typingOut = useRef<{ to: string; at: number; timer: ReturnType<typeof setTimeout> | null }>({ to: '', at: 0, timer: null });

  const updateSettings = useCallback((next: Settings) => {
    const was = settingsRef.current;
    if (!previewMode && ((next.noise ?? 'on') !== (was.noise ?? 'on') || (next.sounds ?? 'on') !== (was.sounds ?? 'on'))) sendCommand(callSettings(next));
    // Keeping XMPP history on this computer: the backend's store follows the setting.
    if (!previewMode && (next.previews ?? 'any') !== (settingsRef.current.previews ?? 'any')) {
      sendCommand({ type: 'media_settings', any_site: (next.previews ?? 'any') === 'any' });
    }
    if (!previewMode && (next.history ?? 'keep') !== (settingsRef.current.history ?? 'keep')) {
      sendCommand({ type: 'history_settings', keep: (next.history ?? 'keep') === 'keep' });
    }
    if (!previewMode && (next.cache ?? 'keep') !== (settingsRef.current.cache ?? 'keep')) {
      sendCommand({ type: 'cache_settings', keep: (next.cache ?? 'keep') === 'keep' });
      sendCommand({ type: 'sb_cache' });
    }
    setSettings(next);
    // The design preview never writes the user's settings file.
    if (!previewMode) saveSettings(next);
  }, []);

  const fake = (ev: BackendEvent, ms = 600) => setTimeout(() => dispatch({ t: 'event', ev }), ms);

  // Set when the backend process stopped while you were signed in; it is restarted by the host.
  const crashed = useRef<{ xmpp: boolean; sb: boolean } | null>(null);
  // The restarted backend is ready: send the settings again and sign back in. XMPP uses what this
  // session already has (the Keychain/Keystore password, or the one typed at sign-in, which the
  // account menu's Reconnect uses too); Spacebar only with its saved token.
  const resume = (was: { xmpp: boolean; sb: boolean }) => {
    const set = settingsRef.current;
    sendCommand({ type: 'history_settings', keep: (set.history ?? 'keep') === 'keep' });
    sendCommand({ type: 'media_settings', any_site: (set.previews ?? 'any') === 'any' });
    sendCommand({ type: 'cache_settings', keep: (set.cache ?? 'keep') === 'keep' });
    sendCommand(callSettings(set));
    if (was.xmpp && sessionCreds) {
      const c = sessionCreds;
      if (c.useSaved || c.password) {
        sendCommand({ type: 'connect', jid: c.jid, password: c.password, server: c.server, remember_password: c.remember, use_saved_password: !!c.useSaved });
      }
    }
    if (was.sb) {
      const acct = sbSavedRef.current;
      if (acct?.remember) sbSignIn({ instance: acct.instance, login: acct.login, password: '', remember: true, useSaved: true });
      else sbDispatch({ t: 'notice', code: 'sb_resume', message: `Arkta restarted its connection service. Sign in to ${acct ? sideName(acct.instance) : 'Spacebar'} again.` });
    }
  };

  useEffect(() => {
    const offEv = subscribe((ev) => {
      if (ev.type === 'error' && ev.code === 'backend' && !crashed.current) {
        crashed.current = { xmpp: sRef.current.signedIn, sb: sbRef.current.signedIn };
      }
      if (ev.type === 'ready' && crashed.current && !previewMode) {
        const was = crashed.current;
        crashed.current = null;
        resume(was);
      }
      if (ev.type === 'sb_token_saved') {
        const c = sbCreds;
        let cur = sbSavedRef.current;
        // (Its password was just accepted: it is the account in use now.)
        if (c && !(cur && sameAccount(cur, c))) cur = withAccount(cur, { instance: c.instance, login: c.login, remember: false });
        if (cur) setSbSaved(patchAccount(cur, ev, { remember: ev.saved }));
        return;
      }
      if (ev.type === 'notification_click') {
        noticeClick.current(ev.platform, ev.target);
        return;
      }
      if (ev.type === 'call_action') {
        callAction.current(ev.action);
        return;
      }
      const mode = settingsRef.current.notify ?? 'text';
      if (isSbEvent(ev)) {
        const n = sbNotice(sbRef.current, ev, mode);
        if (n) notify(n);
        sbDispatch({ t: 'event', ev });
        return;
      }
      const xn = xmppNotice(sRef.current, ev, mode);
      if (xn) notify(xn);
      if (ev.type === 'password_saved') {
        // May arrive before or after `online`; match by address either way.
        const j = ev.jid.toLowerCase();
        const cur = savedRef.current;
        const c = sessionCreds;
        const base =
          cur && cur.jid.toLowerCase() === j
            ? cur
            : c && c.jid.toLowerCase() === j
              ? { jid: c.jid, server: c.server ?? '', remember: false }
              : null;
        if (base && base.remember !== ev.saved) setSaved({ ...base, remember: ev.saved });
        return;
      }
      dispatch({ t: 'event', ev });
    });
    const offAp = onGlobal('app:appearance', (d) => d?.appearance && setSystemTheme(d.appearance));
    snapshot().then((snap) => {
      // `linux` / `win32` in the design preview show those systems' layout and words.
      const os = snap.preview?.split(',').find((f) => f === 'linux' || f === 'win32') ?? snap.os;
      setDesktop(os);
      setOs(os);
      if (snap.appearance) setSystemTheme(snap.appearance);
      if (snap.settings) {
        const kept = { ...DEFAULT_SETTINGS, ...snap.settings };
        // The account it opens with says which of the two it is (Harmony had no side of its own before 0.6.4).
        if (kept.platform !== 'xmpp' && snap.sbAccount?.remember) kept.platform = sideOf(snap.sbAccount.instance);
        setSettings(kept);
      }
      // Before any sign-in below, so saved history is there when it finishes.
      if (!snap.preview && snap.backend) sendCommand({ type: 'history_settings', keep: ((snap.settings as Partial<Settings> | undefined)?.history ?? DEFAULT_SETTINGS.history) === 'keep' });
      if (!snap.preview && snap.backend) sendCommand({ type: 'media_settings', any_site: ((snap.settings as Partial<Settings> | undefined)?.previews ?? 'any') === 'any' });
      if (!snap.preview && snap.backend) sendCommand({ type: 'cache_settings', keep: ((snap.settings as Partial<Settings> | undefined)?.cache ?? 'keep') === 'keep' });
      if (!snap.preview && snap.backend) sendCommand(callSettings((snap.settings as Partial<Settings> | undefined) ?? {}));
      // Android: look for a new release (Settings › About; "Check when Arkta starts").
      const setNow = { ...DEFAULT_SETTINGS, ...(snap.settings as Partial<Settings> | undefined) };
      if (IS_MOBILE && !snap.preview && (setNow.updates ?? 'auto') === 'auto') {
        setTimeout(() => {
          updateCall('app:checkUpdate').then((a) => {
            if (!a.ok || !a.available) return;
            const n = { t: 'notice' as const, code: 'update', message: `Arkta ${a.version} is available. Tap to update.` };
            if (settingsRef.current.platform !== 'xmpp') sbDispatch(n);
            else dispatch(n);
          });
        }, 4000);
      }
      if (snap.account) setSaved(snap.account, false);
      if (snap.sbAccount) setSbSaved(snap.sbAccount, false);
      if (Array.isArray(snap.collapsed)) setCollapsed(snap.collapsed);
      setLoaded(true);
      const signInSaved = () => {
      // Spacebar sign-in token in the Keychain: sign in with it too.
      const sbAcct = snap.sbAccount;
      const sbUp = snap.sbState?.type === 'sb_state' && snap.sbState.state !== 'disconnected';
      if (sbAcct?.remember && snap.backend && !snap.preview && !sbUp) {
        setBoot(true);
        sbSignIn({ instance: sbAcct.instance, login: sbAcct.login, password: '', remember: true, useSaved: true });
      }
      // Password saved in the Keychain: sign straight in with it.
      const acct = snap.account;
      const alreadyUp = snap.state?.type === 'connection_state' && snap.state.state !== 'disconnected';
      if (acct?.remember && snap.backend && !snap.preview && !alreadyUp) {
        signIn({ jid: acct.jid, password: '', server: acct.server || undefined, remember: true, useSaved: true });
      }
      };
      // Nothing connects before the terms are accepted.
      if (setNow.terms === TERMS_VERSION) signInSaved();
      else begin.current = signInSaved;
      if (snap.preview) {
        previewMode = snap.preview;
        setPreview(snap.preview);
        if (snap.preview.includes('toolhover')) setPreviewHover('React 🎉');
        const pv = snap.preview;
        const sbPv = /(^|,)sb/.test(pv);
        setSettings({
          ...DEFAULT_SETTINGS,
          look: pv.includes('m3') ? 'm3' : 'arkta',
          mode: pv.includes('dark') ? 'dark' : pv.includes('light') ? 'light' : 'system',
          motion: pv.includes('reduced') ? 'reduced' : 'full',
          platform: pv.includes('harmony') ? 'harmony' : sbPv ? 'spacebar' : 'xmpp',
          ...(pv.includes('terms') ? {} : { terms: TERMS_VERSION }),
        });
        if (pv.includes('accounts')) setSbSaved({ instance: 'chat.example', login: 'mara@arkta.example', name: 'Mara', remember: true, others: [{ instance: 'harbour.example', login: 'mara@work.example', name: 'Mara (work)', remember: true }, { instance: HARMONY_HOST, login: 'mara@arkta.example', name: 'Mara', remember: true }] }, false);
        if (sbPv) sbDispatch({ t: 'replace', state: previewSbState(pv) });
        if (pv.includes('sbmenu')) setSbMenu(true);
        if (pv.includes('updnotice')) setTimeout(() => (sbPv ? sbDispatch : dispatch)({ t: 'notice', code: 'update', message: 'Arkta 0.4.0-alpha is available. Tap to update.' }), 3000);
        if (pv.includes('sbthreadshut')) setCollapsed(['t:31']);
        if (pv.includes('settings')) setSettingsOpen(pv.includes('plugset') ? 'plugins' : pv.includes('licset') ? 'licenses' : pv.includes('callset') ? 'calls' : pv.includes('account') ? 'account' : pv.includes('privacy') ? 'privacy' : pv.includes('about') ? 'about' : 'appearance');
        if (pv.includes('saved')) setSaved({ jid: 'mara@arkta.example', server: '', remember: true }, false);
        dispatch({ t: 'replace', state: previewState(snap.preview) });
        const m = /sheet(?:=([^,-]+))?/.exec(snap.preview);
        if (m) setSheet(m[1] === 'browse' ? { tab: 'browse' } : { tab: 'address', text: m[1] });
        if (snap.preview.includes('menu')) setAccount(true);
        if (pv.includes('xcallpage')) setTimeout(() => showCall.current(), 500);
        return;
      }
      if (snap.state && snap.state.type === 'connection_state') dispatch({ t: 'event', ev: snap.state });
      if (snap.sbState && snap.sbState.type === 'sb_state') sbDispatch({ t: 'event', ev: snap.sbState });
      sendCommand({ type: 'ping' });
      if (!snap.backend) dispatch({ t: 'loginError', message: 'The backend is not running. Build it with `cargo build --release` in backend/.' });
    });
    return () => {
      offEv();
      offAp();
    };
  }, []);

  // Auto-dismiss notices.
  useEffect(() => {
    for (const n of s.notices) {
      if (scheduled.current.has(n.id)) continue;
      scheduled.current.add(n.id);
      setTimeout(() => closeNotice(n.id), 7000);
    }
  }, [s.notices]);
  useEffect(() => {
    for (const n of sb.notices) {
      if (scheduled.current.has(n.id)) continue;
      scheduled.current.add(n.id);
      setTimeout(() => closeSbNotice(n.id), 7000);
    }
  }, [sb.notices]);

  /** Play a notice's exit animation, then remove it. */
  const closeNotice = useCallback((id: number) => {
    dispatch({ t: 'closing', id });
    setTimeout(() => dispatch({ t: 'dismiss', id }), MOTION.fast);
  }, []);
  const openUpdate = useCallback(() => setSettingsOpen('about'), []);
  const closeSbNotice = useCallback((id: number) => {
    sbDispatch({ t: 'closing', id });
    setTimeout(() => sbDispatch({ t: 'dismiss', id }), MOTION.fast);
  }, []);

  // Once signed in, remember this address (and server) for next time.
  useEffect(() => {
    if (s.conn !== 'online' || !sessionCreds || previewMode) return;
    const c = sessionCreds;
    const cur = savedRef.current;
    const sameAcct = cur && cur.jid.toLowerCase() === c.jid.toLowerCase();
    // `remember` turns true only when the backend reports the Keychain save.
    const remember = c.remember && !!sameAcct && cur!.remember;
    const next = { jid: c.jid, server: c.server ?? '', remember };
    if (!cur || cur.jid !== next.jid || cur.server !== next.server || cur.remember !== next.remember) setSaved(next);
  }, [s.conn]);

  // Once Spacebar is signed in, remember the instance and email or phone.
  useEffect(() => {
    if (sb.conn !== 'online' || !sbCreds || previewMode) return;
    const c = sbCreds;
    const cur = sbSavedRef.current;
    const next = nowUsing(cur, c, sb.me ? userName(sb.me) : undefined);
    if (next !== cur) setSbSaved(next);
    setAdding(false);
    // Nothing else needs the password now.
    sbCreds = { ...c, password: '' };
  }, [sb.conn]);

  const connRef = useRef(s.conn);
  connRef.current = s.conn;
  const me = bare(s.myJid || sessionCreds?.jid || '');
  const defaultNick = me.split('@')[0] || '';

  const signIn = useCallback((c: Creds) => {
    sessionCreds = c;
    dispatch({ t: 'signin' });
    send({
      type: 'connect',
      jid: c.jid,
      password: c.password,
      server: c.server,
      remember_password: c.remember,
      use_saved_password: !!c.useSaved,
    }).then((ok) => {
      if (!ok) dispatch({ t: 'loginError', message: 'Could not reach the backend process.' });
    });
  }, []);

  const sbSignIn = useCallback((c: SbCreds) => {
    sbCreds = c;
    sbDispatch({ t: 'signin' });
    send({ type: 'sb_connect', instance: c.instance, login: c.login, password: c.password, remember: c.remember, use_saved: !!c.useSaved }).then((ok) => {
      if (!ok) sbDispatch({ t: 'loginError', message: 'Could not reach the backend process.' });
    });
  }, []);

  /** Leave this account signed in (its token stays saved) and show the sign-in page for another. */
  const sbAdd = useCallback(() => {
    send({ type: 'sb_disconnect' });
    sbCreds = null;
    setSbMenu(false);
    setSettingsOpen(null);
    setAdding(true);
    updateSettings({ ...settingsRef.current, platform: sideOf(sbRef.current.instance) });
    sbDispatch({ t: 'signout' });
  }, []);

  // Going to another platform or account: the screen fades to a plain cover, the change happens under
  // it, and it clears once the new screen (its pictures included) is there. Swapped in the open, the
  // old screen vanished, the bars changed colour and the new one was built in view.
  const [cover, setCover] = useState<{ to: 'app' | 'login'; name: string; state: 'in' | 'hold' | 'out' } | null>(null);
  const crossing = useRef(false);
  const cross = useCallback((to: 'app' | 'login', name: string, run: () => void) => {
    if (crossing.current) return;
    crossing.current = true;
    setCover({ to, name, state: 'in' });
    setTimeout(() => {
      veil.up = true;
      run();
      setCover({ to, name, state: 'hold' });
    }, COVER_IN);
  }, []);

  const sbUse = useCallback((a: Pick<SavedSbAccount, 'instance' | 'login'>) => {
    setSbMenu(false);
    setSettingsOpen(null);
    sbDispatch({ t: 'signout' });
    if (previewMode) return;
    setBoot(true);
    sbSignIn({ instance: a.instance, login: a.login, password: '', remember: true, useSaved: true });
  }, []);

  const sbUseCovered = useCallback((a: Pick<SavedSbAccount, 'instance' | 'login'>) => cross('app', sideName(a.instance), () => sbUse(a)), []);
  const sbAddCovered = useCallback(() => cross('login', '', sbAdd), []);

  const sbSignOut = useCallback(() => {
    // Ends the session on the instance and removes the saved token; the
    // instance and email or phone stay filled in.
    send({ type: 'sb_disconnect', forget: true });
    const acct = sbSavedRef.current;
    if (acct) setSbSaved({ ...acct, remember: false });
    sbCreds = null;
    setSbMenu(false);
    setSettingsOpen(null);
    sbDispatch({ t: 'signout' });
  }, []);

  // The account was disabled or deleted: nothing of it stays here.
  const closed = sb.done.sb_account_closed ?? 0;
  useEffect(() => {
    if (!closed || previewMode) return;
    const acct = sbSavedRef.current;
    sbSignOut();
    if (acct) setSbSaved(dropAccount(acct));
  }, [closed]);

  const sbOpen = useCallback(
    (id: string) => {
      sbDispatch({ t: 'open', id });
      if (!sb.chans[id]?.loaded) {
        sbDispatch({ t: 'loading', id });
        send({ type: 'sb_history', channel_id: id });
        if (previewMode) {
          const ev = previewMode.includes('sblive') ? previewHistory(id, null, Object.values(sb.users).slice(0, 5)) : ({ type: 'sb_history', channel_id: id, messages: [], complete: true } as BackendEvent);
          setTimeout(() => sbDispatch({ t: 'event', ev }), previewMode.includes('sbfast') ? 90 : 500);
        }
      }
    },
    [sb.chans]
  );

  const sbView = useCallback(
    (id: string) => {
      // Phones show the server's channel list; desktops reopen its last channel.
      sbDispatch({ t: 'view', id, stay: compact });
      const last = sb.lastIn[id];
      if (!compact && last && !sb.chans[last]?.loaded) {
        sbDispatch({ t: 'loading', id: last });
        send({ type: 'sb_history', channel_id: last });
      }
    },
    [sb.lastIn, sb.chans, compact]
  );

  // A channel opened from elsewhere (a profile's "Message" button) still
  // needs its history.
  useEffect(() => {
    const id = sb.active;
    if (!id || sb.chans[id]?.loaded || sb.chans[id]?.loading) return;
    sbDispatch({ t: 'loading', id });
    send({ type: 'sb_history', channel_id: id });
    if (previewMode) {
      const ev = previewMode.includes('sblive') ? previewHistory(id, null, Object.values(sb.users).slice(0, 5)) : ({ type: 'sb_history', channel_id: id, messages: [], complete: true } as BackendEvent);
      setTimeout(() => sbDispatch({ t: 'event', ev }), previewMode.includes('sbfast') ? 90 : 400);
    }
  }, [sb.active, !!sb.active && !!sb.chans[sb.active]?.loaded]);

  const sbCommand = useCallback(
    (c: Command) => {
      if (previewMode) {
        // Canned answers so the preview's panels and sheets fill in.
        const ev = previewSbAnswer(c, sb);
        const evs = ev ? (Array.isArray(ev) ? ev : [ev]) : [];
        evs.forEach((e, i) => setTimeout(() => sbDispatch({ t: 'event', ev: e }), 350 + i * 120));
        return;
      }
      send(c);
    },
    [sb]
  );

  const sbOlder = useCallback(() => {
    const id = sb.active;
    if (!id) return;
    const first = sb.chans[id]?.messages.find((m) => m.id)?.id;
    sbDispatch({ t: 'loading', id });
    send({ type: 'sb_history', channel_id: id, before: first });
    if (previewMode.includes('sblive') && first) {
      const ev = previewHistory(id, first, Object.values(sb.users).slice(0, 5));
      setTimeout(() => sbDispatch({ t: 'event', ev }), previewMode.includes('sbfast') ? 60 : 250);
    } else if (previewMode && first) {
      // Design preview: older pages of made-up messages, six pages deep.
      const old = sb.chans[id]?.messages[0];
      const author = old?.author ?? { id: '1', username: 'earlier' };
      const start = BigInt(first);
      const page = Array.from({ length: 50 }, (_, i) => {
        const k = 50 - i;
        const mid = String(start - BigInt(k));
        return { id: mid, channel_id: id, author, content: `Earlier message ${mid.slice(-4)}`, timestamp: (old?.ts ?? Date.now()) - k * 60000, edited: false, attachments: [], own: false };
      });
      const pages = sb.chans[id]?.messages.length ?? 0;
      const ev: BackendEvent = { type: 'sb_history', channel_id: id, before: first, messages: page, complete: pages > 250 };
      setTimeout(() => sbDispatch({ t: 'event', ev }), 700);
    }
  }, [sb.active, sb.chans]);

  const sbSend = useCallback(
    (body: string, replyTo?: SbMsg) => {
      const channel = sb.active;
      if (!channel || !sb.me) return;
      const key = `c${Date.now()}-${nextSeq()}`;
      const reply = replyTo?.id ? { id: replyTo.id, author: replyTo.author, content: replyTo.content.slice(0, 200) } : null;
      sbDispatch({
        t: 'outgoing',
        channel,
        msg: { key, author: sb.me, own: true, content: body, ts: Date.now(), edited: false, attachments: [], status: 'pending', reply },
      });
      send({ type: 'sb_send', channel_id: channel, body, client_id: key, ...(replyTo?.id ? { reply_to: replyTo.id } : {}) }).then((ok) => !ok && sbDispatch({ t: 'failed', key }));
      if (previewMode) {
        const ev: Extract<BackendEvent, { type: 'sb_message' }> = {
          type: 'sb_message',
          client_id: key,
          message: { id: String(BigInt(Date.now() - 1420070400000) << 22n), channel_id: channel, author: sb.me, content: body, timestamp: Date.now(), edited: false, attachments: [], own: true, kind: reply ? 19 : 0, reply },
        };
        // Like a real instance: the live copy first, then the answer to the send.
        setTimeout(() => sbDispatch({ t: 'event', ev: { ...ev, client_id: undefined } }), 190);
        setTimeout(() => sbDispatch({ t: 'event', ev }), 280);
      }
    },
    [sb.active, sb.me]
  );

  const platform: Platform = settings.platform;
  // Spacebar and Harmony share one connection: which of the two is signed in now.
  const sbSide: SbSide | null = sb.signedIn ? sideOf(sb.instance) : null;
  // The event subscription is set up once; these keep it reading current state.
  const sRef = useRef(s);
  sRef.current = s;
  const sbRef = useRef(sb);
  sbRef.current = sb;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  // Dock badge: everything that pings you, on both sides.
  const sbPings = sb.signedIn ? sb.guilds.reduce((n, g) => n + mentionsIn(sb, g.id), mentionsIn(sb, HOME)) : 0;
  const dockCount = (s.signedIn ? xmppPings(s) : 0) + sbPings;
  useEffect(() => {
    setBadge(dockCount);
  }, [dockCount]);
  /** What pings you on XMPP (DMs, your nick in rooms, contact requests, invites), for the dot on Spacebar's "XMPP" switch. */
  const xmppUnread = s.signedIn ? xmppPings(s) : 0;
  const xmppShowing = platform === 'xmpp' && s.signedIn;
  useEffect(() => {
    dispatch({ t: 'visible', on: xmppShowing });
  }, [xmppShowing]);
  const sbShowing = platform !== 'xmpp' && sbSide === platform;
  // A saved sign-in is on its way: neither the app nor the sign-in page yet.
  const opening = boot && platform !== 'xmpp' && sb.busy && !sb.signedIn && !sb.loginError;
  const covered = cover?.state === 'hold';
  useEffect(() => {
    if (!covered || opening) return;
    // What the last session kept arrives in one go, pictures last: they get a moment to be drawn.
    const t = setTimeout(
      () => {
        veil.up = false;
        crossing.current = false;
        setCover((c) => c && { ...c, state: 'out' });
        setTimeout(() => setCover((c) => (c?.state === 'out' ? null : c)), COVER_OUT);
      },
      sbShowing ? 180 : 60
    );
    return () => clearTimeout(t);
  }, [covered, opening]);
  useEffect(() => {
    sbDispatch({ t: 'visible', on: sbShowing });
  }, [sbShowing]);
  const onLogin = platform !== 'xmpp' ? !sbShowing && !opening : !s.signedIn;
  // The page an attempt to sign in was made from: its progress and errors show only there.
  const loginFrom = useRef<Platform | null>(null);
  const setPlatform = (p: Platform) => {
    setAccount(false);
    setSbMenu(false);
    const show = () => {
      setAdding(false);
      updateSettings({ ...settingsRef.current, platform: p });
    };
    const at = sb.signedIn ? sb.instance : sb.busy ? sbCreds?.instance : null;
    const there = p === 'xmpp' ? s.signedIn : !!at && sideOf(at) === p;
    // Another connection: sign in with the account used last there, if it can without a password.
    const acct = p === 'xmpp' || there ? undefined : accountsOn(sbSavedRef.current, p).find((a) => a.remember);
    // From one sign-in form to another only the form changes.
    if (!acct && !there && onLogin) return show();
    if (!acct) return cross(there ? 'app' : 'login', SIDE_NAME[p], show);
    const go = () => {
      show();
      loginFrom.current = p;
      if (previewMode) sbDispatch({ t: 'replace', state: previewSbState(p) });
      else sbUse(acct);
    };
    const start = () => cross('app', SIDE_NAME[p], go);
    if (sb.call) setConfirm({ title: `Switch to ${SIDE_NAME[p]}?`, body: `You're in a call on ${sideName(sb.instance)}. Switching ends it.`, action: 'Switch', safe: true, run: start });
    else start();
  };
  // Signed in from the page of the other side (Harmony's address typed as a Spacebar instance): go where the account is.
  useEffect(() => {
    if (!sbSide) return;
    if (loginFrom.current && loginFrom.current === platform && sbSide !== platform) updateSettings({ ...settingsRef.current, platform: sbSide });
    loginFrom.current = null;
  }, [sbSide]);
  const sbReady = (['spacebar', 'harmony'] as const).filter((p) => sbSide === p || accountsOn(sbSaved, p).some((a) => a.remember));
  const xmppReady = s.signedIn || !!saved?.remember;
  // The rail's buttons: where you have an account, and XMPP when there is nothing else.
  const railIds = (['xmpp', 'spacebar', 'harmony'] as const).filter((p) => p !== platform && (p === 'xmpp' ? xmppReady || !sbReady.some((x) => x !== platform) : sbReady.includes(p))).join(' ');
  const railSides = useMemo<SideLink[]>(() => (railIds ? railIds.split(' ') : []).map((p) => ({ id: p as Platform, unread: p === 'xmpp' && xmppUnread > 0 })), [railIds, xmppUnread > 0]);
  const lastSb: SbSide = sbSide ?? (sbSaved ? sideOf(sbSaved.instance) : 'spacebar');
  const sideLink = useMemo<SideLink>(() => ({ id: lastSb, unread: sbPings > 0 }), [lastSb, sbPings > 0]);
  const sbName = SIDE_NAME[platform === 'xmpp' ? lastSb : platform];

  const signOut = useCallback(() => {
    send({ type: 'disconnect' });
    // Signing out also removes the saved password; the address stays filled in.
    const acct = savedRef.current;
    if (acct) {
      send({ type: 'forget_password', jid: acct.jid });
      setSaved({ ...acct, remember: false });
    }
    sessionCreds = null;
    wantPresence.current = null;
    setAccount(false);
    setSettingsOpen(null);
    dispatch({ t: 'signout' });
  }, []);

  const open = useCallback(
    (id: string, kind: 'dm' | 'room') => {
      // An address we already know as a room always opens as a room.
      const k = s.rooms[id] ? 'room' : kind;
      dispatch({ t: 'open', id, kind: k });
      if (k === 'dm' && !isPm(id) && !(id in s.avatars)) send({ type: 'get_avatar', jid: id });
    },
    [s.avatars, s.rooms]
  );

  // A clicked desktop notification: show its side and open the conversation.
  const noticeClick = useRef<(platform: 'xmpp' | 'spacebar', target: string) => void>(() => {});
  noticeClick.current = (where, target) => {
    if (where === 'spacebar') {
      if (!sbSide) return;
      if (platform !== sbSide) setPlatform(sbSide);
      sbOpen(target);
    } else {
      if (!s.signedIn) return;
      if (platform !== 'xmpp') setPlatform('xmpp');
      open(target, s.rooms[target] ? 'room' : 'dm');
    }
  };

  // Calls, on either platform (calls.tsx).
  const audio = { input: settings.voiceInput, output: settings.voiceOutput, volumes: readVolumes(settings.volumes) };
  const setAudio = (a: { input?: string; output?: string }) => updateSettings({ ...settingsRef.current, voiceInput: a.input, voiceOutput: a.output });
  const xCommand = (c: Command) => {
    if (previewMode) for (const [ev, ms] of previewCall(c, s)) fake(ev, ms);
    else send(c);
  };
  const calls = useCalls({
    s,
    sb,
    dispatch,
    sbDispatch,
    command: xCommand,
    sbCommand: (c) => sbCommand(c),
    audio,
    sounds: (settings.sounds ?? 'on') === 'on',
    notifyMode: settings.notify ?? 'text',
    notify,
    show: (where, target) => noticeClick.current(where, target),
  });
  const callAction = useRef<(a: 'answer' | 'decline') => void>(() => {});
  callAction.current = (a) => (a === 'answer' ? calls.answer() : calls.decline());
  const callP = usePresence(calls.open);
  const showCall = useRef(() => {});
  showCall.current = () => calls.setOpen(true);
  const xBar = (strip: boolean) => <XCallBar s={s} ctl={calls.ctl} onOpen={() => calls.setOpen(true)} strip={strip} />;
  // The bar of a Spacebar call, seen from the XMPP side: a tap goes to where the call is.
  const sbBar = (strip: boolean) => (sb.signedIn ? <CallBar s={sb} ctl={calls.sbCtl} strip={strip} onOpen={() => sbSide && setPlatform(sbSide)} /> : null);

  const join = useCallback((room: string, nick: string, password?: string, remember = false, savePassword = false) => {
    // Offline (not reconnecting), a join could only fail: say so instead of spinning.
    if (!previewMode && connRef.current === 'disconnected') {
      dispatch({ t: 'notice', code: 'not_connected', message: 'You are offline. Reconnect from the account menu, then join.' });
      return;
    }
    dispatch({ t: 'joining', room, nick, password });
    dispatch({ t: 'open', id: room, kind: 'room' });
    send({ type: 'join_room', room, nick, password, remember, save_password: savePassword && !!password });
    if (previewMode) fake({ type: 'room_state', room, state: 'joined', nick }, 900);
  }, []);

  const leave = useCallback((room: string, forget: boolean) => {
    send({ type: 'leave_room', room, forget });
    dispatch({ t: 'leave', room, forget });
    if (previewMode) fake({ type: 'room_state', room, state: 'left' }, 300);
  }, []);

  const lookup = useCallback((jid: string, id: string) => {
    dispatch({ t: 'lookup', id, jid });
    send({ type: 'resolve_address', jid, request_id: id });
    if (previewMode) fake({ type: 'address_info', ...previewResolve(jid, id) });
  }, []);

  const browse = useCallback((service: string) => {
    dispatch({ t: 'browse', service });
    send({ type: 'discover_rooms', service });
    if (previewMode) fake({ type: 'room_directory', service, items: previewDirectory(service) }, 700);
  }, []);

  const openSheet = useCallback(
    (req: SheetReq) => {
      setSheet(req);
      // Discovery normally runs after login; ask again if it has not answered.
      if (s.roomServices === null && s.conn === 'online') send({ type: 'discover_rooms' });
    },
    [s.roomServices, s.conn]
  );

  // XEP-0085: "composing" at most every 10 s while typing, "paused" after 5 s
  // without a keystroke, "active" when the box is emptied. Sending a message
  // carries "active" itself.
  const stopTyping = (state: 'paused' | 'active' | null) => {
    const t = typingOut.current;
    if (t.timer) clearTimeout(t.timer);
    if (t.to && state) send({ type: 'chat_state', to: t.to, state });
    typingOut.current = { to: '', at: 0, timer: null };
  };
  const onComposerInput = useCallback(
    (v: string) => {
      const to = s.active;
      if (!to || s.chats[to]?.kind === 'room' || s.rooms[to] || isPm(to) || s.conn !== 'online') return;
      const t = typingOut.current;
      if (t.to && t.to !== to) stopTyping('paused');
      if (!v.trim()) {
        stopTyping(typingOut.current.to ? 'active' : null);
        return;
      }
      const now = Date.now();
      const cur = typingOut.current;
      if (cur.to !== to || now - cur.at > 10000) {
        send({ type: 'chat_state', to, state: 'composing' });
        cur.to = to;
        cur.at = now;
      }
      if (cur.timer) clearTimeout(cur.timer);
      cur.timer = setTimeout(() => stopTyping('paused'), 5000);
    },
    [s.active, s.chats, s.rooms, s.conn]
  );
  // Leaving a conversation mid-sentence: tell them you stopped.
  useEffect(() => () => stopTyping('paused'), [s.active]);
  // Typing notices nobody followed up expire.
  const anyTyping = Object.keys(s.typing).length > 0;
  useEffect(() => {
    if (!anyTyping) return;
    const t = setInterval(() => dispatch({ t: 'tick', now: Date.now() }), 5000);
    return () => clearInterval(t);
  }, [anyTyping]);

  const loadHistory = useCallback(
    (jid: string, older: boolean) => {
      const h = s.chats[jid]?.history;
      if (h?.loading) return;
      dispatch({ t: 'historyLoading', id: jid });
      if (previewMode) {
        fake({ type: 'history', jid, before: h?.oldest ?? null, messages: [], complete: true }, 600);
        return;
      }
      send({ type: 'load_history', jid, before: older ? h?.oldest ?? null : null });
    },
    [s.chats]
  );
  // A conversation opened with nothing in it: fetch its latest history page.
  // Rooms only when they keep an archive and you're in them.
  useEffect(() => {
    const id = s.active;
    // Private room conversations have no archive of their own.
    if (!id || s.conn !== 'online' || isPm(id)) return;
    const c = s.chats[id];
    // Saved history (from this computer) still asks the server for what's new.
    if (c?.history || (c && c.messages.some((m) => !m.cached))) return;
    const r = s.rooms[id];
    if (r && !(r.status === 'joined' && r.info?.archived)) return;
    loadHistory(id, false);
  }, [s.active, s.conn, s.rooms[s.active ?? '']?.status, s.rooms[s.active ?? '']?.info?.archived]);

  // Once per time online (the backend tidies status text, so comparing again could loop).
  const presenceSynced = useRef(false);
  useEffect(() => {
    if (s.conn !== 'online') {
      presenceSynced.current = false;
      return;
    }
    const w = wantPresence.current;
    if (presenceSynced.current || !w) return;
    presenceSynced.current = true;
    if (w.show !== s.myShow || w.status !== s.myStatus) send({ type: 'set_presence', show: w.show, status: w.status });
  }, [s.conn, s.myShow, s.myStatus]);

  const sendMsg = useCallback(
    (body: string, replyMsg?: Msg | null) => {
      const chat = s.active;
      if (!chat) return;
      if (typingOut.current.timer) clearTimeout(typingOut.current.timer);
      typingOut.current = { to: '', at: 0, timer: null };
      const kind = s.chats[chat]?.kind ?? 'dm';
      const key = `c${Date.now()}-${nextSeq()}`;
      const reply = replyMsg ? replyTo(replyMsg, kind, chat, s.myJid) : null;
      dispatch({
        t: 'outgoing',
        chat,
        msg: {
          key,
          sender: kind === 'room' ? s.rooms[chat]?.nick ?? defaultNick : me,
          own: true,
          body,
          ts: Date.now(),
          status: 'pending',
          reply: reply ? { id: reply.id, to: reply.to } : null,
        },
      });
      const extra = reply ? { reply } : {};
      const cmd: Command =
        kind === 'room'
          ? { type: 'send_room_message', room: chat, body, client_id: key, ...extra }
          : { type: 'send_message', to: chat, body, client_id: key, ...extra };
      send(cmd).then((ok) => !ok && dispatch({ t: 'failed', key }));
      if (previewMode) fake(kind === 'room' ? { type: 'room_message', room: chat, nick: s.rooms[chat]?.nick ?? defaultNick, body, client_id: key, timestamp: Date.now(), own: true, delayed: false, id: key, sid: `s-${key}` } : { type: 'message_sent', id: key, client_id: key, to: chat, body, timestamp: Date.now() }, 500);
    },
    [s.active, s.chats, s.rooms, s.myJid, me, defaultNick]
  );

  // Correct your last message (XEP-0308). It changes here at once; the room's
  // echo of the correction applies the same text again.
  const editMsg = useCallback(
    (m: Msg, body: string) => {
      const chat = s.active;
      if (!chat || !m.id) return;
      const kind = s.chats[chat]?.kind ?? 'dm';
      const reply = m.reply ? { reply: { id: m.reply.id, to: m.reply.to ?? undefined } } : {};
      const key = `e${Date.now()}-${nextSeq()}`;
      dispatch({ t: 'edit', key: m.key, body });
      const cmd: Command =
        kind === 'room'
          ? { type: 'send_room_message', room: chat, body, client_id: key, replace: m.id, ...reply }
          : { type: 'send_message', to: chat, body, client_id: key, replace: m.id, ...reply };
      send(cmd).then((ok) => !ok && dispatch({ t: 'notice', code: 'send_failed', message: 'Your correction was not sent.' }));
    },
    [s.active, s.chats]
  );

  // Reactions (XEP-0444): your full set goes out; it shows at once.
  const reactTo = useCallback(
    (m: Msg, emojis: string[]) => {
      const chat = s.active;
      if (!chat) return;
      const room = s.chats[chat]?.kind === 'room';
      const id = refId(m, room);
      if (!id) return;
      dispatch({ t: 'react', chat, key: m.key, emojis });
      send({ type: 'send_reaction', to: chat, room, id, emojis });
    },
    [s.active, s.chats]
  );

  // Delete one of your messages for everyone (XEP-0424), after asking.
  const retractMsg = useCallback(
    (m: Msg) => {
      const chat = s.active;
      if (!chat) return;
      const room = s.chats[chat]?.kind === 'room';
      const id = refId(m, room);
      if (!id) return;
      setConfirm({
        title: 'Delete for everyone?',
        body: 'Their apps remove it if they support deleting messages; older apps keep showing it. Servers that already stored it may keep a copy.',
        action: 'Delete',
        icon: 'trash',
        run: () => {
          dispatch({ t: 'retract', key: m.key });
          send({ type: 'retract', to: chat, room, id });
        },
      });
    },
    [s.active, s.chats]
  );

  // Shared pictures: fetched by the backend (https only, up to 10 MB).
  const loadMedia = useCallback((url: string) => {
    dispatch({ t: 'mediaLoading', key: url });
    send({ type: 'get_media', key: url, url });
    if (previewMode) fake({ type: 'media', key: url, data: null }, 500);
  }, []);
  const mediaAuto = useCallback(
    (m: Msg, url: string) => {
      const chat = s.active ?? '';
      const own = bare(s.myJid).split('@')[1] ?? '';
      if (s.chats[chat]?.kind === 'room') return mediaAutoload(url, { own, roomService: chat.split('@')[1] });
      if (isPm(chat)) return mediaAutoload(url, { own, roomService: chat.split('/')[0].split('@')[1] });
      return mediaAutoload(url, { own, sender: m.own ? own : m.sender.split('@')[1] });
    },
    [s.active, s.chats, s.myJid]
  );

  // Share a file (XEP-0363): the host's dialog picks it and sends it to the backend.
  const attachFile = useCallback(
    async (draft: string) => {
      const chat = s.active;
      if (!chat) return;
      const room = s.chats[chat]?.kind === 'room';
      const key = `f${Date.now()}-${nextSeq()}`;
      const sender = room ? s.rooms[chat]?.nick ?? defaultNick : me;
      const outgoing = (name: string, size: number) => {
        if (draft) dispatch({ t: 'outgoing', chat, msg: { key: `${key}-c`, sender, own: true, body: draft, ts: Date.now(), status: 'pending' } });
        dispatch({ t: 'outgoing', chat, msg: { key, sender, own: true, body: '', ts: Date.now() + 1, status: 'pending', attachment: { url: '', name, size } } });
      };
      if (previewMode) {
        outgoing('notes.pdf', 48213);
        return;
      }
      const f = await pickXmppFile({ to: chat, room, body: draft, client_id: key });
      if (!f) return;
      if (f.size < 0) {
        dispatch({ t: 'notice', code: 'upload_failed', message: 'Arkta can send files up to 100 MB.' });
        return;
      }
      outgoing(f.filename, f.size);
    },
    [s.active, s.chats, s.rooms, me, defaultNick]
  );

  // Room moderation (XEP-0045): removing and banning ask first.
  const moderate = useCallback((room: string, nick: string, action: ModAction) => {
    const go = () => send({ type: 'moderate', room, nick, action });
    if (action === 'kick') {
      setConfirm({ title: `Remove ${nick}?`, body: `${nick} leaves the room now. They can join again unless the room is members-only.`, action: 'Remove', icon: 'door', run: go });
    } else if (action === 'ban') {
      setConfirm({ title: `Ban ${nick}?`, body: `${nick} leaves the room and can't join again until an owner or admin lifts the ban.`, action: 'Ban', icon: 'ban', run: go });
    } else {
      go();
    }
  }, []);

  const rooms = useMemo(() => buildRows(s, 'room', query), [s, query]);
  const people = useMemo(() => buildRows(s, 'dm', query), [s, query]);

  // Its colours go over the ones from App.css. Once set they stay, so going back sets Arkta's own again.
  const skinned = useRef(false);
  useEffect(() => {
    if (!loaded || (!skinColors && !skinned.current)) return;
    skinned.current = true;
    lynx.getElementById('arkta-root').setProperty(skinColors ? themeVars(skinColors, settings.look, mode) : BASE_VARS[theme]);
  }, [loaded, skinColors, theme]);
  const toggleTheme = () => updateSettings({ ...settings, mode: mode === 'dark' ? 'light' : 'dark' });

  // Phones: a new chat opens without its details panel.
  useEffect(() => setMobileDetails(false), [s.active]);
  // A 1:1 chat opens: its OMEMO state (and a lookup of the contact's devices).
  useEffect(() => {
    const id = s.active;
    if (!id || s.conn !== 'online' || s.chats[id]?.kind === 'room' || s.rooms[id] || isPm(id)) return;
    send({ type: 'omemo_chat', jid: id });
  }, [s.active, s.conn]);
  // Design preview on a phone: `list` starts on the lists, `details` opens the details panel.
  useEffect(() => {
    const flags = preview.split(',');
    if (flags.includes('list')) {
      const t = setTimeout(() => {
        dispatch({ t: 'close' });
        sbDispatch({ t: 'close' });
      }, 400);
      return () => clearTimeout(t);
    }
    if (flags.includes('details')) {
      const t = setTimeout(() => setMobileDetails(true), 600);
      return () => clearTimeout(t);
    }
    if (flags.includes('omemo')) {
      const t = setTimeout(() => setOmemoFor('theo@arkta.example'), 600);
      return () => clearTimeout(t);
    }
  }, [preview]);

  // Phones: the system back button/gesture closes whatever is on top, then
  // leaves the chat for the list; at the list it leaves the app (the host does that).
  const sbBack = useRef<{ can: boolean; go: () => void }>({ can: false, go: () => {} });
  const [sbCanBack, setSbCanBack] = useState(false);
  const [sbInChat, setSbInChat] = useState(false);
  const xmppScreen = platform === 'xmpp' && s.signedIn;
  const menuOpen = useBacks();
  const canGoBack =
    menuOpen ||
    !!viewing ||
    calls.open ||
    !!confirm ||
    !!omemoFor ||
    settingsOpen !== null ||
    !!sheet ||
    account ||
    sbMenu ||
    (xmppScreen ? compact && !!s.active : sbShowing && sbCanBack);
  const goBack = useRef<() => void>(() => {});
  goBack.current = () => {
    if (closeLastBack()) return;
    if (viewing) setViewing(null);
    else if (calls.open) calls.setOpen(false);
    else if (confirm) setConfirm(null);
    else if (omemoFor) setOmemoFor(null);
    else if (settingsOpen !== null) setSettingsOpen(null);
    else if (sheet) setSheet(null);
    else if (account) setAccount(false);
    else if (sbMenu) setSbMenu(false);
    else if (xmppScreen) {
      if (mobileDetails) setMobileDetails(false);
      else if (compact && s.active) dispatch({ t: 'close' });
    } else if (sbBack.current.can) sbBack.current.go();
  };
  useEffect(() => {
    if (IS_MOBILE) setBackState(canGoBack);
  }, [canGoBack]);
  useEffect(() => (IS_MOBILE ? onGlobal('app:back', () => goBack.current()) : undefined), []);

  // Phones: status and navigation bars match the screen behind them (the
  // canvas in a chat, the chrome on the lists).
  const inChat = compact && (platform !== 'xmpp' ? sbShowing && sbInChat : s.signedIn && !!s.active);
  const barColor = inChat || onLogin ? palette.canvas : palette.ring;
  useEffect(() => {
    // Not before the settings are here: until then the window keeps the colour the host picked from them.
    if (IS_MOBILE && loaded) setSystemBars(mode === 'dark', barColor);
  }, [mode, barColor, loaded]);
  // The app draws behind the bars (Android sends their sizes, and the keyboard's): a strip in the
  // list's colour under each bar, and over it the chat's colour, which slides with the chat.
  const [insets, setInsets] = useState<Insets>(NO_INSETS);
  useEffect(() => {
    if (!IS_MOBILE) return;
    let live = true;
    void getInsets().then((i) => live && setInsets(i));
    const off = onGlobal('app:insets', (d) => setInsets(insetsOf(d)));
    return () => {
      live = false;
      off();
    };
  }, []);
  // A chat opened by a swipe is already in place: its strips appear without sliding in.
  const fillEnters = useMemo(() => {
    const enters = !barEnter.skip;
    barEnter.skip = false;
    return enters;
  }, [inChat]);
  const topFill = useMainThreadRef<MainThread.Element | null>(null);
  const bottomFill = useMainThreadRef<MainThread.Element | null>(null);
  const fills = useMemo<BarFills>(() => ({ top: topFill, bottom: bottomFill }), []);
  const strip = (h: number, ref: typeof topFill) =>
    h > 0 ? (
      <view className="SysBar" style={{ height: `${h}px`, backgroundColor: onLogin ? palette.canvas : palette.ring }}>
        {/* The chat's part: in place over a chat, waiting off to the right otherwise (a swipe from the list pulls it in). */}
        {!onLogin ? (
          <view
            main-thread:ref={ref}
            className={`SysBarFill ${inChat && fillEnters ? mo('enter-page') : ''}`}
            style={{ backgroundColor: palette.canvas, transform: `translateX(${inChat ? 0 : width}px)`, transition: SLIDE }}
          />
        ) : null}
        <Backdrop />
        {/* Settings fill a phone's screen: the bars go with the page, not with the dimmed app behind it. */}
        {compact && settingsP.mounted ? (
          <view className={`SysBarFill ${mo(settingsP.state === 'exit' ? 'exit-fade' : 'enter-fade')}`} style={{ backgroundColor: palette.ring }}>
            {settingsPageP.mounted ? <view className={`SysBarFill ${settingsPageP.state === 'exit' ? mo('exit-page') : settingsAt.slide ? mo('enter-page') : ''}`} style={{ backgroundColor: palette.canvas }} /> : null}
          </view>
        ) : null}
        {ref === bottomFill ? <BarSheets /> : null}
      </view>
    ) : null;
  const phoneFrame = !IS_MOBILE && preview.split(',').includes('phone');

  const layout = (e: any) => {
    const w = e?.detail?.width;
    if (typeof w === 'number' && Math.abs(w - width) > 1) setWidth(w);
    const h = e?.detail?.height;
    if (typeof h === 'number' && Math.abs(h - height) > 1) setHeight(h);
  };

  const callSheet = callP.mounted ? <XCallSheet s={s} sb={sb} ctl={calls.ctl} audio={audio} exiting={callP.state === 'exit'} onAudio={setAudio} onClose={() => calls.setOpen(false)} command={xCommand} sbCommand={sbCommand} /> : null;
  const onSettingsList = (list: boolean, slide: boolean) => setSettingsAt({ list, slide });
  const settingsSheet = settingsP.mounted ? (
    <SettingsSheet
      exiting={settingsP.state === 'exit'}
      initialPage={lastSettingsPage.current}
      onList={onSettingsList}
      settings={settings}
      mode={mode}
          chosenMode={chosenMode}
      onChange={updateSettings}
      onClose={() => setSettingsOpen(null)}
      me={me}
      avatar={s.avatars[me]}
      conn={s.conn}
      backendVersion={s.backendVersion}
      onPhoto={() => {
        if (!previewMode) pickAvatar();
      }}
      onSignOut={() => askXmppOut()}
      passwordSaved={!!saved?.remember && saved.jid.toLowerCase() === me.toLowerCase()}
      onForgetPassword={() => {
        const acct = savedRef.current;
        if (!acct) return;
        send({ type: 'forget_password', jid: acct.jid });
        // Optimistic; the backend confirms with `password_saved`.
        setSaved({ ...acct, remember: false });
        if (sessionCreds) sessionCreds = { ...sessionCreds, remember: false };
      }}
      sbName={sbName}
      sb={
        sb.signedIn
          ? {
              s: sb,
              command: sbCommand,
              act: sbDispatch,
              saved: sbSaved,
              onForget: () => {
                const acct = sbSavedRef.current;
                if (!acct) return;
                send({ type: 'sb_forget_token', instance: acct.instance, login: acct.login });
                setSbSaved({ ...acct, remember: false });
                if (sbCreds) sbCreds = { ...sbCreds, remember: false };
              },
              onSignOut: () => askSbOut(),
              onUse: sbUseCovered,
              onRemove: (a) => {
                const acct = sbSavedRef.current;
                send({ type: 'sb_forget_token', instance: a.instance, login: a.login });
                if (acct) setSbSaved(patchAccount(acct, a, { remember: false }));
              },
              onAdd: sbAddCovered,
            }
          : null
      }
      audio={audio}
      devices={sb.voiceDevices}
      onAudio={setAudio}
      onDevices={() => sbCommand({ type: 'sb_voice_devices' })}
      cacheBytes={sb.cacheBytes}
      onCache={(clear) => sbCommand({ type: 'sb_cache', clear })}
      xmppSignedIn={s.signedIn}
      onClearHistory={() =>
        setConfirm({
          title: 'Delete saved XMPP history?',
          body: `Removes the XMPP conversations Arkta saved on ${DEVICE}, for every account. Messages on your server, and the ones open now, stay.`,
          action: 'Delete',
          icon: 'trash',
          run: () => {
            send({ type: 'clear_history' });
            dispatch({ t: 'notice', code: 'info', message: `Saved XMPP history deleted from ${DEVICE}.` });
          },
        })
      }
    />
  ) : null;
  // Signing out is one tap away from other things in the profile menu, so it asks first.
  const askSignOut = (from: string, body: string, run: () => void) => setConfirm({ title: `Sign out of ${from}?`, body, action: 'Sign out', icon: 'door', run });
  const askXmppOut = () => askSignOut('XMPP', `Your saved password is removed from ${DEVICE}, so you type it the next time you sign in.`, signOut);
  const askSbOut = () => askSignOut(sideName(sb.instance), `This ends your session on ${sb.instance || 'the instance'} and removes what Arkta kept of it on ${DEVICE}. You need your password to sign in again.`, sbSignOut);
  const confirmSheet =
    confirmP.mounted && lastConfirm.current ? (
      <ConfirmSheet
        title={lastConfirm.current.title}
        body={lastConfirm.current.body}
        action={lastConfirm.current.action}
        icon={lastConfirm.current.icon}
        safe={lastConfirm.current.safe}
        exiting={confirmP.state === 'exit'}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          lastConfirm.current?.run();
          setConfirm(null);
        }}
      />
    ) : null;

  const shellEnters = useMemo(() => !veil.up, [xmppShowing]);

  let body;
  if (!loaded) {
    // Nothing to show for a moment: the settings are being read.
    body = <view style={{ flex: 1 }} />;
  } else if (opening) {
    // Usually over before the words fade in: what is kept of the account shows at once.
    body = (
      <view className="Opening">
        <view className={`OpeningRow ${mo('enter-late')}`}>
          <Spinner size={16} />
          <text className="OpeningText">Opening {sbName}…</text>
        </view>
      </view>
    );
  } else if (settings.terms !== TERMS_VERSION) {
    body = (
      <TermsScreen
        compact={compact}
        onAccept={() => {
          updateSettings({ ...settingsRef.current, terms: TERMS_VERSION });
          begin.current?.();
          begin.current = null;
        }}
      />
    );
  } else if (sbShowing) {
    body = (
      <view className="Shell">
        <SbShell
          s={sb}
          width={width}
          audio={audio}
          onAudio={setAudio}
          onVolume={(id, percent) => {
            updateSettings({ ...settingsRef.current, volumes: writeVolumes(settingsRef.current.volumes, id, percent) });
            sbCommand({ type: 'sb_voice_volume', user_id: id, percent });
          }}
          endOther={calls.endX}
          otherBar={s.call ? xBar : noBar}
          backRef={sbBack}
          onBackState={setSbCanBack}
          onChatState={setSbInChat}
          preview={preview}
          menu={sbMenuP.mounted}
          menuExiting={sbMenuP.state === 'exit'}
          act={sbDispatch}
          command={sbCommand}
          onView={sbView}
          onOpen={sbOpen}
          onSend={sbSend}
          onOlder={sbOlder}
          onMenu={() => setSbMenu((v) => !v)}
          onCloseMenu={() => setSbMenu(false)}
          onSettings={() => {
            setSbMenu(false);
            setSettingsOpen('appearance');
          }}
          onSwitch={setPlatform}
          sides={railSides}
          onSignOut={askSbOut}
          onE2eeInfo={() =>
            sbDispatch({
              t: 'notice',
              code: 'info',
              message: `TLS protects the link between Arkta and ${sb.instance}. ${sbName === 'Harmony' ? 'Harmony' : 'The instance'} can read these messages: ${sbName} has no end-to-end encryption.`,
            })
          }
          onDismiss={closeSbNotice}
          onUpdate={openUpdate}
          collapsed={collapsed}
          onToggleCollapsed={toggleCollapsed}
        />
        <Backdrop layer="app" />
        {settingsSheet}
        {confirmSheet}
        {callSheet}
      </view>
    );
  } else if (platform !== 'xmpp' || !s.signedIn) {
    const mine = platform === 'xmpp' ? [] : accountsOn(sbSaved, platform);
    const here = !sb.signedIn && (!loginFrom.current || loginFrom.current === platform);
    const sbLogin = {
      busy: here && sb.busy,
      error: here || loginFrom.current === platform ? sb.loginError : '',
      steps: here ? sb.loginSteps : NO_STEPS,
      mfa: here && sb.mfa,
      saved: adding ? null : mine[0] ?? null,
      accounts: mine.filter((a) => a.remember),
      onUse: sbUseCovered,
      ready: sbReady as Platform[],
      onSubmit: (c: SbCreds) => {
        // The other side's account was still connected: this one takes its place.
        if (sb.signedIn) sbDispatch({ t: 'signout' });
        loginFrom.current = platform;
        sbSignIn(c);
      },
      onMfa: (code: string) => {
        sbDispatch({ t: 'mfaSent' });
        send({ type: 'sb_mfa', code });
      },
      onCancelMfa: () => {
        send({ type: 'sb_disconnect' });
        sbDispatch({ t: 'signout' });
      },
      onError: (m: string) => {
        loginFrom.current = platform;
        sbDispatch({ t: 'loginError', message: m });
      },
    };
    body = (
      <Login
        key={`${loaded ? 'ready' : 'boot'}${adding ? '-add' : ''}`}
        platform={platform}
        onPlatform={setPlatform}
        sb={sbLogin}
        xmppSignedIn={s.signedIn}
        saved={saved}
        busy={s.busy}
        error={s.loginError}
        backend={s.backendVersion || null}
        conn={s.conn}
        steps={s.loginSteps}
        wide={width >= 860}
        themeIcon={mode === 'dark' ? 'sun' : 'moon'}
        onToggleTheme={toggleTheme}
        onSubmit={signIn}
        onError={(m) => dispatch({ t: 'loginError', message: m })}
      />
    );
  } else {
    // Phones: the chat a swipe left would open waits off-screen to the right, so the swipe moves
    // the real chat (nothing is swapped or faded in when it lands).
    const standby = gestures && !s.active && lastChat.current && (s.chats[lastChat.current.id] || s.rooms[lastChat.current.id]) ? lastChat.current.id : null;
    const active = s.active ?? standby;
    const chat = active ? s.chats[active] : undefined;
    const kind = chat?.kind ?? (active && s.rooms[active] ? 'room' : 'dm');
    const room = active && kind === 'room' ? s.rooms[active] ?? { status: 'idle' as const, occupants: {} } : undefined;
    const sidebarW = Math.round(Math.min(280, Math.max(220, width * 0.22)));
    const membersInline = width >= 1040;
    const showMembers = !!(active && (compact ? mobileDetails : membersOpen));
    if (showMembers && active) lastMembers.current = { id: active, room };
    const members = lastMembers.current;
    const contactOf = (jid: string) => s.contacts.find((c) => bare(c.jid) === jid);
    const detailPanel = (className: string) =>
      !members ? null : members.room ? (
        <Members
          id={members.id}
          room={members.room}
          avatars={s.avatars}
          className={className}
          offline={s.conn !== 'online'}
          onLeave={() => leave(members.id, false)}
          onForget={() => leave(members.id, true)}
          onMessage={(nick) => open(`${members.id}/${nick}`, 'dm')}
          onModerate={(nick, action) => moderate(members.id, nick, action)}
          onInvite={(jid) => {
            send({ type: 'invite_to_room', room: members.id, jid });
            dispatch({ t: 'notice', code: 'info', message: `Invitation to ${roomTitle(s, members.id)} sent to ${jid}.` });
          }}
          onSubject={(subject) => send({ type: 'set_subject', room: members.id, subject })}
          initialOpen={preview.includes('xmod') ? 'guest42' : null}
          onClose={compact ? () => setMobileDetails(false) : undefined}
          gesture={compact ? detailsSwipe : undefined}
        />
      ) : (
        <ContactPanel
          key={members.id}
          id={members.id}
          pm={isPm(members.id)}
          name={displayName(s, members.id)}
          contact={contactOf(members.id)}
          status={s.presence[members.id]?.status}
          className={className}
          offline={s.conn !== 'online'}
          onAdd={() => send({ type: 'add_contact', jid: members.id })}
          onRename={(name) => send({ type: 'rename_contact', jid: members.id, name })}
          onRemove={() => send({ type: 'remove_contact', jid: members.id })}
          onClose={compact ? () => setMobileDetails(false) : undefined}
          gesture={compact ? detailsSwipe : undefined}
        />
      );
    const canOlder =
      !!active &&
      !chat?.history?.complete &&
      ((kind === 'dm' && !isPm(active)) || (room?.status === 'joined' && !!room.info?.archived));

    body = (
      <view className={`Shell ${compact ? 'Shell-phone' : ''} ${shellEnters ? mo('enter-shell') : ''}`}>
        {/* Phones keep the list under the chat, so sliding the chat away shows it. */}
        {((list: JSX.Element) => (compact ? <view {...listSwipe} className="PhoneList">{list}</view> : list))(
        <Sidebar
          width={compact ? width : sidebarW}
          rooms={rooms}
          people={people}
          invites={s.invites}
          requests={s.requests}
          onAnswerRequest={(jid, accept) => {
            send({ type: 'answer_subscription', jid, accept });
            dispatch({ t: 'answerRequest', jid });
          }}
          collapsed={collapsed}
          onToggleCollapsed={toggleCollapsed}
          active={active ?? (compact ? lastChat.current?.id ?? null : null)}
          avatars={s.avatars}
          query={query}
          onSearch={setQuery}
          onOpen={(r: Row) => open(r.id, r.kind)}
          onNewMessage={() => openSheet({ tab: 'address' })}
          onJoinRoom={() => openSheet({ tab: s.roomServices?.length ? 'browse' : 'address' })}
          onInviteJoin={(i: Invite) => join(i.room, defaultNick, i.password ?? undefined, false)}
          onInviteDismiss={(i: Invite) => dispatch({ t: 'dismissInvite', room: i.room })}
          me={me}
          myAvatar={s.avatars[me]}
          conn={s.conn}
          myShow={s.myShow}
          myStatus={s.myStatus}
          onAccount={() => setAccount((v) => !v)}
          accountOpen={account}
          onSwitch={setPlatform}
          side={sideLink}
          callBar={
            s.call || sb.call ? (
              <>
                {xBar(false)}
                {sbBar(false)}
              </>
            ) : null
          }
        />
        )}
        {compact && !s.active ? (
          <Toasts notices={s.notices} onDismiss={closeNotice} onUpdate={openUpdate} />
        ) : null}
        {compact && !active ? null : (
        <view
          {...(standby ? { 'main-thread:ref': peekRef } : chatSwipe)}
          className={`Main ${compact ? `Main-compact Main-over ${slidIn || standby ? '' : mo('enter-page')}` : ''}`}
          style={compact && gestures ? { transform: `translateX(${standby ? width : 0}px)`, transition: SLIDE } : undefined}
        >
          {preview ? (
            <view className="PreviewBar">
              <text className="PreviewText">Design preview with fixture data. Not connected to any server.</text>
            </view>
          ) : null}
          {compact ? xBar(true) : null}
          {compact ? sbBar(true) : null}
          {s.conn !== 'online' ? (
            <view className={`Banner ${mo('enter-fade')}`}>
              {s.conn === 'disconnected' ? null : <Spinner size={11} />}
              <text className="BannerText">
                {s.conn === 'disconnected'
                  ? 'Offline. Open the account menu to reconnect.'
                  : s.conn === 'reconnecting'
                    ? 'Connection lost. Reconnecting…'
                    : 'Connecting…'}
              </text>
            </view>
          ) : null}
          {active ? (
            <view className="MainRow">
              <Conversation
                key={active}
                id={active}
                standby={!!standby}
                kind={kind}
                title={kind === 'room' ? roomTitle(s, active) : displayName(s, active)}
                subtitle={kind === 'room' ? room?.subject || '' : ''}
                status={kind === 'dm' ? s.presence[active]?.status : undefined}
                show={kind === 'dm' ? s.presence[active]?.show : undefined}
                avatar={s.avatars[active]}
                avatars={s.avatars}
                nameOf={(jid) => displayName(s, jid)}
                myName={defaultNick}
                myAvatar={s.avatars[me]}
                messages={chat?.messages ?? []}
                room={room}
                conn={s.conn}
                defaultNick={defaultNick}
                membersOpen={showMembers}
                onToggleMembers={() => (compact ? setMobileDetails((v) => !v) : setMembersOpen((v) => !v))}
                onBack={compact ? () => dispatch({ t: 'close' }) : undefined}
                claim={gestures ? claim : undefined}
                replyHook={replyHook}
                onSend={sendMsg}
                onAskLink={(url) =>
                  setConfirm({
                    title: `Open ${linkHost(url)}?`,
                    body: `The link's text doesn't show where it goes. It opens ${url.length > 300 ? `${url.slice(0, 300)}…` : url} in your browser.`,
                    action: 'Open link',
                    safe: true,
                    run: () => void openUrl(url),
                  })
                }
                onEdit={editMsg}
                preview={preview}
                me={meIn(s, active)}
                media={s.media}
                mediaAuto={mediaAuto}
                onMedia={loadMedia}
                onReact={reactTo}
                onRetract={retractMsg}
                onAttach={s.conn === 'online' ? attachFile : undefined}
                pm={isPm(active)}
                onInput={kind === 'dm' ? onComposerInput : undefined}
                typing={kind === 'dm' && !!s.typing[active]}
                history={chat?.history}
                canOlder={canOlder}
                onOlder={() => loadHistory(active, true)}
                onJoin={(nick, pw, save) => join(active, nick, pw, false, save)}
                onLeave={() => leave(active, false)}
                onForget={() => leave(active, true)}
                omemo={kind === 'dm' && !isPm(active) ? s.omemo[active.toLowerCase()] : undefined}
                omemoOwn={s.omemoOwn}
                onCall={kind === 'dm' && !isPm(active) && active !== me ? () => calls.ctl.start(active) : undefined}
                calling={!!s.call && s.call.jid === active && s.call.state !== 'incoming'}
                onE2eeInfo={() =>
                  kind === 'dm' && !isPm(active)
                    ? setOmemoFor(active)
                    : dispatch({
                        t: 'notice',
                        code: 'info',
                        message: isPm(active)
                          ? 'TLS protects the link between Arkta and your server. Private messages in rooms are not end-to-end encrypted: the servers involved can read them.'
                          : 'TLS protects the link between Arkta and your server. Rooms are not end-to-end encrypted in Arkta yet: the servers involved can read these messages.',
                      })
                }
              />
              {membersP.mounted && members ? (
                membersInline ? (
                  // Inline: the dock's width changes frame by frame, so the chat
                  // reflows with the panel instead of jumping or clipping.
                  <Dock open={membersP.state !== 'exit'}>
                    {detailPanel(`Members-inline ${membersP.state === 'exit' ? mo('exit-dock') : mo('enter-dock')}`)}
                  </Dock>
                ) : (
                  detailPanel(`Members-float ${compact ? 'Members-full' : ''} ${membersP.state === 'exit' ? (compact && detailsSwiped ? '' : mo('exit-slide')) : mo('enter-slide')}`)
                )
              ) : null}
            </view>
          ) : (
            <view className="Welcome">
              <view className="WelcomeTop">
                <DragBar className="DragFill" />
              </view>
              <view className={`WelcomeCenter ${mo('enter-swap')}`}>
                <text className="WelcomeTitle">Nothing open</text>
                <text className="WelcomeBody">Pick a room or a person from the sidebar, or start something new.</text>
                <view className="WelcomeFacts">
                  <view className="Fact">
                    <text className="FactLabel">ACCOUNT</text>
                    <text className="FactValue">{me}</text>
                  </view>
                  <view className="Fact">
                    <text className="FactLabel">LINK</text>
                    <text className="FactValue">{s.conn === 'online' ? 'TLS to your server, certificate checked' : s.conn}</text>
                  </view>
                  <view className="Fact">
                    <text className="FactLabel">ROOMS</text>
                    <text className="FactValue">{s.roomServices === null ? 'looking for a room service…' : s.roomServices.length ? s.roomServices.join(', ') : 'no room service on this server'}</text>
                  </view>
                  <view className="Fact">
                    <text className="FactLabel">E2EE</text>
                    <text className={`FactValue ${s.omemoOwn?.error ? 'FactValue-warn' : ''}`}>
                      {s.omemoOwn?.error ? `OMEMO unavailable: ${s.omemoOwn.error}` : 'OMEMO in 1:1 chats when supported; not in rooms'}
                    </text>
                  </view>
                </view>
                <view className="WelcomeActions">
                  <Btn label="New message" kind="secondary" onTap={() => openSheet({ tab: 'address' })} />
                  <view className="FootGap" />
                  <Btn label="Browse rooms" kind="secondary" onTap={() => openSheet({ tab: 'browse' })} />
                </view>
              </view>
            </view>
          )}
          {standby ? null : <Toasts notices={s.notices} onDismiss={closeNotice} onUpdate={openUpdate} />}
        </view>
        )}
        {accountP.mounted ? (
          <AccountMenu
            width={Math.max(240, (compact ? width : sidebarW) - 16)}
            onSwitch={setPlatform}
            me={me}
            avatar={s.avatars[me]}
            conn={s.conn}
            exiting={accountP.state === 'exit'}
            show={s.myShow}
            status={s.myStatus}
            onPresence={(show, status) => {
              wantPresence.current = { show, status };
              send({ type: 'set_presence', show, status });
              if (previewMode) fake({ type: 'own_presence', show, status }, 0);
            }}
            onSettings={() => {
              setAccount(false);
              setSettingsOpen('appearance');
            }}
            onPhoto={() => {
              setAccount(false);
              if (!previewMode) pickAvatar();
            }}
            onOffline={() => {
              setAccount(false);
              send({ type: 'disconnect' });
            }}
            onReconnect={() => {
              setAccount(false);
              if (sessionCreds) {
                const c = sessionCreds;
                // Reconnect without touching the Keychain (no save, no forget).
                // Keep the user's own choice: a reconnect must never save a password they didn't opt to save.
                send({ type: 'connect', jid: c.jid, password: c.password, server: c.server, remember_password: c.remember, use_saved_password: !!c.useSaved });
              }
            }}
            onSignOut={askXmppOut}
            onClose={() => setAccount(false)}
          />
        ) : null}
        <Backdrop layer="app" />
        {settingsSheet}
        {confirmSheet}
        {callSheet}
        {omemoP.mounted && lastOmemo.current ? (
          <OmemoSheet
            jid={me}
            name={displayName(s, lastOmemo.current)}
            chat={s.omemo[lastOmemo.current.toLowerCase()]}
            own={s.omemoOwn}
            exiting={omemoP.state === 'exit'}
            onClose={() => setOmemoFor(null)}
            onSet={(enabled) => lastOmemo.current && send({ type: 'omemo_set', jid: lastOmemo.current, enabled })}
            onTrust={(device, trust) => lastOmemo.current && send({ type: 'omemo_trust', jid: lastOmemo.current, device, trust })}
          />
        ) : null}
        {sheetP.mounted ? (
          <NewSheet
            initialTab={lastSheet.current.tab}
            initialText={lastSheet.current.text}
            exiting={sheetP.state === 'exit'}
            defaultNick={defaultNick}
            services={s.roomServices}
            directory={s.directory}
            directoryError={s.directoryError}
            lookups={s.lookups}
            onLookup={lookup}
            onBrowse={browse}
            onClose={() => setSheet(null)}
            onDirect={(jid) => {
              setSheet(null);
              open(jid, 'dm');
            }}
            contacts={s.contacts.map((c) => bare(c.jid))}
            onAddContact={(jid) => {
              setSheet(null);
              send({ type: 'add_contact', jid });
              open(jid, 'dm');
            }}
            onJoin={(room, nick, pw, remember, save) => {
              setSheet(null);
              join(room, nick, pw, remember, save);
            }}
          />
        ) : null}
      </view>
    );
  }

  // Until the settings arrive nothing is painted, so the window's own colour shows (the host sets it
  // from the saved settings). The new key makes the themed root a fresh element: it starts in its
  // colours instead of fading over from the light ones.
  const root = !loaded ? (
    <view key="boot" style={{ width: '100%', height: '100%' }} bindlayoutchange={layout} />
  ) : (
    <view
      key="root"
      id="arkta-root"
      className={`Root ${settings.motion === 'reduced' ? 'Calm' : ''} ${mode} ${settings.look === 'm3' ? `m3-${mode}` : ''}`}
      style={phoneFrame ? { width: '392px' } : undefined}
      bindlayoutchange={layout}
    >
      {IS_MOBILE ? strip(insets.top, topFill) : null}
      {IS_MOBILE ? (
        <view className="RootBody" style={{ paddingLeft: `${insets.left}px`, paddingRight: `${insets.right}px` }}>
          {body}
          {viewerP.mounted && lastViewing.current ? (
            <ImageViewer v={lastViewing.current} width={width - insets.left - insets.right} height={height - insets.top - insets.bottom} leaving={viewerP.state === 'exit'} onClose={() => setViewing(null)} />
          ) : null}
        </view>
      ) : (
        <>
          {body}
          {viewerP.mounted && lastViewing.current ? (
            <ImageViewer v={lastViewing.current} width={width} height={height} leaving={viewerP.state === 'exit'} onClose={() => setViewing(null)} />
          ) : null}
        </>
      )}
      {IS_MOBILE ? strip(insets.bottom, bottomFill) : null}
      {cover ? (
        <view className={`Veil ${mo(cover.state === 'out' ? 'exit-veil' : 'enter-veil')}`} style={{ backgroundColor: cover.to === 'login' ? palette.canvas : palette.ring }} catchtap={() => {}}>
          {cover.state === 'hold' && opening ? (
            <view className={`OpeningRow ${mo('enter-late')}`}>
              <Spinner size={16} />
              <text className="OpeningText">Opening {cover.name}…</text>
            </view>
          ) : null}
        </view>
      ) : null}
      <IncomingCall ring={calls.ring} top={IS_MOBILE ? insets.top : 0} onAnswer={calls.answer} onDecline={calls.decline} />
    </view>
  );
  return (
    <ThemeCtx.Provider value={palette}>
      <BarFillsCtx.Provider value={fills}>
        {/* Design preview `phone`: the app at phone width inside the desktop window. */}
        {phoneFrame ? <view className="PhoneStage">{root}</view> : root}
      </BarFillsCtx.Provider>
    </ThemeCtx.Provider>
  );
}
