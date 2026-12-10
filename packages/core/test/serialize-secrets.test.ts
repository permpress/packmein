import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  FORGERY_META_NAMES,
  FORGERY_TOKEN_NAMES,
  isEditableAfter,
  isEditableText,
  isSecretDataAttribute,
  isSecretField,
  isTypedText,
  LABEL_INPUT_TYPES,
  SECRET_AUTOCOMPLETE,
  SECRET_DATA_WORDS,
  SECRET_INPUT_TYPES,
} from '../src/rules.ts'
import {
  bodyHtml,
  build,
  contextFor,
  frameInput,
  h,
  iframeOf,
  type PieceElement,
  serializePage,
  serializeRoot,
  typedTextContext,
  withFrames,
  withShadow,
} from './helpers.ts'

const dropped = (detail: string) => [{ code: 'state-dropped', detail }]
const keep = { context: typedTextContext() }

function body(piece: PieceElement, withTypedText = false): string {
  return bodyHtml(serializePage([piece], withTypedText ? keep : {}))
}

test('a password keeps its element and loses its value', () => {
  const result = serializePage([h('input', { type: 'password', value: 's3cret' })], keep)
  assert.equal(bodyHtml(result), '<input type="password">')
  assert.deepEqual(result.losses, dropped('input (1)'))
})

test('a hidden input is removed whole, with or without formText', () => {
  for (const options of [{}, keep]) {
    const result = serializePage(
      [h('input', { type: 'hidden', name: 'authenticity_token', value: 'x' })],
      options,
    )
    assert.equal(bodyHtml(result), '')
    assert.deepEqual(result.losses, dropped('input (1)'))
  }
})

for (const type of SECRET_INPUT_TYPES) {
  test(`a ${type} input never keeps a value`, () => {
    for (const options of [{}, keep]) {
      const html = bodyHtml(serializePage([h('input', { type, value: 'PLANTED' })], options))
      assert.equal(html.includes('PLANTED'), false)
    }
  })
}

test('a type is judged as a browser reads it, and an invalid one fails closed', () => {
  for (const type of ['PASSWORD', ' password', 'password\n', '\tFile']) {
    assert.equal(
      body(h('input', { type, value: 'PLANTED' }), true).includes('PLANTED'),
      false,
      type,
    )
  }
  assert.equal(
    body(h('input', { type: 'TEXT', value: 'Ada' }), true),
    '<input type="TEXT" value="Ada">',
  )
  assert.equal(body(h('input', { type: 'TEXT', value: 'Ada' })), '<input type="TEXT">')
})

test('the first of two type attributes is the one a browser reads', () => {
  const input = h('input', { value: 'PLANTED' })
  input.attributes.unshift({ name: 'type', value: 'password' }, { name: 'type', value: 'text' })
  assert.equal(bodyHtml(serializePage([input], keep)).includes('PLANTED'), false)
})

test('a payment, one-time-code or password autocomplete removes the value even with formText', () => {
  const tokens = [
    'section-pay billing CC-Number',
    'cc-exp',
    'cc-csc',
    'one-time-code',
    'ONE-TIME-CODE',
    'cc-name',
    'current-password',
    'new-password',
    'section-login CURRENT-PASSWORD',
    'new-password webauthn',
  ]
  for (const autocomplete of tokens) {
    const html = body(h('input', { type: 'text', autocomplete, value: 'PLANTED' }), true)
    assert.equal(html.includes('PLANTED'), false, autocomplete)
  }
  for (const token of SECRET_AUTOCOMPLETE) {
    assert.equal(isSecretField({ autocomplete: `x ${token}` }), true, token)
  }
  assert.equal(isSecretField({ autocomplete: 'off', type: 'text' }), false)
  assert.equal(isSecretField({ autocomplete: 'name' }), false)
})

test('a password autocomplete token empties a textarea and a text input', () => {
  for (const token of ['current-password', 'new-password']) {
    const area = h('textarea', { autocomplete: token }, 'PLANTED-AREA')
    assert.equal(body(area, true).includes('PLANTED-AREA'), false, token)
    const text = h('input', { type: 'text', autocomplete: token, value: 'PLANTED' })
    assert.equal(body(text, true).includes('PLANTED'), false, `${token}, formText on`)
    assert.equal(body(text).includes('PLANTED'), false, `${token}, formText off (baseline)`)
  }
})

test('username and off autocomplete keep the field value', () => {
  for (const autocomplete of ['username', 'off']) {
    const html = body(h('input', { type: 'text', autocomplete, value: 'Ada' }), true)
    assert.equal(html, `<input type="text" autocomplete="${autocomplete}" value="Ada">`)
  }
})

