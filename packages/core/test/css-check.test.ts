import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cssViolation } from '../src/css-check.ts'

const PNG = 'data:image/png;base64,iVBORw0KGgo='

const ACCEPTED: [string, string][] = [
  ['plain declarations', 'a{color:red}'],
  ['an empty text', ''],
  ['the neutral value of the rewriter', `a{background:url("${PNG}")}`],
  [
    'a token in place of the payload',
    'a{background:url("data:image/webp;base64,x7Fq0Zk3A9b2c1D8")}',
  ],
  [
    'a font address',
    '@font-face{font-family:f;src:url("data:font/woff2;base64,AAAA") format("woff2")}',
  ],
  ['spaces inside the parentheses', `a{background:url( "${PNG}" )}`],
  ['a fragment without quotes', 'a{fill:url(#a)}'],
  ['a fragment in single quotes', "a{fill:url('#a')}"],
  ['a fragment in double quotes', 'a{fill:url("#a")}'],
  ['a fragment with an escaped hash', 'a{fill:url(\\23 a)}'],
  ['a fragment after spaces', 'a{fill:url( #a )}'],
  ['an escaped less-than sign', 'a::after{content:"\\3c b"}'],
  ['attr() outside url()', 'a::after{content:attr(href)}'],
  ['var() outside url()', 'a{color:var(--c)}'],
  ['a url inside a comment', `/* url(http://h.invalid/x) @import "x" */a{color:red}`],
  ['a url inside a string', 'a::after{content:"url(http://h.invalid/x)"}'],
  ['a name that ends in url', 'a{--curl:1;background:red}'],
  ['a fragment url after an @font-face block', '@font-face{font-family:f}a{fill:url(#a)}'],
  ['a unicode-range descriptor', '@font-face{unicode-range:u+0025-00ff,u+4??}'],
  ['a hash that looks like a function', '#url(x){}'],
  ['a unit that looks like a function', 'a{width:1url(x)}'],
  ['numbers with exponents', 'a{width:1e3px;margin:-.5em +2e-1px}'],
  ['an at-rule that loads nothing', '@media (width>600px){a{color:red}}@layer x{b{color:red}}'],
  ['local() in a font face', '@font-face{src:local("Foo")}'],
  ['a custom property that holds a data address', `:root{--i:url("${PNG}")}`],
]

for (const [name, text] of ACCEPTED) {
  test(`accepted: ${name}`, () => {
    assert.equal(cssViolation(text), undefined)
  })
}

const REFUSED: [string, string][] = [
  ['a relative url', 'a{background:url(x.png)}'],
  ['a protocol-relative url', 'a{background:url("//h.invalid/x")}'],
  ['an absolute url', 'a{background:url("http://h.invalid/x")}'],
  ['a quoted relative url', 'a{background:url("x.png")}'],
  ['an empty url', 'a{background:url()}'],
  ['an empty quoted url', 'a{background:url("")}'],
  ['a data address in single quotes', `a{background:url('${PNG}')}`],
  ['a data address without quotes', `a{background:url(${PNG})}`],
  [
    'a data address of a type that is not allowed',
    'a{background:url("data:text/html;base64,AAAA")}',
  ],
  ['an svg data address', 'a{background:url("data:image/svg+xml;base64,AAAA")}'],
  ['a data address that is not base64', 'a{background:url("data:image/png,AAAA")}'],
  ['a data address with an empty payload', 'a{background:url("data:image/png;base64,")}'],
  [
    'a data address with a space in the payload',
    'a{background:url("data:image/png;base64,AA AA")}',
  ],
  ['a token moved into the address', 'a{background:url("TOKEN")}'],
  ['a second argument', `a{background:url("${PNG}" x)}`],
  ['an unquoted address with a space', 'a{background:url(a b)}'],
  ['an unquoted address with a quote', 'a{background:url(a"b)}'],
  ['a url that the text ends inside', 'a{background:url("x'],
  ['an unterminated bare url', 'a{background:url(x'],
  ['an escaped function name', 'a{background:u\\72l(x)}'],
  ['an upper-case function name', 'a{background:URL(x)}'],
  ['a function name with a code-point escape', 'a{background:\\75 rl(x)}'],
  ['var() inside url()', 'a{background:url(var(--a))}'],
  ['attr() inside url()', 'a{background:url(attr(x))}'],
  ['@import with a string', '@import "x.css";'],
  ['@import with a url', `@import url("${PNG}");`],
  ['an escaped @import', '@\\69mport "x";'],
  ['an upper-case @IMPORT', '@IMPORT "x";'],
  ['@namespace', '@namespace url(http://h.invalid/);'],
  ['@charset', '@charset "utf-8";'],
  ['image-set', 'a{background:image-set("x" 1x)}'],
  ['image-set with a data address', `a{background:image-set(url("${PNG}") 1x)}`],
  ['a prefixed image-set', 'a{background:-webkit-image-set("x" 1x)}'],
  ['src()', 'a{background:src("x")}'],
  ['cross-fade()', 'a{background:cross-fade(url("x"), red)}'],
  ['image()', 'a{background:image("x")}'],
  ['expression()', 'a{width:expression(alert(1))}'],
  ['a prefixed expression()', 'a{width:-ms-expression(1)}'],
  ['behavior', 'a{behavior:url(x.htc)}'],
  ['-moz-binding', 'a{-moz-binding:url(x.xml)}'],
  ['an escaped property name', 'a{-moz-\\62 inding:red}'],
  ['a fragment url in @font-face', '@font-face{font-family:a;src:url(#a)}'],
  ['a quoted fragment url in @font-face', '@font-face{src:url("#a")}'],
  ['a fragment url in @font-face inside @supports', '@supports (a:b){@font-face{src:url(#a)}}'],
  ['a function name with a no-break space', 'a{background:\u00a0url(http://h.invalid/x)}'],
  ['a function name with a non-ASCII letter', 'a{background:\u00b7url(http://h.invalid/x)}'],
  ['a url after a unicode-range token', 'a{x:u+abcdefurl(//h.invalid/)}'],
  ['a NUL before a fragment', 'a{background:url("\0#a")}'],
  ['a literal <', 'a::after{content:"</style>"}'],
  ['a literal < in a comment', '/* < */a{color:red}'],
  ['a comment that is not closed', 'a{color:red}/* x'],
  ['a string cut by a line break', 'a::after{content:"x\ny"}'],
  ['a string that the text ends inside', 'a::after{content:"x'],
  ['a string that ends in a backslash', 'a::after{content:"x\\'],
  ['text over the limit', `a{color:red}${' '.repeat(1_048_576)}`],
]

