import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { CdpClient, NETWORK_BUFFER_LIMITS, RequestTable } from '../src/index.ts'
import { FakeConnection } from './fake-connection.ts'
import { startTable } from './fake-network.ts'

/** Quiet without help from the stuck rule, which would answer after `stuckMs` whatever is pending. */
async function quietSoon(table: RequestTable): Promise<void> {
  const timeout = new AbortController()
  const late = sleep(2000, undefined, { signal: timeout.signal }).then(() => {
    throw new Error('the table was not quiet')
  })
  try {
    await Promise.race([table.whenQuiet(10), late])
  } finally {
    timeout.abort()
    late.catch(() => {})
  }
}

test('watch turns Network on with the buffer limits, durable messages too', async () => {
  const { connection } = await startTable()
  const sent = connection.written.map((line) => JSON.parse(line) as Record<string, unknown>)
  assert.deepEqual(
    sent.map(({ method, params, sessionId }) => [method, params, sessionId]),
    [
      ['Network.enable', NETWORK_BUFFER_LIMITS, 'page'],
      ['Network.configureDurableMessages', NETWORK_BUFFER_LIMITS, 'page'],
    ],
  )
  assert.equal(NETWORK_BUFFER_LIMITS.maxTotalBufferSize, 2 ** 30)
  assert.equal(NETWORK_BUFFER_LIMITS.maxResourceBufferSize, 2 ** 29)
})

test('a request is followed from requestWillBeSent to loadingFinished', async () => {
  const { table, emit, send, finish } = await startTable()
  send('page', '1', 'http://a.test/x.png')
  emit('page', 'responseReceived', {
    requestId: '1',
    type: 'Image',
    response: { status: 200, mimeType: 'image/png' },
  })
  emit('page', 'dataReceived', { requestId: '1', dataLength: 30 })
  emit('page', 'dataReceived', { requestId: '1', dataLength: 12 })
  assert.equal(table.all()[0]?.state, 'pending')
  finish('page', '1', 25)
  const expected = {
    chain: ['http://a.test/x.png'],
    sessionId: 'page',
    requestId: '1',
    frameId: 'main',
    url: 'http://a.test/x.png',
    method: 'GET',
    resourceType: 'Image',
    status: 200,
    mimeType: 'image/png',
    encodedBytes: 25,
    decodedBytes: 42,
    fromCache: false,
    state: 'finished',
    failure: undefined,
    initiator: 'parser',
    longLived: false,
  }
  assert.equal(table.all().length, 1)
  const [record] = table.all()
  for (const [field, value] of Object.entries(expected)) {
    assert.deepEqual(record?.[field as keyof typeof expected], value, field)
  }
})

test('a two-hop redirect is one record with a chain of three and the last status', async () => {
  const { table, emit, send, finish } = await startTable()
  send('page', '1', 'http://a.test/one')
  send('page', '1', 'http://a.test/two', { redirectResponse: { status: 302 } })
  emit('page', 'dataReceived', { requestId: '1', dataLength: 5 })
  send('page', '1', 'http://a.test/three', { redirectResponse: { status: 301 } })
  emit('page', 'responseReceived', { requestId: '1', response: { status: 200 } })
  finish('page', '1')
  assert.equal(table.all().length, 1)
  const [record] = table.all()
  assert.deepEqual(record?.chain, ['http://a.test/one', 'http://a.test/two', 'http://a.test/three'])
  assert.equal(record?.url, 'http://a.test/three')
  assert.equal(record?.status, 200)
  assert.equal(record?.decodedBytes, 0, 'bytes of a redirect response are not the final body')
  assert.equal(table.byUrl('http://a.test/one').length, 1, 'found by its first address')
  assert.equal(table.byUrl('http://a.test/three').length, 1)
})

test('a request that starts on the page and ends on a worker session is one record', async () => {
  const { table, emit, send, finish } = await startTable({}, ['page', 'worker'])
  send('page', '7', 'http://a.test/data.json', { type: 'Fetch' })
  send('worker', '7', 'http://a.test/data.json', { type: 'Fetch' })
  emit('worker', 'responseReceived', { requestId: '7', response: { status: 200 } })
  finish('worker', '7')
  const [record] = table.all()
  assert.equal(table.all().length, 1)
  assert.equal(record?.sessionId, 'page')
  assert.equal(record?.state, 'finished')
  assert.equal(table.byUrl('http://a.test/data.json').length, 1)
})

