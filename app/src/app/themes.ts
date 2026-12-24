// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Themes from plugins: a few colours in, every colour the app uses out. They change colours only;
// shapes and sizes stay with the style (Arkta or Material 3 Expressive).

import { BASE_VARS } from './themebase';
import { PALETTE, themeKey, type Look, type Mode, type Palette } from './ui';
import type { Plugin, ThemeColors } from './xmpp';

type Rgb = [number, number, number];
const rgb = (h: string): Rgb => {
  const n = parseInt(h.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
};
const hex = (c: Rgb) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
/** `t` of the way from one colour to another. */
export const mix = (a: string, b: string, t: number) => {
  const [x, y] = [rgb(a), rgb(b)];
  return hex([0, 1, 2].map((i) => x[i] + (y[i] - x[i]) * t) as Rgb);
};
const alpha = (h: string, a: number) => `rgba(${rgb(h).join(', ')}, ${a})`;
const light = (h: string) => {
  const [r, g, b] = rgb(h).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string) => {
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
/** Text for a filled button or bubble: a very dark or a very light shade of it, whichever reads better. */
export const onColor = (c: string) => {
  const [d, l] = [mix(c, '#000000', 0.82), mix(c, '#ffffff', 0.94)];
  return contrast(c, d) > contrast(c, l) ? d : l;
};

function shades(c: ThemeColors, look: Look) {
  const m3 = look === 'm3';
  return {
    text2: mix(c.text, c.surface, 0.28),
    text3: mix(c.text, c.surface, 0.5),
    onAccent: onColor(c.accent),
    onOwn: onColor(c.own),
    // The selected row, and Material's tonal buttons.
    active: m3 ? mix(c.surface, c.accent, 0.26) : c.surface,
    tonal: mix(c.surface, c.accent, 0.26),
    field: m3 ? mix(c.surface, c.text, 0.13) : mix(c.surface, c.raised, 0.6),
    edge: mix(c.surface, c.text, 0.2),
  };
}

/** Every colour variable, for the root element. */
export function themeVars(c: ThemeColors, look: Look, mode: Mode): Record<string, string> {
  const m3 = look === 'm3';
  const s = shades(c, look);
  const none = 'rgba(0, 0, 0, 0)';
  return {
    ...BASE_VARS[themeKey(look, mode)],
    '--chrome': c.background,
    '--canvas': c.surface,
    '--raised': c.raised,
    '--sunken': mix(c.surface, c.background, 0.5),
    '--field': s.field,
    '--field-quiet': m3 ? s.field : alpha(c.text, 0.07),
    '--field-border': m3 ? s.edge : alpha(c.text, 0.14),
    '--hover': alpha(c.text, m3 ? 0.08 : 0.055),
    '--press': alpha(c.text, m3 ? 0.12 : 0.09),
    '--line': alpha(c.text, m3 ? 0.14 : 0.085),
    '--line-strong': m3 ? s.edge : alpha(c.text, 0.14),
    '--text': c.text,
    '--text-2': s.text2,
    '--text-3': s.text3,
    '--signal': c.accent,
    '--held': alpha(c.accent, 0.22),
    '--signal-hover': mix(c.accent, c.text, 0.2),
    '--signal-tint': alpha(c.accent, 0.13),
    '--on-signal': s.onAccent,
    '--ink': c.own,
    '--on-ink': s.onOwn,
    '--bubble': m3 && mode === 'light' ? mix(c.surface, c.background, 0.8) : c.raised,
    '--bubble-border': m3 ? none : alpha(c.text, 0.07),
    '--danger': c.danger,
    '--danger-tint': alpha(c.danger, 0.1),
    '--warn': c.warn,
    '--warn-tint': alpha(c.warn, 0.13),
    '--ok': c.ok,
    '--ok-tint': alpha(c.ok, 0.12),
    '--row-active': s.active,
    '--tab-on': m3 ? s.tonal : c.raised,
    '--tabs-bg': m3 ? none : alpha(c.text, 0.07),
    '--tabs-border': m3 ? s.text3 : none,
    '--btn2-bg': m3 ? s.tonal : c.raised,
    '--btn2-border': m3 ? none : alpha(c.text, 0.14),
    '--btn2-hover': m3 ? mix(s.tonal, c.text, 0.08) : mix(c.surface, c.background, 0.5),
    '--menu-hover-bg': m3 ? alpha(c.text, 0.08) : c.accent,
    '--menu-hover-text': m3 ? c.text : s.onAccent,
  };
}

/** The same colours for what is drawn from code (icons, avatars, previews). */
export function themePalette(c: ThemeColors, look: Look, mode: Mode): Palette {
  const s = shades(c, look);
  const m3 = look === 'm3';
  return {
    ...PALETTE[themeKey(look, mode)],
    text: c.text,
    text2: s.text2,
    text3: s.text3,
    accent: c.accent,
    onAccent: s.onAccent,
    ink: c.own,
    onInk: s.onOwn,
    danger: c.danger,
    warn: c.warn,
    ok: c.ok,
    away: c.warn,
    dnd: c.danger,
    ring: c.background,
    canvas: c.surface,
    rowActive: s.active,
    menuHoverFg: m3 ? c.text : s.onAccent,
    art: { bg: c.background, card: c.raised, edge: s.edge, route: mix(c.surface, c.text, 0.24), dot: mix(c.background, c.text, 0.1), bar: mix(c.raised, c.text, 0.18), inkBar: mix(c.own, s.onOwn, 0.45) },
  };
}

/** A plugin's theme in use: one side can be missing, then the other always shows. */
export interface Skin {
  id: string;
  light?: ThemeColors;
  dark?: ThemeColors;
}
const KEYS = ['background', 'surface', 'raised', 'text', 'accent', 'own', 'danger', 'warn', 'ok'] as const;

/** `id|light|dark` as kept in the settings, so the first frame already has the colours. */
export const skinText = (p: Pick<Plugin, 'id' | 'light' | 'dark'>) =>
  [p.id, ...[p.light, p.dark].map((c) => (c ? KEYS.map((k) => c[k].slice(1)).join('') : ''))].join('|');

export function readSkin(text: string | undefined): Skin | null {
  const m = /^([a-z0-9-]{1,40})\|((?:[0-9a-f]{54})?)\|((?:[0-9a-f]{54})?)$/.exec(text ?? '');
  if (!m || !(m[2] || m[3])) return null;
  const side = (s: string) => (s ? (Object.fromEntries(KEYS.map((k, i) => [k, `#${s.slice(i * 6, i * 6 + 6)}`])) as unknown as ThemeColors) : undefined);
  return { id: m[1], light: side(m[2]), dark: side(m[3]) };
}

/** Light or dark, as far as the theme has both. */
export const skinMode = (s: Skin | null, mode: Mode): Mode => (!s || s[mode] ? mode : mode === 'dark' ? 'light' : 'dark');
