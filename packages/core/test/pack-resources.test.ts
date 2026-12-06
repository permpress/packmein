import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { createAbortGuard } from '../src/abort.ts'
import type { CaptureItem } from '../src/index.ts'
import { memorySpool, pack } from '../src/index.ts'
import { readCapture, readLimits } from '../src/stream.ts'
import { h } from './helpers.ts'
import {
  collectingSink,
  pageItems,
  pageOf,
  recordingVerifier,
  resourceHeader,
  resourceItems,
  sampleBytes,
  setupFor,
} from './pack-helpers.ts'

const IMAGE_PAGE = pageOf(h('img', { src: { resource: 'a' } }))
const POSTER_PAGE = pageOf(h('video', { poster: { resource: 'a' } }))
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
const sha256Of = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

function ascii(content: string): Uint8Array {
  return new TextEncoder().encode(content)
}

/** The bytes of a small file that starts with `signature`. */
function fileOf(signature: Uint8Array, length = 40): Uint8Array {
  const bytes = new Uint8Array(length)
  bytes.set(signature)
  return bytes
}

const WOFF2 = fileOf(ascii('wOF2'))
const WAV = fileOf(Uint8Array.of(...ascii('RIFF'), 36, 0, 0, 0, ...ascii('WAVEfmt ')))

async function packResource(
  page: ReturnType<typeof pageOf>,
  bytes: Uint8Array,
  header: Parameters<typeof resourceItems>[3] = {},
  chunkSize?: number,
) {
  const out = collectingSink()
  const recorder = recordingVerifier()
  const report = await pack(
    [...pageItems(page), ...resourceItems('a', bytes, chunkSize, header)],
    setupFor(out.sink, { verify: recorder.verify }),
  )
  return { report, written: text(out.bytes()) }
}

/** The resource records as the reader leaves them, which is where the type and the hash are set. */
async function readRecord(items: CaptureItem[]) {
  const abort = createAbortGuard(undefined)
  try {
    const capture = await readCapture(items, {
      spool: memorySpool(),
      limits: readLimits(undefined),
      abort,
    })
    return capture.resources.get('a')?.record
  } finally {
    abort.dispose()
  }
}

test('PNG bytes labelled application/octet-stream are embedded on img src as image/png', async () => {
  const bytes = sampleBytes(100)
  const { report, written } = await packResource(IMAGE_PAGE, bytes, {
    mediaType: 'application/octet-stream',
  })
  assert.ok(written.includes('data:image/png;base64,'))
  assert.deepEqual(
    report.resources.map(({ outcome }) => outcome),
    ['embedded'],
  )
})

test('the report holds the computed size and hash, whatever the header says or leaves out', async () => {
  const bytes = sampleBytes(1000)
  const { report } = await packResource(IMAGE_PAGE, bytes, { via: 'fetch' }, 300)
  assert.deepEqual(report.resources, [
    {
      url: 'https://example.test/a',
      outcome: 'embedded',
      bytes: 1000,
      sha256: sha256Of(bytes),
      via: 'fetch',
    },
  ])
})

test('a header that tells the truth about size and hash changes nothing', async () => {
  const bytes = sampleBytes(500)
  const { report } = await packResource(IMAGE_PAGE, bytes, {
    bytes: 500,
    sha256: sha256Of(bytes),
  })
  assert.equal(report.resources[0]?.outcome, 'embedded')
  assert.equal(report.status, 'complete')
})

test('PNG bytes labelled video/webm on video poster are accepted as image/png', async () => {
  const { report, written } = await packResource(POSTER_PAGE, sampleBytes(100), {
    mediaType: 'video/webm',
  })
  assert.ok(written.includes('poster="data:image/png;base64,'))
  assert.equal(report.resources[0]?.outcome, 'embedded')
})

test('WAV bytes labelled image/png open no image slot', async () => {
  const { report, written } = await packResource(IMAGE_PAGE, WAV, { mediaType: 'image/png' })
  assert.ok(!written.includes('base64,'))
  assert.deepEqual(report.losses, [{ code: 'media-type-refused', detail: 'audio/wav (1)' }])
  assert.equal(report.status, 'partial')
})

test('WAV bytes labelled image/png are embedded on audio src', async () => {
  const { report, written } = await packResource(
    pageOf(h('audio', { src: { resource: 'a' } })),
    WAV,
    { mediaType: 'image/png' },
  )
  assert.ok(written.includes('data:audio/wav;base64,'))
  assert.equal(report.resources[0]?.outcome, 'embedded')
})

