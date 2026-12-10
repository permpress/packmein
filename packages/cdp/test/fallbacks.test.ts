import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { test } from 'node:test'
import { CdpError } from '../src/client.ts'
import { canRescue, fromNetwork, type Place, type RescueInput, rescue } from '../src/fallbacks.ts'
import { ancestorsInOrigin } from '../src/frame-ancestors.ts'
import { type CdpSession, createByteFetcher } from '../src/index.ts'
import { readStream } from '../src/io-stream.ts'
import { startTable } from './fake-network.ts'

const MIB = 1024 * 1024
const limits = { resourceBytes: MIB, messageChars: 32 * MIB }
const base64Of = (bytes: Uint8Array | string) => Buffer.from(bytes).toString('base64')

type Handler = (method: string, params: Record<string, unknown>) => unknown

/** A session that answers from `handler` and records the open stream handles: each `loadNetworkResource` opens one and `IO.close` closes one. */
function fakeSession(handler: Handler) {
  const calls: string[] = []
  const open = new Set<string>()
  const session: CdpSession = {
    sessionId: 'fake',
    on: () => () => {},
    async send(method, params, options) {
      calls.push(method)
      if (options?.signal?.aborted) throw options.signal.reason
      const answer = (await handler(method, (params ?? {}) as Record<string, unknown>)) as never
      const stream = (answer as { resource?: { stream?: unknown } } | undefined)?.resource?.stream
      if (typeof stream === 'string') open.add(stream)
      if (method === 'IO.close') open.delete((params as { handle: string }).handle)
      return answer
    },
  }
  return { session, calls, open }
}

/** `IO.read` pieces in order, then the end. A piece that is an Error fails the read. */
function streamOf(pieces: Array<string | Error>): Handler {
  let next = 0
  return (method) => {
    if (method !== 'IO.read') return {}
    const piece = pieces[next++]
    if (piece instanceof Error) throw piece
    return { data: base64Of(piece ?? ''), base64Encoded: true, eof: next >= pieces.length }
  }
}

const options = { maxBytes: MIB, messageChars: 32 * MIB }

test('a stream is read to its end, joined in order, and closed', async () => {
  const { session, calls, open } = fakeSession(streamOf(['ab', 'cd', 'e']))
  open.add('h')
  const result = await readStream(session, 'h', options)
  assert.deepEqual(result.kind === 'bytes' && Buffer.from(result.bytes).toString(), 'abcde')
  assert.deepEqual(open.size, 0)
  assert.equal(calls.at(-1), 'IO.close')
})

test('a stream that fails halfway is closed, nothing is returned and the error goes on', async () => {
  const { session, open } = fakeSession(streamOf(['ab', new CdpError('protocol', 'broken'), 'x']))
  open.add('h')
  await assert.rejects(readStream(session, 'h', options), /broken/)
  assert.equal(open.size, 0)
})

test('an abort during a stream closes it and rejects', async () => {
  const controller = new AbortController()
  const { session, open } = fakeSession((method) => {
    if (method === 'IO.read') {
      controller.abort(new Error('stopped'))
      return { data: base64Of('a'), base64Encoded: true, eof: false }
    }
    return {}
  })
  open.add('h')
  await assert.rejects(
    readStream(session, 'h', { ...options, signal: controller.signal }),
    /stopped/,
  )
  assert.equal(open.size, 0)
})

test('a stream over the limit stops reading, is closed and reports too-large', async () => {
  const { session, calls, open } = fakeSession(streamOf(['abc', 'def', 'ghi']))
  open.add('h')
  const result = await readStream(session, 'h', { ...options, maxBytes: 4 })
  assert.equal(result.kind, 'too-large')
  assert.equal(calls.filter((call) => call === 'IO.read').length, 2)
  assert.equal(open.size, 0)
})

test('a stream that never ends and never gives data is a failure, and is closed', async () => {
  const { session, open } = fakeSession((method) =>
    method === 'IO.read' ? { data: '', base64Encoded: true, eof: false } : {},
  )
  open.add('h')
  await assert.rejects(readStream(session, 'h', options), /no data/)
  assert.equal(open.size, 0)
})

function networkAnswer(resource: object, pieces: string[] = ['x']): Handler {
  const read = streamOf(pieces)
  return (method, params) =>
    method === 'Network.loadNetworkResource' ? { resource } : read(method, params)
}

