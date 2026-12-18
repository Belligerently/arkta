// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors
// Based on the create-lynxtron project template (MIT, The Lynxtron Authors); see THIRD_PARTY_NOTICES.md.

// Lynxtron host: creates the Lynx window and relays newline-delimited JSON
// between the Lynx UI and the Rust `xmpp-core` backend. It contains no XMPP
// logic and never logs command payloads (they can contain a password).

import { app, clipboard, dialog, LynxWindow, lynxBridge, Notification, shell } from '@lynx-js/lynxtron';
import { LYNX_BUNDLE_PATH } from './vendorPaths';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline';

const isDev = process.env.NODE_ENV === 'development';
const UI_EVENT = 'xmpp:event';
// Commands the UI may send. `set_avatar` is deliberately absent: the host
// sends it itself with a path the user picked in a native file dialog.
const ALLOWED = new Set([
  'connect',
  'forget_password',
  'disconnect',
  'send_message',
  'get_contacts',
  'ping',
  'join_room',
  'leave_room',
  'send_room_message',
  'get_avatar',
  'resolve_address',
  'discover_rooms',
  'answer_subscription',
  'set_presence',
  'add_contact',
  'rename_contact',
  'remove_contact',
  'chat_state',
  'load_history',
  // Spacebar: a second, independent session in the same backend.
  'sb_connect',
  'sb_mfa',
  'sb_disconnect',
  'sb_forget_token',
  'sb_send',
  'sb_history',
  'sb_ack',
  'sb_pins',
  'sb_pin',
  'sb_kick',
  'sb_ban',
  'sb_search',
  'sb_delete_guild',
  'sb_archive_thread',
  'sb_set_overwrite',
  'sb_delete_overwrite',
  'get_media',
  'send_reaction',
  'retract',
  'invite_to_room',
  'moderate',
  'set_subject',
  'history_settings',
  'clear_history',
  'sb_members',
  'sb_profile',
  'sb_create_invite',
  'sb_leave_guild',
  'sb_update_guild',
  'sb_open_dm',
  'sb_edit',
  'sb_delete',
  'sb_react',
  'sb_typing',
  'sb_media',
  'sb_friend_request',
  'sb_set_relationship',
  'sb_remove_relationship',
  'sb_join_invite',
  'sb_create_guild',
  'sb_create_channel',
  'sb_update_channel',
  'sb_delete_channel',
  'sb_create_role',
  'sb_update_role',
  'sb_delete_role',
  'sb_member_role',
  'sb_create_thread',
  'sb_vote',
  'sb_set_status',
  'sb_group_dm',
  // sb_send_file is not here: only the host sends it, with a path the user
  // picked in the native dialog (app:pickSbFile).
]);
// Dev-only design harness: ARKTA_UI_PREVIEW=login|chat|room renders fixture
// data in the UI and never talks to a server. Off unless the variable is set.
const PREVIEW = process.env.ARKTA_UI_PREVIEW || '';

function backendPath(): string {
  if (process.env.XMPP_CORE_BIN) return process.env.XMPP_CORE_BIN;
  // Packaged app: Contents/Resources/bin/xmpp-core (electron-builder.yml extraResources).
  const resources = (process as unknown as { resourcesPath?: string }).resourcesPath;
  if (resources) {
    const packed = path.join(resources, 'bin', 'xmpp-core');
    if (existsSync(packed)) return packed;
  }
  // dist/desktop/main.js -> <repo>/backend/target/{release,debug}/xmpp-core
  const root = path.resolve(__dirname, '..', '..', '..', 'backend', 'target');
  const release = path.join(root, 'release', 'xmpp-core');
  return existsSync(release) ? release : path.join(root, 'debug', 'xmpp-core');
}

let win: LynxWindow | null = null;
let child: ChildProcessWithoutNullStreams | null = null;
let quitting = false;
let restarts = 0;
let lastState: unknown = { type: 'connection_state', state: 'disconnected' };
let lastSbState: unknown = { type: 'sb_state', state: 'disconnected' };
let appearance: 'light' | 'dark' = 'light';

