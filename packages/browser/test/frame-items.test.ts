import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type AbortSignalLike,
  type CaptureFrame,
  type CaptureItem,
  type FrameIdentity,
  type NodeOp,
  PackmeinError,
  RECORD_LIMITS,
} from '@packmein/core'
import { itemsWithHostFrames } from '../src/frame-items.ts'
import type { SavedGetters } from '../src/getters.ts'
import type { WalkResult } from '../src/walk.ts'

const saved = {
  append: (list: unknown[], value: unknown) => list.push(value),
  plain: () => Object.create(null),
  freeze: Object.freeze,
} as unknown as SavedGetters

const frameRecord = (frame: number): CaptureItem => ({
  kind: 'frame',
  frame,
  url: `https://example.test/${frame}`,
  compatMode: 'standards',
})
const nodes = (frame: number): CaptureItem => ({ kind: 'nodes', frame, ops: [] })

/** A walk that found `requests` and used ids below `firstFreeFrame`. */
function walkOf(requests: FrameIdentity[], firstFreeFrame: number): WalkResult {
  return {
    url: 'https://example.test/',
    records: [frameRecord(0), nodes(0)],
    losses: [],
    getters: 'early',
    flags: [],
    shadowRoots: 'tracked',
    frameRequests: requests,
    firstFreeFrame,
    ownerPlaces: [],
    resourceRequests: [],
  } as WalkResult
}

async function collect(items: AsyncIterable<CaptureItem>): Promise<CaptureItem[]> {
  const all: CaptureItem[] = []
  for await (const item of items) all.push(item)
  return all
}

const TWO_REQUESTS: FrameIdentity[] = [
  { frame: 1, url: 'a', parent: 0, index: 0 },
  { frame: 2, url: 'b', parent: 0, index: 1 },
]

/** What the hook adds to a walk that found `requests` and used ids below `firstFreeFrame`. */
const itemsOf = (
  hook: CaptureFrame,
  requests: FrameIdentity[] = TWO_REQUESTS,
  firstFreeFrame = 3,
  signal?: AbortSignalLike,
) => collect(itemsWithHostFrames(saved, walkOf(requests, firstFreeFrame), hook, signal))

const kindsAndFrames = (items: CaptureItem[]) =>
  items.map((item) => `${item.kind}${'frame' in item ? ` ${item.frame}` : ''}`)

test('the records of the walk come first, then each requested frame in order', async () => {
  const hook: CaptureFrame = async function* (request) {
    yield frameRecord(request.frame)
    yield nodes(request.frame)
  }
  const items = await itemsOf(hook)
  assert.deepEqual(kindsAndFrames(items), [
    'frame 0',
    'nodes 0',
    'frame 1',
    'nodes 1',
    'frame 2',
    'nodes 2',
  ])
})

test('each request carries its address and the first id that is free', async () => {
  const seen: unknown[] = []
  // The first hook defines frame 1 and a nested frame at 3, the second defines frame 2 only.
  const hook: CaptureFrame = async function* (request) {
    seen.push({ ...request })
    yield frameRecord(request.frame)
    if (request.frame === 1) yield frameRecord(request.firstFreeFrame)
  }
  await itemsOf(hook)
  assert.deepEqual(seen, [
    { frame: 1, url: 'a', parent: 0, index: 0, firstFreeFrame: 3 },
    { frame: 2, url: 'b', parent: 0, index: 1, firstFreeFrame: 4 },
  ])
})

test('a hook that throws leaves nothing of its frame, and the next request still runs', async () => {
  const hook: CaptureFrame = async function* (request) {
    yield frameRecord(request.frame)
    if (request.frame === 1) throw new Error('lost the connection')
    yield nodes(request.frame)
  }
  const items = await itemsOf(hook)
  assert.deepEqual(kindsAndFrames(items), ['frame 0', 'nodes 0', 'frame 2', 'nodes 2'])
})

test('a hook that returns something that is not iterable leaves the frame empty', async () => {
  const hook = (() => 42) as unknown as CaptureFrame
  const items = await itemsOf(hook, [{ frame: 1, url: 'a', parent: 0, index: 0 }], 2)
  assert.deepEqual(kindsAndFrames(items), ['frame 0', 'nodes 0'])
})

test('an abort that ends a hook is passed on as ABORTED, not read as an unreadable frame', async () => {
  const controller = new AbortController()
  const hook: CaptureFrame = () => {
    controller.abort()
    throw new Error('stopped')
  }
  await assert.rejects(
    itemsOf(hook, [{ frame: 1, url: 'a', parent: 0, index: 0 }], 2, controller.signal),
    (error) => error instanceof PackmeinError && error.code === 'ABORTED',
  )
})

test('no hook call starts after the signal is aborted', async () => {
  let calls = 0
  const hook: CaptureFrame = () => {
    calls += 1
    throw new Error('should not be called')
  }
  await assert.rejects(
    collect(
      itemsWithHostFrames(saved, walkOf([{ frame: 1, url: 'a', parent: 0, index: 0 }], 2), hook, {
        aborted: true,
      } as never),
    ),
    (error) => error instanceof PackmeinError && error.code === 'ABORTED',
  )
  assert.equal(calls, 0)
})

