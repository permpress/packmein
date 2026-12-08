import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Lookup, type Resolution, resolveChecked } from '../src/egress/resolve.ts'

const STRICT = { allowPrivateNetwork: false }
const OPEN = { allowPrivateNetwork: true }

interface Stub {
  lookup: Lookup
  asked: string[]
}

/** A resolver that answers from a table, records each name it was asked, and never touches DNS. */
function stubLookup(answers: Record<string, string[] | Error>): Stub {
  const asked: string[] = []
  const lookup: Lookup = async (name) => {
    asked.push(name)
    const answer = answers[name]
    if (answer === undefined) throw new Error(`unexpected lookup of ${name}`)
    if (answer instanceof Error) throw answer
    return answer.map((address) => ({ address }))
  }
  return { lookup, asked }
}

function refusedWith(resolution: Resolution): string {
  assert.equal(resolution.ok, false)
  return resolution.ok ? '' : resolution.reason
}

test('a name with only public answers returns them in order, after one lookup', async () => {
  const stub = stubLookup({ 'example.com': ['93.184.216.34', '2606:2800:220:1::1'] })
  const resolution = await resolveChecked('example.com', stub.lookup, STRICT)
  assert.deepEqual(resolution, { ok: true, addresses: ['93.184.216.34', '2606:2800:220:1::1'] })
  assert.deepEqual(stub.asked, ['example.com'])
})

test('a name whose first answer is public and second is private is refused whole', async () => {
  const stub = stubLookup({
    'mixed.test': ['93.184.216.34', '10.0.0.5'],
    'mixed2.test': ['10.0.0.5', '93.184.216.34'],
  })
  for (const name of ['mixed.test', 'mixed2.test']) {
    const resolution = await resolveChecked(name, stub.lookup, STRICT)
    assert.deepEqual(
      resolution,
      { ok: false, reason: 'blocked-address', addressClass: 'local' },
      name,
    )
  }
})

test('the lookup runs once; the checked addresses are all the caller gets', async () => {
  let calls = 0
  const lookup: Lookup = async () => {
    calls += 1
    // A rebinding resolver: public on the first call, loopback on any later one.
    return [{ address: calls === 1 ? '93.184.216.34' : '127.0.0.1' }]
  }
  const resolution = await resolveChecked('rebind.test', lookup, STRICT)
  assert.deepEqual(resolution, { ok: true, addresses: ['93.184.216.34'] })
  assert.equal(calls, 1)
})

test('localhost, subdomains of it and a name that the stub maps to loopback are refused', async () => {
  const stub = stubLookup({ 'sneaky.test': ['::1'], 'v4.test': ['127.0.0.1'] })
  for (const name of ['localhost', 'LOCALHOST', 'a.localhost', 'a.b.localhost.', 'localhost.']) {
    assert.equal(refusedWith(await resolveChecked(name, stub.lookup, STRICT)), 'localhost', name)
  }
  for (const name of ['sneaky.test', 'v4.test']) {
    assert.equal(
      refusedWith(await resolveChecked(name, stub.lookup, STRICT)),
      'blocked-address',
      name,
    )
  }
  assert.deepEqual(stub.asked, ['sneaky.test', 'v4.test'], 'localhost is refused before any lookup')
})

test('a trailing dot names the same host', async () => {
  const stub = stubLookup({ 'example.com': ['93.184.216.34'] })
  const resolution = await resolveChecked('Example.COM.', stub.lookup, STRICT)
  assert.deepEqual(resolution, { ok: true, addresses: ['93.184.216.34'] })
  assert.deepEqual(stub.asked, ['example.com'])
})

test('IP literals are judged without a lookup, a trailing dot dropped', async () => {
  const stub = stubLookup({})
  assert.deepEqual(await resolveChecked('8.8.8.8', stub.lookup, STRICT), {
    ok: true,
    addresses: ['8.8.8.8'],
  })
  assert.deepEqual(await resolveChecked('8.8.8.8.', stub.lookup, STRICT), {
    ok: true,
    addresses: ['8.8.8.8'],
  })
  assert.deepEqual(await resolveChecked('2606:4700::1111', stub.lookup, STRICT), {
    ok: true,
    addresses: ['2606:4700::1111'],
  })
  for (const literal of [
    '127.0.0.1',
    '127.0.0.1.',
    '::1',
    '::ffff:7f00:1',
    '64:ff9b::7f00:1',
    '2002:7f00:1::',
    '169.254.169.254',
  ]) {
    assert.equal(
      refusedWith(await resolveChecked(literal, stub.lookup, STRICT)),
      'blocked-address',
      literal,
    )
  }
  assert.deepEqual(stub.asked, [])
})

