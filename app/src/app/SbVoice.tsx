// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Voice channels: who is in them, the bar of the call you're in, and its settings.

import { steady } from './steady';
import { useEffect, useState } from '@lynx-js/react';
import { Avatar, Btn, Icon, IconBtn, isTouch, mo, Spinner, useHover, usePalette } from './ui';
import { SheetFrame } from './SbSheets';
import { Picks } from './SbExtras';
import type { Command } from './xmpp';
import { CALL_LABEL, dmTitle, inVoice, tapDeafen, tapMic, troubleText, voiceAccess, waitingFor, type SbAction, type SbState } from './sbmodel';
import type { SbChannel, SbGuild, SbVoiceTrouble } from './xmpp';

export interface AudioChoice {
  input?: string;
  output?: string;
  /** How loud people play for you, in percent (absent: 100). */
  volumes?: Record<string, number>;
}

export interface VoiceCtl {
  join: (g: SbGuild | null, c: SbChannel) => void;
  leave: () => void;
  mic: () => void;
  deafen: () => void;
}

/** What the call's buttons do. */
export function voiceCtl(s: SbState, act: (a: SbAction) => void, command: (c: Command) => void, audio: AudioChoice, /** Before you join: end the other platform's call. */ before?: () => void): VoiceCtl {
  const set = (m: { muted: boolean; deafened: boolean }) => {
    act({ t: 'mic', ...m });
    if (s.call) command({ type: 'sb_voice_mute', ...m, muted: m.muted || !maySpeak(s) });
  };
  return {
    join: (g, c) => {
      if (s.call?.channelId === c.id) return;
      if (s.conn !== 'online') return act({ t: 'event', ev: { type: 'error', code: 'sb_voice', message: "Arkta isn't connected right now. Try again in a moment." } });
      before?.();
      act({ t: 'joining', guildId: g?.id ?? null, channelId: c.id });
      const speak = !g || voiceAccess(s, g, c).speak;
      command({
        type: 'sb_voice_join',
        ...(g ? { guild_id: g.id } : {}),
        channel_id: c.id,
        muted: s.mic.muted || !speak,
        deafened: s.mic.deafened,
        ...(audio.input ? { input: audio.input } : {}),
        ...(audio.output ? { output: audio.output } : {}),
        ...(audio.volumes ? { volumes: audio.volumes } : {}),
      });
    },
    leave: () => {
      act({ t: 'event', ev: { type: 'sb_voice', state: 'idle' } });
      command({ type: 'sb_voice_leave' });
    },
    mic: () => set(tapMic(s.mic)),
    deafen: () => set(tapDeafen(s.mic)),
  };
}

function callPlace(s: SbState): { guild?: SbGuild; channel?: SbChannel } {
  const guild = s.guilds.find((g) => g.id === s.call?.guildId);
  const channel = guild ? guild.channels?.find((c) => c.id === s.call?.channelId) : s.dms.find((d) => d.id === s.call?.channelId);
  return { guild, channel };
}

function maySpeak(s: SbState): boolean {
  const { guild, channel } = callPlace(s);
  return !guild || !channel || voiceAccess(s, guild, channel).speak;
}

/** One person under a voice channel, or in the call's sheet. */
function Person({ s, guildId, row, big, onTap, volume }: { s: SbState; volume?: JSX.Element; guildId: string | null; row: ReturnType<typeof inVoice>[number]; big?: boolean; onTap?: () => void }) {
  const p = usePalette();
  const { hover, pressed, bind } = useHover();
  const { user, name, state } = row;
  const talking = !!s.speaking[user.id] && state.channel_id === s.call?.channelId;
  const size = big ? 32 : 20;
  return (
    <view {...bind} className={`VoicePerson ${big ? 'VoicePerson-big' : ''} ${hover ? 'Row-hover' : ''} ${pressed ? 'Pressed-row' : ''}`} catchtap={onTap} accessibility-element accessibility-label={`${name}${talking ? ', speaking' : ''}${state.deafened ? ', deafened' : state.muted ? ', muted' : ''}`}>
      <view className="VoiceRing" style={{ borderColor: talking ? p.ok : 'transparent', width: `${size + 6}px`, height: `${size + 6}px`, borderRadius: `${size / 2 + 3}px` }}>
        <Avatar id={user.id} label={name} src={s.images[`u:${user.id}`]} size={size} />
      </view>
      <text className={`VoiceName ${talking ? 'VoiceName-on' : ''} L1`} text-maxline="1">
        {name}
      </text>
      {state.muted && !state.deafened ? <Icon name="micOff" color={p.text3} size={13} /> : null}
      {state.deafened ? <Icon name="headphonesOff" color={p.text3} size={13} /> : null}
      {volume ?? null}
    </view>
  );
}

