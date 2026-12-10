import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type CaptureRecord,
  type CssSegment,
  RECORD_LIMITS,
  type StylesheetRecord,
} from '@packmein/core'
import type { PageResourceRequest } from '../src/resource-requests.ts'
import { type ListTools, resolveStylesheets } from '../src/stylesheet-items.ts'

const tools: ListTools = {
  plain: () => Object.create(null) as Record<number, unknown>,
  append: (list, value) => {
    list.push(value)
  },
}

const sheet = (text: string, base?: string, frame = 0): StylesheetRecord => ({
  kind: 'stylesheet',
  frame,
  scope: 0,
  ...(base === undefined ? {} : { base }),
  segments: [text],
})

const resolve = (records: CaptureRecord[], requests: PageResourceRequest[] = []) =>
  resolveStylesheets(tools, records, requests)

const first = (result: ReturnType<typeof resolve>): StylesheetRecord =>
  result.records[0] as StylesheetRecord

const handles = (segments: CssSegment[]) =>
  segments.filter((segment) => typeof segment !== 'string')

test('a relative url() becomes a handle named from the absolute address', () => {
  const result = resolve([sheet('a{background:url(img/a.png)}', 'https://x.test/css/s.css')])
  assert.deepEqual(handles(first(result).segments), [
    { resource: 'https://x.test/css/img/a.png', context: 'image' },
  ])
  assert.deepEqual(result.resourceRequests, [
    {
      handle: 'https://x.test/css/img/a.png',
      url: 'https://x.test/css/img/a.png',
      frame: 0,
      kind: 'image',
      loaded: true,
    },
  ])
})

test('a font src entry is a font request', () => {
  const result = resolve([sheet('@font-face{src:url(f.woff2)}', 'https://x.test/')])
  assert.equal(result.resourceRequests[0]?.kind, 'font')
})

test('the base is not kept on the record', () => {
  const result = resolve([sheet('a{}', 'https://x.test/')])
  assert.equal('base' in first(result), false)
})

test('an address that an image already named keeps its handle and is listed once', () => {
  const known: PageResourceRequest = {
    handle: 'https://x.test/a.png',
    url: 'https://x.test/a.png',
    frame: 0,
    kind: 'image',
    loaded: true,
  }
  const result = resolve(
    [sheet('a{background:url(a.png)} b{background:url(a.png)}', 'https://x.test/')],
    [known],
  )
  assert.equal(result.resourceRequests.length, 1)
  assert.equal(handles(first(result).segments).length, 2)
})

test("two sheets that name one address share a request, in the first sheet's frame", () => {
  const result = resolve([
    sheet('a{background:url(a.png)}', 'https://x.test/', 1),
    sheet('b{background:url(a.png)}', 'https://x.test/', 2),
  ])
  assert.equal(result.resourceRequests.length, 1)
  assert.equal(result.resourceRequests[0]?.frame, 1)
})

test('a relative url() resolves against the base of its own sheet', () => {
  const result = resolve([
    sheet('a{background:url(i.png)}', 'https://x.test/one/s.css'),
    sheet('a{background:url(i.png)}', 'https://x.test/two/s.css'),
  ])
  assert.deepEqual(
    result.resourceRequests.map((request) => request.url),
    ['https://x.test/one/i.png', 'https://x.test/two/i.png'],
  )
})

test('a record without a base is left for the serializer, which neutralizes every url()', () => {
  const record = sheet('a{background:url(a.png)}')
  const result = resolve([record])
  assert.equal(first(result), record)
  assert.deepEqual(result.resourceRequests, [])
})

test('a base that is not http or https neutralizes references and notes the loss', () => {
  const result = resolve([sheet('a{background:url(a.png)}', 'about:blank')])
  assert.deepEqual(handles(first(result).segments), [])
  assert.deepEqual(result.losses, [{ code: 'reference-dropped', detail: 'stylesheet url()' }])
})

test('blob and file addresses are neutralized, a data address is fetched', () => {
  const result = resolve([
    sheet(
      'a{background:url(blob:https://x.test/1)} b{background:url(file:///etc/x)} c{background:url(data:image/png;base64,AAAA)}',
      'https://x.test/',
    ),
  ])
  assert.equal(handles(first(result).segments).length, 1)
  assert.equal(result.resourceRequests.length, 1)
  assert.match(result.resourceRequests[0]?.url ?? '', /^data:image\/png/)
})

