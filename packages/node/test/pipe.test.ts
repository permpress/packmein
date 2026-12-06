import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { CdpClient } from '@packmein/cdp'
import { PipeCloseError, pipeConnection } from '../src/index.ts'

/** Stands in for a browser process: the test writes what Chrome answers and reads what it is sent. */
function fakeBrowser() {
  const commands = new PassThrough()
  const answers = new PassThrough()
  const stderr = new PassThrough()
  const browser = Object.assign(new EventEmitter(), {
    stdio: [null, null, stderr, commands, answers],
    stderr,
  })
  return { browser: browser as unknown as ChildProcess, commands, answers, emitter: browser }
}

function collect(connection: ReturnType<typeof pipeConnection>) {
  const messages: string[] = []
  const closes: Array<Error | undefined> = []
  connection.onMessage((message) => messages.push(message))
  connection.onClose((reason) => closes.push(reason))
  return { messages, closes }
}

test('messages are split on NUL, several to a chunk, and a partial one waits', () => {
  const { browser, answers } = fakeBrowser()
  const { messages } = collect(pipeConnection(browser))
  answers.write('{"a":1}\0{"b":2}\0{"c"')
  answers.write(':3}\0')
  assert.deepEqual(messages, ['{"a":1}', '{"b":2}', '{"c":3}'])
})

test('a character split across two chunks is decoded whole', () => {
  const { browser, answers } = fakeBrowser()
  const { messages } = collect(pipeConnection(browser))
  const bytes = Buffer.from('"€ and 😀"\0')
  for (const cut of [2, 3, 10]) {
    answers.write(bytes.subarray(0, cut))
    answers.write(bytes.subarray(cut))
  }
  assert.deepEqual(messages, Array(3).fill('"€ and 😀"'))
})

test('a message of 90 MiB arrives whole in one call', () => {
  const { browser, answers } = fakeBrowser()
  const { messages } = collect(pipeConnection(browser))
  const piece = Buffer.alloc(1024 * 1024, 'a')
  for (let sent = 0; sent < 90; sent += 1) answers.write(piece)
  answers.write('\0')
  assert.equal(messages.length, 1)
  assert.equal(messages[0]?.length, 90 * 1024 * 1024)
})

test('a message over the byte limit closes the connection before it is joined', () => {
  const { browser, answers } = fakeBrowser()
  const connection = pipeConnection(browser, { maxMessageBytes: 100 })
  const { messages, closes } = collect(connection)
  answers.write('x'.repeat(60))
  answers.write('SECRET'.repeat(10))
  // Closed by the bytes alone: no NUL has arrived, so nothing was joined.
  assert.equal(closes.length, 1)
  answers.write('y\0{"after":1}\0')
  assert.deepEqual(messages, [])
  assert.equal(closes.length, 1)
  const reason = closes[0]
  assert.ok(reason instanceof PipeCloseError)
  assert.equal(reason.reason, 'message-too-large')
  assert.doesNotMatch(reason.message, /SECRET|xxx/)
  assert.throws(() => connection.send('{}'), /closed/)
})

test('the byte limit counts bytes, not characters', () => {
  const { browser, answers } = fakeBrowser()
  const { messages, closes } = collect(pipeConnection(browser, { maxMessageBytes: 10 }))
  answers.write(`${'€'.repeat(4)}\0`)
  assert.deepEqual(messages, [])
  assert.equal(closes.length, 1)
})

test('a message under the byte limit but over the client limit closes the client', async () => {
  const { browser, answers } = fakeBrowser()
  const connection = pipeConnection(browser, { maxMessageBytes: 1000 })
  const client = new CdpClient(connection, { maxMessageChars: 10 })
  const waiting = client.send('Browser.getVersion')
  answers.write(`${JSON.stringify({ id: 1, result: { filler: 'z'.repeat(50) } })}\0`)
  await assert.rejects(waiting, { kind: 'protocol' })
})

