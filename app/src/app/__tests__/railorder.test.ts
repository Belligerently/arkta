// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { describe, expect, test } from '@rstest/core';
import { dropped, folderBack, makeRoom, placeAt, railRows, restAt, ROW } from '../railorder';
import type { RailEntry } from '../sbmodel';

const g = (id: string): any => ({ id, name: id });
const solo = (id: string): RailEntry => ({ kind: 'guild', guild: g(id) });
const box = (id: number, ...ids: string[]): RailEntry => ({ kind: 'folder', id, name: '', color: null, guilds: ids.map(g) });
const show = (l: RailEntry[]) => l.map((e) => (e.kind === 'guild' ? e.guild.id : `${e.id}(${e.guilds.map((x) => x.id).join('')})`)).join(' ');
/** Drag what is called `id` by `n` rows. */
const drag = (l: RailEntry[], open: number[], id: string, n: number) => {
  const rows = railRows(l, (f) => open.includes(f));
  const i = rows.findIndex((r) => r.id === id);
  return show(dropped(l, rows, i, placeAt(rows, i, n * ROW)));
};

describe('dragging on the server bar', () => {
  const flat = [solo('a'), solo('b'), solo('c'), solo('d')];
  test('puts servers in order', () => {
    expect(drag(flat, [], 'a', 2)).toBe('b c a d');
    expect(drag(flat, [], 'd', -3)).toBe('d a b c');
    expect(drag(flat, [], 'b', 0.4)).toBe('a b c d');
    expect(drag(flat, [], 'b', 0.6)).toBe('a c b d');
    expect(drag(flat, [], 'b', 99)).toBe('a c d b');
    expect(drag(flat, [], 'c', -99)).toBe('c a b d');
  });

  const mixed = [solo('a'), box(1, 'x', 'y'), solo('b'), solo('c')];
  test('a closed folder is one place, and moves whole', () => {
    expect(drag(mixed, [], 'a', 1)).toBe('1(xy) a b c');
    expect(drag(mixed, [], '1', 1)).toBe('a b 1(xy) c');
    expect(drag(mixed, [], '1', -1)).toBe('1(xy) a b c');
  });

  test('an open folder moves whole, and other folders go around it', () => {
    expect(drag(mixed, [1], '1', 1)).toBe('a b 1(xy) c');
    expect(drag(mixed, [1], '1', -1)).toBe('1(xy) a b c');
    const two = [box(1, 'x', 'y'), box(2, 'z')];
    // Never into the folder it passes.
    for (let n = 0; n <= 4; n += 0.1) expect(['1(xy) 2(z)', '2(z) 1(xy)']).toContain(drag(two, [1], '2', -n));
  });

  test('servers move within, into and out of an open folder', () => {
    // Rows: a, 1, x, y, b, c
    expect(drag(mixed, [1], 'x', 1)).toBe('a 1(yx) b c');
    expect(drag(mixed, [1], 'x', -1)).toBe('a x 1(y) b c');
    expect(drag(mixed, [1], 'y', 0.3)).toBe('a 1(x) y b c');
    expect(drag(mixed, [1], 'y', 1)).toBe('a 1(x) b y c');
    expect(drag(mixed, [1], 'b', -0.3)).toBe('a 1(xyb) c');
    expect(drag(mixed, [1], 'b', -1)).toBe('a 1(xby) c');
    expect(drag(mixed, [1], 'b', -3)).toBe('a b 1(xy) c');
    expect(drag(mixed, [1], 'a', 1)).toBe('1(axy) b c');
    expect(drag(mixed, [1], 'a', 2.6)).toBe('1(xya) b c');
    expect(drag(mixed, [1], 'a', 3)).toBe('1(xy) a b c');
  });

  test('the last server to leave takes the folder with it', () => {
    expect(drag([solo('a'), box(1, 'x'), solo('b')], [1], 'x', 1)).toBe('a b x');
    expect(drag([solo('a'), box(1, 'x'), solo('b')], [1], 'x', 0.1)).toBe('a 1(x) b');
  });

  test('nothing is ever lost, and what is shown while dragging is what the drop gives', () => {
    const lists = [flat, mixed, [box(1, 'x', 'y'), box(2, 'z', 'w', 'v'), solo('a')], [solo('a'), box(1, 'x'), box(2, 'z'), box(3, 'q', 'r')]];
    for (const l of lists)
      for (const open of [[], [1], [2], [1, 2], [1, 2, 3]]) {
        const rows = railRows(l, (f) => open.includes(f));
        rows.forEach((me, i) => {
          for (let dy = -rows.length * ROW; dy <= rows.length * ROW; dy += 5) {
            const to = placeAt(rows, i, dy);
            const after = dropped(l, rows, i, to);
            const ids = (x: RailEntry[]) => x.flatMap((e) => (e.kind === 'guild' ? [e.guild.id] : e.guilds.map((s) => s.id))).sort();
            expect(ids(after)).toEqual(ids(l));
            // Each row, at the place it was slid to, in order.
            const room = makeRoom(rows, i, to);
            const at = rows.map((r, k) => ({ id: r.id, y: k * ROW + (k >= i && k < i + me.span ? restAt(rows, i, to) : room[k]) }));
            const seen = at.sort((p, q) => p.y - q.y).map((r) => r.id);
            const gone = l.filter((e) => e.kind === 'folder' && !after.some((x) => x.kind === 'folder' && x.id === e.id)).map((e: any) => String(e.id));
            expect(seen.filter((id) => !gone.includes(id))).toEqual(railRows(after, (f) => open.includes(f)).map((r) => r.id));
            // An open folder's back covers its servers, before and after.
            rows.forEach((r, f) => {
              if (!r.open || f === i) return;
              const b = folderBack(rows, f, i, to);
              const e = after.find((x) => x.kind === 'folder' && String(x.id) === r.id);
              const n = e?.kind === 'folder' ? e.guilds.length : 0;
              expect(r.span * ROW + b.bottom - b.top).toBe((n + 1) * ROW);
            });
          }
        });
      }
  });
});
