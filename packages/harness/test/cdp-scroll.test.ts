// Scrolling in the product's own client: wheel events reach a real Chrome through `@packmein/cdp`,
// and lazy content that a reader would load by scrolling loads for the copy.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import {
  type CdpClient,
  captureTopFrame,
  navigate,
  type PageSettingsOptions,
  type ScrollOptions,
  type ScrollResult,
  scrollThrough,
} from '@packmein/cdp'
import type { CaptureRecord } from '@packmein/core'
import { LAZY_TILE_COUNT } from '../src/assets.ts'
import { compare } from '../src/compare.ts'
import { FIXTURES_ROOT, loadManifest } from '../src/manifest.ts'
import { checkOffline } from '../src/open-offline.ts'
import { readSavedText } from '../src/reference.ts'
import { type FixtureServer, startFixtureServer } from '../src/server.ts'
import { FIXTURE_THRESHOLDS, failedScores } from '../src/thresholds.ts'
import { closeTab, openTab, type Tab, withCdpClient } from './cdp-helpers.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import { PIXEL, type Site, type SiteFile, startSite } from './request-site.ts'
import { withinLimit } from './step-limit.ts'

const STEP_LIMIT_MS = 60_000
// Ample for a page of 12,000 px even on a loaded machine; the default is a proposal for real pages.
const PATIENT = { scrollMs: 60_000 }
const SECTION_TEXT = 'This section was added when its marker came into view.'

let fixtures: FixtureServer | undefined
let site: Site | undefined

const html = (body: string, head = ''): SiteFile => ({
  body: `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><title>t</title>${head}${body}`,
})
const SCREEN = '<div style="height:100vh"></div>'

before(async () => {
  fixtures = await startFixtureServer()
  site = await startSite(() => ({
    '/short.html': html('<p>short</p>'),
    // The header sits 100 px down and sticks at 20 px once the page is scrolled.
    '/sticky.html': html(
      `<header id="head" style="margin-top:100px;position:sticky;top:20px">head</header>${SCREEN.repeat(6)}`,
    ),
    '/container.html': html(
      `<div id="box" style="height:400px;margin-top:200px;overflow:auto"><div style="height:3000px">inside</div></div>${SCREEN.repeat(5)}`,
    ),
    // Whatever scrolls the page sends it back to the top.
    '/rebound.html': html(
      `${SCREEN.repeat(8)}<script>addEventListener('scroll', () => scrollTo(0, 0))</script>`,
    ),
    // A lazy image that a slow server answers after 20 seconds: the network is never quiet.
    '/slow.html': html(
      `${SCREEN.repeat(4)}<img loading="lazy" src="/slow.png" width="10" height="10">${SCREEN.repeat(4)}`,
    ),
    '/slow.png': { type: 'image/png', body: PIXEL, delayMs: 20_000 },
  }))
})
after(async () => {
  await Promise.allSettled([fixtures?.close(), site?.close()])
})

const served = () => {
  if (fixtures === undefined || site === undefined) throw new Error('the servers did not start')
  return { fixtures, site }
}
const lazyUrl = (page = 'page.html') => `${served().fixtures.origins[0]}/lazy/${page}`
const siteUrl = (path: string) => `${served().site.origins[0]}${path}`

const limited = <T>(step: string, work: Promise<T>) => withinLimit(step, STEP_LIMIT_MS, work)

/** A Chrome that may reach the fixture server and the test site, and nothing else. */
const withChrome = <T>(use: (client: CdpClient) => Promise<T>) =>
  withCdpClient([...served().fixtures.origins, ...served().site.origins], use, {
    timeLimitMs: 110_000,
  })

/** A tab that has navigated to `url` and is ready to be scrolled; closed afterwards. */
async function inLoadedTab<T>(
  client: CdpClient,
  url: string,
  use: (tab: Tab) => Promise<T>,
  settings: Omit<PageSettingsOptions, 'version'> = {},
): Promise<T> {
  const tab = await limited('opening a tab', openTab(client, settings))
  try {
    await limited(`navigating to ${url}`, navigate(tab, url))
    return await use(tab)
  } finally {
    await limited('closing a tab', closeTab(tab))
  }
}

