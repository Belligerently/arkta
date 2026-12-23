// Copyright 2026 The Lynxtron Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// Changes for Arkta: Copyright (C) 2026 The Arkta contributors, GPL-3.0-or-later.

/// <reference path="./tsconfig.tools.json" />

import { defineConfig } from '@rsbuild/core';
import { pluginLynxtron } from '@lynx-js/lynxtron-dev-plugins/rsbuild';

export default defineConfig({
  environments: {
    desktop: {
      source: {
        entry: {
          main: './src/main/desktop/main.ts',
          preload: './src/main/desktop/preload.ts',
        },
      },
      plugins: [
        pluginLynxtron({
          args: ['--inspect=9222'],
        }),
      ],
      output: {
        target: 'node',
        distPath: {
          root: './dist/desktop',
        },
        copy: [
          { from: './package.json', to: 'package.json' },
          { from: './output/bundle/lynx/', to: '.' },
        ],
      },
      tools: {
        rspack: {
          // Keep `import.meta.url` as it is. By default it's replaced with the source file's path
          // on the machine that built it: Windows refuses a path from a Mac, so the app stopped
          // before opening its window, and the path ended up in every copy.
          module: { parser: { javascript: { importMeta: false } } },
        },
      },
      dev: {
        writeToDisk: true,
      },
    },
  },
});
