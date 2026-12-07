import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { type CaptureItem, PackmeinError, RECORD_LIMITS, type ResourceRecord } from '@packmein/core'
import { createPageFetcher, shownAddress } from '../src/fetch-in-page.ts'
import { readGetters, type SavedGetters } from '../src/getters.ts'

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const nativeTools = readGetters(globalThis).saved

type Handler = (request: IncomingMessage, response: ServerResponse) => void

const routes: Record<string, Handler> = {
  '/ok.png': (_, response) => {
    response.writeHead(200, { 'content-type': 'image/png' }).end(PNG)
  },
  '/labelled-html': (_, response) => {
    response.writeHead(200, { 'content-type': 'text/html' }).end(PNG)
  },
  '/empty': (_, response) => {
    response.writeHead(200).end()
  },
  '/missing': (_, response) => {
    response.writeHead(404).end('not found')
  },
  '/big': (_, response) => {
    response.writeHead(200).end(Buffer.alloc(RECORD_LIMITS.chunkBytes * 2 + 5, 7))
  },
  // The head promises 30 MiB; the body never comes.
  '/declared-huge': (_, response) => {
    response.writeHead(200, { 'content-length': String(30 * 1_048_576) })
    response.write('x')
  },
  // No length header: the body grows until the client stops.
  '/growing': (request, response) => {
    response.writeHead(200)
    const timer = setInterval(() => response.write(Buffer.alloc(1_024, 1)), 1)
    request.on('close', () => clearInterval(timer))
  },
  '/stalled': (request, response) => {
    response.writeHead(200)
    response.write(PNG)
    request.on('close', () => response.destroy())
  },
}

let server: Server
let origin = ''

before(async () => {
  server = createServer((request, response) => {
    const handler = routes[request.url ?? '']
    if (handler === undefined) response.writeHead(500).end()
    else handler(request, response)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

after(async () => {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
})

async function collect(iterable: AsyncIterable<CaptureItem>): Promise<CaptureItem[]> {
  const items: CaptureItem[] = []
  for await (const item of iterable) items.push(item)
  return items
}

async function fetched(
  path: string,
  resourceBytes = 25 * 1_048_576,
  signal?: AbortSignal,
  saved: SavedGetters = nativeTools,
) {
  const fetchResource = createPageFetcher({ resourceBytes, saved })
  const items = await collect(
    fetchResource({ url: `${origin}${path}`, frame: 0, kind: 'image' }, signal),
  )
  const [header, ...chunks] = items
  assert.equal(header?.kind, 'resource')
  return { header: header as ResourceRecord, chunks }
}

const bytesOfChunks = (chunks: CaptureItem[]) =>
  Buffer.concat(chunks.map((chunk) => (chunk.kind === 'chunk' ? chunk.data : new Uint8Array(0))))

test('a body is given as one loaded header and its chunks, with the address as handle and via fetch', async () => {
  const { header, chunks } = await fetched('/ok.png')
  assert.deepEqual(header, {
    kind: 'resource',
    handle: `${origin}/ok.png`,
    url: `${origin}/ok.png`,
    status: 'loaded',
    via: 'fetch',
  })
  assert.equal(chunks.length, 1)
  assert.deepEqual(bytesOfChunks(chunks), PNG)
  assert.equal(chunks[0]?.kind === 'chunk' && chunks[0].last, true)
})

test('the header holds neither a size nor a hash, because the packer owns both', async () => {
  const { header } = await fetched('/ok.png')
  assert.equal('bytes' in header || 'sha256' in header || 'mediaType' in header, false)
})

test('the label does not matter: png bytes served as text/html are given as they are', async () => {
  const { header, chunks } = await fetched('/labelled-html')
  assert.equal(header.status, 'loaded')
  assert.deepEqual(bytesOfChunks(chunks), PNG)
})

test('a body is cut into chunks of the record limit, one last, indexes from 0', async () => {
  const { chunks } = await fetched('/big')
  assert.deepEqual(
    chunks.map((chunk) => chunk.kind === 'chunk' && [chunk.index, chunk.data.length, chunk.last]),
    [
      [0, RECORD_LIMITS.chunkBytes, false],
      [1, RECORD_LIMITS.chunkBytes, false],
      [2, 5, true],
    ],
  )
})

test('an empty body is a loaded resource with one empty last chunk', async () => {
  const { header, chunks } = await fetched('/empty')
  assert.equal(header.status, 'loaded')
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0]?.kind === 'chunk' && chunks[0].data.length, 0)
  assert.equal(chunks[0]?.kind === 'chunk' && chunks[0].last, true)
})

test('a status outside 2xx is failed, with no chunks', async () => {
  const { header, chunks } = await fetched('/missing')
  assert.equal(header.status, 'failed')
  assert.equal(header.via, 'fetch')
  assert.deepEqual(chunks, [])
})

test('a refused connection is failed, not thrown', async () => {
  const fetchResource = createPageFetcher({ resourceBytes: 1_000, saved: nativeTools })
  const [header] = await collect(
    fetchResource({ url: 'http://127.0.0.1:1/x.png', frame: 0, kind: 'image' }),
  )
  assert.equal(header?.kind === 'resource' && header.status, 'failed')
})

test('a declared length over the limit is oversized, and the body is not read', async () => {
  const { header, chunks } = await fetched('/declared-huge')
  assert.equal(header.status, 'oversized')
  assert.deepEqual(chunks, [])
})

test('the limit is on bytes: a body of exactly the limit loads, one more is oversized', async () => {
  assert.equal((await fetched('/ok.png', PNG.length)).header.status, 'loaded')
  assert.equal((await fetched('/ok.png', PNG.length - 1)).header.status, 'oversized')
})

test('a body that grows past the limit with no length is cut and oversized', async () => {
  const { header, chunks } = await fetched('/growing', 10_000)
  assert.equal(header.status, 'oversized')
  assert.deepEqual(chunks, [])
})

test('an abort during the body rejects with ABORTED', async () => {
  const controller = new AbortController()
  const pending = fetched('/stalled', 1_000_000, controller.signal)
  setTimeout(() => controller.abort(), 100)
  await assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof PackmeinError)
    assert.equal(error.code, 'ABORTED')
    return true
  })
})

