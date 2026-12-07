import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matchTrees, type TreeDocument, type TreeElement, type TreeNode } from '../src/index.ts'

type Attributes = [string, string][]

const PNG = 'data:image/png;base64,iVBORw0KGgo='
const TOKEN = 'data:image/png;base64,k3j9Zq0aB7x2'

function el(name: string, attributes: Attributes = [], ...children: TreeNode[]): TreeElement {
  return { namespace: 'html', name, attributes, children }
}

function page(head: TreeNode[], ...bodyChildren: TreeNode[]): TreeDocument {
  const root = el('html', [], el('head', [], ...head), el('body', [], ...bodyChildren))
  return { doctypeName: 'html', compatMode: 'standards', extra: [], root }
}

const style = (css: string, attributes: Attributes = []) => el('style', attributes, css)

function release(tree: TreeDocument) {
  return matchTrees(tree, structuredClone(tree))
}

function refusal(tree: TreeDocument) {
  const result = release(tree)
  assert.equal(result.ok, false)
  return result.ok ? assert.fail('the tree was released') : result
}

// The 14 CSS cases of the skeleton experiment (E8), as trees that a parser read and the serializer
// meant. Each is a style text the scan must accept or refuse.
const URL_OF_TOKEN = (quote: string) => `url(${quote}${TOKEN}${quote})`
const E8_CASES: [string, string, boolean][] = [
  ['@font-face, double quotes', `@font-face{font-family:f;src:${URL_OF_TOKEN('"')}}`, true],
  ['@font-face, single quotes', `@font-face{font-family:f;src:${URL_OF_TOKEN("'")}}`, false],
  ['@font-face, no quotes', `@font-face{font-family:f;src:${URL_OF_TOKEN('')}}`, false],
  ['background, double quotes', `a{background:${URL_OF_TOKEN('"')}}`, true],
  ['background, single quotes', `a{background:${URL_OF_TOKEN("'")}}`, false],
  ['background, no quotes', `a{background:${URL_OF_TOKEN('')}}`, false],
  ['image-set with a token', `a{background:image-set(${URL_OF_TOKEN('"')} 1x)}`, false],
  ['image-set with a string', `a{background:image-set("${TOKEN}" 1x)}`, false],
  ['a token in a comment', `/* ${URL_OF_TOKEN('"')} */a{color:red}`, true],
  ['the token moved into the address', 'a{background:url("k3j9Zq0aB7x2")}', false],
  ['the token moved into an @import string', '@import "k3j9Zq0aB7x2";', false],
  ['a relative url with no token', 'a{background:url(x.png)}', false],
  ['an @import of a text/css address', '@import url("data:text/css;base64,AAAA");', false],
  ['the neutral value', `a{background:url("${PNG}")}`, true],
]

for (const [name, css, accepted] of E8_CASES) {
  test(`E8 case ${accepted ? 'accepted' : 'refused'}: ${name}`, () => {
    const tree = page([style(css)])
    if (accepted) assert.deepEqual(release(tree), { ok: true })
    else assert.equal(refusal(tree).reason, 'violation')
  })
}

test('a style element with plain text is released, in head and in body', () => {
  assert.deepEqual(release(page([style('a{color:red}')], style('b{color:blue}'))), { ok: true })
})

test('an empty style element is released', () => {
  assert.deepEqual(release(page([el('style')])), { ok: true })
})

test('style elements with attributes the scan allows are released', () => {
  const tree = page([style('a{color:red}', [['media', 'print']])])
  assert.deepEqual(release(tree), { ok: true })
})

test('a style attribute that passes is released', () => {
  assert.deepEqual(release(page([], el('div', [['style', 'color:red']]))), { ok: true })
  assert.deepEqual(release(page([], el('div', [['style', `background:url("${TOKEN}")`]]))), {
    ok: true,
  })
})

test('a style attribute with a remote url is refused with its path', () => {
  const result = refusal(page([], el('div', [['style', 'background:url(x.png)']])))
  assert.equal(result.reason, 'violation')
  assert.equal(result.path, 'html[0]/body[1]/div[0]')
  assert.match(result.detail, /^css-violation in style attribute/)
})

