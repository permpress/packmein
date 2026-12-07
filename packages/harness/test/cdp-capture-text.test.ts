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
  TEXT_START,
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
import { assertScoresLikeSavedTextFixture, readLiveMeasures } from './text-scores.ts'

const SLOW_BROWSER_TEST = { ...BROWSER_TEST, timeout: 300_000 }
const STEP_LIMIT_MS = 100_000
const TIME_LIMIT_MS = 280_000
const MEBIBYTE = 1024 * 1024

let folder = ''
let fixtures: FixtureServer | undefined
let pages: ServedPages | undefined
before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'pm-cdp-capture-'))
  fixtures = await startFixtureServer()
  pages = await servePages({
    ...Object.fromEntries(ATTACKS.map((attack, index) => [fileOf(index), pageHtml(attack)])),
    'decoy.html': `<!doctype html><meta charset="utf-8"><title>decoy</title><script>
      for (const name of Object.getOwnPropertyNames(window)) {
        if (name.startsWith('pm_')) throw new Error('the page saw ' + name)
      }
      // The names it could guess, defined with a walk that would give itself away.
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
  await Promise.allSettled([
    pages?.close(),
    fixtures?.close(),
    rm(folder, { recursive: true, force: true }),
  ])
})

const fileOf = (index: number) => `attack-${index}.html`
const textUrl = () => `${served().origins[0]}/text/page.html`

function served(): FixtureServer {
  if (fixtures === undefined) throw new Error('the fixture server did not start')
  return fixtures
}
function attackPages(): ServedPages {
  if (pages === undefined) throw new Error('the page server did not start')
  return pages
}

/** A Chrome that may reach the fixture server and the attack pages, and nothing else. */
const withChrome = <T>(
  use: (client: CdpClient) => Promise<T>,
  timeLimitMs: number = TIME_LIMIT_MS,
) => withCdpClient([...served().origins, ...attackPages().server.origins], use, { timeLimitMs })

const limited = <T>(step: string, work: Promise<T>) => withinLimit(step, STEP_LIMIT_MS, work)

/** A new tab, closed afterwards whatever `use` does. */
async function inTab<T>(
  client: CdpClient,
  use: (tab: Tab) => Promise<T>,
  settings?: Parameters<typeof openTab>[1],
): Promise<T> {
  const tab = await limited('opening a tab', openTab(client, settings))
  try {
    return await use(tab)
  } finally {
    await limited('closing a tab', closeTab(tab))
  }
}

async function collect(items: AsyncIterable<CaptureRecord>): Promise<CaptureRecord[]> {
  const collected: CaptureRecord[] = []
  for await (const item of items) collected.push(item)
  return collected
}

/** The tree that Chrome reports for the page, which runs none of the page's script. */
async function trueTreeOf(tab: Tab) {
  const { root } = await limited(
    'reading the true tree',
    tab.page.session.send<{ root: CdpNode }>('DOM.getDocument', { depth: -1, pierce: true }),
  )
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

/** `packTopFrame` on a new tab. */
function packPage(client: CdpClient, url: string, tabSettings?: Parameters<typeof openTab>[1]) {
  return inTab(
    client,
    async (tab) => {
      const out = memorySink()
      const report = await limited(
        `packing ${url}`,
        packTopFrame(tab, url, { sink: out.sink, version: TEST_VERSION }),
      )
      return { report, bytes: out.bytes() }
    },
    tabSettings,
  )
}

/** Scored after the capture's Chrome has closed, so that the scoring's own browsers do not run against its time limit. */
async function assertTextFixtureScoresLikeSavedFile(report: Report, bytes: Buffer) {
  const url = textUrl()
  const path = join(folder, 'text.html')
  await writeFile(path, bytes)
  assert.deepEqual(await checkOffline(path), [])
  await assertScoresLikeSavedTextFixture(path, await readLiveMeasures(url, served().origins))
  const expected = (await loadManifest('text')).routes.chrome
  assert.equal(report.url, url)
  assert.equal(report.finalUrl, url)
  assert.equal(report.status, 'complete')
  assert.equal(report.route, 'chrome')
  assert.equal(report.getters, 'isolated')
  assert.equal(report.shadowRoots, 'open-only')
  assert.deepEqual(report.resources, expected.resources)
  assert.deepEqual(report.losses, expected.losses)
  assert.equal('flags' in report, false)
}

/** Wraps the session's `send` so that `onKeep` runs when the walk's text is about to be kept, and `seen` lists every method. */
function watchSession(tab: Tab, onKeep: () => void) {
  const seen: string[] = []
  const { session } = tab.page
  const original = session.send.bind(session)
  session.send = ((method, params, options) => {
    seen.push(method)
    const { expression = '' } = (params ?? {}) as { expression?: string }
    if (expression.includes(TEXT_START)) onKeep()
    return original(method, params, options)
  }) as typeof session.send
  return seen
}

test(
  'the text fixture, captured through @packmein/cdp, scores like the hand-written file',
  SLOW_BROWSER_TEST,
  async () => {
    const { report, bytes } = await withChrome((client) => packPage(client, textUrl()))
    await assertTextFixtureScoresLikeSavedFile(report, bytes)
  },
)

test('the same fixture with page scripts off is copied too', SLOW_BROWSER_TEST, async () => {
  const { report, bytes } = await withChrome((client) =>
    packPage(client, textUrl(), { javascript: false }),
  )
  await assertTextFixtureScoresLikeSavedFile(report, bytes)
})

test(
  'on every attack page the records are the tree that Chrome reports without running the page',
  SLOW_BROWSER_TEST,
  async () => {
    const wrong = await withChrome(async (client) => {
      const everyAttack = ATTACKS.map((_, index) => index)
      const problemsOf = await inPool(everyAttack, 3, (index) =>
        inTab(client, async (tab) => {
          const capture = await limited(
            `attack ${index}`,
            captureTopFrame(tab, attackPages().url(fileOf(index))),
          )
          try {
            const records = await limited('collecting', collect(capture.items))
            const problems: string[] = []
            try {
              assert.deepEqual(treeOfRecords(records), await trueTreeOf(tab))
            } catch (error) {
              problems.push(
                `the records differ from the tree Chrome reports (${String(error).slice(0, 120)})`,
              )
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
        }),
      )
      return problemsOf.filter((problem) => problem !== undefined)
    }, 600_000)
    assert.deepEqual(wrong, [])
  },
)

test(
  'a page that defines the names it could guess cannot see or change the hook',
  SLOW_BROWSER_TEST,
  async () => {
    await withChrome((client) =>
      inTab(client, async (tab) => {
        const capture = await limited(
          'decoy page',
          captureTopFrame(tab, attackPages().url('decoy.html')),
        )
        try {
          const records = await limited('collecting', collect(capture.items))
          assert.deepEqual(capture.losses, [])
          // The page's own script threw if it could list any name of ours when it ran.
          assert.deepEqual(treeOfRecords(records), await trueTreeOf(tab))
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
        } finally {
          await capture.release()
        }
      }),
    )
  },
)

test('a second walk in the same world finds the same hook', SLOW_BROWSER_TEST, async () => {
  await withChrome((client) =>
    inTab(client, async (tab) => {
      const prepared = await limited('preparing', prepareTopFrame(tab.page.session))
      try {
        const navigation = await limited('navigating', navigate(tab, textUrl()))
        const first = await limited(
          'first walk',
          walkTopFrame(tab.page.session, prepared, navigation),
        )
        const second = await limited(
          'second walk',
          walkTopFrame(tab.page.session, prepared, navigation),
        )
        assert.deepEqual(second, first)
        assert.ok(first.records.length > 0)
      } finally {
        await prepared.release()
      }
    }),
  )
})

test('a world without the install script is hook-missing', SLOW_BROWSER_TEST, async () => {
  await withChrome((client) =>
    inTab(client, async (tab) => {
      const prepared = await limited('preparing', prepareTopFrame(tab.page.session))
      try {
        const navigation = await limited('navigating', navigate(tab, textUrl()))
        // A world of another name that the early script never reached holds no hook.
        const bare = { ...prepared, names: { ...prepared.names, world: 'bare' } }
        await assert.rejects(limited('walking', walkTopFrame(tab.page.session, bare, navigation)), {
          kind: 'hook-missing',
        })
      } finally {
        await prepared.release()
      }
    }),
  )
})

test(
  'a page that loads the same address again between the wait and the walk fails the walk',
  SLOW_BROWSER_TEST,
  async () => {
    await withChrome((client) =>
      inTab(client, async (tab) => {
        const prepared = await limited('preparing', prepareTopFrame(tab.page.session))
        try {
          const first = await limited('navigating', navigate(tab, textUrl()))
          const second = await limited('loading again', navigate(tab, textUrl()))
          assert.equal(second.finalUrl, first.finalUrl)
          assert.notEqual(second.loaderId, first.loaderId)
          await assert.rejects(
            limited('walking', walkTopFrame(tab.page.session, prepared, first)),
            { code: 'NAVIGATION', message: /navigated away/ },
          )
          // The document on show is the second one, and a walk that names it succeeds.
          assert.ok(
            (await limited('walking', walkTopFrame(tab.page.session, prepared, second))).records
              .length > 0,
          )
        } finally {
          await prepared.release()
        }
      }),
    )
  },
)

test(
  'a page that navigates away between the wait and the walk fails the walk, with no records',
  SLOW_BROWSER_TEST,
  async () => {
    await withChrome((client) =>
      inTab(client, async (tab) => {
        const prepared = await limited('preparing', prepareTopFrame(tab.page.session))
        try {
          const first = await limited('navigating', navigate(tab, textUrl()))
          // The page moves on after the wait has ended: the capture holds the first address.
          await limited('moving on', navigate(tab, attackPages().url('decoy.html')))
          await assert.rejects(
            limited('walking', walkTopFrame(tab.page.session, prepared, first)),
            { code: 'NAVIGATION', message: /navigated away/ },
          )
        } finally {
          await prepared.release()
        }
      }),
    )
  },
)

test(
  'a page that crashes during the walk fails with NAVIGATION instead of hanging',
  SLOW_BROWSER_TEST,
  async () => {
    await withChrome((client) =>
      inTab(client, async (tab) => {
        const prepared = await limited('preparing', prepareTopFrame(tab.page.session))
        try {
          const navigation = await limited('navigating', navigate(tab, textUrl()))
          const { session } = tab.page
          const crash = () => void session.send('Page.crash').catch(() => {})
          watchSession(tab, crash)
          await assert.rejects(limited('walking', walkTopFrame(session, prepared, navigation)), {
            code: 'NAVIGATION',
            // Chrome may answer the walk's command with a lost context before the crash event arrives, and
            // on Linux a crashed page may send no crash event at all, so the command's own limit ends it.
            message: /crashed|context was gone|lost|did not answer/,
          })
        } finally {
          await prepared.release()
        }
      }),
    )
  },
)

test('a result of several slices arrives byte for byte', SLOW_BROWSER_TEST, async () => {
  await withChrome((client) =>
    inTab(client, async (tab) => {
      const capture = await limited(
        'wide page',
        captureTopFrame(tab, attackPages().url('wide.html')),
      )
      try {
        const records = await limited('collecting', collect(capture.items))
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
      } finally {
        await capture.release()
      }
    }),
  )
})

test(
  'a skeleton over 32 MiB is refused with INVALID_INPUT, and the sink stays empty',
  SLOW_BROWSER_TEST,
  async () => {
    await withChrome((client) =>
      inTab(client, async (tab) => {
        const out = memorySink()
        await assert.rejects(
          limited(
            'huge page',
            packTopFrame(tab, attackPages().url('huge.html'), {
              sink: out.sink,
              version: TEST_VERSION,
              limits: { nodes: 1000 },
            }),
          ),
          { code: 'INVALID_INPUT', message: new RegExp(`over the ${32 * MEBIBYTE} that`) },
        )
        assert.equal(out.writes(), 0)
      }),
    )
  },
)

/** The pages that the capture's tab does not own: the verifier's, while it exists. */
async function otherPages(client: CdpClient, tab: Tab) {
  const { targetInfos } = await limited(
    'listing targets',
    client.send<{ targetInfos: Array<{ type: string; browserContextId?: string }> }>(
      'Target.getTargets',
    ),
  )
  return targetInfos.filter(
    (info) => info.type === 'page' && info.browserContextId !== tab.context.browserContextId,
  )
}

test(
  'an abort during the walk ends the capture with ABORTED, writes nothing and releases everything',
  SLOW_BROWSER_TEST,
  async () => {
    await withChrome((client) =>
      inTab(client, async (tab) => {
        const out = memorySink()
        const stop = new AbortController()
        const before = (await otherPages(client, tab)).length
        const seen = watchSession(tab, () => stop.abort(new Error('stopped')))
        await assert.rejects(
          limited(
            'aborted capture',
            packTopFrame(tab, textUrl(), {
              sink: out.sink,
              version: TEST_VERSION,
              signal: stop.signal,
            }),
          ),
          { code: 'ABORTED' },
        )
        assert.equal(out.writes(), 0)
        assert.ok(
          seen.includes('Page.removeScriptToEvaluateOnNewDocument'),
          'the early script was removed',
        )
        assert.equal((await otherPages(client, tab)).length, before)
      }),
    )
  },
)

test(
  'the verifier judges in a page of its own context, and closes it with itself',
  SLOW_BROWSER_TEST,
  async () => {
    await withChrome((client) =>
      inTab(client, async (tab) => {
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
        try {
          const before = (await otherPages(client, tab)).length
          assert.deepEqual(
            await limited('verifying', verifier.verify(Buffer.from(file), intended)),
            { ok: true },
          )
          assert.equal((await otherPages(client, tab)).length, before + 1)
          await limited('closing the verifier', verifier.close())
          assert.equal((await otherPages(client, tab)).length, before)
        } finally {
          await verifier.close()
        }
      }),
    )
  },
)
