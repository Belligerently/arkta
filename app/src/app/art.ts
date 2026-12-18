// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

/**
 * Original sign-in illustration, drawn as SVG and rendered with Lynx's <svg>.
 *
 * It shows federation: your account's server (the signal-coloured relay in
 * the middle) linked to other servers and the people on them. One route is
 * lit, carrying a message. It is decoration only: no data in it is real.
 */
import type { Palette } from './ui';

type Pt = [number, number];

function hex(h: number, s: number, l: number): string {
  s /= 100;
  l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const c = (x: number) =>
    Math.round(x * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${c(f(0))}${c(f(8))}${c(f(4))}`;
}

const r1 = (n: number) => Math.round(n * 10) / 10;

/** A point on the quadratic curve a→b bent by `bend` (perpendicular offset). */
function curve(a: Pt, b: Pt, bend: number) {
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  const c: Pt = [mx - (dy / len) * bend, my + (dx / len) * bend];
  const at = (t: number): Pt => [
    (1 - t) * (1 - t) * a[0] + 2 * (1 - t) * t * c[0] + t * t * b[0],
    (1 - t) * (1 - t) * a[1] + 2 * (1 - t) * t * c[1] + t * t * b[1],
  ];
  return { d: `M${r1(a[0])},${r1(a[1])} Q${r1(c[0])},${r1(c[1])} ${r1(b[0])},${r1(b[1])}`, at };
}

export function loginArt(p: Palette): string {
  const dark = p.dark;
  const { bg, card, edge, route, dot, bar } = p.art;
  const W = 900;
  const H = 900;
  const C: Pt = [450, 430];
  const out: string[] = [];

  out.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="${bg}"/>`);

  // Dot grid.
  for (let y = 15; y < H; y += 30) for (let x = 15; x < W; x += 30) out.push(`<circle cx="${x}" cy="${y}" r="1.3" fill="${dot}"/>`);

  // Orbits.
  for (const [r, dash] of [
    [150, ''],
    [245, '4 8'],
    [345, ''],
    [455, '2 10'],
  ] as const) {
    out.push(`<circle cx="${C[0]}" cy="${C[1]}" r="${r}" fill="none" stroke="${edge}" stroke-width="1.5"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`);
  }

  // Servers and people around the relay: [position, size, hue, kind].
  const nodes: { at: Pt; s: number; h: number; kind: 'person' | 'server'; bend: number; lit?: boolean }[] = [
    { at: [205, 245], s: 74, h: 18, kind: 'person', bend: -40 },
    { at: [705, 205], s: 80, h: 205, kind: 'person', bend: 50, lit: true },
    { at: [770, 545], s: 70, h: 150, kind: 'server', bend: -30 },
    { at: [235, 650], s: 76, h: 265, kind: 'person', bend: 45 },
    { at: [462, 688], s: 54, h: 40, kind: 'server', bend: -25 },
    { at: [110, 455], s: 54, h: 330, kind: 'server', bend: 30 },
    { at: [620, 60], s: 46, h: 95, kind: 'server', bend: -20 },
  ];

  // Routes first, so nodes sit on top.
  const lit: { at: (t: number) => Pt }[] = [];
  for (const n of nodes) {
    const c = curve(C, n.at, n.bend);
    if (n.lit) {
      out.push(`<path d="${c.d}" fill="none" stroke="${p.accent}" stroke-width="3" stroke-linecap="round"/>`);
      lit.push(c);
    } else {
      out.push(`<path d="${c.d}" fill="none" stroke="${route}" stroke-width="2" stroke-linecap="round"/>`);
    }
  }
  // A side link between two remote servers.
  out.push(`<path d="${curve(nodes[2].at, nodes[4].at, -60).d}" fill="none" stroke="${route}" stroke-width="2" stroke-dasharray="3 7" stroke-linecap="round"/>`);
  out.push(`<path d="${curve(nodes[0].at, nodes[5].at, 40).d}" fill="none" stroke="${route}" stroke-width="2" stroke-dasharray="3 7" stroke-linecap="round"/>`);

  // Packets on the lit route.
  for (const c of lit) {
    for (const [t, r] of [
      [0.3, 4],
      [0.52, 6],
      [0.72, 4],
    ] as const) {
      const [x, y] = c.at(t);
      out.push(`<circle cx="${r1(x)}" cy="${r1(y)}" r="${r + 5}" fill="${p.accent}" fill-opacity="0.18"/>`);
      out.push(`<circle cx="${r1(x)}" cy="${r1(y)}" r="${r}" fill="${p.accent}"/>`);
    }
  }

  // Nodes.
  for (const n of nodes) {
    const [x, y] = n.at;
    const s = n.s;
    const tileBg = dark ? hex(n.h, 22, 22) : hex(n.h, 48, 88);
    const tileFg = dark ? hex(n.h, 42, 68) : hex(n.h, 34, 44);
    const rx = n.kind === 'person' ? s / 2 : s * (p.look === 'm3' ? 0.36 : 0.28);
    out.push(`<rect x="${x - s / 2 - 6}" y="${y - s / 2 - 6}" width="${s + 12}" height="${s + 12}" rx="${rx + 6}" fill="${card}" stroke="${n.lit ? p.accent : edge}" stroke-width="${n.lit ? 2 : 1.5}"/>`);
    out.push(`<rect x="${x - s / 2}" y="${y - s / 2}" width="${s}" height="${s}" rx="${rx}" fill="${tileBg}"/>`);
    if (n.kind === 'person') {
      const k = s / 74;
      out.push(`<circle cx="${x}" cy="${r1(y - 8 * k)}" r="${r1(11 * k)}" fill="${tileFg}"/>`);
      out.push(
        `<path d="M${r1(x - 19 * k)},${r1(y + 22 * k)} C${r1(x - 19 * k)},${r1(y + 7 * k)} ${r1(x + 19 * k)},${r1(y + 7 * k)} ${r1(x + 19 * k)},${r1(y + 22 * k)} Z" fill="${tileFg}"/>`,
      );
    } else {
      // A small stack of server units.
      const w = s * 0.5;
      const h = s * 0.13;
      for (let i = -1; i <= 1; i++) {
        const yy = y + i * h * 1.55 - h / 2;
        out.push(`<rect x="${r1(x - w / 2)}" y="${r1(yy)}" width="${r1(w)}" height="${r1(h)}" rx="${r1(h / 2)}" fill="${tileFg}"/>`);
        out.push(`<circle cx="${r1(x + w / 2 - h * 0.7)}" cy="${r1(yy + h / 2)}" r="${r1(h * 0.22)}" fill="${tileBg}"/>`);
      }
    }
  }

  // The relay itself: your server.
  out.push(`<circle cx="${C[0]}" cy="${C[1]}" r="104" fill="${p.accent}" fill-opacity="0.07"/>`);
  out.push(`<circle cx="${C[0]}" cy="${C[1]}" r="78" fill="${p.accent}" fill-opacity="0.12"/>`);
  out.push(`<circle cx="${C[0]}" cy="${C[1]}" r="54" fill="${p.accent}"/>`);
  out.push(`<circle cx="${C[0]}" cy="${C[1]}" r="24" fill="none" stroke="${p.onAccent}" stroke-width="5"/>`);
  out.push(`<circle cx="${C[0]}" cy="${C[1]}" r="7" fill="${p.onAccent}"/>`);

  // Message bubbles in flight (abstract lines, no text).
  const bubble = (x: number, y: number, w: number, h: number, fill: string, stroke: string | null, bars: number[], barFill: string, tail: 'l' | 'r') => {
    const tx = tail === 'l' ? x + 18 : x + w - 18;
    const dir = tail === 'l' ? -1 : 1;
    out.push(`<path d="M${tx},${y + h - 2} L${tx + dir * 4},${y + h + 12} L${tx - dir * 14},${y + h - 2} Z" fill="${fill}"/>`);
    out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2.6}" fill="${fill}"${stroke ? ` stroke="${stroke}" stroke-width="1.5"` : ''}/>`);
    bars.forEach((bw, i) => out.push(`<rect x="${x + 18}" y="${y + 18 + i * 16}" width="${bw}" height="8" rx="4" fill="${barFill}"/>`));
  };
  bubble(245, 120, 200, 66, card, edge, [140, 96], bar, 'l');
  bubble(478, 168, 160, 50, p.ink, null, [118], p.art.inkBar, 'r');
  bubble(560, 640, 196, 66, card, edge, [150, 70], bar, 'r');

  // Someone typing.
  out.push(`<rect x="285" y="545" width="78" height="38" rx="19" fill="${card}" stroke="${edge}" stroke-width="1.5"/>`);
  for (const [i, o] of [
    [0, 1],
    [1, 0.6],
    [2, 0.3],
  ] as const)
    out.push(`<circle cx="${306 + i * 18}" cy="564" r="5" fill="${p.text2}" fill-opacity="${o}"/>`);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice">${out.join('')}</svg>`;
}
