import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matchTrees, type TreeDocument, type TreeElement, type TreeNode } from '../src/index.ts'
import { POLICY } from '../src/rules.ts'

type Attributes = [string, string][]

function el(name: string, attributes: Attributes = [], ...children: TreeNode[]): TreeElement {
  return { namespace: 'html', name, attributes, children }
}

function documentOf(root: TreeElement, overrides: Partial<TreeDocument> = {}): TreeDocument {
  return { doctypeName: 'html', compatMode: 'standards', extra: [], root, ...overrides }
}

/** A document with a head like the serializer's and `body` children. */
function page(...bodyChildren: TreeNode[]): TreeDocument {
  const head = el('head', [], el('meta', [['charset', 'utf-8']]))
  return documentOf(el('html', [], head, el('body', [], ...bodyChildren)))
}

function failureOf(intended: TreeDocument, parsed: TreeDocument) {
  const result = matchTrees(intended, parsed)
  assert.equal(result.ok, false)
  return result.ok ? assert.fail('expected a failure') : result
}

/** The parsed tree holds `node` in its body, the intended tree holds nothing there. */
function violationOf(node: TreeNode, intended: TreeDocument = page()) {
  const result = failureOf(intended, page(node))
  assert.equal(result.reason, 'violation', result.detail)
  return result
}

test('equal trees match', () => {
  const tree = page(el('p', [['id', 'a']], 'one', { comment: 'c' }), 'two')
  assert.deepEqual(matchTrees(tree, structuredClone(tree)), { ok: true })
})

test('the scaffold meta elements pass the scan', () => {
  const metas = [
    el('meta', [
      ['http-equiv', 'content-security-policy'],
      ['content', POLICY],
    ]),
    el('meta', [
      ['http-equiv', 'x-dns-prefetch-control'],
      ['content', 'off'],
    ]),
  ]
  const tree = documentOf(el('html', [], el('head', [], ...metas), el('body')))
  assert.deepEqual(matchTrees(tree, structuredClone(tree)), { ok: true })
})

const DIFFERENCES: [string, TreeDocument, string][] = [
  ['an extra attribute', page(el('p')), 'html[0]/body[1]/p[0]'],
  ['text where the intended has none', page(el('p', [], 'x')), 'html[0]/body[1]/p[0]'],
]

for (const [name, parsed, path] of DIFFERENCES) {
  test(`${name} is a mismatch at ${path}`, () => {
    const intended = page(el('p', [['title', 't']]))
    const result = failureOf(intended, parsed)
    assert.equal(result.reason, 'mismatch')
    assert.equal(result.path, path)
  })
}

test('a different text names the text node', () => {
  const result = failureOf(
    page(el('div', [], 'a', el('b'), 'c')),
    page(el('div', [], 'a', el('b'), 'd')),
  )
  assert.equal(result.path, 'html[0]/body[1]/div[0]/#text[2]')
})

test('an extra node is read where nothing was intended', () => {
  const result = failureOf(page(el('div')), page(el('div'), 'stray'))
  assert.equal(result.path, 'html[0]/body[1]/#missing[1]')
})

test('a node the parser did not read is named by its intended step', () => {
  const result = failureOf(page(el('p'), el('div')), page(el('p')))
  assert.equal(result.path, 'html[0]/body[1]/div[1]')
})

test('a comment differs', () => {
  const result = failureOf(page({ comment: 'a' }), page({ comment: 'b' }))
  assert.equal(result.path, 'html[0]/body[1]/#comment[0]')
  assert.equal(failureOf(page('a'), page({ comment: 'a' })).path, 'html[0]/body[1]/#text[0]')
})

test('a renamed element is a mismatch', () => {
  const closedEarly = failureOf(page(el('p', [], el('div'))), page(el('p'), el('div')))
  assert.equal(closedEarly.path, 'html[0]/body[1]/p[0]/div[0]')
})

