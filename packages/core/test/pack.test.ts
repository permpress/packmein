import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import {
  type CaptureItem,
  LOSS_CODES,
  LOSS_DROPS_CONTENT,
  PackmeinError,
  pack,
  RECORD_LIMITS,
  type Sink,
  type Verifier,
} from '../src/index.ts'
import { build, h, iframeOf, type Piece } from './helpers.ts'
import {
  collectingSink,
  countingSpool,
  nodesItems,
  pageItems,
  pageOf,
  platformBase64,
  recordingVerifier,
  resourceItems,
  sampleBytes,
  setupFor,
  TOKEN_PATTERN,
  zeroedImageBytes,
} from './pack-helpers.ts'

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

function isUnsafe(error: unknown): boolean {
  return error instanceof PackmeinError && error.code === 'UNSAFE_OUTPUT'
}

const IMAGE_PAGE = pageOf(h('img', { src: { resource: 'a' } }))

test('a text page is written as exactly the skeleton the verifier saw, and the report is complete', async () => {
  const recorder = recordingVerifier()
  const out = collectingSink()
  const report = await pack(
    pageItems(pageOf(h('p', {}, 'Hello & goodbye'))),
    setupFor(out.sink, {
      verify: recorder.verify,
      url: 'https://example.test/',
      finalUrl: 'https://example.test/x',
    }),
  )
  assert.equal(recorder.calls(), 1)
  assert.equal(text(out.bytes()), recorder.texts[0])
  assert.match(text(out.bytes()), /<p>Hello &amp; goodbye<\/p>/)
  assert.deepEqual(report, {
    status: 'complete',
    route: 'test',
    stopReason: 'finished',
    url: 'https://example.test/',
    finalUrl: 'https://example.test/x',
    capturedAt: '2026-12-05T00:00:00.000Z',
    version: '0.0.0-test',
    resources: [],
    losses: [],
  })
})

test('an image of 700,000 bytes in 3 chunks is written as the base64 of its bytes', async () => {
  const bytes = sampleBytes(700_000)
  const recorder = recordingVerifier()
  const out = collectingSink()
  const items = [
    ...pageItems(IMAGE_PAGE),
    ...resourceItems('a', bytes, RECORD_LIMITS.chunkBytes, {
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      via: 'fetch',
    }),
  ]
  const report = await pack(items, setupFor(out.sink, { verify: recorder.verify }))

  const skeleton = recorder.texts[0] ?? ''
  assert.equal(skeleton.match(TOKEN_PATTERN)?.length, 1)
  assert.equal(text(out.bytes()), skeleton.replace(TOKEN_PATTERN, platformBase64(bytes)))
  assert.deepEqual(report.resources, [
    {
      url: 'https://example.test/a',
      outcome: 'embedded',
      bytes: 700_000,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      via: 'fetch',
    },
  ])
  assert.equal(report.status, 'complete')
})

test('the same bytes cut at any chunk size give the same output', async () => {
  const bytes = sampleBytes(1_000)
  const results = new Set<string>()
  for (const size of [1, 2, 3, 4, 5, 262_144]) {
    const out = collectingSink()
    const prefixed = (n: number) => '0'.repeat(32 - String(n).length) + n
    await pack(
      [...pageItems(IMAGE_PAGE), ...resourceItems('a', bytes, size)],
      setupFor(out.sink, { randomHex: () => prefixed(1) }),
    )
    results.add(text(out.bytes()))
  }
  assert.equal(results.size, 1)
  assert.ok([...results][0]?.includes(platformBase64(bytes)))
})

test('a verifier that refuses stops the run before the sink is touched, and the spool is released once', async () => {
  const out = collectingSink()
  const { spool, counts } = countingSpool()
  const verify: Verifier = async () => ({
    ok: false,
    reason: 'violation',
    path: 'html > body',
    detail: 'a script',
  })
  await assert.rejects(
    pack(pageItems(pageOf('x')), setupFor(out.sink, { verify, spool })),
    (error) =>
      isUnsafe(error) && /violation at html > body: a script/.test((error as Error).message),
  )
  assert.equal(out.writes.length, 0)
  assert.equal(counts.releases, 1)
})

