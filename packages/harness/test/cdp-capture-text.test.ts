// The first capture through the product's own client: `@packmein/cdp` drives the harness's sealed
// Chrome, runs the injected bundle in an isolated world, reads the walk back in slices and packs
// it with a verifier that runs in a page of its own.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import {
  type CdpClient,
  captureTopFrame,
  chromeVerifier,
  navigate,
  packTopFrame,
  prepareTopFrame,
  SLICE_CHARS,
  walkTopFrame,
} from '@packmein/cdp'
import type { CaptureRecord, Report, Sink, TreeDocument } from '@packmein/core'
import { type CdpNode, type TrueElement, trueRootOf } from '../src/in-chrome.ts'
import { loadManifest } from '../src/manifest.ts'
import { checkOffline } from '../src/open-offline.ts'
import { type FixtureServer, startFixtureServer } from '../src/server.ts'
import { closeTab, openTab, type Tab, TEST_VERSION, withCdpClient } from './cdp-helpers.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import { inPool, type ServedPages, servePages, treeOfRecords } from './snapshot-helpers.ts'
import { ATTACKS, pageHtml } from './snapshot-pages.ts'
import { withinLimit } from './step-limit.ts'
import { assertScoresLikeHandWritten, readLiveMeasures } from './text-scores.ts'

const SLOW_BROWSER_TEST = { ...BROWSER_TEST, timeout: 300_000 }
const STEP_LIMIT_MS = 100_000
const TIME_LIMIT_MS = 280_000
const MEBIBYTE = 1024 * 1024

let folder = ''
let fixtures: FixtureServer
let pages: ServedPages
before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'pm-cdp-capture-'))
  fixtures = await startFixtureServer()
  pages = await servePages({
    ...Object.fromEntries(ATTACKS.map((attack, index) => [fileOf(index), pageHtml(attack)])),
    'decoy.html': `<!doctype html><meta charset="utf-8"><title>decoy</title><script>
      for (const name of ['pm_hook', 'pm_walk', 'pm_holder']) {
        Object.defineProperty(window, name, { value: { walk() { throw new Error('the page answered') } } })
      }
    </script><p>kept</p>`,
    // 30 paragraphs of 299,999 characters, with characters of one, two and four bytes in UTF-8.
    'wide.html': `<!doctype html><meta charset="utf-8"><title>wide</title>${Array.from({ length: 30 }, (_, at) => `<p>${at}:${'é€😀abc'.repeat(42_857)}</p>`).join('')}`,
    // 36 paragraphs of a million characters: a skeleton past the 32 MiB that Chrome verifies.
    'huge.html': `<!doctype html><meta charset="utf-8"><title>huge</title>${Array.from({ length: 36 }, (_, at) => `<p>${at}:${'x'.repeat(1_000_000)}</p>`).join('')}`,
  })
})
after(async () => {
  await Promise.all([pages.close(), fixtures.close(), rm(folder, { recursive: true, force: true })])
})

const fileOf = (index: number) => `attack-${index}.html`
const OPTIONS = { timeLimitMs: TIME_LIMIT_MS }

/** A Chrome that may reach the fixture server and the attack pages, and nothing else. */
const withChrome = <T>(use: (client: CdpClient) => Promise<T>) =>
  withCdpClient([...fixtures.origins, ...pages.server.origins], use, OPTIONS)

const limited = <T>(step: string, work: Promise<T>) => withinLimit(step, STEP_LIMIT_MS, work)

async function collect(items: AsyncIterable<CaptureRecord>): Promise<CaptureRecord[]> {
  const collected: CaptureRecord[] = []
  for await (const item of items) collected.push(item)
  return collected
}

/** The tree that Chrome reports for the page, which runs none of the page's script. */
async function trueTreeOf(tab: Tab) {
  const { root } = await tab.page.session.send<{ root: CdpNode }>('DOM.getDocument', {
    depth: -1,
    pierce: true,
  })
  return trueRootOf(root)
}

function memorySink() {
  const chunks: Uint8Array[] = []
  const sink: Sink = {
    write: async (bytes) => {
      chunks.push(bytes)
    },
  }
  return { sink, bytes: () => Buffer.concat(chunks), writes: () => chunks.length }
}

/** `packTopFrame` on a new tab, closed afterwards. */
async function packPage(
  client: CdpClient,
  url: string,
  options: Partial<Parameters<typeof packTopFrame>[2]> = {},
  tabSettings: Parameters<typeof openTab>[1] = {},
) {
  const tab = await openTab(client, tabSettings)
  const out = memorySink()
  try {
    const report = await limited(
      `packing ${url}`,
      packTopFrame(tab, url, { sink: out.sink, version: TEST_VERSION, ...options }),
    )
    return { report, out }
  } finally {
    await closeTab(tab)
  }
}

