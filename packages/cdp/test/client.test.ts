import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { test } from 'node:test'
import { PackmeinError } from '@packmein/core'
import {
  CdpClient,
  type CdpClientOptions,
  CdpError,
  type CdpEvent,
  memorySpool,
  pack,
  PackmeinError as ReexportedError,
} from '../src/index.ts'
import { FakeConnection } from './fake-connection.ts'

function open(options?: CdpClientOptions) {
  const connection = new FakeConnection()
  return { connection, client: new CdpClient(connection, options) }
}

function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => assert.fail('expected a rejection'),
    (error: unknown) => error,
  )
}

function assertCdpError(error: unknown, kind: CdpError['kind']): CdpError {
  assert.ok(error instanceof CdpError, `expected a CdpError, got ${String(error)}`)
  assert.equal(error.kind, kind)
  return error
}

test('two commands answered in reverse order each get their own result', async () => {
  const { connection, client } = open()
  const first = client.send('A.one')
  const second = client.send('B.two')
  assert.deepEqual(connection.sentIds, [1, 2])
  connection.receive({ id: 2, result: { name: 'second' } })
  connection.receive({ id: 1, result: { name: 'first' } })
  assert.deepEqual(await first, { name: 'first' })
  assert.deepEqual(await second, { name: 'second' })
})

test('a command is written with its method, params and session id', async () => {
  const { connection, client } = open()
  const reply = client.send('Page.enable', { a: 1 }, { sessionId: 's1' })
  assert.deepEqual(JSON.parse(connection.written[0] ?? ''), {
    id: 1,
    method: 'Page.enable',
    params: { a: 1 },
    sessionId: 's1',
  })
  connection.receive({ id: 1, result: {} })
  await reply
})

test('a reply with an error rejects with Chrome code and message', async () => {
  const { connection, client } = open()
  const reply = client.send('Bad.method')
  connection.receive({ id: 1, error: { code: -32601, message: 'not found' } })
  const error = assertCdpError(await rejection(reply), 'command')
  assert.equal(error.chromeCode, -32601)
  assert.equal(error.message, 'not found')
})

test('an error reply of the wrong shape still rejects the command', async () => {
  const { connection, client } = open()
  const reply = client.send('Bad.method')
  connection.receive({ id: 1, error: 'oops' })
  assertCdpError(await rejection(reply), 'command')
})

test('a long error message from Chrome is cut', async () => {
  const { connection, client } = open()
  const reply = client.send('Bad.method')
  connection.receive({ id: 1, error: { code: 1, message: 'x'.repeat(100_000) } })
  const error = assertCdpError(await rejection(reply), 'command')
  assert.ok(error.message.length <= 1000)
})

test('a command with no reply times out alone; the late reply is ignored and counted', async () => {
  const { connection, client } = open()
  const slow = client.send('Slow.call', {}, { timeoutMs: 5 })
  assertCdpError(await rejection(slow), 'timeout')
  assert.equal(client.closed.aborted, false)
  connection.receive({ id: 1, result: {} })
  assert.equal(client.unmatchedReplies, 1)
  const next = client.send('Next.call')
  connection.receive({ id: 2, result: { ok: true } })
  assert.deepEqual(await next, { ok: true })
})

test('a signal aborted before send rejects with its reason and writes nothing', async () => {
  const { connection, client } = open()
  const controller = new AbortController()
  const reason = new Error('stop')
  controller.abort(reason)
  assert.equal(await rejection(client.send('X.y', {}, { signal: controller.signal })), reason)
  assert.deepEqual(connection.written, [])
})

test('a signal aborted while waiting rejects with its reason; the late reply is ignored', async () => {
  const { connection, client } = open()
  const controller = new AbortController()
  const reply = client.send('X.y', {}, { signal: controller.signal })
  const reason = new Error('stop')
  controller.abort(reason)
  assert.equal(await rejection(reply), reason)
  connection.receive({ id: 1, result: {} })
  assert.equal(client.unmatchedReplies, 1)
  assert.equal(connection.written.length, 1)
})

test('replies for ids never sent, repeated, or of the wrong type are ignored and counted', async () => {
  const { connection, client } = open()
  const reply = client.send('A.b')
  connection.receive({ id: 99, result: {} })
  connection.receive({ id: '1', result: {} })
  connection.receive({ id: null })
  connection.receive({ id: 1, result: { n: 1 } })
  connection.receive({ id: 1, result: { n: 2 } })
  assert.deepEqual(await reply, { n: 1 })
  assert.equal(client.unmatchedReplies, 4)
  assert.equal(client.closed.aborted, false)
})

