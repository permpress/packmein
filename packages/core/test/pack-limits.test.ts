import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type CaptureItem,
  DEFAULT_RESOURCE_BYTES,
  DEFAULT_TOTAL_BYTES,
  type NodeOp,
  PackmeinError,
  pack,
  RECORD_LIMITS,
  type Sink,
  type Spool,
  type Verifier,
} from '../src/index.ts'
import { build, h, iframeOf } from './helpers.ts'
import {
  collectingSink,
  countingSpool,
  nodesItems,
  pageItems,
  pageOf,
  resourceItems,
  sampleBytes,
  setupFor,
  TOP,
  zeroedImageBytes,
} from './pack-helpers.ts'

function codeOf(error: unknown): string | undefined {
  return error instanceof PackmeinError ? error.code : undefined
}

async function rejectionOf(
  items: Iterable<unknown> | AsyncIterable<unknown>,
  overrides: Parameters<typeof setupFor>[1] = {},
): Promise<{ code: string | undefined; message: string }> {
  const error = await pack(
    items as Iterable<CaptureItem>,
    setupFor(collectingSink().sink, overrides),
  ).then(
    () => undefined,
    (caught: unknown) => caught,
  )
  assert.ok(error, 'expected a rejection')
  return { code: codeOf(error), message: String((error as Error).message) }
}

/** A list that claims 10^12 entries, each a valid item, so that a loop that trusts the length never ends. */
function endlessList(entry: unknown): unknown[] {
  return new Proxy([], {
    get: (_target, key) => (key === 'length' ? 1e12 : typeof key === 'string' ? entry : undefined),
  })
}

test('a Proxy list of attributes or stylesheet segments that claims 10^12 entries is refused at once', async () => {
  const page = pageItems(pageOf('x'))
  const element = { op: 'element', id: 9, parent: 3, namespace: 'html', name: 'b' }
  const huge: unknown[] = [
    {
      kind: 'nodes',
      frame: 0,
      ops: [{ ...element, attributes: endlessList({ name: 'a', value: '' }) }],
    },
    {
      kind: 'stylesheet',
      frame: 0,
      scope: 0,
      segments: endlessList({ resource: 'r', context: 'image' }),
    },
  ]
  for (const item of huge) {
    const started = Date.now()
    const result = await rejectionOf([...page, item])
    assert.equal(result.code, 'INVALID_INPUT')
    assert.ok(Date.now() - started < 2_000)
  }
})

test('page text that is never written still counts: 130 text nodes of 1 MiB are refused before they pile up', async () => {
  const text = 'x'.repeat(RECORD_LIMITS.textLength)
  const shell = build(pageOf())
  async function* items(): AsyncIterable<CaptureItem> {
    yield TOP
    yield { kind: 'nodes', frame: 0, ops: shell }
    for (let index = 0; index < 130; index += 1) {
      const op: NodeOp = { op: 'text', id: 10 + index, parent: 3, text }
      yield { kind: 'nodes', frame: 0, ops: [op] }
    }
  }
  const result = await rejectionOf(items())
  assert.equal(result.code, 'INVALID_INPUT')
  assert.match(result.message, /code units of text/)
})

test('a canvas image or form value over the attribute limit is refused', async () => {
  const page = pageItems(pageOf('x'))
  const long = 'x'.repeat(RECORD_LIMITS.attributeLength + 1)
  for (const state of [
    { type: 'canvas', image: long },
    { type: 'value', value: long },
  ]) {
    const result = await rejectionOf([...page, { kind: 'state', frame: 0, node: 1, state }])
    assert.equal(result.code, 'INVALID_INPUT')
  }
})

/** A top frame whose body holds `textNodes` text nodes, in records of the usual size. */
function crowdedPage(textNodes: number): CaptureItem[] {
  const filler: NodeOp[] = Array.from({ length: textNodes }, (_, index) => ({
    op: 'text',
    id: 10 + index,
    parent: 3,
    text: 'x',
  }))
  const records: CaptureItem[] = [TOP, { kind: 'nodes', frame: 0, ops: build(pageOf()) }]
  for (let start = 0; start < filler.length; start += RECORD_LIMITS.opsPerBatch) {
    records.push({
      kind: 'nodes',
      frame: 0,
      ops: filler.slice(start, start + RECORD_LIMITS.opsPerBatch),
    })
  }
  return records
}

