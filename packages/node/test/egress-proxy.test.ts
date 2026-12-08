import assert from 'node:assert/strict'
import { type AddressInfo, connect, createServer, type Server } from 'node:net'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  type Connector,
  type EgressProxy,
  type EgressProxyOptions,
  startEgressProxy,
  tcpConnector,
} from '../src/egress/proxy.ts'
import type { Lookup } from '../src/egress/resolve.ts'
import { ask, GREETING, Inbox, open, request } from './egress-socks-client.ts'

const STRICT = { allowPrivateNetwork: false }
const OPEN = { allowPrivateNetwork: true }
// Documentation-free public addresses; no connection ever reaches them, because the test connector
// sends every connection to the local echo server.
const PUBLIC_A = '93.184.216.34'
const PUBLIC_B = '151.101.1.69'
const NOT_ALLOWED = 2
const HOST_UNREACHABLE = 4
const COMMAND_NOT_SUPPORTED = 7
const ADDRESS_TYPE_NOT_SUPPORTED = 8

function tableLookup(answers: Record<string, string[]>, asked: string[] = []): Lookup {
  return async (name) => {
    asked.push(name)
    const answer = answers[name]
    if (!answer) throw new Error(`no such name: ${name}`)
    return answer.map((address) => ({ address }))
  }
}

interface Echo {
  port: number
  close(): Promise<void>
}

/** A server that sends back what it gets, standing for every destination of the tests. */
async function startEcho(): Promise<Echo> {
  const sockets = new Set<import('node:net').Socket>()
  const server: Server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    socket.pipe(socket)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve())
        for (const socket of sockets) socket.destroy()
      }),
  }
}

/** Connects to the echo server whatever address it is given, and records the addresses it was given. */
function echoConnector(echo: Echo, seen: string[]): Connector {
  return async (address) => {
    seen.push(address)
    const socket = connect(echo.port, '127.0.0.1')
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('error', reject)
    })
    return socket
  }
}

/** Runs `use` with a started proxy and an echo server, and stops both. */
async function withProxy(
  options: Partial<EgressProxyOptions>,
  use: (proxy: EgressProxy, echo: Echo, seen: string[]) => Promise<void>,
): Promise<void> {
  const echo = await startEcho()
  const seen: string[] = []
  const proxy = await startEgressProxy({
    policy: STRICT,
    connector: echoConnector(echo, seen),
    ...options,
  })
  try {
    await use(proxy, echo, seen)
  } finally {
    await proxy.close()
    await echo.close()
  }
}

test('a public name is looked up once and the connection goes to the checked address', async () => {
  const asked: string[] = []
  await withProxy(
    { lookup: tableLookup({ 'public.test': [PUBLIC_A, PUBLIC_B] }, asked) },
    async (proxy, _echo, seen) => {
      const { inbox, code } = await ask(proxy.port, request('public.test', 443))
      assert.equal(code, 0)
      inbox.socket.write('ping')
      assert.equal((await inbox.take(4)).toString(), 'ping')
      inbox.socket.destroy()
      assert.deepEqual(asked, ['public.test'])
      assert.deepEqual(seen, [PUBLIC_A])
      assert.deepEqual(proxy.refused(), [])
    },
  )
})

test('a name with one private answer is refused, logged with its class, and nothing connects', async () => {
  const lookup = tableLookup({ 'mixed.test': [PUBLIC_A, '10.0.0.5'], 'priv.test': ['192.168.1.1'] })
  await withProxy({ lookup }, async (proxy, _echo, seen) => {
    for (const name of ['mixed.test', 'priv.test']) {
      assert.equal((await ask(proxy.port, request(name, 80))).code, NOT_ALLOWED, name)
    }
    assert.deepEqual(seen, [])
    assert.deepEqual(
      proxy
        .refused()
        .map(({ name, port, reason, addressClass }) => ({ name, port, reason, addressClass })),
      [
        { name: 'mixed.test', port: 80, reason: 'blocked-address', addressClass: 'local' },
        { name: 'priv.test', port: 80, reason: 'blocked-address', addressClass: 'local' },
      ],
    )
  })
})