test('document fields have the path #document', () => {
  const root = page().root
  assert.equal(failureOf(page(), documentOf(root, { compatMode: 'quirks' })).path, '#document')
  assert.equal(failureOf(page(), documentOf(root, { doctypeName: null })).path, '#document')
  assert.equal(failureOf(page(), documentOf(root, { extra: [{ comment: 'x' }] })).path, '#document')
  const quirks = documentOf(root, { compatMode: 'quirks' })
  assert.equal(failureOf(quirks, quirks).path, '#document')
})

function template(mode: string | undefined, ...content: TreeNode[]): TreeElement {
  const attributes: Attributes = mode === undefined ? [] : [['shadowrootmode', mode]]
  return { ...el('template', attributes), content }
}

test('template content is compared and its path has a content step', () => {
  const result = failureOf(page(template('open', 'a')), page(template('open', 'b')))
  assert.equal(result.reason, 'mismatch')
  assert.equal(result.path, 'html[0]/body[1]/template[0]/content/#text[0]')
  const oneSided = failureOf(
    page(template('open')),
    page(el('template', [['shadowrootmode', 'open']])),
  )
  assert.equal(oneSided.path, 'html[0]/body[1]/template[0]')
})

for (const mode of ['closed', 'CLOSED', 'unknown', '']) {
  test(`shadowrootmode=${JSON.stringify(mode)} is a closed shadow root`, () => {
    const result = failureOf(page(template('closed')), page(template(mode)))
    assert.equal(result.reason, 'closed-shadow-root')
    assert.equal(result.path, 'html[0]/body[1]/template[0]')
  })
}

test('a closed shadow root inside a frame is found with a srcdoc step', () => {
  const frame = {
    ...el('iframe', [
      ['sandbox', ''],
      ['srcdoc', 'x'],
    ]),
    srcdoc: page(template('closed')),
  }
  const result = failureOf(page(frame), page(frame))
  assert.equal(result.reason, 'closed-shadow-root')
  assert.equal(result.path, 'html[0]/body[1]/iframe[0]/srcdoc/html[0]/body[1]/template[0]')
})

function frameOf(inner: TreeDocument | undefined, extra: Attributes = []): TreeElement {
  const frame = el('iframe', [['sandbox', ''], ['srcdoc', 'x'], ...extra])
  return inner ? { ...frame, srcdoc: inner } : frame
}

test('a difference inside a frame has a path through srcdoc', () => {
  const result = failureOf(page(frameOf(page(el('p')))), page(frameOf(page(el('p', [['x', '1']])))))
  assert.equal(result.reason, 'mismatch')
  assert.match(result.path, /^html\[0]\/body\[1]\/iframe\[0]\/srcdoc\/html\[0]\/body\[1]\/p\[0]$/)
  const quirks = documentOf(page().root, { compatMode: 'quirks' })
  assert.equal(
    failureOf(page(frameOf(page())), page(frameOf(quirks))).path,
    'html[0]/body[1]/iframe[0]/srcdoc/#document',
  )
})

test('a frame the parse stopped at is a depth failure, and a lost one a mismatch', () => {
  const cut = failureOf(page(frameOf(page())), page(frameOf(undefined)))
  assert.equal(cut.reason, 'depth')
  const lost = el('iframe', [['sandbox', '']])
  assert.equal(failureOf(page(frameOf(page())), page(lost)).reason, 'mismatch')
})

test('a closed shadow root comes before a mismatch elsewhere', () => {
  const result = failureOf(page(el('p'), template('closed')), page(el('div'), template('closed')))
  assert.equal(result.reason, 'closed-shadow-root')
})

test('a violation comes before a mismatch elsewhere', () => {
  const result = failureOf(page(el('p'), el('b')), page(el('div'), el('b', [['onclick', 'x']])))
  assert.equal(result.reason, 'violation')
  assert.equal(result.path, 'html[0]/body[1]/b[1]')
})

test('a closed shadow root is named before a violation that stands earlier', () => {
  const parsed = page(el('b', [['onclick', 'x']]), template('closed'))
  assert.equal(failureOf(page(), parsed).reason, 'closed-shadow-root')
})

