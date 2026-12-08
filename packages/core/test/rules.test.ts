import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ADDRESS_ATTRIBUTES,
  canHostShadowRoot,
  EMBEDDING_ELEMENTS,
  FOREIGN_LOOKALIKE_ELEMENTS,
  HEAD_HAZARD_ELEMENTS,
  IFRAME_ATTRIBUTES,
  IMAGE_MEDIA_TYPES,
  isKeptLinkAddress,
  LEADING_NEWLINE_ELEMENTS,
  linkScheme,
  PLAYABLE_MEDIA_TYPES,
  RENAMED_TO_PRE,
  RESOURCE_SLOTS,
  SCRIPTING_ELEMENTS,
  SHADOW_HOST_ELEMENTS,
  VOID_ELEMENTS,
} from '../src/rules.ts'
import {
  bodyHtml,
  contextFor,
  h,
  iframeOf,
  loadedResource,
  serializePage,
  typedTextContext,
} from './helpers.ts'

test('every scripting, head-hazard, embedding and lookalike element is dropped', () => {
  const dropped = [
    ...SCRIPTING_ELEMENTS,
    ...HEAD_HAZARD_ELEMENTS,
    ...EMBEDDING_ELEMENTS,
    ...FOREIGN_LOOKALIKE_ELEMENTS,
  ]
  for (const name of dropped) {
    assert.equal(bodyHtml(serializePage([h(name, {}, 'x'), h('i')])), '<i></i>', name)
  }
})

test('every member of the renamed set becomes pre', () => {
  for (const name of RENAMED_TO_PRE)
    assert.equal(bodyHtml(serializePage([h(name, {}, 'x')])), '<pre>x</pre>', name)
})

test('every void element is written without an end tag', () => {
  for (const name of VOID_ELEMENTS) {
    if (HEAD_HAZARD_ELEMENTS.has(name) || EMBEDDING_ELEMENTS.has(name) || name === 'meta') continue
    assert.equal(bodyHtml(serializePage([h(name)])), `<${name}>`, name)
  }
})

test('every element that parsers trim a newline from gets one more', () => {
  for (const name of LEADING_NEWLINE_ELEMENTS)
    assert.equal(
      bodyHtml(serializePage([h(name, {}, '\nx')], { context: typedTextContext() })),
      `<${name}>\n\nx</${name}>`,
    )
})

test('a string value on every address attribute is dropped', () => {
  for (const name of ADDRESS_ATTRIBUTES)
    assert.equal(bodyHtml(serializePage([h('div', { [name]: 'https://x/' })])), '<div></div>', name)
})

test('every slot takes every type of its family, and no type of the other', () => {
  for (const [slot, allowed] of RESOURCE_SLOTS) {
    const [element = '', attribute = ''] = slot.split(' ')
    for (const mediaType of [...IMAGE_MEDIA_TYPES, ...PLAYABLE_MEDIA_TYPES]) {
      const context = contextFor(loadedResource('r', mediaType))
      const result = serializePage([h(element, { [attribute]: { resource: 'r' } })], { context })
      assert.equal(result.uses.length, allowed.has(mediaType) ? 1 : 0, `${slot} ${mediaType}`)
    }
  }
})

test('linkScheme reads what a browser reads', () => {
  assert.equal(linkScheme('HTTPS://x'), 'https')
  assert.equal(linkScheme('\t\n java\nscript:1'), 'javascript')
  assert.equal(linkScheme('\u0001 ja\tvascript:1'), 'javascript')
  assert.equal(linkScheme('a/b:c'), undefined)
  assert.equal(linkScheme(':x'), undefined)
  assert.equal(linkScheme('x.html'), undefined)
})

test('isKeptLinkAddress keeps a fragment and the four schemes only', () => {
  assert.equal(isKeptLinkAddress('#'), true)
  assert.equal(isKeptLinkAddress('tel:1'), true)
  assert.equal(isKeptLinkAddress(' #x'), false)
  assert.equal(isKeptLinkAddress('ftp://x'), false)
})

test('every iframe attribute in the set is kept, and an iframe is not in the dropped sets', () => {
  assert.equal(EMBEDDING_ELEMENTS.has('iframe'), false)
  for (const name of IFRAME_ATTRIBUTES) {
    const result = serializePage([iframeOf(undefined, { [name]: 'v' })])
    assert.ok(bodyHtml(result).startsWith(`<iframe ${name}="v" sandbox="" srcdoc=`), name)
  }
})

test('every built-in shadow host and a valid custom element name can host a root', () => {
  for (const name of [...SHADOW_HOST_ELEMENTS, 'x-a', 'my-element-2']) {
    assert.equal(canHostShadowRoot(name), true, name)
  }
  for (const name of ['input', 'a', 'html', 'head', 'font-face', 'annotation-xml', 'Xx-a', 'a_b']) {
    assert.equal(canHostShadowRoot(name), false, name)
  }
})
