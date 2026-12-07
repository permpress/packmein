import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AttributeValue, SerializedFrame, TreeElement } from '../src/index.ts'
import {
  matchTrees,
  PackmeinError,
  RECORD_LIMITS,
  serializeFrame,
  writeTree,
} from '../src/index.ts'
import {
  bodyHtml,
  contextFor,
  frameInput,
  h,
  iframeOf,
  loadedResource,
  lossCodes,
  type Piece,
  serializePage,
  withFrames,
  withShadow,
} from './helpers.ts'
import { random } from './seeded.ts'

const NEUTRAL = 'url(&quot;data:image/png;base64,iVBORw0KGgo=&quot;)'
const TOKEN = /tok[0-9a-z]{8}/

const image = (resource: string) => ({ resource, context: 'image' as const })
const png = () => contextFor(loadedResource('h', 'image/png'))

function styled(style: AttributeValue, context = png(), ...more: Piece[]): SerializedFrame {
  return serializePage([h('p', { style }, 'x'), ...more], { context })
}

/** The serializer's last check drops an attribute the verifier would refuse; the rewriter must leave none for it. */
const SAFETY_NET = 'style attribute refused by the CSS check'
const hitSafetyNet = (result: SerializedFrame): boolean =>
  result.losses.some(({ detail }) => detail.startsWith(SAFETY_NET))

/** The verifier's own reading of the tree that the serializer says a parser must find. */
function released(result: SerializedFrame): boolean {
  return matchTrees(result.tree, structuredClone(result.tree)).ok
}

test('a plain style string is written as it is, with no loss', () => {
  const result = styled('color:red')
  assert.equal(bodyHtml(result), '<p style="color:red">x</p>')
  assert.deepEqual(result.losses, [])
  assert.ok(released(result))
})

test('a relative url() in a string is neutralized and noted', () => {
  const result = styled('background:url(x.png)')
  assert.equal(bodyHtml(result), `<p style="background:${NEUTRAL}">x</p>`)
  assert.deepEqual(result.losses, [
    { code: 'reference-dropped', detail: 'style attribute url() (1)' },
  ])
  assert.ok(released(result))
})

test('a handle in a css value takes one token, written inside the quoted url()', () => {
  const result = styled({ css: ['background:', image('h')] })
  assert.match(
    bodyHtml(result),
    /^<p style="background:url\(&quot;data:image\/png;base64,tok[0-9a-z]{8}&quot;\)">x<\/p>$/,
  )
  assert.equal(result.uses.length, 1)
  assert.deepEqual(result.losses, [])
  assert.ok(released(result))
})

test('a handle that is not loaded is neutralized with the usual loss', () => {
  const result = styled({ css: ['background:', image('gone')] })
  assert.equal(bodyHtml(result), `<p style="background:${NEUTRAL}">x</p>`)
  assert.deepEqual(lossCodes(result), ['resource-unreadable'])
  assert.equal(result.uses.length, 0)
})

test('a resource of the wrong type is refused for the image slot', () => {
  const context = contextFor(loadedResource('h', 'video/webm'))
  const result = styled({ css: ['background:', image('h')] }, context)
  assert.equal(bodyHtml(result), `<p style="background:${NEUTRAL}">x</p>`)
  assert.deepEqual(lossCodes(result), ['media-type-refused'])
})

test('a font handle in an image position is neutralized and noted', () => {
  const context = contextFor(loadedResource('h', 'font/woff2'))
  const result = styled({ css: ['background:', { resource: 'h', context: 'font' }] }, context)
  assert.equal(result.uses.length, 0)
  assert.deepEqual(lossCodes(result), ['style-dropped'])
})

test('two handles take two tokens, in order', () => {
  const context = contextFor(loadedResource('h', 'image/png'), loadedResource('g', 'image/png'))
  const result = styled({ css: ['background:', image('h'), ',', image('g')] }, context)
  assert.deepEqual(
    result.uses.map((use) => use.handle),
    ['h', 'g'],
  )
  const written = bodyHtml(result)
  assert.equal(written.match(new RegExp(TOKEN, 'g'))?.length, 2)
})

test('a quote, an ampersand and a less-than sign in the value are escaped, and no handler appears', () => {
  for (const value of ['x"onload=1', 'x&quot;onload=1', 'a"b<c&d', '"><img src=x onerror=1>']) {
    const result = styled(value)
    assert.match(bodyHtml(result), /^<p style="[^"<>]*">x<\/p>$/, value)
    assert.ok(released(result), value)
  }
})

test('the first of two style attributes is kept and the second is dropped', () => {
  const page = h('p', {}, 'x')
  page.attributes.push(
    { name: 'style', value: 'color:red' },
    { name: 'style', value: 'color:blue' },
  )
  const result = serializePage([page])
  assert.equal(bodyHtml(result), '<p style="color:red">x</p>')
  assert.deepEqual(result.losses, [{ code: 'attribute-dropped', detail: 'style (1)' }])
})