test('a name that answers publicly once and privately after cannot be rebound', async () => {
  let calls = 0
  const rebinding: Lookup = async () => {
    calls += 1
    return [{ address: calls === 1 ? PUBLIC_A : '127.0.0.1' }]
  }
  await withProxy({ lookup: rebinding }, async (proxy, _echo, seen) => {
    assert.equal((await ask(proxy.port, request('rebind.test', 80))).code, 0)
    assert.equal(calls, 1)
    assert.deepEqual(seen, [PUBLIC_A])
    // The next connection looks the name up afresh and finds the private answer.
    assert.equal((await ask(proxy.port, request('rebind.test', 80))).code, NOT_ALLOWED)
    assert.deepEqual(seen, [PUBLIC_A])
  })
})

test('address literals, legacy numeric forms and localhost are refused before any lookup', async () => {
  const asked: string[] = []
  await withProxy({ lookup: tableLookup({}, asked) }, async (proxy) => {
    const names = [
      '127.0.0.1',
      '::1',
      '::ffff:7f00:1',
      '169.254.169.254',
      '2130706433',
      'localhost',
      'a.localhost',
    ]
    for (const name of names) {
      assert.equal((await ask(proxy.port, request(name, 80))).code, NOT_ALLOWED, name)
    }
    assert.deepEqual(asked, [])
    assert.deepEqual(
      proxy.refused().map(({ reason }) => reason),
      [
        'blocked-address',
        'blocked-address',
        'blocked-address',
        'blocked-address',
        'numeric-name',
        'localhost',
        'localhost',
      ],
    )
  })
})

test('with allowPrivateNetwork a loopback name connects, and metadata addresses are still refused', async () => {
  const lookup = tableLookup({
    'fixture.test': ['127.0.0.1'],
    'meta.test': ['169.254.169.254'],
    'range.test': ['169.254.7.7'],
  })
  await withProxy({ policy: OPEN, lookup }, async (proxy, _echo, seen) => {
    assert.equal((await ask(proxy.port, request('127.0.0.1', 80))).code, 0)
    assert.equal((await ask(proxy.port, request('fixture.test', 80))).code, 0)
    assert.equal((await ask(proxy.port, request('localhost', 80))).code, HOST_UNREACHABLE)
    const metadataNames = [
      '169.254.169.254',
      'fd00:ec2::254',
      '168.63.129.16',
      'meta.test',
      '169.254.7.7',
      'fd20:ce::7',
      'range.test',
    ]
    for (const name of metadataNames) {
      assert.equal((await ask(proxy.port, request(name, 80))).code, NOT_ALLOWED, name)
    }
    assert.deepEqual(seen, ['127.0.0.1', '127.0.0.1'])
    const metadata = proxy.refused().filter(({ addressClass }) => addressClass === 'metadata')
    assert.equal(metadata.length, metadataNames.length)
  })
})

test('BIND, UDP ASSOCIATE and address types 1 and 4 are refused, and the proxy keeps serving', async () => {
  await withProxy({ lookup: tableLookup({ 'public.test': [PUBLIC_A] }) }, async (proxy) => {
    assert.equal(
      (await ask(proxy.port, request('public.test', 80, { command: 2 }))).code,
      COMMAND_NOT_SUPPORTED,
    )
    assert.equal(
      (await ask(proxy.port, request('public.test', 80, { command: 3 }))).code,
      COMMAND_NOT_SUPPORTED,
    )
    assert.equal(
      (await ask(proxy.port, request('', 80, { addressType: 1 }))).code,
      ADDRESS_TYPE_NOT_SUPPORTED,
    )
    assert.equal(
      (await ask(proxy.port, request('', 80, { addressType: 4 }))).code,
      ADDRESS_TYPE_NOT_SUPPORTED,
    )
    assert.equal((await ask(proxy.port, request('public.test', 80))).code, 0)
  })
})