async function layoutOf(tab: Tab) {
  const metrics = await tab.page.session.send<{
    cssContentSize: { height: number }
    cssLayoutViewport: { pageY: number; clientHeight: number }
  }>('Page.getLayoutMetrics')
  return {
    contentHeight: metrics.cssContentSize.height,
    offsetY: metrics.cssLayoutViewport.pageY,
    viewportHeight: metrics.cssLayoutViewport.clientHeight,
  }
}

/** The value of `expression` in the page's own world, which needs page scripts on. */
async function evaluate(tab: Tab, expression: string): Promise<unknown> {
  const { result } = await tab.page.session.send<{ result: { value: unknown } }>(
    'Runtime.evaluate',
    { expression, returnByValue: true },
  )
  return result.value
}

/** The value of `expression` in an isolated world of the top frame, which page scripts off do not stop. */
async function evaluateIsolated(tab: Tab, expression: string): Promise<unknown> {
  const { session } = tab.page
  const { frameTree } = await session.send<{ frameTree: { frame: { id: string } } }>(
    'Page.getFrameTree',
  )
  const { executionContextId } = await session.send<{ executionContextId: number }>(
    'Page.createIsolatedWorld',
    { frameId: frameTree.frame.id, worldName: 'reader' },
  )
  const { result } = await session.send<{ result: { value: unknown } }>('Runtime.evaluate', {
    contextId: executionContextId,
    expression,
    returnByValue: true,
  })
  return result.value
}

const scroll = (tab: Tab, options?: ScrollOptions) =>
  limited('scrolling', scrollThrough(tab, options))

/** The tile images that the capture requested and that arrived. */
function loadedTiles(tab: Tab): number {
  return tab.table
    .all()
    .filter((record) => /\/lazy\/tile-\d\.png$/.test(record.url) && record.status === 200).length
}

async function textOfRecords(items: AsyncIterable<CaptureRecord>): Promise<string> {
  const kept: CaptureRecord[] = []
  for await (const item of items) kept.push(item)
  return JSON.stringify(kept)
}

test(
  'scrolling loads the ten lazy images and the observer section, and the page ends at offset 0',
  BROWSER_TEST,
  async () => {
    await withChrome((client) =>
      inLoadedTab(client, lazyUrl(), async (tab) => {
        assert.equal(loadedTiles(tab), 0, 'no tile loads before the scroll')
        assert.equal(await evaluate(tab, 'document.visibilityState'), 'visible')
        assert.equal(await evaluate(tab, 'document.querySelectorAll("section").length'), 0)
        const result = await scroll(tab, PATIENT)
        assert.equal(result.stopReason, 'bottom')
        assert.equal(result.restored, true)
        assert.ok(result.steps > 1 && result.steps <= 40, `${result.steps} steps`)
        assert.equal(loadedTiles(tab), LAZY_TILE_COUNT)
        assert.equal(await evaluate(tab, 'document.querySelectorAll("section").length'), 1)
        assert.equal((await layoutOf(tab)).offsetY, 0)
        assert.equal(await evaluate(tab, 'scrollY'), 0)
      }),
    )
  },
)

test(
  'the capture with scrolling holds the observer section and the one without does not',
  BROWSER_TEST,
  async () => {
    await withChrome(async (client) => {
      for (const scrolling of [true, false]) {
        const tab = await limited('opening a tab', openTab(client))
        try {
          const capture = await limited(
            'capturing',
            captureTopFrame(tab, lazyUrl(), { scroll: scrolling, timeouts: PATIENT }),
          )
          try {
            const text = await textOfRecords(capture.items)
            assert.equal(text.includes(SECTION_TEXT), scrolling, `scroll: ${scrolling}`)
            assert.equal(loadedTiles(tab), scrolling ? LAZY_TILE_COUNT : 0)
            assert.equal(capture.scrolled?.stopReason, scrolling ? 'bottom' : undefined)
          } finally {
            await capture.release()
          }
        } finally {
          await closeTab(tab)
        }
      }
    })
  },
)

