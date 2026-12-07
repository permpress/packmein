import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type CssReference,
  type CssRewrite,
  type CssRewriteOptions,
  type CssSegment,
  type NeutralizedPart,
  PackmeinError,
  RECORD_LIMITS,
  rewriteCss,
  rewriteSegments,
} from '../src/index.ts'

const NEUTRAL = 'url("data:image/png;base64,iVBORw0KGgo=")'
const BASE = 'https://page.test/dir/sheet.css'

/** A resolver that gives every address a handle named after its last path part. */
const handleEverything: CssRewriteOptions = {
  baseUrl: BASE,
  handleFor: ({ address }) => `h:${address.split('/').at(-1)}`,
}

const textOf = (result: CssRewrite) =>
  result.segments.map((segment) => (typeof segment === 'string' ? segment : '\u25a0')).join('')

function refusal(run: () => unknown): PackmeinError {
  try {
    run()
  } catch (error) {
    assert.ok(error instanceof PackmeinError)
    assert.equal(error.code, 'INVALID_INPUT')
    return error
  }
  throw new assert.AssertionError({ message: 'expected INVALID_INPUT' })
}

test('a url() the route can supply becomes a handle segment between the text around it', () => {
  const asked: CssReference[] = []
  const result = rewriteCss('a{background:url(x.png)}', {
    baseUrl: BASE,
    handleFor: (reference) => {
      asked.push(reference)
      return 'h1'
    },
  })
  assert.deepEqual(result.segments, ['a{background:', { resource: 'h1', context: 'image' }, '}'])
  assert.deepEqual(asked, [{ address: 'https://page.test/dir/x.png', context: 'image' }])
  assert.deepEqual(result.neutralized, [])
})

test('quotes and spaces around the address are dropped with the url()', () => {
  for (const form of ['url( "x.png" )', "url('x.png')", 'URL(  x.png  )']) {
    const result = rewriteCss(`a{b:${form} no-repeat}`, handleEverything)
    assert.deepEqual(result.segments, [
      'a{b:',
      { resource: 'h:x.png', context: 'image' },
      ' no-repeat}',
    ])
  }
})

test('without a baseUrl, or when the route has no handle, the reference is neutralized and listed', () => {
  const noBase = rewriteCss('a{background:url(x.png)}', { handleFor: () => 'h1' })
  assert.deepEqual(noBase.segments, [`a{background:${NEUTRAL}}`])
  assert.deepEqual(noBase.neutralized, [{ what: 'reference', name: 'x.png' }])
  const noHandle = rewriteCss('a{background:url(x.png)}', {
    baseUrl: BASE,
    handleFor: () => undefined,
  })
  assert.deepEqual(noHandle.segments, [`a{background:${NEUTRAL}}`])
  assert.deepEqual(rewriteCss('a{background:url(x.png)}').neutralized, noBase.neutralized)
})

test('an escaped name, spaces, and a bad url are neutralized in each case', () => {
  for (const css of ['u\\72l(//evil.test/x)', '\\75rl(x)', 'URL( "x" )', 'url(x y)', 'url(a"b)']) {
    const result = rewriteCss(`a{b:${css}}`)
    assert.equal(textOf(result), `a{b:${NEUTRAL}}`, css)
    assert.equal(result.neutralized.length, 1, css)
  }
})

test('an escaped name is not handed to the route, even with a resolver', () => {
  const result = rewriteCss('a{b:u\\72l(x.png) \\55RL(y.png)}', {
    baseUrl: BASE,
    handleFor: () => {
      throw new Error('asked')
    },
  })
  assert.equal(textOf(result), `a{b:${NEUTRAL} ${NEUTRAL}}`)
})

test('an escaped address is decoded before it is resolved', () => {
  const asked: string[] = []
  rewriteCss('a{b:url(\\78 .png) url("\\79.png")}', {
    baseUrl: BASE,
    handleFor: ({ address }) => {
      asked.push(address)
      return 'h'
    },
  })
  assert.deepEqual(asked, ['https://page.test/dir/x.png', 'https://page.test/dir/y.png'])
})