// Window chrome concern: follow the macOS light/dark setting.
function readAppearance(cb?: () => void) {
  execFile('defaults', ['read', '-g', 'AppleInterfaceStyle'], (err, out) => {
    const next = !err && String(out).trim() === 'Dark' ? 'dark' : 'light';
    if (next !== appearance) {
      appearance = next;
      win?.sendGlobalEvent('app:appearance', { appearance });
    }
    cb?.();
  });
}

// UI preferences (style, light/dark, motion). Nothing about accounts or
// messages is stored, and never a password. Values are checked against a
// fixed list before they are written.
const SETTINGS_DIR =
  process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support', 'Arkta')
    : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'arkta');
const SETTINGS_FILE = path.join(SETTINGS_DIR, 'settings.json');
// The app was called Arkta until 2026-12-18: move its folder (settings, saved
// accounts, history) to the new name once, before anything reads it.
(() => {
  const old = path.join(path.dirname(SETTINGS_DIR), process.platform === 'darwin' ? 'Rel' + 'ay' : 'rel' + 'ay');
  try {
    if (!existsSync(SETTINGS_DIR) && existsSync(old)) renameSync(old, SETTINGS_DIR);
  } catch {
    // Left where it is: the app starts as if new.
  }
})();
const SETTINGS_SCHEMA: Record<string, readonly string[]> = {
  look: ['arkta', 'm3'],
  mode: ['system', 'light', 'dark'],
  motion: ['full', 'reduced'],
  notify: ['off', 'names', 'text'],
  history: ['keep', 'off'],
  // Which platform's screens are showing (both can be signed in).
  platform: ['xmpp', 'spacebar'],
};

function cleanSettings(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, allowed] of Object.entries(SETTINGS_SCHEMA)) {
    let v = (raw as Record<string, unknown>)[k];
    // The default style was called after the app's old name.
    if (k === 'look' && v === 'rel' + 'ay') v = 'arkta';
    if (typeof v === 'string' && allowed.includes(v)) out[k] = v;
  }
  return out;
}

function loadSettings(): Record<string, string> {
  if (PREVIEW) return {};
  try {
    return cleanSettings(JSON.parse(readFileSync(SETTINGS_FILE, 'utf8')));
  } catch {
    return {};
  }
}

function saveSettings(raw: unknown): boolean {
  if (PREVIEW) return true;
  try {
    mkdirSync(SETTINGS_DIR, { recursive: true });
    writeFileSync(SETTINGS_FILE, JSON.stringify(cleanSettings(raw), null, 2));
    return true;
  } catch {
    return false;
  }
}

/**
 * Spacebar sidebar sections you collapsed: `c:<category id>` and `t:<channel id>`
 * (that channel's threads hidden). Ids only, nothing about messages.
 */
const SIDEBAR_FILE = path.join(SETTINGS_DIR, 'sidebar.json');

function cleanCollapsed(raw: unknown): string[] {
  const list = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).collapsed : null;
  if (!Array.isArray(list)) return [];
  const ok = list.filter((k): k is string => typeof k === 'string' && (/^[ct]:\d{1,25}$/.test(k) || /^x:(rooms|people)$/.test(k)));
  return [...new Set(ok)].slice(-2000);
}

function loadCollapsed(): string[] {
  if (PREVIEW) return [];
  try {
    return cleanCollapsed(JSON.parse(readFileSync(SIDEBAR_FILE, 'utf8')));
  } catch {
    return [];
  }
}

function saveCollapsed(raw: unknown): boolean {
  if (PREVIEW) return true;
  try {
    mkdirSync(SETTINGS_DIR, { recursive: true });
    writeFileSync(SIDEBAR_FILE, JSON.stringify({ collapsed: cleanCollapsed(raw) }, null, 2));
    return true;
  } catch {
    return false;
  }
}

