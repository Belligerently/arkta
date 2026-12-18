// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors
// Based on the create-lynxtron project template (MIT, The Lynxtron Authors); see THIRD_PARTY_NOTICES.md.

// Preload intentionally exposes nothing beyond app metadata: all XMPP
// traffic goes through NativeModules.bridge -> main process -> Rust backend.

import { contextBridge } from '@lynx-js/lynxtron/context-bridge';

contextBridge.exposeInLynxBTS({
  platform: () => process.platform,
});
