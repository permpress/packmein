import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import {
  type CaptureItem,
  type CaptureOptions,
  type NodeOp,
  PackmeinError,
  pack,
  RECORD_LIMITS,
} from '../src/index.ts'
import { build, h } from './helpers.ts'
import {
  collectingSink,
  countingSpool,
  nodesItems,
  pageItems,
  pageOf,
  platformBase64,
  recordingVerifier,
  resourceHeader,
  resourceItems,
  sampleBytes,
  setupFor,
  TOP,
} from './pack-helpers.ts'

const IMAGE_PAGE = pageOf(h('img', { src: { resource: 'a' } }))

function codeOf(error: unknown): string | undefined {
  return error instanceof PackmeinError ? error.code : undefined
}

async function codeOfPack(
  items: Iterable<unknown>,
  overrides: Parameters<typeof setupFor>[1] = {},
): Promise<{ code: string | undefined; message: string; writes: number; releases: number }> {
  const out = collectingSink()
  const { spool, counts } = countingSpool()
  const error = await pack(
    items as Iterable<CaptureItem>,
    setupFor(out.sink, { spool, ...overrides }),
  ).then(
    () => undefined,
    (caught: unknown) => caught,
  )
  return {
    code: codeOf(error),
    message: String((error as Error)?.message),
    writes: out.writes.length,
    releases: counts.releases,
  }
}

async function assertInvalid(
  items: Iterable<unknown>,
  pattern: RegExp,
  overrides = {},
): Promise<void> {
  const result = await codeOfPack(items, overrides)
  assert.equal(result.code, 'INVALID_INPUT', result.message)
  assert.match(result.message, pattern)
  assert.equal(result.writes, 0)
  assert.equal(result.releases, 1)
}

const chunk = (index: number, last: boolean, length = 3, handle = 'a'): CaptureItem => ({
  kind: 'chunk',
  handle,
  index,
  data: new Uint8Array(length),
  last,
})

test('a chunk of 262,145 bytes is refused', async () => {
  const items = [
    ...pageItems(IMAGE_PAGE),
    resourceHeader('a'),
    chunk(0, true, RECORD_LIMITS.chunkBytes + 1),
  ]
  await assertInvalid(items, /chunk 0 of resource "a" holds 262145 bytes/)
})

test('a gap, a chunk after last, a chunk without its header, and a stream that ends inside a resource are refused', async () => {
  const page = pageItems(IMAGE_PAGE)
  await assertInvalid([...page, resourceHeader('a'), chunk(1, true)], /expected 0/)
  await assertInvalid(
    [...page, resourceHeader('a'), chunk(0, true), chunk(1, true)],
    /follows its last chunk/,
  )
  await assertInvalid([...page, chunk(0, true)], /before the record of resource "a"/)
  await assertInvalid([...page, resourceHeader('a'), chunk(0, false)], /ends inside resource "a"/)
  await assertInvalid([...page, resourceHeader('a')], /ends inside resource "a"/)
  await assertInvalid(
    [...page, { ...resourceHeader('a'), status: 'failed' }, chunk(0, true)],
    /not loaded and has no chunks/,
  )
})

test('frame records out of order are refused', async () => {
  const page = pageItems(IMAGE_PAGE)
  await assertInvalid([TOP, TOP], /two frame records/)
  await assertInvalid([{ kind: 'nodes', frame: 4, ops: [] }], /frame 4, which has no frame record/)
  await assertInvalid([{ ...TOP, frame: 1 }], /no frame record for the top frame/)
  await assertInvalid([...page, resourceHeader('a'), resourceHeader('a')], /two records/)
  await assertInvalid(
    [...page, { kind: 'state', frame: 9, node: 1, state: { type: 'open', open: true } }],
    /frame 9/,
  )
})

test('a header of 10 bytes with chunks of 9 marks the resource failed, drops the attribute and makes the report partial', async () => {
  const out = collectingSink()
  const { spool, counts } = countingSpool()
  const items = [...pageItems(IMAGE_PAGE), ...resourceItems('a', sampleBytes(9), 9, { bytes: 10 })]
  const report = await pack(items, setupFor(out.sink, { spool }))
  assert.equal(report.status, 'partial')
  assert.deepEqual(
    report.resources.map((resource) => resource.outcome),
    ['failed'],
  )
  assert.deepEqual(
    report.losses.map((loss) => loss.code),
    ['resource-unreadable'],
  )
  assert.doesNotMatch(new TextDecoder().decode(Buffer.concat(out.writes)), /<img[^>]*src/)
  assert.deepEqual(counts.discards, ['a'])
})

test('limits.resourceBytes makes a larger resource oversized, with no bytes in the output', async () => {
  const out = collectingSink()
  const recorder = recordingVerifier()
  const { spool, counts } = countingSpool()
  const items = [...pageItems(IMAGE_PAGE), ...resourceItems('a', sampleBytes(200), 70)]
  const report = await pack(
    items,
    setupFor(out.sink, {
      spool,
      verify: recorder.verify,
      options: { limits: { resourceBytes: 100 } },
    }),
  )
  assert.deepEqual(
    report.resources.map((resource) => resource.outcome),
    ['oversized'],
  )
  assert.equal(report.status, 'partial')
  assert.deepEqual(counts.discards, ['a'])
  assert.doesNotMatch(recorder.texts[0] ?? '', /pm[0-9a-f]{32}/)
  assert.equal(counts.writes, 1)
})

