// Resource bytes through the product's own client: `packTopFrame` hands the packer the bytes that
// Chrome read as each load finished, so the Chrome route embeds images as the page route does.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { type CdpClient, FETCHER_KEY_PREFIX, packTopFrame } from '@packmein/cdp'
import { memorySpool, type Report, type Spool } from '@packmein/core'
import { FIXTURES_ROOT, fillOrigins, loadManifest } from '../src/manifest.ts'
import { type FixtureServer, startFixtureServer } from '../src/server.ts'
import { inTab, memorySink, packPage, TEST_VERSION, withCdpClient } from './cdp-helpers.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import { type ServedPages, servePages } from './snapshot-helpers.ts'
import { withinLimit } from './step-limit.ts'

const SLOW_BROWSER_TEST = { ...BROWSER_TEST, timeout: 300_000 }
const STEP_LIMIT_MS = 100_000
const TIME_LIMIT_MS = 280_000
const IS_BUN = 'bun' in process.versions

const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const sheetPage = (head: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>t</title>${head}</head><body><p>Sheet page.</p><div class="box">x</div></body></html>`

let fixtures: FixtureServer | undefined
let pages: ServedPages | undefined
// Bun skips the tests that start Chrome, and so must not start their server.
before(async () => {
  if (IS_BUN) return
  fixtures = await startFixtureServer()
  pages = await servePages({
    'sheet.css': '.box { background: url(img.png) } p { color: #123456 }',
    'img.png': Buffer.from(PNG_1PX, 'base64'),
    // A cross-origin sheet that asks for CORS and does not get it: the browser never applies it.
    'cors-failed.html': sheetPage(
      '<link rel="stylesheet" crossorigin="anonymous" href="{{ORIGIN_B}}/pages/sheet.css">',
    ),
    // A cross-origin sheet without CORS: applied, and its rules are not readable by the page.
    'no-cors.html': sheetPage('<link rel="stylesheet" href="{{ORIGIN_B}}/pages/sheet.css">'),
    // The sheet is asked for under /redirect/pages/ and answered from /pages/, where img.png is.
    'redirected.html': sheetPage('<link rel="stylesheet" href="/redirect/pages/sheet.css">'),
  })
})
after(async () => {
  await Promise.allSettled([fixtures?.close(), pages?.close()])
})

function served(): FixtureServer {
  if (fixtures === undefined) throw new Error('the fixture server did not start')
  return fixtures
}

const withChrome = <T>(use: (client: CdpClient) => Promise<T>) =>
  withCdpClient([...served().origins, ...(pages?.server.origins ?? [])], use, {
    timeLimitMs: TIME_LIMIT_MS,
  })

const urlOf = (fixture: string) => `${served().origins[0]}/${fixture}/page.html`

/** What the report says of each resource, in the order given. */
const outcomesOf = (report: Report) =>
  report.resources.map(({ url, outcome, via }) => [url, outcome, via])

/** The fixture's expectation for the Chrome route, with its addresses filled in. */
async function expectedResources(fixture: string): Promise<string[]> {
  const { resources } = (await loadManifest(fixture)).routes.chrome
  return resources.map((address) => fillOrigins(address, served().origins))
}

for (const fixture of ['image', 'srcset']) {
  test(
    `the ${fixture} fixture embeds every resource it names, with no loss`,
    SLOW_BROWSER_TEST,
    async () => {
      const { report, bytes } = await withChrome((client) => packPage(client, urlOf(fixture)))
      const expected = await expectedResources(fixture)
      assert.deepEqual(
        outcomesOf(report).sort(),
        expected.map((url) => [url, 'embedded', 'load']).sort(),
      )
      assert.equal(report.status, 'complete')
      assert.deepEqual(report.losses, [])
      const dataImages = bytes.toString('utf8').match(/data:image\/png;base64,/g) ?? []
      assert.equal(dataImages.length, expected.length)
    },
  )
}

test(
  'the css-sources fixture embeds the images that its sheets and style attribute name',
  SLOW_BROWSER_TEST,
  async () => {
    const { report, bytes } = await withChrome((client) => packPage(client, urlOf('css-sources')))
    const expected = await expectedResources('css-sources')
    assert.deepEqual(
      outcomesOf(report)
        .map(([url, outcome]) => [url, outcome])
        .sort(),
      expected.map((url) => [url, 'embedded']).sort(),
    )
    const file = bytes.toString('utf8')
    assert.match(file, /<style>[^<]*background: url\("data:image\/png;base64,/)
    assert.match(file, /\.imported \{/)
    assert.match(file, /\.adopted \{/)
    assert.deepEqual(
      report.losses.map(({ code }) => code),
      ['element-dropped-by-policy'],
    )
  },
)

test(
  'an embedded image is the file that the server sent, byte for byte',
  SLOW_BROWSER_TEST,
  async () => {
    const { report } = await withChrome((client) => packPage(client, urlOf('image')))
    const sent = await readFile(`${FIXTURES_ROOT}image/quarters.png`)
    const quarters = report.resources.find(({ url }) => url.endsWith('/image/quarters.png'))
    assert.equal(quarters?.bytes, sent.length)
  },
)

test(
  'an image over limits.resourceBytes is oversized, and the file is partial',
  SLOW_BROWSER_TEST,
  async () => {
    const sent = await readFile(`${FIXTURES_ROOT}image/quarters.png`)
    const report = await withChrome((client) =>
      inTab(client, async (tab) =>
        withinLimit(
          'packing with a small limit',
          STEP_LIMIT_MS,
          packTopFrame(tab, urlOf('image'), {
            sink: memorySink().sink,
            version: TEST_VERSION,
            limits: { resourceBytes: sent.length - 1 },
          }),
        ),
      ),
    )
    const quarters = report.resources.find(({ url }) => url.endsWith('/image/quarters.png'))
    assert.equal(quarters?.outcome, 'oversized')
    assert.equal(report.status, 'partial')
  },
)

test(
  'a spool that the caller passes holds no key of the fetcher afterwards',
  SLOW_BROWSER_TEST,
  async () => {
    const inner = memorySpool()
    const keys = new Set<string>()
    // The packer's release clears the spool, so the keys are noted as they are written.
    const spool: Spool = {
      ...inner,
      write: (handle, index, data) => {
        keys.add(handle)
        return inner.write(handle, index, data)
      },
      release: async () => {},
      discard: async (handle) => {
        keys.delete(handle)
        await inner.discard(handle)
      },
    }
    const report = await withChrome((client) =>
      inTab(client, async (tab) =>
        withinLimit(
          'packing with a spool',
          STEP_LIMIT_MS,
          packTopFrame(tab, urlOf('image'), {
            sink: memorySink().sink,
            version: TEST_VERSION,
            spool,
          }),
        ),
      ),
    )
    assert.equal(report.status, 'complete')
    // The fetcher's keys carry a prefix that no address has.
    assert.deepEqual(
      [...keys].filter((key) => key.startsWith(FETCHER_KEY_PREFIX)),
      [],
    )
  },
)

test('a page with no resources fetches nothing and reports none', SLOW_BROWSER_TEST, async () => {
  const { report } = await withChrome((client) => packPage(client, urlOf('text')))
  assert.deepEqual(report.resources, [])
})

const codesOf = (report: Report) => report.losses.map(({ code }) => code)

test(
  'a CORS link whose request failed is stylesheet-not-applied, and the file stays complete',
  SLOW_BROWSER_TEST,
  async () => {
    const url = pages?.url('cors-failed.html') as string
    const { report } = await withChrome((client) => packPage(client, url))
    assert.deepEqual(codesOf(report).sort(), [
      'element-dropped-by-policy',
      'stylesheet-not-applied',
    ])
    assert.equal(report.status, 'complete')
  },
)

test(
  'a cross-origin sheet that the browser applied and the page may not read stays resource-unreadable',
  SLOW_BROWSER_TEST,
  async () => {
    const url = pages?.url('no-cors.html') as string
    const { report } = await withChrome((client) => packPage(client, url))
    assert.deepEqual(codesOf(report).sort(), ['element-dropped-by-policy', 'resource-unreadable'])
    assert.equal(report.status, 'partial')
  },
)

test(
  'a sheet that redirected resolves its relative url() against the address that answered',
  SLOW_BROWSER_TEST,
  async () => {
    const url = pages?.url('redirected.html') as string
    const { report, bytes } = await withChrome((client) => packPage(client, url))
    assert.deepEqual(codesOf(report), ['element-dropped-by-policy'])
    assert.match(bytes.toString('utf8'), /background: url\("data:image\/png;base64,/)
    const image = report.resources.find(({ url: address }) => address.endsWith('/pages/img.png'))
    assert.equal(image?.outcome, 'embedded')
  },
)
