import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { parseTree } from '@packmein/browser'
import { encodeUtf8, type TreeDocument, type TreeElement, type VerifyResult } from '@packmein/core'
import { type ChromeSession, chromeVerify, evaluateInChrome } from '../src/in-chrome.ts'
import { BROWSER_TEST, leavesNothingBehind, serving } from './offline-helpers.ts'
import { FILE_SESSION_LIMIT_MS, openLimitedSession } from './step-limit.ts'
import { el, fiveDocuments, pageOf, type Written, writePages } from './verify-pages.ts'

let session: ChromeSession
before(async () => {
  session = await openLimitedSession({ timeLimitMs: FILE_SESSION_LIMIT_MS })
}, BROWSER_TEST)
after(() => session?.close(), BROWSER_TEST)

const verify = (html: string | Uint8Array, intended: TreeDocument) =>
  chromeVerify(session)(typeof html === 'string' ? encodeUtf8(html) : html, intended)

function failureOf(result: VerifyResult) {
  assert.equal(result.ok, false, 'the verifier released bytes it should refuse')
  return result.ok ? assert.fail('unreachable') : result
}

/** What Chrome's `DOMParser` reads from `html`, to use as an intended tree that lists it as written. */
async function readTree(html: string, depthLimit = 8): Promise<TreeDocument> {
  return (await session.evaluate(
    `(${parseTree})(${JSON.stringify(html)}, ${depthLimit})`,
  )) as TreeDocument
}

const text = fiveDocuments()['text page'] as Written

for (const [name, written] of Object.entries(fiveDocuments())) {
  test(`serializer output is read as intended: ${name}`, BROWSER_TEST, async () => {
    assert.deepEqual(await verify(written.bytes, written.tree), { ok: true })
  })
}

const BYTE_CHANGES: [string, (html: string) => string][] = [
  ['one extra attribute', (html) => html.replace('<body>', '<body title="x">')],
  ['one extra comment', (html) => html.replace('<body>', '<body><!--x-->')],
  [
    'a second charset declaration',
    (html) => html.replace('</head>', '<meta charset="iso-2022-jp"></head>'),
  ],
  ['stray text before head', (html) => html.replace('<head>', 'stray<head>')],
]

