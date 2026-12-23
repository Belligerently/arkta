// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors
// Leaves out what only Lynxtron's own build needs: its demo app and Windows link libraries.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
exports.default = async ({ appOutDir, electronPlatformName }) => {
  if (electronPlatformName === 'darwin') return; // package-mac.sh does its own.
  fs.rmSync(path.join(appOutDir, 'resources', 'default_app.asar'), { force: true });
  for (const f of fs.readdirSync(appOutDir)) if (f.endsWith('.lib')) fs.rmSync(path.join(appOutDir, f));
};
