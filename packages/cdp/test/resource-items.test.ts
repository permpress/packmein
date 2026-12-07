import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type CaptureItem, type FetchResource, PackmeinError } from '@packmein/core'
import { itemsOfResources } from '../src/resource-items.ts'
import type { FrameResourceRequest } from '../src/walk-answer.ts'

const request = (url: string, extra: Partial<FrameResourceRequest> = {}): FrameResourceRequest => ({
  handle: url,
  url,
  frame: 0,
  kind: 'image',
  loaded: true,
  ...extra,
})

async function collected(
  requests: FrameResourceRequest[],
  fetchResource: FetchResource,
  signal?: AbortSignal,
): Promise<CaptureItem[]> {
  const items: CaptureItem[] = []
  for await (const item of itemsOfResources(requests, fetchResource, signal)) items.push(item)
  return items
}

/** A fetcher that names what it gives by the raw address, as the byte fetcher does. */
const serving: FetchResource = async function* (asked) {
  yield { kind: 'resource', handle: asked.url, url: asked.url, status: 'loaded', bytes: 2 }
  yield { kind: 'chunk', handle: asked.url, index: 0, data: new Uint8Array(2), last: true }
}

/** A fetch whose first read fails, after `beforeFailing` ran. */
const failing =
  (beforeFailing: () => void = () => {}): FetchResource =>
  () => ({
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        beforeFailing()
        throw new Error('the fetch failed')
      },
    }),
  })

test('a request is asked of the fetcher and answered under its own handle and shown address', async () => {
  const asked: unknown[] = []
  const items = await collected(
    [request('http://user:secret@a.test/1.png', { handle: 'http://a.test/1.png', frame: 3 })],
    (given, signal) => {
      asked.push(given)
      return serving(given, signal)
    },
  )
  assert.deepEqual(asked, [{ url: 'http://user:secret@a.test/1.png', frame: 3, kind: 'image' }])
  assert.deepEqual(
    items.map((item) => [item.kind, 'handle' in item ? item.handle : '']),
    [
      ['resource', 'http://a.test/1.png'],
      ['chunk', 'http://a.test/1.png'],
    ],
  )
  assert.equal(items[0]?.kind === 'resource' ? items[0].url : '', 'http://a.test/1.png')
})

test('an image that the page shows as missing is failed and never fetched', async () => {
  let fetched = 0
  const items = await collected([request('http://a.test/x.png', { loaded: false })], (given) => {
    fetched += 1
    return serving(given)
  })
  assert.equal(fetched, 0)
  assert.deepEqual(items, [
    {
      kind: 'resource',
      handle: 'http://a.test/x.png',
      url: 'http://a.test/x.png',
      status: 'failed',
    },
  ])
})

test('a fetch that fails before its header leaves that resource failed and the next one served', async () => {
  const items = await collected(
    [request('http://a.test/1.png'), request('http://a.test/2.png')],
    (given, signal) =>
      given.url.endsWith('1.png') ? failing()(given, signal) : serving(given, signal),
  )
  assert.deepEqual(
    items.map((item) => (item.kind === 'resource' ? item.status : item.kind)),
    ['failed', 'loaded', 'chunk'],
  )
})

test('a fetch that gives nothing leaves the resource failed', async () => {
  const items = await collected([request('http://a.test/1.png')], async function* () {})
  assert.deepEqual(
    items.map((item) => (item.kind === 'resource' ? item.status : item.kind)),
    ['failed'],
  )
})

test('a fetch that fails after its header fails the capture', async () => {
  await assert.rejects(
    collected([request('http://a.test/1.png')], async function* (given) {
      yield { kind: 'resource', handle: given.url, url: given.url, status: 'loaded', bytes: 2 }
      throw new Error('the spool is gone')
    }),
    /spool is gone/,
  )
})

test('an abort ends the capture with ABORTED, also when the fetch fails because of it', async () => {
  const stop = new AbortController()
  await assert.rejects(
    collected(
      [request('http://a.test/1.png')],
      failing(() => stop.abort()),
      stop.signal,
    ),
    { code: 'ABORTED' },
  )
  await assert.rejects(collected([request('http://a.test/2.png')], serving, stop.signal), {
    code: 'ABORTED',
  })
})

test('two frames that name one handle give one resource', async () => {
  const items = await collected(
    [request('http://a.test/1.png'), request('http://a.test/1.png', { frame: 2 })],
    serving,
  )
  assert.equal(items.filter((item) => item.kind === 'resource').length, 1)
})

test('an address that one frame shows loaded and another not is fetched', async () => {
  const items = await collected(
    [
      request('http://a.test/1.png', { loaded: false }),
      request('http://a.test/1.png', { frame: 2 }),
    ],
    serving,
  )
  assert.deepEqual(
    items.map((item) => (item.kind === 'resource' ? item.status : item.kind)),
    ['loaded', 'chunk'],
  )
})

test('items read after the fetcher stopped fail the capture, not the image', async () => {
  const stopped: FetchResource = () => ({
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        throw new PackmeinError('ABORTED', 'the byte fetcher was stopped')
      },
    }),
  })
  await assert.rejects(collected([request('http://a.test/1.png')], stopped), { code: 'ABORTED' })
})

test('a stream that gives a chunk first leaves the resource failed, and a second header fails the capture', async () => {
  const chunkFirst: FetchResource = async function* (given) {
    yield { kind: 'chunk', handle: given.url, index: 0, data: new Uint8Array(1), last: true }
  }
  const items = await collected([request('http://a.test/1.png')], chunkFirst)
  assert.deepEqual(
    items.map((item) => (item.kind === 'resource' ? item.status : item.kind)),
    ['failed'],
  )
  const twoHeaders: FetchResource = async function* (given) {
    yield { kind: 'resource', handle: given.url, url: given.url, status: 'loaded', bytes: 1 }
    yield { kind: 'resource', handle: given.url, url: given.url, status: 'loaded', bytes: 1 }
  }
  await assert.rejects(collected([request('http://a.test/1.png')], twoHeaders), {
    code: 'INVALID_INPUT',
  })
})
