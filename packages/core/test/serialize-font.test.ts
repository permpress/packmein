import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rewriteSegments } from '../src/css.ts'
import { splitFontFaces } from '../src/font-faces.ts'
import type { CssSegment, FontsOption, StylesheetRecord } from '../src/index.ts'
import { bodyHtml, contextFor, h, loadedResource, serializePage, withShadow } from './helpers.ts'

/** Ids of `serializePage([withShadow(h('div'), ...)])`: html 1, head 2, body 3, div 4, shadow root 5. */
const SHADOW = 5

function sheet(segments: CssSegment[], extra: Partial<StylesheetRecord> = {}): StylesheetRecord {
  return { kind: 'stylesheet', frame: 0, scope: 0, segments, ...extra }
}

const font = (resource: string) => ({ resource, context: 'font' as const })

const FACE = '@font-face{font-family:f;src:'

function contextWith(fonts?: FontsOption) {
  const context = contextFor(loadedResource('f', 'font/woff2'), loadedResource('g', 'font/woff2'))
  return fonts === undefined ? context : { ...context, fonts }
}

function serialize(
  body: Parameters<typeof serializePage>[0],
  stylesheets: StylesheetRecord[],
  fonts?: FontsOption,
) {
  return serializePage(body, { stylesheets, context: contextWith(fonts) })
}

const shadowPage = () => [withShadow(h('div'), ['in'])]

test('a font rule of a shadow root is written at the end of the first document sheet', () => {
  const result = serialize(shadowPage(), [
    sheet(['p{color:red}']),
    sheet(['.a{}', FACE, font('f'), '}'], { scope: SHADOW }),
    sheet(['b{}']),
  ])
  const body = bodyHtml(result)
  assert.match(body, /<template shadowrootmode="open">in<style>\.a\{\}<\/style><\/template>/)
  assert.match(
    body,
    /<style>p\{color:red\}@font-face\{font-family:f;src:url\("data:font\/woff2;base64,\w+"\)\}<\/style>/,
  )
  assert.match(body, /<style>b\{\}<\/style>$/)
  assert.deepEqual(result.losses, [])
})

test('a shadow sheet that holds only a font rule is not written at all', () => {
  const result = serialize(shadowPage(), [
    sheet(['p{}']),
    sheet([FACE, font('f'), '}'], { scope: SHADOW }),
  ])
  assert.doesNotMatch(bodyHtml(result), /<template shadowrootmode="open"><style>/)
})

