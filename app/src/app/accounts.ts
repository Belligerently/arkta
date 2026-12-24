// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// The Spacebar accounts signed in to on this device. One is used at a time; the others wait in
// `others`. Pure functions: the host saves the result (never a password or token).

import type { Platform, SavedSbAccount } from './xmpp';

type One = Omit<SavedSbAccount, 'others'>;
const MAX_OTHERS = 9;

/** As typed ("https://Chat.Example/") or as the backend says it ("chat.example"). */
const host = (i: string) => i.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');

/**
 * Harmony runs Spacebar's software but is its own place, so it gets its own side of the app: own
 * sign-in, own accounts, own name. Every other instance is on the Spacebar side.
 */
export type SbSide = Exclude<Platform, 'xmpp'>;
export const HARMONY_HOST = 'harmony.melodychat.org';
export const SIDE_NAME: Record<Platform, string> = { xmpp: 'XMPP', spacebar: 'Spacebar', harmony: 'Harmony' };
export function sideOf(instance: string): SbSide {
  const h = host(instance).replace(/:\d+$/, '');
  return h === 'melodychat.org' || h.endsWith('.melodychat.org') ? 'harmony' : 'spacebar';
}
/** What to call the platform an instance is on. */
export const sideName = (instance: string) => SIDE_NAME[sideOf(instance)];
/** The accounts of one side, the one used last first. */
export const accountsOn = (cur: SavedSbAccount | null, side: SbSide): One[] => (cur ? [alone(cur), ...(cur.others ?? [])] : []).filter((a) => sideOf(a.instance) === side);

export const sameAccount = (a: Pick<One, 'instance' | 'login'>, b: Pick<One, 'instance' | 'login'>) =>
  host(a.instance) === host(b.instance) && a.login.trim().toLowerCase() === b.login.trim().toLowerCase();

const alone = ({ others: _, ...a }: SavedSbAccount): One => a;

/** `next` is the account in use now; the one before it joins the others if it can be switched back to. */
export function withAccount(cur: SavedSbAccount | null, next: One): SavedSbAccount {
  const before = cur ? [...(sameAccount(cur, next) ? [] : [alone(cur)]), ...(cur.others ?? [])] : [];
  const others = before.filter((a) => a.remember && !sameAccount(a, next)).slice(0, MAX_OTHERS);
  // Keep the name known for it.
  const known = [cur, ...(cur?.others ?? [])].find((a) => a && sameAccount(a, next));
  const name = next.name ?? known?.name;
  return { ...next, ...(name ? { name } : {}), ...(others.length ? { others } : {}) };
}

/**
 * The list once `c` is signed in; `cur` itself when nothing changes. It counts as remembered when it
 * came in with its saved token, or the backend said it saved one (`sb_token_saved`).
 */
export function nowUsing(cur: SavedSbAccount | null, c: { instance: string; login: string; remember: boolean; useSaved?: boolean }, name?: string): SavedSbAccount {
  const same = !!cur && sameAccount(cur, c);
  const remember = c.remember && (!!c.useSaved || (same && cur!.remember));
  if (same && cur!.remember === remember && cur!.instance === c.instance && cur!.name === name) return cur!;
  return withAccount(cur, { instance: c.instance, login: c.login, remember, name });
}

/** Change what is known about one account, wherever it is in the list. */
export function patchAccount(cur: SavedSbAccount, who: Pick<One, 'instance' | 'login'>, p: Partial<One>): SavedSbAccount {
  if (sameAccount(cur, who)) return { ...cur, ...p };
  // Another account that can't sign in by itself any more has no reason to stay listed.
  const others = (cur.others ?? []).map((a) => (sameAccount(a, who) ? { ...a, ...p } : a)).filter((a) => a.remember);
  return { ...cur, others };
}

/** Take the current account off the list; the next one, if any, takes its place. */
export function dropAccount(cur: SavedSbAccount): SavedSbAccount {
  const [next, ...others] = cur.others ?? [];
  return next ? { ...next, ...(others.length ? { others } : {}) } : { ...cur, remember: false };
}
