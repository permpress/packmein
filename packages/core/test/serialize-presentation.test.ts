import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  bodyHtml,
  contextFor,
  frameInput,
  h,
  iframeOf,
  loadedResource,
  lossCodes,
  serializePage,
  withFrames,
  withShadow,
} from './helpers.ts'

const PRESENTATION_NAMES = [
  'fill',
  'stroke',
  'filter',
  'mask',
  'clip-path',
  'cursor',
  'marker',
  'marker-start',
  'marker-mid',
  'marker-end',
  'color-profile',
]

const droppedByPolicy = (detail: string) => [{ code: 'attribute-dropped-by-policy', detail }]

for (const name of PRESENTATION_NAMES) {
  test(`${name} with a url() on an HTML element goes by policy`, () => {
    const result = serializePage([h('ruby', { [name]: 'url(x)', id: 'k' }, 'x')])
    assert.equal(bodyHtml(result), '<ruby id="k">x</ruby>')
    assert.deepEqual(result.losses, droppedByPolicy(`${name} (1)`))
  })
}

test('a loading function, CSS escapes, quotes and at-rules in the value go', () => {
  const values = [
    'image-set("http://e.invalid/a.png" 1x)',
    'src(x)',
    '"><script>1</script>',
    '@import "x"',
    'red\\',
    'URL(x)',
    'Url( x )',
    'u\\72 l(x)',
    '\\75\\52\\4c(x)',
    'none url(#a)',
    '<svg><style>>url(é',
  ]
  for (const value of values) {
    const result = serializePage([h('ruby', { fill: value }, 'x')])
    assert.equal(bodyHtml(result), '<ruby>x</ruby>', value)
    assert.deepEqual(result.losses, droppedByPolicy('fill (1)'), value)
  }
})

test('a presentation attribute without a url( stays', () => {
  const page = h('ruby', { fill: 'red', filter: 'blur(2px)', cursor: 'url', mask: 'ur l(x)' }, 'x')
  const result = serializePage([page])
  assert.equal(
    bodyHtml(result),
    '<ruby fill="red" filter="blur(2px)" cursor="url" mask="ur l(x)">x</ruby>',
  )
  assert.deepEqual(result.losses, [])
})

test('a comment or a NUL in the value needs the full CSS reading and goes', () => {
  const result = serializePage([h('ruby', { fill: 'u/**/rl(x)', stroke: 'u\0rl(x)' }, 'x')])
  assert.equal(bodyHtml(result), '<ruby>x</ruby>')
  assert.deepEqual(result.losses, droppedByPolicy('fill (1), stroke (1)'))
})

test('two presentation attributes with a url( make one loss that names both', () => {
  const result = serializePage([h('ruby', { fill: 'url(a)', stroke: 'url(b)' }, 'x')])
  assert.equal(bodyHtml(result), '<ruby>x</ruby>')
  assert.deepEqual(result.losses, droppedByPolicy('fill (1), stroke (1)'))
})

test('an upper-case presentation name is a malformed name and goes as content', () => {
  const result = serializePage([h('ruby', { FILL: 'url(x)', Fill: 'red' }, 'x')])
  assert.equal(bodyHtml(result), '<ruby>x</ruby>')
  assert.deepEqual(lossCodes(result), ['attribute-dropped'])
})

test('a presentation url() goes inside a shadow root and an iframe document too', () => {
  const shadow = serializePage([withShadow(h('div', {}), [h('ruby', { fill: 'url(x)' }, 'x')])])
  assert.deepEqual(shadow.losses, droppedByPolicy('fill (1)'))
  assert.ok(!shadow.html.includes('url('))
  const context = withFrames(contextFor(), [frameInput(1, [h('ruby', { fill: 'url(x)' }, 'x')])])
  const frame = serializePage([iframeOf(1)], { context })
  assert.deepEqual(frame.losses, droppedByPolicy('fill (1)'))
  assert.ok(!frame.html.includes('url('))
})

test('a presentation url() on an SVG element is dropped with the element, not by policy', () => {
  const result = serializePage([h('svg', { fill: 'url(x)' }, 'a')])
  assert.deepEqual(lossCodes(result), ['element-dropped'])
})

const handleContext = () => contextFor(loadedResource('r1', 'image/png'))

for (const name of PRESENTATION_NAMES) {
  test(`a resource handle in ${name} on an HTML element goes by policy, with no token`, () => {
    const result = serializePage([h('ruby', { [name]: { resource: 'r1' }, id: 'k' }, 'x')], {
      context: handleContext(),
    })
    assert.equal(bodyHtml(result), '<ruby id="k">x</ruby>')
    assert.deepEqual(result.losses, droppedByPolicy(`${name} (1)`))
    assert.deepEqual(result.uses, [])
  })
}

test('two dropped handles make one policy loss that names both, with no token', () => {
  const page = h('ruby', { fill: { resource: 'r1' }, stroke: { resource: 'r1' } }, 'x')
  const result = serializePage([page], { context: handleContext() })
  assert.deepEqual(result.losses, droppedByPolicy('fill (1), stroke (1)'))
  assert.deepEqual(result.uses, [])
})

test('a dropped handle does not take the token that a kept handle after it gets', () => {
  const page = h('img', { fill: { resource: 'r1' }, src: { resource: 'r1' } })
  const result = serializePage([page], { context: handleContext() })
  assert.equal(bodyHtml(result), '<img src="data:image/png;base64,tok00000000">')
  assert.deepEqual(result.losses, droppedByPolicy('fill (1)'))
  assert.equal(result.uses.length, 1)
})

test('a handle in src or href is still a dropped reference', () => {
  const unloaded = contextFor()
  const result = serializePage([h('a', { href: { resource: 'zz' } }, 'x')], { context: unloaded })
  assert.deepEqual(lossCodes(result), ['reference-dropped'])
})

test('a handle in a malformed presentation name goes as content', () => {
  const result = serializePage(
    [h('ruby', { FILL: { resource: 'r1' }, 'fill ': { resource: 'r1' } }, 'x')],
    {
      context: handleContext(),
    },
  )
  assert.deepEqual(lossCodes(result), ['attribute-dropped'])
})

test('a handle in a presentation attribute goes by policy in a shadow root and a frame', () => {
  const handle = { resource: 'r1' }
  const shadow = serializePage([withShadow(h('div', {}), [h('ruby', { fill: handle }, 'x')])], {
    context: handleContext(),
  })
  assert.deepEqual(shadow.losses, droppedByPolicy('fill (1)'))
  const context = withFrames(handleContext(), [frameInput(1, [h('ruby', { stroke: handle }, 'x')])])
  const frame = serializePage([iframeOf(1)], { context })
  assert.deepEqual(frame.losses, droppedByPolicy('stroke (1)'))
  assert.deepEqual(frame.uses, [])
})

test('a handle in a presentation attribute on an SVG element goes with the element', () => {
  const result = serializePage([h('svg', { fill: { resource: 'r1' } }, 'a')], {
    context: handleContext(),
  })
  assert.deepEqual(lossCodes(result), ['element-dropped'])
})
