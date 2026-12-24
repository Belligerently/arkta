// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from '@rstest/core';
import { BASE_VARS } from '../themebase.js';
import { contrast, onColor, readSkin, skinMode, skinText, themePalette, themeVars } from '../themes.js';

const app = join(process.cwd(), 'src/app');
const css = readFileSync(join(app, 'App.css'), 'utf8') + readFileSync(join(app, 'xmpp-extra.css'), 'utf8');
const dir = join(process.cwd(), '../backend/assets/themes');
const themes = readdirSync(dir).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));

describe('Themes', () => {
  it("the table of Arkta's own colours is what the CSS says", () => {
    for (const [name, vars] of Object.entries(BASE_VARS)) {
      const found: Record<string, string> = {};
      for (const [, body] of css.matchAll(new RegExp(`^\\.${name} \\{([^}]*)\\}`, 'gm'))) for (const [, k, v] of body.matchAll(/(--[\w-]+):\s*(#[^;]+|rgba[^;]+);/g)) found[k] = v;
      expect(vars).toEqual(found);
    }
  });
  it('a theme sets every colour, readably, in both styles', () => {
    for (const t of themes)
      for (const mode of ['light', 'dark'] as const)
        for (const look of ['arkta', 'm3'] as const) {
          if (!t[mode]) continue;
          const v = themeVars(t[mode], look, mode);
          expect(Object.keys(v).sort()).toEqual(Object.keys(BASE_VARS.light).sort());
          for (const x of Object.values(v)) expect(x).toMatch(/^(#[0-9a-f]{6}|rgba\(\d+, \d+, \d+, [\d.]+\))$/);
          const p = themePalette(t[mode], look, mode);
          for (const [a, b, least] of [[p.text, p.canvas, 7], [p.text, v['--raised'], 7], [p.text2, p.canvas, 4.5], [p.text2, p.ring, 4.5], [p.text3, p.canvas, 2.4], [p.onAccent, p.accent, 4.5], [p.onInk, p.ink, 4.5], [p.accent, p.canvas, 3], [p.danger, p.canvas, 3]] as const)
            expect([t.id, mode, look, a, b, contrast(a, b) >= least]).toEqual([t.id, mode, look, a, b, true]);
        }
  });
  it('goes through the settings unchanged, and nothing else is taken', () => {
    for (const t of themes) {
      expect(skinText(t).length).toBeLessThan(512);
      expect(readSkin(skinText(t))).toEqual({ id: t.id, light: t.light, dark: t.dark });
    }
    for (const bad of [undefined, '', 'x||', 'x|123|', `x|${'g'.repeat(54)}|`, `X Y|${'0'.repeat(54)}|`]) expect(readSkin(bad)).toBeNull();
  });
  it('a theme with one side always shows it', () => {
    const night = readSkin(`x||${'0'.repeat(54)}`);
    expect([skinMode(night, 'light'), skinMode(night, 'dark'), skinMode(null, 'light')]).toEqual(['dark', 'dark', 'light']);
    expect([contrast(onColor('#ffff00'), '#ffff00') > 7, contrast(onColor('#101010'), '#101010') > 7]).toEqual([true, true]);
  });
});