test('image functions are neutralized whole and the route is not asked', () => {
  const never: CssRewriteOptions = {
    baseUrl: BASE,
    handleFor: () => {
      throw new Error('asked')
    },
  }
  for (const name of [
    'image-set',
    '-webkit-image-set',
    'cross-fade',
    'src',
    'image',
    'IMAGE-SET',
  ]) {
    const result = rewriteCss(`a{b:${name}("a.png" 1x, url(b.png) 2x) 3px}`, never)
    assert.equal(textOf(result), `a{b:${NEUTRAL} 3px}`, name)
    assert.deepEqual(result.neutralized, [{ what: 'reference', name: name.toLowerCase() }])
  }
  const escaped = rewriteCss('a{b:image\\2d set(var(--a) 1x)}')
  assert.equal(textOf(escaped), `a{b:${NEUTRAL}}`)
})

test('var(), attr() and url(attr()) inside an image function or url() are neutralized', () => {
  assert.equal(textOf(rewriteCss('a{b:image-set(var(--a) 1x)}')), `a{b:${NEUTRAL}}`)
  // The tokenizer ends a bad url at the first `)`, as a browser does, so a `)` is left over and
  // the declaration stays invalid.
  for (const css of ['url(attr(x))', 'url(var(--x))', 'url(var(--x) "y")', 'url("a" var(--x))']) {
    const result = rewriteCss(`a{b:${css}}`, handleEverything)
    assert.ok(textOf(result).startsWith(`a{b:${NEUTRAL}`), css)
    assert.ok(!/attr|var/.test(textOf(result)) || css.includes('"y")'), css)
    assert.equal(result.neutralized.length, 1, css)
  }
})

test('attr() and var() outside a url() stay', () => {
  const css = 'a{content:attr(href);color:var(--c,red)}'
  assert.deepEqual(rewriteCss(css).segments, [css])
})

test('@import, @namespace and @charset are removed whole', () => {
  const result = rewriteCss(
    '@charset "utf-8";@import url(x.css); @import "y.css" layer(z);@namespace url(x);a{b:c}',
  )
  assert.equal(textOf(result), '/**//**/ /**//**/a{b:c}')
  assert.deepEqual(
    result.neutralized.map((part) => part.what),
    ['removed', 'import', 'import', 'removed'],
  )
})

test('an @import with a block, inside a media rule, or cut off at the end is removed', () => {
  assert.equal(textOf(rewriteCss('@import "x"{a{b:c}}d{e:f}')), '/**/d{e:f}')
  assert.equal(textOf(rewriteCss('@media print{@import "x";a{b:c}}')), '@media print{/**/a{b:c}}')
  assert.equal(textOf(rewriteCss('a{b:c}@import "x')), 'a{b:c}/**/')
  assert.equal(textOf(rewriteCss('@\\69mport "x";a{}')), '/**/a{}')
})