test('limits.totalBytes does not count a loaded resource that no attribute uses', async () => {
  const page = pageOf(h('img', { src: { resource: 'a' } }), h('img', { src: { resource: 'b' } }))
  const items = [
    ...pageItems(page),
    ...resourceItems('a', sampleBytes(60)),
    ...resourceItems('unused', sampleBytes(30)),
    ...resourceItems('b', sampleBytes(30)),
  ]
  const { spool, counts } = countingSpool()
  const report = await pack(
    items,
    setupFor(collectingSink().sink, { spool, options: { limits: { totalBytes: 100 } } }),
  )
  assert.deepEqual(
    report.resources.map((resource) => [resource.url.slice(-1), resource.outcome]),
    [
      ['a', 'embedded'],
      ['b', 'embedded'],
    ],
  )
  assert.equal(report.status, 'complete')
  assert.deepEqual(counts.discards, ['unused'])
})

test('limits.totalBytes refuses a file whose embeds add up to more, though each resource is within resourceBytes', async () => {
  const page = pageOf(h('img', { src: { resource: 'a' } }), h('img', { src: { resource: 'b' } }))
  const items = [
    ...pageItems(page),
    ...resourceItems('a', sampleBytes(60)),
    ...resourceItems('b', sampleBytes(60)),
  ]
  const error = await codeOfPack(items, { options: { limits: { totalBytes: 100 } } })
  assert.equal(error.code, 'INVALID_INPUT')
  assert.match(error.message, /120 bytes, over limits.totalBytes \(100\)/)
})

test('limits.nodes of 3 refuses a fourth element or text operation', async () => {
  const items = pageItems(pageOf('a'))
  assert.equal(build(pageOf('a')).length, 4)
  await assertInvalid(items, /more than 3 element and text operations/, {
    options: { limits: { nodes: 3 } },
  })
  const ok = await codeOfPack(items, { options: { limits: { nodes: 4 } } })
  assert.equal(ok.code, undefined)
})

test('the default node limit counts operations across records and frames', async () => {
  const shell = build(pageOf())
  const filler: NodeOp[] = Array.from({ length: RECORD_LIMITS.nodes }, (_, index) => ({
    op: 'text',
    id: 10 + index,
    parent: 3,
    text: 'x',
  }))
  const ops = [...shell, ...filler]
  await assertInvalid([TOP, ...nodesItems(ops)], /operations/)
})

test('a stylesheet of 3 segments of 600,000 units is refused', async () => {
  const segment = 'a'.repeat(600_000)
  const sheet = { kind: 'stylesheet', frame: 0, scope: 0, segments: [segment, segment, segment] }
  await assertInvalid([...pageItems(pageOf('x')), sheet], /stylesheet would hold more than 1048576/)
})

test('records that are not written are counted and left out, and styles are reported as dropped', async () => {
  const sheet: CaptureItem = {
    kind: 'stylesheet',
    frame: 0,
    scope: 0,
    segments: ['p{}', { resource: 'f', context: 'font' }],
  }
  const state: CaptureItem = {
    kind: 'state',
    frame: 0,
    node: 1,
    state: { type: 'value', value: 'typed' },
  }
  const items = [
    ...pageItems(pageOf(h('style', {}, 'p{}'))),
    sheet,
    state,
    ...resourceItems('f', sampleBytes(3)),
  ]
  const report = await pack(items, setupFor(collectingSink().sink))
  assert.deepEqual(report.resources, [])
  assert.ok(report.losses.some((loss) => loss.code === 'style-dropped'))
})

