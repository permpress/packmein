import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cssViolation } from '../src/css-check.ts'
import type { CssSegment, StylesheetRecord, TreeElement } from '../src/index.ts'
import { createTokenCounter, RECORD_LIMITS, serializeFrame, writeTree } from '../src/index.ts'
import { CSS_RESOURCE_SLOTS, FONT_MEDIA_TYPES, IMAGE_MEDIA_TYPES } from '../src/rules.ts'
import {
  bodyHtml,
  build,
  contextFor,
  frameInput,
  frameRecord,
  h,
  iframeOf,
  loadedResource,
  lossCodes,
  type Piece,
  serializePage,
  withFrames,
  withShadow,
} from './helpers.ts'

const NEUTRAL = 'url("data:image/png;base64,iVBORw0KGgo=")'

/** Ids of `serializePage([...])`: html 1, head 2, body 3 and the first child of the body 4. */
const FIRST_IN_BODY = 4

function sheet(segments: CssSegment[], extra: Partial<StylesheetRecord> = {}): StylesheetRecord {
  return { kind: 'stylesheet', frame: 0, scope: 0, segments, ...extra }
}

const image = (resource: string) => ({ resource, context: 'image' as const })
const font = (resource: string) => ({ resource, context: 'font' as const })

function lossOf(result: { losses: { code: string; detail: string }[] }, code: string): string {
  return result.losses.find((loss) => loss.code === code)?.detail ?? ''
}

test('a sheet takes the place of its style element, and the page text of that element is not written', () => {
  const result = serializePage([h('style', {}, 'p{color:blue}'), h('p', {}, 'x')], {
    stylesheets: [sheet(['p{color:red}'], { owner: FIRST_IN_BODY })],
  })
  assert.equal(bodyHtml(result), '<style>p{color:red}</style><p>x</p>')
  assert.deepEqual(result.losses, [])
  assert.equal(writeTree(result.tree), result.html)
})

test('a style element with no sheet is dropped with a loss, as before', () => {
  const result = serializePage([h('style', {}, 'p{color:red}')])
  assert.equal(bodyHtml(result), '')
  assert.deepEqual(result.losses, [{ code: 'style-dropped', detail: 'style element (1)' }])
})

test('a sheet whose owner is a dropped link stands at the link, and the link keeps its policy loss', () => {
  const result = serializePage([h('p', {}, 'a')], {
    head: [h('link', { rel: 'stylesheet', href: 'a.css' }), h('meta', { name: 'x' })],
    stylesheets: [sheet(['p{margin:0}'], { owner: 3 })],
  })
  assert.match(result.html, /<head>.*<style>p\{margin:0\}<\/style><meta name="x"><\/head>/)
  assert.deepEqual(result.losses, [{ code: 'element-dropped-by-policy', detail: 'link (1)' }])
})

test('several sheets of one owner are written in order', () => {
  const result = serializePage([h('style')], {
    stylesheets: [
      sheet(['a{}'], { owner: FIRST_IN_BODY }),
      sheet(['b{}'], { owner: FIRST_IN_BODY, media: 'print' }),
    ],
  })
  assert.equal(bodyHtml(result), '<style>a{}</style><style media="print">b{}</style>')
})

test('an adopted sheet is the last child of the body, after the document sheets', () => {
  const result = serializePage([h('style'), h('p', {}, 'x')], {
    stylesheets: [sheet(['adopted{}']), sheet(['own{}'], { owner: FIRST_IN_BODY })],
  })
  assert.equal(bodyHtml(result), '<style>own{}</style><p>x</p><style>adopted{}</style>')
})

test('two sheets of a shadow scope are the last children of its template, in order', () => {
  const page = withShadow(h('div'), [h('style'), 'in'])
  // html 1, head 2, body 3, div 4, shadow root 5, style 6.
  const result = serializePage([page], {
    stylesheets: [
      sheet(['one{}'], { scope: 5 }),
      sheet(['inner{}'], { scope: 5, owner: 6 }),
      sheet(['two{}'], { scope: 5 }),
    ],
  })
  assert.equal(
    bodyHtml(result),
    '<div><template shadowrootmode="open"><style>inner{}</style>in<style>one{}</style><style>two{}</style></template></div>',
  )
  assert.deepEqual(result.losses, [])
})