test('events arrive as sent, and a session gets only its own', () => {
  const { connection, client } = open()
  const all: CdpEvent[] = []
  const mine: CdpEvent[] = []
  client.on((event) => all.push(event))
  client.session('s1').on((event) => mine.push(event))
  connection.receive({ method: 'A.one', params: { n: 1 } })
  connection.receive({ method: 'A.two', params: { n: 2 }, sessionId: 's1' })
  connection.receive({ method: 'A.three', sessionId: 's2' })
  connection.receive({ method: 'A.four', sessionId: 7 })
  assert.deepEqual(all, [
    { method: 'A.one', params: { n: 1 } },
    { method: 'A.two', params: { n: 2 }, sessionId: 's1' },
    { method: 'A.three', params: undefined, sessionId: 's2' },
    { method: 'A.four', params: undefined },
  ])
  assert.deepEqual(mine, [{ method: 'A.two', params: { n: 2 }, sessionId: 's1' }])
})

test('a session fills in its id, and an unsubscribed listener hears nothing', async () => {
  const { connection, client } = open()
  const reply = client.session('s9').send('A.b', undefined, { timeoutMs: 1000 })
  assert.equal((JSON.parse(connection.written[0] ?? '') as { sessionId: string }).sessionId, 's9')
  connection.receive({ id: 1, result: 1 })
  assert.equal(await reply, 1)
  const heard: CdpEvent[] = []
  const stop = client.on((event) => heard.push(event))
  stop()
  connection.receive({ method: 'A.b' })
  assert.deepEqual(heard, [])
})

for (const [name, text] of [
  ['invalid JSON', '{"id": 1, '],
  ['a JSON array', '[1, 2]'],
  ['a number', '42'],
  ['null', 'null'],
] as const) {
  test(`${name} closes the client with a protocol error and rejects pending commands`, async () => {
    const { connection, client } = open()
    const pending = client.send('A.b')
    connection.receive(text)
    const error = assertCdpError(await rejection(pending), 'protocol')
    assert.ok(error.message.includes(JSON.stringify(text)))
    assert.equal(client.closed.reason, error)
    assert.equal(connection.closeCalls, 1)
    assert.equal(await rejection(client.send('C.d')), error)
  })
}

test('a bad message quotes only its first 200 characters', async () => {
  const { connection, client } = open()
  const pending = client.send('A.b')
  connection.receive(`[${'9'.repeat(5000)}`)
  const error = assertCdpError(await rejection(pending), 'protocol')
  assert.ok(error.message.length < 400)
})

test('a message over the limit closes the client and its text is not kept', async () => {
  const { connection, client } = open({ maxMessageChars: 100 })
  const pending = client.send('A.b')
  connection.receive(`{"id":1,"result":{"secret":"${'x'.repeat(200)}"}}`)
  const error = assertCdpError(await rejection(pending), 'protocol')
  assert.ok(!error.message.includes('secret'))
  assert.equal(connection.closeCalls, 1)
})

test('a message exactly at the limit is accepted', async () => {
  const text = '{"id":1,"result":{}}'
  const { connection, client } = open({ maxMessageChars: text.length })
  const reply = client.send('A.b')
  connection.receive(text)
  assert.deepEqual(await reply, {})
})

test('a connection that closes with an error rejects every pending command once', async () => {
  const { connection, client } = open()
  const first = client.send('A.b')
  const second = client.send('C.d')
  const failure = new Error('socket reset')
  connection.end(failure)
  connection.end(new Error('again'))
  assert.equal(await rejection(first), failure)
  assert.equal(await rejection(second), failure)
  assert.equal(client.closed.reason, failure)
  assert.equal(await rejection(client.send('E.f')), failure)
  assert.equal(connection.written.length, 2)
})

test('a connection that closes without a reason ends the client with a closed error', async () => {
  const { connection, client } = open()
  const pending = client.send('A.b')
  connection.end()
  assertCdpError(await rejection(pending), 'closed')
})