test('a verifier that throws, or answers with something other than ok: true, fails closed', async () => {
  const cause = new Error('driver gone')
  const answers: Verifier[] = [
    async () => {
      throw cause
    },
    (async () => ({ ok: 'yes' })) as unknown as Verifier,
    (async () => undefined) as unknown as Verifier,
    (async () => ({
      get ok(): boolean {
        throw cause
      },
    })) as unknown as Verifier,
  ]
  for (const verify of answers) {
    const out = collectingSink()
    await assert.rejects(pack(pageItems(pageOf('x')), setupFor(out.sink, { verify })), isUnsafe)
    assert.equal(out.writes.length, 0)
  }
  const out = collectingSink()
  const error = await pack(
    pageItems(pageOf('x')),
    setupFor(out.sink, { verify: answers[0] as Verifier }),
  ).catch((e) => e)
  assert.equal((error as Error).cause, cause)
})

test('a page string with the prefix makes a new prefix, and a long base64-looking run stays a string', async () => {
  const draws = ['a'.repeat(32), 'b'.repeat(32)]
  const run = `${'A'.repeat(300)}/onclick=x()`
  const recorder = recordingVerifier()
  const out = collectingSink()
  await pack(
    [...pageItems(pageOf(`pm${'a'.repeat(32)}`, h('p', { title: `;base64,${run}` }, run))), ...[]],
    setupFor(out.sink, { verify: recorder.verify, randomHex: () => draws.shift() ?? '' }),
  )
  assert.equal(draws.length, 0)
  const written = text(out.bytes())
  assert.ok(written.includes(`pm${'a'.repeat(32)}`))
  assert.ok(written.includes(`title=";base64,${run}"`))
  assert.ok(written.includes(`>${run}</p>`))
})

test('text that a dropped element splits into the prefix fails closed under a fixed prefix, and passes under a nonce', async () => {
  const prefix = `pm${'0'.repeat(32)}`
  const page = pageOf(prefix.slice(0, 10), h('script', {}), prefix.slice(10))
  const out = collectingSink()
  await assert.rejects(
    pack(pageItems(page), setupFor(out.sink, { randomHex: () => '0'.repeat(32) })),
    isUnsafe,
  )
  assert.equal(out.writes.length, 0)

  const released = collectingSink()
  await pack(pageItems(page), setupFor(released.sink))
  assert.ok(text(released.bytes()).includes(prefix))
})

test('an abort before the verifier, and one during the write, end the run with ABORTED and release the spool', async () => {
  const bytes = sampleBytes(600_000)
  const items = [...pageItems(IMAGE_PAGE), ...resourceItems('a', bytes)]
  const isAborted = (error: unknown) => error instanceof PackmeinError && error.code === 'ABORTED'

  const state = { aborted: false }
  const signal = {
    get aborted() {
      return state.aborted
    },
    addEventListener() {},
    removeEventListener() {},
  }
  const beforeVerify = countingSpool()
  const out = collectingSink()
  const abortingVerifier: Verifier = async () => {
    state.aborted = true
    return { ok: true }
  }
  await assert.rejects(
    pack(
      items,
      setupFor(out.sink, {
        verify: abortingVerifier,
        spool: beforeVerify.spool,
        options: { signal },
      }),
    ),
    isAborted,
  )
  assert.equal(out.writes.length, 0)
  assert.equal(beforeVerify.counts.releases, 1)

  state.aborted = false
  const duringWrite = countingSpool()
  let writes = 0
  const sink: Sink = {
    async write() {
      writes += 1
      if (writes === 2) state.aborted = true
    },
  }
  await assert.rejects(
    pack(items, setupFor(sink, { spool: duringWrite.spool, options: { signal } })),
    isAborted,
  )
  assert.equal(writes, 2)
  assert.equal(duringWrite.counts.releases, 1)
})

test('a signal that is already aborted stops the run before anything is read', async () => {
  const signal = { aborted: true, addEventListener() {}, removeEventListener() {} }
  let pulled = false
  function* items(): Iterable<CaptureItem> {
    pulled = true
    yield* pageItems(pageOf('x'))
  }
  await assert.rejects(
    pack(items(), setupFor(collectingSink().sink, { options: { signal } })),
    (error) => error instanceof PackmeinError && error.code === 'ABORTED',
  )
  assert.equal(pulled, false)
})

test('a sink that throws on the second write ends the run with its error and the spool is released', async () => {
  const failure = new Error('disk full')
  let writes = 0
  const sink: Sink = {
    async write() {
      writes += 1
      if (writes === 2) throw failure
    },
  }
  const { spool, counts } = countingSpool()
  const items = [...pageItems(IMAGE_PAGE), ...resourceItems('a', sampleBytes(10))]
  await assert.rejects(pack(items, setupFor(sink, { spool })), (error) => error === failure)
  assert.equal(counts.releases, 1)
})