test('removing an at-rule never joins the tokens around it into a url(', () => {
  const css = 'a{b:url@import x;("evil.png")}c{d:src@charset(1)}'
  const output = textOf(rewriteCss(css, handleEverything))
  assert.ok(!/url\(|src\(/.test(output), output)
})

test('local() stays and the url of a font src entry is a font reference', () => {
  const asked: CssReference[] = []
  const result = rewriteCss('@font-face{src:local(Foo),url(f.woff2) format("woff2")}', {
    baseUrl: BASE,
    handleFor: (reference) => {
      asked.push(reference)
      return 'h2'
    },
  })
  assert.deepEqual(result.segments, [
    '@font-face{src:local(Foo),',
    { resource: 'h2', context: 'font' },
    ' format("woff2")}',
  ])
  assert.deepEqual(asked, [{ address: 'https://page.test/dir/f.woff2', context: 'font' }])
})

test('only the src of an @font-face is a font context, in any case and nesting', () => {
  const result = rewriteCss(
    '@media x{@FONT-FACE{font-family:a;SRC:url(f.woff2);background:url(i.png)}}b{src:url(s.png)}',
    handleEverything,
  )
  assert.deepEqual(
    result.segments.filter((segment) => typeof segment !== 'string'),
    [
      { resource: 'h:f.woff2', context: 'font' },
      { resource: 'h:i.png', context: 'image' },
      { resource: 'h:s.png', context: 'image' },
    ],
  )
})

test("'omit' removes one font src entry with its format() and the others stay", () => {
  const omit = (names: string[]): CssRewriteOptions => ({
    baseUrl: BASE,
    handleFor: ({ address }) => (names.some((name) => address.endsWith(name)) ? 'omit' : 'h'),
  })
  const css = '@font-face{src:url(a.woff2) format("woff2"), url(b.woff) format("woff"), url(c.ttf)}'
  assert.equal(textOf(rewriteCss(css, omit(['a.woff2']))), '@font-face{src: ■ format("woff"), ■}')
  assert.equal(textOf(rewriteCss(css, omit(['b.woff']))), '@font-face{src:■ format("woff2"),  ■}')
  assert.equal(
    textOf(rewriteCss(css, omit(['c.ttf']))),
    '@font-face{src:■ format("woff2"), ■ format("woff")}',
  )
  const all = rewriteCss(css, omit(['a.woff2', 'b.woff', 'c.ttf']))
  assert.equal(textOf(all), '@font-face{}')
  assert.deepEqual(all.neutralized, [])
  const middle = '@font-face{font-family:a;src:url(a.woff2);font-weight:3}'
  assert.equal(
    textOf(rewriteCss(middle, omit(['a.woff2']))),
    '@font-face{font-family:a;font-weight:3}',
  )
})

test("'omit' outside a font src entry neutralizes", () => {
  const result = rewriteCss('a{b:url(x.png)}', { baseUrl: BASE, handleFor: () => 'omit' })
  assert.equal(textOf(result), `a{b:${NEUTRAL}}`)
})

test('content strings and comments that look like references are left as written', () => {
  const css = 'a{content:"url(not-a-reference)"}/* url(x) */b{c:d}'
  const result = rewriteCss(css)
  assert.deepEqual(result.segments, [css])
  assert.deepEqual(result.neutralized, [])
})

test('every < is written as \\3c , in strings, comments, names and the HTML comment openers', () => {
  const css = '<!-- a{content:"</style><script>";b:\\<c} /* </style> */ -->'
  const text = textOf(rewriteCss(css))
  assert.ok(!text.includes('<'))
  assert.equal(text, '/**/ a{content:"\\3c /style>\\3c script>";b:\\3c c} /**/ -->')
})

test('a sheet over the limit is refused naming the limit, and so is one that grows over it', () => {
  const error = refusal(() => rewriteCss('a'.repeat(RECORD_LIMITS.textLength + 1)))
  assert.match(error.message, /1048576/)
  rewriteCss('a'.repeat(RECORD_LIMITS.textLength))
  const growing = '<'.repeat(RECORD_LIMITS.textLength / 2)
  assert.match(refusal(() => rewriteCss(growing)).message, /rewritten/)
})

test('@namespace is removed and content: attr(href) is not touched', () => {
  assert.equal(textOf(rewriteCss('@namespace url(x);')), '/**/')
  assert.equal(textOf(rewriteCss('a::after{content:attr(href)}')), 'a::after{content:attr(href)}')
})

test('NUL, a lone surrogate and text that ends inside a string do not throw and come out closed', () => {
  assert.equal(textOf(rewriteCss('a{b:"c\0d"}')), 'a{b:"c\ufffdd"}')
  assert.equal(textOf(rewriteCss('a{b:"\ud800"}')), 'a{b:"\ufffd"}')
  assert.equal(textOf(rewriteCss('a{b:"c')), 'a{b:"c"}')
  assert.equal(textOf(rewriteCss("a{b:'c\\")), "a{b:'c'}")
  assert.equal(textOf(rewriteCss('a{b:"c\\"')), 'a{b:"c\\""}')
  assert.equal(textOf(rewriteCss('a{b:c /* d')), 'a{b:c /* d*/}')
  assert.equal(textOf(rewriteCss('a{b:c /*/')), 'a{b:c /*/*/}')
  assert.equal(textOf(rewriteCss('a{b:(c [d')), 'a{b:(c [d])}')
  assert.equal(textOf(rewriteCss('a{b:c\\')), 'a{b:c}')
  assert.equal(textOf(rewriteCss('')), '')
})

test('an unterminated url( is neutralized, with its string or without', () => {
  assert.equal(textOf(rewriteCss('a{b:url(x.png', handleEverything)), `a{b:${NEUTRAL}}`)
  assert.equal(textOf(rewriteCss('a{b:url("x.png"', handleEverything)), `a{b:${NEUTRAL}}`)
  assert.equal(textOf(rewriteCss('a{b:url("x.png', handleEverything)), `a{b:${NEUTRAL}}`)
  assert.equal(textOf(rewriteCss('a{b:URL(', handleEverything)), `a{b:${NEUTRAL}}`)
})

test('legacy loaders are removed with their declaration', () => {
  const result = rewriteCss(
    'a{b:c;behavior:url(x.htc);d:e;-moz-binding:url(x.xml)}f{g:expression(alert(1));h:i;j:calc(expression(1)) k}',
  )
  assert.equal(textOf(result), 'a{b:c;d:e;}f{h:i;}')
  assert.deepEqual(
    result.neutralized.map((part) => part.name),
    ['behavior', '-moz-binding', 'expression()', 'expression()'],
  )
  assert.equal(textOf(rewriteCss('a:not(expression(1)){b:c}')), 'a:not(()){b:c}')
})

test('the same declaration is found after an escaped property name and in a custom property', () => {
  assert.equal(textOf(rewriteCss('a{\\62 ehavior:x;--u:url(y.png)}', handleEverything)), 'a{--u:■}')
})

test('an image or font reference inside a custom property is rewritten like any other', () => {
  const result = rewriteCss(':root{--bg:url(x.png)}', handleEverything)
  assert.deepEqual(result.segments, [':root{--bg:', { resource: 'h:x.png', context: 'image' }, '}'])
})

test('a reference with an address that cannot be resolved is neutralized', () => {
  const never: CssRewriteOptions = {
    baseUrl: BASE,
    handleFor: () => {
      throw new Error('asked')
    },
  }
  assert.equal(textOf(rewriteCss('a{b:url()}', never)), `a{b:${NEUTRAL}}`)
  assert.equal(textOf(rewriteCss('a{b:url("")}', never)), `a{b:${NEUTRAL}}`)
  assert.equal(
    textOf(rewriteCss('a{b:url(http://[bad)}', { baseUrl: BASE, handleFor: () => 'h' })),
    `a{b:${NEUTRAL}}`,
  )
})

test('a route that answers with something that is not a handle gets the neutral address', () => {
  for (const answer of ['', 5, null, {}]) {
    const result = rewriteCss('a{b:url(x.png)}', {
      baseUrl: BASE,
      handleFor: (() => answer) as unknown as NonNullable<CssRewriteOptions['handleFor']>,
    })
    assert.equal(textOf(result), `a{b:${NEUTRAL}}`)
  }
})

test('rewriting the output again changes nothing', () => {
  const css =
    '@import "x";a{background:url(x.png),image-set("a" 1x);content:"<";b:c\\<d}/* < */@font-face{src:local(a),url(f)}u\\72l(x){}<!-- b{c:"d'
  const first = rewriteCss(css)
  const second = rewriteCss(first.segments.join(''))
  assert.deepEqual(second.segments, first.segments)
  assert.deepEqual(second.neutralized, [])
})

test('options of the wrong type are refused', () => {
  refusal(() => rewriteCss(5 as unknown as string))
  refusal(() => rewriteCss('a{}', null as unknown as CssRewriteOptions))
  refusal(() => rewriteCss('a{}', { baseUrl: 'relative/path' }))
  refusal(() => rewriteCss('a{}', { baseUrl: 5 as unknown as string }))
  refusal(() =>
    rewriteCss('a{}', { handleFor: 'x' as unknown as NonNullable<CssRewriteOptions['handleFor']> }),
  )
})

test('a throwing handleFor, getter or Proxy in the options surfaces and does not hang', () => {
  assert.throws(
    () =>
      rewriteCss('a{b:url(x)}', {
        baseUrl: BASE,
        handleFor: () => {
          throw new RangeError('route failed')
        },
      }),
    RangeError,
  )
  const hostile = new Proxy({}, { get: () => 'not a function' })
  refusal(() => rewriteCss('a{}', hostile))
})

test('a handle the rewriter wrote is a segment the caller may not change under it', () => {
  const result = rewriteCss('a{b:url(x)}', { baseUrl: BASE, handleFor: () => 'h' })
  const segment = result.segments[1]
  assert.ok(typeof segment === 'object')
  assert.deepEqual(Object.keys(segment).sort(), ['context', 'resource'])
})

test('deeply nested and very long inputs are handled without recursion', () => {
  const depth = 200_000
  assert.equal(rewriteCss(`a{b:${'('.repeat(depth)}`).segments.join('').length, 4 + 2 * depth + 1)
  assert.equal(
    rewriteCss(`${'a{'.repeat(depth)}${'}'.repeat(depth)}`).segments.join('').length,
    3 * depth,
  )
  const manyUrls = 'a{b:url(x)}'.repeat(80_000)
  const result = rewriteCss(manyUrls, handleEverything)
  assert.equal(result.segments.length, 160_001)
  const unterminated = rewriteCss(`a{b:${'image-set('.repeat(50_000)}`)
  assert.equal(unterminated.neutralized.length, 1)
})

test('the neutral address itself is left alone in every spelling and is not listed', () => {
  const result = rewriteCss(
    `a{b:${NEUTRAL} url(data:image/png;base64,iVBORw0KGgo=)}`,
    handleEverything,
  )
  assert.equal(textOf(result), `a{b:${NEUTRAL} ${NEUTRAL}}`)
  assert.deepEqual(result.neutralized, [] as NeutralizedPart[])
})

test('segments: a handle counts as a url() of its context and text around it is rewritten', () => {
  const handle = { resource: 'h1', context: 'font' as const }
  const result = rewriteSegments(['@font-face{src:', handle, ' format("woff2"),url(x)}'])
  assert.deepEqual(result.segments, ['@font-face{src:', handle, ` format("woff2"),${NEUTRAL}}`])
  assert.notEqual(result.segments[1], handle)
  assert.deepEqual(rewriteSegments([]).segments, [])
  const image = { resource: 'h2', context: 'image' as const }
  assert.deepEqual(rewriteSegments(['a{b:', image, '}', '<']).segments, [
    'a{b:',
    image,
    '}\\3c /**/',
  ])
})

test('segments: a handle inside a string, a comment, a name or a url() is refused', () => {
  const handle = { resource: 'h', context: 'image' as const }
  refusal(() => rewriteSegments(['a{content:"', handle, '"}']))
  refusal(() => rewriteSegments(['/*', handle, '*/']))
  refusal(() => rewriteSegments(['a', handle, 'b{}']))
  refusal(() => rewriteSegments(['@', handle]))
  refusal(() => rewriteSegments(['a{b:a\\31 ', handle, '}']))
  rewriteSegments(['a ', handle, 'b{}'])
  refusal(() => rewriteSegments(['a{b:url(', handle, ')}']))
})

test('segments: a handle in a removed rule or image function is dropped with it', () => {
  const handle = { resource: 'h', context: 'image' as const }
  assert.deepEqual(rewriteSegments(['a{b:image-set(', handle, ' 1x)}']).segments, [
    `a{b:${NEUTRAL}}`,
  ])
  assert.deepEqual(rewriteSegments(['@import ', handle, ';a{}']).segments, ['/**/a{}'])
})

test('segments: shapes no record has are refused', () => {
  refusal(() => rewriteSegments('a' as unknown as string[]))
  refusal(() => rewriteSegments([5 as unknown as string]))
  refusal(() => rewriteSegments([null as unknown as string]))
  refusal(() => rewriteSegments([{ resource: 'h' } as unknown as string]))
  refusal(() => rewriteSegments([{ resource: 'h', context: 'other' } as unknown as string]))
  refusal(() => rewriteSegments([{ resource: 5, context: 'image' } as unknown as string]))
  refusal(() => rewriteSegments(['a'.repeat(RECORD_LIMITS.textLength), 'b']))
  refusal(() => rewriteSegments(new Array(RECORD_LIMITS.nodes + 1).fill('')))
})

test('a removed expression() cannot join a comment opener with a string that holds the closer', () => {
  const css =
    '/expression(1)*x{content:"*/@import url(//evil.test/x.css);a{background:url(//evil.test/y)}"}'
  const output = textOf(rewriteCss(css, handleEverything))
  assert.ok(!output.includes('/*x'), output)
  assert.equal(textOf(rewriteCss(output)), output)
  const inBlock = textOf(rewriteCss('a{/expression()*b:c;content:"*/background:url(//evil/y)"}'))
  assert.ok(!inBlock.includes('/*b'), inBlock)
})

test('a removed expression() leaves an invalid declaration invalid, and the output is stable', () => {
  const first = textOf(rewriteCss('a{expression(1)behavior:url(x.htc)}'))
  assert.equal(textOf(rewriteCss(first)), first)
  assert.ok(!first.includes('behavior') || first.includes('()'), first)
})

test('a < does not turn a range query into a name join, and the HTML comment openers are tamed', () => {
  assert.equal(
    textOf(rewriteCss('@media (width < 600px){a{b:c}}')),
    '@media (width \\3c /**/ 600px){a{b:c}}',
  )
  assert.equal(textOf(rewriteCss('<!-- p{color:red} -->')), '/**/ p{color:red} -->')
  const result = rewriteCss('a{b:<url(x)}', handleEverything)
  assert.deepEqual(result.segments, ['a{b:\\3c /**/', { resource: 'h:x', context: 'image' }, '}'])
  assert.deepEqual(rewriteSegments(result.segments).segments, result.segments)
})

test('what rewriteCss writes, rewriteSegments accepts and leaves as it is', () => {
  for (const css of [
    '<!--url(x)',
    'a{b:<url(x)<url(y)}',
    'a{b:url(x)url(y)-->}',
    '@font-face{src:url(a),url(b)}',
  ]) {
    const { segments } = rewriteCss(css, handleEverything)
    assert.deepEqual(rewriteSegments(segments).segments, segments, css)
  }
})

test('a sheet dense with references that grows past the limit when neutralized is refused', () => {
  assert.match(refusal(() => rewriteCss('a{b:url(x)}'.repeat(30_000))).message, /rewritten/)
})

test('omitting the last font src entry keeps the semicolon, so what is on both sides cannot join', () => {
  const omitB: CssRewriteOptions = {
    baseUrl: BASE,
    handleFor: ({ address }) => (address.endsWith('/b') ? 'omit' : 'h'),
  }
  for (const css of [
    '@font-face{src:url,url(b);("//evil.test/x")}',
    '@font-face{src:u,url(b);rl(//evil.test/x)}',
    '@font-face{src:/,url(b);*x}b{content:"*/}a{background:url(//evil.test/y)}"}',
  ]) {
    const output = textOf(rewriteCss(css, omitB))
    assert.ok(output.includes(';'), css)
    assert.ok(!output.includes('/*x') && !/^[^"]*url\(\/\//.test(output), output)
  }
  const css =
    '@font-face{font-family:F;src:url(f.woff2) format("woff2"),url(b) format("woff");font-display:swap}'
  assert.equal(
    textOf(rewriteCss(css, omitB)),
    '@font-face{font-family:F;src:■ format("woff2");font-display:swap}',
  )
})

test('an at-rule keyword away from the start of a statement goes alone and its semicolon stays', () => {
  assert.equal(
    textOf(rewriteCss('a{color:red @import x;background:blue}')),
    'a{color:red /**/ x;background:blue}',
  )
  assert.equal(textOf(rewriteCss('a @import x; b{color:red}')), 'a /**/ x; b{color:red}')
  assert.equal(textOf(rewriteCss('a<!--{b:c}')), 'a\\3c !--/**/{b:c}')
})

test('a handle after an escape that ends a name is refused, and after an escaped backslash it is not', () => {
  const handle = { resource: 'h', context: 'image' as const }
  refusal(() => rewriteSegments(['a{b:a\\!', handle, '}']))
  refusal(() => rewriteSegments(['a{b:a\\ ', handle, '}']))
  rewriteSegments(['a{b:\\\\75 ', handle, '}'])
})

test('an escaped space in an unquoted url address is kept in it', () => {
  const asked: string[] = []
  rewriteCss('a{b:url(x\\ y)}', {
    baseUrl: BASE,
    handleFor: ({ address }) => {
      asked.push(address)
      return 'h'
    },
  })
  assert.deepEqual(asked, ['https://page.test/dir/x%20y'])
})

test('the names of removed parts are short and bounded by the input', () => {
  const result = rewriteCss('@import;'.repeat(1000))
  assert.ok(result.neutralized.every((part) => part.name === '@import'))
})

test('segments: a handle whose context does not fit its position is neutralized (D80)', () => {
  const font = { resource: 'f', context: 'font' as const }
  const image = { resource: 'i', context: 'image' as const }
  const cases: [string, CssSegment[], string][] = [
    ['a font in a background', ['a{background:', font, '}'], 'font handle in image position'],
    ['an image in a font src', ['@font-face{src:', image, '}'], 'image handle in font position'],
    [
      'a font outside the src of a font face',
      ['@font-face{unicode-range:', font, '}'],
      'font handle in image position',
    ],
    ['a font at the top level', [font, '{}'], 'font handle in image position'],
  ]
  for (const [name, segments, detail] of cases) {
    const result = rewriteSegments(segments)
    assert.ok(
      result.segments.every((segment) => typeof segment === 'string'),
      name,
    )
    assert.deepEqual(result.neutralized, [{ what: 'misplaced', name: detail }], name)
    assert.ok(result.segments.join('').includes(NEUTRAL), name)
  }
  assert.deepEqual(rewriteSegments(['a{background:', image, '}']).neutralized, [])
  assert.deepEqual(rewriteSegments(['@font-face{src:', font, '}']).neutralized, [])
})

test('a declaration list removes a legacy loader at its top level, as a rule block does', () => {
  const options = { isDeclarationList: true }
  const written = (css: string) => textOf(rewriteCss(css, options))
  assert.equal(written('behavior:url(x.htc);color:red'), 'color:red')
  assert.equal(written('color:red;-moz-binding:url(y.xml);margin:0'), 'color:red;margin:0')
  assert.equal(written('a{behavior:url(x.htc)}'), 'a{}')
  assert.deepEqual(rewriteSegments(['behavior:url(x)'], options).neutralized, [
    { what: 'removed', name: 'behavior' },
  ])
})

test('without the declaration list option, top-level text is a rule and a name there is left', () => {
  assert.equal(textOf(rewriteCss('behavior:url(x.htc)')), `behavior:${NEUTRAL}`)
})
