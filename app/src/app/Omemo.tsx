// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// OMEMO end-to-end encryption for 1:1 XMPP chats: the header badge and the sheet with
// the chat's switch and the devices' fingerprints.

import { Btn, Checkbox, Icon, Spinner, isCompact, usePalette } from './ui';
import { SheetFrame } from './SbSheets';
import type { OmemoChat, OmemoDevice } from './xmpp';

export type OmemoOwn = { deviceId: number | null; fingerprint: string | null; error: string | null; locked?: boolean } | null;

/** What the header says about a chat's encryption. */
export function omemoLabel(chat: OmemoChat | undefined, own: OmemoOwn): { on: boolean; text: string; short: string } {
  // Without this device's keys nothing is encrypted, whatever the chat's last state said.
  if (own?.error) return { on: false, text: 'Not end-to-end encrypted', short: 'No E2EE' };
  if (chat?.enabled) return { on: true, text: 'End-to-end encrypted', short: 'OMEMO' };
  if (!chat) return { on: false, text: 'Not end-to-end encrypted', short: 'No E2EE' };
  if (chat.choice === false) return { on: false, text: 'Encryption off', short: 'E2EE off' };
  return { on: false, text: 'Not end-to-end encrypted', short: 'No E2EE' };
}

export function OmemoBadge({ chat, own, onTap }: { chat: OmemoChat | undefined; own: OmemoOwn; onTap: () => void }) {
  const p = usePalette();
  const l = omemoLabel(chat, own);
  return (
    <view className={`Transport ${l.on ? 'Transport-on' : ''}`} bindtap={onTap} accessibility-label={l.text}>
      <Icon name={l.on ? 'lock' : 'lockOpen'} color={l.on ? p.ok : p.warn} size={12} />
      <text className={`TransportText ${l.on ? 'TransportText-on' : ''}`}>{isCompact() ? l.short : l.text}</text>
    </view>
  );
}

const TRUST: Record<OmemoDevice['trust'], string> = {
  verified: 'Verified',
  trusted: 'Trusted, not verified',
  undecided: 'New key: not trusted yet',
  distrusted: 'Distrusted',
};

function Device({ d, onTrust }: { d: OmemoDevice; onTrust: (t: 'verified' | 'trusted' | 'distrusted') => void }) {
  const tone = d.trust === 'verified' ? 'ok' : d.trust === 'trusted' ? 'plain' : 'warn';
  const buttons: { key: string; el: any }[] = [];
  if (d.trust !== 'verified') buttons.push({ key: 'v', el: <Btn label="Mark verified" kind="secondary" icon="check" onTap={() => onTrust('verified')} /> });
  if (d.trust === 'undecided' || d.trust === 'distrusted') buttons.push({ key: 't', el: <Btn label="Trust" kind="secondary" onTap={() => onTrust('trusted')} /> });
  if (d.trust !== 'distrusted') buttons.push({ key: 'd', el: <Btn label="Distrust" kind="danger" onTap={() => onTrust('distrusted')} /> });
  return (
    <view className={`OmDevice ${d.active ? '' : 'OmDevice-gone'}`}>
      <view className="OmDeviceHead">
        <text className="OmDeviceId">{`Device ${d.id}${d.active ? '' : ' · no longer listed'}`}</text>
        <text className={`OmTrust OmTrust-${tone}`}>{TRUST[d.trust]}</text>
      </view>
      {d.fingerprint ? (
        <text className="OmPrint">{d.fingerprint}</text>
      ) : (
        <text className="OmPrint OmPrint-none">Key not fetched yet</text>
      )}
      {d.fingerprint ? (
        <view className="OmActions">
          {buttons.map((b, i) => (
            <view key={b.key} className={i ? 'OmGap' : ''}>
              {b.el}
            </view>
          ))}
        </view>
      ) : null}
    </view>
  );
}

