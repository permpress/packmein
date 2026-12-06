import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CdpClient } from '@packmein/cdp'
import { launchChrome, MIN_CHROME_MAJOR } from '@packmein/node'
import { leavesNothingBehind, processesNaming } from './offline-helpers.ts'

// Starts the installed Chrome under both runtimes, as chrome.test.ts does: pipes, extra descriptors
// and the end of a process group differ between Node and Bun. The page is about:blank, so the
// browser opens no connection but the ones it makes on its own, which the launcher's switches stop.
test('a launched Chrome answers over its pipes and close leaves nothing', {
  timeout: 120_000,
}, async () => {
  await leavesNothingBehind(async (tempRoot) => {
    const savedTempDirectory = process.env.TMPDIR
    process.env.TMPDIR = tempRoot
    let launched: Awaited<ReturnType<typeof launchChrome>>
    try {
      launched = await launchChrome({ launchMs: 60_000 })
    } finally {
      if (savedTempDirectory === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = savedTempDirectory
    }
    const client = new CdpClient(launched.connection)
    try {
      const { product } = await client.send<{ product: string }>('Browser.getVersion')
      assert.match(product, /^(Headless)?Chrome\//)
      assert.ok(launched.version.major >= MIN_CHROME_MAJOR)
      assert.ok(product.includes(`/${launched.version.major}.`), product)
      assert.equal(processesNaming(tempRoot).length > 0, true)
    } finally {
      await launched.close()
    }
    assert.deepEqual(processesNaming(tempRoot), [])
  })
})