test('an empty style is left out with no loss, in both forms', () => {
  for (const value of ['', { css: [] }, { css: ['', ''] }]) {
    const result = styled(value)
    assert.equal(bodyHtml(result), '<p>x</p>')
    assert.deepEqual(result.losses, [])
  }
})

test('a lone handle as the whole style is dropped with a loss', () => {
  const result = styled({ resource: 'h' })
  assert.equal(bodyHtml(result), '<p>x</p>')
  assert.deepEqual(lossCodes(result), ['style-dropped'])
})

test('css on an attribute other than style is refused', () => {
  for (const name of ['class', 'STYLE', 'src']) {
    assert.throws(
      () => serializePage([h('p', { [name]: { css: ['color:red'] } }, 'x')]),
      (error) => error instanceof PackmeinError && error.code === 'INVALID_INPUT',
      name,
    )
  }
})

test('css on a foreign element is dropped with the element', () => {
  const svg = h('svg', { style: { css: ['color:red'] } })
  svg.namespace = 'svg'
  const result = serializePage([svg])
  assert.equal(bodyHtml(result), '')
  assert.deepEqual(lossCodes(result), ['foreign-content-dropped'])
})

test('malformed css values are refused', () => {
  const shapes = [
    { css: 'color:red' },
    { css: [1] },
    { css: [{ resource: 1, context: 'image' }] },
    { css: [{ resource: 'h' }] },
  ]
  for (const shape of shapes) {
    assert.throws(
      () => styled(shape as unknown as AttributeValue),
      (error) => error instanceof PackmeinError && error.code === 'INVALID_INPUT',
    )
  }
})

test('a string over the attribute limit and css with a segment over the text limit are refused', () => {
  const tooLong = (): AttributeValue => 'a'.repeat(RECORD_LIMITS.attributeLength + 1)
  const tooLongSegment = (): AttributeValue => ({ css: ['a'.repeat(RECORD_LIMITS.textLength + 1)] })
  for (const make of [tooLong, tooLongSegment]) {
    assert.throws(
      () => styled(make()),
      (error) => error instanceof PackmeinError && error.code === 'INVALID_INPUT',
    )
  }
})

test('many segments that together pass the text limit are refused', () => {
  const piece = 'a'.repeat(1000)
  const css = Array.from({ length: 1100 }, () => piece)
  assert.throws(
    () => styled({ css }),
    (error) => error instanceof PackmeinError && error.code === 'INVALID_INPUT',
  )
})

test('a value that grows past the text limit once rewritten is dropped alone', () => {
  const result = styled(`content:"${'<'.repeat(300_000)}"`)
  assert.equal(bodyHtml(result), '<p>x</p>')
  assert.deepEqual(result.losses, [
    { code: 'style-dropped', detail: 'style attribute too long once rewritten (1)' },
  ])
})

test('a control character is replaced and noted', () => {
  const result = styled('color:red\u0001;margin:0')
  assert.equal(bodyHtml(result), '<p style="color:red ;margin:0">x</p>')
  assert.deepEqual(lossCodes(result), ['control-character-replaced'])
})

test('an @import and a legacy loader in a style attribute are removed and noted', () => {
  const result = styled('width:expression(1);@import url(x.css)')
  assert.doesNotMatch(bodyHtml(result), /import|expression/)
  assert.deepEqual(lossCodes(result), ['style-dropped'])
  assert.ok(released(result))
})

test('a legacy loader that starts the attribute or follows a semicolon is removed, so the verifier accepts the file', () => {
  const result = styled('behavior:url(x.htc);color:red;-moz-binding:url(y.xml)')
  assert.equal(bodyHtml(result), '<p style="color:red;">x</p>')
  assert.deepEqual(lossCodes(result), ['style-dropped'])
  assert.ok(released(result))
})

test('a style attribute inside a shadow root is written in its template', () => {
  const result = serializePage([withShadow(h('div'), [h('b', { style: 'color:red' }, 'y')])])
  assert.equal(
    bodyHtml(result),
    '<div><template shadowrootmode="open"><b style="color:red">y</b></template></div>',
  )
})

test('a style attribute in a child frame is written in its document, and its token once', () => {
  const child = frameInput(1, [h('i', { style: { css: ['background:', image('png')] } })])
  const top = frameInput(0, [iframeOf(1)])
  const context = withFrames(contextFor(loadedResource('png', 'image/png')), [top, child])
  const result = serializeFrame(top.frame, top.ops, context)
  const frameElement = (result.tree.root.children[1] as TreeElement).children[0] as TreeElement
  assert.match(
    frameElement.srcdoc ? writeTree(frameElement.srcdoc) : '',
    /<i style="background:url\(&quot;data:image\/png;base64,tok\w+&quot;\)"><\/i>/,
  )
  assert.equal(result.uses.length, 1)
  assert.equal(result.html.split(result.uses[0]?.token ?? '?').length, 2)
})