test('legacy numeric forms of IPv4 are refused by name, with no lookup', async () => {
  const stub = stubLookup({})
  for (const name of [
    '127.1',
    '2130706433',
    '0x7f000001',
    '017700000001',
    '0x7f.1',
    '1.2.3',
    '256.1.1.1',
    '1.2.3.4.5',
  ]) {
    assert.equal(refusedWith(await resolveChecked(name, stub.lookup, STRICT)), 'numeric-name', name)
  }
  assert.deepEqual(stub.asked, [])
})

test('names that cannot be host names are refused before any lookup', async () => {
  const stub = stubLookup({})
  const names = [
    '',
    '.',
    '..',
    'a..b',
    '.a',
    'a b',
    'a\0b',
    'a/b',
    'a%20b',
    'user@host',
    'host:80',
    '[::1]',
    'fe80::1%en0',
    'café.test',
    'K.test',
    'a'.repeat(254),
    `${'a'.repeat(63)}.`.repeat(5),
    42,
    null,
    undefined,
    {},
  ]
  for (const name of names) {
    assert.equal(
      refusedWith(await resolveChecked(name as string, stub.lookup, STRICT)),
      'invalid-name',
      JSON.stringify(name),
    )
  }
  assert.deepEqual(stub.asked, [])
})

test('a lookup error, no answer and an answer that is no address are refused', async () => {
  const stub = stubLookup({
    'down.test': new Error('ENOTFOUND'),
    'empty.test': [],
    'junk.test': ['not-an-ip'],
  })
  assert.equal(refusedWith(await resolveChecked('down.test', stub.lookup, STRICT)), 'unresolvable')
  assert.equal(refusedWith(await resolveChecked('empty.test', stub.lookup, STRICT)), 'unresolvable')
  assert.deepEqual(await resolveChecked('junk.test', stub.lookup, STRICT), {
    ok: false,
    reason: 'blocked-address',
    addressClass: 'unparseable',
  })
})

test('a resolver that returns something other than a list of address strings is refused', async () => {
  const bad: Lookup[] = [
    (async () => undefined) as unknown as Lookup,
    (async () => null) as unknown as Lookup,
    (async () => [null]) as unknown as Lookup,
    (async () => [{ address: 42 }]) as unknown as Lookup,
    (async () => {
      throw 'a string, not an Error'
    }) as Lookup,
  ]
  for (const lookup of bad) {
    const resolution = await resolveChecked('odd.test', lookup, STRICT)
    assert.equal(resolution.ok, false)
  }
})

test('allowPrivateNetwork admits loopback names and literals, never metadata', async () => {
  const stub = stubLookup({
    'intranet.test': ['10.0.0.5'],
    localhost: ['127.0.0.1'],
    'imds.test': ['169.254.169.254'],
    'mixed.test': ['10.0.0.5', '168.63.129.16'],
    'range.test': ['10.0.0.5', '169.254.7.7'],
  })
  assert.deepEqual(await resolveChecked('intranet.test', stub.lookup, OPEN), {
    ok: true,
    addresses: ['10.0.0.5'],
  })
  assert.deepEqual(await resolveChecked('localhost', stub.lookup, OPEN), {
    ok: true,
    addresses: ['127.0.0.1'],
  })
  assert.deepEqual(await resolveChecked('127.0.0.1', stub.lookup, OPEN), {
    ok: true,
    addresses: ['127.0.0.1'],
  })
  for (const name of [
    'imds.test',
    'mixed.test',
    'range.test',
    '169.254.169.254',
    'fd00:ec2::254',
    '169.254.7.7',
    'fd00:ec2::1',
  ]) {
    assert.deepEqual(
      await resolveChecked(name, stub.lookup, OPEN),
      { ok: false, reason: 'blocked-address', addressClass: 'metadata' },
      name,
    )
  }
})

test('the lookup is asked for every answer, unfiltered', async () => {
  let options: unknown
  const lookup: Lookup = async (_name, received) => {
    options = received
    return [{ address: '93.184.216.34' }]
  }
  await resolveChecked('example.com', lookup, STRICT)
  assert.deepEqual(options, { all: true, verbatim: true })
})