test('port 0 is refused', async () => {
  await withProxy(
    { lookup: tableLookup({ 'public.test': [PUBLIC_A] }) },
    async (proxy, _echo, seen) => {
      assert.equal((await ask(proxy.port, request('public.test', 0))).code, NOT_ALLOWED)
      assert.deepEqual(seen, [])
      assert.equal(proxy.refused()[0]?.reason, 'port-zero')
    },
  )
})

test('an unknown name is host unreachable and is not a policy refusal', async () => {
  await withProxy({ lookup: tableLookup({}) }, async (proxy) => {
    assert.equal((await ask(proxy.port, request('nowhere.test', 80))).code, HOST_UNREACHABLE)
    assert.equal(proxy.refused()[0]?.reason, 'unresolvable')
  })
})

test('at most three addresses are tried, in order, and the first that connects is used', async () => {
  const addresses = ['93.184.216.1', '93.184.216.2', '93.184.216.3', '93.184.216.4', '93.184.216.5']
  const tried: string[] = []
  const connector: Connector = async (address) => {
    tried.push(address)
    throw new Error('refused')
  }
  await withProxy({ lookup: tableLookup({ 'down.test': addresses }), connector }, async (proxy) => {
    assert.equal((await ask(proxy.port, request('down.test', 80))).code, HOST_UNREACHABLE)
    assert.deepEqual(tried, addresses.slice(0, 3))
    assert.equal(proxy.refused()[0]?.reason, 'connect-failed')
  })
  const echo = await startEcho()
  const second: string[] = []
  const flaky: Connector = async (address, port, ms) => {
    if (address === '93.184.216.1') throw new Error('refused')
    return echoConnector(echo, second)(address, port, ms)
  }
  const proxy = await startEgressProxy({
    policy: STRICT,
    lookup: tableLookup({ 'a.test': addresses }),
    connector: flaky,
  })
  try {
    assert.equal((await ask(proxy.port, request('a.test', 80))).code, 0)
    assert.deepEqual(second, ['93.184.216.2'])
  } finally {
    await proxy.close()
    await echo.close()
  }
})

test('bytes sent before the reply are refused, not passed on', async () => {
  await withProxy(
    { lookup: tableLookup({ 'public.test': [PUBLIC_A] }) },
    async (proxy, _echo, seen) => {
      const inbox = await open(proxy.port)
      inbox.socket.write(
        Buffer.concat([GREETING, request('public.test', 80), Buffer.from('GET / HTTP/1.1')]),
      )
      await inbox.untilClosed()
      assert.deepEqual(seen, [])
      assert.equal(proxy.refused()[0]?.reason, 'early-data')
    },
  )
})

test('a client that is not speaking SOCKS5 is closed, and an oversized handshake too', async () => {
  await withProxy({}, async (proxy) => {
    for (const bytes of [
      Buffer.from('GET / HTTP/1.1\r\n\r\n'),
      Uint8Array.of(5, 1, 2),
      Buffer.alloc(2000, 5),
    ]) {
      const inbox = await open(proxy.port)
      inbox.socket.write(bytes)
      await inbox.untilClosed()
    }
    assert.deepEqual(
      proxy.refused().map(({ reason }) => reason),
      ['unreadable', 'unreadable', 'unreadable'],
    )
  })
})

test('a client that goes silent in the handshake is closed after handshakeMs', async () => {
  await withProxy({ limits: { handshakeMs: 100 } }, async (proxy) => {
    const quiet = await open(proxy.port)
    const started = Date.now()
    await quiet.untilClosed()
    assert.ok(Date.now() - started < 3000)
    const dripping = await open(proxy.port)
    // One byte at a time cannot keep a handshake open.
    for (const byte of [5, 1]) {
      dripping.socket.write(Uint8Array.of(byte))
      await sleep(30)
    }
    await dripping.untilClosed()
  })
})

