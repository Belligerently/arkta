// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { expect, test } from '@rstest/core';
import { dropAccount, patchAccount, sameAccount, withAccount } from '../accounts';

const acc = (login: string, instance = 'chat.example', remember = true) => ({ login, instance, remember });

test('the same account, however the instance is written', () => {
  expect(sameAccount(acc('Me@x.org', 'https://Chat.Example/'), acc('me@x.org'))).toBe(true);
  expect(sameAccount(acc('me@x.org', 'other.example'), acc('me@x.org'))).toBe(false);
});

test('switching keeps the others that can sign in again', () => {
  const a = withAccount(null, acc('a@x'));
  expect(a).toEqual(acc('a@x'));
  const b = withAccount({ ...a, name: 'Ann' }, acc('b@x'));
  expect(b.login).toBe('b@x');
  expect(b.others).toEqual([{ ...acc('a@x'), name: 'Ann' }]);
  // Back to the first: it leaves the list, its name stays known.
  const back = withAccount(b, acc('a@x'));
  expect(back.name).toBe('Ann');
  expect(back.others!.map((o) => o.login)).toEqual(['b@x']);
  // One that isn't remembered can't be switched to.
  expect(withAccount(acc('a@x', 'chat.example', false), acc('b@x')).others).toBeUndefined();
});

test('forgetting and closing accounts', () => {
  const cur = { ...acc('a@x'), others: [acc('b@x'), acc('c@x')] };
  expect(patchAccount(cur, acc('b@x'), { remember: false }).others!.map((o) => o.login)).toEqual(['c@x']);
  const p = patchAccount(cur, acc('a@x'), { remember: false });
  expect([p.remember, p.others!.length]).toEqual([false, 2]);
  expect(dropAccount(cur)).toEqual({ ...acc('b@x'), others: [acc('c@x')] });
  expect(dropAccount(acc('a@x')).remember).toBe(false);
});