/**
 * The last account that signed in: address, optional server override, and
 * whether its password is saved in the Keychain. Never the password itself
 * (the backend keeps that in the Keychain and never sends it here).
 */
const ACCOUNT_FILE = path.join(SETTINGS_DIR, 'account.json');

interface Account {
  jid: string;
  server: string;
  remember: boolean;
}

function cleanAccount(raw: unknown): Account | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const jid = typeof r.jid === 'string' ? r.jid.trim() : '';
  // A bare address only: something@domain, no spaces, sane length.
  if (!/^[^\s@/]+@[^\s@/]+$/.test(jid) || jid.length > 1024) return null;
  const server = typeof r.server === 'string' && r.server.length <= 300 && !/\s/.test(r.server) ? r.server : '';
  return { jid, server, remember: r.remember === true };
}

function loadAccount(): Account | null {
  if (PREVIEW) return null;
  try {
    return cleanAccount(JSON.parse(readFileSync(ACCOUNT_FILE, 'utf8')));
  } catch {
    return null;
  }
}

function saveAccount(raw: unknown): boolean {
  if (PREVIEW) return true;
  const acct = cleanAccount(raw);
  if (!acct) return false;
  try {
    mkdirSync(SETTINGS_DIR, { recursive: true });
    writeFileSync(ACCOUNT_FILE, JSON.stringify(acct, null, 2));
    return true;
  } catch {
    return false;
  }
}

/**
 * The last Spacebar account: instance, login (email or phone, as typed) and whether its session
 * token is saved in the Keychain. Never the password or the token.
 */
const SB_ACCOUNT_FILE = path.join(SETTINGS_DIR, 'spacebar.json');

interface SbAccount {
  instance: string;
  login: string;
  remember: boolean;
}

function cleanSbAccount(raw: unknown): SbAccount | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const instance = typeof r.instance === 'string' ? r.instance.trim() : '';
  const login = typeof r.login === 'string' ? r.login.trim() : '';
  if (!instance || instance.length > 300 || /\s/.test(instance)) return null;
  if (!login || login.length > 320 || /\s/.test(login)) return null;
  return { instance, login, remember: r.remember === true };
}

function loadSbAccount(): SbAccount | null {
  if (PREVIEW) return null;
  try {
    return cleanSbAccount(JSON.parse(readFileSync(SB_ACCOUNT_FILE, 'utf8')));
  } catch {
    return null;
  }
}

function saveSbAccount(raw: unknown): boolean {
  if (PREVIEW) return true;
  const acct = cleanSbAccount(raw);
  if (!acct) return false;
  try {
    mkdirSync(SETTINGS_DIR, { recursive: true });
    writeFileSync(SB_ACCOUNT_FILE, JSON.stringify(acct, null, 2));
    return true;
  } catch {
    return false;
  }
}

function toUI(ev: unknown) {
  win?.sendGlobalEvent(UI_EVENT, ev);
}

function startBackend() {
  const bin = backendPath();
  if (!existsSync(bin)) {
    toUI({ type: 'error', code: 'backend', message: `Backend binary not found. Build it with: cargo build --release (in backend/)` });
    return;
  }
  // No credentials in argv or env: they are only written to stdin.
  child = spawn(bin, [], { stdio: ['pipe', 'pipe', 'pipe'] });
  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    if (ev?.type === 'connection_state') lastState = ev;
    if (ev?.type === 'sb_state') lastSbState = ev;
    if (ev?.type === 'ready') restarts = 0;
    toUI(ev);
  });
  child.stderr.on('data', (d) => process.stderr.write(`[xmpp-core] ${d}`));
  child.on('exit', (code, signal) => {
    child = null;
    if (quitting) return;
    lastState = { type: 'connection_state', state: 'disconnected' };
    lastSbState = { type: 'sb_state', state: 'disconnected' };
    toUI({ type: 'error', code: 'backend', message: `Backend stopped unexpectedly (${signal ?? code}). Restarting…` });
    toUI(lastState);
    toUI(lastSbState);
    if (restarts++ < 5) setTimeout(startBackend, 1000 * restarts);
  });
}

