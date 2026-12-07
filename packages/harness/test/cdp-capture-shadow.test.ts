// Closed shadow roots through the product's own client: the walk's isolated world cannot see a
// closed root, so a capture that drops one must say so instead of reporting a complete file.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import type { CdpClient } from '@packmein/cdp'
import type { Loss, Report } from '@packmein/core'
import { type FixtureServer, startFixtureServer } from '../src/server.ts'
import { packPage, withCdpClient } from './cdp-helpers.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import { type ServedPages, servePages } from './snapshot-helpers.ts'

const SLOW_BROWSER_TEST = { ...BROWSER_TEST, timeout: 200_000 }
const TIME_LIMIT_MS = 180_000

const page = (body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body>${body}</body></html>`

const CLOSED_FRAME = page(
  `<p>Frame text.</p><div id="host"></div>
   <script>document.getElementById('host').attachShadow({ mode: 'closed' }).innerHTML = '<p>Closed text in a frame.</p>'</script>`,
)

/** Bun skips the tests that start Chrome, so its hooks start nothing either. */
const isBun = 'bun' in process.versions

let fixtures: FixtureServer | undefined
let pages: ServedPages | undefined
before(async () => {
  if (isBun) return
  fixtures = await startFixtureServer()
  pages = await servePages({
    'closed-frame.html': CLOSED_FRAME,
    // The closed root is in a frame that Chrome keeps in a process of its own.
    'closed-parent.html': page(
      '<p>Parent text.</p><iframe src="{{ORIGIN_B}}/pages/closed-frame.html"></iframe>',
    ),
    'open-parent.html': page(
      '<p>Parent text.</p><iframe src="{{ORIGIN_B}}/pages/open-frame.html"></iframe>',
    ),
    'open-frame.html': page(
      `<p>Frame text.</p><div id="host"></div>
       <script>document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = '<p>Open text in a frame.</p>'</script>`,
    ),
  })
})
after(async () => {
  await Promise.allSettled([fixtures?.close(), pages?.close()])
})

function served(): FixtureServer {
  if (fixtures === undefined) throw new Error('the fixture server did not start')
  return fixtures
}
function servedPages(): ServedPages {
  if (pages === undefined) throw new Error('the page server did not start')
  return pages
}

const withChrome = <T>(use: (client: CdpClient) => Promise<T>) =>
  withCdpClient([...served().origins, ...servedPages().server.origins], use, {
    timeLimitMs: TIME_LIMIT_MS,
  })

const droppedRoots = (report: Report): Loss[] =>
  report.losses.filter(({ code }) => code === 'shadow-root-dropped')

test(
  'shadow-closed is partial, with one loss that counts its four hosts',
  SLOW_BROWSER_TEST,
  async () => {
    const { report } = await withChrome((client) =>
      packPage(client, `${served().origins[0]}/shadow-closed/page.html`),
    )
    assert.equal(report.status, 'partial')
    assert.equal(report.shadowRoots, 'open-only')
    assert.deepEqual(droppedRoots(report), [
      {
        code: 'shadow-root-dropped',
        detail: 'shadow roots that could not be read, on 4 closed hosts',
      },
    ])
  },
)

for (const fixture of ['shadow-plain', 'shadow']) {
  test(`${fixture} has only open roots: no loss, complete`, SLOW_BROWSER_TEST, async () => {
    const { report } = await withChrome((client) =>
      packPage(client, `${served().origins[0]}/${fixture}/page.html`),
    )
    assert.equal(report.status, 'complete')
    assert.deepEqual(droppedRoots(report), [])
  })
}

test(
  'a closed root in a frame of another process is counted through that frame',
  SLOW_BROWSER_TEST,
  async () => {
    const { report } = await withChrome((client) =>
      packPage(client, servedPages().url('closed-parent.html')),
    )
    assert.equal(report.status, 'partial')
    assert.deepEqual(droppedRoots(report), [
      {
        code: 'shadow-root-dropped',
        detail: 'shadow roots that could not be read, on 1 closed host',
      },
    ])
  },
)

test('an open root in a frame of another process adds no loss', SLOW_BROWSER_TEST, async () => {
  const { report } = await withChrome((client) =>
    packPage(client, servedPages().url('open-parent.html')),
  )
  assert.equal(report.status, 'complete')
  assert.deepEqual(droppedRoots(report), [])
})