const SAFE_IMAGE = 'data:image/png;base64,pm0123abcd00000001'
const VIOLATIONS: [string, TreeElement][] = [
  ['onerror', el('img', [['onerror', 'x']])],
  ['ONERROR in capitals', el('img', [['ONERROR', 'x']])],
  ['a script element', el('script')],
  ['a noscript element', el('noscript')],
  ['img src to a remote host', el('img', [['src', 'https://x.example/a.png']])],
  ['img src with an empty value', el('img', [['src', '']])],
  ['img src data: of an HTML type', el('img', [['src', 'data:text/html;base64,AAAA']])],
  ['img src data: of an SVG type', el('img', [['src', 'data:image/svg+xml;base64,AAAA']])],
  ['a video type on img src', el('img', [['src', 'data:video/mp4;base64,AAAA']])],
  ['an image type on video src', el('video', [['src', SAFE_IMAGE]])],
  ['img src data: without base64', el('img', [['src', 'data:image/png,AAAA']])],
  ['img src data: with a bad character', el('img', [['src', 'data:image/png;base64,AA"AA']])],
  ['img src data: with a trailing newline', el('img', [['src', `${SAFE_IMAGE}\n`]])],
  ['img src data: in capitals', el('img', [['src', 'DATA:image/png;base64,AAAA']])],
  [
    'iframe src data:',
    el('iframe', [
      ['sandbox', ''],
      ['src', 'data:text/html;base64,AAAA'],
    ]),
  ],
  ['img srcset', el('img', [['srcset', SAFE_IMAGE]])],
  ['picture source srcset', el('source', [['srcset', 'a.png 1x']])],
  ['imagesrcset', el('div', [['imagesrcset', 'a.png']])],
  ['input formaction', el('input', [['formaction', 'https://x.example/']])],
  ['form action', el('form', [['action', 'x']])],
  ['a ping', el('a', [['ping', 'https://x.example/']])],
  ['body background', el('div', [['background', 'a.png']])],
  ['data on a div', el('div', [['data', SAFE_IMAGE]])],
  ['attributionsrc', el('a', [['attributionsrc', '']])],
  ['lowsrc', el('img', [['lowsrc', 'a.png']])],
  ['an iframe without sandbox', el('iframe')],
  ['an iframe with sandbox allowing scripts', el('iframe', [['sandbox', 'allow-scripts']])],
  ['an iframe with other attributes and no sandbox', el('iframe', [['title', 'x']])],
  ['an object element', el('object')],
  ['an embed element', el('embed')],
  ['an applet element', el('applet')],
  ['a frame element', el('frame')],
  ['a frameset element', el('frameset')],
  ['href with a javascript: address', el('a', [['href', 'javascript:alert(1)']])],
  ['href with a tab inside the scheme', el('a', [['href', 'java\tscript:alert(1)']])],
  ['href with a data: address', el('a', [['href', 'data:text/html;base64,AAAA']])],
  ['a relative href', el('a', [['href', 'next.html']])],
  ['href on a div', el('div', [['href', 'https://x.example/']])],
  ['xlink:href to a remote host', el('use', [['xlink:href', 'https://x.example/a.svg#b']])],
  ['a link element', el('link', [['rel', 'stylesheet']])],
  ['a base element', el('base', [['href', '#']])],
  [
    'srcset that starts with a fragment',
    el('img', [['srcset', '#a 1x, https://x.example/p.png 2x']]),
  ],
  [
    'imagesrcset that starts with a fragment',
    el('img', [['imagesrcset', '#a, https://x.example/p.png']]),
  ],
  [
    'ping that starts with a fragment',
    el('a', [
      ['href', '#a'],
      ['ping', '#a https://x.example/p'],
    ]),
  ],
  ['a fragment on img src', el('img', [['src', '#a']])],
  [
    'a fragment on iframe src',
    el('iframe', [
      ['sandbox', ''],
      ['src', '#a'],
    ]),
  ],
  ['meta http-equiv without content', el('meta', [['http-equiv', 'refresh']])],
  ['a fragment with a space and a list', el('img', [['src', '#a https://x.example/p.png']])],
  ['an animate element', el('animate')],
  ['an animateMotion element', el('animateMotion')],
  ['a set element', el('set')],
  ['an svg element', { ...el('svg'), namespace: 'svg' }],
  ['a math element', { ...el('math'), namespace: 'math' }],
  [
    'meta x-dns-prefetch-control on',
    el('meta', [
      ['http-equiv', 'x-dns-prefetch-control'],
      ['content', 'on'],
    ]),
  ],
  [
    'meta content-security-policy that allows everything',
    el('meta', [
      ['http-equiv', 'content-security-policy'],
      ['content', 'default-src *'],
    ]),
  ],
  [
    'meta refresh',
    el('meta', [
      ['http-equiv', 'refresh'],
      ['content', '0;url=x'],
    ]),
  ],
  [
    'meta refresh in capitals',
    el('meta', [
      ['http-equiv', 'REFRESH'],
      ['content', '0;url=x'],
    ]),
  ],
  [
    'shadowrootdelegatesfocus',
    {
      ...template('open'),
      attributes: [
        ['shadowrootmode', 'open'],
        ['shadowrootdelegatesfocus', ''],
      ],
    },
  ],
  ['shadowrootmode OPEN in capitals', template('OPEN')],
  ['shadowrootmode on a div', el('div', [['shadowrootmode', 'open']])],
]