test(
  'with scripts off Chrome loads every lazy image at once, so the scroll adds nothing and the observer section never appears',
  BROWSER_TEST,
  async () => {
    await withChrome((client) =>
      inLoadedTab(
        client,
        lazyUrl(),
        async (tab) => {
          // Chrome 158 does not hold lazy images back when page scripts are off.
          assert.equal(loadedTiles(tab), LAZY_TILE_COUNT)
          const result = await scroll(tab, PATIENT)
          assert.equal(result.stopReason, 'bottom')
          assert.equal(loadedTiles(tab), LAZY_TILE_COUNT)
          // The observer never ran, so the page is as the server sent it. An isolated world reads it.
          assert.equal(
            await evaluateIsolated(tab, 'document.querySelectorAll("section").length'),
            0,
          )
        },
        { javascript: false },
      ),
    )
  },
)

test(
  'an endless feed stops at maxSteps with scroll-limit and the page is put back',
  BROWSER_TEST,
  async () => {
    await withChrome((client) =>
      inLoadedTab(client, lazyUrl('feed.html'), async (tab) => {
        const result = await scroll(tab, { maxSteps: 5 })
        assert.deepEqual(result, { stopReason: 'scroll-limit', steps: 5, restored: true })
        assert.equal((await layoutOf(tab)).offsetY, 0)
      }),
    )
  },
)

test('a page shorter than the viewport gets no wheel event', BROWSER_TEST, async () => {
  await withChrome((client) =>
    inLoadedTab(client, siteUrl('/short.html'), async (tab) => {
      assert.deepEqual(await scroll(tab), { stopReason: 'fits', steps: 0, restored: true })
    }),
  )
})

test(
  'a sticky header is back at its starting place, not stuck where the scroll left it',
  BROWSER_TEST,
  async () => {
    await withChrome((client) =>
      inLoadedTab(client, siteUrl('/sticky.html'), async (tab) => {
        const top = () =>
          evaluate(tab, 'document.getElementById("head").getBoundingClientRect().top')
        assert.equal(await top(), 100)
        const result = await scroll(tab)
        assert.equal(result.restored, true)
        assert.equal(await top(), 100)
      }),
    )
  },
)

test(
  'a scroll container under the wheel takes it: the scroll ends as stuck, the page stays at the top',
  BROWSER_TEST,
  async () => {
    await withChrome((client) =>
      inLoadedTab(client, siteUrl('/container.html'), async (tab) => {
        const result = await scroll(tab)
        assert.equal(result.stopReason, 'stuck')
        assert.equal(result.steps, 1)
        assert.equal((await layoutOf(tab)).offsetY, 0)
        // The known limit: the container itself was scrolled by the wheel and is not put back.
        assert.notEqual(await evaluate(tab, 'document.getElementById("box").scrollTop'), 0)
      }),
    )
  },
)

test(
  'a page that scrolls itself back to the top ends as stuck, without a crash',
  BROWSER_TEST,
  async () => {
    await withChrome((client) =>
      inLoadedTab(client, siteUrl('/rebound.html'), async (tab) => {
        const result = await scroll(tab)
        assert.deepEqual(result, { stopReason: 'stuck', steps: 1, restored: true })
      }),
    )
  },
)

test(
  'scrollMs of 500 on a page that is never quiet stops by the clock and restores the page',
  BROWSER_TEST,
  async () => {
    await withChrome((client) =>
      inLoadedTab(client, siteUrl('/slow.html'), async (tab) => {
        const began = performance.now()
        const result: ScrollResult = await scroll(tab, { scrollMs: 500 })
        const tookMs = performance.now() - began
        assert.equal(result.stopReason, 'scroll-limit')
        assert.equal(result.restored, true)
        assert.equal((await layoutOf(tab)).offsetY, 0)
        // The limit, the step in progress and the restore's own wait: well under the 20 s the image takes.
        assert.ok(tookMs < 8_000, `took ${Math.round(tookMs)} ms`)
      }),
    )
  },
)

test(
  'the hand-written saved file of the lazy fixture is clean offline and holds the scrolled text',
  BROWSER_TEST,
  async () => {
    const file = join(FIXTURES_ROOT, 'lazy', 'saved.html')
    assert.deepEqual(await limited('opening the saved file', checkOffline(file)), [])
    const { routes } = await loadManifest('lazy')
    const scores = compare(
      [...routes.chrome.text, SECTION_TEXT],
      await limited('reading it', readSavedText(file)),
    )
    assert.deepEqual(failedScores(scores, FIXTURE_THRESHOLDS), [])
  },
)