async function assertTextFixtureScoresLikeSavedFile(report: Report, bytes: Buffer, url: string) {
  const path = join(folder, 'text.html')
  await writeFile(path, bytes)
  assert.deepEqual(await checkOffline(path), [])
  await assertScoresLikeHandWritten(path, await readLiveMeasures(url, fixtures.origins))
  const expected = (await loadManifest('text')).routes.chrome
  assert.equal(report.status, 'complete')
  assert.equal(report.route, 'chrome')
  assert.equal(report.getters, 'isolated')
  assert.deepEqual(report.resources, expected.resources)
  assert.deepEqual(report.losses, expected.losses)
  assert.equal('flags' in report, false)
}

test(
  'the text fixture, captured through @packmein/cdp, scores like the hand-written file',
  SLOW_BROWSER_TEST,
  async () => {
    const url = `${fixtures.origins[0]}/text/page.html`
    await withChrome(async (client) => {
      const { report, out } = await packPage(client, url)
      assert.equal(report.url, url)
      assert.equal(report.finalUrl, url)
      await assertTextFixtureScoresLikeSavedFile(report, out.bytes(), url)
    })
  },
)

test('the same fixture with page scripts off is copied too', SLOW_BROWSER_TEST, async () => {
  const url = `${fixtures.origins[0]}/text/page.html`
  await withChrome(async (client) => {
    const { report, out } = await packPage(client, url, {}, { javascript: false })
    await assertTextFixtureScoresLikeSavedFile(report, out.bytes(), url)
  })
})

test(
  'on every attack page the records are the tree that Chrome reports without running the page',
  SLOW_BROWSER_TEST,
  async () => {
    await withChrome(async (client) => {
      const everyAttack = ATTACKS.map((_, index) => index)
      const wrong = (
        await inPool(everyAttack, 3, async (index) => {
          const tab = await openTab(client)
          try {
            const capture = await limited(
              `attack ${index}`,
              captureTopFrame(tab, pages.url(fileOf(index))),
            )
            try {
              const records = await collect(capture.items)
              const problems: string[] = []
              try {
                assert.deepEqual(treeOfRecords(records), await trueTreeOf(tab))
              } catch {
                problems.push('the records differ from the tree Chrome reports')
              }
              if (capture.getters !== 'isolated') problems.push(`getters is ${capture.getters}`)
              if (capture.flags.length > 0) problems.push('flags is not empty')
              if (capture.losses.length > 0)
                problems.push(`losses: ${JSON.stringify(capture.losses)}`)
              return problems.length > 0
                ? `"${ATTACKS[index]?.id}": ${problems.join('; ')}`
                : undefined
            } finally {
              await capture.release()
            }
          } finally {
            await closeTab(tab)
          }
        })
      ).filter((problem) => problem !== undefined)
      assert.deepEqual(wrong, [])
    })
  },
)

test(
  'a page that defines the names it could guess cannot see or change the hook',
  SLOW_BROWSER_TEST,
  async () => {
    await withChrome(async (client) => {
      const tab = await openTab(client)
      try {
        const capture = await limited('decoy page', captureTopFrame(tab, pages.url('decoy.html')))
        const records = await collect(capture.items)
        assert.deepEqual(capture.losses, [])
        assert.ok(JSON.stringify(records).includes('kept'))
        const { result } = await tab.page.session.send<{ result: { value: string[] } }>(
          'Runtime.evaluate',
          {
            expression:
              "Object.getOwnPropertyNames(window).filter((name) => name.startsWith('pm_'))",
            returnByValue: true,
          },
        )
        // Only the page's own three decoys: nothing of ours is defined in the page's world.
        assert.deepEqual(result.value.toSorted(), ['pm_hook', 'pm_holder', 'pm_walk'].toSorted())
        await capture.release()
      } finally {
        await closeTab(tab)
      }
    })
  },
)

test('a second walk in the same world finds the same hook', SLOW_BROWSER_TEST, async () => {
  const url = `${fixtures.origins[0]}/text/page.html`
  await withChrome(async (client) => {
    const tab = await openTab(client)
    try {
      const prepared = await prepareTopFrame(tab.page.session)
      const { finalUrl } = await limited('navigating', navigate(tab, url))
      const first = await walkTopFrame(tab.page.session, prepared, finalUrl)
      const second = await walkTopFrame(tab.page.session, prepared, finalUrl)
      assert.deepEqual(second, first)
      assert.ok(first.records.length > 0)
      await prepared.release()
    } finally {
      await closeTab(tab)
    }
  })
})

