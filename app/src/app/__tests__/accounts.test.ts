// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

import { expect, test } from '@rstest/core';
import { HARMONY_HOST, accountsOn, dropAccount, nowUsing, patchAccount, sameAccount, sideName, sideOf, withAccount } from '../accounts';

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

test('Harmony is a side of its own, however its address is written', () => {
  for (const h of [HARMONY_HOST, 'https://Harmony.MelodyChat.org/', 'melodychat.org', 'harmony.melodychat.org:443']) expect(sideOf(h)).toBe('harmony');
  for (const h of ['spacebar.chat', 'notmelodychat.org', 'melodychat.org.evil.example', '', '127.0.0.1:3001']) expect(sideOf(h)).toBe('spacebar');
  expect([sideName(HARMONY_HOST), sideName('spacebar.chat')]).toEqual(['Harmony', 'Spacebar']);
});

test('each side has its own accounts, the last used first', () => {
  const h = acc('me@x', HARMONY_HOST);
  let all = withAccount(withAccount(withAccount(null, acc('a@x')), h), acc('b@x'));
  expect(accountsOn(all, 'spacebar').map((a) => a.login)).toEqual(['b@x', 'a@x']);
  expect(accountsOn(all, 'harmony')).toEqual([h]);
  // Going to Harmony and back finds the account you left.
  all = withAccount(all, h);
  expect(accountsOn(all, 'spacebar')[0].login).toBe('b@x');
  expect(accountsOn(all, 'harmony')[0]).toEqual(h);
  expect(accountsOn(null, 'harmony')).toEqual([]);
});

test('switching back and forth with saved tokens forgets neither account', () => {
  const [a, h] = [acc('a@x', 'spacebar.chat'), acc('a@x', HARMONY_HOST)];
  let all = withAccount(withAccount(null, a), h);
  for (const to of [a, h, a, h]) {
    all = nowUsing(all, { ...to, useSaved: true }, 'Me');
    expect([all.instance, all.remember, all.others!.length, all.others![0].remember]).toEqual([to.instance, true, 1, true]);
  }
  // Online again after a dropped connection: nothing to save.
  expect(nowUsing(all, { ...h, useSaved: true }, 'Me')).toBe(all);
  // With a password it is remembered only once the backend saved a token, and never if not asked.
  expect(nowUsing(null, a).remember).toBe(false);
  expect(nowUsing(all, { ...a, remember: false }).remember).toBe(false);
  // "Forget saved sign-in" while signed in stays forgotten.
  expect(nowUsing({ ...h, remember: false }, { ...h, remember: false, useSaved: true }).remember).toBe(false);
});
