// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Where a server or folder dragged on the server bar can go, and what it can go together with. Plain sums, used while the finger moves
// (on Lynx's main thread, imported as a shared module) and at the drop.
// The bar is one column of equal rows: servers, folders, and an open folder's servers under it.

import type { RailEntry } from './sbmodel';
import type { SbGuild } from './xmpp';

/** The height of a row. */
export const ROW = 52;
/** At the end of an open folder there are two places: in it, and under it. How far apart they are. */
const EDGE = 22;

export interface RailRow {
  /** The server's id, or the folder's. */
  id: string;
  folder: boolean;
  /** A folder that shows its servers. */
  open: boolean;
  /** The row of the folder this server is in, or -1. */
  home: number;
  /** Rows that move with it: itself, and an open folder's servers. */
  span: number;
}

/** Before row `gap`, and in the folder at row `home` (or -1). */
export interface Place {
  gap: number;
  home: number;
}

export function railRows(entries: RailEntry[], isOpen: (folder: number) => boolean): RailRow[] {
  const out: RailRow[] = [];
  for (const e of entries) {
    if (e.kind === 'guild') {
      out.push({ id: e.guild.id, folder: false, open: false, home: -1, span: 1 });
      continue;
    }
    const at = out.length;
    const open = isOpen(e.id);
    out.push({ id: String(e.id), folder: true, open, home: -1, span: open ? e.guilds.length + 1 : 1 });
    if (open) for (const g of e.guilds) out.push({ id: g.id, folder: false, open: false, home: at, span: 1 });
  }
  return out;
}

/** The place nearest to row `i` moved by `dy`. Its own place is `{ gap: i, home: rows[i].home }`. */
export function placeAt(rows: RailRow[], i: number, dy: number): Place {
  const me = rows[i];
  const end = i + me.span;
  let best: Place = { gap: i, home: me.home };
  let near = Math.abs(dy);
  const offer = (gap: number, home: number, y: number) => {
    const d = Math.abs(dy - y);
    if (d < near) {
      near = d;
      best = { gap, home };
    }
  };
  for (let g = 0; g <= rows.length; g++) {
    // Around itself is one place.
    if (g > i && g <= end) continue;
    const here = g === i;
    const next = rows[here ? end : g];
    const prev = rows[g - 1];
    const y = here ? 0 : (g < i ? g - i : g - end) * ROW;
    if (next && next.home >= 0) {
      // Between a folder's servers: folders don't go into folders.
      if (!me.folder) offer(g, next.home, y);
      continue;
    }
    const last = prev ? (prev.open ? g - 1 : prev.home) : -1;
    if (last < 0 || me.folder) offer(g, -1, y);
    else {
      // Whole rows keep it on the side of the folder's edge it came from.
      const inside = me.home === last;
      offer(g, last, inside ? y : y - EDGE);
      offer(g, -1, inside ? y + EDGE : y);
    }
  }
  return best;
}

/** This near to the middle of a server or a closed folder (px) counts as on it. */
const ONTO = 14;

/** Whether what is held (row `i`) can go together with row `k`: two servers, or a server and a closed folder. */
const takes = (rows: RailRow[], i: number, k: number) => !rows[i].folder && k !== i && rows[k].home < 0 && !rows[k].open;

/**
 * What the bar shows while row `i` is held, moved by `dy`: the room it makes (`to`) and what it is on
 * (`onto`, or -1). `cur` is the room it made until now. What it could go together with stays where it
 * is until the held one is past it; otherwise it would step aside before one gets there.
 */
export function hover(rows: RailRow[], i: number, dy: number, cur: Place): { to: Place; onto: number } {
  const now = makeRoom(rows, i, cur);
  const rest = restAt(rows, i, cur);
  const way = dy < rest ? -1 : 1;
  const early = (to: Place) => {
    const then = makeRoom(rows, i, to);
    return rows.some((_, k) => then[k] !== now[k] && takes(rows, i, k) && way * (dy - (k - i) * ROW - now[k]) < ONTO);
  };
  let to = placeAt(rows, i, dy);
  if (early(to)) {
    // Up to the one it is on, or about to be.
    const before = placeAt(rows, i, dy - way * ROW);
    to = way * (restAt(rows, i, before) - rest) > 0 && !early(before) ? before : cur;
  }
  const room = makeRoom(rows, i, to);
  return { to, onto: rows.findIndex((_, k) => takes(rows, i, k) && Math.abs(dy - (k - i) * ROW - room[k]) <= ONTO) };
}