test('an end that arrives on another session links to the only pending request with that id', async () => {
  const { table, finish, send } = await startTable({}, ['page', 'worker'])
  send('page', '7', 'http://a.test/x')
  finish('worker', '7')
  assert.equal(table.all()[0]?.state, 'finished')
})

test('an id that two pending requests share is not guessed', async () => {
  const { table, finish, send } = await startTable({}, ['page', 'frame', 'worker'])
  send('page', '7', 'http://a.test/one')
  send('frame', '7', 'http://a.test/two')
  assert.equal(table.all().length, 2, 'different addresses are different requests')
  finish('worker', '7')
  assert.deepEqual(
    table.all().map(({ state }) => state),
    ['pending', 'pending'],
  )
  assert.equal(table.ignoredEvents, 1)
})

test('a blocked request failed, kept its reason and is not pending', async () => {
  const { table, emit, send } = await startTable({ stuckMs: 60_000 })
  send('page', '1', 'http://a.test/ad.js', { type: 'Script' })
  emit('page', 'loadingFailed', {
    requestId: '1',
    errorText: 'net::ERR_BLOCKED_BY_CLIENT',
    blockedReason: 'csp',
  })
  const [record] = table.all()
  assert.equal(record?.state, 'failed')
  assert.deepEqual(record?.failure, {
    errorText: 'net::ERR_BLOCKED_BY_CLIENT',
    blockedReason: 'csp',
  })
  await quietSoon(table)
})

test('a cache hit is marked, by the event and by the response', async () => {
  const { table, emit, send, finish } = await startTable()
  send('page', '1', 'http://a.test/i.png')
  emit('page', 'requestServedFromCache', { requestId: '1' })
  finish('page', '1', 0)
  send('page', '2', 'http://a.test/j.png')
  emit('page', 'responseReceived', {
    requestId: '2',
    response: { status: 200, fromDiskCache: true },
  })
  send('page', '3', 'http://a.test/k.png')
  emit('page', 'responseReceived', { requestId: '3', response: { status: 304 } })
  assert.deepEqual(
    table.all().map(({ fromCache }) => fromCache),
    [true, true, false],
  )
  assert.equal(table.all()[2]?.status, 304)
})

test('data and blob addresses are recorded with their scheme', async () => {
  const { table, send, finish } = await startTable()
  send('page', '1', 'data:image/png;base64,AAAA')
  send('page', '2', 'blob:http://a.test/0000-1111')
  finish('page', '1')
  finish('page', '2')
  assert.deepEqual(
    table.all().map(({ url }) => url.slice(0, 5)),
    ['data:', 'blob:'],
  )
})

test('a very long data address is cut, never matched, and the table keeps no body', async () => {
  const { table, send } = await startTable()
  send('page', '1', `data:text/plain,${'a'.repeat(100_000)}`)
  assert.equal(table.all()[0]?.url.length, 64 * 1024)
  assert.deepEqual(
    table.byUrl(`data:text/plain,${'a'.repeat(100_000)}`),
    [],
    'a cut address is never matched',
  )
})

test('a WebSocket and an event stream that stay open do not hold up quiet', async () => {
  const { table, emit, send } = await startTable({ stuckMs: 60_000 })
  emit('page', 'webSocketCreated', { requestId: 'ws', url: 'ws://a.test/socket' })
  send('page', 'es', 'http://a.test/events', { type: 'EventSource' })
  assert.equal(table.byUrl('ws://a.test/socket')[0]?.resourceType, 'WebSocket')
  await quietSoon(table)
  emit('page', 'webSocketClosed', { requestId: 'ws' })
  assert.equal(table.byUrl('ws://a.test/socket')[0]?.state, 'finished')
})