test('close rejects pending commands, closes the connection and ignores later messages', async () => {
  const { connection, client } = open()
  const pending = client.send('A.b')
  client.close()
  client.close()
  assertCdpError(await rejection(pending), 'closed')
  assert.equal(connection.closeCalls, 1)
  connection.receive({ id: 1, result: {} })
  connection.receive('not json')
  assert.equal(client.unmatchedReplies, 0)
  assertCdpError(await rejection(client.send('C.d')), 'closed')
})

test('a throwing listener does not stop the others or the reader', async () => {
  const errors: unknown[] = []
  const { connection, client } = open({ onListenerError: (error) => errors.push(error) })
  const heard: string[] = []
  const boom = new Error('boom')
  client.on(() => {
    throw boom
  })
  client.on((event) => heard.push(event.method))
  connection.receive({ method: 'A.b' })
  connection.receive({ method: 'C.d' })
  assert.deepEqual(heard, ['A.b', 'C.d'])
  assert.deepEqual(errors, [boom, boom])
  const reply = client.send('E.f')
  connection.receive({ id: 1, result: 1 })
  assert.equal(await reply, 1)
})

test('a throwing error handler and a listener that throws a non-error are survived', () => {
  const { connection, client } = open({
    onListenerError: () => {
      throw new Error('handler')
    },
  })
  client.on(() => {
    throw 'text'
  })
  connection.receive({ method: 'A.b' })
  assert.equal(client.closed.aborted, false)
})

test('a listener that unsubscribes while an event is delivered does not disturb the others', () => {
  const { connection, client } = open()
  const heard: string[] = []
  const stop = client.on(() => {
    stop()
    heard.push('first')
  })
  client.on(() => heard.push('second'))
  connection.receive({ method: 'A.b' })
  connection.receive({ method: 'A.b' })
  assert.deepEqual(heard, ['first', 'second', 'second'])
})

test('params that JSON cannot hold reject with INVALID_INPUT before writing', async () => {
  const { connection, client } = open()
  const cycle: Record<string, unknown> = {}
  cycle.self = cycle
  for (const params of [
    { n: 1n },
    cycle,
    {
      toJSON: () => {
        throw new Error('getter')
      },
    },
  ]) {
    const error = await rejection(client.send('A.b', params))
    assert.ok(error instanceof PackmeinError)
    assert.equal(error.code, 'INVALID_INPUT')
  }
  assert.deepEqual(connection.written, [])
  const reply = client.send('A.b')
  assert.equal(connection.sentIds.length, 1)
  connection.receive({ id: connection.sentIds[0], result: 1 })
  await reply
})

test('bad arguments are refused before anything is written', async () => {
  const { connection, client } = open()
  const refused = [
    client.send(5 as unknown as string),
    client.send('A.b', {}, { timeoutMs: 0 }),
    client.send('A.b', {}, { timeoutMs: Number.NaN }),
    client.send('A.b', {}, { timeoutMs: 2 ** 40 }),
  ]
  for (const attempt of refused) {
    const error = await rejection(attempt)
    assert.ok(error instanceof PackmeinError)
  }
  assert.deepEqual(connection.written, [])
  assert.throws(() => new CdpClient(new FakeConnection(), { maxMessageChars: 0 }), PackmeinError)
})

test('a connection whose send throws ends the client and rejects the command', async () => {
  const { connection, client } = open()
  const pending = client.send('A.b')
  connection.throwOnSend = new Error('pipe broken')
  const error = assertCdpError(await rejection(client.send('C.d')), 'closed')
  assert.equal((error.cause as Error).message, 'pipe broken')
  assert.equal(await rejection(pending), error)
  assert.equal(connection.closeCalls, 1)
})

test('answered commands release their abort listeners and timers', async () => {
  const { connection, client } = open()
  const controller = new AbortController()
  const replies = []
  for (let n = 0; n < 50; n += 1) {
    replies.push(client.send('A.b', {}, { timeoutMs: 60_000, signal: controller.signal }))
  }
  assert.equal(getEventListeners(controller.signal, 'abort').length, 50)
  for (const id of connection.sentIds) connection.receive({ id, result: {} })
  await Promise.all(replies)
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  controller.abort()
  assert.equal(client.unmatchedReplies, 0)
})

