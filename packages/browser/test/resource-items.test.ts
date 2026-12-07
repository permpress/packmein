import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type AbortSignalLike,
  type CaptureItem,
  type FetchResource,
  PackmeinError,
} from '@packmein/core'
import { readGetters } from '../src/getters.ts'
import { itemsWithResources } from '../src/resource-items.ts'
import type { PageResourceRequest } from '../src/resource-requests.ts'
import type { WalkResult } from '../src/walk.ts'

const saved = readGetters(globalThis).saved

const request = (url: string, loaded = true): PageResourceRequest => ({
  handle: url,
  url,
  frame: 0,
  kind: 'image',
  loaded,
})

const walkedWith = (...requests: PageResourceRequest[]): WalkResult =>
  ({ records: [], resourceRequests: requests }) as unknown as WalkResult

const header = (handle: string, status = 'loaded') => ({
  kind: 'resource',
  handle,
  url: handle,
  status,
})
const lastChunk = (handle: string) => ({
  kind: 'chunk',
  handle,
  index: 0,
  data: new Uint8Array(1),
  last: true,
})

async function collect(
  walked: WalkResult,
  hook: unknown,
  signal?: { aborted: boolean },
  totalBytes = 1_000_000,
  resourceBytes = 1_000_000,
): Promise<CaptureItem[]> {
  const items: CaptureItem[] = []
  for await (const item of itemsWithResources(
    saved,
    walked,
    hook as FetchResource,
    { signal: signal as AbortSignalLike | undefined, totalBytes, resourceBytes },
    undefined,
  )) {
    items.push(item)
  }
  return items
}

/** A hook that gives no item. */
async function* givesNothing(): AsyncGenerator<never> {
  yield* []
}

/** A hook whose stream fails at once. */
const failsWith = (message: string) => () => ({
  [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new Error(message)) }),
})

const refusal = (code: string) => (error: unknown) =>
  error instanceof PackmeinError && error.code === code

test('a request that the page shows as missing is a failed header and the hook is not asked', async () => {
  let asked = 0
  const hook = () => {
    asked += 1
    return givesNothing()
  }
  const items = await collect(walkedWith(request('http://a.test/x.png', false)), hook)
  assert.deepEqual(
    items.map((item) => ({ ...item })),
    [
      {
        kind: 'resource',
        handle: 'http://a.test/x.png',
        url: 'http://a.test/x.png',
        status: 'failed',
      },
    ],
  )
  assert.equal(asked, 0)
})

test('the hook is asked with the address, the frame and the kind, and its items pass through', async () => {
  const asks: unknown[] = []
  const hook = async function* (asked: unknown) {
    asks.push(asked)
    yield header('a')
    yield lastChunk('a')
  }
  const items = await collect(walkedWith(request('a')), hook)
  assert.deepEqual(asks, [{ url: 'a', frame: 0, kind: 'image' }])
  assert.deepEqual(
    items.map((item) => item.kind),
    ['resource', 'chunk'],
  )
})

test('a hook that throws before its header leaves the resource failed', async () => {
  const hook = failsWith('network down')
  const items = await collect(walkedWith(request('a'), request('b')), hook)
  assert.deepEqual(
    items.map((item) => item.kind === 'resource' && item.status),
    ['failed', 'failed'],
  )
})

test('a hook that throws after its header is passed on, as nothing can repair the stream', async () => {
  const hook = async function* () {
    yield header('a')
    throw new Error('cut off')
  }
  await assert.rejects(collect(walkedWith(request('a')), hook), /cut off/)
})

test('a hook that gives nothing, or another kind of item, or items out of order, is refused', async () => {
  const nothing = givesNothing
  const nodes = async function* () {
    yield { kind: 'nodes', frame: 0, ops: [] }
  }
  const chunkFirst = async function* () {
    yield lastChunk('a')
  }
  const twoHeaders = async function* () {
    yield header('a')
    yield header('a')
  }
  for (const hook of [nothing, nodes, chunkFirst, twoHeaders]) {
    await assert.rejects(collect(walkedWith(request('a')), hook), refusal('INVALID_INPUT'))
  }
})

