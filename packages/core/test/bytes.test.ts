import assert from 'node:assert/strict'
import { test } from 'node:test'
import { encodeUtf8 } from '../src/index.ts'

test('encodeUtf8 writes one to four bytes per character', () => {
  assert.deepEqual(
    [...encodeUtf8('aé東😀')],
    [0x61, 0xc3, 0xa9, 0xe6, 0x9d, 0xb1, 0xf0, 0x9f, 0x98, 0x80],
  )
})

test('encodeUtf8 turns a lone surrogate into U+FFFD', () => {
  assert.deepEqual([...encodeUtf8('\ud800')], [0xef, 0xbf, 0xbd])
  assert.deepEqual([...encodeUtf8('a\udc00b')], [0x61, 0xef, 0xbf, 0xbd, 0x62])
})

test('encodeUtf8 agrees with TextEncoder on 500 seeded strings', () => {
  let seed = 7
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  for (let round = 0; round < 500; round += 1) {
    const units = Array.from({ length: next() % 12 }, () => next() % 0x11000)
    const text = String.fromCodePoint(
      ...units.map((unit) => (unit >= 0xd800 && unit < 0xe000 ? 0x41 : unit)),
    )
    assert.deepEqual(encodeUtf8(text), new TextEncoder().encode(text))
  }
})

test('encodeUtf8 of nothing is empty', () => {
  assert.equal(encodeUtf8('').length, 0)
})

import { test as plantedTest } from 'node:test'
plantedTest('planted failure R3 (bytes)', () => { throw new Error('planted') })
