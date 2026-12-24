// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors
import { describe, expect, test } from '@rstest/core';
import { render, act } from '@lynx-js/react/testing-library';
import { useState } from '@lynx-js/react';
import { SbView, same, steady } from '../steady';
import { sbInitial, sbReduce, type SbState } from '../sbmodel';
import { setCompact } from '../ui';

const st = (o: Partial<SbState> = {}): SbState => ({ ...sbInitial, ...o });

/** Draws `C` inside a parent whose props a test can change. */
function mount<P extends object>(C: (p: P) => any, first: P) {
  let set: (p: P) => void = () => {};
  function Top() {
    const [p, setP] = useState(first);
    set = setP;
    return <C {...p} />;
  }
  render(<Top />);
  return (p: P) => act(() => set(p));
}

describe('steady', () => {
  test('draws again only for the state it reads, and shows the new value', () => {
    let n = 0;
    let seen = '';
    const C = steady(({ s }: { s: SbState }) => ((n += 1), (seen = s.view), (<text>{s.view}</text>)));
    let s = st({ view: '1' });
    const put = mount(C, { s });
    expect([n, seen]).toEqual([1, '1']);
    put({ s: (s = { ...s, typing: {} }) });
    put({ s: (s = { ...s, users: {}, speaking: { a: true } }) });
    expect(n).toBe(1);
    put({ s: (s = { ...s, view: '2' }) });
    expect([n, seen]).toEqual([2, '2']);
  });

  test('what a steady part inside reads reaches it through the parts around it', () => {
    let outer = 0;
    let inner = '';
    const In = steady(({ s }: { s: SbState }) => ((inner = s.instance), (<text>{s.instance}</text>)));
    const Out = steady(({ s }: { s: SbState }) => ((outer += 1), (<view><In s={s} /></view>)));
    let s = st({ instance: 'a' });
    const put = mount(Out, { s });
    put({ s: (s = { ...s, instance: 'b' }) });
    expect(inner).toBe('b');
    const before = outer;
    put({ s: (s = { ...s, typing: {} }) });
    expect(outer).toBe(before);
  });

  test('state read only later (in a handler) is the newest, and counts from then on', () => {
    let n = 0;
    let read: () => boolean = () => false;
    const C = steady(({ s }: { s: SbState }) => ((n += 1), (read = () => s.hidden), (<view />)));
    let s = st({ hidden: false });
    const put = mount(C, { s });
    put({ s: (s = { ...s, hidden: true }) });
    expect(n).toBe(1);
    expect(read()).toBe(true);
    put({ s: (s = { ...s, hidden: false }) });
    expect(n).toBe(2);
    expect(read()).toBe(false);
  });

  test('a new handler draws nothing, and the newest one runs', () => {
    let n = 0;
    let tap = () => {};
    const got: number[] = [];
    const C = steady(({ onTap }: { onTap?: () => void }) => ((n += 1), (tap = onTap ?? (() => got.push(-1))), (<view />)));
    const put = mount(C, { onTap: () => got.push(1) } as { onTap?: () => void });
    const held = tap;
    put({ onTap: () => got.push(2) });
    expect(n).toBe(1);
    held();
    expect(got).toEqual([2]);
    put({ onTap: undefined });
    expect(n).toBe(2);
    tap();
    expect(got).toEqual([2, -1]);
    put({});
    put({ onTap: () => got.push(3) });
    tap();
    expect(got).toEqual([2, -1, 3]);
  });

  test('a function whose answer is drawn is `raw`', () => {
    let n = 0;
    const C = steady(({ bar }: { bar: () => any }) => ((n += 1), (<view>{bar()}</view>)), { raw: ['bar'] });
    const put = mount(C, { bar: () => <text>a</text> });
    put({ bar: () => <text>b</text> });
    expect(n).toBe(2);
  });

  test('a bag of handlers and values', () => {
    let n = 0;
    let last: any = null;
    type Ctx = { s: SbState; flash: string | null; go: () => string };
    const C = steady(({ ctx }: { ctx: Ctx }) => ((n += 1), (last = ctx), (<text>{ctx.flash ?? ctx.s.view}</text>)), { bags: ['ctx'] });
    const s = st({ view: '1' });
    const put = mount(C, { ctx: { s, flash: null as string | null, go: () => 'a' } });
    put({ ctx: { s: { ...s, typing: {} }, flash: null, go: () => 'b' } });
    expect(n).toBe(1);
    expect(last.go()).toBe('b');
    put({ ctx: { s, flash: 'x', go: () => 'c' } });
    expect(n).toBe(2);
    expect(last.flash).toBe('x');
    put({ ctx: { s: { ...s, view: '2' }, flash: 'x', go: () => 'c' } });
    expect(n).toBe(3);
    expect(last.s.view).toBe('2');
  });

  test('its own state still draws it, and later changes still arrive', () => {
    let set: (v: number) => void = () => {};
    let seen = '';
    const C = steady(({ label }: { label: string }) => {
      const [v, setV] = useState(0);
      set = setV;
      seen = `${label}${v}`;
      return <text>{seen}</text>;
    });
    const put = mount(C, { label: 'a' });
    act(() => set(1));
    expect(seen).toBe('a1');
    put({ label: 'a' });
    put({ label: 'b' });
    expect(seen).toBe('b1');
  });

  test('a resized window draws everything again', () => {
    let n = 0;
    const C = steady((_: { a: number }) => ((n += 1), (<view />)));
    const put = mount(C, { a: 1 });
    setCompact(true, 390);
    put({ a: 1 });
    expect(n).toBe(2);
    setCompact(false, 0);
    put({ a: 1 });
    expect(n).toBe(3);
  });

  test('comparing: by what lists and small objects hold', () => {
    const m = { key: 'a' };
    expect(same([m, m], [m, m])).toBe(true);
    expect(same([{ a: 1 }], [{ a: 1 }])).toBe(true);
    expect(same([{ a: 1 }], [{ a: 2 }])).toBe(false);
    expect(same([m], [m, m])).toBe(false);
    expect(same({}, {})).toBe(true);
    expect(same({ a: undefined }, { b: undefined })).toBe(false);
    expect(same(null, {})).toBe(false);
    expect(same([[[1]]], [[[1]]])).toBe(false);
    expect(same(() => 1, () => 1)).toBe(false);
  });

  test('the view covers every part of the state, before and after events', () => {
    let s = sbReduce(sbInitial, { t: 'connect', instance: 'x' } as any);
    s = sbReduce(s, { t: 'signout' });
    const v = new SbView(s) as unknown as Record<string, unknown>;
    for (const k of Object.keys(s)) expect(v[k]).toBe((s as any)[k]);
  });
});