test('an abort is passed on as ABORTED, even from a hook that threw', async () => {
  const signal = { aborted: false }
  const hook = () => {
    signal.aborted = true
    return failsWith('stopped')()
  }
  await assert.rejects(collect(walkedWith(request('a')), hook, signal), refusal('ABORTED'))
  await assert.rejects(
    collect(walkedWith(request('a')), givesNothing, { aborted: true }),
    refusal('ABORTED'),
  )
})

test('a hook that is not a function of items is a failed resource, not a crash', async () => {
  const items = await collect(walkedWith(request('a')), () => {
    throw new Error('not iterable')
  })
  assert.equal(items[0]?.kind === 'resource' && items[0].status, 'failed')
})

test('the walk records come first, then the resources in the order the walk found them', async () => {
  const walked = {
    records: [{ kind: 'frame', frame: 0, url: 'u', compatMode: 'standards' }],
    resourceRequests: [request('b', false), request('a', false)],
  } as unknown as WalkResult
  const items = await collect(walked, undefined)
  assert.deepEqual(
    items.map((item) => (item.kind === 'resource' ? item.handle : item.kind)),
    ['frame', 'b', 'a'],
  )
})

test('an address that is a data URL is shown by its head in a failed header', async () => {
  const items = await collect(
    walkedWith({ ...request(`data:image/png;base64,${'A'.repeat(1000)}`, false) }),
    undefined,
  )
  assert.equal(items[0]?.kind === 'resource' && items[0].url, 'data:image/png;base64,...')
})

test('the hook needs no convention for the handle: its items are given the address as handle', async () => {
  const hook = async function* () {
    yield header('whatever the hook calls it')
    yield lastChunk('another name')
  }
  const items = await collect(walkedWith(request('http://a.test/x.png')), hook)
  assert.deepEqual(
    items.map((item) =>
      item.kind === 'frame'
        ? ''
        : item.kind === 'resource' || item.kind === 'chunk'
          ? item.handle
          : '',
    ),
    ['http://a.test/x.png', 'http://a.test/x.png'],
  )
})

test('the items given have no prototype, so a `then` on Object.prototype cannot take them', async () => {
  const hook = async function* () {
    yield header('a')
    yield lastChunk('a')
  }
  const items = await collect(walkedWith(request('a')), hook)
  for (const item of items) assert.equal(Object.getPrototypeOf(item), null)
})

test('a field that a getter changes is read once', async () => {
  let reads = 0
  const hook = async function* () {
    yield {
      kind: 'resource',
      handle: 'a',
      url: 'a',
      get status() {
        reads += 1
        return reads === 1 ? 'loaded' : 'failed'
      },
    }
    yield lastChunk('a')
  }
  const items = await collect(walkedWith(request('a')), hook)
  assert.equal(items[0]?.kind === 'resource' && items[0].status, 'loaded')
})

test('the bytes that the hook gives are counted, and a capture past totalBytes is refused', async () => {
  const hook = async function* (asked: { url: string }) {
    yield header(asked.url)
    yield { ...lastChunk(asked.url), data: new Uint8Array(600) }
  }
  const two = walkedWith(request('a'), request('b'))
  await assert.doesNotReject(collect(two, hook, undefined, 1_200))
  await assert.rejects(collect(two, hook, undefined, 1_199), refusal('INVALID_INPUT'))
})

test('an oversized resource leaves the byte budget, as D26 says it cannot fail the call', async () => {
  const hook = async function* (asked: { url: string }) {
    yield header(asked.url)
    yield { ...lastChunk(asked.url), data: new Uint8Array(600) }
  }
  const two = walkedWith(request('a'), request('b'))
  // Each is over resourceBytes (500), so neither counts toward totalBytes (700).
  const items = await collect(two, hook, undefined, 700, 500)
  assert.equal(items.length, 4)
})

test('a hook that throws its own INVALID_INPUT before its header leaves the resource failed', async () => {
  const hook = () => ({
    [Symbol.asyncIterator]: () => ({
      next: () => Promise.reject(new PackmeinError('INVALID_INPUT', 'host says no')),
    }),
  })
  const items = await collect(walkedWith(request('a')), hook)
  assert.equal(items[0]?.kind === 'resource' && items[0].status, 'failed')
})
