// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Settings › Plugins. Themes so far: the backend reads and checks the files (plugins.rs), this page
// lists them and turns one on.

import { useEffect, useState } from '@lynx-js/react';
import { StyleCard } from './Settings';
import { readSkin, skinMode, skinText, themePalette } from './themes';
import { Btn, IconBtn, PALETTE, Spinner, isCompact, themeKey, type Mode } from './ui';
import { pickPlugin, sendCommand, subscribe, type Plugin, type Settings } from './xmpp';

const about = (x: Plugin) => [x.description, x.built_in ? '' : x.author ? `By ${x.author}.` : '', x.light && x.dark ? '' : x.dark ? 'Dark only.' : 'Light only.'].filter(Boolean).join(' ');

export function Plugins({ settings, mode, onSkin }: { settings: Settings; /** As chosen, before a theme with one side changes it. */ mode: Mode; onSkin: (skin: string | undefined) => void }) {
  const [list, setList] = useState<Plugin[] | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  useEffect(() => {
    const off = subscribe((ev) => {
      if (ev.type !== 'plugins') return;
      setList(ev.plugins);
      const x = ev.added ? ev.plugins.find((p) => p.id === ev.added) : undefined;
      if (ev.error) setNote({ text: ev.error, bad: true });
      else if (x) {
        setNote({ text: `Added ${x.name}.`, bad: false });
        onSkin(skinText(x));
      }
    });
    void sendCommand({ type: 'get_plugins' });
    return off;
  }, []);
  const on = readSkin(settings.skin)?.id;
  const use = (skin: string | undefined) => {
    setNote(null);
    onSkin(skin);
  };
  const cards = [null, ...(list ?? [])];
  const wide = isCompact() ? 1 : 2;
  const rows = Array.from({ length: Math.ceil(cards.length / wide) }, (_, i) => cards.slice(i * wide, i * wide + wide));
  return (
    <>
      <text className="SetLabel">Themes</text>
      {rows.map((row) => (
        <view key={row[0]?.id ?? '-'} className="StyleCards PlugRow">
          {row.map((x, i) => {
            const m = x ? skinMode(x, mode) : mode;
            const colors = x?.[m];
            return (
              <>
                {i ? <view className="StyleGap" /> : null}
                <StyleCard
                  key={x?.id ?? '-'}
                  look={settings.look}
                  colors={colors ? themePalette(colors, settings.look, m) : PALETTE[themeKey(settings.look, mode)]}
                  short={wide === 1}
                  name={x?.name ?? 'No theme'}
                  desc={x ? about(x) : "Arkta's own colours."}
                  on={x ? on === x.id : !on}
                  onTap={() => use(x ? skinText(x) : undefined)}
                  extra={
                    x && !x.built_in ? (
                      <IconBtn
                        icon="trash"
                        title={`Remove ${x.name}`}
                        onTap={() => {
                          if (on === x.id) use(undefined);
                          void sendCommand({ type: 'plugin_remove', id: x.id });
                        }}
                      />
                    ) : undefined
                  }
                />
              </>
            );
          })}
          {row.length < wide ? <view className="PlugNone" /> : null}
        </view>
      ))}
      {list ? null : (
        <view className="LicWait">
          <Spinner size={14} />
        </view>
      )}
      <view className="Inline SetRow">
        <Btn label="Add a theme from a file" kind="secondary" icon="plus" onTap={() => (setNote(null), void pickPlugin())} />
      </view>
      {note ? <text className={`SetHint ${note.bad ? 'SetHint-bad' : ''}`}>{note.text}</text> : null}
      <text className="SetHint">A theme is a small file with colours in it. It has no code, so it can't read your messages or connect to anything. Arkta's docs/PLUGINS.md shows how to make one.</text>
      <text className="SetHint">Themes are the only plugins for now.</text>
    </>
  );
}
