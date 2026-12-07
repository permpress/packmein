import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { createSha256 } from '../src/sha256.ts'

const encode = (text: string) => new TextEncoder().encode(text)

function hashOf(data: Uint8Array, splitAt: readonly number[] = []): string {
  const hash = createSha256()
  let start = 0
  for (const end of [...splitAt, data.length]) {
    hash.update(data.subarray(start, end))
    start = end
  }
  return hash.digestHex()
}

function nodeDigest(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

function patterned(length: number): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => (index * 131 + 17) % 256)
}

test('the empty input has the known digest', () => {
  assert.equal(
    hashOf(new Uint8Array()),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  )
})

test('"abc" has the FIPS 180-4 example digest', () => {
  assert.equal(
    hashOf(encode('abc')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  )
})

test('the two-block FIPS message has its known digest', () => {
  const message = 'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'
  assert.equal(
    hashOf(encode(message)),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
  )
})

test('one million "a" has the known digest, given in one piece and in 1000 pieces', () => {
  const million = new Uint8Array(1_000_000).fill(0x61)
  const expected = 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0'
  assert.equal(hashOf(million), expected)
  const hash = createSha256()
  for (let start = 0; start < million.length; start += 1000) {
    hash.update(million.subarray(start, start + 1000))
  }
  assert.equal(hash.digestHex(), expected)
})

test('every length from 0 to 200 matches node:crypto', () => {
  for (let length = 0; length <= 200; length += 1) {
    const data = patterned(length)
    assert.equal(hashOf(data), nodeDigest(data), `length ${length}`)
  }
})

test('one split at every offset of 150 bytes gives the same digest', () => {
  const data = patterned(150)
  const expected = nodeDigest(data)
  for (let at = 0; at <= data.length; at += 1) {
    assert.equal(hashOf(data, [at]), expected, `split at ${at}`)
  }
})

test('pieces of 1, 63, 64 and 65 bytes give the same digest', () => {
  const data = patterned(1000)
  const expected = nodeDigest(data)
  for (const size of [1, 63, 64, 65]) {
    const hash = createSha256()
    for (let start = 0; start < data.length; start += size) {
      hash.update(data.subarray(start, start + size))
    }
    assert.equal(hash.digestHex(), expected, `pieces of ${size}`)
  }
})

test('empty pieces change nothing', () => {
  const hash = createSha256()
  hash.update(new Uint8Array())
  hash.update(encode('abc'))
  hash.update(new Uint8Array())
  assert.equal(hash.digestHex(), nodeDigest(encode('abc')))
})

test('a view into a larger buffer is hashed by its own bytes', () => {
  const buffer = patterned(100)
  assert.equal(hashOf(buffer.subarray(10, 90)), nodeDigest(buffer.slice(10, 90)))
})

test('200 MiB in 800 pieces matches node:crypto', { timeout: 30_000 }, () => {
  const piece = patterned(262_144)
  const independent = createHash('sha256')
  const hash = createSha256()
  const started = performance.now()
  for (let index = 0; index < 800; index += 1) hash.update(piece)
  const digest = hash.digestHex()
  console.log(`# 200 MiB hashed in ${Math.round(performance.now() - started)} ms`)
  for (let index = 0; index < 800; index += 1) independent.update(piece)
  assert.equal(digest, independent.digest('hex'))
})

test('a finished hash refuses more input and a second digest', () => {
  const hash = createSha256()
  hash.update(encode('abc'))
  hash.digestHex()
  assert.throws(() => hash.update(encode('d')), /already finished/)
  assert.throws(() => hash.digestHex(), /already finished/)
})
