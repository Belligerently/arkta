// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Voice channels: who is in them, the bar of the call you're in, and its settings.

import { useEffect } from '@lynx-js/react';
import { Avatar, Btn, Icon, IconBtn, isTouch, mo, Spinner, useHover, usePalette } from './ui';
import { SheetFrame } from './SbSheets';
import { Picks } from './SbExtras';
import type { Command } from './xmpp';
import { CALL_LABEL, dmTitle, inVoice, tapDeafen, tapMic, troubleText, voiceAccess, type SbAction, type SbState } from './sbmodel';
import type { SbChannel, SbGuild } from './xmpp';

export interface AudioChoice {
  input?: string;
  output?: string;
}

export interface VoiceCtl {
  join: (g: SbGuild | null, c: SbChannel) => void;
  leave: () => void;
  mic: () => void;
  deafen: () => void;
}

/** What the call's buttons do. */
export function voiceCtl(s: SbState, act: (a: SbAction) => void, command: (c: Command) => void, audio: AudioChoice): VoiceCtl {
  const set = (m: { muted: boolean; deafened: boolean }) => {
    act({ t: 'mic', ...m });
    if (s.call) command({ type: 'sb_voice_mute', ...m, muted: m.muted || !maySpeak(s) });
  };
  return {
    join: (g, c) => {
      if (s.call?.channelId === c.id) return;
      if (s.conn !== 'online') return act({ t: 'event', ev: { type: 'error', code: 'sb_voice', message: "Arkta isn't connected right now. Try again in a moment." } });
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
function Person({ s, guildId, row, big, onTap }: { s: SbState; guildId: string | null; row: ReturnType<typeof inVoice>[number]; big?: boolean; onTap?: () => void }) {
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
    </view>
  );
}

/** A voice channel in the list, with the people in it. */
export function VoiceChannel({ s, guild, channel, shut, onJoin, onOpen, onPerson, onMenu, onSettings }: { s: SbState; guild: SbGuild; channel: SbChannel; /** Its category is collapsed: shown only while it's your call. */ shut: boolean; onJoin: () => void; /** It's the call you're in: show it. */ onOpen: () => void; onPerson: (id: string) => void; onMenu: () => void; onSettings?: () => void }) {
  const p = usePalette();
  const { hover, pressed, bind } = useHover();
  const mine = s.call?.channelId === channel.id;
  if (shut && !mine) return null;
  const { join } = voiceAccess(s, guild, channel);
  const people = inVoice(s, guild.id, channel.id);
  return (
    <view className="SbChanGroup">
      <view {...bind} className={`Row SbChan ${mine ? 'Row-active' : hover ? 'Row-hover' : ''} ${pressed ? 'Pressed-row' : ''}`} style={join ? {} : { opacity: 0.55 }} bindtap={mine ? onOpen : join ? onJoin : onMenu} bindlongpress={onMenu} accessibility-element accessibility-label={`${channel.name ?? 'Voice'}, voice channel, ${people.length} in it`}>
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

/** The call you're in: where, how it is going, and its buttons. `strip`: one line, over a chat on phones. */
export function CallBar({ s, ctl, onOpen, strip }: { s: SbState; ctl: VoiceCtl; onOpen: () => void; strip?: boolean }) {
  const p = usePalette();
  if (!s.call) return null;
  const { guild, channel } = callPlace(s);
  const live = s.call.state === 'connected';
  const speak = maySpeak(s);
  const off = s.mic.muted || s.mic.deafened || !speak;
  const place = channel ? (guild ? channel.name ?? 'Voice' : dmTitle(channel)) : 'Voice';
  return (
    <view className={`CallBar ${strip ? 'CallBar-strip' : ''} ${mo('enter-rise')}`}>
      <view className="CallInfo" bindtap={onOpen} accessibility-element accessibility-label={`${CALL_LABEL[s.call.state]} ${place}. Show the call`}>
        {live ? <Icon name={s.call.trouble ? 'info' : 'speaker'} color={s.call.trouble ? p.away : p.ok} size={15} /> : <Spinner size={13} />}
        <view className="CallText">
          <text className="CallState L1" text-maxline="1" style={{ color: s.call.trouble ? p.away : live ? p.ok : p.text2 }}>
            {s.call.trouble === 'denied' ? 'Listening only' : s.call.trouble ? 'Sound problem' : CALL_LABEL[s.call.state]}
          </text>
          <text className="CallPlace L1" text-maxline="1">
            {guild && !strip ? `${place} · ${guild.name}` : place}
          </text>
        </view>
      </view>
      <IconBtn icon={off ? 'micOff' : 'mic'} color={off ? p.danger : p.text} onTap={speak ? ctl.mic : onOpen} title={!speak ? "You can't speak here" : off ? 'Unmute' : 'Mute'} size={strip ? 34 : 30} />
      {strip ? null : <IconBtn icon={s.mic.deafened ? 'headphonesOff' : 'headphones'} color={s.mic.deafened ? p.danger : p.text} onTap={ctl.deafen} title={s.mic.deafened ? 'Undeafen' : 'Deafen'} size={30} />}
      <IconBtn icon="hangUp" color={p.danger} onTap={ctl.leave} title="Leave the call" size={strip ? 34 : 30} />
    </view>
  );
}

const SYSTEM_CHOICE = '';

/** The call: who is in it, your microphone and speakers, and what is private about it. */
export function VoiceSheet({ s, ctl, audio, exiting, onAudio, onClose, onPerson, command }: { s: SbState; ctl: VoiceCtl; audio: AudioChoice; exiting: boolean; onAudio: (a: AudioChoice) => void; onClose: () => void; onPerson: (id: string) => void; command: (c: Command) => void }) {
  const p = usePalette();
  useEffect(() => command({ type: 'sb_voice_devices' }), []);
  const { guild, channel } = callPlace(s);
  const speak = maySpeak(s);
  const off = s.mic.muted || s.mic.deafened || !speak;
  const people = s.call ? inVoice(s, s.call.guildId, s.call.channelId) : [];
  const pick = (kind: 'input' | 'output', id: string) => {
    const next = { ...audio, [kind]: id || undefined };
    onAudio(next);
    command({ type: 'sb_voice_use', ...(next.input ? { input: next.input } : {}), ...(next.output ? { output: next.output } : {}) });
  };
  const options = (list: { id: string; name: string }[], chosen?: string) => [
    { value: SYSTEM_CHOICE, label: 'Automatic' },
    ...list.map((d) => ({ value: d.id, label: d.name })),
    // Unplugged for now: still the choice.
    ...(chosen && !list.some((d) => d.id === chosen) ? [{ value: chosen, label: 'Not connected' }] : []),
  ];
  return (
    <SheetFrame title={channel?.name ?? (channel ? dmTitle(channel) : 'Voice')} exiting={exiting} onClose={onClose} tall>
      <scroll-view className="SbFormScroll" scroll-orientation="vertical">
        <view className="SheetBody SbLeaveBody">
          <text className="SetHint">{s.call ? `${CALL_LABEL[s.call.state]}${guild ? ` · ${guild.name}` : ''}` : 'The call has ended.'}</text>
          {s.call?.trouble ? (
            <view className="CallTrouble">
              <Icon name="info" color={p.away} size={14} />
              <text className="CallTroubleText">{troubleText(s.call.trouble, isTouch())}</text>
            </view>
          ) : null}
          {!speak ? <text className="SetHint">You can listen here, but this channel doesn't let you speak.</text> : null}
          <view className="CallPeople">
            {people.map((x) => (
              <Person key={x.user.id} s={s} guildId={s.call?.guildId ?? null} row={x} big onTap={() => onPerson(x.user.id)} />
            ))}
          </view>
          {s.voiceDevices?.inputs.length ? (
            <>
              <text className="LoginLabel">Microphone</text>
              <Picks value={audio.input ?? SYSTEM_CHOICE} options={options(s.voiceDevices.inputs, audio.input)} onPick={(v) => pick('input', v)} />
            </>
          ) : null}
          {s.voiceDevices?.outputs.length ? (
            <>
              <text className="LoginLabel">{isTouch() ? 'Sound comes from' : 'Speakers'}</text>
              <Picks value={audio.output ?? SYSTEM_CHOICE} options={options(s.voiceDevices.outputs, audio.output)} onPick={(v) => pick('output', v)} />
            </>
          ) : null}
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