const place = (session: CdpSession): Place => ({ session, frameId: 'f' })

test('a network read refuses an error status, a 206, a failure and an empty body, and closes every stream', async () => {
  const cases: Array<[string, object, string[]]> = [
    ['404', { success: true, httpStatusCode: 404, stream: 's' }, ['x']],
    ['206', { success: true, httpStatusCode: 206, stream: 's' }, ['x']],
    ['failure', { success: false, netError: -120, stream: 's' }, ['x']],
    ['empty', { success: true, httpStatusCode: 200, stream: 's' }, ['']],
  ]
  for (const [name, resource, pieces] of cases) {
    const { session, open } = fakeSession(networkAnswer(resource, pieces))
    const result = await fromNetwork(place(session), 'http://a.test/x', limits)
    assert.notEqual(result.kind, 'bytes', name)
    assert.equal(open.size, 0, `${name}: no stream stays open`)
  }
})

test('a network read serves a 204 with no body, and a body with its type', async () => {
  const none = fakeSession(networkAnswer({ success: true, httpStatusCode: 204, stream: 's' }, ['']))
  assert.equal((await fromNetwork(place(none.session), 'http://a.test/x', limits)).kind, 'bytes')
  const some = fakeSession(
    networkAnswer(
      {
        success: true,
        httpStatusCode: 200,
        stream: 's',
        headers: { 'Content-Type': 'image/png; x=1' },
      },
      ['ab'],
    ),
  )
  const result = await fromNetwork(place(some.session), 'http://a.test/x', limits)
  assert.equal(result.kind === 'bytes' && result.mediaType, 'image/png')
})

test('a network read of more than resourceBytes is oversized', async () => {
  const { session, open } = fakeSession(
    networkAnswer({ success: true, httpStatusCode: 200, stream: 's' }, ['abcd', 'efgh']),
  )
  const result = await fromNetwork(place(session), 'http://a.test/x', {
    ...limits,
    resourceBytes: 5,
  })
  assert.equal(result.kind, 'oversized')
  assert.equal(open.size, 0)
})

function input(session: CdpSession, overrides: Partial<RescueInput> = {}): RescueInput {
  return {
    url: 'http://a.test/x',
    reason: 'empty-304',
    owner: place(session),
    top: undefined,
    ancestors: async () => [],
    limits,
    ...overrides,
  }
}

/** The tree answer of Chrome for one resource of frame `f`; a missing size is the case of no `contentSize`. */
function resourceTree(contentSize: number | null) {
  return {
    frameTree: {
      frame: { id: 'f' },
      resources: [{ url: 'http://a.test/x', ...(contentSize === null ? {} : { contentSize }) }],
    },
  }
}

/** `size` is what Chrome reports for the resource: a small one by default, none for the unknown case. */
function content(reply: unknown, network?: object, size: number | null = 10): Handler {
  const read = streamOf(['net'])
  return (method, params) => {
    if (method === 'Page.getResourceTree') return resourceTree(size)
    if (method === 'Page.getResourceContent') {
      if (reply instanceof Error) throw reply
      return reply
    }
    if (method === 'Network.loadNetworkResource') return { resource: network ?? { success: false } }
    return read(method, params)
  }
}

const OK_STREAM = { success: true, httpStatusCode: 200, stream: 's' }

test('the content read serves binary bytes first, with via content', async () => {
  const { session, calls } = fakeSession(
    content({ content: base64Of('png'), base64Encoded: true }, OK_STREAM),
  )
  const result = await rescue(input(session))
  assert.equal(result.kind === 'bytes' && result.via, 'content')
  assert.equal(calls.includes('Network.loadNetworkResource'), false)
})

test('a text answer of the content read yields to the network read, and stands alone when the network fails', async () => {
  const withNetwork = fakeSession(content({ content: 'text', base64Encoded: false }, OK_STREAM))
  const first = await rescue(input(withNetwork.session))
  assert.equal(first.kind === 'bytes' && first.via, 'network')
  const alone = fakeSession(content({ content: 'text', base64Encoded: false }))
  const second = await rescue(input(alone.session))
  assert.equal(second.kind === 'bytes' && second.via, 'content')
  assert.equal(second.kind === 'bytes' && Buffer.from(second.bytes).toString(), 'text')
})

