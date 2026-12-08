import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { RECORD_LIMITS } from '@packmein/core'
import { decodeBase64 } from '../src/base64.ts'
import { loadReadLimit, MAX_LOAD_READ_BYTES } from '../src/body.ts'
import {
  type ByteFetcher,
  type ByteFetcherOptions,
  type CaptureItem,
  CdpClient,
  createByteFetcher,
  FETCHER_KEY_PREFIX,
  memorySpool,
  PackmeinError,
} from '../src/index.ts'
import { type Answer, startTable } from './fake-network.ts'

const MIB = 1024 * 1024

interface Load {
  requestId: string
  url: string
  /** The session that reports the end. The request starts on the first session. */
  session?: string
  status?: number
  mimeType?: string
  charset?: string
  type?: string
  /** What `dataReceived` adds up to. */
  dataLength?: number
  failedWith?: { errorText: string; blockedReason?: string }
}

const base64Of = (bytes: Uint8Array | string) => Buffer.from(bytes).toString('base64')
const bytesOf = (size: number, seed = 7) =>
  Uint8Array.from({ length: size }, (_, index) => (index * 31 + seed) & 255)

/** A fake Chrome with a fetcher on its table; bodies are answered from `bodies` by request id. */
async function setup(options: Partial<ByteFetcherOptions> = {}, clientOptions = {}) {
  const bodies = new Map<string, Answer>()
  const reads: Array<{ requestId: string; sessionId: string | undefined }> = []
  const net = await startTable({}, ['page', 'worker'], (method, params, sessionId) => {
    if (method !== 'Network.getResponseBody') return { result: {} }
    const { requestId } = params as { requestId: string }
    reads.push({ requestId, sessionId })
    return bodies.get(requestId) ?? { error: 'No resource with given identifier found' }
  })
  const client = Object.keys(clientOptions).length
    ? new CdpClient(net.connection, clientOptions)
    : net.client
  const fetcher = createByteFetcher({ client, table: net.table, ...options })
  const load = (spec: Load) => {
    const { requestId, url, session = 'page', status = 200, mimeType = 'image/png' } = spec
    net.send('page', requestId, url, { type: spec.type ?? 'Image' })
    if (spec.failedWith) {
      net.emit(session, 'loadingFailed', { requestId, ...spec.failedWith })
      return
    }
    net.emit(session, 'responseReceived', {
      requestId,
      type: spec.type ?? 'Image',
      response: { status, mimeType, charset: spec.charset },
    })
    if (spec.dataLength) {
      net.emit(session, 'dataReceived', { requestId, dataLength: spec.dataLength })
    }
    net.finish(session, requestId)
  }
  return { ...net, bodies, reads, fetcher, load }
}

async function collect(items: AsyncIterable<CaptureItem>): Promise<CaptureItem[]> {
  const all: CaptureItem[] = []
  for await (const item of items) all.push(item)
  return all
}

const ask = (fetcher: ByteFetcher, url: string) =>
  collect(fetcher.fetchResource({ url, frame: 0, kind: 'image' }))

function joined(items: CaptureItem[]): Uint8Array {
  const parts = items.flatMap((item) => (item.kind === 'chunk' ? [item.data] : []))
  return Buffer.concat(parts)
}

test('a binary body arrives as the bytes the server sent, with the type Chrome gave and via load', async () => {
  const { fetcher, bodies, load } = await setup()
  const sent = bytesOf(1000)
  bodies.set('1', { result: { body: base64Of(sent), base64Encoded: true } })
  load({ requestId: '1', url: 'http://a.test/x.png', dataLength: 1000 })
  const items = await ask(fetcher, 'http://a.test/x.png')
  assert.deepEqual(items[0], {
    kind: 'resource',
    handle: 'http://a.test/x.png',
    url: 'http://a.test/x.png',
    status: 'loaded',
    bytes: 1000,
    via: 'load',
    mediaType: 'image/png',
  })
  assert.deepEqual(joined(items), Buffer.from(sent))
  await fetcher.stop()
})