test('a removed @import is a style loss, once however many sheets lose one', () => {
  const result = resolve([
    sheet('@import url(x.css); a{}', 'https://x.test/'),
    sheet('@import url(y.css); a{}', 'https://x.test/'),
  ])
  assert.equal(result.losses.filter(({ code }) => code === 'style-dropped').length, 1)
  assert.doesNotMatch(String(first(result).segments[0]), /@import/)
})

test('a sheet that grows past the limit once escaped is emptied alone, with a loss', () => {
  const dense = 'a{content:"<"}'.repeat(70_000)
  assert.ok(dense.length < RECORD_LIMITS.textLength)
  const result = resolve([
    sheet(dense, 'https://x.test/'),
    sheet('b{color:red}', 'https://x.test/'),
  ])
  assert.deepEqual(first(result).segments, [])
  const second = result.records[1] as StylesheetRecord
  assert.equal(second.kind, 'stylesheet')
  assert.deepEqual(second.segments, ['b{color:red}'])
  assert.ok(result.losses.some(({ detail }) => detail === 'sheet too long once rewritten'))
})

test('records that are split or base-less sheets pass through pass through untouched', () => {
  const nodes: CaptureRecord = { kind: 'nodes', frame: 0, ops: [] }
  const split: StylesheetRecord = { ...sheet('a{}', 'https://x.test/'), segments: ['a', 'b{}'] }
  const result = resolve([nodes, split])
  assert.equal(result.records[0], nodes)
  assert.equal(result.records[1], split)
})

test('two addresses that show alike get distinct handles', () => {
  const result = resolve([
    sheet(
      'a{background:url(data:image/png;base64,AAAA)} b{background:url(data:image/png;base64,BBBB)}',
      'https://x.test/',
    ),
  ])
  const names = result.resourceRequests.map((request) => request.handle)
  assert.equal(new Set(names).size, 2)
})

const nodesWithStyle = (value: string, extra: Record<string, unknown> = {}): CaptureRecord => ({
  kind: 'nodes',
  frame: 0,
  ops: [
    {
      op: 'element',
      id: 1,
      parent: 0,
      namespace: 'html',
      name: 'div',
      attributes: [{ name: 'style', value, ...extra }],
    },
  ],
})

const frameOf = (url: string, base?: string): CaptureRecord => ({
  kind: 'frame',
  frame: 0,
  url,
  ...(base === undefined ? {} : { base }),
  compatMode: 'standards',
})

const styleValueOf = (result: ReturnType<typeof resolve>) => {
  const nodes = result.records[1] as Extract<CaptureRecord, { kind: 'nodes' }>
  const op = nodes.ops[0] as Extract<(typeof nodes.ops)[number], { op: 'element' }>
  return op.attributes[0]?.value
}

test('a style attribute with a relative url() becomes CSS with a handle, against the frame address', () => {
  const result = resolve([
    frameOf('https://x.test/dir/page.html'),
    nodesWithStyle('background: url(a.png); width: 5px'),
  ])
  assert.deepEqual(styleValueOf(result), {
    css: [
      'background: ',
      { resource: 'https://x.test/dir/a.png', context: 'image' },
      '; width: 5px',
    ],
  })
  assert.equal(result.resourceRequests[0]?.url, 'https://x.test/dir/a.png')
})

test('a style attribute resolves against the base of its frame when it has one', () => {
  const result = resolve([
    frameOf('https://x.test/dir/page.html', 'https://cdn.test/'),
    nodesWithStyle('background: url(a.png)'),
  ])
  assert.equal(result.resourceRequests[0]?.url, 'https://cdn.test/a.png')
})

test('a style attribute without a fetchable address is left as written', () => {
  const written = 'background: url(blob:https://x.test/1)'
  const result = resolve([frameOf('https://x.test/'), nodesWithStyle(written)])
  assert.equal(styleValueOf(result), written)
  assert.deepEqual(result.resourceRequests, [])
})

test('a style attribute with one fetchable and one neutralized reference notes the loss', () => {
  const result = resolve([
    frameOf('https://x.test/'),
    nodesWithStyle('background: url(a.png), url(blob:https://x.test/1)'),
  ])
  assert.deepEqual(result.losses, [{ code: 'reference-dropped', detail: 'style attribute url()' }])
})

test('an attribute that is not a plain style attribute is left alone', () => {
  const namespaced = nodesWithStyle('background: url(a.png)', { namespace: 'urn:x' })
  const result = resolve([frameOf('https://x.test/'), namespaced])
  assert.equal(result.records[1], namespaced)
})

