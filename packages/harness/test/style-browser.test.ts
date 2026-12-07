// Hand-built records of the `stylesheet` and `font` fixtures, packed with the Chrome verifier and
// scored against the live pages: a file whose style text and font the packer wrote must show what
// the page shows, and ask for nothing when it opens offline.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import type { CaptureItem, CssSegment, StylesheetRecord, TreeNode } from '@packmein/core'
import { readLiveBoxes, readSavedBoxes } from '../src/boxes.ts'
import { compare, compareBoxes, comparePixels, compareResources } from '../src/compare.ts'
import { type ChromeSession, chromeVerify } from '../src/in-chrome.ts'
import { FIXTURES_ROOT } from '../src/manifest.ts'
import { checkOffline } from '../src/open-offline.ts'
import { readLivePixels, readSavedPixels } from '../src/pixels.ts'
import { readLiveText, readSavedText } from '../src/reference.ts'
import { readLiveResources, readSavedResources } from '../src/resources.ts'
import { startFixtureServer } from '../src/server.ts'
import {
  FIXTURE_BOX_LIMIT_PX,
  FIXTURE_BOX_THRESHOLDS,
  FIXTURE_PIXEL_TOLERANCE,
  FIXTURE_RESOURCE_THRESHOLDS,
  FIXTURE_THRESHOLDS,
  failedScores,
  fixturePixelThresholds,
} from '../src/thresholds.ts'
import { documentOf, el, records, resourceItems } from './hostile-build.ts'
import { type Outcome, runPack, skeletonOf } from './hostile-run.ts'
import { BROWSER_TEST, scratchPages } from './offline-helpers.ts'
import { FILE_SESSION_LIMIT_MS, openLimitedSession } from './step-limit.ts'

/** Makes the same edit in the first `style` element of the tree that the test makes in the file. */
function moveTokenToImport(nodes: TreeNode[]): boolean {
  for (const node of nodes) {
    if (typeof node === 'string' || !('children' in node)) continue
    if (node.name === 'style') {
      node.children = node.children.map((child) =>
        typeof child === 'string'
          ? child.replace(
              /url\("(data:font\/ttf;base64,pm[0-9a-f]{32}[0-9a-z]{8})"\)/,
              '@import "$1";',
            )
          : child,
      )
      return true
    }
    if (moveTokenToImport(node.children)) return true
  }
  return false
}

// Under Bun the browser tests are skipped, and so are their hooks.
const isBun = 'bun' in process.versions
let session: ChromeSession | undefined
if (!isBun) {
  before(async () => {
    session = await openLimitedSession({ timeLimitMs: FILE_SESSION_LIMIT_MS })
  }, BROWSER_TEST)
  after(() => session?.close(), BROWSER_TEST)
}

const { write, check } = scratchPages()

/** The first child of the head is node 3, after `html` 1 and `head` 2. */
const STYLE_IN_HEAD = 3

const fixtureFile = (name: string, file: string) => readFile(join(FIXTURES_ROOT, name, file))

function sheet(owner: number, segments: CssSegment[]): StylesheetRecord {
  return { kind: 'stylesheet', frame: 0, scope: 0, segments, owner }
}

/** The records of `stylesheet/page.html`: the page's two sheets, as the sheet that the link and its import give. */
async function stylesheetRecords(): Promise<CaptureItem[]> {
  const colours = (await fixtureFile('stylesheet', 'colours.css')).toString()
  const rules = (await fixtureFile('stylesheet', 'page.css')).toString()
  const page = documentOf(
    [
      el('h1', {}, 'Styled heading'),
      el('p', { class: 'note' }, 'A note in a bordered box.'),
      el('p', { class: 'gone' }, 'A line the stylesheet hides.'),
    ],
    [el('style')],
  )
  return records(
    page,
    sheet(STYLE_IN_HEAD, [colours]),
    sheet(STYLE_IN_HEAD, [rules.replace(/@import[^;]*;/, '')]),
  )
}

/** The records of `font/page.html`: the font face names a handle, and the font's bytes follow. */
async function fontRecords(): Promise<CaptureItem[]> {
  const page = documentOf(
    [
      el('p', {}, 'The next line uses a font made of boxes.'),
      el('p', { class: 'boxes' }, 'ABC CAB'),
    ],
    [el('style')],
  )
  const face = '@font-face { font-family: "Packmein Boxes"; src: '
  const use = ' format("truetype"); }\n.boxes { font: 48px "Packmein Boxes", monospace; }'
  return [
    ...records(page, sheet(STYLE_IN_HEAD, [face, { resource: 'boxes', context: 'font' }, use])),
    ...resourceItems('boxes', 'font/ttf', await fixtureFile('font', 'boxes.ttf')),
  ]
}