test('one handle used by two images is written twice, read twice, and listed once', async () => {
  const bytes = sampleBytes(50)
  const recorder = recordingVerifier()
  const out = collectingSink()
  const { spool, counts } = countingSpool()
  const page = pageOf(h('img', { src: { resource: 'a' } }), h('img', { src: { resource: 'a' } }))
  const report = await pack(
    [...pageItems(page), ...resourceItems('a', bytes, 7, { bytes: 50 })],
    setupFor(out.sink, { verify: recorder.verify, spool }),
  )
  assert.equal(text(out.bytes()).split(platformBase64(bytes)).length, 3)
  assert.equal(counts.reads, 2)
  assert.equal(report.resources.length, 1)
  assert.equal(report.resources[0]?.bytes, 50)
})

test('a blocked resource is reported as blocked, its attribute is dropped and the report is partial', async () => {
  const out = collectingSink()
  const items = [
    ...pageItems(IMAGE_PAGE),
    {
      kind: 'resource' as const,
      handle: 'a',
      url: 'https://example.test/a',
      status: 'blocked' as const,
    },
  ]
  const report = await pack(items, setupFor(out.sink))
  assert.equal(report.status, 'partial')
  assert.deepEqual(report.resources, [{ url: 'https://example.test/a', outcome: 'blocked' }])
  assert.deepEqual(
    report.losses.map((loss) => loss.code),
    ['resource-unreadable'],
  )
  assert.doesNotMatch(text(out.bytes()), /<img[^>]*src/)
})

test('a loaded resource that nothing uses is discarded and left out of the report', async () => {
  const { spool, counts } = countingSpool()
  const report = await pack(
    [...pageItems(pageOf('x')), ...resourceItems('unused', sampleBytes(5))],
    setupFor(collectingSink().sink, { spool }),
  )
  assert.deepEqual(counts.discards, ['unused'])
  assert.deepEqual(report.resources, [])
  assert.equal(report.status, 'complete')
})

test('losses given by the caller join the serializer losses and make the report partial', async () => {
  const report = await pack(
    pageItems(pageOf(h('script', {}))),
    setupFor(collectingSink().sink, { losses: [{ code: 'frame-unreadable', detail: 'frame 3' }] }),
  )
  assert.equal(report.status, 'partial')
  assert.deepEqual(
    report.losses.map((loss) => loss.code),
    ['frame-unreadable', 'element-dropped-by-policy'],
  )
})

test('a resource of 200 MiB in 800 chunks, with limits.resourceBytes raised, is spooled and written in bounded pieces', {
  timeout: 30_000,
}, async () => {
  const chunkCount = 800
  const chunk = new Uint8Array(RECORD_LIMITS.chunkBytes)
  let spooledBytes = 0
  const spool = {
    async write(_handle: string, _index: number, data: Uint8Array) {
      spooledBytes += data.length
    },
    async *read() {
      for (let index = 0; index < chunkCount; index += 1) yield chunk
    },
    async discard() {},
    async release() {},
  }
  async function* items(): AsyncIterable<CaptureItem> {
    yield* pageItems(IMAGE_PAGE)
    yield {
      kind: 'resource',
      handle: 'a',
      url: 'https://example.test/a',
      status: 'loaded',
      mediaType: 'image/png',
    }
    for (let index = 0; index < chunkCount; index += 1) {
      yield {
        kind: 'chunk',
        handle: 'a',
        index,
        data: zeroedImageBytes(RECORD_LIMITS.chunkBytes),
        last: index === chunkCount - 1,
      }
    }
  }
  let largestWrite = 0
  let total = 0
  const sink: Sink = {
    async write(bytes) {
      largestWrite = Math.max(largestWrite, bytes.length)
      total += bytes.length
    },
  }
  const resourceBytes = chunkCount * RECORD_LIMITS.chunkBytes
  await pack(items(), setupFor(sink, { spool, options: { limits: { resourceBytes } } }))
  assert.equal(spooledBytes, chunkCount * RECORD_LIMITS.chunkBytes)
  assert.ok(largestWrite <= Math.ceil(RECORD_LIMITS.chunkBytes / 3) * 4)
  assert.ok(total > chunkCount * RECORD_LIMITS.chunkBytes)
})

