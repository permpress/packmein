// The fonts option on the page route, end to end: the bundle saves fixtures in Chrome, and the files
// are read for what they hold. `font-shadow` declares a font in a shadow root and in the document;
// `font-modes` holds six `unicode-range` subsets of which the text uses three; `font-clash` has a
// shadow root and the document declare one family with different fonts, and the page empties its
// resource timing.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import type { FontsOption } from '@packmein/core'
import { evaluateInChrome } from '../src/in-chrome.ts'
import { fillOrigins, loadManifest } from '../src/manifest.ts'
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
import { checkSavedFixture } from './snapshot-sessions.ts'

const SLOW_BROWSER_TEST = { ...BROWSER_TEST, timeout: 300_000 }
const WORLD = 'packmein-font-walker'
const SUBSET_PATH = /^\/font-modes\/[a-f]\.ttf$/

let folder = ''
before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'pm-font-'))
}, BROWSER_TEST)
after(() => rm(folder, { recursive: true, force: true }), BROWSER_TEST)

/** Saves `fixture` with the bundle in a new document, and says how often the server was asked for the font. */
async function capture(fixture: string, fonts?: FontsOption) {
  const server = await startFixtureServer()
  try {
    const hook = randomHookName()
    const options = fonts === undefined ? {} : { fonts }
    const [result] = (await evaluateInChrome([runExpression(hook, JSON.stringify(options))], {
      url: `${server.origins[0]}/${fixture}/page.html`,
      localOrigins: server.origins,
      earlyScripts: [{ source: installScript('new-document', hook) }],
    })) as [RunResult]
    const path = join(folder, `${fixture}-${fonts ?? 'embed'}.html`)
    const file = bytesOf(result)
    await writeFile(path, file)
    const fontRequests = server.requestedPaths().filter((requested) => SUBSET_PATH.test(requested))
    return {
      result,
      html: file.toString('utf8'),
      path,
      fontRequests: fontRequests.length,
      origins: server.origins,
    }
  } finally {
    await server.close()
  }
}

const countOf = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0

test(
  'a font that a shadow root declares again is written once, and the file renders as the page did',
  SLOW_BROWSER_TEST,
  async () => {
    const { report, chunks } = await checkSavedFixture('font-shadow', 'new-document', WORLD, folder)
    assert.equal(report.status, 'complete')
    const html = Buffer.from(chunks.join(''), 'base64').toString('utf8')
    const template = html.slice(html.indexOf('<template'), html.indexOf('</template>'))
    assert.equal(countOf(template, /@font-face/g), 0)
    assert.equal(countOf(html, /@font-face/g), 1)
    assert.ok(html.indexOf('<template') > html.indexOf('@font-face'))
  },
)

test(
  'a page that empties its timeline is saved with every font, and the document font still wins',
  SLOW_BROWSER_TEST,
  async () => {
    const { result, html, path, origins } = await capture('font-clash')
    const expected = (await loadManifest('font-clash')).routes.page
    // The loss only says that every font was fetched, so the file is complete.
    assert.equal(result.report.status, 'complete')
    assert.deepEqual(
      result.report.losses.map(({ code }) => code),
      expected.losses,
    )
    // The page's favicon request may come before or after the clear, so the doubt is one of two.
    const untrusted = result.report.losses.find(({ code }) => code === 'font-timeline-untrusted')
    assert.match(untrusted?.detail ?? '', /^no-(css-)?entries$/)
    // The fallback also embeds the font that the live page never loaded, so the resources
    // measure is not asserted here: it would score that extra font against the file.
    assert.deepEqual(
      result.report.resources.map(({ url }) => url).sort(),
      expected.resources.map((address) => fillOrigins(address, origins)).sort(),
    )
    // The rule of the shadow root comes first, in a `style` before the document's own.
    assert.equal(countOf(html, /@font-face/g), 2)
    assert.match(html, /<style>@font-face[^<]*<\/style>\s*<style>@font-face/)
    assert.ok(html.indexOf('<style>@font-face') < html.indexOf('<template'))
    assert.deepEqual(await checkOffline(path, { engine: 'chromium' }), [])
  },
)

test(
  'fonts embed fetches the subsets that the page used and leaves the others out with no loss',
  SLOW_BROWSER_TEST,
  async () => {
    const { result, html, path, fontRequests, origins } = await capture('font-modes')
    const expected = (await loadManifest('font-modes')).routes.page.resources
    assert.equal(result.report.status, 'complete')
    assert.deepEqual(result.report.losses, [])
    assert.deepEqual(
      result.report.resources.map(({ url }) => url).sort(),
      expected.map((address) => fillOrigins(address, origins)).sort(),
    )
    assert.equal(result.report.resources.length, 3)
    assert.ok(result.report.resources.every(({ outcome }) => outcome === 'embedded'))
    assert.equal(countOf(html, /data:font\/ttf;base64,/g), 3)
    // Three loads by the page, three by the capture; the unused subsets were never asked for.
    assert.equal(fontRequests, 6)
    assert.deepEqual(await checkOffline(path, { engine: 'chromium' }), [])
  },
)

for (const fonts of ['local', 'omit'] as const) {
  test(
    `fonts ${fonts} writes no font bytes, fetches nothing, and reports font-omitted alone`,
    SLOW_BROWSER_TEST,
    async () => {
      const { result, html, path, fontRequests } = await capture('font-modes', fonts)
      assert.equal(result.report.status, 'complete')
      assert.deepEqual(
        result.report.losses.map(({ code }) => code),
        ['font-omitted'],
      )
      assert.deepEqual(result.report.resources, [])
      assert.doesNotMatch(html, /data:font/)
      // Only the page's own loads reach the server.
      assert.equal(fontRequests, 3)
      // Each subset keeps its `local()` source under `local`.
      assert.equal(countOf(html, /@font-face/g), fonts === 'omit' ? 0 : 6)
      assert.match(html, /ABC CAB/)
      assert.deepEqual(await checkOffline(path, { engine: 'chromium' }), [])
    },
  )
}