/** A voice channel in the list, with the people in it. */
export const VoiceChannel = steady(VoiceChannelView);
function VoiceChannelView({ s, guild, channel, shut, onJoin, onOpen, onPerson, onMenu, held, onSettings }: { /** Held down: its menu is open. */ held?: boolean; s: SbState; guild: SbGuild; channel: SbChannel; /** Its category is collapsed: shown only while it's your call. */ shut: boolean; onJoin: () => void; /** It's the call you're in: show it. */ onOpen: () => void; onPerson: (id: string) => void; onMenu: () => void; onSettings?: () => void }) {
  const p = usePalette();
  const { hover, pressed, bind } = useHover();
  const mine = s.call?.channelId === channel.id;
  if (shut && !mine) return null;
  const { join } = voiceAccess(s, guild, channel);
  const people = inVoice(s, guild.id, channel.id);
  return (
    <view className="SbChanGroup">
      <view {...bind} className={`Row SbChan ${held ? 'Row-held' : mine ? 'Row-active' : hover ? 'Row-hover' : ''} ${pressed ? 'Pressed-row' : ''}`} style={join ? {} : { opacity: 0.55 }} bindtap={mine ? onOpen : join ? onJoin : onMenu} bindlongpress={onMenu} accessibility-element accessibility-label={`${channel.name ?? 'Voice'}, voice channel, ${people.length} in it`}>
        <Icon name={join ? 'speaker' : 'lock'} color={mine ? p.text : p.text3} size={15} />
        <text className={`RowTitle SbChanTitle ${mine ? 'RowTitle-active' : 'SbChanTitle-quiet'} L1`} text-maxline="1">
          {channel.name ?? 'Voice'}
        </text>
        {hover && !isTouch() ? (
          <view className="SbChanGear" catchtap={onMenu} accessibility-element accessibility-label={`More for ${channel.name ?? 'this channel'}`}>
            <Icon name="more" color={p.text2} size={13} />
          </view>
        ) : null}
        {onSettings && (hover || mine) ? (
          <view className="SbChanGear" catchtap={onSettings}>
            <Icon name="settings" color={p.text2} size={13} />
          </view>
        ) : null}
      </view>
      {people.length ? (
        <view className="VoicePeople">
          {people.map((x) => (
            <Person key={x.user.id} s={s} guildId={guild.id} row={x} onTap={() => onPerson(x.user.id)} />
          ))}
        </view>
      ) : null}
    </view>
  );
}

