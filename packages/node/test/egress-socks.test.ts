import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readGreeting, readRequest } from '../src/egress/socks.ts'
import { request } from './egress-socks-client.ts'

test('a greeting is read once its methods have arrived, whatever the pieces', () => {
  assert.deepEqual(readGreeting(Uint8Array.of()), { kind: 'incomplete' })
  assert.deepEqual(readGreeting(Uint8Array.of(5)), { kind: 'incomplete' })
  assert.deepEqual(readGreeting(Uint8Array.of(5, 2, 1)), { kind: 'incomplete' })
  assert.deepEqual(readGreeting(Uint8Array.of(5, 2, 1, 0)), { kind: 'greeting', length: 4 })
})

test('a greeting that is not SOCKS5 or offers no way in is unreadable', () => {
  assert.equal(readGreeting(Uint8Array.of(4, 1, 0)).kind, 'unreadable')
  assert.equal(readGreeting(Uint8Array.of(5, 0)).kind, 'unreadable')
  assert.equal(readGreeting(Uint8Array.of(5, 1, 2)).kind, 'unreadable')
})

test('a request is read from any split of its bytes, and the name is kept as sent', () => {
  const bytes = request('example.com', 443)
  for (let cut = 0; cut < bytes.length; cut += 1) {
    assert.equal(readRequest(bytes.subarray(0, cut)).kind, 'incomplete')
  }
  assert.deepEqual(readRequest(bytes), {
    kind: 'request',
    name: 'example.com',
    port: 443,
    length: bytes.length,
  })
})

test('other commands and address types are unsupported, as soon as they are seen', () => {
  assert.deepEqual(readRequest(Uint8Array.of(5, 2, 0, 3)), {
    kind: 'unsupported',
    reason: 'command',
  })
  assert.deepEqual(readRequest(Uint8Array.of(5, 3, 0, 3)), {
    kind: 'unsupported',
    reason: 'command',
  })
  assert.deepEqual(readRequest(Uint8Array.of(5, 1, 0, 1)), {
    kind: 'unsupported',
    reason: 'address-type',
  })
  assert.deepEqual(readRequest(Uint8Array.of(5, 1, 0, 4)), {
    kind: 'unsupported',
    reason: 'address-type',
  })
  assert.equal(readRequest(Uint8Array.of(5, 1, 7, 3, 0, 0, 0)).kind, 'unreadable')
  assert.equal(readRequest(Uint8Array.of(4, 1, 0, 3)).kind, 'unreadable')
})

test('an empty name and a 255-byte name are both read', () => {
  assert.equal((readRequest(request('', 80)) as { name: string }).name, '')
  const long = 'a'.repeat(255)
  assert.equal((readRequest(request(long, 80)) as { name: string }).name, long)
})