test('send writes the message and a NUL', async () => {
  const { browser, commands } = fakeBrowser()
  const written: Buffer[] = []
  commands.on('data', (chunk: Buffer) => written.push(chunk))
  const connection = pipeConnection(browser)
  connection.send('{"id":1}')
  connection.send('{"id":2}')
  await new Promise((done) => setImmediate(done))
  assert.equal(Buffer.concat(written).toString(), '{"id":1}\0{"id":2}\0')
})

test('the exit of the browser closes the connection with a reason and keeps its error output', () => {
  const { browser, emitter, answers } = fakeBrowser()
  const connection = pipeConnection(browser)
  const { closes } = collect(connection)
  emitter.stderr.write('it broke')
  emitter.emit('exit', 3, null)
  emitter.emit('close', 3, null)
  assert.equal(closes.length, 1)
  assert.equal((closes[0] as PipeCloseError).reason, 'browser-exited')
  assert.match(String(closes[0]?.message), /3/)
  assert.equal(connection.errorOutput(), 'it broke')
  assert.equal(answers.destroyed, true)
})

test('a process that could not be spawned closes the connection', () => {
  const { browser, emitter } = fakeBrowser()
  const { closes } = collect(pipeConnection(browser))
  emitter.emit('error', new Error('spawn ENOENT'))
  assert.equal((closes[0] as PipeCloseError).reason, 'spawn-failed')
})

test('close is idempotent and tells the listeners once, without a reason', () => {
  const { browser, emitter } = fakeBrowser()
  const connection = pipeConnection(browser)
  const { closes } = collect(connection)
  connection.close()
  connection.close()
  emitter.emit('exit', 0, null)
  emitter.emit('close', 0, null)
  assert.deepEqual(closes, [undefined])
})

test('a message listener that throws closes the connection and the host survives', () => {
  const { browser, answers } = fakeBrowser()
  const connection = pipeConnection(browser)
  const { closes, messages: seen } = collect(connection)
  connection.onMessage(() => {
    throw new Error('listener broke')
  })
  answers.write('{"a":1}\0{"b":2}\0')
  assert.equal((closes[0] as PipeCloseError).reason, 'listener-failed')
  assert.deepEqual(seen, ['{"a":1}'])
})

test('a close listener that throws does not stop the others', () => {
  const { browser } = fakeBrowser()
  const connection = pipeConnection(browser)
  connection.onClose(() => {
    throw new Error('listener broke')
  })
  const { closes } = collect(connection)
  connection.close()
  assert.equal(closes.length, 1)
})

test('a listener added after the close hears of it, even one that throws', async () => {
  const { browser, emitter } = fakeBrowser()
  const connection = pipeConnection(browser)
  emitter.emit('exit', 1, null)
  emitter.emit('close', 1, null)
  const reasons: unknown[] = []
  connection.onClose(() => {
    throw new Error('listener broke')
  })
  connection.onClose((reason) => reasons.push(reason))
  await new Promise((done) => setImmediate(done))
  assert.equal((reasons[0] as PipeCloseError).reason, 'browser-exited')
})

test('a byte limit that is not a whole number above 0 is INVALID_INPUT', () => {
  const { browser } = fakeBrowser()
  for (const maxMessageBytes of [0, -1, Number.NaN, 1.5, '9' as never]) {
    assert.throws(() => pipeConnection(browser, { maxMessageBytes }), { code: 'INVALID_INPUT' })
  }
})

test('the end of the pipe before the exit still reports the exit and the error output', async () => {
  const { browser, emitter, answers } = fakeBrowser()
  const connection = pipeConnection(browser)
  const { closes } = collect(connection)
  emitter.stderr.write('it broke')
  answers.end()
  await new Promise((done) => setImmediate(done))
  emitter.emit('exit', 3, null)
  emitter.emit('close', 3, null)
  assert.equal(closes.length, 1)
  assert.match(String(closes[0]?.message), /exited \(3\)/)
  assert.equal(connection.errorOutput(), 'it broke')
})

test('the end of the answer pipe closes the connection while the process lives', async () => {
  const { browser, answers } = fakeBrowser()
  const { closes } = collect(pipeConnection(browser))
  answers.end()
  await new Promise((done) => setTimeout(done, 700))
  assert.equal((closes[0] as PipeCloseError).reason, 'browser-exited')
})