test('lookups in flight never exceed the limit, and the rest queue, time out or are refused as busy', async () => {
  let inFlight = 0
  let mostInFlight = 0
  const release: Array<() => void> = []
  const hung: Lookup = async () => {
    inFlight += 1
    mostInFlight = Math.max(mostInFlight, inFlight)
    await new Promise<void>((resolve) => release.push(resolve))
    inFlight -= 1
    return [{ address: PUBLIC_A }]
  }
  // A proxy may hold all but one of the process's slots, so three slots let it run two.
  const limits = { maxLookups: 3, maxQueuedLookups: 2, lookupMs: 300 }
  await withProxy({ lookup: hung, limits }, async (proxy) => {
    const answers = await Promise.all(
      Array.from({ length: 6 }, (_, index) => ask(proxy.port, request(`h${index}.test`, 80))),
    )
    assert.deepEqual(answers.map(({ code }) => code).sort(), [
      1,
      1,
      HOST_UNREACHABLE,
      HOST_UNREACHABLE,
      HOST_UNREACHABLE,
      HOST_UNREACHABLE,
    ])
    assert.equal(mostInFlight, 2)
    const reasons = proxy.refused().map(({ reason }) => reason)
    assert.equal(reasons.filter((reason) => reason === 'busy').length, 2)
    assert.equal(reasons.filter((reason) => reason === 'timeout').length, 4)
    // A timed-out lookup still holds its slot until it ends, so a new one waits behind them.
    assert.equal(inFlight, 2)
    for (const resolve of release) resolve()
    await sleep(50)
    assert.equal(inFlight, 0)
  })
})

test('a slot is given back when a queued request gave up first', async () => {
  const release: Array<() => void> = []
  let calls = 0
  const lookup: Lookup = async () => {
    calls += 1
    if (calls === 1) await new Promise<void>((resolve) => release.push(resolve))
    return [{ address: PUBLIC_A }]
  }
  await withProxy({ lookup, limits: { maxLookups: 1, lookupMs: 200 } }, async (proxy) => {
    const first = ask(proxy.port, request('a.test', 80))
    const queued = await ask(proxy.port, request('b.test', 80))
    assert.equal(queued.code, HOST_UNREACHABLE)
    for (const resolve of release) resolve()
    await first
    // The slot of the first lookup, and the one the queued request abandoned, are both free now.
    assert.equal((await ask(proxy.port, request('c.test', 80))).code, 0)
  })
})

test('1,000 connections open at once each get their own decision', {
  timeout: 60_000,
}, async () => {
  const lookup = tableLookup({ 'public.test': [PUBLIC_A], 'priv.test': ['10.1.1.1'] })
  await withProxy({ lookup }, async (proxy) => {
    // They connect in waves of 100: the kernel's listen backlog is 128 on macOS and resets the
    // rest of a larger burst, which says nothing about the proxy. All 1,000 stay open together.
    const answers: Awaited<ReturnType<typeof ask>>[] = []
    for (let wave = 0; wave < 10; wave += 1) {
      const names = Array.from({ length: 100 }, (_, i) =>
        (wave * 100 + i) % 2 === 0 ? 'public.test' : 'priv.test',
      )
      answers.push(...(await Promise.all(names.map((name) => ask(proxy.port, request(name, 80))))))
    }
    for (const [index, { code }] of answers.entries()) {
      assert.equal(code, index % 2 === 0 ? 0 : NOT_ALLOWED, `connection ${index}`)
    }
    for (const { inbox } of answers) inbox.socket.destroy()
    assert.equal((await ask(proxy.port, request('priv.test', 80))).code, NOT_ALLOWED)
  })
})

test('a client past maxClients is closed without an answer, and the others are served', async () => {
  await withProxy(
    { lookup: tableLookup({ 'public.test': [PUBLIC_A] }), limits: { maxClients: 3 } },
    async (proxy) => {
      const held = await Promise.all([open(proxy.port), open(proxy.port), open(proxy.port)])
      const extra = await open(proxy.port)
      await extra.untilClosed()
      for (const { socket } of held) socket.destroy()
      await sleep(100)
      assert.equal((await ask(proxy.port, request('public.test', 80))).code, 0)
    },
  )
})