test('aborted commands are all rejected and their late replies counted', async () => {
  const { connection, client } = open()
  const controller = new AbortController()
  const outcomes = []
  for (let n = 0; n < 500; n += 1) {
    outcomes.push(rejection(client.send('A.b', {}, { signal: controller.signal })))
  }
  controller.abort(new Error('stop'))
  await Promise.all(outcomes)
  for (const id of connection.sentIds) connection.receive({ id, result: {} })
  assert.equal(client.unmatchedReplies, 500)
})

for (const [name, act] of [
  [
    'sends',
    (client: CdpClient) => void client.send('Inner.call', {}, { timeoutMs: 5 }).catch(() => {}),
  ],
  ['closes the client', (client: CdpClient) => client.close()],
] as const) {
  test(`params whose toJSON ${name} cannot reuse an id or skip a close`, async () => {
    const { connection, client } = open()
    const params = {
      toJSON: () => {
        act(client)
        return {}
      },
    }
    const outer = rejection(client.send('Outer.call', params, { timeoutMs: 50 }))
    const error = await outer
    if (name === 'sends') {
      assertCdpError(error, 'timeout')
      assert.equal(new Set(connection.sentIds).size, connection.sentIds.length)
    } else {
      assertCdpError(error, 'closed')
      assert.deepEqual(connection.written, [])
    }
  })
}

test('params whose toJSON aborts the signal reject with the abort reason', async () => {
  const { connection, client } = open()
  const controller = new AbortController()
  const reason = new Error('stop')
  const params = {
    toJSON: () => {
      controller.abort(reason)
      return {}
    },
  }
  assert.equal(await rejection(client.send('A.b', params, { signal: controller.signal })), reason)
  assert.deepEqual(connection.written, [])
})

test('a reply delivered from inside the write still reaches its command', async () => {
  const { connection, client } = open()
  connection.replyOnSend = { result: { early: true } }
  assert.deepEqual(await client.send('A.b'), { early: true })
  assert.equal(client.unmatchedReplies, 0)
})

test('a listener that sends during delivery inside a write gets its own id', async () => {
  const { connection, client } = open()
  let nested: Promise<unknown> | undefined
  client.on(() => {
    nested = client.send('C.d')
  })
  connection.onWrite = () => {
    connection.onWrite = undefined
    connection.receive({ method: 'A.event' })
  }
  const outer = client.send('A.b')
  assert.deepEqual(connection.sentIds, [1, 2])
  connection.receive({ id: 1, result: 'outer' })
  connection.receive({ id: 2, result: 'nested' })
  assert.equal(await outer, 'outer')
  assert.equal(await nested, 'nested')
})

test('a connection that closes inside the write rejects the command at once', async () => {
  const { connection, client } = open()
  const failure = new Error('gone')
  connection.onWrite = () => connection.end(failure)
  assert.equal(await rejection(client.send('A.b')), failure)
})

test('a signal aborted inside the write rejects with its reason', async () => {
  const { connection, client } = open()
  const controller = new AbortController()
  const reason = new Error('stop')
  connection.onWrite = () => controller.abort(reason)
  assert.equal(await rejection(client.send('A.b', {}, { signal: controller.signal })), reason)
})

test('a listener that closes the client stops delivery to the later ones', () => {
  const { connection, client } = open()
  const heard: string[] = []
  client.on(() => client.close())
  client.on((event) => heard.push(event.method))
  connection.receive({ method: 'A.b' })
  assert.deepEqual(heard, [])
})

test('a connection that closes itself from close() does not change the reason', async () => {
  const { connection, client } = open()
  connection.close = () => connection.end(new Error('echo'))
  const pending = client.send('A.b')
  connection.receive('not json')
  const error = assertCdpError(await rejection(pending), 'protocol')
  assert.equal(client.closed.reason, error)
})

test('the closed signal fires once', async () => {
  const { connection, client } = open()
  const pending = client.send('A.b')
  let fired = 0
  client.closed.addEventListener('abort', () => {
    fired += 1
  })
  connection.end(new Error('one'))
  connection.end(new Error('two'))
  await rejection(pending)
  assert.equal(fired, 1)
})

test('a message that is not text ends the client with a protocol error', () => {
  const { connection, client } = open()
  connection.receive(undefined)
  assertCdpError(client.closed.reason, 'protocol')
})

test('the names that node and cli need are re-exported from core', () => {
  assert.equal(ReexportedError, PackmeinError)
  assert.equal(typeof pack, 'function')
  assert.equal(typeof memorySpool, 'function')
})
