// Hand-built records of the `stylesheet` and `font` fixtures, packed with the Chrome verifier and
// scored against the live pages: a file whose style text and font the packer wrote must show what
// the page shows, and ask for nothing when it opens offline.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import type {
  CaptureItem,
  CssSegment,
  StylesheetRecord,
  TreeElement,
  TreeNode,
} from '@packmein/core'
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
import { BROWSER_TEST, POLICY, page, scratchPages } from './offline-helpers.ts'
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

// Inline styles: the styles measure reads sheets only, so boxes and pixels against a hand-written
// page, with the image as a data address, are what prove a `style` attribute.
const readPng = () => readFile(join(FIXTURES_ROOT, 'image', 'quarters.png'))
const image = { resource: 'quarters', context: 'image' as const }

/** The page as a hand would write it: the same styles, with the image as a data address. */
function handWritten(png: Uint8Array): string {
  const address = `data:image/png;base64,${Buffer.from(png).toString('base64')}`
  return page(
    [
      '<p style="font-size:28px;color:rgb(180, 0, 0);margin:8px">A large red line</p>',
      `<div style="width:160px;height:120px;background:url(&quot;${address}&quot;) no-repeat;background-size:100% 100%"></div>`,
      '<p style="margin:8px;padding:12px;border:3px solid rgb(0, 0, 160)">A bordered line</p>',
    ].join(''),
    POLICY,
  )
}

async function packedPage(png: Uint8Array) {
  assert.ok(session)
  const body = [
    el('p', { style: 'font-size:28px;color:rgb(180, 0, 0);margin:8px' }, 'A large red line'),
    el('div', {
      style: {
        css: [
          'width:160px;height:120px;background:',
          image,
          ' no-repeat;background-size:100% 100%',
        ],
      },
    }),
    el(
      'p',
      { style: 'margin:8px;padding:12px;border:3px solid rgb(0, 0, 160)' },
      'A bordered line',
    ),
  ]
  return runPack(session, [
    ...records(documentOf(body)),
    ...resourceItems('quarters', 'image/png', png),
  ])
}

test(
  'inline styles pack to a complete file with the boxes and pixels of the hand-written page',
  BROWSER_TEST,
  async () => {
    const png = await readPng()
    const outcome = await packedPage(png)
    assert.equal(outcome.error, undefined, outcome.error?.message)
    assert.ok(outcome.bytes)
    assert.equal(outcome.report?.status, 'complete')
    assert.deepEqual(outcome.report?.losses, [])
    const packed = await write(new TextDecoder().decode(outcome.bytes))
    const reference = await write(handWritten(png))
    assert.deepEqual(await checkOffline(packed), [])

    const boxes = compareBoxes(
      await readSavedBoxes(reference),
      await readSavedBoxes(packed),
      FIXTURE_BOX_LIMIT_PX,
    )
    assert.deepEqual(failedScores(boxes, FIXTURE_BOX_THRESHOLDS), [])
    const pixels = comparePixels(
      await readSavedPixels(reference),
      await readSavedPixels(packed),
      FIXTURE_PIXEL_TOLERANCE,
    )
    assert.deepEqual(failedScores(pixels, fixturePixelThresholds('image')), [])
  },
)

test(
  'a style attribute that holds a remote reference is neutralized and the file asks for nothing',
  BROWSER_TEST,
  async () => {
    assert.ok(session)
    const body = [el('p', { style: 'color:red;background:url(http://hostile.invalid/a.png)' }, 'x')]
    const outcome = await runPack(session, records(documentOf(body)))
    assert.ok(outcome.bytes, outcome.error?.message)
    const html = new TextDecoder().decode(outcome.bytes)
    assert.equal(outcome.report?.status, 'partial')
    assert.doesNotMatch(html, /hostile\.invalid/)
    assert.deepEqual(await check(html), [])
  },
)

test(
  'a token moved out of its data address in a style attribute is refused by the verifier',
  BROWSER_TEST,
  async () => {
    assert.ok(session)
    const page = documentOf([el('p', { style: { css: ['background:', image] } }, 'x')])
    const skeleton = await skeletonOf([
      ...records(page),
      ...resourceItems('quarters', 'image/png', await readPng()),
    ])
    const inAddress = /data:image\/png;base64,(pm[0-9a-f]{32}[0-9a-z]{8})/
    const moved = skeleton.html.replace(inAddress, '$1')
    assert.notEqual(moved, skeleton.html)
    // The tree is edited the same way, so that only the check of the attribute can refuse the file.
    const tree = structuredClone(skeleton.tree)
    const body = tree.root.children[1] as TreeElement
    const paragraph = body.children[0] as TreeElement
    const attribute = paragraph.attributes.find(([name]) => name === 'style')
    assert.ok(attribute)
    attribute[1] = attribute[1].replace(inAddress, '$1')
    const verdict = await chromeVerify(session)(new TextEncoder().encode(moved), tree)
    assert.equal(verdict.ok, false)
    assert.equal(verdict.ok === false && verdict.reason, 'violation')
  },
)

test(
  'hostile style attributes written by a page pack to a file that asks for nothing',
  BROWSER_TEST,
  async () => {
    assert.ok(session)
    const attacks = [
      "background:url('data:image/png;base64,AAAA')",
      'background:url(data:image/png;base64,AAAA)',
      'background:image-set("a.png" 1x)',
      '@import url("data:text/css;base64,AAAA")',
      'background:u\\72l(http://hostile.invalid/e)',
      'x"onload="y',
      'x&quot;onload=1',
      'behavior:url(x.htc);color:red',
      '}behavior:url(x)',
      'content:"</style><script>1</script>"',
    ]
    const body = attacks.map((style) => el('p', { style }, 'x'))
    const outcome = await runPack(session, records(documentOf(body)))
    const html = released(outcome)
    assert.doesNotMatch(html, /hostile\.invalid|\sonload=|<script|@import/)
    assert.deepEqual(await check(html), [])
  },
)