test('a tunnel with no traffic is closed after idleMs', async () => {
  await withProxy(
    { lookup: tableLookup({ 'public.test': [PUBLIC_A] }), limits: { idleMs: 150 } },
    async (proxy) => {
      const { inbox, code } = await ask(proxy.port, request('public.test', 80))
      assert.equal(code, 0)
      await inbox.untilClosed()
    },
  )
})

test('close ends open tunnels, frees the port and can be called twice', async () => {
  const echo = await startEcho()
  const proxy = await startEgressProxy({
    policy: STRICT,
    lookup: tableLookup({ 'public.test': [PUBLIC_A] }),
    connector: echoConnector(echo, []),
  })
  try {
    const { inbox } = await ask(proxy.port, request('public.test', 80))
    await Promise.all([proxy.close(), proxy.close()])
    await inbox.untilClosed()
    await assert.rejects(open(proxy.port), { code: 'ECONNREFUSED' })
  } finally {
    await echo.close()
  }
})

test('the refusal log keeps the latest entries and stores only safe text', async () => {
  await withProxy({ limits: { maxRefusalsKept: 3 } }, async (proxy) => {
    for (let index = 0; index < 5; index += 1) await ask(proxy.port, request(`n${index}.test`, 80))
    assert.deepEqual(
      proxy.refused().map(({ name }) => name),
      ['n2.test', 'n3.test', 'n4.test'],
    )
    await ask(proxy.port, request('badé name\n', 80))
    assert.equal(proxy.refused().at(-1)?.name, 'bad??name?')
    assert.equal(proxy.refused().at(-1)?.reason, 'invalid-name')
  })
})

test('the TCP connector connects to an address text only, and refuses a peer the policy refuses', async () => {
  const echo = await startEcho()
  try {
    const socket = await tcpConnector(OPEN)('127.0.0.1', echo.port, 2000)
    socket.destroy()
    await assert.rejects(
      tcpConnector(STRICT)('127.0.0.1', echo.port, 2000),
      /not an allowed address/,
    )
    // A name would need a lookup, and the connector has none.
    await assert.rejects(tcpConnector(OPEN)('localhost', echo.port, 2000), /no lookup here/)
  } finally {
    await echo.close()
  }
})

test('hung lookups of one proxy leave the other proxy a slot, and a timed-out waiter leaves the line', async () => {
  const release: Array<() => void> = []
  const hung: Lookup = async () => {
    await new Promise<void>((resolve) => release.push(resolve))
    return [{ address: PUBLIC_A }]
  }
  const limits = { maxLookups: 3, maxQueuedLookups: 10, lookupMs: 200 }
  await withProxy({ lookup: hung, limits }, async (hungProxy) => {
    const flood = Promise.all(
      Array.from({ length: 8 }, (_, index) => ask(hungProxy.port, request(`h${index}.test`, 80))),
    )
    await sleep(100)
    await withProxy({ lookup: tableLookup({ 'fine.test': [PUBLIC_A] }), limits }, async (proxy) => {
      assert.equal((await ask(proxy.port, request('fine.test', 80))).code, 0)
    })
    await flood
    // The flood has timed out; its waiters are gone, and the slots free once the lookups end.
    for (const resolve of release) resolve()
    await sleep(50)
    await withProxy(
      { lookup: tableLookup({ 'after.test': [PUBLIC_A] }), limits },
      async (proxy) => {
        assert.equal((await ask(proxy.port, request('after.test', 80))).code, 0)
      },
    )
  })
})

test('the connector judges the peer, so a lookup cannot reroute a public name to loopback', async () => {
  // Through the proxy the peer check and the first check judge the same text; this shows the
  // refusal of a rerouted public name (the connector test above judges the peer alone).
  const rerouting: Lookup = async () => [{ address: '127.0.0.1' }]
  await withProxy({ lookup: rerouting }, async (proxy) => {
    assert.equal((await ask(proxy.port, request('fixture.test', 80))).code, NOT_ALLOWED)
    assert.equal(proxy.refused().at(-1)?.reason, 'blocked-address')
  })
})