test('unwritten records count against the same budget as nodes, before any bytes are spooled', async () => {
  const records = crowdedPage(RECORD_LIMITS.nodes - 5)
  for (let index = 0; index < 6; index += 1) {
    records.push({ kind: 'stylesheet', frame: 0, scope: 0, segments: [] })
  }
  const { spool, counts } = countingSpool()
  const result = await rejectionOf(records, { spool })
  assert.equal(result.code, 'INVALID_INPUT')
  assert.match(result.message, /operations and unwritten records/)
  assert.equal(counts.writes, 0)
})

test('limits.nodes cannot raise the limit and limits.frameDepth cannot pass the maximum', async () => {
  const raised = await rejectionOf(crowdedPage(RECORD_LIMITS.nodes), {
    options: { limits: { nodes: 10_000_000 } },
  })
  assert.equal(raised.code, 'INVALID_INPUT')
  const deep = await rejectionOf(pageItems(pageOf('x')), {
    options: { limits: { frameDepth: 999 } },
  })
  assert.match(deep.message, /frameDepth/)
})

function abortableSignal() {
  const listeners: (() => void)[] = []
  const signal = {
    aborted: false,
    addEventListener(_type: 'abort', listener: () => void) {
      listeners.push(listener)
    },
    removeEventListener(_type: 'abort', listener: () => void) {
      listeners.splice(listeners.indexOf(listener), 1)
    },
  }
  return {
    signal,
    listeners,
    abort() {
      signal.aborted = true
      for (const listener of [...listeners]) listener()
    },
  }
}

test('an abort ends a stream that never yields, a verifier that never answers, and a spool that yields only empty chunks', async () => {
  const never = new Promise<never>(() => {})

  const first = abortableSignal()
  const stuckStream: AsyncIterable<CaptureItem> = {
    [Symbol.asyncIterator]: () => ({ next: () => never }),
  }
  const pending = pack(
    stuckStream,
    setupFor(collectingSink().sink, { options: { signal: first.signal } }),
  )
  first.abort()
  await assert.rejects(pending, (error) => codeOf(error) === 'ABORTED')
  assert.equal(first.listeners.length, 0)

  const second = abortableSignal()
  const stuckVerifier: Verifier = () => never
  const verifying = pack(
    pageItems(pageOf('x')),
    setupFor(collectingSink().sink, { verify: stuckVerifier, options: { signal: second.signal } }),
  )
  setTimeout(() => second.abort(), 5)
  await assert.rejects(verifying, (error) => codeOf(error) === 'ABORTED')

  const third = abortableSignal()
  const { spool } = countingSpool()
  let reads = 0
  const emptyForever: Spool = {
    ...spool,
    async *read() {
      for (;;) {
        reads += 1
        if (reads === 50) third.abort()
        yield new Uint8Array(0)
      }
    },
  }
  const items = [
    ...pageItems(pageOf(h('img', { src: { resource: 'a' } }))),
    ...resourceItems('a', sampleBytes(10)),
  ]
  await assert.rejects(
    pack(
      items,
      setupFor(collectingSink().sink, { spool: emptyForever, options: { signal: third.signal } }),
    ),
    (error) => codeOf(error) === 'ABORTED',
  )
  assert.ok(reads < 100)
})

test('a verifier that throws a value with no string form still fails with UNSAFE_OUTPUT', async () => {
  const verify: Verifier = async () => {
    throw Object.create(null)
  }
  const result = await rejectionOf(pageItems(pageOf('x')), { verify })
  assert.equal(result.code, 'UNSAFE_OUTPUT')
})

test('a sink is never called when the stream ends inside a resource or before the top frame', async () => {
  let called = false
  const sink: Sink = {
    async write() {
      called = true
    },
  }
  const cut = [
    ...pageItems(pageOf(h('img', { src: { resource: 'a' } }))),
    ...resourceItems('a', sampleBytes(9), 4).slice(0, 2),
  ]
  await assert.rejects(pack(cut, setupFor(sink)), (error) => codeOf(error) === 'INVALID_INPUT')
  await assert.rejects(pack([], setupFor(sink)), (error) => codeOf(error) === 'INVALID_INPUT')
  assert.equal(called, false)
})

test('a signal that aborts while the verifier is called does not leave an unhandled rejection', async () => {
  const gate = abortableSignal()
  const verify: Verifier = () => {
    gate.abort()
    return Promise.reject(new Error('late'))
  }
  await assert.rejects(
    pack(
      pageItems(pageOf('x')),
      setupFor(collectingSink().sink, { verify, options: { signal: gate.signal } }),
    ),
    (error) => codeOf(error) === 'ABORTED',
  )
  await new Promise((resolve) => setTimeout(resolve, 20))
})

