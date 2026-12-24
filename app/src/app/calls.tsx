// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Calls with one person: ringing, the bar and sheet of an XMPP call, and the one rule for both
// platforms: you are in one call at a time. Spacebar's voice channels are in SbVoice.tsx.

import { useEffect, useRef, useState } from '@lynx-js/react';
import { Avatar, Btn, Icon, IconBtn, IS_MOBILE, isTouch, mo, usePalette, usePresence } from './ui';
import { SheetFrame } from './SbSheets';
import { sideName } from './accounts';
import { AudioPicks, CallStrip, CallTime, voiceCtl, type AudioChoice } from './SbVoice';
import { displayName, X_CALL_LABEL, type Action, type State } from './model';
import { dmAvatar, dmTitle, tapDeafen, tapMic, troubleText, userName, waitingFor, type SbAction, type SbState } from './sbmodel';
import type { Command } from './xmpp';
import type { Notice, NotifyMode } from './notifications';

/** How long it rings on Spacebar, where nobody says when the caller gave up. */
export const SB_RING_MS = 45_000;

/** Someone calling you: from which platform, and who. */
export interface Incoming {
  platform: 'xmpp' | 'spacebar';
  /** Where to answer: an address, or a conversation's channel. */
  target: string;
  name: string;
  avatarId: string;
  src?: string | null;
  note: string;
}

export function incoming(s: State, sb: SbState): Incoming | null {
  if (s.call?.state === 'incoming') {
    const jid = s.call.jid;
    return { platform: 'xmpp', target: jid, name: displayName(s, jid), avatarId: jid, src: s.avatars[jid], note: s.call.video ? 'Video call · Arkta answers with sound only' : 'XMPP call' };
  }
  if (sb.ring) {
    const c = sb.dms.find((d) => d.id === sb.ring!.channelId);
    if (!c) return null;
    const who = sb.users[sb.ring.userId];
    const a = dmAvatar(sb, c);
    const group = c.recipients.length > 1;
    return { platform: 'spacebar', target: c.id, name: dmTitle(c), avatarId: a.id, src: a.src, note: group && who ? `${userName(who)} started a call` : `${sideName(sb.instance)} call` };
  }
  return null;
}

/** What should sound right now: your ringtone, the "it rings there" tone, or nothing. */
export function toneNow(s: State, sb: SbState): 'in' | 'out' | null {
  if (incoming(s, sb)) return 'in';
  if (s.call?.state === 'ringing') return 'out';
  return sb.call?.state === 'connected' && waitingFor(sb) === 'answer' ? 'out' : null;
}

export interface CallCtl {
  start: (jid: string) => void;
  end: () => void;
  mic: () => void;
  deafen: () => void;
}