test('a sheet in a child frame is written inside that frame, and its token is replaced once', () => {
  const child = {
    ...frameInput(1, []),
    stylesheets: [{ ...sheet(['i{background:', image('png'), '}']), frame: 1 }],
  }
  const top = frameInput(0, [iframeOf(1)])
  const context = withFrames(contextFor({ ...loadedResource('png', 'image/png') }), [top, child])
  const result = serializeFrame(top.frame, top.ops, context)
  const srcdoc = (result.tree.root.children[1] as TreeElement).children[0] as TreeElement
  assert.match(
    srcdoc.srcdoc ? writeTree(srcdoc.srcdoc) : '',
    /<style>i\{background:url\("data:image\/png;base64,tok\w+"\)\}<\/style>/,
  )
  assert.equal(result.uses.length, 1)
  assert.equal(result.html.split(result.uses[0]?.token ?? '?').length, 2)
})

test('a resource of a stylesheet takes a token in a url() of its type', () => {
  const result = serializePage([h('p')], {
    context: contextFor(loadedResource('png', 'image/png'), loadedResource('f', 'font/woff2')),
    stylesheets: [
      sheet(['p{background:', image('png'), '}@font-face{font-family:f;src:', font('f'), '}']),
    ],
  })
  assert.deepEqual(
    result.uses.map((use) => [use.handle, use.mediaType]),
    [
      ['png', 'image/png'],
      ['f', 'font/woff2'],
    ],
  )
  assert.match(bodyHtml(result), /url\("data:image\/png;base64,tok0{7}0"\)/)
  assert.match(bodyHtml(result), /url\("data:font\/woff2;base64,tok0{7}1"\)/)
  assert.deepEqual(result.losses, [])
})

const ALL_TYPES = [...IMAGE_MEDIA_TYPES, ...FONT_MEDIA_TYPES, 'image/svg+xml', 'video/webm']

for (const context of ['image', 'font'] as const) {
  for (const mediaType of ALL_TYPES) {
    const isAllowed = CSS_RESOURCE_SLOTS[context].has(mediaType)
    test(`a ${context} slot ${isAllowed ? 'takes' : 'refuses'} ${mediaType}`, () => {
      const position = context === 'font' ? '@font-face{src:' : 'p{background:'
      const result = serializePage([h('p')], {
        context: contextFor(loadedResource('r', mediaType)),
        stylesheets: [sheet([position, { resource: 'r', context }, '}'])],
      })
      assert.equal(result.uses.length, isAllowed ? 1 : 0)
      assert.equal(bodyHtml(result).includes(NEUTRAL), !isAllowed)
      assert.deepEqual(lossCodes(result), isAllowed ? [] : ['media-type-refused'])
    })
  }
}

test('every type a slot takes is a type the verifier accepts in a url()', () => {
  for (const types of Object.values(CSS_RESOURCE_SLOTS)) {
    for (const mediaType of types) {
      assert.equal(cssViolation(`a{b:url("data:${mediaType};base64,AAAA")}`), undefined, mediaType)
    }
  }
})

test('a font handle in a background, and an image handle in a font src, are neutralized with a style loss', () => {
  const result = serializePage([h('p')], {
    context: contextFor(loadedResource('png', 'image/png'), loadedResource('f', 'font/woff2')),
    stylesheets: [sheet(['p{background:', font('f'), '}@font-face{src:', image('png'), '}'])],
  })
  assert.equal(result.uses.length, 0)
  assert.equal(bodyHtml(result).split(NEUTRAL).length, 3)
  assert.deepEqual(result.losses, [
    {
      code: 'style-dropped',
      detail: 'font handle in image position (1), image handle in font position (1)',
    },
  ])
})

