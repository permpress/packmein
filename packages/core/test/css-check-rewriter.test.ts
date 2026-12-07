import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rewriteCss } from '../src/css.ts'
import { cssViolation } from '../src/css-check.ts'
import type { CssSegment } from '../src/records.ts'

// Whatever the rewriter writes, the verifier's own check must accept: otherwise a file made from
// an ordinary page would fail verification. The sheets are built from pieces that the rewriter
// changes, keeps or closes, joined in seeded random order.

const PIECES = [
  'a{color:rgb(238, 51, 51) !important}',
  'a{background:url(x.png) no-repeat}',
  'a{background:url("//h.invalid/x")}',
  'a{fill:url(#grad)}',
  '@import url(x.css) layer(z);',
  '@import "y.css";',
  '@namespace url(http://h.invalid/);',
  '@font-face{font-family:f;src:local(Foo),url(f.woff2) format("woff2")}',
  '@font-face{font-family:g;src:url(#a)}',
  'a{background:image-set("a.png" 1x, url(b.png) 2x)}',
  'a{background:image-set(var(--a) 1x)}',
  'a{background:url(attr(x))}',
  'a::after{content:"</style><b>"}',
  'a::after{content:"x',
  'a::after{content:"abc\n}',
  'b{behavior:url(x.htc);width:expression(1)}',
  '@media (width < 600px){a{color:red}}',
  '@layer x{a{color:red}}@supports (a:b){b{color:red}}',
  '/* url(x) <b> */',
  'a{unicode-range:u+0025-00ff,u+4??}',
  '.\\31 0:hover{color:red}[data-x="<"]{color:red}',
  ':root{--u:url(x.png);--v:{a:b}}',
  'a{background:u\\72l(//h.invalid/e)}',
  'a{background:url(',
]

function random(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

/** Writes handles as the serializer does: the whole `url()` with a token as the payload. */
function written(segments: readonly CssSegment[]): string {
  return segments
    .map((segment) => {
      if (typeof segment === 'string') return segment
      const type = segment.context === 'font' ? 'font/woff2' : 'image/png'
      return `url("data:${type};base64,k3j9Zq0aB7x2")`
    })
    .join('')
}

for (const [name, options] of [
  ['with no way to resolve a reference', {}],
  [
    'with a handle for every reference',
    { baseUrl: 'https://example.test/', handleFor: () => 'h1' as const },
  ],
] as const) {
  test(`the check accepts what the rewriter writes, ${name}`, () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const next = random(seed)
      const count = 1 + Math.floor(next() * 5)
      const sheet = Array.from(
        { length: count },
        () => PIECES[Math.floor(next() * PIECES.length)],
      ).join(next() < 0.5 ? '' : '\n')
      const output = written(rewriteCss(sheet, options).segments)
      assert.equal(cssViolation(output), undefined, `seed ${seed}: ${JSON.stringify(sheet)}`)
    }
  })
}
