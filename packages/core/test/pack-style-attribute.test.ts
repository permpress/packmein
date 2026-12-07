import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PackmeinError, pack } from '../src/index.ts'
import { h } from './helpers.ts'
import {
  collectingSink,
  pageItems,
  pageOf,
  platformBase64,
  resourceItems,
  setupFor,
  TOKEN_PATTERN,
} from './pack-helpers.ts'
import { ruleVerifier } from './repair-helpers.ts'

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1)
const background = { css: ['background:', { resource: 'img', context: 'image' as const }] }

test('an image that a style attribute uses is embedded in place of its token, and the file is complete', async () => {
  const out = collectingSink()
  const report = await pack(
    [...pageItems(pageOf(h('p', { style: background }, 'x'))), ...resourceItems('img', PNG)],
    setupFor(out.sink),
  )
  const html = text(out.bytes())
  assert.ok(
    html.includes(
      `style="background:url(&quot;data:image/png;base64,${platformBase64(PNG)}&quot;)"`,
    ),
  )
  assert.doesNotMatch(html, TOKEN_PATTERN)
  assert.equal(report.status, 'complete')
  assert.deepEqual(
    report.resources.map(({ outcome }) => outcome),
    ['embedded'],
  )
})

test('a style attribute that names an image the route failed to fetch is neutralized and reported', async () => {
  const out = collectingSink()
  const report = await pack(
    [
      ...pageItems(pageOf(h('p', { style: background }, 'x'))),
      { kind: 'resource', handle: 'img', url: 'https://example.test/img', status: 'failed' },
    ],
    setupFor(out.sink),
  )
  assert.ok(
    text(out.bytes()).includes(
      'style="background:url(&quot;data:image/png;base64,iVBORw0KGgo=&quot;)"',
    ),
  )
  assert.equal(report.status, 'partial')
  assert.deepEqual(
    report.losses.map(({ code }) => code),
    ['resource-unreadable'],
  )
})

test('the token nonce avoids the text of a style attribute', async () => {
  const draws = ['a'.repeat(32), 'b'.repeat(32)]
  const out = collectingSink()
  await pack(
    pageItems(pageOf(h('p', { style: { css: [`--x:"pm${'a'.repeat(32)}"`] } }, 'x'))),
    setupFor(out.sink, { randomHex: () => draws.shift() ?? '' }),
  )
  assert.equal(draws.length, 0)
})

test('a repair that would copy a style attribute holding a token is refused, not written with the token twice', async () => {
  const out = collectingSink()
  await assert.rejects(
    pack(
      [
        ...pageItems(pageOf(h('p', { style: background }, 'a', h('div', {}, 'b'), 'c'))),
        ...resourceItems('img', PNG),
      ],
      setupFor(out.sink, { verify: ruleVerifier() }),
    ),
    (error) => error instanceof PackmeinError && /^output refused: mismatch/.test(error.message),
  )
  assert.equal(out.writes.length, 0)
})

test('a repair splits an element whose style holds only the neutral value', async () => {
  const out = collectingSink()
  const report = await pack(
    pageItems(pageOf(h('p', { style: 'background:url(x.png)' }, 'a', h('div', {}, 'b'), 'c'))),
    setupFor(out.sink, { verify: ruleVerifier() }),
  )
  assert.ok(report.losses.some(({ detail }) => /split p/.test(detail)))
  assert.equal(text(out.bytes()).split('iVBORw0KGgo=').length, 3)
})