for (const [name, change] of BYTE_CHANGES) {
  test(`a mismatch with ${name}`, BROWSER_TEST, async () => {
    const result = failureOf(await verify(change(text.html), text.tree))
    assert.equal(result.reason, 'mismatch', result.detail)
    assert.match(result.path, /^(#document|html\[0](\/[a-z0-9#]+\[\d+])*)$/)
  })
}

const SHADOW = fiveDocuments()['shadow root'] as Written

for (const mode of ['closed', 'CLOSED', 'bogus']) {
  test(`shadowrootmode=${mode} is a closed shadow root`, BROWSER_TEST, async () => {
    const html = SHADOW.html.replace('shadowrootmode="open"', `shadowrootmode="${mode}"`)
    const result = failureOf(await verify(html, SHADOW.tree))
    assert.equal(result.reason, 'closed-shadow-root')
    assert.match(result.path, /template\[0]$/)
  })
}

test('a missing doctype is quirks mode, a mismatch of the document', BROWSER_TEST, async () => {
  const result = failureOf(await verify(text.html.replace('<!doctype html>', ''), text.tree))
  assert.deepEqual([result.reason, result.path], ['mismatch', '#document'])
})

test('a p that Chrome closes early is a mismatch', BROWSER_TEST, async () => {
  const nested = writePages([pageOf([el('p', el('div', 'x'))])])
  const result = failureOf(await verify(nested.bytes, nested.tree))
  assert.equal(result.reason, 'mismatch')
  assert.equal(result.path, 'html[0]/body[1]/p[0]/div[0]')
})

const SELECT = '<select><div><img src=x onerror=1></div></select>'

test(
  'a handler Chrome keeps is a violation when the intended tree lists it',
  BROWSER_TEST,
  async () => {
    const html = text.html.replace('<body>', `<body>${SELECT}`)
    const asWritten = await readTree(html)
    assert.equal(failureOf(await verify(html, asWritten)).reason, 'violation')
    const withoutDiv = structuredClone(asWritten)
    const select = (withoutDiv.root.children[1] as TreeElement).children[0] as TreeElement
    select.children = []
    // The scan of the parsed tree runs before the comparison, so a handler is named before a difference.
    assert.equal(failureOf(await verify(html, withoutDiv)).reason, 'violation')
  },
)

/** The frame at `body[1]/iframe[index]` of a document's tree. */
function frameIn(document: TreeDocument, index: number): TreeElement {
  return (document.root.children[1] as TreeElement).children[index] as TreeElement
}

// The intended tree keeps each `srcdoc` string as an attribute too, so a change inside a frame
// shows first in that attribute. These tests change the nested tree only, to reach the path.
test('a difference inside a srcdoc has a path through srcdoc', BROWSER_TEST, async () => {
  const frames = fiveDocuments()['nested frames'] as Written
  const intended = structuredClone(frames.tree)
  const inner = frameIn(intended, 0).srcdoc as TreeDocument
  ;((inner.root.children[1] as TreeElement).children[1] as TreeElement).attributes.push([
    'id',
    'added',
  ])
  const result = failureOf(await verify(frames.bytes, intended))
  assert.equal(result.reason, 'mismatch')
  assert.equal(result.path, 'html[0]/body[1]/iframe[0]/srcdoc/html[0]/body[1]/p[1]')
})

test('a difference inside template content has a path through content', BROWSER_TEST, async () => {
  const intended = structuredClone(SHADOW.tree)
  const host = (intended.root.children[1] as TreeElement).children[0] as TreeElement
  const template = host.children[0] as TreeElement
  template.content = ['changed']
  const result = failureOf(await verify(SHADOW.bytes, intended))
  assert.equal(result.path, 'html[0]/body[1]/div[0]/template[0]/content/#text[0]')
})

/** A document with `levels` iframes inside one another, each document held as the `srcdoc` of the next. */
function nestedDocuments(levels: number): string {
  const document = (inner: string) =>
    `<!doctype html><html><head><meta charset="utf-8"></head><body>${inner}</body></html>`
  let html = document('')
  for (let level = 0; level < levels; level += 1) {
    const escaped = html.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    html = document(`<iframe sandbox="" srcdoc="${escaped}"></iframe>`)
  }
  return html
}

test('srcdoc nested 9 deep with a limit of 8 is a depth failure', BROWSER_TEST, async () => {
  const html = nestedDocuments(9)
  const intended = await readTree(html, 9)
  let frame = intended.root.children[1] as TreeElement
  for (let level = 0; level < 8; level += 1) {
    frame = ((frame.children[0] as TreeElement).srcdoc as TreeDocument).root
      .children[1] as TreeElement
  }
  const innermost = frame.children[0] as TreeElement
  delete innermost.srcdoc
  assert.equal(failureOf(await verify(html, intended)).reason, 'depth')
})

for (const [name, bytes] of [
  ['a UTF-16 byte order mark', [0xff, 0xfe, 0x3c, 0x00]],
  ['an overlong encoding', [0xc0, 0x80]],
] as const) {
  test(`${name} is an encoding failure`, BROWSER_TEST, async () => {
    assert.equal(failureOf(await verify(Uint8Array.from(bytes), text.tree)).reason, 'encoding')
  })
}

test('a UTF-8 byte order mark is never a pass', BROWSER_TEST, async () => {
  const result = failureOf(
    await verify(Uint8Array.from([0xef, 0xbb, 0xbf, ...text.bytes]), text.tree),
  )
  assert.equal(result.reason, 'mismatch')
})

test(
  'ISO-2022-JP escape bytes in an attribute are read as UTF-8 and compared',
  BROWSER_TEST,
  async () => {
    const escapes = '\u001b$B$3$s$K$A$O\u001b(B'
    const written = writePages([
      pageOf([{ name: 'p', attributes: { title: escapes }, children: ['x'] }]),
    ])
    assert.deepEqual(await verify(written.bytes, written.tree), { ok: true })
    const redeclared = written.html.replace(
      '<meta charset="utf-8">',
      '<meta charset="iso-2022-jp">',
    )
    assert.equal(failureOf(await verify(redeclared, written.tree)).reason, 'mismatch')
  },
)

test(
  'parseTree.toString() runs as one expression in Chrome, and fails loudly in Node',
  BROWSER_TEST,
  async () => {
    const [tree] = await evaluateInChrome([`(${parseTree})('<p>a</p>', 8)`])
    assert.equal((tree as TreeDocument).root.name, 'html')
    assert.throws(() => parseTree('<p>a</p>'), ReferenceError)
  },
)

test('fifty verdicts in one session are independent and use one page', BROWSER_TEST, async () => {
  const origin = await session.evaluate('performance.timeOrigin')
  const verdicts = await Promise.all(
    Array.from({ length: 50 }, (_, index) =>
      verify(
        index % 2 === 0 ? text.html : text.html.replace('<body>', '<body title="x">'),
        text.tree,
      ),
    ),
  )
  assert.deepEqual(
    verdicts.map(({ ok }) => ok),
    Array.from({ length: 50 }, (_, index) => index % 2 === 0),
  )
  assert.equal(await session.evaluate('performance.timeOrigin'), origin)
})

test('parsing a hostile page runs nothing and asks for nothing', BROWSER_TEST, async () => {
  await leavesNothingBehind(async (tempRoot) => {
    const hostile = `<img src="http://remote.invalid/a.png" onerror="globalThis.ran = 1"><script>globalThis.ran = 1</script><iframe srcdoc="<script>globalThis.ran = 2</script>"></iframe><link rel=stylesheet href="http://remote.invalid/s.css">`
    const own = await openLimitedSession({ tempRoot })
    await own.evaluate(`(${parseTree})(${JSON.stringify(hostile)}, 8)`)
    await new Promise((done) => setTimeout(done, 500))
    assert.equal(await own.evaluate('globalThis.ran'), undefined)
    await own.close()
  })
})

test(
  'a page that enforces Trusted Types makes the parse throw, never pass',
  BROWSER_TEST,
  async () => {
    const head = `<meta http-equiv="content-security-policy" content="require-trusted-types-for 'script'">`
    await serving({ body: '<p>x</p>', head }, async (server, url) => {
      const own = await openLimitedSession({ url, localOrigins: server.origins })
      try {
        await assert.rejects(chromeVerify(own)(text.bytes, text.tree), /Trusted|TrustedHTML/)
      } finally {
        await own.close()
      }
    })
  },
)

test(
  'an expression that throws rejects with the page message and leaves nothing',
  BROWSER_TEST,
  async () => {
    await leavesNothingBehind(async (tempRoot) => {
      await assert.rejects(
        evaluateInChrome(['1', 'throw new Error("boom from the page")'], { tempRoot }),
        /boom from the page/,
      )
    })
  },
)

test(
  'an expression that never ends fails at the time limit and leaves nothing',
  BROWSER_TEST,
  async () => {
    await leavesNothingBehind(async (tempRoot) => {
      await assert.rejects(
        evaluateInChrome(['while (true) {}'], { tempRoot, timeLimitMs: 4000 }),
        /did not finish/,
      )
    })
  },
)

test('a page that asks for another host fails the open call', BROWSER_TEST, async () => {
  await serving({ body: '<img src="http://remote.invalid/a.png">' }, async (server, url) => {
    await leavesNothingBehind(async (tempRoot) => {
      await assert.rejects(
        openLimitedSession({ url, localOrigins: server.origins, tempRoot }),
        /asked for more than the local origins: remote.invalid:80/,
      )
    })
  })
})

test(
  'a page that patches DOMParser fools the main world and not the isolated world',
  BROWSER_TEST,
  async () => {
    const script = `<script>
    const real = DOMParser.prototype.parseFromString
    DOMParser.prototype.parseFromString = function () {
      return real.call(this, '<!doctype html><html><head></head><body></body></html>', 'text/html')
    }
  </script>`
    await serving({ body: script }, async (server, url) => {
      const own = await openLimitedSession({ url, localOrigins: server.origins })
      try {
        const expression = `(${parseTree})(${JSON.stringify(text.html)}, 8)`
        const fooled = (await own.evaluate(expression)) as TreeDocument
        assert.deepEqual((fooled.root.children[1] as TreeElement).children, [])
        const changed = text.html.replace('<body>', '<body title="x">')
        assert.equal(
          failureOf(await chromeVerify(own)(encodeUtf8(changed), text.tree)).reason,
          'mismatch',
        )
        assert.deepEqual(await chromeVerify(own)(text.bytes, text.tree), { ok: true })
      } finally {
        await own.close()
      }
    })
  },
)

test('a tree nested near the parser limit is returned and verified', BROWSER_TEST, async () => {
  let deep = el('p', 'bottom')
  for (let level = 0; level < 400; level += 1) deep = el('div', deep)
  const written = writePages([pageOf([deep])])
  assert.deepEqual(await verify(written.bytes, written.tree), { ok: true })
})

test(
  'a page that navigates ends the isolated world, and later verdicts are refused',
  BROWSER_TEST,
  async () => {
    await serving({ body: '<p>x</p>' }, async (server, url) => {
      const own = await openLimitedSession({ url, localOrigins: server.origins })
      try {
        await own.evaluate('setTimeout(() => location.reload(), 10)')
        await new Promise((done) => setTimeout(done, 1500))
        await assert.rejects(chromeVerify(own)(text.bytes, text.tree), /navigated/)
      } finally {
        await own.close().catch(() => {})
      }
    })
  },
)

const CLOBBERING_NAMES = ['attributes', 'childNodes', 'nodeType', 'localName', 'namespaceURI', 'id']

test(
  'controls named like properties of their form do not change what is read',
  BROWSER_TEST,
  async () => {
    const controls = CLOBBERING_NAMES.map((name) => ({ name: 'input', attributes: { name } }))
    const written = writePages([
      pageOf([{ name: 'form', attributes: { 'data-k': 'v' }, children: controls }]),
    ])
    assert.deepEqual(await verify(written.bytes, written.tree), { ok: true })
    // A handler that the serializer did not mean to write is still seen: it is not hidden by the controls.
    const planted = written.html.replace('<form ', '<form onclick="1" ')
    assert.equal(failureOf(await verify(planted, written.tree)).reason, 'violation')
  },
)