test('whenQuiet waits for a pending request and then for the quiet time', async () => {
  const { table, send, finish } = await startTable()
  send('page', '1', 'http://a.test/slow')
  let quiet = false
  const waiting = table.whenQuiet(40).then(() => {
    quiet = true
  })
  await sleep(100)
  assert.equal(quiet, false, 'a request is still pending')
  const endedAt = performance.now()
  finish('page', '1')
  await waiting
  assert.ok(performance.now() - endedAt >= 35, 'the quiet time ran from the last event')
})

test('a request that has been pending past stuckMs is listed and does not block quiet', async () => {
  const { table, send } = await startTable({ stuckMs: 50 })
  send('page', '1', 'http://a.test/hung')
  assert.deepEqual(table.stuck(), [])
  await table.whenQuiet(10)
  assert.deepEqual(
    table.stuck().map(({ url }) => url),
    ['http://a.test/hung'],
  )
  assert.equal(table.all()[0]?.state, 'pending')
})

test('a response that keeps sending data is stuck all the same, so quiet cannot wait for ever', {
  timeout: 5000,
}, async () => {
  const { table, emit, send } = await startTable({ stuckMs: 60 })
  send('page', '1', 'http://a.test/stream', { type: 'Fetch' })
  for (let step = 0; step < 5; step += 1) {
    await sleep(25)
    emit('page', 'dataReceived', { requestId: '1', dataLength: 1 })
  }
  assert.equal(table.stuck().length, 1)
  await table.whenQuiet(10)
})

test('a redirect that Chrome reports on another session joins the request it came from', async () => {
  const { table, emit, send, finish } = await startTable({}, ['page', 'worker'])
  send('page', 'X', 'http://a.test/w.js')
  send('worker', 'X', 'http://a.test/w2.js', {
    redirectResponse: { url: 'http://a.test/w.js', status: 302 },
  })
  emit('worker', 'responseReceived', { requestId: 'X', response: { status: 200 } })
  finish('worker', 'X')
  assert.equal(table.all().length, 1)
  assert.deepEqual(table.all()[0]?.chain, ['http://a.test/w.js', 'http://a.test/w2.js'])
  assert.equal(table.all()[0]?.state, 'finished')
})

test('two addresses that share a very long start are two requests, also across sessions', async () => {
  const { table, send } = await startTable({}, ['page', 'worker'])
  const start = `http://a.test/x?${'a'.repeat(70_000)}`
  send('page', '1', `${start}&v=1`)
  send('worker', '1', `${start}&v=2`)
  assert.equal(table.all().length, 2)
  assert.deepEqual(table.byUrl(`${start}&v=1`), [])
})

test('a redirect from a very long address on another session joins by its id', async () => {
  const { table, send } = await startTable({}, ['page', 'worker'])
  send('page', 'X', `http://a.test/x?${'a'.repeat(70_000)}`)
  send('worker', 'X', 'http://a.test/next', {
    redirectResponse: { url: `http://a.test/x?${'a'.repeat(70_000)}`, status: 302 },
  })
  assert.equal(table.all().length, 1)
  assert.equal(table.all()[0]?.url, 'http://a.test/next')
})

test('a chain stops at 32 addresses and the record still shows the address now', async () => {
  const { table, send } = await startTable()
  send('page', '1', 'http://a.test/0')
  for (let hop = 1; hop <= 40; hop += 1) {
    send('page', '1', `http://a.test/${hop}`, { redirectResponse: { status: 302 } })
  }
  assert.equal(table.all()[0]?.chain.length, 32)
  assert.equal(table.all()[0]?.url, 'http://a.test/40')
})

test('a redirect clears what the earlier hop said about the cache', async () => {
  const { table, emit, send } = await startTable()
  send('page', '1', 'http://a.test/old')
  emit('page', 'requestServedFromCache', { requestId: '1' })
  send('page', '1', 'http://a.test/new', { redirectResponse: { status: 301 } })
  assert.equal(table.all()[0]?.fromCache, false)
})

test('words of Chrome are cut, so that a page cannot make the table hold megabytes', async () => {
  const { table, emit, send } = await startTable()
  send('page', '1', 'http://a.test/x', {
    request: { url: 'http://a.test/x', method: 'M'.repeat(1_000_000) },
  })
  emit('page', 'responseReceived', {
    requestId: '1',
    response: { mimeType: 'x'.repeat(1_000_000) },
  })
  assert.ok((table.all()[0]?.method.length ?? 0) <= 256)
  assert.ok((table.all()[0]?.mimeType?.length ?? 0) <= 256)
})

