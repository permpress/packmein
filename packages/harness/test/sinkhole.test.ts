import assert from 'node:assert/strict'
import { type AddressInfo, connect, createServer, type Socket } from 'node:net'
import { test } from 'node:test'
import { refusedConnections } from '../src/in-chrome.ts'
import { type Sinkhole, type SinkholeOptions, startSinkhole } from '../src/sinkhole.ts'

const CONNECT = 1

/** A SOCKS5 greeting, then a request with this command for "127.0.0.1" and the port. */
function socksBytes(command: number, port: number): Buffer {
  const name = Buffer.from('127.0.0.1', 'latin1')
  const portBytes = Buffer.alloc(2)
  portBytes.writeUInt16BE(port)
  const request = Buffer.from([5, command, 0, 3, name.length])
  return Buffer.concat([Buffer.from([5, 1, 0]), request, name, portBytes])
}

/** Runs `use` with a sinkhole that names one local server, which keeps what it receives. */
async function withNamedServer(
  use: (sinkhole: Sinkhole, port: number, received: () => string) => Promise<void>,
  options?: SinkholeOptions,
) {
  let received = ''
  // It hangs up once it has received a full stop.
  const server = createServer((socket) => {
    socket.on('data', (chunk) => {
      received += chunk
      if (received.endsWith('.')) socket.end()
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  const sinkhole = await startSinkhole([`http://127.0.0.1:${port}`], options)
  try {
    await use(sinkhole, port, () => received)
  } finally {
    await sinkhole.close()
    server.close()
  }
}

// The answer to a greeting takes 2 bytes, and the answer to a request 10.
const BOTH_ANSWERS_LENGTH = 12

/**
 * Sends `atOnce` to the sinkhole, and `afterAnswer`, if given, once the request has been answered.
 * Resolves with all that came back once the connection closes.
 */
function exchange({ port }: Sinkhole, atOnce: Buffer, afterAnswer?: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let answer = Buffer.alloc(0)
    let isSent = false
    const socket = connect(port, '127.0.0.1', () => socket.write(atOnce))
    socket.on('data', (chunk) => {
      answer = Buffer.concat([answer, chunk])
      if (afterAnswer === undefined || isSent || answer.length < BOTH_ANSWERS_LENGTH) return
      isSent = true
      socket.write(afterAnswer)
    })
    // A connection left open would keep the sinkhole, and so the test run, alive.
    socket.setTimeout(3000, () => socket.destroy(new Error('the connection stayed open')))
    socket.on('error', reject)
    socket.on('close', () => resolve(answer))
  })
}

for (const origin of [
  'http://example.com:8080',
  'http://127.0.0.2:8080',
  'http://[::1]:8080',
  'ws://127.0.0.1:8080',
  'http://localhost',
  // A scheme's own port is dropped from an address, so it cannot be named.
  'http://localhost:80',
]) {
  test(`${origin} cannot be named as a local origin`, async () => {
    // A sinkhole that starts after all is closed, so that it does not keep the test run alive.
    const start = startSinkhole([origin]).then((sinkhole) => sinkhole.close())
    await assert.rejects(start, /is not a local origin/)
  })
}

test('bytes sent with the request and after its answer reach the named server', {
  timeout: 5000,
}, async () => {
  await withNamedServer(async (sinkhole, port, received) => {
    const early = Buffer.concat([socksBytes(CONNECT, port), Buffer.from('early ')])
    await exchange(sinkhole, early, Buffer.from('late.'))
    assert.equal(received(), 'early late.')
    assert.deepEqual(sinkhole.notPassedOn(), [])
  })
})

// The quiet wait compares counts, so one that fell could hide something new that came meanwhile.
test('a connection that is passed on still counts as arrived', { timeout: 5000 }, async () => {
  await withNamedServer(async (sinkhole, port) => {
    await exchange(sinkhole, Buffer.concat([socksBytes(CONNECT, port), Buffer.from('payload.')]))
    assert.equal(sinkhole.arrivals(), 1)
    assert.deepEqual(sinkhole.notPassedOn(), [])
  })
})

for (const [command, name] of [
  [2, 'bind'],
  [3, 'associate UDP'],
] as const) {
  test(`a request to ${name} is refused, even for a named server`, { timeout: 5000 }, async () => {
    await withNamedServer(async (sinkhole, port, received) => {
      const bytes = Buffer.concat([socksBytes(command, port), Buffer.from('payload')])
      const answer = await exchange(sinkhole, bytes)
      // The greeting's answer, then "host unreachable".
      assert.deepEqual([...answer.subarray(0, 4)], [5, 0, 5, 4])
      assert.equal(received(), '')
      assert.deepEqual(sinkhole.notPassedOn(), [`127.0.0.1:${port}`])
    })
  })
}

const SILENT = 'a connection that named no destination'
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** Opens a connection that sends nothing yet, and resolves once the sinkhole has counted it. */
async function openSilent(sinkhole: Sinkhole): Promise<Socket> {
  const arrivedBefore = sinkhole.arrivals()
  const socket = connect(sinkhole.port, '127.0.0.1')
  // Small writes should reach the sinkhole as they are, so that a test of pieces can split.
  socket.setNoDelay(true)
  // The sinkhole destroys it at the end of a test; a reset is expected then.
  socket.on('error', () => {})
  while (sinkhole.arrivals() === arrivedBefore) await pause(5)
  return socket
}

/** How long `settled()` takes, in milliseconds. */
async function timeSettled(sinkhole: Sinkhole): Promise<number> {
  const start = performance.now()
  await sinkhole.settled()
  return performance.now() - start
}

// `socksBytes` starts with a greeting of 3 bytes; the request follows it.
const GREETING_LENGTH = 3
// A timer may fire a few milliseconds early.
const TIMER_SLACK_MS = 10

test('settled returns at once when no connection has arrived', { timeout: 5000 }, async () => {
  await withNamedServer(async (sinkhole) => {
    assert.ok((await timeSettled(sinkhole)) < 100)
    assert.deepEqual(sinkhole.notPassedOn(), [])
  })
})

test('a connection that stays silent is listed after the bound', { timeout: 5000 }, async () => {
  await withNamedServer(
    async (sinkhole) => {
      await openSilent(sinkhole)
      const waitedMs = await timeSettled(sinkhole)
      assert.ok(waitedMs >= 200 - TIMER_SLACK_MS && waitedMs < 2000, `waited ${waitedMs} ms`)
      assert.deepEqual(sinkhole.notPassedOn(), [SILENT])
    },
    { settleMs: 200 },
  )
})

test('a connection closed without a request is listed once the close is seen', {
  timeout: 8000,
}, async () => {
  await withNamedServer(
    async (sinkhole) => {
      const socket = await openSilent(sinkhole)
      socket.end()
      assert.ok((await timeSettled(sinkhole)) < 5000)
      assert.deepEqual(sinkhole.notPassedOn(), [SILENT])
    },
    { settleMs: 10_000 },
  )
})

for (const [greetingMs, requestMs] of [
  [300, 100],
  [0, 0],
  [10, 10],
  [100, 100],
  [1000, 1000],
] as const) {
  test(`a connection that names itself ${greetingMs} ms and then ${requestMs} ms late is not listed`, {
    timeout: 8000,
  }, async () => {
    await withNamedServer(
      async (sinkhole, port) => {
        const socket = await openSilent(sinkhole)
        const bytes = socksBytes(CONNECT, port)
        const sending = (async () => {
          await pause(greetingMs)
          socket.write(bytes.subarray(0, GREETING_LENGTH))
          await pause(requestMs)
          socket.write(bytes.subarray(GREETING_LENGTH))
        })()
        const waitedMs = await timeSettled(sinkhole)
        await sending
        // It returned when the request was parsed, not at the bound.
        assert.ok(
          waitedMs >= greetingMs + requestMs - TIMER_SLACK_MS && waitedMs < 5000,
          `waited ${waitedMs} ms`,
        )
        assert.deepEqual(sinkhole.notPassedOn(), [])
      },
      { settleMs: 10_000 },
    )
  })
}

test('a request to a destination that is not local is listed without a wait', {
  timeout: 5000,
}, async () => {
  const sinkhole = await startSinkhole([], { settleMs: 10_000 })
  try {
    const socket = await openSilent(sinkhole)
    socket.write(socksBytes(CONNECT, 9))
    assert.ok((await timeSettled(sinkhole)) < 2000)
    assert.deepEqual(sinkhole.notPassedOn(), ['127.0.0.1:9'])
  } finally {
    await sinkhole.close()
  }
})

test('closing the sinkhole ends a wait', { timeout: 5000 }, async () => {
  const sinkhole = await startSinkhole([], { settleMs: 10_000 })
  await openSilent(sinkhole)
  const waiting = timeSettled(sinkhole)
  // A wait ends when the sinkhole closes, whether through its sockets or through `close` itself.
  await sinkhole.close()
  assert.ok((await waiting) < 1000)
})

test('only the connection that stays silent is listed when another names itself', {
  timeout: 5000,
}, async () => {
  await withNamedServer(
    async (sinkhole, port) => {
      await openSilent(sinkhole)
      const naming = await openSilent(sinkhole)
      const waiting = timeSettled(sinkhole)
      await pause(50)
      naming.write(socksBytes(CONNECT, port))
      const waitedMs = await waiting
      // The other connection holds the wait until the bound. The bound leaves room for a busy
      // machine to deliver the request that comes 50 ms into the wait.
      assert.ok(waitedMs >= 1000 - TIMER_SLACK_MS && waitedMs < 3000, `waited ${waitedMs} ms`)
      assert.deepEqual(sinkhole.notPassedOn(), [SILENT])
    },
    { settleMs: 1000 },
  )
})

const UNREADABLE_LISTING = 'an unreadable request'

test('a connection that is not SOCKS5 is listed at once and does not hold the wait', {
  timeout: 5000,
}, async () => {
  const sinkhole = await startSinkhole([], { settleMs: 10_000 })
  try {
    const socket = await openSilent(sinkhole)
    socket.write('GET / HTTP/1.1\r\n\r\n')
    assert.ok((await timeSettled(sinkhole)) < 2000)
    assert.deepEqual(sinkhole.notPassedOn(), [UNREADABLE_LISTING])
  } finally {
    await sinkhole.close()
  }
})

test('a request for an address in numbers is listed as unreadable without a wait', {
  timeout: 5000,
}, async () => {
  const sinkhole = await startSinkhole([], { settleMs: 10_000 })
  try {
    const socket = await openSilent(sinkhole)
    // A greeting, then a request whose address type 1 is an IPv4 address in four bytes.
    const greeting = [5, 1, 0]
    const request = [5, 1, 0, 1, 127, 0, 0, 1, 0, 80]
    socket.write(Buffer.from([...greeting, ...request]))
    assert.ok((await timeSettled(sinkhole)) < 2000)
    assert.deepEqual(sinkhole.notPassedOn(), [UNREADABLE_LISTING])
  } finally {
    await sinkhole.close()
  }
})

test('a greeting and a request sent in pieces are short reads, not unreadable', {
  timeout: 8000,
}, async () => {
  await withNamedServer(
    async (sinkhole, port) => {
      const socket = await openSilent(sinkhole)
      const bytes = socksBytes(CONNECT, port)
      socket.write(bytes.subarray(0, 1))
      await pause(100)
      socket.write(bytes.subarray(1, GREETING_LENGTH))
      await pause(100)
      // Half of the request's header is still a short read.
      socket.write(bytes.subarray(GREETING_LENGTH, GREETING_LENGTH + 2))
      await pause(100)
      assert.deepEqual(sinkhole.notPassedOn(), [SILENT])
      socket.write(bytes.subarray(GREETING_LENGTH + 2))
      await timeSettled(sinkhole)
      assert.deepEqual(sinkhole.notPassedOn(), [])
    },
    { settleMs: 10_000 },
  )
})

test('an unreadable connection is listed, and the wait ends when the silent one names itself', {
  timeout: 8000,
}, async () => {
  await withNamedServer(
    async (sinkhole, port) => {
      const unreadable = await openSilent(sinkhole)
      unreadable.write('GET / HTTP/1.1\r\n\r\n')
      const naming = await openSilent(sinkhole)
      const waiting = timeSettled(sinkhole)
      await pause(100)
      naming.write(socksBytes(CONNECT, port))
      assert.ok((await waiting) < 5000)
      assert.deepEqual(sinkhole.notPassedOn(), [UNREADABLE_LISTING])
    },
    { settleMs: 10_000 },
  )
})

test('an unreadable connection that then closes is listed once', { timeout: 5000 }, async () => {
  const sinkhole = await startSinkhole([], { settleMs: 10_000 })
  try {
    const socket = await openSilent(sinkhole)
    socket.write('GET / HTTP/1.1\r\n\r\n')
    await timeSettled(sinkhole)
    socket.end()
    await pause(100)
    assert.deepEqual(sinkhole.notPassedOn(), [UNREADABLE_LISTING])
  } finally {
    await sinkhole.close()
  }
})

test('a page lost during the wait is reported as lost, not as a refusal', {
  timeout: 5000,
}, async () => {
  const sinkhole = await startSinkhole([], { settleMs: 10_000 })
  try {
    await openSilent(sinkhole)
    const pageLost = new AbortController()
    const refusing = refusedConnections(sinkhole, pageLost.signal)
    await pause(50)
    pageLost.abort(new Error('the page crashed'))
    await assert.rejects(refusing, /the page crashed/)
  } finally {
    await sinkhole.close()
  }
})

test('a page lost during the wait carries the refusals that named a destination', {
  timeout: 5000,
}, async () => {
  const sinkhole = await startSinkhole([], { settleMs: 10_000 })
  try {
    await openSilent(sinkhole)
    const refusing = await openSilent(sinkhole)
    refusing.write(socksBytes(CONNECT, 9))
    const pageLost = new AbortController()
    const waiting = refusedConnections(sinkhole, pageLost.signal)
    await pause(50)
    pageLost.abort(new Error('the page crashed'))
    await assert.rejects(waiting, /the page crashed; refused before the loss: 127\.0\.0\.1:9$/)
  } finally {
    await sinkhole.close()
  }
})

test('a page lost after the wait ends does not change the refusals', {
  timeout: 5000,
}, async () => {
  const sinkhole = await startSinkhole([], { settleMs: 10_000 })
  try {
    const socket = await openSilent(sinkhole)
    socket.write(socksBytes(CONNECT, 9))
    const pageLost = new AbortController()
    const refused = await refusedConnections(sinkhole, pageLost.signal)
    pageLost.abort(new Error('the page crashed'))
    assert.ok(refused)
    assert.match(refused.message, /127\.0\.0\.1:9/)
  } finally {
    await sinkhole.close()
  }
})

test('a settleMs of 2147483647 is accepted', { timeout: 5000 }, async () => {
  const sinkhole = await startSinkhole([], { settleMs: 2_147_483_647 })
  await sinkhole.close()
})

test('a settleMs of 0 is accepted and settled returns at once', { timeout: 5000 }, async () => {
  const sinkhole = await startSinkhole([], { settleMs: 0 })
  try {
    await openSilent(sinkhole)
    assert.ok((await timeSettled(sinkhole)) < 1000)
  } finally {
    await sinkhole.close()
  }
})

test('a request sent one byte at a time is never read as unreadable', {
  timeout: 8000,
}, async () => {
  await withNamedServer(
    async (sinkhole, port) => {
      const socket = await openSilent(sinkhole)
      for (const byte of socksBytes(CONNECT, port)) {
        assert.deepEqual(sinkhole.notPassedOn(), [SILENT])
        socket.write(Buffer.of(byte))
        await pause(5)
      }
      await timeSettled(sinkhole)
      assert.deepEqual(sinkhole.notPassedOn(), [])
    },
    { settleMs: 10_000 },
  )
})

test('a settleMs that a timer cannot honour is a RangeError', { timeout: 5000 }, async () => {
  for (const settleMs of [2_147_483_648, Number.NaN, Number.POSITIVE_INFINITY, -1]) {
    // A sinkhole that started anyway is closed, so that a regression fails here and not by timeout.
    const starting = startSinkhole([], { settleMs }).then(async (sinkhole) => {
      await sinkhole.close()
      return sinkhole
    })
    await assert.rejects(starting, { name: 'RangeError', message: new RegExp(`not ${settleMs}`) })
  }
})

test('a silent connection that arrives after the page ended is left out, one before is not', {
  timeout: 5000,
}, async () => {
  await withNamedServer(async (sinkhole, port) => {
    const silentBefore = connect(sinkhole.port, '127.0.0.1')
    await sinkhole.settled().catch(() => {})
    while (sinkhole.arrivals() < 1) await new Promise((done) => setTimeout(done, 10))
    sinkhole.pageEnded()
    const silentAfter = connect(sinkhole.port, '127.0.0.1')
    while (sinkhole.arrivals() < 2) await new Promise((done) => setTimeout(done, 10))
    assert.deepEqual(sinkhole.notPassedOn(), ['a connection that named no destination'])
    // A refusal that arrives after the page ended is still a refusal.
    await exchange(sinkhole, socksBytes(CONNECT, port + 1))
    assert.deepEqual(sinkhole.notPassedOn(), [
      'a connection that named no destination',
      `127.0.0.1:${port + 1}`,
    ])
    silentBefore.destroy()
    silentAfter.destroy()
  })
})
