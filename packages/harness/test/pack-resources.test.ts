// The packer, not the route, says what a resource is: a PNG that a route labels wrongly and gives
// no hash is saved as image/png, and the hash in the report is the one the harness finds when it
// opens the saved file.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import type { ChromeSession } from '../src/in-chrome.ts'
import { FIXTURES_ROOT } from '../src/manifest.ts'
import { readSavedResources } from '../src/resources.ts'
import { documentOf, el, records, resourceItems } from './hostile-build.ts'
import { runPack } from './hostile-run.ts'
import { BROWSER_TEST, scratchPages } from './offline-helpers.ts'
import { openLimitedSession } from './step-limit.ts'

let session: ChromeSession
before(async () => {
  session = await openLimitedSession()
}, BROWSER_TEST)
after(() => session?.close(), BROWSER_TEST)

const pages = scratchPages()

test(
  'a PNG with a lying label and no hash is saved as image/png, with the hash the harness finds',
  BROWSER_TEST,
  async () => {
    const png = await readFile(join(FIXTURES_ROOT, 'image', 'quarters.png'))
    const items = [
      ...records(documentOf([el('img', { src: { resource: 'r1' }, alt: 'quarters' })])),
      ...resourceItems('r1', 'application/octet-stream', png),
    ]
    const outcome = await runPack(session, items)
    assert.equal(outcome.error, undefined)
    assert.ok(outcome.bytes && outcome.report)
    assert.ok(new TextDecoder().decode(outcome.bytes).includes('src="data:image/png;base64,'))

    const [reported] = outcome.report.resources
    assert.equal(reported?.outcome, 'embedded')
    assert.equal(reported?.bytes, png.length)

    const saved = await readSavedResources(
      await pages.write(new TextDecoder().decode(outcome.bytes)),
    )
    assert.deepEqual(
      saved.uses.map(({ kind, hash }) => [kind, hash]),
      [['image', reported?.sha256]],
    )
  },
)