test('a style element that holds a refused construct names the element and the path', () => {
  const result = refusal(page([style('@import "x";')]))
  assert.equal(result.path, 'html[0]/head[0]/style[0]')
  assert.match(result.detail, /^css-violation in style element: @import/)
})

test('an escaped function name is read before the check', () => {
  assert.equal(refusal(page([style('a{background:u\\72l(x)}')])).reason, 'violation')
})

test('a style element that holds a comment node is refused', () => {
  const tree = page([el('style', [], 'a{}', { comment: 'x' })])
  assert.equal(refusal(tree).reason, 'violation')
})

test('a style element that holds an element is refused', () => {
  assert.equal(refusal(page([el('style', [], el('b'))])).reason, 'violation')
})

test('style text split over two text nodes is judged joined', () => {
  const tree = page([el('style', [], '@imp', 'ort "x";')])
  assert.equal(refusal(tree).reason, 'violation')
})

test('a style element over 1 MiB is refused', () => {
  const tree = page([style(`a{color:red}${' '.repeat(1_048_576)}`)])
  assert.equal(refusal(tree).reason, 'violation')
})

test('a style element in svg is a foreign element', () => {
  const tree = page([], { ...el('svg', [], style('a{color:red}')), namespace: 'svg' })
  assert.match(refusal(tree).detail, /svg element/)
})

test('a style element inside select is refused', () => {
  const result = refusal(page([], el('select', [], style('a{color:red}'))))
  assert.equal(result.reason, 'violation')
  assert.match(result.detail, /inside <select>/)
})

test('a raw-text element directly inside select is refused', () => {
  for (const name of ['xmp', 'noembed', 'noframes', 'iframe', 'textarea', 'title', 'plaintext']) {
    const result = refusal(page([], el('select', [], el(name, [], '<style>'))))
    assert.match(result.detail, /raw-text element inside <select>/)
  }
})

test('a style element in a shadow template and in a frame is checked', () => {
  const template = (css: string) =>
    ({
      ...el('template', [['shadowrootmode', 'open']]),
      content: [style(css)],
    }) satisfies TreeElement
  assert.deepEqual(release(page([], template('a{color:red}'))), { ok: true })
  const inShadow = refusal(page([], template('a{background:url(x)}')))
  assert.equal(inShadow.path, 'html[0]/body[1]/template[0]/content/style[0]')
  const frame = (css: string): TreeElement => ({
    ...el('iframe', [
      ['sandbox', ''],
      ['srcdoc', 'x'],
    ]),
    srcdoc: page([style(css)]),
  })
  assert.deepEqual(release(page([], frame('a{color:red}'))), { ok: true })
  const inFrame = refusal(page([], frame('@import "x";')))
  assert.match(inFrame.path, /iframe\[0]\/srcdoc\/html\[0]\/head\[0]\/style\[0]$/)
})

test('a style attribute on an element in a frame is judged the same way', () => {
  const frame = (value: string): TreeElement => ({
    ...el('iframe', [
      ['sandbox', ''],
      ['srcdoc', 'x'],
    ]),
    srcdoc: page([], el('p', [['style', value]])),
  })
  assert.deepEqual(release(page([], frame('color:red'))), { ok: true })
  assert.equal(refusal(page([], frame('background:url(//h.invalid/x)'))).reason, 'violation')
})

test('a style element that the intended tree lacks is a mismatch, not a violation', () => {
  const result = matchTrees(page([]), page([style('a{color:red}')]))
  assert.equal(result.ok, false)
  assert.equal(result.ok ? '' : result.reason, 'mismatch')
})

test('a style attribute that differs from the intended one is a mismatch', () => {
  const result = matchTrees(
    page([], el('div', [['style', 'color:red']])),
    page([], el('div', [['style', 'color:blue']])),
  )
  assert.equal(result.ok ? '' : result.reason, 'mismatch')
})

test('a link element stays refused', () => {
  assert.equal(refusal(page([el('link', [['rel', 'stylesheet']])])).reason, 'violation')
})