test('records with nothing to resolve come back as the same objects', () => {
  const frame = frameOf('https://x.test/')
  const nodes = nodesWithStyle('color: red')
  const result = resolve([frame, nodes])
  assert.equal(result.records[0], frame)
  assert.equal(result.records[1], nodes)
})

test('an image that was not loaded is fetched when a sheet draws the same address', () => {
  const known: PageResourceRequest = {
    handle: 'https://x.test/a.png',
    url: 'https://x.test/a.png',
    frame: 0,
    kind: 'image',
    loaded: false,
  }
  const result = resolve([sheet('a{background:url(a.png)}', 'https://x.test/')], [known])
  assert.equal(result.resourceRequests[0]?.loaded, true)
})

test('data addresses shown alike get numbered handles, each once', () => {
  const rules = [1, 2, 3].map((n) => `a{background:url(data:image/png;base64,AA${n})}`).join('')
  const result = resolve([sheet(rules, 'https://x.test/')])
  const names = result.resourceRequests.map((request) => request.handle)
  assert.equal(new Set(names).size, 3)
  assert.match(names[1] as string, / \(2\)$/)
  assert.match(names[2] as string, / \(3\)$/)
})

test('an address that no image named and the page never loaded is left out as style-dropped', () => {
  const rules = 'a{background:url(seen.png)} b{background:url(hover.png)}'
  const result = resolveStylesheets(tools, [sheet(rules, 'https://x.test/')], [], (address) =>
    address.endsWith('seen.png'),
  )
  assert.deepEqual(
    result.resourceRequests.map((request) => request.url),
    ['https://x.test/seen.png'],
  )
  assert.deepEqual(result.losses, [
    { code: 'style-dropped', detail: 'url() of an address that the page never loaded' },
  ])
})

test('an address that an image named is kept whatever the page loaded', () => {
  const known: PageResourceRequest = {
    handle: 'https://x.test/a.png',
    url: 'https://x.test/a.png',
    frame: 0,
    kind: 'image',
    loaded: true,
  }
  const result = resolveStylesheets(
    tools,
    [sheet('a{background:url(a.png)}', 'https://x.test/')],
    [known],
    () => false,
  )
  assert.equal(handles(first(result).segments).length, 1)
  assert.deepEqual(result.losses, [])
})

const FONT_RULES =
  '@font-face{font-family:a;src:url(a.woff2) format("woff2"),url(a.ttf)}@font-face{font-family:b;src:url(b.woff2)}'
const BASE = 'https://x.test/'

test('a font that the page loaded is fetched and one that it never loaded is left out with no loss', () => {
  const result = resolveStylesheets(tools, [sheet(FONT_RULES, BASE)], [], undefined, {
    wasFontLoaded: (address) => address.endsWith('a.woff2'),
  })
  assert.deepEqual(
    result.resourceRequests.map((request) => [request.url, request.kind]),
    [['https://x.test/a.woff2', 'font']],
  )
  assert.deepEqual(first(result).segments, [
    '@font-face{font-family:a;src:',
    { resource: 'https://x.test/a.woff2', context: 'font' },
    ' format("woff2")}@font-face{font-family:b;}',
  ])
  assert.deepEqual(result.losses, [])
})

test('every font is fetched when nothing says which were loaded', () => {
  const result = resolveStylesheets(tools, [sheet(FONT_RULES, BASE)], [])
  assert.equal(result.resourceRequests.length, 3)
})

test('a font data address is kept whether or not the page is said to have loaded it', () => {
  const rules = '@font-face{font-family:a;src:url(data:font/woff2;base64,AAAA)}'
  const result = resolveStylesheets(tools, [sheet(rules, BASE)], [], undefined, {
    wasFontLoaded: () => false,
  })
  assert.equal(result.resourceRequests.length, 1)
})

test('a font that an image request already names is kept', () => {
  const known: PageResourceRequest = {
    handle: 'https://x.test/b.woff2',
    url: 'https://x.test/b.woff2',
    frame: 0,
    kind: 'image',
    loaded: true,
  }
  const result = resolveStylesheets(tools, [sheet(FONT_RULES, BASE)], [known], undefined, {
    wasFontLoaded: () => false,
  })
  assert.deepEqual(
    result.resourceRequests.map((request) => request.url),
    ['https://x.test/b.woff2'],
  )
})