test('many hung requests do not make each event cost a walk over all of them', async () => {
  const { table, send, finish } = await startTable({ stuckMs: 60_000 })
  const waiting = table.whenQuiet(10).catch(() => {})
  const started = performance.now()
  for (let id = 0; id < 30_000; id += 1) send('page', String(id), `http://a.test/${id}`)
  for (let id = 0; id < 30_000; id += 1) finish('page', String(id))
  assert.ok(performance.now() - started < 5000, 'events took too long with a waiter')
  table.stop()
  await waiting
})

test('what a session that went away still had pending is failed, and it is no longer watched', async () => {
  const { client, table, send, emit } = await startTable({ stuckMs: 60_000 })
  const gone = new AbortController()
  await table.watch(client.session('frame'), gone.signal)
  send('page', '1', 'http://a.test/kept')
  send('frame', '2', 'http://a.test/lost')
  gone.abort()
  const [kept, lost] = table.all()
  assert.equal(kept?.state, 'pending')
  assert.equal(lost?.state, 'failed')
  assert.equal(lost?.failure?.errorText, 'the session ended')
  emit('frame', 'loadingFinished', { requestId: '2' })
  assert.equal(table.ignoredEvents, 1, 'a session that left is no longer watched')
})

test('stop settles a wait for quiet instead of reporting quiet', async () => {
  const { table, send } = await startTable({ stuckMs: 60_000 })
  send('page', '1', 'http://a.test/slow')
  const waiting = table.whenQuiet(10)
  table.stop()
  await assert.rejects(waiting, { kind: 'closed' })
})

test('whenQuiet rejects with the reason of an aborted signal and of a closed client', async () => {
  const { table, send, connection } = await startTable()
  send('page', '1', 'http://a.test/slow')
  const controller = new AbortController()
  const aborted = table.whenQuiet(10, controller.signal)
  controller.abort(new Error('enough'))
  await assert.rejects(aborted, /enough/)
  const ended = table.whenQuiet(10)
  connection.end(new Error('chrome left'))
  await assert.rejects(ended, /chrome left/)
})

test('whenQuiet refuses a quiet time that is not a number', async () => {
  const { table } = await startTable()
  await assert.rejects(table.whenQuiet(Number.NaN), { code: 'INVALID_INPUT' })
  await assert.rejects(table.whenQuiet(-1), { code: 'INVALID_INPUT' })
})

test('lookups by frame and by url and frame', async () => {
  const { table, send } = await startTable()
  send('page', '1', 'http://a.test/x.png', { frameId: 'main' })
  send('page', '2', 'http://a.test/x.png', { frameId: 'child' })
  send('page', '3', 'http://a.test/y.png', { frameId: 'child' })
  assert.equal(table.forFrame('child').length, 2)
  assert.equal(table.byUrl('http://a.test/x.png').length, 2)
  assert.equal(
    table.byUrl('http://a.test/x.png', 'child').map(({ requestId }) => requestId)[0],
    '2',
  )
})

test('the table stops at maxRecords and says it was cut, but still follows what it holds', async () => {
  const { table, send, finish } = await startTable()
  for (let id = 0; id < 60_000; id += 1) send('page', String(id), `http://a.test/${id}`)
  assert.equal(table.all().length, 50_000)
  assert.equal(table.truncated, true)
  finish('page', '0')
  assert.equal(table.all()[0]?.state, 'finished')
  assert.equal(table.ignoredEvents, 0, 'no event followed a request that was dropped')
})

test('events of a session the table does not watch are counted and dropped', async () => {
  const { table, send, emit } = await startTable()
  send('stranger', '1', 'http://a.test/x')
  emit('stranger', 'loadingFinished', { requestId: '1' })
  assert.equal(table.all().length, 0)
  assert.equal(table.ignoredEvents, 2)
})

