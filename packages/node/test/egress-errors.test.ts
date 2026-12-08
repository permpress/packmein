import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blockedFrom, type RequestFailure } from '../src/egress/map-errors.ts'
import type { Refusal } from '../src/egress/proxy.ts'

const NOW = 1_000_000
const SOCKS = 'net::ERR_SOCKS_CONNECTION_FAILED'

function refusal(overrides: Partial<Refusal> = {}): Refusal {
  return {
    name: 'internal.test',
    port: 80,
    reason: 'blocked-address',
    addressClass: 'local',
    at: NOW + 50,
    ...overrides,
  }
}

function failure(overrides: Partial<RequestFailure> = {}): RequestFailure {
  return {
    url: 'http://internal.test/secret?token=abc',
    errorText: SOCKS,
    startedAt: NOW,
    endedAt: NOW + 200,
    ...overrides,
  }
}

test('a navigation that the proxy refused is BLOCKED_ADDRESS naming the host and the kind of range', () => {
  const error = blockedFrom([refusal()], failure())
  assert.equal(error?.code, 'BLOCKED_ADDRESS')
  assert.equal(error?.message, 'internal.test is in a blocked address range (private or local)')
  assert.doesNotMatch(error?.message ?? '', /secret|token/)
})

test('each class of range is named, and a metadata refusal says so', () => {
  const named = (addressClass: NonNullable<Refusal['addressClass']>) =>
    blockedFrom([refusal({ addressClass })], failure())?.message
  assert.match(named('metadata') ?? '', /\(metadata\)/)
  assert.match(named('reserved') ?? '', /\(reserved\)/)
  assert.match(named('numeric') ?? '', /\(numeric form\)/)
})

test('a failure that no refusal explains is not a policy refusal', () => {
  const cases: Record<string, [Refusal[], RequestFailure]> = {
    'another host': [[refusal({ name: 'other.test' })], failure()],
    'another port': [[refusal({ port: 8080 })], failure()],
    'a refusal before the request': [[refusal({ at: NOW - 5000 })], failure()],
    'a refusal after the request': [[refusal({ at: NOW + 5000 })], failure()],
    'no refusal at all': [[], failure()],
    'a dead host, not the policy': [[refusal({ reason: 'unresolvable' })], failure()],
    'a connect failure': [[refusal({ reason: 'connect-failed' })], failure()],
    'an end that is not a network error': [
      [refusal()],
      failure({ errorText: 'the session ended' }),
    ],
    'an address that is not a web address': [[refusal()], failure({ url: 'file:///etc/hosts' })],
    'an address that does not parse': [[refusal()], failure({ url: 'not a url' })],
  }
  for (const [label, [refused, failed]] of Object.entries(cases)) {
    assert.equal(blockedFrom(refused, failed), undefined, label)
  }
})

test('the port defaults by scheme, and a trailing dot or capital letters do not hide the host', () => {
  assert.equal(
    blockedFrom([refusal({ port: 443 })], failure({ url: 'https://INTERNAL.test./' }))?.code,
    'BLOCKED_ADDRESS',
  )
  assert.equal(
    blockedFrom([refusal({ port: 8080 })], failure({ url: 'http://internal.test:8080/' }))?.code,
    'BLOCKED_ADDRESS',
  )
})

test('an IP literal in the address matches the form the proxy saw', () => {
  const found = blockedFrom(
    [refusal({ name: '127.0.0.1', addressClass: 'local' })],
    failure({ url: 'http://127.1/' }),
  )
  assert.equal(found?.message, '127.0.0.1 is in a blocked address range (private or local)')
  const v6 = blockedFrom([refusal({ name: '::1' })], failure({ url: 'http://[::1]:80/' }))
  assert.equal(v6?.code, 'BLOCKED_ADDRESS')
})

test('a navigation may end as ERR_ABORTED or ERR_BLOCKED_BY_CLIENT and still be named from the log', () => {
  for (const errorText of ['net::ERR_ABORTED', 'net::ERR_BLOCKED_BY_CLIENT']) {
    assert.equal(
      blockedFrom([refusal()], failure({ errorText }))?.code,
      'BLOCKED_ADDRESS',
      errorText,
    )
  }
})

test('the message holds only safe text, whatever the page named', () => {
  const error = blockedFrom([refusal({ name: 'a-b.test' })], failure({ url: 'http://a-b.test/' }))
  assert.match(error?.message ?? '', /^[\w. :()-]+$/)
})