test('text between tokens is written in pieces that stay within one chunk', async () => {
  const bigText = '東'.repeat(RECORD_LIMITS.textLength)
  const out = collectingSink()
  await pack(pageItems(pageOf(h('p', {}, bigText), h('p', {}, bigText))), setupFor(out.sink))
  assert.ok(out.writes.length > 8)
  for (const write of out.writes) assert.ok(write.length <= RECORD_LIMITS.chunkBytes)
  assert.equal(text(out.bytes()).split(bigText).length, 3)
})

const INFORMATIONAL_LOSSES = LOSS_CODES.filter((code) => !LOSS_DROPS_CONTENT[code])
const CONTENT_LOSSES = LOSS_CODES.filter((code) => LOSS_DROPS_CONTENT[code])

test('adding a code that keeps a report complete needs this list updated', () => {
  assert.deepEqual(INFORMATIONAL_LOSSES.slice().sort(), [
    'address-cleaned',
    'attribute-dropped-by-policy',
    'control-character-replaced',
    'element-dropped-by-policy',
    'font-omitted',
    'font-timeline-untrusted',
    'getters-unverified',
    'nesting-repaired',
    'private-network-allowed',
    'quirks-mode-changed',
    'storage-disabled',
    'style-dropped',
  ])
})

for (const code of INFORMATIONAL_LOSSES) {
  test(`a report whose only loss is the informational ${code} is complete and lists the loss`, async () => {
    const losses = [{ code, detail: 'by option or policy' }]
    const report = await pack(pageItems(pageOf('x')), setupFor(collectingSink().sink, { losses }))
    assert.equal(report.status, 'complete')
    assert.deepEqual(report.losses, losses)
  })
}

for (const code of CONTENT_LOSSES) {
  test(`a report with the loss ${code} is partial`, async () => {
    const report = await pack(
      pageItems(pageOf('x')),
      setupFor(collectingSink().sink, { losses: [{ code, detail: 'content is gone' }] }),
    )
    assert.equal(report.status, 'partial')
  })
}

test('a loss code outside the table is assumed to drop content, even beside informational losses', async () => {
  const report = await pack(
    pageItems(pageOf('x')),
    setupFor(collectingSink().sink, {
      losses: [
        { code: 'style-dropped', detail: 'style attribute (1)' },
        { code: 'a-later-step', detail: 'unknown' },
      ],
    }),
  )
  assert.equal(report.status, 'partial')
})

test('informational losses from the serializer keep a page complete', async () => {
  const styled = await pack(
    pageItems(pageOf(h('style', {}, 'p {}'), h('p', { style: 'color: red' }, 'x'))),
    setupFor(collectingSink().sink),
  )
  assert.equal(styled.status, 'complete')
  assert.deepEqual(
    styled.losses.map((loss) => loss.code),
    ['style-dropped'],
  )
})

test('a page with only policy drops is complete and lists each one', async () => {
  const page = h(
    'html',
    { lang: 'en', onload: 'start()' },
    h(
      'head',
      {},
      h('link', { rel: 'stylesheet', href: 'https://example.test/a.css' }),
      h('meta', { 'http-equiv': 'refresh', content: '0;url=/next' }),
      h('base', { href: '/' }),
    ),
    h(
      'body',
      {},
      h('script', {}, 'x()'),
      h('noscript', {}, 'enable scripts'),
      h('a', { href: '#a', ping: '/p', onclick: 'x()' }, 'a'),
    ),
  )
  const report = await pack(pageItems(page), setupFor(collectingSink().sink))
  assert.equal(report.status, 'complete')
  assert.deepEqual(report.losses.map((loss) => loss.code).sort(), [
    'attribute-dropped-by-policy',
    'element-dropped-by-policy',
  ])
})

test('an element that is page content, once dropped, makes a page partial', async () => {
  const report = await pack(pageItems(pageOf(h('object', {}))), setupFor(collectingSink().sink))
  assert.equal(report.status, 'partial')
  assert.deepEqual(
    report.losses.map((loss) => loss.code),
    ['element-dropped'],
  )
})

test('a state record makes a page partial until state is written', async () => {
  const items = [
    ...pageItems(pageOf(h('input', {}))),
    {
      kind: 'state' as const,
      frame: 0,
      node: 4,
      state: { type: 'checked' as const, checked: true },
    },
  ]
  const report = await pack(items, setupFor(collectingSink().sink))
  assert.equal(report.status, 'partial')
  assert.deepEqual(
    report.losses.map((loss) => loss.code),
    ['state-dropped'],
  )
})

