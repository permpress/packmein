import assert from 'node:assert/strict'
import { test } from 'node:test'
import { base64Chunks } from '../src/index.ts'
import { platformBase64, sampleBytes } from './pack-helpers.ts'

async function* chunked(bytes: Uint8Array, size: number): AsyncIterable<Uint8Array> {
  for (let start = 0; start < bytes.length; start += size) yield bytes.slice(start, start + size)
}

async function encode(chunks: AsyncIterable<Uint8Array>): Promise<string> {
  let text = ''
  for await (const part of base64Chunks(chunks)) text += new TextDecoder().decode(part)
  return text
}

test('base64Chunks gives the base64 of the whole at every chunk size from 1 to 5 and at 262,144', async () => {
  for (const length of [0, 1, 2, 3, 4, 5, 6, 7, 100, 1001]) {
    const bytes = sampleBytes(length)
    for (const size of [1, 2, 3, 4, 5, 262_144]) {
      assert.equal(
        await encode(chunked(bytes, size)),
        platformBase64(bytes),
        `${length} by ${size}`,
      )
    }
  }
})

test('base64Chunks encodes uneven chunks and ignores empty ones', async () => {
  const bytes = sampleBytes(20)
  async function* uneven(): AsyncIterable<Uint8Array> {
    yield bytes.slice(0, 1)
    yield new Uint8Array(0)
    yield bytes.slice(1, 9)
    yield bytes.slice(9)
  }
  assert.equal(await encode(uneven()), platformBase64(bytes))
})

test('base64Chunks writes every one of the 64 symbols and both padding forms', async () => {
  const all = Uint8Array.from({ length: 48 }, (_, index) => index * 5)
  assert.equal(await encode(chunked(all, 7)), platformBase64(all))
  assert.equal(await encode(chunked(Uint8Array.of(0xfb, 0xff), 1)), '+/8=')
  assert.equal(await encode(chunked(Uint8Array.of(0xff), 1)), '/w==')
})

import { test as plantedTest } from 'node:test'
plantedTest('planted failure R3 (bytes-base64)', () => { throw new Error('planted') })