test('events with the wrong shape never throw and are not recorded', async () => {
  const { table, connection, emit } = await startTable()
  const hostile = [
    {},
    { requestId: 5 },
    { requestId: '1', request: 'x' },
    { requestId: '1', request: { url: 7 } },
    { requestId: '1', request: { url: 'http://a.test/' }, frameId: {}, type: [], initiator: 3 },
  ]
  for (const params of hostile) emit('page', 'requestWillBeSent', params)
  emit('page', 'responseReceived', { requestId: '1', response: 'nope' })
  emit('page', 'dataReceived', { requestId: '1', dataLength: 'big' })
  emit('page', 'loadingFinished', { requestId: '1', encodedDataLength: -5 })
  connection.receive({ method: 'Network.loadingFinished', sessionId: 'page' })
  connection.receive({ method: 'Network.loadingFinished', params: null, sessionId: 'page' })
  const [record] = table.all()
  assert.equal(table.all().length, 1)
  assert.equal(record?.frameId, undefined)
  assert.equal(record?.decodedBytes, 0)
  assert.equal(record?.encodedBytes, 0)
  assert.equal(record?.state, 'finished')
})

test('two tables on one client each see only their own sessions', async () => {
  const connection = new FakeConnection()
  const client = new CdpClient(connection)
  connection.onWrite = () => {
    const { id } = JSON.parse(connection.written.at(-1) as string) as { id: number }
    connection.receive({ id, result: {} })
  }
  const first = new RequestTable(client)
  const second = new RequestTable(client)
  await first.watch(client.session('one'))
  await second.watch(client.session('two'))
  const request = { requestId: '1', request: { url: 'http://a.test/' } }
  connection.receive({ method: 'Network.requestWillBeSent', params: request, sessionId: 'one' })
  connection.receive({ method: 'Network.requestWillBeSent', params: request, sessionId: 'two' })
  assert.equal(first.all().length, 1)
  assert.equal(second.all().length, 1)
  assert.equal(first.all()[0]?.sessionId, 'one')
  assert.equal(second.all()[0]?.sessionId, 'two')
})

test('stop ends the listening and keeps the records', async () => {
  const { table, send } = await startTable()
  send('page', '1', 'http://a.test/x')
  table.stop()
  send('page', '2', 'http://a.test/y')
  assert.equal(table.all().length, 1)
})

test('maxRecords and stuckMs must make sense', async () => {
  const client = new CdpClient(new FakeConnection())
  assert.throws(() => new RequestTable(client, { maxRecords: 0 }), { code: 'INVALID_INPUT' })
  assert.throws(() => new RequestTable(client, { stuckMs: Number.NaN }), { code: 'INVALID_INPUT' })
})

test('onEnded reports each request once, as it finishes or fails, with the session of its last event', async () => {
  const { table, emit, send, finish } = await startTable({}, ['page', 'worker'])
  const ended: Array<[string, string, string]> = []
  table.onEnded((record) => ended.push([record.url, record.state, record.lastSessionId]))
  send('page', '1', 'http://a.test/one.png')
  send('page', '2', 'http://a.test/two.png')
  emit('page', 'loadingFailed', { requestId: '2', errorText: 'net::ERR_FAILED' })
  assert.deepEqual(ended, [['http://a.test/two.png', 'failed', 'page']])
  emit('worker', 'responseReceived', { requestId: '1', response: { status: 200 } })
  finish('worker', '1')
  finish('worker', '1')
  assert.deepEqual(ended, [
    ['http://a.test/two.png', 'failed', 'page'],
    ['http://a.test/one.png', 'finished', 'worker'],
  ])
})

test('onEnded sees the size and the failure of the request, a listener that throws harms nothing, and the returned function removes it', async () => {
  const { table, emit, send, finish } = await startTable()
  const sizes: number[] = []
  table.onEnded(() => {
    throw new Error('a listener of the caller')
  })
  const remove = table.onEnded((record) => sizes.push(record.decodedBytes))
  send('page', '1', 'http://a.test/one.png')
  emit('page', 'dataReceived', { requestId: '1', dataLength: 123 })
  finish('page', '1')
  remove()
  send('page', '2', 'http://a.test/two.png')
  finish('page', '2')
  assert.deepEqual(sizes, [123])
  assert.equal(table.byUrl('http://a.test/two.png')[0]?.state, 'finished')
})
