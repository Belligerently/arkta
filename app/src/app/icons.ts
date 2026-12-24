// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

// Small stroke icon set (24×24 grid), rendered with Lynx's <svg content>.

const P: Record<string, string> = {
  play: '<path d="M8.5 5.8v12.4a.6.6 0 0 0 .9.5l9.6-6.2a.6.6 0 0 0 0-1L9.4 5.3a.6.6 0 0 0-.9.5z"/>',
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.6 2.2H4.4z"/><path d="M10 21a2.2 2.2 0 0 0 4 0"/>',
  bellOff: '<path d="M8.2 6.4A6 6 0 0 1 18 11v4.2"/><path d="M6 9.8v6.7l-1.6 2.2h13"/><path d="M10 21a2.2 2.2 0 0 0 4 0"/><path d="M4 4l16 16"/>',
  eyeOff: '<path d="M10.2 6.1A9.6 9.6 0 0 1 12 6c5 0 8.4 4 9.5 6a15.6 15.6 0 0 1-2.6 3.3"/><path d="M6.6 7.7A15.2 15.2 0 0 0 2.5 12c1.1 2 4.5 6 9.5 6a9.4 9.4 0 0 0 4-.9"/><path d="M4 4l16 16"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
  compose: '<path d="M12 20h8"/><path d="M16.4 3.6a2 2 0 0 1 2.9 2.9L7.5 18.3 3.5 19.5l1.2-4z"/>',
  send: '<path d="M12 19V5.5"/><path d="M5.5 11.5 12 5l6.5 6.5"/>',
  users:
    '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20v-1a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v1"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8"/><path d="M21.5 20v-1a5 5 0 0 0-3.5-4.8"/>',
  hash: '<path d="M4.5 9h16"/><path d="M3.5 15h16"/><path d="M10 3.5 8 20.5"/><path d="M16 3.5l-2 17"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2.5"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11"/>',
  lockOpen: '<rect x="4" y="11" width="16" height="10" rx="2.5"/><path d="M8 11V7.5a4 4 0 0 1 7.7-1.5"/>',
  x: '<path d="M18 6 6 18"/><path d="M6 6l12 12"/>',
  camera:
    '<path d="M4 8h3l2-3h6l2 3h3a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 20 20H4a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4 8z"/><circle cx="12" cy="13.5" r="3.5"/>',
  logout: '<path d="M9.5 20.5H6a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2h3.5"/><path d="M15.5 16.5 20 12l-4.5-4.5"/><path d="M20 12H9.5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  phone: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.6"/><path d="M10.5 18.2h3"/>',
  monitor: '<rect x="3" y="4" width="18" height="12.5" rx="2"/><path d="M8.5 20.5h7M12 16.5v4"/>',
  puzzle: '<path d="M9.5 6.5V6a2 2 0 1 1 4 0v.5H17a1 1 0 0 1 1 1V11h.5a2 2 0 1 1 0 4H18v3.5a1 1 0 0 1-1 1h-3.2V19a2 2 0 1 0-4 0v.5H6a1 1 0 0 1-1-1V15h.8a2 2 0 1 0 0-4H5V7.5a1 1 0 0 1 1-1z"/>',
  scroll: '<path d="M7 4.5h10a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1z"/><path d="M9 9h6M9 12.2h6M9 15.4h3.5"/>',
  chevronUp: '<path d="M6.5 14.5 12 9l5.5 5.5"/>',
  chevronDown: '<path d="M6.5 9.5 12 15l5.5-5.5"/>',
  chat: '<path d="M20.5 11.5a8.5 8.5 0 0 1-12.4 7.6L3.5 20.5l1.4-4.4A8.5 8.5 0 1 1 20.5 11.5z"/>',
  check: '<path d="M19.5 6.5 9 17l-4.5-4.5"/>',
  checks: '<path d="M16.5 7 7.5 16l-4-4"/><path d="M21 7l-9 9-1.2-1.2"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  alert: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5"/><path d="M12 16.2v.3"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l8.5-8.5"/><path d="M16.5 6.5l2.5 2.5"/>',
  music: '<path d="M9 17.5V6.4l10-2.3v11.2"/><circle cx="6.6" cy="17.5" r="2.4"/><circle cx="16.6" cy="15.3" r="2.4"/>',
  at: '<circle cx="12" cy="12" r="3.8"/><path d="M15.8 8.5v4.8a2.4 2.4 0 0 0 4.7.6 8.5 8.5 0 1 0-3.4 5.3"/>',
  door: '<path d="M14 3.5H6.5v17H14"/><path d="M14 3.5l5 1.5v14l-5 1.5z"/><path d="M11 12h.5"/>',
  wifiOff: '<path d="M3 3l18 18"/><path d="M8.5 16.5a5 5 0 0 1 7 0"/><path d="M5 12.5a10 10 0 0 1 4.2-2.4"/><path d="M14.8 10.1A10 10 0 0 1 19 12.5"/><circle cx="12" cy="20" r="0.3"/>',
  plug: '<path d="M9 2.5v5M15 2.5v5"/><path d="M6 7.5h12v3a6 6 0 0 1-12 0z"/><path d="M12 16.5v5"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5"/><path d="M12 7.8v.3"/>',
  user: '<circle cx="12" cy="8.5" r="4"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>',
  pin: '<path d="M8.5 3.5h7"/><path d="M9.5 3.5v6.5L6 14.5h12L14.5 10V3.5"/><path d="M12 14.5V21"/>',
  bookmark: '<path d="M6.5 3.5h11v17L12 16l-5.5 4.5z"/>',
  plus: '<path d="M12 5.5v13M5.5 12h13"/>',
  mail: '<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="M4 7l8 6 8-6"/>',
  chevronUpDown: '<path d="M8 9.5 12 5.5l4 4"/><path d="M8 14.5l4 4 4-4"/>',
  chevronRight: '<path d="M9.5 6.5 15 12l-5.5 5.5"/>',
  back: '<path d="M19 12H5.5M11 6l-6 6 6 6"/>',
  sidebarRight: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M14.5 4.5v15"/>',
  help: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.4a2.5 2.5 0 0 1 4.8 1c0 1.7-2.4 2.1-2.4 3.6"/><path d="M12 17v.3"/>',
  sparkle: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',
  settings:
    '<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/><circle cx="12" cy="12" r="6.6"/>',
  palette:
    '<path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.2 0 1.8-.9 1.4-1.9-.5-1.2.3-2.4 1.6-2.4h1.7a3.8 3.8 0 0 0 3.8-3.8C20.5 7.6 16.7 3.5 12 3.5z"/><circle cx="7.8" cy="11" r="1"/><circle cx="10.5" cy="7.4" r="1"/><circle cx="15" cy="7.8" r="1"/>',
  motion: '<path d="M3.5 12h4M3.5 7.5h7M3.5 16.5h7"/><circle cx="16" cy="12" r="4.5"/>',
  crown: '<path d="M4 8.5l4.2 3.2L12 5.5l3.8 6.2L20 8.5l-1.7 9.5H5.7z"/>',
  shield: '<path d="M12 3.2 19 6v5.5c0 4.3-3 7.7-7 9.3-4-1.6-7-5-7-9.3V6z"/>',
  archive: '<rect x="3.5" y="4.5" width="17" height="4" rx="1"/><path d="M5 8.5v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-10"/><path d="M10 12.5h4"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M20.5 16l-5-5-9 8.5"/>',
  download: '<path d="M12 4.5v11"/><path d="M7.5 11 12 15.5l4.5-4.5"/><path d="M5 19.5h14"/>',
  reply: '<path d="M9.5 6.5 4.5 11.5l5 5"/><path d="M4.5 11.5h9a6 6 0 0 1 6 6v1"/>',
  pencil: '<path d="M15.5 5.5l3 3"/><path d="M4.5 19.5l1-4L16 5a2.1 2.1 0 0 1 3 3L8.5 18.5z"/>',
  trash: '<path d="M4.5 7h15"/><path d="M9.5 7V4.5h5V7"/><path d="M6.5 7l1 12.5h9l1-12.5"/><path d="M10.5 11v5M13.5 11v5"/>',
  smile: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0"/><circle cx="9.2" cy="9.5" r="0.4"/><circle cx="14.8" cy="9.5" r="0.4"/>',
  thread: '<path d="M7 4.5v8a4 4 0 0 0 4 4h8"/><path d="M15.5 13l3.5 3.5-3.5 3.5"/><path d="M11 8.5h8"/>',
  link: '<path d="M10 14a4.2 4.2 0 0 0 6 0l3-3a4.2 4.2 0 0 0-6-6l-1 1M14 10a4.2 4.2 0 0 0-6 0l-3 3a4.2 4.2 0 0 0 6 6l1-1"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="M15.8 8.2l-2.2 5.4-5.4 2.2 2.2-5.4z"/>',
  clip: '<path d="M19.5 11.5l-7.6 7.6a4.6 4.6 0 0 1-6.5-6.5l8.2-8.2a3.1 3.1 0 0 1 4.4 4.4l-8.2 8.2a1.5 1.5 0 0 1-2.2-2.2l7.5-7.5"/>',
  external: '<path d="M13.5 4.5h6v6"/><path d="M19.5 4.5l-8 8"/><path d="M17.5 13.5v5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1h5"/>',
  userPlus: '<circle cx="9.5" cy="8.5" r="3.8"/><path d="M3 19.5c.7-3.4 3.4-5.5 6.5-5.5s5.8 2.1 6.5 5.5"/><path d="M18.5 8v6M15.5 11h6"/>',
  userCheck: '<circle cx="9.5" cy="8.5" r="3.8"/><path d="M3 19.5c.7-3.4 3.4-5.5 6.5-5.5s5.8 2.1 6.5 5.5"/><path d="M15.5 11l2 2 4-4"/>',
  ban: '<circle cx="12" cy="12" r="8.5"/><path d="M6 6l12 12"/>',
  copy: '<rect x="8.5" y="8.5" width="12" height="12" rx="2.5"/><path d="M15.5 8.5V6a2.5 2.5 0 0 0-2.5-2.5H6A2.5 2.5 0 0 0 3.5 6v7A2.5 2.5 0 0 0 6 15.5h2.5"/>',
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.3h7a2 2 0 0 1 2 2v7.7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  grip: '<circle cx="9" cy="6.5" r="0.5"/><circle cx="15" cy="6.5" r="0.5"/><circle cx="9" cy="12" r="0.5"/><circle cx="15" cy="12" r="0.5"/><circle cx="9" cy="17.5" r="0.5"/><circle cx="15" cy="17.5" r="0.5"/>',
  more: '<circle cx="6" cy="12" r="0.7"/><circle cx="12" cy="12" r="0.7"/><circle cx="18" cy="12" r="0.7"/>',
  speaker: '<path d="M4 9.5v5h3.5l5 4.2V5.3l-5 4.2z"/><path d="M16 9a4.2 4.2 0 0 1 0 6"/><path d="M18.6 6.4a8 8 0 0 1 0 11.2"/>',
  mic: '<rect x="9" y="3" width="6" height="11.5" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0"/><path d="M12 18v3"/>',
  micOff: '<path d="M9 9.2v2.3a3 3 0 0 0 4.8 2.4"/><path d="M15 11V6a3 3 0 0 0-5.6-1.5"/><path d="M5.5 11.5a6.5 6.5 0 0 0 10.6 5"/><path d="M18.5 11.5a6.4 6.4 0 0 1-.6 2.7"/><path d="M12 18v3"/><path d="M4 4l16 16"/>',
  headphones: '<path d="M4 17v-4.5a8 8 0 0 1 16 0V17"/><rect x="3.5" y="14" width="4" height="6.5" rx="1.6"/><rect x="16.5" y="14" width="4" height="6.5" rx="1.6"/>',
  headphonesOff: '<path d="M4 17v-4.5a8 8 0 0 1 2-5.3"/><path d="M9.2 5a8 8 0 0 1 10.8 7.5V15"/><rect x="3.5" y="14" width="4" height="6.5" rx="1.6"/><path d="M16.5 16.5v2.4a1.6 1.6 0 0 0 1.6 1.6"/><path d="M4 4l16 16"/>',
  call: '<g transform="rotate(-135 12 12)"><path d="M3 14.6c-.6-1.7-.3-3.3 1-4.3a13.2 13.2 0 0 1 16 0c1.3 1 1.6 2.6 1 4.3l-.4 1a1 1 0 0 1-1.3.6l-3.2-1.2a1 1 0 0 1-.7-1v-1.9a11 11 0 0 0-6.8 0V14a1 1 0 0 1-.7 1l-3.2 1.2a1 1 0 0 1-1.3-.6z"/></g>',
  minus: '<path d="M5.5 12h13"/>',
  hangUp: '<path d="M3 14.6c-.6-1.7-.3-3.3 1-4.3a13.2 13.2 0 0 1 16 0c1.3 1 1.6 2.6 1 4.3l-.4 1a1 1 0 0 1-1.3.6l-3.2-1.2a1 1 0 0 1-.7-1v-1.9a11 11 0 0 0-6.8 0V14a1 1 0 0 1-.7 1l-3.2 1.2a1 1 0 0 1-1.3-.6z"/>',
  poll: '<path d="M5 19.5V11M10 19.5V5M15 19.5v-6M20 19.5V9"/>',
};

export type IconName = keyof typeof P;

export function iconSvg(name: IconName, color: string, stroke = 1.8): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${color}" ` +
    `stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${P[name]}</svg>`
  );
}