test('the Chrome route leaves out a font that the page never asked for, with no loss', () => {
  const result = resolveStylesheets(tools, [sheet(FONT_RULES, BASE)], [], (address) =>
    address.endsWith('b.woff2'),
  )
  assert.deepEqual(
    result.resourceRequests.map((request) => request.url),
    ['https://x.test/b.woff2'],
  )
  assert.deepEqual(result.losses, [])
})

for (const fonts of ['local', 'omit'] as const) {
  test(`fonts: '${fonts}' lists no request and leaves a handle for each font to the packer`, () => {
    const result = resolveStylesheets(tools, [sheet(FONT_RULES, BASE)], [], () => false, { fonts })
    assert.deepEqual(result.resourceRequests, [])
    assert.equal(handles(first(result).segments).length, 3)
    assert.deepEqual(result.losses, [])
  })
}

test("fonts: 'local' keeps a font that is not an http address out of the reference-dropped loss", () => {
  const rules = '@font-face{font-family:a;src:url(blob:https://x.test/1)}'
  const result = resolveStylesheets(tools, [sheet(rules, BASE)], [], undefined, { fonts: 'local' })
  assert.deepEqual(result.losses, [])
})

test('the same font address in two rules is two handles, none of them requested', () => {
  const rules = '@font-face{src:url(a.woff2)}@font-face{src:url(a.woff2)}'
  const result = resolveStylesheets(tools, [sheet(rules, BASE)], [], undefined, { fonts: 'omit' })
  const names = handles(first(result).segments).map(
    (segment) => (segment as { resource: string }).resource,
  )
  assert.equal(new Set(names).size, 2)
})

/** What the walk leaves for a sheet whose rules the page may not read: an address and no text. */
const unreadable = (base: string): StylesheetRecord => ({
  kind: 'stylesheet',
  frame: 0,
  scope: 0,
  base,
  segments: [],
})

const failedRequests = (failed: boolean) => ({
  didNotLoad: () => failed,
  finalAddress: () => undefined,
})

test('an unreadable sheet is resource-unreadable when the host cannot say what the browser did', () => {
  const result = resolve([unreadable('https://cdn.test/a.css')])
  assert.deepEqual(result.records, [])
  assert.deepEqual(result.losses, [
    {
      code: 'resource-unreadable',
      detail: 'stylesheet https://cdn.test/a.css could not be read by the page',
    },
  ])
})

test('an unreadable sheet whose request failed was not applied, which is informational', () => {
  const result = resolveStylesheets(tools, [unreadable('https://cdn.test/a.css')], [], undefined, {
    requests: failedRequests(true),
  })
  assert.deepEqual(result.records, [])
  assert.deepEqual(
    result.losses.map(({ code }) => code),
    ['stylesheet-not-applied'],
  )
})

test('an unreadable sheet that the browser applied stays resource-unreadable', () => {
  const result = resolveStylesheets(tools, [unreadable('https://cdn.test/a.css')], [], undefined, {
    requests: failedRequests(false),
  })
  assert.deepEqual(
    result.losses.map(({ code }) => code),
    ['resource-unreadable'],
  )
})

test('a linked sheet resolves its references against the address that answered', () => {
  const result = resolveStylesheets(
    tools,
    [
      { kind: 'frame', frame: 0, url: 'https://x.test/page.html', compatMode: 'standards' },
      sheet('a{background:url(img.png)}', 'https://x.test/a/x.css'),
    ],
    [],
    undefined,
    {
      requests: {
        didNotLoad: () => false,
        finalAddress: (address) =>
          address === 'https://x.test/a/x.css' ? 'https://x.test/b/y.css' : undefined,
      },
    },
  )
  const record = result.records[1] as StylesheetRecord
  assert.deepEqual(handles(record.segments), [
    { resource: 'https://x.test/b/img.png', context: 'image' },
  ])
})

test('a style element keeps the document address as its base even when that address was redirected', () => {
  const result = resolveStylesheets(
    tools,
    [
      { kind: 'frame', frame: 0, url: 'https://x.test/a/page.html', compatMode: 'standards' },
      sheet('a{background:url(img.png)}', 'https://x.test/a/page.html'),
    ],
    [],
    undefined,
    {
      requests: {
        didNotLoad: () => false,
        finalAddress: () => 'https://x.test/elsewhere/',
      },
    },
  )
  const record = result.records[1] as StylesheetRecord
  assert.deepEqual(handles(record.segments), [
    { resource: 'https://x.test/a/img.png', context: 'image' },
  ])
})