test('a handle with no loaded resource is neutralized with the resource loss, not written live', () => {
  const result = serializePage([h('p')], {
    context: contextFor({ ...loadedResource('r', 'image/png'), status: 'failed' }),
    stylesheets: [sheet(['p{background:', image('r'), '}'])],
  })
  assert.equal(bodyHtml(result), `<p></p><style>p{background:${NEUTRAL}}</style>`)
  assert.deepEqual(lossCodes(result), ['resource-unreadable'])
})

test('an @import and a legacy loader are removed with a style loss', () => {
  const result = serializePage([h('p')], {
    stylesheets: [sheet(['@import url(x.css);p{-moz-binding:url(x);color:red}'])],
  })
  assert.equal(bodyHtml(result), '<p></p><style>/**/p{color:red}</style>')
  assert.deepEqual(result.losses, [
    { code: 'style-dropped', detail: '@import (1), -moz-binding (1)' },
  ])
})

test('a url() with no handle becomes the neutral value and the file loses a reference', () => {
  const result = serializePage([h('p')], {
    stylesheets: [sheet(['p{background:url(https://x.test/a.png)}'])],
  })
  assert.equal(bodyHtml(result), `<p></p><style>p{background:${NEUTRAL}}</style>`)
  assert.deepEqual(result.losses, [{ code: 'reference-dropped', detail: 'stylesheet url() (1)' }])
})

