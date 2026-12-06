import assert from 'node:assert/strict'
import { test } from 'node:test'
import { requireNoStoredCookies, storedCookies } from '../src/cookie-check.ts'
import { type CaptureContext, CdpClient } from '../src/index.ts'
import { FakeConnection } from './fake-connection.ts'

const context: CaptureContext = { browserContextId: 'ctx-1', dispose: async () => {} }

/** A browser that answers every command with `result`; the commands it was sent are in `sent`. */
function browserAnswering(result: unknown) {
  const connection = new FakeConnection()
  connection.onWrite = () => {
    const { id } = JSON.parse(connection.written.at(-1) as string) as { id: number }
    connection.receive({ id, result })
  }
  const sent = () =>
    connection.written.map((text) => JSON.parse(text) as { method: string; params: unknown })
  return { client: new CdpClient(connection), sent }
}

test('storedCookies asks for the context and returns names and domains only', async () => {
  const { client, sent } = browserAnswering({
    cookies: [{ name: 'a', domain: 'one.test', value: 'secret' }],
  })
  assert.deepEqual(await storedCookies(client, context), [{ name: 'a', domain: 'one.test' }])
  assert.deepEqual(sent(), [
    { id: 1, method: 'Storage.getCookies', params: { browserContextId: 'ctx-1' } },
  ])
})

test('no cookie passes the check', async () => {
  await requireNoStoredCookies(browserAnswering({ cookies: [] }).client, context)
})

test('a stored cookie fails with cookies-stored, naming domains and never values', async () => {
  const { client } = browserAnswering({
    cookies: [
      { name: 'session', domain: 'one.test', value: 'hunter2' },
      { name: 'other', domain: 'one.test', value: 'hunter3' },
      { name: 'x', domain: 'two.test', value: 'y' },
    ],
  })
  await assert.rejects(requireNoStoredCookies(client, context), (error: Error) => {
    assert.equal((error as { kind?: string }).kind, 'cookies-stored')
    assert.match(error.message, /stored 3/)
    assert.match(error.message, /"one\.test", "two\.test"/)
    assert.doesNotMatch(error.message, /hunter|session/)
    return true
  })
})

test('a long list of domains is cut', async () => {
  const cookies = Array.from({ length: 8 }, (_, index) => ({
    name: 'n',
    domain: `d${index}.test`,
  }))
  await assert.rejects(
    requireNoStoredCookies(browserAnswering({ cookies }).client, context),
    /and 3 more/,
  )
})

test('an answer that is not a list of cookies is a protocol failure', async () => {
  for (const answer of [
    {},
    null,
    { cookies: 'none' },
    { cookies: [null] },
    { cookies: [{ name: 1, domain: 'a' }] },
    { cookies: [{ name: 'a' }] },
  ]) {
    await assert.rejects(
      storedCookies(browserAnswering(answer).client, context),
      { kind: 'protocol' },
      JSON.stringify(answer),
    )
  }
})