test('autocomplete off does not rescue a password', () => {
  assert.equal(
    body(h('input', { autocomplete: 'off', type: 'password', value: 'PLANTED' }), true).includes(
      'PLANTED',
    ),
    false,
  )
})

test('typed text of an input follows formText', () => {
  const types = [
    undefined,
    'text',
    'search',
    'email',
    'url',
    'tel',
    'number',
    'date',
    'datetime-local',
    'month',
    'week',
    'time',
    'range',
    'color',
    'nonsense',
  ]
  for (const type of types) {
    const attributes = type === undefined ? { value: 'Ada' } : { type, value: 'Ada' }
    assert.equal(isTypedText(type), true, String(type))
    assert.equal(body(h('input', attributes)).includes('Ada'), false, String(type))
    assert.equal(body(h('input', attributes), true).includes('value="Ada"'), true, String(type))
  }
  const result = serializePage([h('input', { type: 'text', value: 'Ada' })])
  assert.deepEqual(result.losses, dropped('input (1)'))
})

test('the value of a label type is kept', () => {
  for (const type of LABEL_INPUT_TYPES) {
    assert.equal(isTypedText(type), false, type)
    assert.equal(body(h('input', { type, value: 'yes' })), `<input type="${type}" value="yes">`)
  }
  assert.equal(body(h('option', { value: 'a' }, 'A')), '<option value="a">A</option>')
  assert.equal(body(h('button', { value: 'a' }, 'A')), '<button value="a">A</button>')
})

test('an input without a value loses nothing', () => {
  const result = serializePage([h('input', { type: 'password' }), h('input', { type: 'text' })])
  assert.deepEqual(result.losses, [])
})

test('textarea text follows formText, and a secret autocomplete removes it always', () => {
  const result = serializePage([h('textarea', {}, 'Dear Ada')])
  assert.equal(bodyHtml(result), '<textarea></textarea>')
  assert.deepEqual(result.losses, dropped('textarea (1)'))
  assert.equal(body(h('textarea', {}, 'Dear Ada'), true), '<textarea>Dear Ada</textarea>')
  assert.equal(
    body(h('textarea', { autocomplete: 'cc-number' }, 'PLANTED'), true),
    '<textarea autocomplete="cc-number"></textarea>',
  )
  assert.equal(body(h('textarea', { name: '_token' }, 'PLANTED'), true).includes('PLANTED'), false)
})

test('an empty textarea notes nothing', () => {
  assert.deepEqual(serializePage([h('textarea')]).losses, [])
})

test('the options of a select with a secret autocomplete lose selected', () => {
  const select = h(
    'select',
    { autocomplete: 'cc-exp-month' },
    h('option', { selected: '', value: '1' }, 'Jan'),
    h('optgroup', {}, h('option', { selected: '', value: '2' }, 'Feb')),
  )
  assert.equal(
    body(select, true),
    '<select autocomplete="cc-exp-month"><option value="1">Jan</option><optgroup><option value="2">Feb</option></optgroup></select>',
  )
  const plain = h('select', {}, h('option', { selected: '' }, 'Jan'))
  assert.equal(body(plain, true), '<select><option selected="">Jan</option></select>')
})

test('every forgery token name loses its value on any input type', () => {
  for (const name of FORGERY_TOKEN_NAMES) {
    for (const key of [name, name.toUpperCase()]) {
      for (const type of ['text', 'checkbox']) {
        const html = body(h('input', { type, name: key, value: 'PLANTED' }), true)
        assert.equal(html.includes('PLANTED'), false, `${key} ${type}`)
      }
    }
  }
})

test('every forgery meta is removed, whatever the case', () => {
  for (const name of FORGERY_META_NAMES) {
    for (const key of [name, name.toUpperCase(), ` ${name} `]) {
      const result = serializePage([], { head: [h('meta', { name: key, content: 'PLANTED' })] })
      assert.equal(result.html.includes('PLANTED'), false, key)
      assert.deepEqual(result.losses, dropped('meta (1)'), key)
    }
  }
  const kept = serializePage([], { head: [h('meta', { name: 'viewport', content: 'width=1' })] })
  assert.equal(kept.html.includes('name="viewport"'), true)
  assert.deepEqual(kept.losses, [])
})

test('token-like data attributes go, and whole words only', () => {
  const result = serializePage([
    h('div', {
      'data-token': 'abc',
      'data-csrf-value': 'x',
      'data-author': 'Ada',
      'data-api-key': 'k',
    }),
  ])
  assert.equal(bodyHtml(result), '<div data-author="Ada"></div>')
  assert.deepEqual(result.losses, dropped('data-* (3)'))
})