/** How long a call has been going, counting up. */
export function CallTime({ since, className }: { since: number; className: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <text className={className}>{` · ${callLength(now - since)}`}</text>;
}

export function callLength(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(t / 3600);
  return h ? `${h}:${two(Math.floor(t / 60) % 60)}:${two(t % 60)}` : `${Math.floor(t / 60)}:${two(t % 60)}`;
}

/** The call you're in: where, how it is going, and its buttons. `strip`: one line, over a chat on phones. */
export function CallStrip(o: {
  strip?: boolean;
  live: boolean;
  trouble: SbVoiceTrouble | null;
  label: string;
  since?: number;
  place: string;
  /** Nobody hears you. */
  off: boolean;
  deafened: boolean;
  /** You may not speak here at all. */
  mute?: boolean;
  onOpen: () => void;
  onMic: () => void;
  onDeafen: () => void;
  onLeave: () => void;
}) {
  const p = usePalette();
  const color = o.trouble ? p.away : o.live ? p.ok : p.text2;
  return (
    <view className={`CallBar ${o.strip ? 'CallBar-strip' : ''} ${mo('enter-rise')}`}>
      <view className="CallInfo" bindtap={o.onOpen} accessibility-element accessibility-label={`${o.label} ${o.place}. Show the call`}>
        {o.live ? <Icon name={o.trouble ? 'info' : 'speaker'} color={color} size={15} /> : <Spinner size={13} />}
        <view className="CallText">
          <view className="CallStateRow">
            <text className="CallState L1" text-maxline="1" style={{ color }}>
              {o.trouble === 'denied' ? 'Listening only' : o.trouble ? 'Sound problem' : o.label}
            </text>
            {o.live && o.since && !o.trouble ? <CallTime since={o.since} className="CallPlace" /> : null}
          </view>
          <text className="CallPlace L1" text-maxline="1">
            {o.place}
          </text>
        </view>
      </view>
      <IconBtn icon={o.off ? 'micOff' : 'mic'} color={o.off ? p.danger : p.text} onTap={o.mute ? o.onOpen : o.onMic} title={o.mute ? "You can't speak here" : o.off ? 'Unmute' : 'Mute'} size={o.strip ? 34 : 30} />
      {o.strip ? null : <IconBtn icon={o.deafened ? 'headphonesOff' : 'headphones'} color={o.deafened ? p.danger : p.text} onTap={o.onDeafen} title={o.deafened ? 'Undeafen' : 'Deafen'} size={30} />}
      <IconBtn icon="hangUp" color={p.danger} onTap={o.onLeave} title="Leave the call" size={o.strip ? 34 : 30} />
    </view>
  );
}

const callLabel = (s: SbState) => {
  const alone = s.call?.state === 'connected' ? waitingFor(s) : null;
  return alone === 'answer' ? 'Calling…' : alone === 'others' ? 'Nobody else is here' : CALL_LABEL[s.call!.state];
};

export function CallBar({ s, ctl, onOpen, strip }: { s: SbState; ctl: VoiceCtl; onOpen: () => void; strip?: boolean }) {
  if (!s.call) return null;
  const { guild, channel } = callPlace(s);
  const speak = maySpeak(s);
  const place = channel ? (guild ? channel.name ?? 'Voice' : dmTitle(channel)) : 'Voice';
  return (
    <CallStrip
      strip={strip}
      live={s.call.state === 'connected'}
      trouble={s.call.trouble ?? null}
      label={callLabel(s)}
      since={waitingFor(s) ? undefined : s.call.since}
      place={guild && !strip ? `${place} · ${guild.name}` : place}
      off={s.mic.muted || s.mic.deafened || !speak}
      deafened={s.mic.deafened}
      mute={!speak}
      onOpen={onOpen}
      onMic={ctl.mic}
      onDeafen={ctl.deafen}
      onLeave={ctl.leave}
    />
  );
}

/** Louder or softer, just for you. */
function Volume({ name, value, onChange }: { name: string; value: number; onChange: (v: number) => void }) {
  const p = usePalette();
  return (
    <view className="VolumeRow" catchtap={() => {}}>
      <IconBtn icon="minus" color={value ? p.text2 : p.text3} onTap={() => onChange(Math.max(0, value - 25))} title={`${name} softer`} size={28} />
      <text className={`VolumeText ${value === 100 ? '' : 'VolumeText-set'}`} accessibility-label={`${name} plays at ${value} percent`}>
        {value ? `${value}%` : 'Silent'}
      </text>
      <IconBtn icon="plus" color={value < 200 ? p.text2 : p.text3} onTap={() => onChange(Math.min(200, value + 25))} title={`${name} louder`} size={28} />
    </view>
  );
}

const SYSTEM_CHOICE = '';

/** Which microphone and speakers (on phones: where the sound comes from). */
export function AudioPicks({ devices, audio, onPick }: { devices: SbState['voiceDevices']; audio: AudioChoice; onPick: (a: AudioChoice) => void }) {
  const options = (list: { id: string; name: string }[], chosen?: string) => [
    { value: SYSTEM_CHOICE, label: 'Automatic' },
    ...list.map((d) => ({ value: d.id, label: d.name })),
    // Unplugged for now: still the choice.
    ...(chosen && !list.some((d) => d.id === chosen) ? [{ value: chosen, label: 'Not connected' }] : []),
  ];
  return (
    <>
      {devices?.inputs.length ? (
        <>
          <text className="LoginLabel">Microphone</text>
          <Picks value={audio.input ?? SYSTEM_CHOICE} options={options(devices.inputs, audio.input)} onPick={(v) => onPick({ ...audio, input: v || undefined })} />
        </>
      ) : null}
      {devices?.outputs.length ? (
        <>
          <text className="LoginLabel">{isTouch() ? 'Sound comes from' : 'Speakers'}</text>
          <Picks value={audio.output ?? SYSTEM_CHOICE} options={options(devices.outputs, audio.output)} onPick={(v) => onPick({ ...audio, output: v || undefined })} />
        </>
      ) : null}
    </>
  );
}

/** The call: who is in it, your microphone and speakers, and what is private about it. */
export function VoiceSheet({ s, ctl, audio, exiting, onAudio, onClose, onPerson, onVolume, command }: { s: SbState; ctl: VoiceCtl; onVolume: (id: string, percent: number) => void; audio: AudioChoice; exiting: boolean; onAudio: (a: AudioChoice) => void; onClose: () => void; onPerson: (id: string) => void; command: (c: Command) => void }) {
  const p = usePalette();
  useEffect(() => command({ type: 'sb_voice_devices' }), []);
  const { guild, channel } = callPlace(s);
  const speak = maySpeak(s);
  const off = s.mic.muted || s.mic.deafened || !speak;
  const people = s.call ? inVoice(s, s.call.guildId, s.call.channelId) : [];
  return (
    <SheetFrame title={channel?.name ?? (channel ? dmTitle(channel) : 'Voice')} exiting={exiting} onClose={onClose} tall>
      <scroll-view className="SbFormScroll" scroll-orientation="vertical">
        <view className="SheetBody SbLeaveBody">
          <text className="SetHint">{s.call ? `${callLabel(s)}${guild ? ` · ${guild.name}` : ''}` : 'The call has ended.'}</text>
          {s.call?.trouble ? (
            <view className="CallTrouble">
              <Icon name="info" color={p.away} size={14} />
              <text className="CallTroubleText">{troubleText(s.call.trouble, isTouch())}</text>
            </view>
          ) : null}
          {!speak ? <text className="SetHint">You can listen here, but this channel doesn't let you speak.</text> : null}
          <view className="CallPeople">
            {people.map((x) => (
              <Person key={x.user.id} s={s} guildId={s.call?.guildId ?? null} row={x} big onTap={() => onPerson(x.user.id)} volume={x.user.id === s.me?.id ? undefined : <Volume name={x.name} value={audio.volumes?.[x.user.id] ?? 100} onChange={(v) => onVolume(x.user.id, v)} />} />
            ))}
          </view>
          <AudioPicks devices={s.voiceDevices} audio={audio} onPick={(a) => (onAudio(a), command({ type: 'sb_voice_use', ...(a.input ? { input: a.input } : {}), ...(a.output ? { output: a.output } : {}) }))} />
          <view className="SbSheetNote CallNote">
            <Icon name="lockOpen" color={p.text3} size={12} />
            <text className="SetHint SbSheetNoteText">Calls are encrypted on the way to {s.instance || 'the instance'}, not end to end: whoever runs it could listen in.</text>
          </view>
        </view>
      </scroll-view>
      <view className="SbFormFoot">
        <view className="SbFormFootRow">
          <Btn label={off ? 'Unmute' : 'Mute'} icon={off ? 'micOff' : 'mic'} kind="secondary" disabled={!speak} onTap={ctl.mic} />
          <view className="FootGap" />
          <Btn label={s.mic.deafened ? 'Undeafen' : 'Deafen'} icon={s.mic.deafened ? 'headphonesOff' : 'headphones'} kind="secondary" onTap={ctl.deafen} />
          <view className="FootGap" />
          <Btn label="Leave" icon="hangUp" kind="danger" onTap={() => (ctl.leave(), onClose())} />
        </view>
      </view>
    </SheetFrame>
  );
}