test('a text body that encodes to the bytes that arrived is kept', async () => {
  const { fetcher, bodies, load } = await setup()
  const css = 'a { content: "é" }\n'
  bodies.set('1', { result: { body: css, base64Encoded: false } })
  load({
    requestId: '1',
    url: 'http://a.test/s.css',
    type: 'Stylesheet',
    mimeType: 'text/css',
    dataLength: Buffer.byteLength(css),
  })
  const items = await ask(fetcher, 'http://a.test/s.css')
  assert.equal(Buffer.from(joined(items)).toString('utf8'), css)
  await fetcher.stop()
})

test('text that Chrome decoded from another encoding is a miss, text-recoded', async () => {
  const { fetcher, bodies, load } = await setup()
  // The server sent Latin-1: one byte for the e with an acute accent. Chrome's characters take two in UTF-8.
  bodies.set('1', { result: { body: 'a { content: "é" }', base64Encoded: false } })
  load({
    requestId: '1',
    url: 'http://a.test/latin.css',
    type: 'Stylesheet',
    mimeType: 'text/css',
    dataLength: Buffer.byteLength('a { content: "é" }', 'latin1'),
  })
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/latin.css'), {
    kind: 'miss',
    reason: 'text-recoded',
  })
  const [header, ...rest] = await ask(fetcher, 'http://a.test/latin.css')
  assert.equal(header?.kind === 'resource' && header.status, 'failed')
  assert.equal(rest.length, 0)
  await fetcher.stop()
})

test('a 206 answer is a miss and its body is not asked for', async () => {
  const { fetcher, reads, load } = await setup()
  load({ requestId: '1', url: 'http://a.test/a.mp3', status: 206, type: 'Media', dataLength: 10 })
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/a.mp3'), {
    kind: 'miss',
    reason: 'partial-206',
  })
  assert.equal(reads.length, 0)
  await fetcher.stop()
})

test('a revalidated 304 answer is a miss, empty-304, and its body is not asked for', async () => {
  const { fetcher, reads, load } = await setup()
  load({ requestId: '1', url: 'http://a.test/r.png', status: 304 })
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/r.png'), {
    kind: 'miss',
    reason: 'empty-304',
  })
  assert.equal(reads.length, 0)
  await fetcher.stop()
})

test('a 204 answer is a resource of 0 bytes with one empty last chunk', async () => {
  const { fetcher, reads, load } = await setup()
  load({ requestId: '1', url: 'http://a.test/none.png', status: 204 })
  const items = await ask(fetcher, 'http://a.test/none.png')
  assert.equal(items.length, 2)
  assert.deepEqual(items[0], {
    kind: 'resource',
    handle: 'http://a.test/none.png',
    url: 'http://a.test/none.png',
    status: 'loaded',
    bytes: 0,
    via: 'load',
    mediaType: 'image/png',
  })
  assert.deepEqual(items[1], {
    kind: 'chunk',
    handle: 'http://a.test/none.png',
    index: 0,
    data: new Uint8Array(0),
    last: true,
  })
  assert.equal(reads.length, 0)
  await fetcher.stop()
})

test('a protocol error and an empty body are misses with their own reasons', async () => {
  const { fetcher, bodies, load } = await setup()
  load({ requestId: '1', url: 'http://a.test/gone.png', dataLength: 5 })
  bodies.set('2', { result: { body: '', base64Encoded: true } })
  load({ requestId: '2', url: 'http://a.test/empty.png', dataLength: 5 })
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/gone.png'), {
    kind: 'miss',
    reason: 'read-failed',
  })
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/empty.png'), {
    kind: 'miss',
    reason: 'empty-body',
  })
  await fetcher.stop()
})

test('an answer that is not a body, or not base64, is a miss, bad-body', async () => {
  const { fetcher, bodies, load } = await setup()
  const replies: Array<[string, object]> = [
    ['http://a.test/1', { body: 5, base64Encoded: false }],
    ['http://a.test/2', { body: 'abc', base64Encoded: true }],
    ['http://a.test/3', { body: 'QUJD', base64Encoded: 'yes' }],
    ['http://a.test/4', { body: 'QU=D', base64Encoded: true }],
  ]
  for (const [index, [url, reply]] of replies.entries()) {
    bodies.set(String(index), { result: reply })
    load({ requestId: String(index), url, dataLength: 3 })
  }
  for (const [url] of replies) {
    assert.deepEqual(await fetcher.outcomeOf(url), { kind: 'miss', reason: 'bad-body' }, url)
  }
  await fetcher.stop()
})