test('every data word is removed and near misses stay', () => {
  for (const word of SECRET_DATA_WORDS) {
    assert.equal(isSecretDataAttribute(`data-${word}`), true, word)
    assert.equal(isSecretDataAttribute(`data-x-${word}-y`), true, word)
    assert.equal(isSecretDataAttribute(`data-${word}s`), false, `${word}s`)
  }
  assert.equal(isSecretDataAttribute('data-TOKEN'), true)
  assert.equal(isSecretDataAttribute('data-x_token'), false)
  assert.equal(isSecretDataAttribute('data-author'), false)
  assert.equal(isSecretDataAttribute('data-tokenizer-id'), false)
  assert.equal(isSecretDataAttribute('data-api'), false)
  assert.equal(isSecretDataAttribute('data-key'), false)
  assert.equal(isSecretDataAttribute('token'), false)
  assert.equal(isSecretDataAttribute('data'), false)
})

test('a note never repeats the page-chosen name of a removed data attribute', () => {
  const result = serializePage([h('div', { 'data-token-PLANTED-NAME': 'v' })])
  assert.equal(JSON.stringify(result.losses).includes('PLANTED'), false)
  assert.deepEqual(result.losses, dropped('data-* (1)'))
})

test('an iframe notes a removed data attribute without the page-chosen name', () => {
  const frames = withFrames(contextFor(), [frameInput(1, [])])
  const result = serializePage([iframeOf(1, { 'data-token-PLANTED': 'v' })], { context: frames })
  assert.equal(JSON.stringify(result).includes('PLANTED'), false)
  assert.deepEqual(result.losses, dropped('data-* (1)'))
})

test('the html and head elements note a removed data attribute without the page-chosen name', () => {
  const secret = { 'data-token-PLANTED': 'v' }
  for (const page of [h('html', secret), h('html', {}, h('head', secret))]) {
    const result = serializeRoot(page)
    assert.equal(JSON.stringify(result).includes('PLANTED'), false)
    // Policy drops every such attribute there, so the file's status does not depend on the name.
    assert.deepEqual(result.losses, [{ code: 'attribute-dropped-by-policy', detail: 'data-* (1)' }])
  }
})

test('an uppercase data attribute is removed and noted', () => {
  const result = serializePage([h('div', { 'data-TOKEN': 'PLANTED' })])
  assert.equal(bodyHtml(result), '<div></div>')
  assert.deepEqual(result.losses, dropped('data-* (1)'))
})

test('data attributes are removed on the body and in frames and shadow roots', () => {
  const page = serializePage([h('p', { 'data-secret': 'PLANTED' })])
  assert.equal(page.html.includes('PLANTED'), false)
  const root = h('html', {}, h('head'), h('body', { 'data-session': 'PLANTED' }))
  const frames = withFrames(contextFor(), [{ ...frameInput(1, []), ops: build(root) }])
  const result = serializePage([iframeOf(1)], { context: frames })
  assert.equal(result.html.includes('PLANTED'), false)
  const shadow = serializePage([
    withShadow(h('div'), [h('input', { type: 'password', value: 'PLANTED' })]),
  ])
  assert.equal(shadow.html.includes('PLANTED'), false)
})

test('contenteditable text follows formText, and the elements stay', () => {
  for (const value of ['', 'true', 'TRUE', ' plaintext-only ']) {
    const result = serializePage([h('div', { contenteditable: value }, 'Draft text')])
    assert.equal(bodyHtml(result), `<div contenteditable="${value}"></div>`, value)
    assert.deepEqual(result.losses, dropped('contenteditable (1)'))
    assert.equal(
      body(h('div', { contenteditable: value }, 'Draft text'), true).includes('Draft text'),
      true,
    )
  }
})

test('editing ends at contenteditable false and passes through other elements', () => {
  const editor = h(
    'div',
    { contenteditable: 'true' },
    h('b', {}, 'a'),
    h('span', { contenteditable: 'false' }, 'label', h('i', {}, 'deep')),
    h('p', { contenteditable: 'inherit' }, 'b'),
  )
  assert.equal(
    body(editor),
    '<div contenteditable="true"><b></b><span contenteditable="false">label<i>deep</i></span><p contenteditable="inherit"></p></div>',
  )
  assert.equal(
    body(h('div', { contenteditable: 'false' }, 'Static')),
    '<div contenteditable="false">Static</div>',
  )
  assert.equal(body(h('div', {}, 'Plain')), '<div>Plain</div>')
})

test('text in a shadow root of an editable host is typed text', () => {
  const host = withShadow(h('div', { contenteditable: 'true' }), ['PLANTED'])
  assert.equal(serializePage([host]).html.includes('PLANTED'), false)
})

test('an editable body loses its text and a secret data attribute', () => {
  const root = h(
    'html',
    {},
    h('head'),
    h('body', { contenteditable: '', 'data-token': 'PLANTED' }, 'PLANTED'),
  )
  const result = serializeRoot(root)
  assert.equal(result.html.endsWith('<body contenteditable=""></body></html>'), true)
  assert.deepEqual(result.losses, dropped('data-* (1), contenteditable (1)'))
})

