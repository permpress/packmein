// The first end-to-end test: the walker reads the live "text" fixture in Chrome, in an isolated
// world, and the packer and verifier turn its records into a file that scores like the
// hand-written one.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { evaluateInChrome } from '../src/in-chrome.ts'
import { loadManifest } from '../src/manifest.ts'
import { checkOffline } from '../src/open-offline.ts'
import { startFixtureServer } from '../src/server.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import {
  bytesOf,
  installScript,
  type RunResult,
  randomHookName,
  runExpression,
} from './snapshot-helpers.ts'
import { assertScoresLikeSavedTextFixture, readLiveMeasures } from './text-scores.ts'

const SLOW_BROWSER_TEST = { ...BROWSER_TEST, timeout: 300_000 }
const WORLD = 'packmein-walker'

let folder = ''
before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'pm-snapshot-'))
})
after(() => rm(folder, { recursive: true, force: true }))

test(
  'the file that the bundle makes of the text fixture scores like the hand-written one',
  SLOW_BROWSER_TEST,
  async () => {
    const server = await startFixtureServer()
    try {
      const url = `${server.origins[0]}/text/page.html`
      const hook = randomHookName()
      const [result] = (await evaluateInChrome([runExpression(hook)], {
        url,
        localOrigins: server.origins,
        earlyScripts: [{ source: installScript('isolated-world', hook), worldName: WORLD }],
        world: WORLD,
      })) as [RunResult]

      const path = join(folder, 'text.html')
      await writeFile(path, bytesOf(result))
      assert.deepEqual(await checkOffline(path), [])

      await assertScoresLikeSavedTextFixture(path, await readLiveMeasures(url, server.origins))

      const expected = (await loadManifest('text')).routes.page
      assert.equal(result.report.status, 'complete')
      assert.equal(result.report.route, 'page')
      assert.deepEqual(result.report.resources, expected.resources)
      assert.deepEqual(result.report.losses, expected.losses)
      assert.equal(result.report.getters, 'isolated')
      assert.equal('flags' in result.report, false)
    } finally {
      await server.close()
    }
  },
)