test('a body over resourceBytes is oversized and not asked for; one over the load limit is handed on', async () => {
  const { fetcher, reads, load } = await setup()
  load({ requestId: '1', url: 'http://a.test/30.png', dataLength: 30 * MIB })
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/30.png'), { kind: 'oversized' })
  const [header, ...rest] = await ask(fetcher, 'http://a.test/30.png')
  assert.deepEqual(header, {
    kind: 'resource',
    handle: 'http://a.test/30.png',
    url: 'http://a.test/30.png',
    status: 'oversized',
  })
  assert.equal(rest.length, 0)

  const raised = await setup({ resourceBytes: 100 * MIB })
  raised.load({ requestId: '1', url: 'http://a.test/70.png', dataLength: 70 * MIB })
  assert.deepEqual(await raised.fetcher.outcomeOf('http://a.test/70.png'), {
    kind: 'miss',
    reason: 'too-large-for-load',
  })
  assert.equal(reads.length + raised.reads.length, 0)
  await fetcher.stop()
  await raised.fetcher.stop()
})

test('the read limit keeps one reply under the client message limit', () => {
  const limits = { resourceBytes: 100 * MIB, messageChars: 31 * MIB }
  // Base64 takes four characters for three bytes; text may take six characters for one.
  assert.ok(loadReadLimit({ mimeType: 'image/png' }, limits) <= Math.floor((31 * MIB * 3) / 4))
  assert.ok(loadReadLimit({ mimeType: 'image/png' }, limits) > 23 * MIB)
  assert.ok(loadReadLimit({ mimeType: 'text/css' }, limits) <= Math.floor((31 * MIB) / 6))
  assert.ok(loadReadLimit({ mimeType: undefined }, limits) <= Math.floor((31 * MIB) / 6))
  assert.equal(
    loadReadLimit({ mimeType: 'image/png' }, { resourceBytes: 100 * MIB, messageChars: 500 * MIB }),
    MAX_LOAD_READ_BYTES,
  )
})

test('a body that would not fit in a message is not asked for, whichever limit is the short one', async () => {
  for (const [options, clientOptions] of [
    [{}, { maxMessageChars: 1 * MIB }],
    [{ maxMessageChars: 1 * MIB }, {}],
  ] as const) {
    const { fetcher, reads, load } = await setup(options, clientOptions)
    load({ requestId: '1', url: 'http://a.test/big.png', dataLength: 2 * MIB })
    assert.deepEqual(await fetcher.outcomeOf('http://a.test/big.png'), {
      kind: 'miss',
      reason: 'too-large-for-load',
    })
    assert.equal(reads.length, 0)
    await fetcher.stop()
  }
})

test('a request without a size is a miss, because its body could be of any size', async () => {
  const { fetcher, reads, load } = await setup()
  load({ requestId: '1', url: 'http://a.test/cached.png' })
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/cached.png'), {
    kind: 'miss',
    reason: 'size-unknown',
  })
  assert.equal(reads.length, 0)
  await fetcher.stop()
})

test('data and blob addresses are not network resources; an address nobody asked for was never requested', async () => {
  const { fetcher } = await setup()
  for (const url of ['data:image/png;base64,AAAA', 'blob:http://a.test/uuid']) {
    assert.deepEqual(await fetcher.outcomeOf(url), { kind: 'miss', reason: 'not-network' }, url)
  }
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/never.png'), {
    kind: 'miss',
    reason: 'not-requested',
  })
  await fetcher.stop()
})