// The attack set of the skeleton experiment (E8), moved into an attribute: whatever the page
// writes, the file holds only the neutral value or a token inside `url("data:...;base64,TOKEN")`,
// the quotes of the attribute stay balanced, and the verifier's reading accepts the result.
/** `inert` marks a case whose `url(` stays in a comment or a string, where it loads nothing. */
const ATTACKS: [string, string, boolean?][] = [
  ['font src in double quotes', 'src:url("data:font/woff2;base64,AAAA")'],
  ['single quotes', "background:url('data:image/png;base64,AAAA')"],
  ['no quotes', 'background:url(data:image/png;base64,AAAA)'],
  ['image-set with a url', 'background:image-set(url(a.png) 1x)'],
  ['image-set with a string', 'background:image-set("a.png" 1x)'],
  ['a url in a comment', '/* url(a.png) */color:red', true],
  ['a token-like address', 'background:url("tok00000000")'],
  ['an @import string', '@import "x.css"'],
  ['a relative url', 'background:url(x.png)'],
  ['an @import of text/css', '@import url("data:text/css;base64,AAAA")'],
  ['after a character reference', 'background:url(&#x22;x.png&#x22;)'],
  ['after a css escape', 'background:u\\72l(x.png)'],
  ['an escaped quote', 'content:"\\"; background:url(x.png)', true],
  ['the neutral value', 'background:url("data:image/png;base64,iVBORw0KGgo=")'],
]

for (const [name, css, inert] of ATTACKS) {
  test(`attack as an attribute: ${name}`, () => {
    const result = styled(css)
    const written = bodyHtml(result)
    assert.match(written, /^<p( style="[^"<>]*")?>x<\/p>$/)
    assert.ok(!hitSafetyNet(result), 'the rewriter left text for the CSS check to refuse')
    // Whatever the page wrote, a `url(` that loads is the neutral value.
    const rest = written.replaceAll(NEUTRAL, '')
    assert.ok(inert === true || !rest.includes('url('), written)
    assert.ok(released(result))
  })
}

const PIECES = [
  'color:red',
  'background:url(x.png)',
  'background:url("//h.invalid/x")',
  'fill:url(#grad)',
  'background:image-set("a.png" 1x, url(b.png) 2x)',
  'background:url(attr(x))',
  'content:"</style><b>"',
  'content:"x',
  'content:"abc\n',
  'behavior:url(x.htc);width:expression(1)',
  'background:u\\72l(//h.invalid/e)',
  'background:url(',
  '--u:url(x.png)',
  '--v:{a:b}',
  '}a{b:c}',
  '"onload="x',
  '&quot;',
  '<!--',
  '/*',
  '\\',
]

test('100 seeded mutations are written inside balanced quotes and accepted by the verifier', () => {
  for (let seed = 1; seed <= 100; seed += 1) {
    const next = random(seed)
    const count = 1 + Math.floor(next() * 5)
    const parts: string[] = []
    for (let at = 0; at < count; at += 1) {
      parts.push(PIECES[Math.floor(next() * PIECES.length)] as string)
    }
    const result = styled(parts.join(';'))
    assert.match(bodyHtml(result), /^<p( style="[^"<>]*")?>x<\/p>$/, `seed ${seed}`)
    assert.ok(!hitSafetyNet(result), `seed ${seed}`)
    assert.ok(released(result), `seed ${seed}`)
  }
})

test('a string over the text limit is dropped with a loss and the file goes on', () => {
  const result = styled('--x:1;'.repeat(200_000))
  assert.equal(bodyHtml(result), '<p>x</p>')
  assert.deepEqual(lossCodes(result), ['style-dropped'])
})

test('text that the rewriter leaves and the verifier refuses costs the attribute, not the file', () => {
  for (const value of ['x:1}behavior:y', '}behavior:url(x)']) {
    const result = styled(value)
    assert.equal(bodyHtml(result), '<p>x</p>', value)
    assert.ok(lossCodes(result).includes('style-dropped'), value)
  }
})

test('a handle name counts toward the text limit by its length', () => {
  const long = { resource: 'h'.repeat(RECORD_LIMITS.textLength + 1), context: 'image' as const }
  assert.throws(
    () => styled({ css: ['background:', long] }),
    (error) => error instanceof PackmeinError && error.code === 'INVALID_INPUT',
  )
})

test('a value that answers a string to the test and an object to the copy is not kept as an object', () => {
  let reads = 0
  const value = {
    get resource() {
      reads += 1
      return reads === 1 ? 'h' : { length: -1e12 }
    },
  }
  const result = serializePage([h('img', { src: value as unknown as AttributeValue })])
  assert.ok(reads <= 1)
  assert.equal(lossCodes(result).length <= 1, true)
})