const refused = (error: unknown) => error instanceof PackmeinError && error.code === 'INVALID_INPUT'

test('a hook may not define a frame of the walk, or write into one', async () => {
  const defines = (frame: number): CaptureFrame =>
    async function* () {
      yield frameRecord(frame)
    }
  await assert.rejects(itemsOf(defines(0)), refused)
  // Frame 2 belongs to the second request, not to the first.
  await assert.rejects(itemsOf(defines(2)), refused)
  const writes: CaptureFrame = async function* (request) {
    yield frameRecord(request.frame)
    yield nodes(0)
  }
  await assert.rejects(itemsOf(writes), refused)
  const early: CaptureFrame = async function* (request) {
    yield nodes(request.frame)
  }
  await assert.rejects(itemsOf(early), refused)
})

test('a frame that a hook only names as a childFrame is reserved for the next request', async () => {
  const seen: number[] = []
  const hook: CaptureFrame = async function* (request) {
    seen.push(request.firstFreeFrame)
    yield frameRecord(request.frame)
    const iframe: NodeOp = {
      op: 'element',
      id: 1,
      parent: 0,
      namespace: 'html',
      name: 'iframe',
      attributes: [],
      childFrame: request.firstFreeFrame,
    }
    yield { kind: 'nodes', frame: request.frame, ops: [iframe] }
  }
  await itemsOf(hook)
  assert.deepEqual(seen, [3, 4])
})

test('a hook that holds more items than a capture may is refused', async () => {
  const hook: CaptureFrame = async function* (request) {
    yield frameRecord(request.frame)
    yield {
      kind: 'nodes',
      frame: request.frame,
      ops: new Array(RECORD_LIMITS.nodes + 1).fill({ op: 'text', id: 1, parent: 0, text: '' }),
    }
  }
  await assert.rejects(itemsOf(hook), refused)
})

test('a hook may not name a frame below the free ids as a child', async () => {
  const hook: CaptureFrame = async function* (request) {
    yield frameRecord(request.frame)
    const iframe: NodeOp = {
      op: 'element',
      id: 1,
      parent: 0,
      namespace: 'html',
      name: 'iframe',
      attributes: [],
      childFrame: 2,
    }
    yield { kind: 'nodes', frame: request.frame, ops: [iframe] }
  }
  await assert.rejects(itemsOf(hook), refused)
})

test('a request is frozen, so a hook cannot change it or the next one', async () => {
  const outcomes: boolean[] = []
  const hook: CaptureFrame = async function* (request) {
    outcomes.push(Object.isFrozen(request))
    assert.throws(() => {
      ;(request as { index: number }).index = 9
    }, TypeError)
    yield* []
  }
  await itemsOf(hook)
  assert.deepEqual(outcomes, [true, true])
})

test('the parent and index of a request come from the walk, never from a hook item', async () => {
  const seen: [number, number][] = []
  const hook: CaptureFrame = async function* (request) {
    seen.push([request.parent, request.index])
    yield { ...frameRecord(request.frame), parent: 7, index: 9 } as unknown as CaptureItem
  }
  await itemsOf(hook)
  assert.deepEqual(seen, [
    [0, 0],
    [0, 1],
  ])
})

test('a refusal names the frame, its parent and its iframe index', async () => {
  const hook: CaptureFrame = async function* () {
    yield frameRecord(3)
  }
  await assert.rejects(
    itemsOf(hook, [{ frame: 4, url: 'a', parent: 2, index: 3 }], 5),
    /frame 4 \(iframe index 3 of frame 2\)/,
  )
})

test('a hook that answers with raw walker records gets its sheets rewritten, and the requests and losses join the walk', async () => {
  const hook: CaptureFrame = async function* (request) {
    yield { ...frameRecord(request.frame), url: 'https://example.test/frame.html' } as CaptureItem
    yield {
      kind: 'stylesheet',
      frame: request.frame,
      scope: 0,
      base: 'https://example.test/css/s.css',
      segments: ['a{background:url(i.png)} b{background:url(blob:x)}'],
    }
  }
  const walked = walkOf([{ frame: 1, url: 'a', parent: 0, index: 0 }], 2)
  const items = await collect(itemsWithHostFrames(saved, walked, hook, undefined))
  const sheet = items.find((item) => item.kind === 'stylesheet')
  assert.ok(sheet?.kind === 'stylesheet')
  assert.equal('base' in sheet, false)
  assert.deepEqual(
    sheet.segments.filter((segment) => typeof segment !== 'string'),
    [{ resource: 'https://example.test/css/i.png', context: 'image' }],
  )
  assert.deepEqual(
    walked.resourceRequests.map((request) => [request.url, request.frame]),
    [['https://example.test/css/i.png', 1]],
  )
  assert.deepEqual(
    walked.losses.map((loss) => loss.code),
    ['reference-dropped'],
  )
})
