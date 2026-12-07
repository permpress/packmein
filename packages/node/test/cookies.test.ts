import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Loss } from '@packmein/cdp'
import { requireCookiesShape } from '../src/cookies.ts'
import { cookiePolicy } from '../src/index.ts'

test("'off' blocks every cookie by a profile preference and always reports the storage loss", () => {
  const policy = cookiePolicy('off')
  assert.deepEqual(policy.preferences, {
    profile: { default_content_setting_values: { cookies: 2 } },
  })
  assert.equal(policy.expectsNoCookies, true)
  assert.deepEqual(
    policy.losses.map(({ code }) => code),
    ['storage-disabled'],
  )
  assert.match(
    policy.losses[0]?.detail ?? '',
    /page storage, the Cache API and service workers are unavailable/,
  )
})

test('isolated and the default need no preference, no check and no loss', () => {
  for (const cookies of [undefined, 'isolated'] as const) {
    const policy = cookiePolicy(cookies)
    assert.deepEqual(policy.preferences, {}, String(cookies))
    assert.equal(policy.expectsNoCookies, false)
    assert.deepEqual(policy.losses, [])
  }
})

test('a cookie file and a profile are UNSUPPORTED_OPTION, never ignored', () => {
  for (const cookies of [{ file: 'c.json' }, { profile: '/p' }]) {
    assert.throws(() => cookiePolicy(cookies), { code: 'UNSUPPORTED_OPTION' })
  }
})

test('anything else is INVALID_INPUT', () => {
  for (const cookies of ['on', null, 0, true, []]) {
    assert.throws(() => cookiePolicy(cookies as never), { code: 'INVALID_INPUT' })
  }
})

test('a combined value or a list is a type error and is refused when it runs', () => {
  assert.throws(
    // @ts-expect-error cookies takes one value
    () => cookiePolicy({ profile: '/p', off: true }),
    { code: 'INVALID_INPUT' },
  )
  assert.throws(
    // @ts-expect-error a list of values is not a value
    () => cookiePolicy(['off', { profile: '/p' }]),
    { code: 'INVALID_INPUT' },
  )
})

test('the shared policies cannot be changed by a caller', () => {
  const policy = cookiePolicy('off')
  assert.throws(() => {
    ;(policy.losses as Loss[]).push({ code: 'x', detail: 'y' })
  }, TypeError)
  assert.throws(() => {
    ;(
      policy.preferences as { profile: { default_content_setting_values: { cookies: number } } }
    ).profile.default_content_setting_values.cookies = 1
  }, TypeError)
})

test('a path must be text, and a misspelt value is refused by the shape check', () => {
  for (const cookies of [
    'OFF',
    42,
    {},
    { file: 5 },
    { file: '' },
    { file: 'a', profile: 'b' },
    { profile: '/p', off: true },
    { file: 'a', profile: undefined },
  ]) {
    assert.throws(() => requireCookiesShape(cookies), { code: 'INVALID_INPUT' }, String(cookies))
  }
})