/** Everything about calls that belongs to neither platform's screens. */
export function useCalls(o: {
  s: State;
  sb: SbState;
  dispatch: (a: Action) => void;
  sbDispatch: (a: SbAction) => void;
  command: (c: Command) => void;
  sbCommand: (c: Command) => void;
  audio: AudioChoice;
  sounds: boolean;
  notifyMode: NotifyMode;
  notify: (n: Notice) => void;
  /** Bring this conversation to the front. */
  show: (platform: 'xmpp' | 'spacebar', target: string) => void;
}) {
  const { s, sb, dispatch, sbDispatch, command, sbCommand, audio } = o;
  const [open, setOpen] = useState(false);
  const devices = { ...(audio.input ? { input: audio.input } : {}), ...(audio.output ? { output: audio.output } : {}) };
  const endX = () => s.call && command({ type: 'x_call_end' });
  const sbCtl = voiceCtl(sb, sbDispatch, sbCommand, audio, endX);
  const set = (m: { muted: boolean; deafened: boolean }) => {
    dispatch({ t: 'callMic', ...m });
    command({ type: 'x_call_mute', ...m });
  };
  const ctl: CallCtl = {
    start: (jid) => {
      if (s.call?.jid === jid && s.call.state === 'incoming') return answer();
      if (s.call) return s.call.jid === jid ? setOpen(true) : dispatch({ t: 'notice', code: 'info', message: "You're already in a call. End it first." });
      if (s.conn !== 'online') return dispatch({ t: 'notice', code: 'not_connected', message: "Arkta isn't connected right now. Try again in a moment." });
      if (sb.call) sbCtl.leave();
      command({ type: 'x_call_start', jid, muted: false, ...devices });
    },
    end: () => (setOpen(false), endX()),
    mic: () => set(tapMic(s.callMic)),
    deafen: () => set(tapDeafen(s.callMic)),
  };

  const ring = incoming(s, sb);
  const answer = () => {
    if (!ring) return;
    o.show(ring.platform, ring.target);
    if (ring.platform === 'xmpp') {
      if (sb.call) sbCtl.leave();
      command({ type: 'x_call_answer', muted: false, ...devices });
    } else {
      const c = sb.dms.find((d) => d.id === ring.target);
      if (c) sbCtl.join(null, c);
    }
  };
  const decline = () => {
    if (!ring) return;
    if (ring.platform === 'xmpp') endX();
    // Nobody can be told on Spacebar: it only stops ringing here.
    else sbDispatch({ t: 'ringStop' });
  };

  // On Spacebar nobody says that the caller gave up, if they lose their connection.
  const rang = sb.ring?.at;
  useEffect(() => {
    if (!rang) return;
    const t = setTimeout(() => sbDispatch({ t: 'ringStop', missed: true }), SB_RING_MS);
    return () => clearTimeout(t);
  }, [rang]);

  // The ringing itself. A phone also shows it over other apps, with buttons.
  let tone = toneNow(s, sb);
  const [tired, setTired] = useState(false);
  const calling = tone === 'out';
  useEffect(() => {
    setTired(false);
    if (!calling) return;
    const t = setTimeout(() => setTired(true), SB_RING_MS);
    return () => clearTimeout(t);
  }, [calling]);
  if (tone === 'out' && tired) tone = null;
  const quiet = !o.sounds;
  const name = ring?.name;
  const sounding = useRef(false);
  useEffect(() => {
    if (tone === 'in' && ring && !IS_MOBILE && o.notifyMode !== 'off') o.notify({ platform: ring.platform, target: ring.target, title: ring.name, body: 'Incoming call' });
    const on = tone && (IS_MOBILE || !quiet) ? tone : null;
    if (!on && !sounding.current) return;
    sounding.current = !!on;
    command({
      type: 'call_ring',
      ...(on ? { tone: on } : {}),
      ...(audio.output ? { output: audio.output } : {}),
      ...(on === 'in' && ring && IS_MOBILE ? { quiet, ...(o.notifyMode !== 'off' ? { name: ring.name, platform: ring.platform, target: ring.target } : {}) } : {}),
    });
  }, [tone, ring?.target, quiet]);

  // A call that ended closes its sheet.
  const inCall = !!s.call && s.call.state !== 'incoming';
  useEffect(() => {
    if (!inCall) setOpen(false);
  }, [inCall]);

  return { ctl, sbCtl, endX, open, setOpen, ring, name, answer, decline };
}

/** Over everything: who calls, and the two answers. */
export function IncomingCall({ ring, top, onAnswer, onDecline }: { ring: Incoming | null; top: number; onAnswer: () => void; onDecline: () => void }) {
  const { mounted, state } = usePresence(!!ring);
  const last = useRef(ring);
  if (ring) last.current = ring;
  const r = last.current;
  if (!mounted || !r) return null;
  return (
    <view className="RingWrap" style={{ top: `${top + 12}px` }}>
      <view className={`RingCard ${state === 'exit' ? mo('exit-fade') : mo('enter-pop')}`} accessibility-element={false}>
        <view className="RingWho">
          <Avatar id={r.avatarId} label={r.name} src={r.src} size={44} />
          <view className="RingText">
            <text className="RingName L1" text-maxline="1">
              {r.name}
            </text>
            <text className="RingNote" text-maxline="2">
              {r.note}
            </text>
          </view>
        </view>
        <view className="RingActions">
          <view className="RingBtn RingBtn-no" bindtap={onDecline} accessibility-element accessibility-label={`Decline the call from ${r.name}`}>
            <Icon name="hangUp" color="#ffffff" size={18} />
            <text className="RingBtnText">Decline</text>
          </view>
          <view className="RingGap" />
          <view className="RingBtn RingBtn-yes" bindtap={onAnswer} accessibility-element accessibility-label={`Answer the call from ${r.name}`}>
            <Icon name="call" color="#ffffff" size={16} />
            <text className="RingBtnText">Answer</text>
          </view>
        </view>
      </view>
    </view>
  );
}

/** The bar of your XMPP call. */
export function XCallBar({ s, ctl, onOpen, strip }: { s: State; ctl: CallCtl; onOpen: () => void; strip?: boolean }) {
  const c = s.call;
  if (!c || c.state === 'incoming') return null;
  return (
    <CallStrip
      strip={strip}
      live={c.state === 'connected'}
      trouble={c.trouble ?? null}
      label={X_CALL_LABEL[c.state]}
      since={c.since}
      place={displayName(s, c.jid)}
      off={s.callMic.muted || s.callMic.deafened}
      deafened={s.callMic.deafened}
      onOpen={onOpen}
      onMic={ctl.mic}
      onDeafen={ctl.deafen}
      onLeave={ctl.end}
    />
  );
}

