import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type CaptureItem, type CssSegment, pack, type StylesheetRecord } from '../src/index.ts'
import { build, h, iframeOf, type Piece } from './helpers.ts'
import {
  collectingSink,
  nodesItems,
  pageItems,
  pageOf,
  platformBase64,
  recordingVerifier,
  resourceItems,
  setupFor,
  TOKEN_PATTERN,
  TOP,
} from './pack-helpers.ts'
import { ruleVerifier } from './repair-helpers.ts'

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

/** The ids of `pageOf(h('style'), ...)`: html 1, head 2, body 3, style 4. */
const STYLE_ID = 4

const sheet = (segments: CssSegment[], extra: Partial<StylesheetRecord> = {}): CaptureItem => ({
  kind: 'stylesheet',
  frame: 0,
  scope: 0,
  segments,
  ...extra,
})

const FONT = Uint8Array.of(0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4, 5, 6)

test('a sheet with a font is packed: the token is replaced by the base64 of the font and the file is complete', async () => {
  const out = collectingSink()
  const verify = recordingVerifier()
  const report = await pack(
    [
      ...pageItems(pageOf(h('style'), h('p', {}, 'x'))),
      sheet(
        ['@font-face{font-family:f;src:', { resource: 'f', context: 'font' }, '}p{color:red}'],
        {
          owner: STYLE_ID,
        },
      ),
      ...resourceItems('f', FONT, undefined, { mediaType: 'font/woff2' }),
    ],
    setupFor(out.sink, { verify: verify.verify }),
  )
  const html = text(out.bytes())
  assert.ok(
    html.includes(`src:url("data:font/woff2;base64,${platformBase64(FONT)}")}p{color:red}</style>`),
  )
  assert.doesNotMatch(html, TOKEN_PATTERN)
  assert.equal(report.status, 'complete')
  assert.deepEqual(report.losses, [])
  assert.deepEqual(
    report.resources.map(({ outcome, bytes }) => [outcome, bytes]),
    [['embedded', FONT.length]],
  )
  assert.equal(verify.texts.length, 1)
})

test('a removed @import leaves the file complete, and a neutralized url() makes it partial', async () => {
  const removed = collectingSink()
  const first = await pack(
    [...pageItems(pageOf(h('p'))), sheet(['@import "x.css";p{color:red}'])],
    setupFor(removed.sink),
  )
  assert.equal(first.status, 'complete')
  assert.deepEqual(
    first.losses.map(({ code }) => code),
    ['style-dropped'],
  )

  const neutralized = collectingSink()
  const second = await pack(
    [...pageItems(pageOf(h('p'))), sheet(['p{background:url(x.png)}'])],
    setupFor(neutralized.sink),
  )
  assert.equal(second.status, 'partial')
  assert.deepEqual(
    second.losses.map(({ code }) => code),
    ['reference-dropped'],
  )
})

test('an image that a sheet uses is embedded and reported like one that an element uses', async () => {
  const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1)
  const out = collectingSink()
  const report = await pack(
    [
      ...pageItems(pageOf(h('p'))),
      sheet(['p{background:', { resource: 'img', context: 'image' }, '}']),
      ...resourceItems('img', png),
    ],
    setupFor(out.sink),
  )
  assert.deepEqual(
    report.resources.map(({ outcome }) => outcome),
    ['embedded'],
  )
  assert.ok(text(out.bytes()).includes(`url("data:image/png;base64,${platformBase64(png)}")`))
})

test('the token nonce avoids the text of a sheet', async () => {
  const draws = ['a'.repeat(32), 'b'.repeat(32)]
  const out = collectingSink()
  await pack(
    [...pageItems(pageOf(h('p'))), sheet([`p::after{content:"pm${'a'.repeat(32)}"}`])],
    setupFor(out.sink, { randomHex: () => draws.shift() ?? '' }),
  )
  assert.equal(draws.length, 0)
})

test('a sheet of a frame that has no frame record is refused', async () => {
  const out = collectingSink()
  await assert.rejects(
    pack([...pageItems(pageOf(h('p'))), sheet(['a{}'], { frame: 7 })], setupFor(out.sink)),
    { code: 'INVALID_INPUT' },
  )
  assert.equal(out.writes.length, 0)
})

test('a repair in a frame with a sheet says that style rules may no longer match', async () => {
  const out = collectingSink()
  const report = await pack(
    [
      ...pageItems(pageOf(h('style'), h('p', {}, 'a', h('div', {}, 'b')))),
      sheet(['p+div{color:red}'], { owner: STYLE_ID }),
    ],
    setupFor(out.sink, { verify: ruleVerifier() }),
  )
  assert.deepEqual(report.losses, [
    {
      code: 'nesting-repaired',
      detail: 'top document: split p (1); style rules may no longer match',
    },
  ])
})

test('a repair in a frame with no sheet keeps the loss text it had', async () => {
  const out = collectingSink()
  const report = await pack(
    pageItems(pageOf(h('style'), h('p', {}, 'a', h('div', {}, 'b')))),
    setupFor(out.sink, { verify: ruleVerifier() }),
  )
  assert.deepEqual(
    report.losses.map(({ code, detail }) => [code, detail]),
    [
      ['style-dropped', 'style element (1)'],
      ['nesting-repaired', 'top document: split p (1)'],
    ],
  )
})

