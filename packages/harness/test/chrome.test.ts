import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CdpConnection } from '@packmein/cdp'
import { devToolsOver } from '../src/chrome.ts'
import { assertFound, leavesNothingBehind, page, scratchPages } from './offline-helpers.ts'

const { check } = scratchPages()

/** Stands in for a connection to a browser, so that a test can write what it answers. */
function fakeConnection() {
  const messageListeners: Array<(message: string) => void> = []
  const closeListeners: Array<(reason?: Error) => void> = []
  const connection: CdpConnection = {
    send() {},
    onMessage: (listener) => messageListeners.push(listener),
    onClose: (listener) => closeListeners.push(listener),
    close() {},
  }
  return {
    connection,
    answer: (text: string) => {
      for (const listener of messageListeners) listener(text)
    },
    close: (reason?: Error) => {
      for (const listener of closeListeners) listener(reason)
    },
  }
}

for (const message of ['not JSON', 'null']) {
  test(`an answer that is ${message} fails the commands that wait`, async () => {
    const { connection, answer } = fakeConnection()
    const devTools = devToolsOver(connection)
    const rejected = assert.rejects(devTools.send('Browser.getVersion'), /cannot be read/)
    answer(message)
    await rejected
    await assert.rejects(devTools.send('Browser.getVersion'), /cannot be read/)
  })
}

test('a listener that throws fails the commands with its own error', async () => {
  const { connection, answer } = fakeConnection()
  const devTools = devToolsOver(connection)
  devTools.listen(() => {
    throw new Error('the listener broke')
  })
  const rejected = assert.rejects(
    devTools.send('Browser.getVersion'),
    /could not handle a message from Chrome: Error: the listener broke/,
  )
  answer(JSON.stringify({ method: 'Page.loadEventFired', params: {} }))
  await rejected
})

test('a browser that exits fails the commands that wait', { timeout: 5000 }, async () => {
  const { connection, close } = fakeConnection()
  const devTools = devToolsOver(connection)
  const rejected = assert.rejects(
    devTools.send('Browser.getVersion'),
    /connection to Chrome ended: Chrome exited \(SIGKILL\)/,
  )
  close(new Error('Chrome exited (SIGKILL)'))
  await rejected
})

// The one test that starts Chrome under Bun too: its spawning, pipes and clean up differ from Node's.
test('a started browser reports a page and leaves nothing', { timeout: 120_000 }, async () => {
  const html = page('<script>1</script><img src="http://smoke.invalid/a.png">', '')
  await leavesNothingBehind(async (tempRoot) => {
    const found = await check(html, { tempRoot })
    assertFound(found, 'browser script', 'a script from')
    assertFound(found, 'sinkhole', 'smoke.invalid:80')
  })
})