test('an abort ends a sink write that never settles', async () => {
  const gate = abortableSignal()
  const sink: Sink = { write: () => new Promise(() => {}) }
  const pending = pack(pageItems(pageOf('x')), setupFor(sink, { options: { signal: gate.signal } }))
  setTimeout(() => gate.abort(), 5)
  await assert.rejects(pending, (error) => codeOf(error) === 'ABORTED')
})

test('limits.totalBytes bounds what is written, so many uses of one resource are refused', async () => {
  const page = pageOf(...Array.from({ length: 5 }, () => h('img', { src: { resource: 'a' } })))
  const items = [...pageItems(page), ...resourceItems('a', sampleBytes(100))]
  const result = await rejectionOf(items, { options: { limits: { totalBytes: 400 } } })
  assert.equal(result.code, 'INVALID_INPUT')
  assert.match(result.message, /500 bytes, over limits.totalBytes/)
  const fits = await codeOfFits(items)
  assert.equal(fits, undefined)
})

async function codeOfFits(items: CaptureItem[]): Promise<string | undefined> {
  const error = await pack(
    items,
    setupFor(collectingSink().sink, { options: { limits: { totalBytes: 500 } } }),
  ).then(
    () => undefined,
    (caught: unknown) => caught,
  )
  return codeOf(error)
}

test('empty chunks count against the ceiling, so a flood of them ends the run', async () => {
  async function* items(): AsyncIterable<CaptureItem> {
    yield* pageItems(pageOf(h('img', { src: { resource: 'a' } })))
    yield {
      kind: 'resource',
      handle: 'a',
      url: 'https://example.test/a',
      status: 'loaded',
      mediaType: 'image/png',
    }
    for (let index = 0; ; index += 1) {
      yield { kind: 'chunk', handle: 'a', index, data: new Uint8Array(0), last: false }
    }
  }
  const result = await rejectionOf(items())
  assert.equal(result.code, 'INVALID_INPUT')
  assert.match(result.message, /frames, resources and chunks/)
})

test('a resource handle counts toward the held text and has a length limit', async () => {
  const handle = 'h'.repeat(RECORD_LIMITS.attributeLength + 1)
  const result = await rejectionOf([
    ...pageItems(pageOf('x')),
    { kind: 'resource', handle, url: 'u', status: 'failed' },
  ])
  assert.equal(result.code, 'INVALID_INPUT')
})

test('a stream that is not iterable, or whose steps are not objects, is INVALID_INPUT', async () => {
  const stepless = { [Symbol.iterator]: () => ({ next: () => null }) }
  for (const items of [null, 5, stepless]) {
    const result = await rejectionOf(items as unknown as Iterable<unknown>)
    assert.equal(result.code, 'INVALID_INPUT')
  }
})

const IMAGE_PAGE = pageOf(h('img', { src: { resource: 'a' } }))

/** A resource of `bytes` zero bytes, with a spool that keeps only its length so that a large one costs no memory. */
function sizedResource(bytes: number): { items: () => AsyncIterable<CaptureItem>; spool: Spool } {
  const full = Math.floor(bytes / RECORD_LIMITS.chunkBytes)
  const chunkLengths: number[] = Array.from({ length: full }, () => RECORD_LIMITS.chunkBytes)
  if (bytes % RECORD_LIMITS.chunkBytes > 0) chunkLengths.push(bytes % RECORD_LIMITS.chunkBytes)
  async function* items(): AsyncIterable<CaptureItem> {
    yield* pageItems(IMAGE_PAGE)
    yield {
      kind: 'resource',
      handle: 'a',
      url: 'https://example.test/a',
      status: 'loaded',
      mediaType: 'image/png',
    }
    for (const [index, length] of chunkLengths.entries()) {
      yield {
        kind: 'chunk',
        handle: 'a',
        index,
        data: zeroedImageBytes(length),
        last: index === chunkLengths.length - 1,
      }
    }
  }
  const spool: Spool = {
    async write() {},
    async *read() {
      for (const length of chunkLengths) yield zeroedImageBytes(length)
    },
    async discard() {},
    async release() {},
  }
  return { items, spool }
}

/** A sink that keeps nothing, so a test of a large file does not hold it in memory. */
function discardingSink(): Sink {
  return { async write() {} }
}

test('the defaults are 25 MiB for a resource and 200 MiB in all', () => {
  assert.equal(DEFAULT_RESOURCE_BYTES, 25 * 1_048_576)
  assert.equal(DEFAULT_TOTAL_BYTES, 200 * 1_048_576)
})

