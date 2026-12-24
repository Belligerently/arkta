// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors
//
// Drawing only what changed. Every event (a message somewhere, someone going idle, a loaded picture)
// makes a new state, and without this every message, channel and member on screen was built again for
// it: slow, and several MB of rubbish each time.
//
//   const Rail = steady(RailView);
//
// The wrapped component is drawn again when one of its props changed, where:
//  - functions count as unchanged and always call the newest version, so handlers are never stale.
//    (Only for functions that do something. One whose answer is drawn goes in `raw`.)
//  - Spacebar's whole state (`s`) counts as changed only if a part of it that this component, or
//    anything inside it, has ever read did. What it reads is noted as it reads it.
//  - lists and small objects are compared by what they hold.
import { useRef } from '@lynx-js/react';
import { sbInitial, type SbState } from './sbmodel';
import { lookKey } from './ui';

type Dict = Record<string, any>;

/** Spacebar's state as one component sees it: always the newest, noting which parts are read. */
export class SbView {
  $: Dict;
  /** Parts read so far, with the value last drawn. */
  read = new Map<string, unknown>();
  constructor(s: Dict) {
    this.$ = s;
  }
  /** Points it at the newest state. Whether a part that was read is different now. */
  moved(s: Dict): boolean {
    this.$ = s;
    let yes = false;
    for (const [k, v] of this.read) {
      const now = s[k];
      if (now === v) continue;
      this.read.set(k, now);
      yes = true;
    }
    return yes;
  }
}
for (const k of Object.keys(sbInitial)) {
  Object.defineProperty(SbView.prototype, k, {
    get(this: SbView) {
      const v = this.$[k];
      if (!this.read.has(k)) this.read.set(k, v);
      return v;
    },
  });
}

const isPlain = (v: any): v is Dict => !!v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;

/** The same value, or a list / plain object holding the same things (`depth` levels down). */
export function same(a: any, b: any, depth = 2): boolean {
  if (Object.is(a, b)) return true;
  if (!depth || !a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!same(a[i], b[i], depth - 1)) return false;
    return true;
  }
  if (!isPlain(a) || !isPlain(b)) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (!(k in b) || !same(a[k], b[k], depth - 1)) return false;
  return true;
}

/** One object's worth of props, kept the same object between draws. */
class Kept {
  /** What the component gets. */
  out: Dict = {};
  /** The newest props as given. */
  now: Dict = {};
  private fns: Dict = {};
  private bags: Record<string, Kept> = {};
  constructor(
    private bagNames: readonly string[],
    private raw: readonly string[]
  ) {}
  /** Takes new props; whether the component has to be drawn again. */
  take(next: Dict): boolean {
    const before = this.now;
    this.now = next;
    let yes = false;
    for (const k in before) {
      if (k in next) continue;
      delete this.out[k];
      yes = true;
    }
    for (const k in next) {
      const v = next[k];
      if (typeof v === 'function' && !this.raw.includes(k)) {
        this.fns[k] ??= (...a: any[]) => this.now[k](...a);
        if (this.out[k] !== this.fns[k]) {
          this.out[k] = this.fns[k];
          yes = true;
        }
      } else if (k === 's' && v && (v instanceof SbView || 'guilds' in v)) {
        const view = this.out[k];
        if (view instanceof SbView) yes = view.moved(v) || yes;
        else {
          this.out[k] = new SbView(v);
          yes = true;
        }
      } else if (this.bagNames.includes(k) && v) {
        const bag = (this.bags[k] ??= new Kept([], this.raw));
        if (bag.take(v) || this.out[k] !== bag.out) {
          this.out[k] = bag.out;
          yes = true;
        }
      } else if (!(k in before) || !same(before[k], v)) {
        this.out[k] = v;
        yes = true;
      }
    }
    return yes;
  }
}

/**
 * `bags`: props that are objects with functions in them, treated like props themselves.
 * `raw`: functions whose result is drawn, so a new one means drawing again.
 */
export function steady<P extends object>(C: (p: P) => any, o: { bags?: (keyof P & string)[]; raw?: string[] } = {}): (p: P & { key?: string | number }) => any {
  const Steady = (props: P) => {
    const ref = useRef<{ kept: Kept; look: string; drawn: any } | null>(null);
    const me = (ref.current ??= { kept: new Kept(o.bags ?? [], o.raw ?? []), look: '', drawn: null });
    const look = lookKey();
    const changed = me.kept.take(props);
    if (changed || look !== me.look || !me.drawn) {
      me.look = look;
      const Inner = C as any;
      me.drawn = <Inner {...me.kept.out} />;
    }
    return me.drawn;
  };
  return Steady as any;
}

export type { SbState };