test('a frame inside an editable element writes its own document', () => {
  const context = withFrames(contextFor(), [frameInput(1, [h('p', {}, 'Inside')])])
  const result = serializePage([h('div', { contenteditable: 'true' }, iframeOf(1))], { context })
  assert.equal(result.html.includes('Inside'), true)
})

test('isEditableText and isEditableAfter read the value as a browser does', () => {
  assert.equal(isEditableText('Plaintext-Only'), true)
  assert.equal(isEditableText('false'), false)
  assert.equal(isEditableAfter(true, undefined), true)
  assert.equal(isEditableAfter(true, 'false'), false)
  assert.equal(isEditableAfter(false, 'bogus'), false)
  assert.equal(isEditableAfter(true, 'bogus'), true)
})

test('a planted secret is in no output with formText false or true', () => {
  const planted = [
    h('input', { type: 'password', value: 'PLANTED-1' }),
    h('input', { type: 'hidden', name: 'x', value: 'PLANTED-2' }),
    h('input', { type: 'file', value: 'PLANTED-3' }),
    h('input', { autocomplete: 'cc-number', value: 'PLANTED-4' }),
    h('input', { autocomplete: 'one-time-code', value: 'PLANTED-5' }),
    h('input', { name: 'csrfmiddlewaretoken', value: 'PLANTED-6' }),
    h('textarea', { autocomplete: 'cc-csc' }, 'PLANTED-7'),
    h('div', { 'data-api-key': 'PLANTED-8' }),
  ]
  for (const options of [{}, keep]) {
    const result = serializePage(planted, {
      ...options,
      head: [h('meta', { name: 'csrf-token', content: 'PLANTED-9' })],
    })
    assert.equal(result.html.includes('PLANTED'), false)
  }
})

test('a contenteditable value is not trimmed, so a padded false keeps editing', () => {
  const editor = h(
    'div',
    { contenteditable: 'true' },
    h('span', { contenteditable: ' false' }, 'TYPED'),
  )
  assert.equal(body(editor).includes('TYPED'), false)
})

test('contenteditable on html makes the body and what follows it editable', () => {
  const root = h('html', { contenteditable: '' }, h('head'), h('body', {}, 'TYPED'), 'STRAY')
  const result = serializeRoot(root)
  assert.equal(result.html.includes('TYPED'), false)
  assert.equal(result.html.includes('STRAY'), false)
})

test('an empty value and whitespace between editable elements lose nothing', () => {
  assert.deepEqual(serializePage([h('input', { type: 'text', value: '' })]).losses, [])
  const editor = h('div', { contenteditable: '' }, '\n  ', h('p'), '\n')
  assert.deepEqual(serializePage([editor]).losses, [])
})

test('a forgery name with padding is still a forgery name', () => {
  assert.equal(
    body(h('input', { type: 'text', name: ' _token', value: 'PLANTED' }), true).includes('PLANTED'),
    false,
  )
})

test('the mirror of a secret select shows nothing, and that of another select stays', () => {
  const mirror = (autocomplete: string) =>
    body(
      h(
        'select',
        { autocomplete },
        h('button', {}, h('selectedcontent', {}, '12/29')),
        h('option', { selected: '' }, '12/29'),
      ),
      true,
    )
  assert.equal(mirror('cc-exp').includes('<selectedcontent></selectedcontent>'), true)
  assert.equal(mirror('off').includes('<selectedcontent>12/29</selectedcontent>'), true)
})

test('the lists are the approved ones', () => {
  assert.deepEqual([...SECRET_INPUT_TYPES], ['password', 'hidden', 'file'])
  assert.deepEqual([...SECRET_AUTOCOMPLETE], ['one-time-code', 'current-password', 'new-password'])
  assert.deepEqual(
    [...FORGERY_TOKEN_NAMES],
    [
      'authenticity_token',
      'csrfmiddlewaretoken',
      '_token',
      '__requestverificationtoken',
      '_csrf',
      'csrf_token',
      '_xsrf',
    ],
  )
  assert.deepEqual([...FORGERY_META_NAMES], ['csrf-token', 'csrf-param', '_csrf'])
  assert.deepEqual(
    [...SECRET_DATA_WORDS],
    [
      'token',
      'csrf',
      'xsrf',
      'secret',
      'password',
      'passwd',
      'auth',
      'apikey',
      'credential',
      'session',
    ],
  )
})

test('an attribute name in capitals is dropped as invalid, as a browser would ignore it', () => {
  const html = body(h('input', { TYPE: 'password', value: 'PLANTED' }), true)
  assert.equal(html.includes('TYPE'), false)
})