test('a request that failed is failed, and one that Chrome or a policy blocked is blocked', async () => {
  const { fetcher, load } = await setup()
  load({
    requestId: '1',
    url: 'http://a.test/down.png',
    failedWith: { errorText: 'net::ERR_CONNECTION_REFUSED' },
  })
  load({
    requestId: '2',
    url: 'http://a.test/csp.png',
    failedWith: { errorText: 'net::ERR_BLOCKED_BY_CSP', blockedReason: 'csp' },
  })
  load({
    requestId: '3',
    url: 'http://a.test/client.png',
    failedWith: { errorText: 'net::ERR_BLOCKED_BY_CLIENT' },
  })
  load({
    requestId: '4',
    url: 'http://a.test/private.png',
    failedWith: { errorText: 'net::ERR_SOCKS_CONNECTION_FAILED' },
  })
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/down.png'), { kind: 'failed' })
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/csp.png'), { kind: 'blocked' })
  // The egress proxy refused the tunnel for a private address.
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/private.png'), { kind: 'blocked' })
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/client.png'), { kind: 'blocked' })
  const [header] = await ask(fetcher, 'http://a.test/down.png')
  assert.equal(header?.kind === 'resource' && header.status, 'failed')
  assert.equal(JSON.stringify(header).includes('ERR_'), false, 'the error text is not stored')
  await fetcher.stop()
})

test('scripts, documents and a request that is still pending are not read', async () => {
  const { fetcher, reads, send, load } = await setup()
  load({
    requestId: '1',
    url: 'http://a.test/app.js',
    type: 'Script',
    mimeType: 'text/javascript',
    dataLength: 5,
  })
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/app.js'), {
    kind: 'miss',
    reason: 'not-read-type',
  })
  send('page', '2', 'http://a.test/slow.png')
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/slow.png'), {
    kind: 'miss',
    reason: 'unfinished',
  })
  assert.equal(reads.length, 0)
  await fetcher.stop()
})

test('an address is found by its first address, its final one and any frame', async () => {
  const { fetcher, bodies, emit, send, finish } = await setup()
  const sent = bytesOf(40)
  bodies.set('1', { result: { body: base64Of(sent), base64Encoded: true } })
  send('page', '1', 'http://a.test/old.png', { frameId: 'inner' })
  emit('page', 'requestWillBeSent', {
    requestId: '1',
    request: { url: 'http://a.test/new.png', method: 'GET' },
    redirectResponse: { url: 'http://a.test/old.png', status: 302 },
    frameId: 'inner',
    type: 'Image',
  })
  emit('page', 'responseReceived', {
    requestId: '1',
    type: 'Image',
    response: { status: 200, mimeType: 'image/png' },
  })
  emit('page', 'dataReceived', { requestId: '1', dataLength: 40 })
  finish('page', '1')
  for (const url of ['http://a.test/old.png', 'http://a.test/new.png']) {
    const items = await ask(fetcher, url)
    assert.deepEqual(joined(items), Buffer.from(sent), url)
  }
  await fetcher.stop()
})

test('the body is read on the session that ended the request, and once', async () => {
  const { fetcher, bodies, reads, emit, send, finish } = await setup()
  bodies.set('1', { result: { body: base64Of(bytesOf(8)), base64Encoded: true } })
  send('page', '1', 'http://a.test/w.png')
  emit('worker', 'responseReceived', {
    requestId: '1',
    type: 'Image',
    response: { status: 200, mimeType: 'image/png' },
  })
  emit('worker', 'dataReceived', { requestId: '1', dataLength: 8 })
  finish('worker', '1')
  await ask(fetcher, 'http://a.test/w.png')
  await ask(fetcher, 'http://a.test/w.png')
  assert.deepEqual(reads, [{ requestId: '1', sessionId: 'worker' }])
  await fetcher.stop()
})

test('a body is cut into chunks of 256 KiB; exactly one is last and the indexes ascend from 0', async () => {
  const { fetcher, bodies, load } = await setup()
  const size = 2 * RECORD_LIMITS.chunkBytes + 1
  const sent = bytesOf(size)
  bodies.set('1', { result: { body: base64Of(sent), base64Encoded: true } })
  load({ requestId: '1', url: 'http://a.test/big.png', dataLength: size })
  const items = await ask(fetcher, 'http://a.test/big.png')
  const chunks = items.filter((item) => item.kind === 'chunk')
  assert.deepEqual(
    chunks.map((chunk) => [chunk.index, chunk.data.length, chunk.last]),
    [
      [0, RECORD_LIMITS.chunkBytes, false],
      [1, RECORD_LIMITS.chunkBytes, false],
      [2, 1, true],
    ],
  )
  assert.deepEqual(joined(items), Buffer.from(sent))
  await fetcher.stop()
})