test('text-recoded and too-large-for-load go straight to the network read', async () => {
  for (const reason of ['text-recoded', 'too-large-for-load'] as const) {
    const { session, calls } = fakeSession(
      content({ content: base64Of('png'), base64Encoded: true }, OK_STREAM),
    )
    const result = await rescue(input(session, { reason }))
    assert.equal(result.kind === 'bytes' && result.via, 'network', reason)
    assert.equal(calls.includes('Page.getResourceContent'), false, reason)
  }
})

test('a resource that every method misses is none, and a method that throws a command error leaves the next to try', async () => {
  const { session, calls } = fakeSession(
    content(new CdpError('command', 'No resource with given URL found')),
  )
  assert.deepEqual(await rescue(input(session)), { kind: 'none' })
  assert.ok(calls.includes('Network.loadNetworkResource'))
})

test('a content answer over resourceBytes is oversized, and a closed client is not hidden', async () => {
  const big = fakeSession(content({ content: base64Of(Buffer.alloc(20)), base64Encoded: true }))
  assert.deepEqual(await rescue(input(big.session, { limits: { ...limits, resourceBytes: 10 } })), {
    kind: 'oversized',
  })
  const closed = fakeSession(content(new CdpError('closed', 'the connection closed')))
  await assert.rejects(rescue(input(closed.session)), /closed/)
})

test('a refused network read is retried once from the nearest ancestor', async () => {
  const frame = fakeSession(content(new CdpError('command', 'x'), { success: false }))
  const parent = fakeSession(content(new CdpError('command', 'x'), OK_STREAM))
  frame.session.send = async (method) => {
    if (method === 'Page.getResourceContent') throw new CdpError('command', 'gone')
    throw new CdpError('command', 'CSP violation')
  }
  const result = await rescue(
    input(frame.session, {
      ancestors: async () => [place(parent.session), place(parent.session)],
    }),
  )
  assert.equal(result.kind === 'bytes' && result.via, 'network')
  assert.equal(parent.calls.filter((call) => call === 'Network.loadNetworkResource').length, 1)
})

test('a blob is read only by the isolated-world fetch, never by the content or network read', () => {
  assert.equal(canRescue('blob:http://a.test/1', 'not-network'), true)
  assert.equal(canRescue('data:text/plain,a', 'not-network'), false)
  assert.equal(canRescue('http://a.test/x', 'failed' as never), false)
  assert.equal(canRescue('http://a.test/x', 'unfinished'), false)
  assert.equal(canRescue('http://a.test/x', 'empty-304'), true)
})

test('only a same-origin frame above the request counts as an ancestor, nearest first', async () => {
  const { client } = await startTable({}, ['page'])
  const tab = {
    page: {
      targetId: 'top',
      session: {
        sessionId: 'page',
        on: () => () => {},
        send: async () => ({ frameTree: { frame: { id: 'top', url: 'http://a.test/p' } } }),
      },
    },
    tree: {
      localFrames: () => [
        { frameId: 'mid', parentFrameId: 'top', url: 'http://a.test/m', sessionId: 'page' },
        { frameId: 'far', parentFrameId: 'mid', url: 'http://b.test/f', sessionId: 'page' },
        { frameId: 'leaf', parentFrameId: 'far', url: 'http://b.test/l', sessionId: 'page' },
      ],
      targets: () => [],
    },
  } as never
  const found = await ancestorsInOrigin(tab, client, 'leaf')
  assert.deepEqual(
    found.map(({ frameId }) => frameId),
    ['far'],
  )
  const fromMid = await ancestorsInOrigin(tab, client, 'mid')
  assert.deepEqual(
    fromMid.map(({ frameId }) => frameId),
    ['top'],
  )
})

type Net = Awaited<ReturnType<typeof startTable>>

/** The tree answer for the image of `loadImage`, which the fake table puts in frame `main`. */
function treeOfMainFrame(contentSize: number) {
  return {
    frameTree: {
      frame: { id: 'main' },
      resources: [{ url: 'http://a.test/x.png', contentSize }],
    },
  }
}

