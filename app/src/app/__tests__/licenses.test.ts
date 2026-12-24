// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { describe, expect, it } from '@rstest/core';
import { findLibs, paragraphs } from '../Licenses.js';

describe('Licences page', () => {
  it('finds libraries by name or licence and drops empty groups', () => {
    const g = [
      { id: 'a', title: 'A', libs: [['tokio', '1', 'MIT', '', [1]]] },
      { id: 'b', title: 'B', libs: [['ring', '1', 'ISC', '', [1]]] },
    ] as any;
    expect(findLibs(g, 'TOK').map((x) => x.id)).toEqual(['a']);
    expect(findLibs(g, 'isc').map((x) => x.id)).toEqual(['b']);
    expect(findLibs(g, ' ')).toEqual(g);
  });
  it('unwraps paragraphs but keeps every word and listed lines', () => {
    const t = 'MIT License\n\nCopyright (c) A\nCopyright (c) B\n\nPermission is\nhereby granted\n\n  1. One\n     more\n  2. Two\n';
    expect(paragraphs(t)).toEqual(['MIT License', 'Copyright (c) A\nCopyright (c) B', 'Permission is hereby granted', '1. One more\n2. Two']);
    expect(paragraphs(t).join(' ').split(/\s+/)).toEqual(t.trim().split(/\s+/));
  });
});