test('the request carries no cookies across origins, and reads the cache first', async () => {
  const seen: unknown[] = []
  const saved = {
    ...nativeTools,
    fetch: function (this: unknown, _url: string, init: unknown) {
      seen.push(init)
      return Promise.reject(new TypeError('stop'))
    },
  } as unknown as SavedGetters
  const signal = new AbortController().signal
  await fetched('/ok.png', 1_000, signal, saved)
  assert.deepEqual(seen, [{ credentials: 'same-origin', cache: 'force-cache', signal }])
})

test('the saved fetch is called on the global it came from', async () => {
  let receiver: unknown
  const saved = {
    ...nativeTools,
    global: { name: 'the page' },
    fetch: function (this: unknown) {
      receiver = this
      return Promise.reject(new TypeError('stop'))
    },
  } as unknown as SavedGetters
  await fetched('/ok.png', 1_000, undefined, saved)
  assert.deepEqual(receiver, { name: 'the page' })
})

test('a page without fetch gives failed headers', async () => {
  const saved = { ...nativeTools, fetch: undefined } as unknown as SavedGetters
  assert.equal((await fetched('/ok.png', 1_000, undefined, saved)).header.status, 'failed')
})

// Bun makes the getter unconfigurable, so a page cannot replace it there.
const originalOk = Object.getOwnPropertyDescriptor(Response.prototype, 'ok')

test('a replaced Response.prototype.ok does not change the answer, because the saved getter is used', {
  skip: originalOk?.configurable !== true,
}, async () => {
  const original = originalOk
  Object.defineProperty(Response.prototype, 'ok', { get: () => false, configurable: true })
  try {
    assert.equal((await fetched('/ok.png')).header.status, 'loaded')
  } finally {
    Object.defineProperty(Response.prototype, 'ok', original as PropertyDescriptor)
  }
})

test('a limit that is not a count is refused when the fetcher is made', () => {
  for (const resourceBytes of [-1, 1.5, Number.NaN, '5' as unknown as number]) {
    assert.throws(
      () => createPageFetcher({ resourceBytes, saved: nativeTools }),
      (error: unknown) => error instanceof PackmeinError && error.code === 'INVALID_INPUT',
    )
  }
})

test('a data address is shown by its head only, and other addresses as they are', () => {
  assert.equal(shownAddress('data:image/png;base64,AAAA'), 'data:image/png;base64,...')
  assert.equal(shownAddress('data:image/png;base64,'), 'data:image/png;base64,')
  assert.equal(shownAddress('http://example.test/a.png'), 'http://example.test/a.png')
  assert.equal(shownAddress('blob:http://example.test/1'), 'blob:http://example.test/1')
  assert.equal(shownAddress(`DATA:${'x'.repeat(500)}`).length < 120, true)
})