test(
  'a page that navigates away between the wait and the walk fails the walk, with no records',
  SLOW_BROWSER_TEST,
  async () => {
    await withChrome(async (client) => {
      const tab = await openTab(client)
      try {
        const prepared = await prepareTopFrame(tab.page.session)
        const first = await limited(
          'navigating',
          navigate(tab, `${fixtures.origins[0]}/text/page.html`),
        )
        // The page moves on after the wait has ended: the capture holds the first address.
        await limited('moving on', navigate(tab, pages.url('decoy.html')))
        await assert.rejects(walkTopFrame(tab.page.session, prepared, first.finalUrl), {
          code: 'NAVIGATION',
          message: /navigated away/,
        })
        await prepared.release()
      } finally {
        await closeTab(tab)
      }
    })
  },
)

test('a result of several slices arrives byte for byte', SLOW_BROWSER_TEST, async () => {
  await withChrome(async (client) => {
    const tab = await openTab(client)
    try {
      const capture = await limited('wide page', captureTopFrame(tab, pages.url('wide.html')))
      const records = await collect(capture.items)
      const size = JSON.stringify(records).length
      assert.ok(
        size > 2 * SLICE_CHARS,
        `the walk is ${size} characters, which is not several slices`,
      )
      const [, body] = treeOfRecords(records).children
      assert.deepEqual(
        (body as TrueElement).children.map((paragraph) => (paragraph as TrueElement).children),
        Array.from({ length: 30 }, (_, at) => [`${at}:${'é€😀abc'.repeat(42_857)}`]),
      )
      await capture.release()
    } finally {
      await closeTab(tab)
    }
  })
})

test(
  'a skeleton over 32 MiB is refused with INVALID_INPUT, and the sink stays empty',
  SLOW_BROWSER_TEST,
  async () => {
    await withChrome(async (client) => {
      const tab = await openTab(client)
      const out = memorySink()
      try {
        await assert.rejects(
          limited(
            'huge page',
            packTopFrame(tab, pages.url('huge.html'), {
              sink: out.sink,
              version: TEST_VERSION,
              limits: { nodes: 1000 },
            }),
          ),
          { code: 'INVALID_INPUT', message: new RegExp(`over the ${32 * MEBIBYTE} that`) },
        )
        assert.equal(out.writes(), 0)
      } finally {
        await closeTab(tab)
      }
    })
  },
)

test('an abort ends the capture with ABORTED and writes nothing', SLOW_BROWSER_TEST, async () => {
  await withChrome(async (client) => {
    const tab = await openTab(client)
    const out = memorySink()
    const stop = new AbortController()
    try {
      const capture = packTopFrame(tab, `${fixtures.origins[0]}/text/page.html`, {
        sink: out.sink,
        version: TEST_VERSION,
        signal: stop.signal,
      })
      setTimeout(() => stop.abort(new Error('stopped')), 20)
      await assert.rejects(limited('aborted capture', capture), { code: 'ABORTED' })
      assert.equal(out.writes(), 0)
    } finally {
      await closeTab(tab)
    }
  })
})

test(
  'the verifier judges in a page of its own context, and closes it with itself',
  SLOW_BROWSER_TEST,
  async () => {
    await withChrome(async (client) => {
      const tab = await openTab(client)
      const verifier = chromeVerifier(client)
      const element = (
        name: string,
        children: TreeDocument['root'][] = [],
        attributes: [string, string][] = [],
      ) => ({
        namespace: 'html' as const,
        name,
        attributes,
        children,
      })
      const intended: TreeDocument = {
        doctypeName: 'html',
        compatMode: 'standards',
        extra: [],
        root: element('html', [
          element('head', [element('meta', [], [['charset', 'utf-8']])]),
          element('body'),
        ]),
      }
      const file = '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>'
      const ownPages = async () => {
        const { targetInfos } = await client.send<{
          targetInfos: Array<{ type: string; url: string; browserContextId?: string }>
        }>('Target.getTargets')
        return targetInfos.filter(
          (info) => info.type === 'page' && info.browserContextId !== tab.context.browserContextId,
        )
      }
      try {
        const before = (await ownPages()).length
        assert.deepEqual(await limited('verifying', verifier.verify(Buffer.from(file), intended)), {
          ok: true,
        })
        const during = await ownPages()
        assert.equal(during.length, before + 1)
        await verifier.close()
        assert.equal((await ownPages()).length, before)
      } finally {
        await verifier.close()
        await closeTab(tab)
      }
    })
  },
)