/** A 7-byte image whose request ended, as the table sees it. */
function loadImage(net: Net, requestId: string, url: string, status = 200) {
  net.send('page', requestId, url)
  net.emit('page', 'responseReceived', {
    requestId,
    type: 'Image',
    response: { status, mimeType: 'image/png' },
  })
  net.emit('page', 'dataReceived', { requestId, dataLength: 7 })
  net.finish('page', requestId)
}

test('the fetcher serves a miss from the content read, names the via and does not read twice', async () => {
  let contentReads = 0
  const net = await startTable({}, ['page'], (method) => {
    if (method === 'Network.getResponseBody') return { error: 'No data found' }
    if (method === 'Page.getResourceTree') return { result: treeOfMainFrame(7) }
    if (method === 'Page.getResourceContent') {
      contentReads += 1
      return { result: { content: base64Of('rescued'), base64Encoded: true } }
    }
    return { result: {} }
  })
  const fetcher = createByteFetcher({ client: net.client, table: net.table })
  loadImage(net, '1', 'http://a.test/x.png')
  const first = await fetcher.outcomeOf('http://a.test/x.png')
  const second = await fetcher.outcomeOf('http://a.test/x.png')
  assert.equal(first.kind === 'loaded' && first.via, 'content')
  assert.deepEqual(second, first)
  assert.equal(contentReads, 1)
  await fetcher.stop()
})

test('the fetcher leaves a failed rescue as the miss, and a 404 is not rescued', async () => {
  const methods: string[] = []
  const net = await startTable({}, ['page'], (method) => {
    methods.push(method)
    if (method === 'Network.getResponseBody') return { error: 'No data found' }
    if (method === 'Page.getResourceTree') return { result: treeOfMainFrame(7) }
    if (method === 'Page.getResourceContent') return { error: 'No resource with given URL found' }
    if (method === 'Network.loadNetworkResource')
      return { result: { resource: { success: false } } }
    return { result: {} }
  })
  const fetcher = createByteFetcher({ client: net.client, table: net.table })
  loadImage(net, '1', 'http://a.test/x.png')
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/x.png'), {
    kind: 'miss',
    reason: 'read-failed',
  })
  loadImage(net, '2', 'http://a.test/gone.png', 404)
  assert.deepEqual(await fetcher.outcomeOf('http://a.test/gone.png'), { kind: 'failed' })
  assert.equal(methods.filter((method) => method === 'Page.getResourceContent').length, 1)
  await fetcher.stop()
})

test('decoded text is used as the last resort only for UTF-8 or no charset', async () => {
  const latin1 = fakeSession(content({ content: 'text', base64Encoded: false }))
  assert.deepEqual(await rescue(input(latin1.session, { charset: 'iso-8859-1' })), { kind: 'none' })
  const utf8 = fakeSession(content({ content: 'text', base64Encoded: false }))
  const result = await rescue(input(utf8.session, { charset: 'UTF-8' }))
  assert.equal(result.kind === 'bytes' && result.via, 'content')
})

test('a 206 skips the content read, and a content read that Chrome says is large is left to the network read', async () => {
  const partial = fakeSession(content({ content: base64Of('png'), base64Encoded: true }, OK_STREAM))
  const first = await rescue(input(partial.session, { reason: 'partial-206' }))
  assert.equal(first.kind === 'bytes' && first.via, 'network')
  assert.equal(partial.calls.includes('Page.getResourceContent'), false)

  const large = fakeSession(
    content({ content: base64Of('png'), base64Encoded: true }, OK_STREAM, 10 * MIB),
  )
  const second = await rescue(input(large.session))
  assert.equal(second.kind === 'bytes' && second.via, 'network')
  assert.equal(large.calls.includes('Page.getResourceContent'), false)
})

test('a resource with no reported contentSize is read through the network, not the content read', async () => {
  for (const [name, reply] of [
    ['binary', { content: base64Of('png'), base64Encoded: true }],
    ['text', { content: 'text', base64Encoded: false }],
  ] as const) {
    const { session, calls } = fakeSession(content(reply, OK_STREAM, null))
    const result = await rescue(input(session, { reason: 'size-unknown' }))
    assert.equal(result.kind === 'bytes' && result.via, 'network', name)
    assert.equal(calls.includes('Page.getResourceContent'), false, name)
  }
})