test('an abort between chunks rejects the stream, and no chunk is marked last by then', async () => {
  const { fetcher, bodies, load } = await setup()
  const size = 3 * RECORD_LIMITS.chunkBytes
  bodies.set('1', { result: { body: base64Of(bytesOf(size)), base64Encoded: true } })
  load({ requestId: '1', url: 'http://a.test/big.png', dataLength: size })
  const abort = new AbortController()
  const seen: CaptureItem[] = []
  await assert.rejects(
    async () => {
      for await (const item of fetcher.fetchResource(
        { url: 'http://a.test/big.png', frame: 0, kind: 'image' },
        abort.signal,
      )) {
        seen.push(item)
        if (item.kind === 'chunk') abort.abort()
      }
    },
    (error) => error instanceof PackmeinError && error.code === 'ABORTED',
  )
  assert.equal(seen.filter((item) => item.kind === 'chunk' && item.last).length, 0)
  await fetcher.stop()
})

test('a request that is not text is refused before anything is looked up', async () => {
  const { fetcher } = await setup()
  const hostile = [
    { url: 5, frame: 0, kind: 'image' },
    {
      get url(): string {
        throw new Error('no')
      },
      frame: 0,
      kind: 'image',
    },
    new Proxy({}, { get: () => Symbol('x') }),
  ]
  for (const request of hostile) {
    await assert.rejects(
      collect(fetcher.fetchResource(request as never)),
      (error) => error instanceof PackmeinError && error.code === 'INVALID_INPUT',
    )
  }
  await fetcher.stop()
})

test('once the eager budget is spent, later requests are deferred', async () => {
  const { fetcher, bodies, reads, load } = await setup({ eagerBudgetBytes: 150 })
  for (const id of ['1', '2']) {
    bodies.set(id, { result: { body: base64Of(bytesOf(100)), base64Encoded: true } })
    load({ requestId: id, url: `http://a.test/${id}.png`, dataLength: 100 })
  }
  assert.equal((await fetcher.outcomeOf('http://a.test/1.png')).kind, 'loaded')
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/2.png'), {
    kind: 'miss',
    reason: 'deferred',
  })
  assert.deepEqual(
    reads.map(({ requestId }) => requestId),
    ['1'],
  )
  await fetcher.stop()
})

test('a read that misses frees its share of the budget', async () => {
  const { fetcher, bodies, load } = await setup({ eagerBudgetBytes: 150 })
  load({ requestId: '1', url: 'http://a.test/missing.png', dataLength: 100 })
  assert.equal((await fetcher.outcomeOf('http://a.test/missing.png')).kind, 'miss')
  bodies.set('2', { result: { body: base64Of(bytesOf(100)), base64Encoded: true } })
  load({ requestId: '2', url: 'http://a.test/2.png', dataLength: 100 })
  assert.equal((await fetcher.outcomeOf('http://a.test/2.png')).kind, 'loaded')
  await fetcher.stop()
})

test('no more than parallelReads bodies are asked for at once', async () => {
  const release: Array<() => void> = []
  let asking = 0
  let most = 0
  const net = await startTable({}, ['page'], async (method) => {
    if (method !== 'Network.getResponseBody') return { result: {} }
    asking += 1
    most = Math.max(most, asking)
    await new Promise<void>((resolve) => release.push(resolve))
    asking -= 1
    return { result: { body: base64Of(bytesOf(3)), base64Encoded: true } }
  })
  const fetcher = createByteFetcher({ client: net.client, table: net.table, parallelReads: 2 })
  const outcomes: Array<Promise<{ kind: string }>> = []
  for (let index = 0; index < 5; index += 1) {
    const id = String(index)
    net.send('page', id, `http://a.test/${id}.png`)
    net.emit('page', 'responseReceived', {
      requestId: id,
      type: 'Image',
      response: { status: 200, mimeType: 'image/png' },
    })
    net.emit('page', 'dataReceived', { requestId: id, dataLength: 3 })
    net.finish('page', id)
    outcomes.push(fetcher.outcomeOf(`http://a.test/${id}.png`))
  }
  const everything = Promise.all(outcomes)
  // Each turn lets the waiting reads answer; `Promise.race` ends the loop when all have.
  while ((await Promise.race([everything, sleep(5).then(() => undefined)])) === undefined) {
    for (const resolve of release.splice(0)) resolve()
  }
  assert.equal(most, 2)
  await fetcher.stop()
})