for (const [name, node] of VIOLATIONS) {
  test(`violation: ${name}`, () => {
    const result = violationOf(node)
    assert.equal(result.path, `html[0]/body[1]/${node.name}[0]`)
  })
}

const PASSES: [string, TreeElement][] = [
  ['a token address on img src', el('img', [['src', SAFE_IMAGE]])],
  ['a token address on video poster', el('video', [['poster', 'data:image/webp;base64,abc123']])],
  ['a token address on source src', el('source', [['src', 'data:audio/ogg;base64,abc123==']])],
  ['a fragment href', el('a', [['href', '#top']])],
  ['a usemap fragment', el('img', [['usemap', '#map']])],
  ['a frame fragment href', el('a', [['href', 'about:srcdoc#top']])],
  ['an https href on a', el('a', [['href', 'https://x.example/']])],
  ['a mailto href on area', el('area', [['href', 'mailto:a@x.example']])],
  ['an open declarative shadow root', template('open', el('p'))],
  ['a sandboxed frame', frameOf(page())],
]

for (const [name, node] of PASSES) {
  test(`no violation: ${name}`, () => {
    const tree = page(node)
    assert.deepEqual(matchTrees(tree, structuredClone(tree)), { ok: true })
  })
}

test('a violation in the intended tree stops a release even when the trees are equal', () => {
  const tree = page(el('img', [['onerror', 'x']]))
  assert.equal(failureOf(tree, structuredClone(tree)).reason, 'violation')
})

test('a violation inside a template or a frame carries the whole path', () => {
  const inTemplate = failureOf(page(), page(template('open', el('b', [['onclick', '1']]))))
  assert.equal(inTemplate.path, 'html[0]/body[1]/template[0]/content/b[0]')
  const inFrame = failureOf(page(), page(frameOf(page(el('script')))))
  assert.equal(inFrame.path, 'html[0]/body[1]/iframe[0]/srcdoc/html[0]/body[1]/script[0]')
})

test('a tree nested deeper than the serializer allows is refused, not recursed into', () => {
  let node: TreeElement = el('i')
  for (let level = 0; level < 5000; level += 1) node = el('b', [], node)
  const result = failureOf(page(node), page(node))
  assert.match(result.detail, /nesting deeper than/)
})

test('a parsed tree of the wrong shape never matches', () => {
  const intended = page(el('p'))
  const wrong = [
    { ...intended, root: { ...intended.root, children: 'abc' } },
    { ...intended, root: { ...intended.root, attributes: null } },
  ] as unknown as TreeDocument[]
  for (const parsed of wrong) {
    try {
      assert.equal(matchTrees(intended, parsed).ok, false)
    } catch (error) {
      assert.ok(error instanceof TypeError)
    }
  }
})
