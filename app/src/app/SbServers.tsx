// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Your server list: the order on the rail, and folders. Synced with the instance, so other
// clients show the same. The rail itself is in Spacebar.tsx.

import { useRef, useState } from '@lynx-js/react';
import { Avatar, Btn, Field, Icon, IconBtn, Tick, mo, usePalette } from './ui';
import { SheetFrame } from './SbSheets';
import { DragList } from './DragList';
import type { Command, SbGuild } from './xmpp';
import { intoFolder, moved, newFolder, railEntries, toFolders, ungroup, type RailEntry, type SbAction, type SbState } from './sbmodel';

export const FOLDER_COLORS = [0x327ba5, 0x1abc9c, 0x2ecc71, 0xf1c40f, 0xe67e22, 0xe74c3c, 0xe91e63, 0x9b59b6, 0x607d8b];
const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;
type Folder = Extract<RailEntry, { kind: 'folder' }>;

export const folderColor = (c: number | null, fallback: string) => (c ? hex(c) : fallback);
export const folderName = (f: Folder) => f.name || f.guilds.map((g) => g.name).join(', ');

export type ArrangePage = { at: 'list' } | { at: 'server'; id: string } | { at: 'folder'; id: number } | { at: 'new'; first?: string };

/** The servers in a folder, small: up to four. */
export function FolderTile({ s, guilds, size }: { s: SbState; guilds: SbGuild[]; size: number }) {
  const one = Math.floor((size - 12) / 2);
  return (
    <view className="FolderGrid" style={{ width: `${one * 2 + 4}px` }}>
      {guilds.slice(0, 4).map((g) => (
        <view key={g.id} className="FolderMini">
          <Avatar id={g.id} label={g.name} src={s.images[`g:${g.id}`]} size={one} />
        </view>
      ))}
    </view>
  );
}

/** A new folder's id: any number other clients can hold exactly. */
export const folderId = () => 1 + Math.floor(Math.random() * 0x7ffffffe);

/** Save the server list. Shown at once; the backend says so again, or puts back what the instance has. */
export function saveServers(s: SbState, next: RailEntry[], act: (a: SbAction) => void, command: (c: Command) => void) {
  if (!s.settings) return;
  const folders = toFolders(next);
  act({ t: 'event', ev: { type: 'sb_settings', settings: { ...s.settings, folders } } });
  command({ type: 'sb_set_folders', folders });
}

/** Put servers in order and in folders. Each change is saved at once. */
export function ArrangeSheet({ s, start, exiting, onClose, command, act }: { s: SbState; start: ArrangePage; exiting: boolean; onClose: () => void; command: (c: Command) => void; act: (a: SbAction) => void }) {
  const p = usePalette();
  const [page, setPage] = useState<ArrangePage>(start);
  const entries = railEntries(s.guilds, s.settings?.folders);
  const save = (next: RailEntry[]) => saveServers(s, next, act, command);
  const folders = entries.filter((e): e is Folder => e.kind === 'folder');
  const folder = page.at === 'folder' ? folders.find((f) => f.id === page.id) : undefined;
  const server = page.at === 'server' ? s.guilds.find((g) => g.id === page.id) : undefined;
  // A folder with nothing left in it is gone.
  const at = (page.at === 'folder' && !folder) || (page.at === 'server' && !server) ? 'list' : page.at;
  const back = () => setPage({ at: 'list' });
  const title = at === 'folder' ? 'Edit folder' : at === 'server' ? server!.name : at === 'new' ? 'New folder' : 'Arrange servers';
  return (
    <SheetFrame title={title} exiting={exiting} onClose={onClose} tall>
      {!s.settings ? (
        <view className="SheetBody">
          <text className="ExplainText">Your server list hasn't come from {s.instance} yet. Try again once Arkta is connected.</text>
        </view>
      ) : (
        <view key={at} className={`Col ArrangePage ${page === start ? '' : mo(at === 'list' ? 'enter-tab-left' : 'enter-tab-right')}`}>
          {at === 'list' ? (
            <>
              <scroll-view className="SbFormScroll DragScroll" scroll-orientation="vertical">
                <view className="ArrangeBody">
                  <DragList
                    items={entries}
                    height={52}
                    keyOf={(e) => (e.kind === 'guild' ? e.guild.id : `f${e.id}`)}
                    onMove={(from, to) => save(moved(entries, from, to))}
                    render={(e) => (
                      <view className="ArrangeRow" bindtap={() => setPage(e.kind === 'guild' ? { at: 'server', id: e.guild.id } : { at: 'folder', id: e.id })}>
                        {e.kind === 'guild' ? (
                          <Avatar id={e.guild.id} label={e.guild.name} src={s.images[`g:${e.guild.id}`]} size={34} />
                        ) : (
                          <view className="ArrangeFolder" style={{ borderColor: folderColor(e.color, p.text3) }}>
                            <FolderTile s={s} guilds={e.guilds} size={34} />
                          </view>
                        )}
                        <view className="ArrangeCopy">
                          <text className="ArrangeName L1" text-maxline="1">
                            {e.kind === 'guild' ? e.guild.name : folderName(e)}
                          </text>
                          {e.kind === 'folder' ? <text className="ArrangeSub">{`Folder, ${e.guilds.length} ${e.guilds.length === 1 ? 'server' : 'servers'}`}</text> : null}
                        </view>
                        <Icon name="chevronRight" color={p.text3} size={14} />
                      </view>
                    )}
                  />
                </view>
              </scroll-view>
              <view className="SbFormFoot">
                <view className="SbFormFootRow">
                  <Btn label="New folder" kind="secondary" icon="folder" disabled={!s.guilds.length} onTap={() => setPage({ at: 'new' })} />
                  <view className="FootGap" />
                  <Btn label="Done" onTap={onClose} />
                </view>
              </view>
            </>
          ) : at === 'server' ? (
            <ServerPage s={s} guild={server!} entries={entries} folders={folders} save={save} back={back} onNew={() => setPage({ at: 'new', first: server!.id })} />
          ) : at === 'folder' ? (
            <FolderPage key={folder!.id} s={s} folder={folder!} entries={entries} save={save} back={back} />
          ) : (
            <NewFolder s={s} first={page.at === 'new' ? page.first : undefined} entries={entries} save={save} back={back} />
          )}
        </view>
      )}
    </SheetFrame>
  );
}

