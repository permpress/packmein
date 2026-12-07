import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { type CaptureItem, PackmeinError, pack, type Verifier } from '@packmein/cdp'
import { fileSink, fileSpool } from '../src/index.ts'

// Bun's `bun test` runs the same file; the 200 MiB run is the point of it, so nothing is skipped.
const CHUNK_BYTES = 256 * 1024
const RESOURCES = 8
const RESOURCE_BYTES = 24 * 1024 * 1024
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

let root: string
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'packmein-spool-pack-'))
})
after(async () => {
  await rm(root, { recursive: true, force: true })
})

/** A page of `RESOURCES` images, each its own `img`, whose bytes are made as they are read. */
async function* largePage(): AsyncGenerator<CaptureItem> {
  yield { kind: 'frame', frame: 0, url: 'https://example.test/', compatMode: 'standards' }
  const element = (id: number, parent: number, name: string, attributes = []) =>
    ({ op: 'element', id, parent, namespace: 'html', name, attributes }) as const
  yield {
    kind: 'nodes',
    frame: 0,
    ops: [
      element(1, 0, 'html'),
      element(2, 1, 'head'),
      element(3, 1, 'body'),
      ...Array.from({ length: RESOURCES }, (_, index) => ({
        ...element(4 + index, 3, 'img'),
        attributes: [{ name: 'src', value: { resource: `image-${index}` } }],
      })),
    ],
  }
  for (let index = 0; index < RESOURCES; index += 1) {
    const handle = `image-${index}`
    yield {
      kind: 'resource',
      handle,
      url: `https://example.test/${handle}`,
      status: 'loaded',
      mediaType: 'image/png',
    }
    for (let chunk = 0; chunk * CHUNK_BYTES < RESOURCE_BYTES; chunk += 1) {
      const data = new Uint8Array(CHUNK_BYTES).fill(chunk % 251)
      if (chunk === 0) data.set(PNG_SIGNATURE)
      yield {
        kind: 'chunk',
        handle,
        index: chunk,
        data,
        last: (chunk + 1) * CHUNK_BYTES >= RESOURCE_BYTES,
      }
    }
  }
}

const packOptions = (verify: Verifier) => ({
  verify,
  route: 'test',
  version: '0.0.0-test',
  options: { limits: { resourceBytes: RESOURCE_BYTES } },
})

test('a 200 MiB page runs through pack on disk and leaves one file and no spool folder', {
  timeout: 120_000,
}, async () => {
  const folder = join(root, 'ok')
  await mkdir(folder)
  const path = join(folder, 'page.html')
  const sink = await fileSink(path)
  const spool = await fileSpool(folder)
  const started = Date.now()
  await pack(largePage(), { ...packOptions(async () => ({ ok: true })), sink, spool })
  await sink.close()
  const seconds = (Date.now() - started) / 1000
  const written = (await stat(path)).size
  assert.deepEqual(await readdir(folder), ['page.html'])
  assert.ok(written > RESOURCES * RESOURCE_BYTES, `output is ${written} bytes`)
  const peakMiB = Math.round(process.resourceUsage().maxRSS / 1024)
  console.log(
    `200 MiB page: ${seconds.toFixed(1)} s, output ${written} bytes, peak RSS ${peakMiB} MiB`,
  )
})

test('a page that fails verification leaves no file, no partial file and no spool folder', {
  timeout: 120_000,
}, async () => {
  const folder = join(root, 'refused')
  await mkdir(folder)
  const sink = await fileSink(join(folder, 'page.html'))
  const spool = await fileSpool(folder)
  const verify: Verifier = async () => ({
    ok: false,
    reason: 'mismatch',
    path: 'body',
    detail: 'planted',
  })
  await assert.rejects(
    pack(largePage(), { ...packOptions(verify), sink, spool }),
    (error) => error instanceof PackmeinError,
  )
  await sink.discard()
  assert.deepEqual(await readdir(folder), [])
})

test('an abort partway through leaves no file, no partial file and no spool folder', {
  timeout: 120_000,
}, async () => {
  const folder = join(root, 'aborted')
  await mkdir(folder)
  const sink = await fileSink(join(folder, 'page.html'))
  const spool = await fileSpool(folder)
  const controller = new AbortController()
  async function* abortedPage(): AsyncGenerator<CaptureItem> {
    let chunks = 0
    for await (const item of largePage()) {
      yield item
      chunks += item.kind === 'chunk' ? 1 : 0
      if (chunks === 100) controller.abort()
    }
  }
  await assert.rejects(
    pack(abortedPage(), {
      ...packOptions(async () => ({ ok: true })),
      options: { signal: controller.signal },
      sink,
      spool,
    }),
    (error) => error instanceof PackmeinError && error.code === 'ABORTED',
  )
  await sink.discard()
  assert.deepEqual(await readdir(folder), [])
})