test('a resource over the default limit is oversized when the options set no limits', async () => {
  const { items, spool } = sizedResource(DEFAULT_RESOURCE_BYTES + 1)
  const report = await pack(items(), setupFor(collectingSink().sink, { spool }))
  assert.deepEqual(
    report.resources.map((resource) => resource.outcome),
    ['oversized'],
  )
  assert.equal(report.status, 'partial')
})

test('a resource of exactly the default limit is embedded', async () => {
  const { items, spool } = sizedResource(DEFAULT_RESOURCE_BYTES)
  const report = await pack(items(), setupFor(collectingSink().sink, { spool }))
  assert.deepEqual(
    report.resources.map((resource) => resource.outcome),
    ['embedded'],
  )
})

test('a caller can raise limits.resourceBytes above the default', async () => {
  const { items, spool } = sizedResource(DEFAULT_RESOURCE_BYTES + 1)
  const report = await pack(
    items(),
    setupFor(collectingSink().sink, {
      spool,
      options: { limits: { resourceBytes: DEFAULT_RESOURCE_BYTES + 1 } },
    }),
  )
  assert.deepEqual(
    report.resources.map((resource) => resource.outcome),
    ['embedded'],
  )
})

test('a caller who sets only limits.resourceBytes still gets the default for totalBytes', {
  timeout: 30_000,
}, async () => {
  const { items, spool } = sizedResource(DEFAULT_TOTAL_BYTES + 1)
  const limits = { resourceBytes: DEFAULT_TOTAL_BYTES + 1 }
  const result = await rejectionOf(items(), { spool, options: { limits } })
  assert.equal(result.code, 'INVALID_INPUT')
  assert.ok(result.message.includes(`over limits.totalBytes (${DEFAULT_TOTAL_BYTES})`))
})

test('a caller can raise limits.totalBytes above the default', { timeout: 30_000 }, async () => {
  const { items, spool } = sizedResource(DEFAULT_TOTAL_BYTES + 1)
  const limits = { resourceBytes: DEFAULT_TOTAL_BYTES + 1, totalBytes: DEFAULT_TOTAL_BYTES + 1 }
  const report = await pack(items(), setupFor(discardingSink(), { spool, options: { limits } }))
  assert.equal(report.status, 'complete')
})

test('a caller who sets only limits.totalBytes still gets the default for resourceBytes', async () => {
  const { items, spool } = sizedResource(DEFAULT_RESOURCE_BYTES + 1)
  const limits = { totalBytes: DEFAULT_TOTAL_BYTES * 2 }
  const report = await pack(
    items(),
    setupFor(collectingSink().sink, { spool, options: { limits } }),
  )
  assert.deepEqual(
    report.resources.map((resource) => resource.outcome),
    ['oversized'],
  )
})

function frameItems(top: ReturnType<typeof pageOf>, child: ReturnType<typeof pageOf>) {
  return [TOP, { ...TOP, frame: 1 }, ...nodesItems(build(top), 0), ...nodesItems(build(child), 1)]
}

test('limits.totalBytes counts a resource used in a frame and again in the top document', async () => {
  const image = h('img', { src: { resource: 'a' } })
  const items = [
    ...frameItems(pageOf(iframeOf(1), image), pageOf(image)),
    ...resourceItems('a', sampleBytes(100)),
  ]
  const tooSmall = await rejectionOf(items, { options: { limits: { totalBytes: 199 } } })
  assert.match(tooSmall.message, /200 bytes, over limits.totalBytes \(199\)/)
  const report = await pack(
    items,
    setupFor(collectingSink().sink, { options: { limits: { totalBytes: 200 } } }),
  )
  assert.equal(report.status, 'complete')
})

test('limits.totalBytes does not count a resource that failed or is oversized, though a page uses it', async () => {
  const page = pageOf(
    h('img', { src: { resource: 'a' } }),
    h('img', { src: { resource: 'b' } }),
    h('img', { src: { resource: 'c' } }),
  )
  const items = [
    ...pageItems(page),
    ...resourceItems('a', sampleBytes(9), 9, { bytes: 10 }),
    ...resourceItems('b', sampleBytes(500)),
    ...resourceItems('c', sampleBytes(20)),
  ]
  const limits = { resourceBytes: 100, totalBytes: 20 }
  const report = await pack(items, setupFor(collectingSink().sink, { options: { limits } }))
  assert.deepEqual(
    report.resources.map((resource) => resource.outcome),
    ['failed', 'oversized', 'embedded'],
  )
})
