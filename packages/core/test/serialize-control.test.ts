import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TreeElement } from '../src/index.ts'
import {
  bodyHtml,
  contextFor,
  frameInput,
  h,
  iframeOf,
  lossCodes,
  serializePage,
  serializeRoot,
  typedTextContext,
  withFrames,
  withShadow,
} from './helpers.ts'

/** One character of each class the offline scan refuses: C0, DEL, C1. */
const ONE_PER_CLASS = [
  ['C0, form feed', '\f'],
  ['C0, vertical tab', '\v'],
  ['C0, start of the range', '\x01'],
  ['C0, end of the range', '\x1f'],
  ['DEL', '\x7f'],
  ['C1, start of the range', '\x80'],
  ['C1, end of the range', '\x9f'],
] as const

const replaced = (detail: string) => [{ code: 'control-character-replaced', detail }]

test('a form feed in a kept attribute value becomes U+FFFD, with one loss', () => {
  for (const name of ['title', 'alt', 'lang', 'id']) {
    const result = serializePage([h('p', { [name]: 'a\fb' }, 'x')])
    assert.equal(bodyHtml(result), `<p ${name}="a�b">x</p>`)
    assert.deepEqual(result.losses, replaced(`${name} (1)`))
  }
})

test('a vertical tab in a text node becomes U+FFFD, with one loss', () => {
  const result = serializePage([h('p', {}, 'a\vb')])
  assert.equal(bodyHtml(result), '<p>a�b</p>')
  assert.deepEqual(result.losses, replaced('#text (1)'))
  const paragraph = (result.tree.root.children[1] as TreeElement).children[0] as TreeElement
  assert.deepEqual(paragraph.children, ['a�b'])
})

for (const [label, character] of ONE_PER_CLASS) {
  test(`${label} is replaced in an attribute value and in text`, () => {
    const result = serializePage([h('p', { title: `a${character}b` }, `c${character}d`)])
    assert.equal(bodyHtml(result), '<p title="a�b">c�d</p>')
    assert.deepEqual(result.losses, replaced('title (1), #text (1)'))
  })
}

test('every character of the set is replaced and none of it reaches the file', () => {
  const set: number[] = []
  for (let code = 0; code <= 0x9f; code += 1) {
    const isKeptWhitespace = code === 9 || code === 10 || code === 13
    const isPrintable = code > 0x1f && code < 0x7f
    if (!isKeptWhitespace && !isPrintable) set.push(code)
  }
  const everyCharacter = set.map((code) => String.fromCharCode(code)).join('')
  const result = serializePage([h('p', { title: everyCharacter }, everyCharacter)])
  assert.doesNotMatch(result.html, /(?![\t\n\r])\p{Cc}/u)
  assert.equal(
    bodyHtml(result),
    `<p title="${'�'.repeat(set.length)}">${'�'.repeat(set.length)}</p>`,
  )
})

test('tab, line feed and carriage return stay, and a carriage return is still escaped', () => {
  const result = serializePage([h('p', { title: 'a\tb\nc\rd' }, 'a\tb\nc\r')])
  assert.equal(bodyHtml(result), '<p title="a\tb\nc&#13;d">a\tb\nc&#13;</p>')
  assert.deepEqual(result.losses, [])
})

test('NUL is U+FFFD as before, now with the loss', () => {
  const result = serializePage([h('p', { title: 'a\0b' }, 'c\0d')])
  assert.equal(bodyHtml(result), '<p title="a�b">c�d</p>')
  assert.deepEqual(result.losses, replaced('title (1), #text (1)'))
})

test('a lone surrogate alone is repaired without the loss', () => {
  const result = serializePage([h('p', { title: 'a\ud800' }, 'c\udc00')])
  assert.equal(bodyHtml(result), '<p title="a�">c�</p>')
  assert.deepEqual(result.losses, [])
})

test('several characters in one value make one note for the value', () => {
  const result = serializePage([h('p', { title: '\f\v\x01' }, 'x')])
  assert.deepEqual(result.losses, replaced('title (1)'))
})

test('two values and two text nodes are counted one each', () => {
  const result = serializePage([h('p', { title: '\f', alt: '\v' }, '\f', h('b', {}, '\v'))])
  assert.deepEqual(result.losses, replaced('title (1), alt (1), #text (2)'))
})

test('a control character in an attribute that is dropped adds no note', () => {
  const policy = serializePage([h('p', { onclick: 'a\f', fill: 'a\f', ping: 'x\f' }, 'x')])
  assert.equal(bodyHtml(policy), '<p>x</p>')
  assert.deepEqual(lossCodes(policy), ['attribute-dropped-by-policy'])
  const reference = serializePage([h('img', { src: 'http://a.test/\f', title: 'ok' })])
  assert.deepEqual(lossCodes(reference), ['reference-dropped'])
})

test('a kept link address with a control character is replaced and noted', () => {
  const result = serializePage([h('a', { href: '#a\fb' }, 'x')])
  assert.equal(bodyHtml(result), '<a href="#a�b">x</a>')
  assert.deepEqual(result.losses, replaced('href (1)'))
})

test('text in pre and textarea is replaced and a script is not written', () => {
  const result = serializePage(
    [h('pre', {}, 'a\fb'), h('textarea', {}, 'c\vd'), h('script', {}, 'e\ff')],
    { context: typedTextContext() },
  )
  assert.equal(bodyHtml(result), '<pre>a�b</pre><textarea>c�d</textarea>')
  assert.deepEqual(lossCodes(result), ['control-character-replaced', 'element-dropped-by-policy'])
  assert.equal(result.losses[0]?.detail, '#text (2)')
})

test('a control character in the root lang is replaced and noted', () => {
  const result = serializeRoot(h('html', { lang: 'e\fn' }, h('head'), h('body', {}, 'x')))
  assert.match(result.html, /<html lang="e�n">/)
  assert.deepEqual(result.losses, replaced('lang (1)'))
})

test('a shadow root and a frame document report the same loss', () => {
  const shadow = serializePage([withShadow(h('div', {}), [h('p', { title: 'a\f' }, 'b\v')])])
  assert.deepEqual(shadow.losses, replaced('title (1), #text (1)'))
  const context = withFrames(contextFor(), [frameInput(1, [h('p', { title: 'a\f' }, 'b\v')])])
  const frame = serializePage([iframeOf(1)], { context })
  assert.deepEqual(frame.losses, replaced('title (1), #text (1)'))
  assert.doesNotMatch(frame.html, /(?![\t\n\r])\p{Cc}/u)
})

test('a very long value is replaced in place, with the same length', () => {
  const value = '\f'.repeat(50_000)
  const result = serializePage([h('p', { title: value }, 'x')])
  assert.deepEqual(result.losses, replaced('title (1)'))
  assert.ok(result.html.includes(`title="${'�'.repeat(50_000)}"`))
})

test('a control character in a presentation attribute drops it by policy', () => {
  const result = serializePage([h('ruby', { fill: 'red\f' }, 'x')])
  assert.equal(bodyHtml(result), '<ruby>x</ruby>')
  assert.deepEqual(lossCodes(result), ['attribute-dropped-by-policy'])
})

test('an attribute named text is counted apart from a text node', () => {
  const result = serializePage([h('p', { text: '\f' }, '\v')])
  assert.deepEqual(result.losses, replaced('text (1), #text (1)'))
})

test('a leading control character stops a link scheme from being read, so the link is dropped', () => {
  const result = serializePage([h('a', { href: '\x01mailto:x@example.test' }, 'x')])
  assert.deepEqual(lossCodes(result), ['reference-dropped'])
})