test('a producer that changes a segment after its record was read does not change the file', async () => {
  const handle = { resource: 'img', context: 'image' as const }
  const record = sheet(['p{background:', handle, '}']) as StylesheetRecord
  const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1)
  const out = collectingSink()
  async function* items(): AsyncGenerator<CaptureItem> {
    yield* pageItems(pageOf(h('p')))
    yield record
    // Read as the next item is asked for, so the record has already been copied.
    yield* resourceItems('img', png)
    record.segments[0] = 'p{background:url(https://evil.test/x)}//'
    handle.resource = 'other'
  }
  await pack(items(), setupFor(out.sink))
  assert.doesNotMatch(text(out.bytes()), /evil\.test/)
  assert.ok(text(out.bytes()).includes(platformBase64(png)))
})

const REPAIRED_BODY = [h('p', {}, 'a', h('div', {}, 'b'))]

/** A top document holding an iframe of frame 1, then frame 1's own document. Sheets name node 4, the first in a body or head. */
async function lossesOf(top: Piece[], child: Piece[], sheetFrame: 0 | 1): Promise<string[]> {
  const report = await pack(
    [
      ...pageItems(pageOf(...top, iframeOf(1))),
      { ...TOP, frame: 1 },
      ...nodesItems(build(pageOf(...child)), 1),
      sheet(['a{}'], { frame: sheetFrame, owner: STYLE_ID }),
    ],
    setupFor(collectingSink().sink, { verify: ruleVerifier() }),
  )
  return report.losses.filter(({ code }) => code === 'nesting-repaired').map(({ detail }) => detail)
}

test('the style warning goes to a repaired frame that has a sheet, and to no other', async () => {
  const styled = [h('style')]
  const inChild = await lossesOf(REPAIRED_BODY, [...styled, ...REPAIRED_BODY], 1)
  assert.equal(inChild.length, 2)
  assert.match(inChild[0] ?? '', /^top document: split p \(1\)$/)
  assert.match(inChild[1] ?? '', /^frame .*split p \(1\); style rules may no longer match$/)
  const withSheetInChild = await lossesOf(REPAIRED_BODY, styled, 1)
  assert.equal(withSheetInChild.length, 1)
  assert.match(withSheetInChild[0] ?? '', /^top document: split p \(1\)$/)
  const withSheetInTop = await lossesOf([...styled, ...REPAIRED_BODY], REPAIRED_BODY, 0)
  assert.equal(withSheetInTop.length, 2)
  assert.match(withSheetInTop[0] ?? '', /^top document: .*style rules may no longer match$/)
  assert.match(withSheetInTop[1] ?? '', /^frame .*split p \(1\)$/)
})

test('a sheet in a nested frame is written and its token replaced, at depth one and two', async () => {
  const out = collectingSink()
  const report = await pack(
    [
      ...pageItems(pageOf(h('style'), iframeOf(1))),
      { ...TOP, frame: 1 },
      ...nodesItems(build(pageOf(h('style'), iframeOf(2))), 1),
      { ...TOP, frame: 2 },
      ...nodesItems(build(pageOf(h('style'), h('p', {}, 'x'))), 2),
      sheet(['@font-face{src:', { resource: 'f', context: 'font' }, '}'], {
        frame: 1,
        owner: STYLE_ID,
      }),
      sheet(['@font-face{src:', { resource: 'f', context: 'font' }, '}'], {
        frame: 2,
        owner: STYLE_ID,
      }),
      ...resourceItems('f', FONT, undefined, { mediaType: 'font/woff2' }),
    ],
    setupFor(out.sink),
  )
  const html = text(out.bytes())
  assert.doesNotMatch(html, TOKEN_PATTERN)
  assert.equal(report.status, 'complete')
  assert.equal(html.split('data:font/woff2;base64,').length - 1, 2)
})

test('a sheet whose handles would pass the size limit once written is refused when it is read', async () => {
  const many = Array.from({ length: 20_000 }, () => ['', { resource: 'f', context: 'font' }]).flat()
  await assert.rejects(
    pack(
      [...pageItems(pageOf(h('style'))), sheet(many as CssSegment[], { owner: STYLE_ID })],
      setupFor(collectingSink().sink),
    ),
    { code: 'INVALID_INPUT' },
  )
})

const fontPage = (): CaptureItem[] => [
  ...pageItems(pageOf(h('style'), h('p', {}, 'x'))),
  sheet(
    ['@font-face{font-family:f;src:local(F),', { resource: 'f', context: 'font' }, '}p{color:red}'],
    {
      owner: STYLE_ID,
    },
  ),
  ...resourceItems('f', FONT, undefined, { mediaType: 'font/woff2' }),
]

test("fonts: 'local' packs a file with no font bytes, a complete report and the font's resource discarded", async () => {
  const out = collectingSink()
  const report = await pack(fontPage(), setupFor(out.sink, { options: { fonts: 'local' } }))
  const html = text(out.bytes())
  assert.ok(html.includes('src:local(F)}p{color:red}'))
  assert.doesNotMatch(html, /data:font/)
  assert.equal(report.status, 'complete')
  assert.deepEqual(report.losses, [{ code: 'font-omitted', detail: 'local (1)' }])
  assert.deepEqual(report.resources, [])
})

test("fonts: 'omit' writes no font rule and no font bytes", async () => {
  const out = collectingSink()
  const report = await pack(fontPage(), setupFor(out.sink, { options: { fonts: 'omit' } }))
  assert.doesNotMatch(text(out.bytes()), /font-face|data:font/)
  assert.equal(report.status, 'complete')
  assert.deepEqual(report.losses, [{ code: 'font-omitted', detail: 'omit (1)' }])
})

test('a fonts option that is not embed, local or omit is refused, and so is one that cannot be read', async () => {
  for (const options of [
    { fonts: 'all' },
    {
      get fonts(): string {
        throw new Error('hostile')
      },
    },
  ]) {
    await assert.rejects(
      pack(fontPage(), setupFor(collectingSink().sink, { options: options as never })),
      { code: 'INVALID_INPUT' },
    )
  }
})
