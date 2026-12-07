// Style text that passes the verifier's CSS check, read by Chrome and opened offline. The parse
// must give the tree that was meant, the check must accept it, and the opened file must ask for nothing.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { parseTree } from '@packmein/browser'
import { encodeUtf8, type TreeDocument } from '@packmein/core'
import { type ChromeSession, chromeVerify } from '../src/in-chrome.ts'
import { BROWSER_TEST, page, scratchPages } from './offline-helpers.ts'
import { FILE_SESSION_LIMIT_MS, openLimitedSession } from './step-limit.ts'

const PNG = 'data:image/png;base64,iVBORw0KGgo='
const FONT = 'data:font/woff2;base64,AAAA'

const PASSING_STYLES: [string, string][] = [
  ['the neutral value', `<style>a{background:url("${PNG}")}</style>`],
  ['a font address', `<style>@font-face{font-family:f;src:url("${FONT}") format("woff2")}</style>`],
  ['a fragment', '<style>a{fill:url(#a);filter:url("#b")}</style>'],
  ['an escaped less-than sign', '<style>a::after{content:"\\3c b"}</style>'],
  [
    'a comment that names a remote address',
    '<style>/* url(http://h.invalid/x) */a{color:red}</style>',
  ],
  ['a style attribute', `<p style="background:url(&quot;${PNG}&quot;);color:red">x</p>`],
]

// Under Bun the browser tests are skipped, and so are their hooks.
const isBun = 'bun' in process.versions
let session: ChromeSession | undefined
if (!isBun) {
  before(async () => {
    session = await openLimitedSession({ timeLimitMs: FILE_SESSION_LIMIT_MS })
  }, BROWSER_TEST)
  after(() => session?.close(), BROWSER_TEST)
}

const { check } = scratchPages()

async function readTree(html: string): Promise<TreeDocument> {
  assert.ok(session)
  return (await session.evaluate(`(${parseTree})(${JSON.stringify(html)}, 8)`)) as TreeDocument
}

for (const [name, markup] of PASSING_STYLES) {
  const html = page(markup)
  test(
    `Chrome reads a page with ${name} as meant, and the file asks for nothing`,
    BROWSER_TEST,
    async () => {
      assert.ok(session)
      const tree = await readTree(html)
      assert.deepEqual(await chromeVerify(session)(encodeUtf8(html), tree), { ok: true })
      assert.deepEqual(await check(html), [])
    },
  )
}

const REFUSED_STYLES: [string, string][] = [
  ['a relative url', '<style>a{background:url(x.png)}</style>'],
  ['an @import', '<style>@import "http://h.invalid/x.css";</style>'],
  ['an image-set', '<style>a{background:image-set("http://h.invalid/x" 1x)}</style>'],
  ['an escaped url', '<style>a{background:u\\72l(http://h.invalid/x)}</style>'],
  ['a remote address in a style attribute', '<p style="background:url(http://h.invalid/x)">x</p>'],
]

for (const [name, markup] of REFUSED_STYLES) {
  test(`the verifier refuses ${name} as Chrome reads it`, BROWSER_TEST, async () => {
    assert.ok(session)
    const html = page(markup)
    const tree = await readTree(html)
    const result = await chromeVerify(session)(encodeUtf8(html), tree)
    assert.equal(result.ok, false)
    assert.equal(result.ok ? '' : result.reason, 'violation')
  })
}