test('a spool that returns other bytes than it was given fails closed', async () => {
  const items = [...pageItems(IMAGE_PAGE), ...resourceItems('a', sampleBytes(10))]
  const { spool } = countingSpool()
  const short = { ...spool, read: () => spool.read('nothing') }
  const out = collectingSink()
  await assert.rejects(pack(items, setupFor(out.sink, { spool: short })), isUnsafe)
  const oversize = {
    ...spool,
    async *read() {
      yield new Uint8Array(RECORD_LIMITS.chunkBytes + 1)
    },
  }
  await assert.rejects(pack(items, setupFor(collectingSink().sink, { spool: oversize })), isUnsafe)
})

test('a page with a control character in a value and in text is released complete, with the loss', async () => {
  const out = collectingSink()
  const report = await pack(
    pageItems(pageOf(h('p', { title: 'a\fb' }, 'c\vd'))),
    setupFor(out.sink),
  )
  assert.equal(report.status, 'complete')
  assert.deepEqual(report.losses, [
    { code: 'control-character-replaced', detail: 'title (1), #text (1)' },
  ])
  assert.doesNotMatch(text(out.bytes()), /(?![\t\n\r])\p{Cc}/u)
})

/** The `frame` record and nodes of a child frame whose body holds `body`. */
function framePage(frame: number, ...body: Piece[]): CaptureItem[] {
  return [
    { kind: 'frame', frame, url: 'about:srcdoc', compatMode: 'standards' },
    ...nodesItems(build(pageOf(...body)), frame),
  ]
}

async function packFrames(items: CaptureItem[]) {
  const { sink, bytes } = collectingSink()
  const report = await pack(items, setupFor(sink))
  return { report, html: text(bytes()) }
}

const codesOf = (report: { losses: { code: string }[] }) => report.losses.map((loss) => loss.code)

test('a page whose frame is captured is complete, and the frame address is not in the file', async () => {
  const src = 'https://example.test/inner'
  const { report, html } = await packFrames([
    ...pageItems(pageOf(iframeOf(1, { src }))),
    ...framePage(1, 'inner'),
  ])
  assert.equal(report.status, 'complete')
  assert.equal(report.losses.length, 0)
  assert.ok(html.includes('srcdoc='))
  assert.equal(html.includes('example.test'), false)
})

test('a frame with no records is partial: reference-dropped, then frame-unreadable', async () => {
  const { report } = await packFrames(
    pageItems(pageOf(iframeOf(1, { src: 'https://example.test/inner' }))),
  )
  assert.equal(report.status, 'partial')
  assert.deepEqual(codesOf(report), ['reference-dropped', 'frame-unreadable'])
})

test('with one captured and one missing frame, each loss names the missing one only', async () => {
  const { report } = await packFrames([
    ...pageItems(
      pageOf(
        iframeOf(1, { src: 'https://example.test/a' }),
        iframeOf(2, { src: 'https://example.test/b' }),
      ),
    ),
    ...framePage(1, 'a'),
  ])
  assert.equal(report.status, 'partial')
  assert.deepEqual(
    report.losses.map(({ code, detail }) => [code, detail]),
    [
      ['reference-dropped', 'src (1)'],
      ['frame-unreadable', 'no records for the frame (1)'],
    ],
  )
})

test('a captured frame inside a captured frame is complete', async () => {
  const { report } = await packFrames([
    ...pageItems(pageOf(iframeOf(1, { src: 'https://example.test/a' }))),
    ...framePage(1, iframeOf(2, { src: 'https://example.test/b' })),
    ...framePage(2, 'deep'),
  ])
  assert.equal(report.status, 'complete')
  assert.equal(report.losses.length, 0)
})

test('a frame past the default depth is unreadable, with its depth in the detail', async () => {
  const chain: CaptureItem[] = [...pageItems(pageOf(iframeOf(1, { src: 'https://example.test/' })))]
  for (let frame = 1; frame <= 8; frame++) {
    chain.push(...framePage(frame, iframeOf(frame + 1, { src: 'https://example.test/' })))
  }
  chain.push(...framePage(9, 'too deep'))
  const { report } = await packFrames(chain)
  assert.equal(report.status, 'partial')
  assert.deepEqual(
    report.losses.map(({ code, detail }) => [code, detail]),
    [
      ['reference-dropped', 'src (1)'],
      ['frame-unreadable', 'depth 9 over the limit 8 (1)'],
    ],
  )
})