test('a closing style tag and a script in a sheet are written as escapes, so no tag ends the sheet', () => {
  const result = serializePage([h('p')], {
    stylesheets: [sheet(['a::after{content:"</style><script>x</script>"}'])],
  })
  assert.doesNotMatch(bodyHtml(result), /<script|<\/style><|<\/style>[^<]/)
  assert.equal(bodyHtml(result).match(/<\//g)?.length, 2)
  assert.match(bodyHtml(result), /\\3c /)
})

test('text that a parser reads as it stands is written without escapes, and the tree holds the same text', () => {
  const css = 'a>b[x="&amp;"]{content:"a&b"}'
  const result = serializePage([h('p')], { stylesheets: [sheet([css])] })
  assert.equal(bodyHtml(result), `<p></p><style>${css}</style>`)
  const style = (result.tree.root.children[1] as TreeElement).children[1] as TreeElement
  assert.deepEqual(style.children, [css])
})

test('line breaks are written as newlines, and a control character becomes a space, with a loss', () => {
  const result = serializePage([h('p')], {
    stylesheets: [sheet(['a{}\r\nb{}\rc{}\fd{\u0001}'])],
  })
  assert.equal(bodyHtml(result), '<p></p><style>a{}\nb{}\nc{}\nd{ }</style>')
  assert.deepEqual(lossCodes(result), ['control-character-replaced'])
})

test('media is kept only when it holds plain query characters, and a sheet without its condition is never written', () => {
  const kept = serializePage([h('p')], {
    stylesheets: [sheet(['a{}'], { media: '(min-aspect-ratio: 16/9)' })],
  })
  assert.equal(bodyHtml(kept), '<p></p><style media="(min-aspect-ratio: 16/9)">a{}</style>')
  for (const media of ['x" onload="y', '(width >= 600px)', 'a\nb', "x'y", '<b>']) {
    const dropped = serializePage([h('p')], { stylesheets: [sheet(['a{}'], { media })] })
    assert.equal(bodyHtml(dropped), '<p></p>', media)
    assert.deepEqual(dropped.losses, [{ code: 'style-dropped', detail: 'media (1)' }], media)
  }
})

test('a sheet that is empty after rewriting is written as nothing, with no loss', () => {
  const result = serializePage([h('p')], { stylesheets: [sheet([]), sheet([''])] })
  assert.equal(bodyHtml(result), '<p></p>')
  assert.deepEqual(result.losses, [])
})

test('a dropped media takes no token', () => {
  const result = serializePage([h('p')], {
    context: contextFor(loadedResource('png', 'image/png')),
    stylesheets: [sheet(['p{background:', image('png'), '}'], { media: '"' })],
  })
  assert.equal(result.uses.length, 0)
})

test('sheets that no written element or scope takes are reported, one loss each', () => {
  const pieces: Piece[] = [h('div', {}, h('style')), h('script', {}, h('style'))]
  const result = serializePage(pieces, {
    stylesheets: [
      sheet(['a{}'], { owner: 99 }),
      sheet(['b{}'], { scope: 42 }),
      sheet(['c{}'], { owner: 6 }),
    ],
  })
  assert.equal(bodyHtml(result), '<div></div>')
  assert.equal(lossOf(result, 'style-dropped'), 'style element (1), stylesheet record (3)')
})

test('a sheet of a foreign style element or of an owner that is no style or link is not written', () => {
  const svg = { ...h('style'), namespace: 'svg' as const }
  const result = serializePage(
    [{ ...h('svg'), namespace: 'svg' as const, children: [svg] }, h('div')],
    {
      stylesheets: [sheet(['a{}'], { owner: 5 }), sheet(['b{}'], { owner: 6 })],
    },
  )
  assert.equal(bodyHtml(result), '<div></div>')
  assert.equal(lossOf(result, 'style-dropped'), 'stylesheet record (2)')
})

test('a sheet under select, optgroup, option, colgroup or the html element is not written', () => {
  for (const parent of ['select', 'optgroup', 'option', 'colgroup']) {
    const result = serializePage([h(parent, {}, h('style'))], {
      stylesheets: [sheet(['a{}'], { owner: 5 })],
    })
    assert.doesNotMatch(result.html, /<style/, parent)
    assert.match(lossOf(result, 'style-dropped'), /stylesheet record \(1\)/, parent)
  }
  const html = h('html', {}, h('head'), h('body'), h('style'))
  const result = serializeFrame(
    frameRecord(),
    build(html),
    contextFor(),
    [],
    [sheet(['a{}'], { owner: 4 })],
  )
  assert.doesNotMatch(result.html, /<style/)
})

test('a sheet in a shadow root that a parser would not attach is not written', () => {
  const result = serializePage([withShadow(h('img'), [h('style')])], {
    stylesheets: [sheet(['a{}'], { scope: 5, owner: 6 })],
  })
  assert.doesNotMatch(result.html, /<style/)
  assert.deepEqual(lossCodes(result), ['element-dropped', 'style-dropped'])
})

test('an adopted sheet is left out at the depth limit, as its template still is written', () => {
  const written = (depth: number) => {
    let host: Piece = withShadow(h('div'), ['x'])
    for (let level = 1; level < depth; level += 1) host = h('div', {}, host)
    // html 1, head 2, body 3, then one div for each level, the host last, its shadow root next.
    const shadowId = depth + 4
    const result = serializePage([host], { stylesheets: [sheet(['a{}'], { scope: shadowId })] })
    return { sheet: result.html.includes('<style>a{}'), losses: lossCodes(result) }
  }
  assert.deepEqual(written(10), { sheet: true, losses: [] })
  let depth = 10
  while (written(depth).sheet) depth += 1
  assert.ok(depth < 520, `the sheet was written at ${depth} levels`)
  assert.deepEqual(written(depth).losses, ['style-dropped'])
})

test('records of the wrong shape are refused', () => {
  const page = h('html', {}, h('head'), h('body'))
  const run = (sheets: unknown) =>
    serializeFrame(frameRecord(), build(page), contextFor(), [], sheets as never)
  assert.throws(() => run([{ kind: 'state' }]), { code: 'INVALID_INPUT' })
  assert.throws(() => run([sheet([5 as never])]), { code: 'INVALID_INPUT' })
  assert.throws(() => run([sheet([{ resource: 'r', context: 'sound' as never }])]), {
    code: 'INVALID_INPUT',
  })
  assert.throws(
    () =>
      run([
        {
          ...sheet([]),
          get segments(): never {
            throw new Error('boom')
          },
        },
      ]),
    { code: 'INVALID_INPUT' },
  )
  assert.throws(() => run(sheet([])), { code: 'INVALID_INPUT' })
})

test('a handle that follows a name in a sheet is refused', () => {
  assert.throws(() => serializePage([h('p')], { stylesheets: [sheet(['a', image('r')])] }), {
    code: 'INVALID_INPUT',
  })
})

test('a sheet of one million units and one more is refused, as other oversize text is', () => {
  const huge = 'a'.repeat(RECORD_LIMITS.textLength + 1)
  assert.throws(() => serializePage([h('p')], { stylesheets: [sheet([huge])] }), {
    code: 'INVALID_INPUT',
  })
})

test('the written sheets count against the output ceiling', () => {
  const page = build(h('html', {}, h('head'), h('body')))
  const context = { ...contextFor(), maxSkeletonLength: 300 }
  assert.throws(
    () => serializeFrame(frameRecord(), page, context, [], [sheet(['a{b:c}'.repeat(100)])]),
    { code: 'INVALID_INPUT' },
  )
})

test('the token counter is shared by every sheet and attribute of a call', () => {
  const context = contextFor(loadedResource('r', 'image/png'))
  context.nextToken = createTokenCounter()
  const result = serializePage([h('img', { src: { resource: 'r' } })], {
    context,
    stylesheets: [sheet(['p{background:', image('r'), '}'])],
  })
  assert.deepEqual(
    result.uses.map((use) => use.token),
    ['tok00000000', 'tok00000001'],
  )
})

test('a control character before a url() cannot join its name: the text is cleaned before it is read', () => {
  const png = contextFor(loadedResource('i', 'image/png'))
  for (const segments of [
    ['a{background:\x01', image('i'), '}'],
    ['a{background:\x01url(x)}'],
    ['a{b:c\x7furl(x) d\x0b}'],
  ]) {
    const result = serializePage([h('p')], { context: png, stylesheets: [sheet(segments)] })
    const style = bodyHtml(result).match(/<style>(.*)<\/style>/s)?.[1] ?? ''
    assert.equal(cssViolation(style), undefined, JSON.stringify(segments))
    assert.deepEqual(lossCodes(result).includes('control-character-replaced'), true)
  }
})

test('a sheet that grows past the limit once rewritten is dropped before any token is taken', () => {
  const context = contextFor(loadedResource('i', 'image/png'))
  const counter = createTokenCounter()
  // Each `<` in a string is written as a four-character escape, so this text is 20 short of the limit
  // once rewritten, and the handle then takes it past.
  const pad = 'x'.repeat(RECORD_LIMITS.textLength - 438)
  const growing = `a{content:"${'<'.repeat(100)}${pad}"}`
  const result = serializePage([h('p')], {
    context: { ...context, nextToken: counter },
    stylesheets: [sheet(['b{c:', image('i'), '}', growing])],
  })
  assert.equal(bodyHtml(result).includes('<style'), false)
  assert.deepEqual(lossCodes(result), ['style-dropped'])
  assert.equal(counter(), '00000000')
})

test('a record that belongs to another frame is refused', () => {
  assert.throws(() => serializePage([h('p')], { stylesheets: [{ ...sheet(['a{}']), frame: 1 }] }), {
    code: 'INVALID_INPUT',
  })
})

test('each property of a stylesheet record is read once', () => {
  const reads: Record<string, number> = {}
  const counted = <T>(name: string, value: T) => ({
    get [name](): T {
      reads[name] = (reads[name] ?? 0) + 1
      return value
    },
  })
  const record = Object.defineProperties(
    {},
    {
      ...Object.getOwnPropertyDescriptors({ kind: 'stylesheet', frame: 0, scope: 0 }),
      ...Object.getOwnPropertyDescriptors(counted('segments', ['a{}'])),
      ...Object.getOwnPropertyDescriptors(counted('media', 'print')),
      ...Object.getOwnPropertyDescriptors(counted('owner', 4)),
    },
  )
  serializePage([h('style')], { stylesheets: [record as StylesheetRecord] })
  assert.deepEqual(reads, { segments: 1, media: 1, owner: 1 })
})

test('a control character in a sheet is reported against the style element', () => {
  const control = serializePage([h('p')], { stylesheets: [sheet(['p{color:red}\u0001'])] })
  assert.deepEqual(control.losses, [
    { code: 'control-character-replaced', detail: 'style element (1)' },
  ])
})