for (const [name, text] of REFUSED) {
  test(`refused: ${name}`, () => {
    const reason = cssViolation(text)
    assert.equal(typeof reason, 'string', `${JSON.stringify(text.slice(0, 80))} passed`)
  })
}

test('a string that continues over a line break is read', () => {
  assert.equal(cssViolation('a::after{content:"x\\\ny"}'), undefined)
})

test('text at the limit passes', () => {
  assert.equal(cssViolation(`a{color:red}${' '.repeat(1_048_576 - 12)}`), undefined)
})

test('a lone surrogate and a NUL do not throw', () => {
  assert.equal(cssViolation('a{content:"\ud800"}'), undefined)
  assert.equal(typeof cssViolation('a{content:"x"}\0'), 'string')
})

// Seeded mutations of an accepted sheet: a refused construct put between two rules is always
// found, and spaces or comments put there change nothing.

const SHEET_RULES = [
  'a{color:red}',
  `@font-face{font-family:f;src:url("data:font/woff2;base64,AAAA") format("woff2")}`,
  `b{background:url("${PNG}") no-repeat}`,
  '@media (min-width:600px){c{margin:0 auto}}',
  'd::after{content:"x;{}"}',
]

const HOSTILE_RULES = [
  'e{background:url(x.png)}',
  'e{background:url("//h.invalid/x")}',
  '@import "x.css";',
  '@import url(x.css);',
  'e{background:image-set("x" 1x)}',
  'e{background:u\\72l(x)}',
  `e{background:url('${PNG}')}`,
  'e{background:url("TOKEN")}',
  'e::after{content:"</style><img>"}',
  'e{width:expression(1)}',
  'e{-moz-binding:red}',
  '@namespace x;',
  '@charset "x";',
  'e{background:src("x")}',
  'e{background:url(var(--a))}',
  'e{background:url("data:text/html;base64,AAAA")}',
]

const HARMLESS_FILLER = [' ', '\n', '/* note */', '/**/', ';']

/** A small seeded generator (mulberry32), so a failing seed can be replayed. */
function random(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const pick = <T>(items: readonly T[], next: () => number): T =>
  items[Math.floor(next() * items.length)] as T

test('200 seeded mutations of an accepted sheet', () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    const next = random(seed)
    const rules = [...SHEET_RULES]
    const slot = Math.floor(next() * (rules.length + 1))
    const hostile = pick(HOSTILE_RULES, next)
    const filler = pick(HARMLESS_FILLER, next)
    rules.splice(slot, 0, filler, hostile)
    assert.equal(typeof cssViolation(rules.join('')), 'string', `seed ${seed}: ${hostile}`)
    const harmless = [...SHEET_RULES]
    harmless.splice(slot, 0, filler)
    assert.equal(cssViolation(harmless.join('')), undefined, `seed ${seed}: ${filler}`)
  }
})