function Line({ icon, label, on, onTap }: { icon: 'folder' | 'plus' | 'chevronUp' | 'chevronDown' | 'x'; label: string; on?: boolean; onTap: () => void }) {
  const p = usePalette();
  return (
    <view className="ArrangeLine" bindtap={onTap}>
      <Icon name={icon} color={p.text2} size={16} />
      <text className="ArrangeLineText L1" text-maxline="1">
        {label}
      </text>
      {on ? <Icon name="check" color={p.accent} size={14} /> : null}
    </view>
  );
}

function ServerPage({ s, guild, entries, folders, save, back, onNew }: { s: SbState; guild: SbGuild; entries: RailEntry[]; folders: Folder[]; save: (e: RailEntry[]) => void; back: () => void; onNew: () => void }) {
  const home = folders.find((f) => f.guilds.some((g) => g.id === guild.id));
  const i = entries.findIndex((e) => e.kind === 'guild' && e.guild.id === guild.id);
  const go = (next: RailEntry[]) => {
    save(next);
    back();
  };
  return (
    <>
      <scroll-view className="SbFormScroll" scroll-orientation="vertical">
        <view className="ArrangeBody ArrangeBody-pad">
          <view className="ArrangeWho">
            <Avatar id={guild.id} label={guild.name} src={s.images[`g:${guild.id}`]} size={48} />
            <text className="ArrangeSub ArrangeWhoText">{home ? `In the folder ${folderName(home)}` : 'Not in a folder'}</text>
          </view>
          {i > 0 ? <Line icon="chevronUp" label="Move to the top" onTap={() => go(moved(entries, i, 0))} /> : null}
          {i >= 0 && i < entries.length - 1 ? <Line icon="chevronDown" label="Move to the bottom" onTap={() => go(moved(entries, i, entries.length - 1))} /> : null}
          {home ? <Line icon="x" label={`Take out of ${folderName(home)}`} onTap={() => go(intoFolder(entries, guild, null))} /> : null}
          <text className="LoginLabel">Put in a folder</text>
          {folders.map((f) => (
            <Line key={f.id} icon="folder" label={folderName(f)} on={f === home} onTap={() => (f === home ? back() : go(intoFolder(entries, guild, f.id)))} />
          ))}
          <Line icon="plus" label="New folder…" onTap={onNew} />
        </view>
      </scroll-view>
      <Foot back={back} />
    </>
  );
}

function Foot({ back, children }: { back: () => void; children?: any }) {
  return (
    <view className="SbFormFoot">
      <view className="SbFormFootRow">
        <Btn label="Back" kind="secondary" icon="back" onTap={back} />
        {children ? <view className="FootGap" /> : null}
        {children}
      </view>
    </view>
  );
}

function Colors({ value, onPick }: { value: number | null; onPick: (c: number) => void }) {
  return (
    <view className="SbHues">
      {FOLDER_COLORS.map((c) => (
        <view key={c} className={`SbHue ${value === c ? 'SbHue-on' : ''}`} bindtap={() => onPick(c)} accessibility-element accessibility-label={`Colour ${hex(c)}`}>
          <view className="SbHueDot" style={{ backgroundColor: hex(c) }}>
            {value === c ? <Icon name="check" color="#ffffff" size={12} stroke={2.6} /> : null}
          </view>
        </view>
      ))}
    </view>
  );
}

