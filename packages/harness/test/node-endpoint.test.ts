import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { CdpClient, createContext, openPage } from '@packmein/cdp'
import { connectEndpoint, MIN_CHROME_MAJOR } from '@packmein/node'
import { type EndpointChrome, withEndpointChrome } from './endpoint-chrome.ts'
import { leavesNothingBehind } from './offline-helpers.ts'

// Not skipped under Bun: the WebSocket client is the runtime's own, so each runtime must show that
// it connects to a real Chrome and leaves it running.
const OPTIONS = { timeout: 180_000 }

const contextIds = async (client: CdpClient) =>
  (await client.send<{ browserContextIds: string[] }>('Target.getBrowserContexts'))
    .browserContextIds

/** Runs `use` against a new Chrome with a debugging port, then expects nothing of it to be left. */
const withChrome = (use: (chrome: EndpointChrome) => Promise<void>) =>
  leavesNothingBehind((tempRoot) => withEndpointChrome(tempRoot, use))

async function untilGone(client: CdpClient, browserContextId: string) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (!(await contextIds(client)).includes(browserContextId)) return
    await sleep(50)
  }
  assert.fail('the context was not removed')
}

test(
  'a capture context is made and disposed on a supplied Chrome, which keeps running',
  OPTIONS,
  () =>
    withChrome(async ({ endpoint, isRunning }) => {
      const connected = await connectEndpoint(endpoint)
      assert.ok(connected.version.major >= MIN_CHROME_MAJOR)
      const client = new CdpClient(connected.connection)
      const before = await contextIds(client)
      const context = await createContext(client)
      const { session } = await openPage(client, context)
      const answer = await session.send<{ result: { value: number } }>('Runtime.evaluate', {
        expression: '6 * 7',
        returnByValue: true,
      })
      assert.equal(answer.result.value, 42)
      assert.deepEqual((await contextIds(client)).length, before.length + 1)
      await context.dispose()
      assert.deepEqual(await contextIds(client), before)
      await connected.close()

      // A browser that was told to quit does so within this time; a correct build never waits for it.
      for (let waited = 0; waited < 1500; waited += 50) {
        assert.equal(isRunning(), true, 'close left the browser running')
        await sleep(50)
      }
      const again = await connectEndpoint(endpoint)
      assert.equal(again.version.full, connected.version.full)
      await again.close()
    }),
)

test('two captures on one Chrome get two contexts and share no cookies', OPTIONS, () =>
  withChrome(async ({ endpoint }) => {
    const [first, second] = await Promise.all([
      connectEndpoint(endpoint),
      connectEndpoint(endpoint),
    ])
    const clients = [new CdpClient(first.connection), new CdpClient(second.connection)] as const
    const [contextA, contextB] = await Promise.all(clients.map((client) => createContext(client)))
    assert.ok(contextA && contextB)
    assert.notEqual(contextA.browserContextId, contextB.browserContextId)
    const pageA = await openPage(clients[0], contextA)
    const pageB = await openPage(clients[1], contextB)
    await pageA.session.send('Network.setCookie', {
      name: 'who',
      value: 'a',
      url: 'http://shared.test/',
    })
    const cookiesIn = async (page: typeof pageA) =>
      (
        await page.session.send<{ cookies: unknown[] }>('Network.getCookies', {
          urls: ['http://shared.test/'],
        })
      ).cookies
    assert.equal((await cookiesIn(pageA)).length, 1)
    assert.deepEqual(await cookiesIn(pageB), [])

    await contextA.dispose()
    assert.deepEqual(await cookiesIn(pageB), [], 'disposing one context leaves the other alone')
    await Promise.all([first.close(), second.close()])
  }),
)

test('a connection that ends takes its context with it and leaves the browser', OPTIONS, () =>
  withChrome(async ({ endpoint, isRunning }) => {
    const watcher = await connectEndpoint(endpoint)
    const watcherClient = new CdpClient(watcher.connection)
    const capture = await connectEndpoint(endpoint)
    const context = await createContext(new CdpClient(capture.connection))
    assert.ok((await contextIds(watcherClient)).includes(context.browserContextId))

    // The connection ends here, as when the capture's process leaves: nothing disposes the context.
    await capture.close()
    await untilGone(watcherClient, context.browserContextId)
    assert.equal(isRunning(), true)
    await watcher.close()
  }),
)

test('a message of 40 MiB arrives whole from Chrome', OPTIONS, () =>
  withChrome(async ({ endpoint }) => {
    const connected = await connectEndpoint(endpoint)
    const client = new CdpClient(connected.connection)
    const context = await createContext(client)
    const { session } = await openPage(client, context)
    const answer = await session.send<{ result: { value: string } }>('Runtime.evaluate', {
      expression: "'a'.repeat(40 * 1024 * 1024)",
      returnByValue: true,
    })
    assert.equal(answer.result.value.length, 40 * 1024 * 1024)
    await context.dispose()
    await connected.close()
  }),
)