test('SVG and HTML bytes labelled image/png are refused as unknown', async () => {
  for (const content of [
    '<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>',
    '<html></html>',
  ]) {
    const { report, written } = await packResource(IMAGE_PAGE, ascii(content), {
      mediaType: 'image/png',
    })
    assert.ok(!written.includes('base64,'), content)
    assert.deepEqual(
      report.losses,
      [{ code: 'media-type-refused', detail: 'unknown (1)' }],
      content,
    )
  }
})

test('a resource of 0 bytes is refused as unknown, and its record says 0 bytes', async () => {
  const empty = new Uint8Array()
  const { report } = await packResource(IMAGE_PAGE, empty)
  assert.deepEqual(report.losses, [{ code: 'media-type-refused', detail: 'unknown (1)' }])
  const record = await readRecord(resourceItems('a', empty).concat(pageItems(IMAGE_PAGE)))
  assert.equal(record?.bytes, 0)
  assert.equal(record?.sha256, sha256Of(empty))
  assert.equal(record?.mediaType, undefined)
})

test('a header sha256 that differs from the bytes fails the resource', async () => {
  const { report, written } = await packResource(IMAGE_PAGE, sampleBytes(100), {
    sha256: 'ab',
  })
  assert.ok(!written.includes('base64,'))
  assert.deepEqual(report.losses, [{ code: 'resource-unreadable', detail: 'a (1)' }])
  assert.deepEqual(
    report.resources.map(({ outcome }) => outcome),
    ['failed'],
  )
  assert.equal(report.status, 'partial')
})

test('a header size that differs from the bytes fails the resource', async () => {
  const { report } = await packResource(IMAGE_PAGE, sampleBytes(100), { bytes: 99 })
  assert.deepEqual(report.losses, [{ code: 'resource-unreadable', detail: 'a (1)' }])
})

test('a WOFF2 file labelled application/octet-stream is found as font/woff2', async () => {
  const record = await readRecord([
    ...pageItems(IMAGE_PAGE),
    ...resourceItems('a', WOFF2, undefined, { mediaType: 'application/octet-stream' }),
  ])
  assert.equal(record?.mediaType, 'font/woff2')
  assert.equal(record?.sha256, sha256Of(WOFF2))
})

test('a first chunk shorter than the signature is joined with the next ones', async () => {
  const bytes = sampleBytes(100)
  for (const chunkSize of [1, 3, 7, 8]) {
    const record = await readRecord([
      ...pageItems(IMAGE_PAGE),
      ...resourceItems('a', bytes, chunkSize),
    ])
    assert.equal(record?.mediaType, 'image/png', `chunks of ${chunkSize}`)
    assert.equal(record?.sha256, sha256Of(bytes))
  }
})

test('a resource that ends inside the signature has no type', async () => {
  const record = await readRecord([
    ...pageItems(IMAGE_PAGE),
    ...resourceItems('a', sampleBytes(7), 3),
  ])
  assert.equal(record?.mediaType, undefined)
})

test('a resource over limits.resourceBytes keeps its status, reports the bytes counted and no hash', async () => {
  const out = collectingSink()
  const report = await pack(
    [...pageItems(IMAGE_PAGE), ...resourceItems('a', sampleBytes(200), 50, { sha256: 'x' })],
    setupFor(out.sink, { options: { limits: { resourceBytes: 100 } } }),
  )
  assert.deepEqual(
    report.resources.map(({ outcome }) => outcome),
    ['oversized'],
  )
  assert.equal(report.resources[0]?.sha256, undefined)
  assert.equal(report.resources[0]?.bytes, 200)
})

test('a resource that is not loaded keeps no size or hash from its header', async () => {
  const items = [
    ...pageItems(IMAGE_PAGE),
    {
      kind: 'resource',
      handle: 'a',
      url: 'https://example.test/a',
      status: 'blocked',
      bytes: 5,
      sha256: 'cd',
    } as const,
  ]
  const record = await readRecord(items)
  assert.deepEqual(
    [record?.bytes, record?.sha256, record?.status],
    [undefined, undefined, 'blocked'],
  )
})

test('a header sha256 in upper case is the same digest', async () => {
  const bytes = sampleBytes(100)
  const { report } = await packResource(IMAGE_PAGE, bytes, {
    sha256: sha256Of(bytes).toUpperCase(),
  })
  assert.equal(report.resources[0]?.outcome, 'embedded')
  assert.equal(report.resources[0]?.sha256, sha256Of(bytes))
})