test('stop discards what the fetcher stored in a spool of the caller and releases none of it', async () => {
  const inner = memorySpool()
  const calls: string[] = []
  const { fetcher, bodies, load } = await setup({
    spool: {
      ...inner,
      discard: async (handle) => {
        calls.push(`discard ${handle}`)
        await inner.discard(handle)
      },
      release: async () => {
        calls.push('release')
      },
    },
  })
  bodies.set('1', { result: { body: base64Of(bytesOf(4)), base64Encoded: true } })
  load({ requestId: '1', url: 'http://a.test/1.png', dataLength: 4 })
  await fetcher.outcomeOf('http://a.test/1.png')
  await fetcher.stop()
  assert.deepEqual(calls, [`discard ${FETCHER_KEY_PREFIX}1`])
})

test('a spool that fails fails the resource, not the capture', async () => {
  const failing = await setup({
    spool: {
      ...memorySpool(),
      write: async () => {
        throw new Error('disk full')
      },
    },
  })
  failing.bodies.set('1', { result: { body: base64Of(bytesOf(4)), base64Encoded: true } })
  failing.load({ requestId: '1', url: 'http://a.test/1.png', dataLength: 4 })
  await assert.rejects(ask(failing.fetcher, 'http://a.test/1.png'), /disk full/)
  await failing.fetcher.stop()
})

test('a request deferred while other reads held the budget is read when it is asked for again', async () => {
  const { fetcher, bodies, load } = await setup({ eagerBudgetBytes: 150 })
  // The first read is under way and holds 100 of the 150 bytes when the second request ends.
  load({ requestId: '1', url: 'http://a.test/a.png', dataLength: 100 })
  bodies.set('2', { result: { body: base64Of(bytesOf(100)), base64Encoded: true } })
  load({ requestId: '2', url: 'http://a.test/b.png', dataLength: 100 })
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/a.png'), {
    kind: 'miss',
    reason: 'read-failed',
  })
  assert.equal((await fetcher.outcomeOf('http://a.test/b.png')).kind, 'loaded')
  await fetcher.stop()
})

test('of two requests for one address, the one that gave bytes serves, else the latest miss', async () => {
  const { fetcher, bodies, load } = await setup()
  load({ requestId: '1', url: 'http://a.test/x.png', status: 404 })
  load({ requestId: '2', url: 'http://a.test/x.png', status: 304 })
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/x.png'), {
    kind: 'miss',
    reason: 'empty-304',
  })
  bodies.set('3', { result: { body: base64Of(bytesOf(4)), base64Encoded: true } })
  load({ requestId: '3', url: 'http://a.test/x.png', dataLength: 4 })
  load({ requestId: '4', url: 'http://a.test/x.png', status: 304 })
  assert.equal((await fetcher.outcomeOf('http://a.test/x.png')).kind, 'loaded')
  await fetcher.stop()
})

test('base64 decodes as Buffer does, and refuses what is not base64', () => {
  for (const size of [0, 1, 2, 3, 4, 5, 255, 256, 1000]) {
    const bytes = bytesOf(size)
    assert.deepEqual(decodeBase64(base64Of(bytes)), new Uint8Array(bytes), `${size} bytes`)
  }
  for (const bad of ['a', 'abc', 'ab=d', '=abc', 'ab!d', 'abéd', 'a===', 'QUJD\n', '=QUJ']) {
    assert.equal(decodeBase64(bad), undefined, JSON.stringify(bad))
  }
})