test('with no document sheet the rules get a style after the head scaffold', () => {
  const result = serialize(
    shadowPage(),
    [sheet([FACE, font('f'), '}'], { scope: SHADOW })],
    'embed',
  )
  const head = result.html.slice(result.html.indexOf('<head>'), result.html.indexOf('</head>'))
  assert.match(head, /x-dns-prefetch-control" content="off"><style>@font-face/)
})

test('a document sheet with a media condition cannot carry the rules', () => {
  const result = serialize(shadowPage(), [
    sheet(['p{}'], { media: 'print' }),
    sheet([FACE, font('f'), '}'], { scope: SHADOW }),
  ])
  assert.match(bodyHtml(result), /<style media="print">p\{\}<\/style>/)
  assert.match(result.html, /<\/meta><style>@font-face|content="off"><style>@font-face/)
})

test('a rule of a shadow sheet with a media condition keeps it', () => {
  const result = serialize(shadowPage(), [
    sheet(['p{}']),
    sheet([FACE, font('f'), '}'], { scope: SHADOW, media: 'print' }),
  ])
  assert.match(bodyHtml(result), /p\{\}@media print\{@font-face\{/)
})

test('a font rule inside @media travels with its wrapper and the other rules stay', () => {
  const result = serialize(shadowPage(), [
    sheet(['p{}']),
    sheet(['@media (min-width:1px){.a{color:red}', FACE, font('f'), '}}'], { scope: SHADOW }),
  ])
  const body = bodyHtml(result)
  assert.match(body, /<style>@media \(min-width:1px\)\{\.a\{color:red\}\}<\/style>/)
  assert.match(body, /<style>p\{\}@media \(min-width:1px\)\{@font-face\{font-family:f;/)
})

test('a sheet that ends in an at-rule prelude is ended before the rules are appended', () => {
  const result = serialize(shadowPage(), [
    sheet(['p{}@media x']),
    sheet([FACE, font('f'), '}'], { scope: SHADOW }),
  ])
  assert.match(bodyHtml(result), /<style>p\{\}@media x;@font-face\{/)
})

test('a sheet that ends in a selector is closed with an empty block', () => {
  const result = serialize(shadowPage(), [
    sheet(['a']),
    sheet([FACE, font('f'), '}'], { scope: SHADOW }),
  ])
  assert.match(bodyHtml(result), /<style>a\{\}@font-face\{/)
})

test('a sheet that ends in a layer statement without its semicolon gets one', () => {
  const result = serialize(shadowPage(), [
    sheet(['@layer a, b']),
    sheet([FACE, font('f'), '}'], { scope: SHADOW }),
  ])
  assert.match(bodyHtml(result), /<style>@layer a, b;@font-face\{/)
})

test('a sheet that ends in an open block, string or comment is closed by the rewriter first', () => {
  for (const [open, closed] of [
    ['a{color:red', 'a{color:red}'],
    ['@media x{a{', '@media x{a{}}'],
    ['a{content:"x', 'a{content:"x"}'],
    ['a{}/*x', 'a{}/*x*/'],
  ] as const) {
    const result = serialize(shadowPage(), [
      sheet([open]),
      sheet([FACE, font('f'), '}'], { scope: SHADOW }),
    ])
    assert.ok(bodyHtml(result).includes(`<style>${closed}@font-face{`), open)
  }
})

test('two shadow roots that declare one family are both written, in order', () => {
  const hosts = [withShadow(h('div'), ['a']), withShadow(h('div'), ['b'])]
  // html 1, head 2, body 3, div 4, shadow root 5, text 6, div 7, shadow root 8.
  const result = serialize(hosts, [
    sheet(['p{}']),
    sheet(['@font-face{font-family:f;src:', font('f'), '}'], { scope: SHADOW }),
    sheet(['@font-face{font-family:f;src:', font('g'), '}'], { scope: 8 }),
  ])
  const body = bodyHtml(result)
  assert.match(body, /<style>p\{\}@font-face\{[^}]*tok00000000[^}]*\}@font-face\{[^}]*tok00000001/)
  assert.deepEqual(result.losses, [])
})

test('a font rule in a document sheet stays where it is', () => {
  const result = serialize(shadowPage(), [sheet(['a{}', FACE, font('f'), '}b{}'])])
  assert.match(
    bodyHtml(result),
    /<style>a\{\}@font-face\{font-family:f;src:url\("data:font\/woff2;base64,\w+"\)\}b\{\}<\/style>/,
  )
})

test("fonts 'omit' removes every font rule, in either scope, and notes each", () => {
  const result = serialize(
    shadowPage(),
    [
      sheet(['a{}', FACE, font('f'), '}@media x{', FACE, font('g'), '}}b{}']),
      sheet(['.a{}', FACE, font('f'), '}'], { scope: SHADOW }),
    ],
    'omit',
  )
  assert.doesNotMatch(result.html, /font-face|data:font/)
  assert.match(bodyHtml(result), /<style>a\{\}@media x\{\}b\{\}<\/style>/)
  assert.deepEqual(result.losses, [{ code: 'font-omitted', detail: 'omit (3)' }])
  assert.equal(result.uses.length, 0)
})

test("fonts 'local' keeps local() and removes url() with its format()", () => {
  const result = serialize(
    [h('p', {}, 'x')],
    [sheet(['@font-face{font-family:f;src:local(Foo),', font('f'), ' format("woff2")}'])],
    'local',
  )
  assert.match(bodyHtml(result), /<style>@font-face\{font-family:f;src:local\(Foo\)\}<\/style>/)
  assert.deepEqual(result.losses, [{ code: 'font-omitted', detail: 'local (1)' }])
  assert.equal(result.uses.length, 0)
})

test("fonts 'local' removes a rule that has only url() sources and keeps the others", () => {
  const result = serialize(
    [h('p', {}, 'x')],
    [sheet(['a{}', FACE, font('f'), '}b{}@font-face{font-family:k;src:local(K)}'])],
    'local',
  )
  assert.match(
    bodyHtml(result),
    /<style>a\{\}b\{\}@font-face\{font-family:k;src:local\(K\)\}<\/style>/,
  )
  assert.deepEqual(result.losses, [{ code: 'font-omitted', detail: 'local (1)' }])
})

test("fonts 'local' also hoists what remains of a shadow rule", () => {
  const result = serialize(
    shadowPage(),
    [
      sheet(['p{}']),
      sheet(['@font-face{font-family:f;src:local(Foo),', font('f'), '}'], { scope: SHADOW }),
    ],
    'local',
  )
  assert.match(
    bodyHtml(result),
    /<style>p\{\}@font-face\{font-family:f;src:local\(Foo\)\}<\/style>/,
  )
})

test('a font handle that has no resource is a lost resource under embed', () => {
  const result = serializePage([h('p', {}, 'x')], {
    stylesheets: [sheet([FACE, font('missing'), '}'])],
    context: contextWith('embed'),
  })
  assert.deepEqual(
    result.losses.map((loss) => loss.code),
    ['resource-unreadable'],
  )
})

test("a font handle that has no resource costs nothing under 'omit' and 'local'", () => {
  for (const fonts of ['omit', 'local'] as const) {
    const result = serializePage([h('p', {}, 'x')], {
      stylesheets: [sheet([FACE, font('missing'), '}'])],
      context: contextWith(fonts),
    })
    assert.deepEqual(
      result.losses.map((loss) => loss.code),
      ['font-omitted'],
      fonts,
    )
  }
})

test('splitFontFaces leaves a sheet whole when a handle sits inside a token', () => {
  const split = splitFontFaces(['a', font('f'), '{}'])
  assert.equal(split.count, 0)
  assert.deepEqual(split.fontFaces, [])
})

test('splitFontFaces ignores a font rule written in a comment, a string or a url', () => {
  const text = 'a{content:"@font-face{}"}/* @font-face{} */b{background:url("@font-face{}")}'
  const split = splitFontFaces([text])
  assert.equal(split.count, 0)
  assert.deepEqual(split.rest, [text])
})

test('splitFontFaces reads escapes in the keyword and keeps the order of what stays', () => {
  const split = splitFontFaces(['a{}@f\\6fnt-face{font-family:x}b{}@MEDIA print{c{}}'])
  assert.equal(split.count, 1)
  assert.deepEqual(split.rest, ['a{}b{}@MEDIA print{c{}}'])
})

test('splitFontFaces takes a nested wrapper from media, supports and container', () => {
  const split = splitFontFaces([
    '@media m{@supports (a:b){@container (width>1px){@font-face{font-family:x}}}}',
  ])
  assert.equal(split.count, 1)
  assert.equal(
    split.fontFaces.join(''),
    '@media m{@supports (a:b){@container (width>1px){@font-face{font-family:x}}}}',
  )
})

test('splitFontFaces does not read a rule inside a keyframes, style or page block', () => {
  const text = '@keyframes k{from{}to{}}a{@font-face{}}@page{@top-left{}}'
  assert.equal(splitFontFaces([text]).count, 0)
})

test('splitFontFaces keeps a handle in a taken rule as a handle', () => {
  const split = splitFontFaces(['a{}@font-face{src:', font('f'), '}'])
  assert.deepEqual(split.fontFaces, [['@font-face{src:', font('f'), '}']])
  assert.deepEqual(split.rest, ['a{}'])
})

test('the closing of a sheet is empty when it ends in a rule, a statement or space', () => {
  for (const text of ['a{}', 'a{} ', '@layer a;', '/* x */', '', 'a{}/*x*/']) {
    assert.equal(splitFontFaces([text]).closing, '', text)
  }
})

test('text that the rewriter wrote splits to text that it rewrites to itself', () => {
  const first = rewriteSegments(['@media x{', FACE, font('f'), '}a{b:c}}'])
  const split = splitFontFaces(first.segments)
  const [unit] = split.fontFaces as [CssSegment[]]
  const again = rewriteSegments(unit)
  assert.deepEqual(again.segments, unit)
})

test('splitFontFaces gives one unit for a rule, and one for a wrapper with all its font rules', () => {
  const split = splitFontFaces([
    '@font-face{a:b}@media x{@font-face{c:d}@font-face{e:f}}@font-face{g:h}',
  ])
  assert.deepEqual(
    split.fontFaces.map((unit) => unit.join('')),
    ['@font-face{a:b}', '@media x{@font-face{c:d}@font-face{e:f}}', '@font-face{g:h}'],
  )
  assert.equal(split.count, 4)
})

test('a rule that two shadow roots declare alike is written once', () => {
  const hosts = [withShadow(h('div'), ['a']), withShadow(h('div'), ['b'])]
  const result = serialize(hosts, [
    sheet(['p{}']),
    sheet([FACE, font('f'), '}'], { scope: SHADOW }),
    sheet([FACE, font('f'), '}'], { scope: 8 }),
  ])
  assert.equal(bodyHtml(result).split('@font-face').length, 2)
  assert.equal(result.uses.length, 1)
})

test('a rule that the carrier sheet already says is not written again', () => {
  const result = serialize(shadowPage(), [
    sheet(['p{}', FACE, font('f'), '}']),
    sheet([FACE, font('f'), '}'], { scope: SHADOW }),
  ])
  assert.equal(bodyHtml(result).split('@font-face').length, 2)
  assert.equal(result.uses.length, 1)
})

test('rules that differ in a handle are both written', () => {
  const result = serialize(shadowPage(), [
    sheet(['p{}', FACE, font('f'), '}']),
    sheet([FACE, font('g'), '}'], { scope: SHADOW }),
  ])
  assert.equal(bodyHtml(result).split('@font-face').length, 3)
})

test('a font rule written after a keyword that is not a statement start does not remove the rules before it', () => {
  const text = '@font-face{font-family:A;src:local(A)}p{margin:0}a @font-face{font-family:B;src:'
  const rewritten = rewriteSegments([text, font('f'), '}'], { omitFontSources: true })
  assert.match(
    rewritten.segments.join(''),
    /^@font-face\{font-family:A;src:local\(A\)\}p\{margin:0\}/,
  )
})

test("fonts 'omit' also removes a handle in a font rule that no wrapper reaches, with no lost resource", () => {
  const result = serialize(
    [h('p', {}, 'x')],
    [sheet(['a{@font-face{font-family:f;src:', font('missing'), '}}'])],
    'omit',
  )
  assert.deepEqual(
    result.losses.map((loss) => loss.code),
    ['font-omitted'],
  )
})

test('a layer block is not moved, so the order of the layers stays', () => {
  const result = serialize(shadowPage(), [
    sheet(['p{}']),
    sheet(['@layer theme, base;']),
    sheet(['@layer base{', FACE, font('f'), '}}'], { scope: SHADOW }),
  ])
  assert.doesNotMatch(bodyHtml(result), /<style>p\{\}@layer base/)
})

test('a carrier rule inside @media does not stand for the same rule at the top level', () => {
  const result = serialize(shadowPage(), [
    sheet(['@media print{', FACE, font('f'), '}}']),
    sheet([FACE, font('f'), '}'], { scope: SHADOW }),
  ])
  assert.equal(bodyHtml(result).split('@font-face').length, 3)
})

test('a media with an unclosed parenthesis hides no rule of another root', () => {
  const hosts = [withShadow(h('div'), ['a']), withShadow(h('div'), ['b'])]
  const result = serialize(hosts, [
    sheet(['p{}']),
    sheet([FACE, font('f'), '}'], { scope: SHADOW, media: '(' }),
    sheet([FACE, font('g'), '}'], { scope: 8 }),
  ])
  assert.doesNotMatch(bodyHtml(result), /@media/)
  assert.equal(result.uses.length, 1)
})

test('a selector that runs through a semicolon is closed with an empty block', () => {
  const result = serialize(shadowPage(), [
    sheet(['p{} q;']),
    sheet([FACE, font('f'), '}'], { scope: SHADOW }),
  ])
  assert.match(bodyHtml(result), /<style>p\{\} q;\{\}@font-face/)
})

test("fonts 'omit' removes a font rule inside an @layer block as well", () => {
  const result = serialize(
    [h('p', {}, 'x')],
    [sheet(['@layer x{@font-face{font-family:A;src:local(A)}}'])],
    'omit',
  )
  assert.doesNotMatch(result.html, /font-face/)
  assert.deepEqual(result.losses, [{ code: 'font-omitted', detail: 'omit (1)' }])
})

test("fonts 'local' keeps a rule while one of its src declarations still has a source", () => {
  const result = serialize(
    [h('p', {}, 'x')],
    [sheet(['@font-face{font-family:A;src:local(B);src:local(A),', font('f'), '}'])],
    'local',
  )
  assert.match(bodyHtml(result), /@font-face\{font-family:A;src:local\(B\);src:local\(A\)\}/)
})

test("fonts 'local' writes the neutral address for a font handle that no entry removal reaches", () => {
  const result = serialize(
    [h('p', {}, 'x')],
    [sheet(['@font-face{font-family:A;src:local(A),x(', font('f'), ')}'])],
    'local',
  )
  assert.deepEqual(
    result.losses.map((loss) => loss.code),
    [],
  )
  assert.equal(result.uses.length, 0)
})