test('a signature of 12 bytes is found from chunks of 5', async () => {
  const webp = fileOf(Uint8Array.of(...ascii('RIFF'), 36, 0, 0, 0, ...ascii('WEBPVP8 ')))
  const record = await readRecord([...pageItems(IMAGE_PAGE), ...resourceItems('a', webp, 5)])
  assert.equal(record?.mediaType, 'image/webp')
})

/** An ISO media file: a box that states its own size, then the brands, then padding. */
function isoFile(major: string, compatible: string[], length = 100): Uint8Array {
  const boxSize = 16 + 4 * compatible.length
  const bytes = new Uint8Array(length)
  bytes.set([0, 0, 0, boxSize, ...ascii('ftyp'), ...ascii(major), 0, 0, 0, 0])
  bytes.set(ascii(compatible.join('')), 16)
  return bytes
}

const MIF1_AVIF = isoFile('mif1', ['miaf', 'mif1', 'avif'])
const MIF1_HEIC = isoFile('mif1', ['mif1', 'heic'])
const MP4 = isoFile('isom', ['isom', 'mp42'])

test('the type of an ISO media file is the same for every chunk size, brands split or not', async () => {
  const cases: [Uint8Array, string][] = [
    [MIF1_AVIF, 'image/avif'],
    [MIF1_HEIC, 'image/heic'],
    [MP4, 'video/mp4'],
  ]
  for (const [bytes, mediaType] of cases) {
    for (const chunkSize of [1, 3, 5, 7, 12, 16, 20, 23, 24, 63, 64, 65, 1000]) {
      const record = await readRecord([
        ...pageItems(IMAGE_PAGE),
        ...resourceItems('a', bytes, chunkSize),
      ])
      assert.equal(record?.mediaType, mediaType, `${mediaType} in chunks of ${chunkSize}`)
      assert.equal(record?.sha256, sha256Of(bytes))
    }
  }
})

test('a brand listed only after the first 64 bytes is not seen', async () => {
  const brands = Array.from({ length: 14 }, () => 'miaf').concat('avif')
  const file = isoFile('mif1', brands, 200)
  const record = await readRecord([...pageItems(IMAGE_PAGE), ...resourceItems('a', file, 9)])
  assert.equal(record?.mediaType, 'video/mp4')
  assert.equal(record?.bytes, 200)
})

test('chunks that are views into larger buffers, or Buffers, give the same type', async () => {
  const wide = new Uint8Array(MIF1_AVIF.length + 10)
  wide.set(MIF1_AVIF, 5)
  const view = wide.subarray(5, 5 + MIF1_AVIF.length)
  for (const data of [view, Buffer.from(MIF1_AVIF)]) {
    const record = await readRecord([
      ...pageItems(IMAGE_PAGE),
      resourceHeader('a'),
      { kind: 'chunk', handle: 'a', index: 0, data, last: true },
    ])
    assert.equal(record?.mediaType, 'image/avif')
  }
})

test('an AVIF file with a major brand of mif1 is embedded on img src as image/avif', async () => {
  const { report, written } = await packResource(IMAGE_PAGE, MIF1_AVIF, {
    mediaType: 'video/mp4',
  })
  assert.ok(written.includes('data:image/avif;base64,'))
  assert.deepEqual(
    report.resources.map(({ outcome }) => outcome),
    ['embedded'],
  )
})

test('a HEIC file is refused on img src, and the loss names its type', async () => {
  const { report, written } = await packResource(IMAGE_PAGE, MIF1_HEIC, {
    mediaType: 'image/avif',
  })
  assert.ok(!written.includes('base64,'))
  assert.deepEqual(report.losses, [{ code: 'media-type-refused', detail: 'image/heic (1)' }])
})

test('an MP4 file is refused on img src as video/mp4 and plays on video src', async () => {
  const refused = await packResource(IMAGE_PAGE, MP4, { mediaType: 'image/png' })
  assert.deepEqual(refused.report.losses, [{ code: 'media-type-refused', detail: 'video/mp4 (1)' }])
  const videoPage = pageOf(h('video', { src: { resource: 'a' } }))
  const played = await packResource(videoPage, MP4, { mediaType: 'image/png' })
  assert.ok(played.written.includes('data:video/mp4;base64,'))
})