/** Your XMPP call: how it goes, your devices, and what is private about it. */
export function XCallSheet({ s, sb, ctl, audio, exiting, onAudio, onClose, command, sbCommand }: { s: State; sb: SbState; ctl: CallCtl; audio: AudioChoice; exiting: boolean; onAudio: (a: AudioChoice) => void; onClose: () => void; command: (c: Command) => void; sbCommand: (c: Command) => void }) {
  const p = usePalette();
  const last = useRef(s.call);
  if (s.call) last.current = s.call;
  const c = last.current;
  useEffect(() => sbCommand({ type: 'sb_voice_devices' }), []);
  if (!c) return null;
  const live = !!s.call && c.state === 'connected';
  const off = s.callMic.muted || s.callMic.deafened;
  const me = s.myJid.split('/')[0];
  const face = (id: string, label: string, talks: boolean, quiet: boolean) => (
    <view className="CallFace" accessibility-element accessibility-label={`${label}${talks ? ', speaking' : quiet ? ', muted' : ''}`}>
      <view className="VoiceRing" style={{ borderColor: talks ? p.ok : 'transparent', width: '78px', height: '78px', borderRadius: '39px' }}>
        <Avatar id={id} label={id === me ? me : label} src={s.avatars[id]} size={68} />
      </view>
      <view className="CallFaceName">
        {quiet ? <Icon name="micOff" color={p.text3} size={12} /> : null}
        <text className="CallFaceText L1" text-maxline="1">
          {label}
        </text>
      </view>
    </view>
  );
  return (
    <SheetFrame title={displayName(s, c.jid)} exiting={exiting} onClose={onClose} tall>
      <scroll-view className="SbFormScroll" scroll-orientation="vertical">
        <view className="SheetBody SbLeaveBody">
          <view className="CallStateRow">
            <text className="SetHint">{s.call ? X_CALL_LABEL[c.state] : 'The call has ended.'}</text>
            {live && c.since ? <CallTime since={c.since} className="SetHint" /> : null}
          </view>
          {c.trouble ? (
            <view className="CallTrouble">
              <Icon name="info" color={p.away} size={14} />
              <text className="CallTroubleText">{troubleText(c.trouble, isTouch())}</text>
            </view>
          ) : null}
          <view className="CallFaces">
            {face(c.jid, displayName(s, c.jid), live && s.callSpeaking.them, !!c.peerMuted)}
            {face(me, 'You', live && s.callSpeaking.me && !off, off)}
          </view>
          {c.video ? <text className="SetHint">They called with video. Arkta only takes the sound.</text> : null}
          <AudioPicks devices={sb.voiceDevices} audio={audio} onPick={(a) => (onAudio(a), command({ type: 'x_call_use', ...(a.input ? { input: a.input } : {}), ...(a.output ? { output: a.output } : {}) }))} />
          <view className="SbSheetNote CallNote">
            <Icon name="lock" color={p.text3} size={12} />
            <text className="SetHint SbSheetNoteText">
              The sound is encrypted from your device to theirs. The keys for it are exchanged through your XMPP servers and aren't checked against OMEMO, so you trust those servers not to swap them. To connect directly, your app and theirs learn each other's IP address.
            </text>
          </view>
        </view>
      </scroll-view>
      <view className="SbFormFoot">
        <view className="SbFormFootRow">
          <Btn label={off ? 'Unmute' : 'Mute'} icon={off ? 'micOff' : 'mic'} kind="secondary" onTap={ctl.mic} />
          <view className="FootGap" />
          <Btn label={s.callMic.deafened ? 'Undeafen' : 'Deafen'} icon={s.callMic.deafened ? 'headphonesOff' : 'headphones'} kind="secondary" onTap={ctl.deafen} />
          <view className="FootGap" />
          <Btn label="Hang up" icon="hangUp" kind="danger" onTap={() => (ctl.end(), onClose())} />
        </view>
      </view>
    </SheetFrame>
  );
}

/** The call button in a conversation's header. */
export function CallBtn({ on, onTap }: { on: boolean; onTap: () => void }) {
  return <IconBtn icon="call" active={on} onTap={onTap} title={on ? 'Show the call' : 'Call'} />;
}