/** Row `i` goes: the room the others make, as if it were dropped past the end. */
export const gone = (rows: RailRow[]): Place => ({ gap: rows.length, home: -1 });

/** Calls `step` every frame until it says false. (Lynx's main thread has no timers.) */
export function everyFrame(step: () => boolean) {
  const next = () => {
    if (step()) requestAnimationFrame(next);
  };
  requestAnimationFrame(next);
}

/** How far each row moves to make room for row `i` at `to`. The dragged rows themselves: 0. */
export function makeRoom(rows: RailRow[], i: number, to: Place): number[] {
  const len = rows[i].span;
  const end = i + len;
  return rows.map((_, k) => (k >= end && k < to.gap ? -len * ROW : k < i && k >= to.gap ? len * ROW : 0));
}

/** Where row `i` comes to rest at `to`, from where it is now. */
export const restAt = (rows: RailRow[], i: number, to: Place): number => (to.gap <= i ? to.gap - i : to.gap - i - rows[i].span) * ROW;

/** The coloured back of the open folder at row `f` while row `i` is over `to`: how far its top and bottom move. */
export function folderBack(rows: RailRow[], f: number, i: number, to: Place): { top: number; bottom: number } {
  const top = makeRoom(rows, i, to)[f];
  const grow = (to.home === f ? 1 : 0) - (rows[i].home === f ? 1 : 0);
  return { top, bottom: top + grow * ROW };
}

/** The list after the server at row `i` is let go on row `onto`: in that folder, or in a new one (`id`) where the other server was. */
export function joined(entries: RailEntry[], rows: RailRow[], i: number, onto: number, id: number): RailEntry[] {
  const me = rows[i].id;
  const at = rows[onto];
  const guild = entries.flatMap((e) => (e.kind === 'guild' ? [e.guild] : e.guilds)).find((g) => g.id === me);
  if (!guild || !takes(rows, i, onto)) return entries;
  return entries.flatMap((e): RailEntry[] => {
    if (e.kind === 'guild') {
      if (e.guild.id === me) return [];
      return !at.folder && e.guild.id === at.id ? [{ kind: 'folder', id, name: '', color: null, guilds: [e.guild, guild] }] : [e];
    }
    const guilds = e.guilds.filter((g) => g.id !== me);
    if (at.folder && String(e.id) === at.id) return [{ ...e, guilds: [...guilds, guild] }];
    return guilds.length ? [{ ...e, guilds }] : [];
  });
}

/** The list after the drop. A folder left empty goes. */
export function dropped(entries: RailEntry[], rows: RailRow[], i: number, to: Place): RailEntry[] {
  const me = rows[i];
  const mine = (k: number) => k >= i && k < i + me.span;
  // Top-level rows and entries come in the same order.
  const before = rows.filter((r, k) => r.home < 0 && k < to.gap && !mine(k)).length;
  if (me.folder) {
    const e = entries.find((x) => x.kind === 'folder' && String(x.id) === me.id);
    if (!e) return entries;
    const rest = entries.filter((x) => x !== e);
    return [...rest.slice(0, before), e, ...rest.slice(before)];
  }
  let guild: SbGuild | undefined;
  const take = (g: SbGuild) => g.id !== me.id || ((guild = g), false);
  const rest = entries.flatMap((e): RailEntry[] => (e.kind === 'guild' ? (take(e.guild) ? [e] : []) : [{ ...e, guilds: e.guilds.filter(take) }]));
  if (!guild) return entries;
  if (to.home < 0) rest.splice(before, 0, { kind: 'guild', guild });
  else {
    const at = rows.filter((r, k) => r.home === to.home && k < to.gap && !mine(k)).length;
    const folder = rest.find((e) => e.kind === 'folder' && String(e.id) === rows[to.home].id);
    if (folder?.kind !== 'folder') return entries;
    folder.guilds.splice(at, 0, guild);
  }
  return rest.filter((e) => e.kind === 'guild' || e.guilds.length);
}
