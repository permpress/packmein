// The fonts option on the Chrome route: `packTopFrame` embeds the fonts that Chrome loaded, leaves
// out the subsets it never asked for, and asks for no font at all under `local` and `omit`.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type CdpClient, packTopFrame } from '@packmein/cdp'
import type { FontsOption } from '@packmein/core'
import { fillOrigins, loadManifest } from '../src/manifest.ts'
import { inTab, memorySink, TEST_VERSION, useFixtureServer, withCdpClient } from './cdp-helpers.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import { withinLimit } from './step-limit.ts'

const SLOW_BROWSER_TEST = { ...BROWSER_TEST, timeout: 300_000 }
const STEP_LIMIT_MS = 100_000
const TIME_LIMIT_MS = 280_000
const SUBSET_PATH = /^\/font-modes\/[a-f]\.ttf$/

const served = useFixtureServer()

async function packFixture(fixture: string, fonts?: FontsOption) {
  const url = `${served().origins[0]}/${fixture}/page.html`
  return withCdpClient(
    served().origins,
    (client: CdpClient) =>
      inTab(client, async (tab) => {
        const out = memorySink()
        const report = await withinLimit(
          `packing ${url}`,
          STEP_LIMIT_MS,
          packTopFrame(tab, url, {
            sink: out.sink,
            version: TEST_VERSION,
            ...(fonts === undefined ? {} : { fonts }),
          }),
        )
        return { report, html: out.bytes().toString('utf8') }
      }),
    { timeLimitMs: TIME_LIMIT_MS },
  )
}

const countOf = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0
const subsetRequests = () =>
  served()
    .requestedPaths()
    .filter((path) => SUBSET_PATH.test(path)).length

test(
  'a font that a shadow root declares again is written once, at the document',
  SLOW_BROWSER_TEST,
  async () => {
    const { report, html } = await packFixture('font-shadow')
    assert.equal(report.status, 'complete')
    assert.deepEqual(report.losses, [])
    assert.equal(countOf(html, /@font-face/g), 1)
    assert.equal(countOf(html, /data:font\/ttf;base64,/g), 1)
  },
)

test(
  'a page that empties its timeline is not noted on the Chrome route, which has no timeline to read',
  SLOW_BROWSER_TEST,
  async () => {
    const { report, html } = await packFixture('font-clash')
    const { resources } = (await loadManifest('font-clash')).routes.chrome
    assert.equal(report.status, 'complete')
    // The page's script is the only loss; the timeline is not noted.
    assert.deepEqual(
      report.losses.map(({ code }) => code),
      (await loadManifest('font-clash')).routes.chrome.losses,
    )
    // Chrome never asked for the shadow root's font, so it is left out and the document's rule is alone.
    assert.deepEqual(
      report.resources.map(({ url }) => url),
      resources.map((address) => fillOrigins(address, served().origins)),
    )
    assert.equal(countOf(html, /@font-face/g), 1)
  },
)

test(
  'fonts embed fetches only the subsets that Chrome loaded, and there is no loss',
  SLOW_BROWSER_TEST,
  async () => {
    const before = subsetRequests()
    const { report, html } = await packFixture('font-modes')
    const { resources } = (await loadManifest('font-modes')).routes.chrome
    assert.deepEqual(
      report.resources.map(({ url }) => url).sort(),
      resources.map((address) => fillOrigins(address, served().origins)).sort(),
    )
    assert.ok(report.resources.every(({ outcome }) => outcome === 'embedded'))
    assert.equal(report.status, 'complete')
    assert.deepEqual(report.losses, [])
    assert.equal(countOf(html, /data:font\/ttf;base64,/g), 3)
    // The page's own loads, and nothing that it never asked for.
    assert.ok(subsetRequests() - before >= 3)
  },
)

for (const fonts of ['local', 'omit'] as const) {
  test(
    `fonts ${fonts} writes no font bytes and reports font-omitted alone`,
    SLOW_BROWSER_TEST,
    async () => {
      const { report, html } = await packFixture('font-modes', fonts)
      assert.equal(report.status, 'complete')
      assert.deepEqual(
        report.losses.map(({ code }) => code),
        ['font-omitted'],
      )
      assert.deepEqual(report.resources, [])
      assert.doesNotMatch(html, /data:font/)
      assert.equal(countOf(html, /@font-face/g), fonts === 'omit' ? 0 : 6)
    },
  )
}