test('a hook call after stop is refused, not answered from a spool that was released', async () => {
  const { fetcher, bodies, load } = await setup()
  bodies.set('1', { result: { body: base64Of(bytesOf(4)), base64Encoded: true } })
  load({ requestId: '1', url: 'http://a.test/1.png', dataLength: 4 })
  await fetcher.stop()
  await assert.rejects(
    ask(fetcher, 'http://a.test/1.png'),
    (error) => error instanceof PackmeinError && error.code === 'ABORTED',
  )
  await assert.rejects(
    fetcher.outcomeOf('http://a.test/1.png'),
    (error) => error instanceof PackmeinError && error.code === 'ABORTED',
  )
})

test('a body that names a charset, or a stylesheet, is limited as text whatever its type says', () => {
  const limits = { resourceBytes: 100 * MIB, messageChars: 96 * MIB }
  const asText = Math.floor((96 * MIB - 4096) / 6)
  assert.equal(loadReadLimit({ mimeType: 'image/png', charset: 'utf-8' }, limits), asText)
  assert.equal(loadReadLimit({ mimeType: 'image/png', resourceType: 'Stylesheet' }, limits), asText)
  assert.ok(loadReadLimit({ mimeType: 'image/png', charset: '' }, limits) > asText)
})

test('text of a declared charset other than UTF-8 is a miss even when it is as long as the bytes', async () => {
  const { fetcher, bodies, load } = await setup()
  // The text is ASCII, so its UTF-8 length agrees with the bytes and only the declared charset can tell.
  bodies.set('1', { result: { body: 'abcd', base64Encoded: false } })
  load({
    requestId: '1',
    url: 'http://a.test/wide.css',
    type: 'Stylesheet',
    mimeType: 'text/css',
    charset: 'ISO-2022-JP',
    dataLength: 4,
  })
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/wide.css'), {
    kind: 'miss',
    reason: 'text-recoded',
  })
  await fetcher.stop()
})

test('a redirect that was not followed is failed, not served', async () => {
  const { fetcher, bodies, load } = await setup()
  bodies.set('1', { result: { body: 'moved', base64Encoded: false } })
  load({ requestId: '1', url: 'http://a.test/moved.png', status: 301, dataLength: 5 })
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/moved.png'), { kind: 'failed' })
  await fetcher.stop()
})

test('an abort while a read is under way rejects the stream at once', {
  timeout: 10_000,
}, async () => {
  const release: Array<() => void> = []
  const net = await startTable({}, ['page'], async (method) => {
    if (method === 'Network.getResponseBody') await new Promise<void>((done) => release.push(done))
    return { result: { body: base64Of(bytesOf(3)), base64Encoded: true } }
  })
  const fetcher = createByteFetcher({ client: net.client, table: net.table })
  net.send('page', '1', 'http://a.test/1.png')
  net.emit('page', 'responseReceived', {
    requestId: '1',
    type: 'Image',
    response: { status: 200, mimeType: 'image/png' },
  })
  net.emit('page', 'dataReceived', { requestId: '1', dataLength: 3 })
  net.finish('page', '1')
  const abort = new AbortController()
  const stream = collect(
    fetcher.fetchResource({ url: 'http://a.test/1.png', frame: 0, kind: 'image' }, abort.signal),
  )
  abort.abort()
  await assert.rejects(
    stream,
    (error) => error instanceof PackmeinError && error.code === 'ABORTED',
  )
  for (const done of release) done()
  await fetcher.stop()
})

test('pieces of a body whose write failed are discarded', async () => {
  const discarded: string[] = []
  const inner = memorySpool()
  const { fetcher, bodies, load } = await setup({
    spool: {
      ...inner,
      write: async (handle, index, data) => {
        if (index === 1) throw new Error('disk full')
        await inner.write(handle, index, data)
      },
      discard: async (handle) => {
        discarded.push(handle)
      },
    },
  })
  const size = RECORD_LIMITS.chunkBytes + 1
  bodies.set('1', { result: { body: base64Of(bytesOf(size)), base64Encoded: true } })
  load({ requestId: '1', url: 'http://a.test/1.png', dataLength: size })
  await assert.rejects(fetcher.outcomeOf('http://a.test/1.png'), /disk full/)
  assert.deepEqual(discarded, [`${FETCHER_KEY_PREFIX}1`])
  await fetcher.stop()
})