/** The chat's encryption: on/off, their devices' fingerprints, your own. */
export function OmemoSheet({
  jid,
  name,
  chat,
  own,
  exiting,
  onClose,
  onSet,
  onTrust,
}: {
  jid: string;
  name: string;
  chat: OmemoChat | undefined;
  own: OmemoOwn;
  exiting: boolean;
  onClose: () => void;
  onSet: (enabled: boolean | null) => void;
  onTrust: (device: number, trust: 'verified' | 'trusted' | 'distrusted') => void;
}) {
  const p = usePalette();
  const theirs = (chat?.devices ?? []).filter((d) => !d.own);
  const mine = (chat?.devices ?? []).filter((d) => d.own);
  const on = !!chat?.enabled && !own?.error;
  const heldBack = !!own?.locked && chat?.choice !== false;
  let status: string;
  if (own?.error)
    status = `OMEMO isn't working on this device: ${own.error}${
      heldBack ? ' Messages here are not sent until it works again, or you choose to send them unencrypted.' : own.locked ? ' You chose to send messages here unencrypted until you next sign in.' : ''
    }`;
  else if (!chat) status = `Looking up ${name}'s devices…`;
  else if (on && !chat.available) status = `${name}'s server no longer lists any OMEMO devices, so messages can't be sent here. Turn encryption off to send them unencrypted.`;
  else if (on)
    status = `Messages you send here are encrypted with OMEMO for ${name}'s trusted devices and your own. Their server and yours can't read the text, but can still see who you talk to and when. Reactions, deletions, receipts and typing notices are not encrypted.`;
  else if (chat.choice === false) status = `You turned encryption off for this chat. Messages are protected by TLS on the way to each server, and the servers can read them.`;
  else if (!chat.available) status = `${name} hasn't published any OMEMO devices, so messages can't be end-to-end encrypted. They're protected by TLS on the way to each server, and the servers can read them.`;
  else status = `Messages are protected by TLS on the way to each server, and the servers can read them.`;
  return (
    <SheetFrame title="Encryption" exiting={exiting} onClose={onClose}>
      <scroll-view className="SheetBody OmBody" scroll-orientation="vertical">
        <view className="OmStatus">
          <Icon name={on ? 'lock' : 'lockOpen'} color={on ? p.ok : p.warn} size={16} />
          <text className="OmStatusText">{status}</text>
        </view>
        {chat && !own?.error && (on || chat.available || chat.choice != null) ? (
          <Checkbox
            on={on}
            onChange={(v) => onSet(v ? (chat.available ? null : true) : false)}
            label="Encrypt messages in this chat (OMEMO)"
            hint={
              on
                ? 'Turning this off sends new messages readable by the servers.'
                : chat.available
                  ? 'Recommended. Nothing is sent unencrypted while this is on.'
                  : `Needs ${name} to use a client with OMEMO (Conversations, Gajim, Dino, Monal…).`
            }
          />
        ) : !chat && !own?.error ? (
          <view className="OmLoading">
            <Spinner size={14} />
          </view>
        ) : heldBack ? (
          <view className="OmActions">
            <Btn label="Send unencrypted" kind="danger" onTap={() => onSet(false)} />
          </view>
        ) : null}
        {theirs.length ? (
          <view className="OmSection">
            <text className="OmSectionTitle">{`${name.toUpperCase()}'S DEVICES`}</text>
            <text className="ExplainText">
              {`Compare each fingerprint with what ${name} sees in their app, in person or on a call, before you mark it verified. Once one device is verified, new devices aren't trusted until you decide.`}
            </text>
            {theirs.map((d) => (
              <Device key={`t-${d.id}`} d={d} onTrust={(t) => onTrust(d.id, t)} />
            ))}
          </view>
        ) : null}
        {mine.length ? (
          <view className="OmSection">
            <text className="OmSectionTitle">YOUR OTHER DEVICES</text>
            <text className="ExplainText">They get a copy of what you send here, so you can read it there too.</text>
            {mine.map((d) => (
              <Device key={`m-${d.id}`} d={d} onTrust={(t) => onTrust(d.id, t)} />
            ))}
          </view>
        ) : null}
        {own?.fingerprint ? (
          <view className="OmSection">
            <text className="OmSectionTitle">THIS DEVICE</text>
            <view className="OmDevice">
              <text className="OmDeviceId">{`Device ${own.deviceId ?? ''} · your fingerprint, for ${jid}`}</text>
              <text className="OmPrint">{own.fingerprint}</text>
            </view>
          </view>
        ) : null}
        <view className="OmFoot" />
      </scroll-view>
    </SheetFrame>
  );
}