function FolderPage({ s, folder, entries, save, back }: { s: SbState; folder: Folder; entries: RailEntry[]; save: (e: RailEntry[]) => void; back: () => void }) {
  const p = usePalette();
  const name = useRef(folder.name);
  const change = (f: Partial<Folder>) => entries.map((e) => (e.kind === 'folder' && e.id === folder.id ? { ...e, name: name.current.trim(), ...f } : e));
  const done = () => {
    if (name.current.trim() !== folder.name) save(change({}));
    back();
  };
  const loose = entries.flatMap((e) => (e.kind === 'guild' ? [e.guild] : []));
  return (
    <>
      <scroll-view className="SbFormScroll DragScroll" scroll-orientation="vertical">
        <view className="ArrangeBody ArrangeBody-pad">
          <text className="LoginLabel SetLabel-first">Name</text>
          <Field id="sb-folder" placeholder={folderName({ ...folder, name: '' })} defaultValue={folder.name} onInput={(v) => (name.current = v.slice(0, 32))} onConfirm={done} />
          <text className="LoginLabel">Colour</text>
          <Colors value={folder.color} onPick={(color) => save(change({ color }))} />
          <text className="LoginLabel">In this folder</text>
          <DragList
            items={folder.guilds}
            height={48}
            keyOf={(g) => g.id}
            onMove={(from, to) => save(change({ guilds: moved(folder.guilds, from, to) }))}
            render={(g) => (
              <view className="ArrangeRow">
                <Avatar id={g.id} label={g.name} src={s.images[`g:${g.id}`]} size={30} />
                <view className="ArrangeCopy">
                  <text className="ArrangeName L1" text-maxline="1">
                    {g.name}
                  </text>
                </view>
                <IconBtn icon="x" size={28} title={`Take ${g.name} out`} onTap={() => save(intoFolder(change({}), g, null))} />
              </view>
            )}
          />
          {loose.length ? <text className="LoginLabel">Add</text> : null}
          {loose.map((g) => (
            <view key={g.id} className="ArrangeLine" bindtap={() => save(intoFolder(change({}), g, folder.id))}>
              <Avatar id={g.id} label={g.name} src={s.images[`g:${g.id}`]} size={26} />
              <text className="ArrangeLineText L1" text-maxline="1">
                {g.name}
              </text>
              <Icon name="plus" color={p.ok} size={16} />
            </view>
          ))}
        </view>
      </scroll-view>
      <Foot back={done}>
        <Btn label="Remove folder" kind="danger" onTap={() => (save(ungroup(entries, folder.id)), back())} />
      </Foot>
    </>
  );
}

function NewFolder({ s, first, entries, save, back }: { s: SbState; first?: string; entries: RailEntry[]; save: (e: RailEntry[]) => void; back: () => void }) {
  const p = usePalette();
  const name = useRef('');
  const [color, setColor] = useState(FOLDER_COLORS[0]);
  const [ids, setIds] = useState<string[]>(first ? [first] : []);
  const make = () => {
    save(newFolder(entries, folderId(), name.current.trim(), color, ids));
    back();
  };
  const all = entries.flatMap((e) => (e.kind === 'guild' ? [e.guild] : e.guilds));
  return (
    <>
      <scroll-view className="SbFormScroll" scroll-orientation="vertical">
        <view className="ArrangeBody ArrangeBody-pad">
          <text className="LoginLabel SetLabel-first">Name</text>
          <Field id="sb-folder-new" placeholder="Optional" onInput={(v) => (name.current = v.slice(0, 32))} />
          <text className="LoginLabel">Colour</text>
          <Colors value={color} onPick={setColor} />
          <text className="LoginLabel">Servers</text>
          {all.map((g) => {
            const on = ids.includes(g.id);
            return (
              <view key={g.id} className="ArrangeLine" bindtap={() => setIds(on ? ids.filter((x) => x !== g.id) : [...ids, g.id])} accessibility-element accessibility-label={`${g.name}${on ? ', chosen' : ''}`}>
                <Avatar id={g.id} label={g.name} src={s.images[`g:${g.id}`]} size={26} />
                <text className="ArrangeLineText L1" text-maxline="1">
                  {g.name}
                </text>
                <view className="CheckBox">
                  <Tick on={on} />
                </view>
              </view>
            );
          })}
        </view>
      </scroll-view>
      <Foot back={back}>
        <Btn label="Make folder" disabled={!ids.length} onTap={make} />
      </Foot>
    </>
  );
}
