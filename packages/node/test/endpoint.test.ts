import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { CdpClient, PackmeinError } from '@packmein/cdp'
import {
  connectEndpoint,
  unsupportedForEndpoint,
  WebSocketCloseError,
  websocketConnection,
} from '../src/index.ts'
import { type FakeServer, startFakeChromeServer, startFakeServer } from './fake-websocket-server.ts'

const servers: FakeServer[] = []
after(() => Promise.all(servers.map((server) => server.stop())))

async function chromeServer(...args: Parameters<typeof startFakeChromeServer>) {
  const server = await startFakeChromeServer(...args)
  servers.push(server)
  return server
}

async function rejection(promise: Promise<unknown>): Promise<PackmeinError> {
  try {
    await promise
  } catch (error) {
    assert.ok(error instanceof PackmeinError, `not a PackmeinError: ${error}`)
    return error
  }
  throw new assert.AssertionError({ message: 'expected a rejection' })
}

function closeReasonsOf(connection: { onClose(listener: (reason?: Error) => void): void }) {
  const reasons: Array<Error | undefined> = []
  connection.onClose((reason) => reasons.push(reason))
  return reasons
}

/** Waits until `condition` holds, polling; fails after 5 s. */
async function settled(condition: () => boolean): Promise<void> {
  for (let waited = 0; !condition(); waited += 10) {
    assert.ok(waited < 5000, 'the condition never held')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test('connects, reads the version and drives the browser through a CdpClient', async () => {
  const server = await chromeServer('HeadlessChrome/158.0.8127.108')
  const { connection, version, close } = await connectEndpoint(server.url)
  try {
    assert.deepEqual(version, { name: 'HeadlessChrome', major: 158, full: '158.0.8127.108' })
    const client = new CdpClient(connection)
    assert.deepEqual(await client.send('Browser.getVersion'), {
      product: 'HeadlessChrome/158.0.8127.108',
    })
  } finally {
    await close()
  }
})

test('close ends the socket, never asks the browser to quit, and the browser takes another connection', async () => {
  const server = await chromeServer()
  const first = await connectEndpoint(server.url)
  await first.close()
  await first.close()
  assert.deepEqual(server.methods, ['Browser.getVersion'])
  assert.equal(server.clients[0]?.closeRequest?.code, 1005)
  const second = await connectEndpoint(server.url)
  assert.equal(second.version.major, 158)
  await second.close()
  assert.equal(server.methods.includes('Browser.close'), false)
})

test('a ws: address that is not on this machine is INVALID_INPUT and says to use wss:', async () => {
  const error = await rejection(
    connectEndpoint('ws://192.0.2.10:9222/devtools/browser/x?token=SECRET'),
  )
  assert.equal(error.code, 'INVALID_INPUT')
  assert.match(error.message, /wss:/)
  assert.match(error.message, /192\.0\.2\.10:9222/)
  assert.doesNotMatch(error.message, /SECRET|devtools/)
})

test('loopback names are accepted for ws:, and wss: is not refused for its scheme', async () => {
  for (const host of ['localhost', '127.0.0.1', '127.1', '[::1]']) {
    // Nothing listens on port 1, so the error is the connection's, not the address check's.
    const error = await rejection(
      connectEndpoint(`ws://${host}:1/devtools/browser/x`, { connectMs: 2000 }),
    )
    assert.equal(error.code, 'NO_BROWSER', host)
  }
  const remote = await rejection(
    connectEndpoint('wss://127.0.0.1:1/devtools/browser/x', { connectMs: 2000 }),
  )
  assert.equal(remote.code, 'NO_BROWSER')
})

test('names that only look like loopback are INVALID_INPUT for ws:', async () => {
  for (const host of ['localhost.evil.test', '127.0.0.1.nip.io', '0.0.0.0', '[::ffff:7f00:1]']) {
    const error = await rejection(connectEndpoint(`ws://${host}:1/devtools/browser/x`))
    assert.equal(error.code, 'INVALID_INPUT', host)
  }
})

test('an HTTP address or one without a path is INVALID_INPUT and says where to find the WebSocket address', async () => {
  for (const address of ['http://localhost:9222', 'ws://127.0.0.1:9222', 'ws://127.0.0.1:9222/']) {
    const error = await rejection(connectEndpoint(address))
    assert.equal(error.code, 'INVALID_INPUT', address)
    assert.match(error.message, /json\/version/, address)
  }
})

test('other schemes, text that is no address, and values that are no string are INVALID_INPUT', async () => {
  for (const address of [
    'ftp://127.0.0.1/x',
    'not an address',
    '',
    {},
    null,
    42,
    { toString: () => 'ws://127.0.0.1:1/x' },
  ]) {
    const error = await rejection(connectEndpoint(address as string))
    assert.equal(error.code, 'INVALID_INPUT', String(address))
  }
})

test('an address with a user name or a password is INVALID_INPUT and the secret is not printed', async () => {
  for (const address of [
    'ws://user:pass@127.0.0.1:9222/x',
    'wss://:hunter2@example.com/x',
    'ws://user@127.0.0.1/x',
  ]) {
    const error = await rejection(connectEndpoint(address))
    assert.equal(error.code, 'INVALID_INPUT')
    assert.doesNotMatch(error.message, /user:|pass@|hunter2|user@/)
  }
})

test('nothing listening is NO_BROWSER naming the origin, not the path or query', async () => {
  const server = await startFakeServer()
  const { port } = server
  await server.stop()
  const error = await rejection(
    connectEndpoint(`ws://127.0.0.1:${port}/devtools/browser/abc?token=SECRET`),
  )
  assert.equal(error.code, 'NO_BROWSER')
  assert.match(error.message, new RegExp(`ws://127.0.0.1:${port}`))
  assert.doesNotMatch(error.message, /SECRET|abc/)
})

test('a server that answers but is not Chrome is NO_BROWSER', async () => {
  for (const product of ['Gecko', 'Foo/158.0.1.2', 'Chrome/158', '', 'Chrome/158.0.1.2 extra']) {
    const server = await chromeServer(product)
    const error = await rejection(connectEndpoint(server.url))
    assert.equal(error.code, 'NO_BROWSER', product)
    assert.match(error.message, /not a Chrome/, product)
  }
})

test('an answer without a product, an HTTP server and a silent socket are NO_BROWSER', async () => {
  const noProduct = await startFakeServer({
    onMessage: (text, client) =>
      client.sendText(JSON.stringify({ id: JSON.parse(text).id, result: {} })),
  })
  const silent = await startFakeServer()
  servers.push(noProduct, silent)
  assert.match((await rejection(connectEndpoint(noProduct.url))).message, /without a product/)
  const slow = await rejection(connectEndpoint(silent.url, { connectMs: 1000 }))
  assert.equal(slow.code, 'NO_BROWSER')
  assert.match(slow.message, /did not answer within/)
})

test('a server that does not upgrade to a WebSocket is NO_BROWSER', async () => {
  const { createServer } = await import('node:http')
  const web = createServer((_request, response) => response.writeHead(404).end())
  await new Promise<void>((resolve) => web.listen(0, '127.0.0.1', resolve))
  const { port } = web.address() as import('node:net').AddressInfo
  try {
    const error = await rejection(connectEndpoint(`ws://127.0.0.1:${port}/devtools/browser/x`))
    assert.equal(error.code, 'NO_BROWSER')
  } finally {
    await new Promise((resolve) => web.close(resolve))
  }
})

test('a Chrome below the floor is NO_BROWSER naming both versions', async () => {
  const server = await chromeServer('Chrome/157.0.9.9')
  const error = await rejection(connectEndpoint(server.url))
  assert.equal(error.code, 'NO_BROWSER')
  assert.match(error.message, /157\.0\.9\.9/)
  assert.match(error.message, /158 or newer/)
})

test('a connection that drops rejects pending commands with the reason, and 1006 carries a note', async () => {
  const server = await chromeServer('Chrome/158.0.1.2', {
    onMessage: (text, client) => {
      if (JSON.parse(text).method === 'Page.enable') client.drop()
    },
  })
  const { connection } = await connectEndpoint(server.url)
  const client = new CdpClient(connection)
  const closes = closeReasonsOf(connection)
  const pending = client.send('Page.enable')
  await assert.rejects(pending, /may have been too large/)
  const reason = closes[0]
  assert.ok(reason instanceof WebSocketCloseError)
  assert.equal(reason.reason, 'connection-lost')
  assert.equal(server.methods.includes('Browser.close'), false, 'the browser is not touched')
})

test('a browser that closes politely is reported as closed-by-browser', async () => {
  const server = await chromeServer()
  const { connection } = await connectEndpoint(server.url)
  const closes = closeReasonsOf(connection)
  server.clients[0]?.sendClose(1001)
  await settled(() => closes.length > 0)
  assert.equal((closes[0] as WebSocketCloseError).reason, 'closed-by-browser')
  assert.match(closes[0]?.message ?? '', /1001/)
  // A listener added after the close still hears of it.
  const late = closeReasonsOf(connection)
  await settled(() => late.length > 0)
  assert.equal(late[0], closes[0])
  assert.throws(() => connection.send('{}'), /closed/)
})

test('options: cookies off and a profile are UNSUPPORTED_OPTION by name; a file and isolated work', async () => {
  const server = await chromeServer()
  const off = await rejection(connectEndpoint(server.url, { cookies: 'off' }))
  assert.equal(off.code, 'UNSUPPORTED_OPTION')
  assert.match(off.message, /cookies: 'off'/)
  assert.match(off.message, /only a Chrome that packmein starts can have it/)
  const profile = await rejection(connectEndpoint(server.url, { cookies: { profile: '/tmp/p' } }))
  assert.equal(profile.code, 'UNSUPPORTED_OPTION')
  assert.match(profile.message, /cookies\.profile/)
  assert.equal(server.clients.length, 0, 'the refusal comes before any connection')
  await (await connectEndpoint(server.url, { cookies: 'isolated' })).close()
  const file = await rejection(connectEndpoint(server.url, { cookies: { file: '/tmp/c.json' } }))
  assert.equal(file.code, 'UNSUPPORTED_OPTION', 'a cookie file is not loaded yet, so it is refused')
})

test('options: a misspelt cookies value is INVALID_INPUT before any connection', async () => {
  const server = await chromeServer()
  for (const cookies of ['OFF', 42, {}, []]) {
    const error = await rejection(connectEndpoint(server.url, { cookies } as never))
    assert.equal(error.code, 'INVALID_INPUT', String(cookies))
  }
  assert.equal(server.clients.length, 0)
})

test('unsupportedForEndpoint reads cookies once and names what it refuses', () => {
  assert.deepEqual(unsupportedForEndpoint({}), [])
  assert.deepEqual(unsupportedForEndpoint({ cookies: 'off' }), ["cookies: 'off'"])
  let reads = 0
  const flipping = {
    get cookies() {
      reads += 1
      return reads === 1 ? 'isolated' : 'off'
    },
  }
  assert.deepEqual(unsupportedForEndpoint(flipping as never), [])
  assert.equal(reads, 1)
})

test('hostile options are INVALID_INPUT', async () => {
  const server = await chromeServer()
  for (const options of [
    null,
    'x',
    { connectMs: 0 },
    { connectMs: 1.5 },
    { connectMs: 2 ** 31 },
    { maxMessageBytes: -1 },
    { maxMessageBytes: '9' },
  ]) {
    const error = await rejection(connectEndpoint(server.url, options as never))
    assert.equal(error.code, 'INVALID_INPUT', JSON.stringify(options))
  }
  assert.equal(server.clients.length, 0)
})

test('a 40 MiB message arrives whole', async () => {
  const size = 40 * 1024 * 1024
  const server = await chromeServer('Chrome/158.0.1.2', {
    onMessage: (text, client) => {
      const { id, method } = JSON.parse(text)
      if (method === 'Big.get')
        client.sendText(`{"id":${id},"result":{"data":"${'a'.repeat(size)}"}}`)
    },
  })
  const { connection, close } = await connectEndpoint(server.url)
  try {
    const answer = await new CdpClient(connection).send<{ data: string }>('Big.get')
    assert.equal(answer.data.length, size)
  } finally {
    await close()
  }
})

test('a text frame over maxMessageBytes closes the socket with message-too-large and is not delivered', async () => {
  const server = await chromeServer()
  const { connection } = await connectEndpoint(server.url, { maxMessageBytes: 200 })
  const delivered: string[] = []
  connection.onMessage((text) => delivered.push(text))
  const closes = closeReasonsOf(connection)
  server.clients[0]?.sendText(JSON.stringify({ filler: 'x'.repeat(300) }))
  await settled(() => closes.length > 0)
  assert.deepEqual(delivered, [])
  assert.equal((closes[0] as WebSocketCloseError).reason, 'message-too-large')
  assert.equal(server.clients[0]?.closeRequest?.reason, 'message-too-large')
  assert.equal(server.clients[0]?.closeRequest?.code, 4000)
  assert.doesNotMatch(closes[0]?.message ?? '', /xxx/)
})

test('the limit counts bytes, not characters', async () => {
  const server = await chromeServer()
  const { connection } = await connectEndpoint(server.url, { maxMessageBytes: 100 })
  const delivered: string[] = []
  connection.onMessage((text) => delivered.push(text))
  const closes = closeReasonsOf(connection)
  // 60 characters, 120 bytes.
  server.clients[0]?.sendText('é'.repeat(60))
  await settled(() => closes.length > 0)
  assert.deepEqual(delivered, [])
  assert.equal((closes[0] as WebSocketCloseError).reason, 'message-too-large')
})

test('a frame of exactly maxMessageBytes is delivered', async () => {
  const server = await chromeServer()
  const { connection } = await connectEndpoint(server.url, { maxMessageBytes: 100 })
  const delivered: string[] = []
  connection.onMessage((text) => delivered.push(text))
  server.clients[0]?.sendText('a'.repeat(100))
  await settled(() => delivered.length > 0)
  assert.equal(delivered.length, 1)
})

test('a binary frame closes the connection as a protocol error', async () => {
  const server = await chromeServer()
  const { connection } = await connectEndpoint(server.url)
  const delivered: string[] = []
  connection.onMessage((text) => delivered.push(text))
  const closes = closeReasonsOf(connection)
  server.clients[0]?.sendBinary(Buffer.from('{"id":1}'))
  await settled(() => closes.length > 0)
  assert.deepEqual(delivered, [])
  assert.equal((closes[0] as WebSocketCloseError).reason, 'binary-frame')
})

test('a listener that throws closes the connection and later listeners are not called', async () => {
  const server = await chromeServer()
  const { connection } = await connectEndpoint(server.url)
  const later: string[] = []
  connection.onMessage(() => {
    throw new Error('boom')
  })
  connection.onMessage((text) => later.push(text))
  const closes = closeReasonsOf(connection)
  server.clients[0]?.sendText('{}')
  await settled(() => closes.length > 0)
  assert.deepEqual(later, [])
  assert.equal((closes[0] as WebSocketCloseError).reason, 'listener-failed')
})

test('a close listener that closes the connection does not replace the reason the server hears', async () => {
  const server = await chromeServer()
  const { connection } = await connectEndpoint(server.url, { maxMessageBytes: 200 })
  connection.onClose(() => connection.close())
  server.clients[0]?.sendText('x'.repeat(300))
  await settled(() => server.clients[0]?.closeRequest !== undefined)
  assert.equal(server.clients[0]?.closeRequest?.reason, 'message-too-large')
})

test('a socket that is not open when wrapped: connecting is refused, closed is reported as lost', async () => {
  const server = await chromeServer()
  const connecting = new WebSocket(server.url)
  assert.throws(() => websocketConnection(connecting), { code: 'INVALID_INPUT' })
  await new Promise((resolve) => connecting.addEventListener('open', resolve))
  connecting.close()
  await new Promise((resolve) => connecting.addEventListener('close', resolve))
  const closes = closeReasonsOf(websocketConnection(connecting))
  await settled(() => closes.length > 0)
  assert.equal((closes[0] as WebSocketCloseError).reason, 'connection-lost')
})

test('an option getter that changes its answer is read once', async () => {
  const server = await chromeServer()
  let reads = 0
  const flipping = {
    get maxMessageBytes() {
      reads += 1
      return reads === 1 ? 100_000 : -1
    },
  }
  await (await connectEndpoint(server.url, flipping)).close()
  assert.equal(reads, 1)
})