// A Chrome-free guard that the greeting alone is not an answer to a request.
test('an Inbox reports bytes in order', async () => {
  const echo = await startEcho()
  try {
    const inbox = new Inbox(connect(echo.port, '127.0.0.1'))
    inbox.socket.write('abc')
    assert.equal((await inbox.take(2)).toString(), 'ab')
    assert.equal((await inbox.take(1)).toString(), 'c')
    inbox.socket.destroy()
  } finally {
    await echo.close()
  }
})

test('a client that trickles bytes still meets the handshake deadline', async () => {
  await withProxy({ limits: { handshakeMs: 300 } }, async (proxy) => {
    const trickling = await open(proxy.port)
    const started = Date.now()
    trickling.socket.write(Uint8Array.of(5, 1, 0, 5, 1, 0, 3, 200))
    while (!trickling.closed && Date.now() - started < 5000) {
      trickling.socket.write(Uint8Array.of(97))
      await sleep(50)
    }
    assert.ok(trickling.closed, 'still open after 5 s')
    assert.ok(Date.now() - started < 2500)
  })
})

test('a refused client that keeps sending is closed at the linger deadline, and its slot is freed', {
  timeout: 15_000,
}, async () => {
  await withProxy({ limits: { maxClients: 2 } }, async (proxy) => {
    const refused = await Promise.all(
      [1, 2].map(async () => {
        const inbox = await open(proxy.port)
        inbox.socket.write(Buffer.concat([GREETING, request('x.test', 80, { command: 2 })]))
        return inbox
      }),
    )
    const started = Date.now()
    while (!refused.every(({ closed }) => closed) && Date.now() - started < 6000) {
      for (const { socket } of refused) socket.write(Uint8Array.of(0))
      await sleep(100)
    }
    assert.ok(refused.every(({ closed }) => closed))
  })
})

test('a greeting with no usable method is answered "no acceptable methods"', async () => {
  await withProxy({}, async (proxy) => {
    const inbox = await open(proxy.port)
    inbox.socket.write(Uint8Array.of(5, 1, 2))
    assert.deepEqual([...(await inbox.take(2))], [5, 0xff])
    await inbox.untilClosed()
  })
})

test('bytes that arrive after the request, in a later segment, are refused and never reach the destination', async () => {
  const lookup: Lookup = async () => {
    await sleep(100)
    return [{ address: PUBLIC_A }]
  }
  await withProxy({ lookup }, async (proxy) => {
    const inbox = await open(proxy.port)
    inbox.socket.write(GREETING)
    await inbox.take(2)
    inbox.socket.write(request('public.test', 80))
    await sleep(20)
    inbox.socket.write('GET / HTTP/1.1')
    const reply = await inbox.take(10)
    assert.equal(reply[1], NOT_ALLOWED)
    assert.equal(proxy.refused().at(-1)?.reason, 'early-data')
  })
})

test('two proxies share one bound on lookups', async () => {
  let inFlight = 0
  let most = 0
  const release: Array<() => void> = []
  const hung: Lookup = async () => {
    inFlight += 1
    most = Math.max(most, inFlight)
    await new Promise<void>((resolve) => release.push(resolve))
    inFlight -= 1
    return [{ address: PUBLIC_A }]
  }
  const limits = { maxLookups: 2, lookupMs: 200 }
  await withProxy({ lookup: hung, limits }, async (first) => {
    await withProxy({ lookup: hung, limits }, async (second) => {
      await Promise.all(
        [first, second, first, second].map((proxy, index) =>
          ask(proxy.port, request(`n${index}.test`, 80)),
        ),
      )
      assert.equal(most, 2)
      for (const resolve of release) resolve()
      await sleep(50)
    })
  })
})