test('a reported contentSize of 0 counts as unknown, so a revalidated 304 is read through the network', async () => {
  const { session, calls } = fakeSession(
    content({ content: base64Of('png'), base64Encoded: true }, OK_STREAM, 0),
  )
  const result = await rescue(input(session))
  assert.equal(result.kind === 'bytes' && result.via, 'network')
  assert.equal(calls.includes('Page.getResourceContent'), false)
})

test('a contentSize of 1 byte is known and keeps the content read', async () => {
  const { session } = fakeSession(
    content({ content: base64Of('png'), base64Encoded: true }, OK_STREAM, 1),
  )
  const result = await rescue(input(session))
  assert.equal(result.kind === 'bytes' && result.via, 'content')
})

test('a resource of unknown size stays failed when the network read fails', async () => {
  for (const size of [null, 0]) {
    const { session, calls } = fakeSession(
      content({ content: base64Of('png'), base64Encoded: true }, undefined, size),
    )
    assert.deepEqual(await rescue(input(session)), { kind: 'none' })
    assert.ok(calls.includes('Network.loadNetworkResource'))
    assert.equal(calls.includes('Page.getResourceContent'), false)
  }
})

test('a failed Page.getResourceTree call leaves the size unknown, so the network read is used', async () => {
  const { session, calls } = fakeSession((method, params) =>
    method === 'Page.getResourceTree'
      ? Promise.reject(new CdpError('command', 'no tree'))
      : content({ content: base64Of('png'), base64Encoded: true }, OK_STREAM)(method, params),
  )
  const result = await rescue(input(session))
  assert.equal(result.kind === 'bytes' && result.via, 'network')
  assert.equal(calls.includes('Page.getResourceContent'), false)
})

test('a network read that is aborted before its reply is used closes the stream and rejects', async () => {
  const controller = new AbortController()
  const { session, open } = fakeSession((method, params) => {
    if (method === 'Network.loadNetworkResource') {
      controller.abort(new Error('stopped'))
      return { resource: OK_STREAM }
    }
    return streamOf(['x'])(method, params)
  })
  await assert.rejects(
    fromNetwork(place(session), 'http://a.test/x', limits, controller.signal),
    /stopped/,
  )
  assert.equal(open.size, 0)
})

test('a status of 400 or more is a miss, not a refusal that another frame is asked about', async () => {
  const { session } = fakeSession(
    networkAnswer({ success: true, httpStatusCode: 404, stream: 's' }),
  )
  assert.deepEqual(await fromNetwork(place(session), 'http://a.test/x', limits), { kind: 'miss' })
})

test('a client that ended during a method is no miss: the failure goes on', async () => {
  const ended = new AbortController()
  const { session } = fakeSession((method) => {
    if (method === 'Page.getResourceTree') return resourceTree(10)
    if (method === 'Page.getResourceContent') {
      ended.abort()
      throw new CdpError('protocol', 'a message was over the limit')
    }
    return {}
  })
  await assert.rejects(rescue(input(session, { closed: ended.signal })), /over the limit/)
})

test('decoded text with no charset is used only when it is as long as what arrived, or plain ASCII', async () => {
  const latin1Text = fakeSession(content({ content: 'caf\u00e9', base64Encoded: false }))
  // The file had 4 bytes in Latin-1; the decoded text is 5 bytes in UTF-8.
  assert.deepEqual(await rescue(input(latin1Text.session, { decodedBytes: 4 })), { kind: 'none' })
  const unknownSize = fakeSession(content({ content: 'caf\u00e9', base64Encoded: false }))
  assert.deepEqual(await rescue(input(unknownSize.session)), { kind: 'none' })
  const sameSize = fakeSession(content({ content: 'caf\u00e9', base64Encoded: false }))
  const result = await rescue(input(sameSize.session, { decodedBytes: 5 }))
  assert.equal(result.kind === 'bytes' && result.via, 'content')
})

test('an error that is not a policy refusal is a miss and is not retried from an ancestor', async () => {
  const { session } = fakeSession((method) => {
    if (method === 'Network.loadNetworkResource') throw new CdpError('command', 'Frame not found')
    throw new CdpError('command', 'no content')
  })
  const parent = fakeSession(content(new CdpError('command', 'x'), OK_STREAM))
  const result = await rescue(input(session, { ancestors: async () => [place(parent.session)] }))
  assert.deepEqual(result, { kind: 'none' })
  assert.equal(parent.calls.length, 0)
})