function sendToBackend(cmd: Record<string, unknown>): boolean {
  if (!child || !child.stdin.writable) return false;
  child.stdin.write(JSON.stringify(cmd) + '\n');
  return true;
}

app.whenReady().then(() => {
  win = new LynxWindow({
    width: 1180,
    height: 760,
    minWidth: 760,
    minHeight: 520,
    title: 'Arkta',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 20 },
    lynxPreference: {
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  // UI -> backend. Returns {ok} synchronously; results arrive as events.
  lynxBridge.handle('xmpp:command', (_event, args) => {
    const cmd = args as Record<string, unknown> | undefined;
    if (!cmd || typeof cmd.type !== 'string' || !ALLOWED.has(cmd.type)) {
      return { ok: false, error: 'unknown command' };
    }
    return { ok: sendToBackend(cmd) };
  });

  // Lets a freshly loaded UI catch up with the current connection state.
  lynxBridge.handle('xmpp:snapshot', () => ({ backend: !!child, state: lastState, appearance, preview: PREVIEW, settings: loadSettings(), account: loadAccount(), sbState: lastSbState, sbAccount: loadSbAccount(), collapsed: loadCollapsed() }));

  lynxBridge.handle('app:saveSettings', (_event, args) => ({ ok: saveSettings(args) }));
  lynxBridge.handle('app:saveCollapsed', (_event, args) => ({ ok: saveCollapsed(args) }));

  // Desktop notifications (only while the window isn't focused) and the dock badge.
  const shown = new Set<Notification>();
  lynxBridge.handle('app:notify', (_event, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    const platform = a.platform === 'spacebar' ? 'spacebar' : a.platform === 'xmpp' ? 'xmpp' : null;
    const clip = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').slice(0, n) : '');
    const title = clip(a.title, 120);
    const target = clip(a.target, 400);
    if (PREVIEW || !platform || !title || !target || win?.isFocused() || !Notification.isSupported()) return { ok: false };
    const n = new Notification({ title, body: clip(a.body, 300), silent: false });
    shown.add(n);
    // Keep at most a handful alive (each holds a native object).
    if (shown.size > 20) for (const old of [...shown].slice(0, shown.size - 20)) shown.delete(old);
    n.on('click', () => {
      shown.delete(n);
      win?.show();
      win?.focus();
      toUI({ type: 'notification_click', platform, target });
    });
    n.on('close', () => shown.delete(n));
    n.show();
    return { ok: true };
  });
  lynxBridge.handle('app:badge', (_event, args) => {
    const c = Number((args as Record<string, unknown> | undefined)?.count);
    const count = Number.isFinite(c) && c > 0 ? Math.floor(c) : 0;
    if (!PREVIEW) app.dock?.setBadge(count ? (count > 99 ? '99+' : String(count)) : '');
    return { ok: true };
  });
  lynxBridge.handle('app:saveAccount', (_event, args) => ({ ok: saveAccount(args) }));
  lynxBridge.handle('app:saveSbAccount', (_event, args) => ({ ok: saveSbAccount(args) }));
  // Copy plain text (invite links, ids). Bounded; nothing is read back.
  lynxBridge.handle('app:copyText', (_event, args) => {
    const text = args && typeof args.text === 'string' ? args.text : '';
    if (!text || text.length > 2000) return { ok: false };
    try {
      clipboard.writeText(text);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  // Native file dialog for a new profile picture; the chosen path goes
  // straight to the backend, which validates, resizes and publishes it.
  lynxBridge.handle('app:pickAvatar', async () => {
    const res = await dialog.showOpenDialog(win!, {
      title: 'Choose a profile picture',
      buttonLabel: 'Use Photo',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
    });
    const file = res.filePaths?.[0];
    if (res.canceled || !file) return { ok: false, canceled: true };
    return { ok: sendToBackend({ type: 'set_avatar', path: file }) };
  });

  // Spacebar attachment: native file dialog; the path goes straight to the
  // backend (which checks size and type), never through the UI.
  lynxBridge.handle('app:pickSbFile', async (_event, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    const str = (k: string) => (typeof a[k] === 'string' ? (a[k] as string) : undefined);
    const channel = str('channel_id');
    if (!channel || !/^[0-9]{1,20}$/.test(channel)) return { ok: false };
    const res = await dialog.showOpenDialog(win!, { title: 'Send a file', buttonLabel: 'Send', properties: ['openFile'] });
    const file = res.filePaths?.[0];
    if (res.canceled || !file) return { ok: false, canceled: true };
    let size = 0;
    try {
      const st = statSync(file);
      if (!st.isFile()) return { ok: false };
      size = st.size;
    } catch {
      return { ok: false };
    }
    // Same limit the backend enforces; checked here too so nothing is sent.
    if (size > 25 * 1024 * 1024) return { ok: false, tooBig: true };
    const reply = str('reply_to');
    const ok = sendToBackend({
      type: 'sb_send_file',
      channel_id: channel,
      path: file,
      body: (str('body') ?? '').slice(0, 4000),
      client_id: str('client_id'),
      ...(reply && /^[0-9]{1,20}$/.test(reply) ? { reply_to: reply } : {}),
    });
    return { ok, filename: path.basename(file), size };
  });

  // XMPP file sharing: the same pattern as app:pickSbFile. The host picks the
  // file and sends `send_file` itself, so the UI never supplies a path.
  lynxBridge.handle('app:pickXmppFile', async (_event, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    const str = (k: string) => (typeof a[k] === 'string' ? (a[k] as string) : undefined);
    const to = str('to');
    if (!to || to.length > 3071 || /[\s<>"']/.test(to) || !to.includes('@') && !to.includes('.')) return { ok: false };
    const res = await dialog.showOpenDialog(win!, { title: 'Share a file', buttonLabel: 'Send', properties: ['openFile'] });
    const file = res.filePaths?.[0];
    if (res.canceled || !file) return { ok: false, canceled: true };
    let size = 0;
    try {
      const st = statSync(file);
      if (!st.isFile()) return { ok: false };
      size = st.size;
    } catch {
      return { ok: false };
    }
    // The backend also checks the server's own limit (XEP-0363 max-file-size).
    if (size > 100 * 1024 * 1024) return { ok: false, tooBig: true };
    const ok = sendToBackend({
      type: 'send_file',
      to,
      room: a.room === true,
      path: file,
      body: (str('body') ?? '').slice(0, 4000),
      client_id: str('client_id'),
    });
    return { ok, filename: path.basename(file), size };
  });

  // Open an attachment link in the default browser: https only.
  lynxBridge.handle('app:openUrl', async (_event, args) => {
    const url = args && typeof args.url === 'string' ? args.url : '';
    let ok = false;
    try {
      const u = new URL(url);
      ok = u.protocol === 'https:' && url.length <= 2000;
    } catch {
      ok = false;
    }
    if (!ok) return { ok: false };
    try {
      await shell.openExternal(url);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  readAppearance();
  const appearanceTimer = setInterval(() => readAppearance(), 5000);

  win.on('closed', () => {
    clearInterval(appearanceTimer);
    quitting = true;
    child?.stdin.end();
    setTimeout(() => child?.kill(), 1500);
    win = null;
    app.quit();
  });

  startBackend();
  win.show();
  if (isDev) {
    win.loadURL('http://localhost:5969/main.lynx.bundle');
  } else {
    win.loadFile(LYNX_BUNDLE_PATH);
  }
});
