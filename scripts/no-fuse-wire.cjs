// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors
//
// Loaded into lynxtron-builder by package-win.sh. Lynxtron's runtimes up to 0.0.35
// have no "fuse" wire (the switches that turn off Node's run-as-node, NODE_OPTIONS and
// inspector entry points), so the packager's fuse step fails before icons are written. This
// lets exactly that failure pass, with a warning. Any other error still stops the build, and
// a runtime that has the wire gets its fuses as usual.
'use strict';
const Module = require('node:module');
const load = Module._load;
const seen = new WeakSet();
Module._load = function (request, ...rest) {
  const m = load.call(this, request, ...rest);
  if (typeof request === 'string' && request.endsWith('fuses-packaging.js') && !seen.has(m)) {
    seen.add(m);
    for (const name of ['applyPackagedFuses', 'verifyPackagedFuses']) {
      const real = m[name];
      m[name] = async (...args) => {
        try {
          return await real(...args);
        } catch (e) {
          if (!/Unable to locate a Lynxtron fuse wire/.test(String(e && e.message))) throw e;
          console.warn(`[arkta] ${name}: this Lynxtron runtime has no fuses; continuing without them.`);
        }
      };
    }
  }
  return m;
};
