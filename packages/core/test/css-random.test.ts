import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tokenize, tokenTypes } from 'css-tree/tokenizer'
import { rewriteCss, rewriteSegments } from '../src/index.ts'

const NEUTRAL = 'url("data:image/png;base64,iVBORw0KGgo=")'
const SEEDS = 2_000

function seededRandom(seed: number): () => number {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

type Pick = <T>(list: readonly T[]) => T

function picker(random: () => number): Pick {
  return (list) => list[Math.floor(random() * list.length)] as (typeof list)[number]
}

/** A piece of a sheet and what the rewrite must turn it into. */
interface Piece {
  input: string
  output: string
}

const same = (text: string): Piece => ({ input: text, output: text })

const SAFE_PIECES: Piece[] = [
  same('p{color:red}'),
  same('@media print{a{margin:0 auto}}'),
  same('a::after{content:"url(not-a-reference) @import"}'),
  same('b{width:calc(1px + 2em);content:attr(href)}'),
  same('@font-face{font-family:x;src:local(Foo)}'),
  same(':root{--c:var(--d,red)}'),
  same('/* url(inert) and @import */'),
  same('\n  '),
]

const REWRITTEN_PIECES: Piece[] = [
  { input: '@import url(x.css);', output: '/**/' },
  { input: '@import "y.css" layer(z);', output: '/**/' },
  { input: '@\\69MPORT "y.css";', output: '/**/' },
  { input: '@namespace svg url(http://www.w3.org/2000/svg);', output: '/**/' },
  { input: '@charset "utf-8";', output: '/**/' },
  { input: 'a{background:url(x.png)}', output: `a{background:${NEUTRAL}}` },
  { input: "a{background:URL( 'x.png' ) no-repeat}", output: `a{background:${NEUTRAL} no-repeat}` },
  { input: 'a{background:u\\72l(//evil.test/x)}', output: `a{background:${NEUTRAL}}` },
  { input: 'a{background:\\75rl("x")}', output: `a{background:${NEUTRAL}}` },
  { input: 'a{background:url(x y)}', output: `a{background:${NEUTRAL}}` },
  {
    input: 'a{background:image-set("a.png" 1x,url(b.png) 2x)}',
    output: `a{background:${NEUTRAL}}`,
  },
  { input: 'a{background:-webkit-image-set(var(--a) 1x)}', output: `a{background:${NEUTRAL}}` },
  {
    input: 'a{background:cross-fade(url(a.png),url(b.png),50%)}',
    output: `a{background:${NEUTRAL}}`,
  },
  {
    input: '@font-face{src:url(f.woff2) format("woff2")}',
    output: `@font-face{src:${NEUTRAL} format("woff2")}`,
  },
  { input: 'a{b:c;behavior:url(x.htc);d:e}', output: 'a{b:c;d:e}' },
  { input: 'a{width:expression(alert(1))}', output: 'a{}' },
  { input: 'a{content:"</style><script>"}', output: 'a{content:"\\3c /style>\\3c script>"}' },
  { input: '/* </style> */', output: '/**/' },
  { input: '<!-- a{b:c}', output: '/**/ a{b:c}' },
]

const SOUP = [
  'url(',
  'URL(',
  'u\\72l(',
  '\\75rl(',
  'image-set(',
  'src(',
  'expression(',
  'var(--x',
  'attr(href',
  ')',
  '(',
  '[',
  ']',
  '{',
  '}',
  ';',
  ',',
  ':',
  '"',
  "'",
  '\\',
  '\\\n',
  '/*',
  '*/',
  '<',
  '<!--',
  '-->',
  '@import',
  '@IMPORT',
  '@namespace',
  '@charset',
  '@font-face',
  '@media',
  'src',
  'src:',
  'behavior:',
  '-moz-binding:',
  'a',
  'b{',
  'x.png',
  '//evil.test/x',
  ' ',
  '\n',
  '\t',
  '\0',
  '\ud800',
  '\\3c ',
  '1x',
  '2',
  '#',
  '!important',
  'data:image/png;base64,AAAA',
  'format("woff")',
  'local(',
  'content:',
  'url("x")',
  "url('y')",
  'url(z)',
]

function soupSheet(random: () => number): string {
  const pick = picker(random)
  let sheet = ''
  const length = 1 + Math.floor(random() * 60)
  for (let index = 0; index < length; index += 1) sheet += pick(SOUP)
  return random() < 0.4 ? sheet.slice(0, Math.floor(random() * sheet.length)) : sheet
}

function pieceSheet(random: () => number): Piece {
  const pick = picker(random)
  const pieces: Piece[] = []
  const length = 1 + Math.floor(random() * 12)
  for (let index = 0; index < length; index += 1) {
    pieces.push(pick(random() < 0.5 ? SAFE_PIECES : REWRITTEN_PIECES))
  }
  return {
    input: pieces.map((piece) => piece.input).join(''),
    output: pieces.map((piece) => piece.output).join(''),
  }
}

interface Token {
  type: number
  text: string
}

function tokensOf(css: string): Token[] {
  const tokens: Token[] = []
  tokenize(css, (type, start, end) => tokens.push({ type, text: css.slice(start, end) }))
  return tokens
}

const decode = (name: string) =>
  name
    .replace(/\\([0-9a-f]{1,6}) ?/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .toLowerCase()

/** Everything that could load, break out or name a loader, found by reading the output as a browser would. */
function assertSafe(output: string, context: string): void {
  assert.ok(!output.includes('<'), `${context}: < in ${JSON.stringify(output)}`)
  assert.ok(!output.includes('\0'), `${context}: NUL`)
  const tokens = tokensOf(output)
  tokens.forEach((token, index) => {
    const name = decode(token.text.replace(/^@/, '').replace(/\($/, ''))
    if (token.type === tokenTypes.AtKeyword) {
      assert.ok(!['import', 'namespace', 'charset'].includes(name), `${context}: @${name}`)
    }
    assert.ok(
      token.type !== tokenTypes.Url && token.type !== tokenTypes.BadUrl,
      `${context}: ${token.text}`,
    )
    if (token.type !== tokenTypes.Function) return
    assert.ok(
      !['image-set', '-webkit-image-set', 'src', 'cross-fade', 'image', 'expression'].includes(
        name,
      ),
      `${context}: ${name}(`,
    )
    if (name !== 'url') return
    const opened = tokens
      .slice(index, index + 5)
      .map((entry) => entry.text)
      .join('')
    assert.ok(
      opened.startsWith(NEUTRAL),
      `${context}: url( that is not the neutral address in ${JSON.stringify(output)}`,
    )
  })
}

test(`${SEEDS} seeded sheets of hostile pieces come out as the table says, and stay safe`, () => {
  for (let seed = 1; seed <= SEEDS; seed += 1) {
    const sheet = pieceSheet(seededRandom(seed))
    const result = rewriteCss(sheet.input)
    const output = result.segments.join('')
    assert.equal(output, sheet.output, `seed ${seed}`)
    assertSafe(output, `seed ${seed}`)
  }
})

test(`${SEEDS} seeded sheets of token soup stay safe, closed and stable`, () => {
  for (let seed = 1; seed <= SEEDS; seed += 1) {
    const input = soupSheet(seededRandom(seed + 1_000_000))
    const result = rewriteCss(input)
    assert.ok(result.segments.every((segment) => typeof segment === 'string'))
    const output = result.segments.join('')
    assertSafe(output, `soup ${seed} ${JSON.stringify(input)} -> ${JSON.stringify(output)}`)
    const again = rewriteCss(output)
    assert.equal(
      again.segments.join(''),
      output,
      `soup ${seed} is not stable: ${JSON.stringify(input)}`,
    )
    assert.deepEqual(again.neutralized, [], `soup ${seed}`)
  }
})

test(`${SEEDS} seeded sheets of token soup with handles survive rewriteSegments unchanged`, () => {
  for (let seed = 1; seed <= SEEDS; seed += 1) {
    const input = soupSheet(seededRandom(seed + 2_000_000))
    const { segments } = rewriteCss(input, {
      baseUrl: 'https://page.test/a/',
      handleFor: () => 'h',
    })
    assert.deepEqual(
      rewriteSegments(segments).segments,
      segments,
      `soup ${seed}: ${JSON.stringify(input)}`,
    )
  }
})

import { test as plantedTest } from 'node:test'
plantedTest('planted failure R3 (css-random)', () => { throw new Error('planted') })