test('a malformed item is INVALID_INPUT: wrong types, throwing getters, Proxies and unknown kinds', async () => {
  const page = pageItems(pageOf('x'))
  const boom = (): never => {
    throw new Error('boom')
  }
  const hostile: unknown[] = [
    null,
    'text',
    { kind: 'other' },
    { kind: 'frame', frame: 'zero', url: 'u', compatMode: 'standards' },
    { kind: 'frame', frame: 0, url: 5, compatMode: 'standards' },
    { kind: 'frame', frame: 0, url: 'u', compatMode: 'weird' },
    {
      get kind(): string {
        return boom()
      },
    },
    {
      kind: 'frame',
      get frame(): number {
        return boom()
      },
      url: 'u',
      compatMode: 'standards',
    },
    { kind: 'resource', handle: 7, url: 'u', status: 'loaded' },
    { kind: 'resource', handle: 'a', url: 'u', status: 'weird' },
    { kind: 'resource', handle: 'a', url: 'u', status: 'loaded', bytes: -1 },
    { kind: 'chunk', handle: 'a', index: 0, data: [1, 2], last: true },
    { kind: 'chunk', handle: 'a', index: 0, data: new Proxy(new Uint8Array(2), {}), last: true },
    { kind: 'chunk', handle: 'a', index: 0.5, data: new Uint8Array(1), last: true },
    { kind: 'nodes', frame: 0, ops: 'none' },
    {
      kind: 'nodes',
      frame: 0,
      ops: [{ op: 'element', id: 1, parent: 0, namespace: 'html', name: 42, attributes: [] }],
    },
    {
      kind: 'nodes',
      frame: 0,
      ops: [
        {
          op: 'text',
          id: 1,
          parent: 0,
          get text(): string {
            return boom()
          },
        },
      ],
    },
    { kind: 'nodes', frame: 0, ops: new Proxy([], { get: boom }) },
    { kind: 'nodes', frame: 0, ops: new Array(RECORD_LIMITS.opsPerBatch + 1) },
    { kind: 'stylesheet', frame: 0, scope: 0, segments: [5] },
    { kind: 'stylesheet', frame: 0, scope: 0, base: 5, segments: [] },
    { kind: 'stylesheet', frame: 0, scope: 0, base: { toString: boom }, segments: [] },
    { kind: 'state', frame: 0, node: 1, state: { type: 'surprise' } },
  ]
  for (const [position, item] of hostile.entries()) {
    const result = await codeOfPack([...page, item])
    assert.equal(result.code, 'INVALID_INPUT', `item ${position}`)
    assert.equal(result.writes, 0)
    assert.equal(result.releases, 1)
  }
})

test('a chunk is copied when it arrives, so a producer that reuses its buffer changes nothing', async () => {
  const buffer = new Uint8Array(3)
  const signature = sampleBytes(8)
  const out = collectingSink()
  const items: CaptureItem[] = [
    ...pageItems(IMAGE_PAGE),
    resourceHeader('a'),
    { kind: 'chunk', handle: 'a', index: 0, data: signature, last: false },
    { kind: 'chunk', handle: 'a', index: 1, data: buffer, last: false },
  ]
  buffer.fill(1)
  items.push({ kind: 'chunk', handle: 'a', index: 2, data: buffer, last: true })
  async function* reusing(): AsyncIterable<CaptureItem> {
    for (const item of items) {
      yield item
      if (item.kind === 'chunk' && item.data === buffer) buffer.fill(9)
    }
  }
  await pack(reusing(), setupFor(out.sink))
  const expected = platformBase64(Uint8Array.of(...signature, 1, 1, 1, 9, 9, 9))
  assert.ok(new TextDecoder().decode(Buffer.concat(out.writes)).includes(`base64,${expected}`))
})

test('hostile options are INVALID_INPUT: a throwing getter, a bad limit and a signal that throws', async () => {
  const items = pageItems(pageOf('x'))
  const throwing = {
    get limits(): never {
      throw new Error('boom')
    },
  } as CaptureOptions
  const signal = {
    get aborted(): boolean {
      throw new Error('boom')
    },
    addEventListener() {},
    removeEventListener() {},
  }
  const bad: CaptureOptions[] = [
    throwing,
    { limits: { nodes: -1 } },
    { limits: { resourceBytes: 1.5 } },
    { limits: { totalBytes: Number.POSITIVE_INFINITY } },
    { limits: 'many' } as unknown as CaptureOptions,
    { signal },
  ]
  for (const options of bad) {
    const result = await codeOfPack(items, { options })
    assert.equal(result.code, 'INVALID_INPUT')
    assert.equal(result.writes, 0)
    assert.equal(result.releases, 1)
  }
})

test('a stream that throws ends the run with its error and releases the spool', async () => {
  const failure = new Error('route failed')
  async function* items(): AsyncIterable<CaptureItem> {
    yield* pageItems(pageOf('x'))
    throw failure
  }
  const { spool, counts } = countingSpool()
  await assert.rejects(
    pack(items(), setupFor(collectingSink().sink, { spool })),
    (error) => error === failure,
  )
  assert.equal(counts.releases, 1)
})

test('a chunk whose constructor names another buffer is copied before it is hashed, so changing that buffer later changes nothing', async () => {
  const shared = new Uint8Array(40)
  const hostile = sampleBytes(40)
  Object.defineProperty(hostile, 'constructor', {
    value: {
      [Symbol.species]: function build() {
        return shared
      },
    },
  })
  async function* items(): AsyncIterable<CaptureItem> {
    yield* pageItems(IMAGE_PAGE)
    yield resourceHeader('a')
    yield { kind: 'chunk', handle: 'a', index: 0, data: hostile, last: true }
    // The producer rewrites its buffer while the run goes on.
    shared.fill(0x3c)
  }
  const out = collectingSink()
  const report = await pack(items(), setupFor(out.sink))
  const written = new TextDecoder().decode(Buffer.concat(out.writes))
  assert.ok(written.includes(platformBase64(sampleBytes(40))))
  assert.equal(
    report.resources[0]?.sha256,
    createHash('sha256').update(sampleBytes(40)).digest('hex'),
  )
})