const FIXTURES: [string, () => Promise<CaptureItem[]>][] = [
  ['stylesheet', stylesheetRecords],
  ['font', fontRecords],
]

function released(outcome: Outcome): string {
  assert.equal(outcome.error, undefined, outcome.error?.message)
  assert.ok(outcome.bytes && outcome.report, 'nothing was released')
  return new TextDecoder().decode(outcome.bytes)
}

for (const [name, build] of FIXTURES) {
  test(
    `the records of "${name}" pack to a complete file that scores 1 on text, resources, styles, boxes and pixels`,
    BROWSER_TEST,
    async () => {
      assert.ok(session)
      const outcome = await runPack(session, await build())
      const html = released(outcome)
      assert.equal(outcome.report?.status, 'complete')
      assert.deepEqual(outcome.report?.losses, [])
      assert.ok(html.includes('<style>'))

      const path = await write(html)
      assert.deepEqual(await checkOffline(path), [])
      const server = await startFixtureServer()
      try {
        const url = `${server.origins[0]}/${name}/page.html`
        const text = compare(await readLiveText(url, server.origins), await readSavedText(path))
        assert.deepEqual(failedScores(text, FIXTURE_THRESHOLDS), [])
        const resources = compareResources(
          await readLiveResources(url, server.origins),
          await readSavedResources(path),
        )
        assert.deepEqual(failedScores(resources, FIXTURE_RESOURCE_THRESHOLDS), [])
        const boxes = compareBoxes(
          await readLiveBoxes(url, server.origins),
          await readSavedBoxes(path),
          FIXTURE_BOX_LIMIT_PX,
        )
        assert.deepEqual(failedScores(boxes, FIXTURE_BOX_THRESHOLDS), [])
        const pixels = comparePixels(
          await readLivePixels(url, server.origins),
          await readSavedPixels(path),
          FIXTURE_PIXEL_TOLERANCE,
        )
        assert.deepEqual(failedScores(pixels, fixturePixelThresholds(name)), [])
      } finally {
        await server.close()
      }
    },
  )
}

test(
  'a neutralized reference makes the file partial, and the file still opens offline asking for nothing',
  BROWSER_TEST,
  async () => {
    assert.ok(session)
    const page = documentOf([el('p', {}, 'x')], [el('style')])
    const css =
      '@import "http://hostile.invalid/a.css";p{background:url(http://hostile.invalid/b.png)}'
    const outcome = await runPack(session, records(page, sheet(STYLE_IN_HEAD, [css])))
    const html = released(outcome)
    assert.equal(outcome.report?.status, 'partial')
    assert.deepEqual(
      outcome.report?.losses.map(({ code }) => code),
      ['style-dropped', 'reference-dropped'],
    )
    assert.doesNotMatch(html, /hostile\.invalid|@import/)
    assert.deepEqual(await check(html), [])
  },
)

test(
  'a token moved from a url() to an @import is refused by the verifier',
  BROWSER_TEST,
  async () => {
    assert.ok(session)
    const skeleton = await skeletonOf(await fontRecords())
    const moved = skeleton.html.replace(
      /url\("data:font\/ttf;base64,(pm[0-9a-f]{32}[0-9a-z]{8})"\)/,
      '@import "$1";',
    )
    assert.notEqual(moved, skeleton.html)
    // The tree is edited the same way, so that only the check of the sheet can refuse the file.
    const tree = structuredClone(skeleton.tree)
    assert.ok(moveTokenToImport([tree.root]))
    const verdict = await chromeVerify(session)(new TextEncoder().encode(moved), tree)
    assert.equal(verdict.ok, false)
    assert.equal(verdict.ok === false && verdict.reason, 'violation')
  },
)

test(
  'a repaired page with a sheet is released, with the warning that its rules may no longer match',
  BROWSER_TEST,
  async () => {
    assert.ok(session)
    const page = documentOf(
      [el('p', {}, 'before', el('div', { class: 'in' }, 'inside'), 'after')],
      [el('style')],
    )
    const css = 'p + div { color: rgb(31 78 160); } .in { border: 1px solid; }'
    const outcome = await runPack(session, records(page, sheet(STYLE_IN_HEAD, [css])))
    const html = released(outcome)
    assert.deepEqual(outcome.report?.losses, [
      {
        code: 'nesting-repaired',
        detail: 'top document: split p (1); style rules may no longer match',
      },
    ])
    assert.equal(outcome.report?.status, 'complete')
    assert.ok(html.includes(css))
    assert.deepEqual(await check(html), [])
  },
)
