// The walker's shadow roots, in Chrome. Open roots are read in every mode. Closed roots are read
// only in the page's own world (`new-document`), through the wrapper of `attachShadow` that the
// install script made, or through a hook that the host passes to the walk.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import type { WalkResult } from '@packmein/browser'
import { compare } from '../src/compare.ts'
import { type ChromeSession, evaluateInChrome } from '../src/in-chrome.ts'
import { readSavedText } from '../src/reference.ts'
import { startFixtureServer } from '../src/server.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import {
  bytesOf,
  hookWalkExpression,
  injectedExpression,
  installScript,
  opsOf,
  outline,
  type RunResult,
  randomHookName,
  runExpression,
} from './snapshot-helpers.ts'
import { checkSavedFixture, useWalkSessions, walkerFor } from './snapshot-sessions.ts'
import { openLimitedSession } from './step-limit.ts'
import { assertScoresLikeSavedFixture, readLiveMeasures } from './text-scores.ts'

const SLOW_BROWSER_TEST = { ...BROWSER_TEST, timeout: 300_000 }
const WORLD = 'packmein-walker'
const HOOK = randomHookName()
const PLAIN =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>plain</title></head><body><p>plain</p></body></html>'
/** Makes a closed root on `#outer` and an open root on `#open` when the page loads. */
const BUILT = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>built</title></head><body>
<div id="outer"><p>Closed at load.</p></div><div id="open"><p>Open at load.</p></div>
<script>
  const closed = document.getElementById('outer').attachShadow({ mode: 'closed' })
  closed.append(...document.getElementById('outer').childNodes)
  const open = document.getElementById('open').attachShadow({ mode: 'open' })
  open.append(...document.getElementById('open').childNodes)
</script></body></html>`

const sessions = useWalkSessions({ 'plain.html': PLAIN, 'built.html': BUILT }, HOOK, WORLD)
const { walked, assertNodeLimitIsTight } = walkerFor(HOOK)

/** `document.body.innerHTML = html` and then the `attach` calls, as one setup script. */
const body = (html: string, attach = ''): string =>
  `document.body.innerHTML = ${JSON.stringify(html)}; ${attach}`

/** The text nodes of the walk, without the title of the page that the session opened. */
const textsOf = (result: WalkResult): string[] =>
  opsOf(result).flatMap((op) => (op.op === 'text' && op.text !== 'plain' ? [op.text] : []))

test(
  'a closed root made after the install is read, and written open with its text',
  SLOW_BROWSER_TEST,
  async () => {
    const result = (await sessions.pageWorld.evaluate(`(() => {
    document.body.innerHTML = '<div id="h"></div>'
    document.getElementById('h').attachShadow({ mode: 'closed' }).innerHTML = '<p>Secret closed text.</p>'
    return ${runExpression(HOOK)}
  })()`)) as RunResult
    const file = bytesOf(result).toString('utf8')
    assert.match(
      file,
      /<div id="h"><template shadowrootmode="open"><p>Secret closed text\.<\/p><\/template><\/div>/,
    )
    assert.deepEqual(result.report.losses, [])
    assert.equal(result.report.status, 'complete')
    assert.equal(result.report.shadowRoots, 'tracked')
    assert.equal(result.report.getters, 'early')
  },
)

test(
  "ids count in document order with a root before its host's light children",
  BROWSER_TEST,
  async () => {
    const result = await walked(
      sessions.pageWorld,
      body(
        '<div id="a"><span>light</span></div><div id="b"></div><x-card></x-card>',
        `document.getElementById('a').attachShadow({ mode: 'open' }).innerHTML = '<p>inside</p>'
       document.getElementById('b').attachShadow({ mode: 'closed' }).innerHTML = '<p>closed</p>'
       document.querySelector('x-card').attachShadow({ mode: 'closed' })`,
      ),
    )
    assert.deepEqual(outline(result), [
      'body#6<1',
      'div#7<6',
      'shadow#8@7:open',
      'p#9<8',
      '"inside"<9',
      'span#11<7',
      '"light"<11',
      'div#13<6',
      'shadow#14@13:closed',
      'p#15<14',
      '"closed"<15',
      'x-card#17<6',
      'shadow#18@17:closed',
    ])
    assert.deepEqual(result.losses, [])
  },
)

test(
  'three nested roots, closed inside open inside closed, are all written in order',
  BROWSER_TEST,
  async () => {
    const result = await walked(
      sessions.pageWorld,
      body(
        '<div id="a"></div>',
        `const one = document.getElementById('a').attachShadow({ mode: 'closed' })
       one.innerHTML = '<p>one</p><section id="s"></section>'
       const two = one.getElementById('s').attachShadow({ mode: 'open' })
       two.innerHTML = '<p>two</p><article id="t"></article>'
       two.getElementById('t').attachShadow({ mode: 'closed' }).innerHTML = '<p>three</p>'`,
      ),
    )
    assert.deepEqual(textsOf(result), ['one', 'two', 'three'])
    assert.deepEqual(
      opsOf(result).flatMap((op) => (op.op === 'shadow' ? [`${op.id}@${op.host}:${op.mode}`] : [])),
      ['8@7:closed', '12@11:open', '16@15:closed'],
    )
  },
)

test(
  'a named slot and the default slot leave their content as light children of the host',
  BROWSER_TEST,
  async () => {
    const result = await walked(
      sessions.pageWorld,
      body(
        '<x-card><h2 slot="title">Title</h2><p>Body</p></x-card>',
        `document.querySelector('x-card').attachShadow({ mode: 'closed' }).innerHTML =
         '<header><slot name="title"></slot></header><slot></slot>'`,
      ),
    )
    assert.deepEqual(outline(result).slice(1), [
      'x-card#7<6',
      'shadow#8@7:closed',
      'header#9<8',
      'slot#10<9',
      'slot#11<8',
      'h2#12<7',
      '"Title"<12',
      'p#14<7',
      '"Body"<14',
    ])
  },
)

test(
  'manual slot assignment is read as written: the light children stay with the host',
  BROWSER_TEST,
  async () => {
    const result = await walked(
      sessions.pageWorld,
      body(
        '<div id="h"><p id="p">Assigned by script</p></div>',
        `const root = document.getElementById('h').attachShadow({ mode: 'closed', slotAssignment: 'manual' })
       root.innerHTML = '<slot></slot>'
       root.querySelector('slot').assign(document.getElementById('p'))`,
      ),
    )
    assert.deepEqual(outline(result).slice(2), [
      'shadow#8@7:closed',
      'slot#9<8',
      'p#10<7',
      '"Assigned by script"<10',
    ])
  },
)

test('a root with no children and a root with a text node are read', BROWSER_TEST, async () => {
  const result = await walked(
    sessions.pageWorld,
    body(
      '<div id="a"><b>kept</b></div><div id="b"></div>',
      `document.getElementById('a').attachShadow({ mode: 'closed' })
       document.getElementById('b').attachShadow({ mode: 'open' }).append('only text')`,
    ),
  )
  assert.deepEqual(outline(result).slice(1), [
    'div#7<6',
    'shadow#8@7:closed',
    'b#9<7',
    '"kept"<9',
    'div#11<6',
    'shadow#12@11:open',
    '"only text"<12',
  ])
})

test(
  'a page that wraps attachShadow again still has both closed roots read, but the report says open-only',
  BROWSER_TEST,
  async () => {
    const own = await openLimitedSession({
      url: sessions.pages.url('plain.html'),
      localOrigins: sessions.pages.server.origins,
      earlyScripts: [{ source: installScript('new-document', HOOK) }],
    })
    try {
      const result = (await own.evaluate(`(() => {
      document.body.innerHTML = '<div id="a"></div><div id="b"></div>'
      document.getElementById('a').attachShadow({ mode: 'closed' }).innerHTML = '<p>before</p>'
      const original = Element.prototype.attachShadow
      Element.prototype.attachShadow = function (init) { return original.call(this, init) }
      document.getElementById('b').attachShadow({ mode: 'closed' }).innerHTML = '<p>after</p>'
      return ${hookWalkExpression(HOOK)}
    })()`)) as WalkResult
      // The page's function calls ours, so both roots are kept; the report cannot know that, and is careful.
      assert.deepEqual(textsOf(result), ['before', 'after'])
      assert.equal(result.shadowRoots, 'open-only')
      assert.deepEqual(result.losses, [])
    } finally {
      await own.close()
    }
  },
)

test(
  'replaced getters and built-ins do not change which roots are read',
  BROWSER_TEST,
  async () => {
    // Its own session: the page replaces built-ins and never puts them back.
    const own = await openLimitedSession({
      url: sessions.pages.url('plain.html'),
      localOrigins: sessions.pages.server.origins,
      earlyScripts: [{ source: installScript('new-document', HOOK) }],
    })
    try {
      const result = await walked(
        own,
        `${body(
          '<div id="a"></div><div id="b"></div>',
          `document.getElementById('a').attachShadow({ mode: 'open' }).innerHTML = '<p>open</p>'
       document.getElementById('b').attachShadow({ mode: 'closed' }).innerHTML = '<p>closed</p>'`,
        )}
    Object.defineProperty(Element.prototype, 'shadowRoot', { get() { return null }, configurable: true })
    WeakMap.prototype.get = () => undefined
    WeakMap.prototype.set = () => { throw new Error('page set') }
    Reflect.apply = () => { throw new Error('page apply') }
    Object.defineProperty(Object.prototype, 'get', { get() { throw new Error('page get') }, configurable: true })
    Object.defineProperty(Object.prototype, 'closedShadowRoot', { get() { throw new Error('page hook') }, configurable: true })`,
      )
      assert.deepEqual(textsOf(result), ['open', 'closed'])
      assert.equal(result.shadowRoots, 'tracked')
    } finally {
      await own.close()
    }
  },
)

test('the hook object does not carry the lookup of closed roots', BROWSER_TEST, async () => {
  const answer = await sessions.pageWorld.evaluate(
    `(() => { const hook = window[${JSON.stringify(HOOK)}]; return [typeof hook.walk, hook.closedRoots === undefined, Object.isFrozen(hook)] })()`,
  )
  assert.deepEqual(answer, ['function', true, true])
})

test(
  "a host hook that adds a child to a host is read before the host's light children",
  BROWSER_TEST,
  async () => {
    const result = await walked(
      sessions.isolated,
      body('<div id="a"></div>'),
      hookWalkExpression(
        HOOK,
        "{ closedShadowRoot: (host) => { if (host.id === 'a') host.append(document.createElement('u')); return null } }",
      ),
    )
    assert.ok(outline(result).some((line) => line.startsWith('u#')))
  },
)

test(
  'the wrapper keeps the name, the length, the descriptor and the native look of attachShadow',
  BROWSER_TEST,
  async () => {
    const seen = (await sessions.pageWorld.evaluate(`(() => {
    const method = Element.prototype.attachShadow
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'attachShadow')
    return {
      name: method.name,
      length: method.length,
      text: Function.prototype.toString.call(method),
      own: Object.getOwnPropertyNames(method),
      flags: [descriptor.writable, descriptor.enumerable, descriptor.configurable],
      refuses: (() => { try { method.call(document.createElement('input'), { mode: 'open' }) } catch (error) { return error.name } })(),
      noArgument: (() => { try { method.call(document.createElement('div')) } catch (error) { return error.name } })(),
    }
  })()`)) as Record<string, unknown>
    assert.equal(seen.name, 'attachShadow')
    assert.equal(seen.length, 1)
    // V8 prints a Proxy of a function without its name.
    assert.equal(seen.text, 'function () { [native code] }')
    assert.deepEqual(seen.own, ['length', 'name'])
    assert.deepEqual(seen.flags, [true, true, true])
    assert.equal(seen.refuses, 'NotSupportedError')
    assert.equal(seen.noArgument, 'TypeError')
  },
)

test('the tracker leaves the tree of the page as it was', SLOW_BROWSER_TEST, async () => {
  const read = `(() => ({
    html: document.documentElement.outerHTML,
    count: document.querySelectorAll('*').length,
    open: document.getElementById('open').shadowRoot.innerHTML,
    outerRoot: document.getElementById('outer').shadowRoot,
  }))()`
  const [tracked, plain] = await Promise.all(
    ['new-document', undefined].map(async (mode) => {
      const [answer] = await evaluateInChrome([read], {
        url: sessions.pages.url('built.html'),
        localOrigins: sessions.pages.server.origins,
        ...(mode === undefined
          ? {}
          : { earlyScripts: [{ source: installScript('new-document', randomHookName()) }] }),
      })
      return answer
    }),
  )
  assert.deepEqual(tracked, plain)
})

test(
  'a closed root made before a late install is not seen, and the report says open-only',
  SLOW_BROWSER_TEST,
  async () => {
    const [result] = (await evaluateInChrome([runExpression(randomHookName())], {
      url: sessions.pages.url('built.html'),
      localOrigins: sessions.pages.server.origins,
    })) as [RunResult]
    const file = bytesOf(result).toString('utf8')
    assert.match(file, /Open at load\./)
    assert.doesNotMatch(file, /Closed at load\./)
    assert.equal(result.report.shadowRoots, 'open-only')
    assert.equal(result.report.getters, 'late-unflagged')
    assert.deepEqual(
      result.report.losses.map((loss) => loss.code),
      ['getters-unverified', 'element-dropped-by-policy'],
    )
    assert.equal(result.report.status, 'complete')
  },
)

test('in an isolated world open roots are read and closed ones are not', BROWSER_TEST, async () => {
  const result = await walked(
    sessions.isolated,
    body(
      '<div id="a"></div><div id="b"></div>',
      `document.getElementById('a').attachShadow({ mode: 'open' }).innerHTML = '<p>open</p>'
       document.getElementById('b').attachShadow({ mode: 'closed' }).innerHTML = '<p>closed</p>'`,
    ),
  )
  assert.deepEqual(textsOf(result), ['open'])
  assert.equal(result.shadowRoots, 'open-only')
  assert.equal(result.getters, 'isolated')
})

test(
  'a host that gives a closedShadowRoot hook reads closed roots and the report says tracked',
  BROWSER_TEST,
  async () => {
    const result = await walked(
      sessions.isolated,
      `${body('<div id="a"></div><div id="b"><i>light</i></div>')}
     const rootA = document.getElementById('a').attachShadow({ mode: 'closed' })
     rootA.innerHTML = '<p>from the hook</p>'`,
      hookWalkExpression(HOOK, "{ closedShadowRoot: (host) => (host.id === 'a' ? rootA : null) }"),
    )
    assert.deepEqual(textsOf(result), ['from the hook', 'light'])
    assert.equal(result.shadowRoots, 'tracked')
    assert.deepEqual(result.losses, [])
    assert.deepEqual(
      opsOf(result).flatMap((op) => (op.op === 'shadow' ? [op.mode] : [])),
      ['closed'],
    )
  },
)

test(
  'a hook that throws, or answers with something that is no root of the host, is a loss',
  BROWSER_TEST,
  async () => {
    const answers: Record<string, string> = {
      throws: "(() => { throw new Error('no') })()",
      'an element': "document.createElement('div')",
      "another host's root": 'other',
      'a forged root': '{ host: host, nodeType: 11, firstChild: null }',
      'a proxy of a root': 'new Proxy(other, {})',
      'a string': "'root'",
      'a number': '42',
    }
    for (const [name, answer] of Object.entries(answers)) {
      const result = await walked(
        sessions.isolated,
        `${body('<div id="a"><b>kept</b></div>')}
       const other = document.createElement('div').attachShadow({ mode: 'closed' })`,
        hookWalkExpression(
          HOOK,
          `{ closedShadowRoot: (host) => (host.id === 'a' ? ${answer} : null) }`,
        ),
      )
      assert.deepEqual(
        result.losses.map((loss) => loss.code),
        ['shadow-root-dropped'],
        name,
      )
      assert.match(result.losses[0]?.detail ?? '', /div \(1\)/, name)
      assert.ok(textsOf(result).includes('kept'), name)
    }
  },
)

test(
  'a hook that answers null or undefined means no root, with no loss',
  BROWSER_TEST,
  async () => {
    for (const answer of ['null', 'undefined']) {
      const result = await walked(
        sessions.isolated,
        body('<div id="a"></div>'),
        hookWalkExpression(HOOK, `{ closedShadowRoot: () => ${answer} }`),
      )
      assert.deepEqual(result.losses, [], answer)
      assert.equal(
        opsOf(result).some((op) => op.op === 'shadow'),
        false,
      )
      assert.equal(result.shadowRoots, 'tracked')
    }
  },
)

test(
  'a function on Object.prototype is never taken for the hook of the host',
  BROWSER_TEST,
  async () => {
    try {
      const result = await walked(
        sessions.isolated,
        `${body('<div id="a"></div>')}
     Object.prototype.closedShadowRoot = () => { throw new Error('planted') }`,
      )
      assert.deepEqual(result.losses, [])
      assert.equal(result.shadowRoots, 'open-only')
    } finally {
      await sessions.isolated.evaluate('delete Object.prototype.closedShadowRoot')
    }
  },
)

test(
  'a page cannot run its code, or fake tracked, through the check that the wrapper is intact',
  BROWSER_TEST,
  async () => {
    const own = await openLimitedSession({
      url: sessions.pages.url('plain.html'),
      localOrigins: sessions.pages.server.origins,
      earlyScripts: [{ source: installScript('new-document', HOOK) }],
    })
    try {
      const answer = (await own.evaluate(`(() => {
      const wrapper = Element.prototype.attachShadow
      let ran = false
      Object.defineProperty(Element.prototype, 'attachShadow', { get() { return wrapper }, configurable: true })
      Object.defineProperty(Object.prototype, 'value', { get() { ran = true; return wrapper }, configurable: true })
      const result = ${hookWalkExpression(HOOK)}
      return { ran, shadowRoots: result.shadowRoots }
    })()`)) as { ran: boolean; shadowRoots: string }
      assert.deepEqual(answer, { ran: false, shadowRoots: 'open-only' })
    } finally {
      await own.close()
    }
  },
)

test(
  'a closedShadowRoot that a page put on Object.prototype is not the hook of a late snapshot',
  BROWSER_TEST,
  async () => {
    const own = await openLimitedSession({
      url: sessions.pages.url('plain.html'),
      localOrigins: sessions.pages.server.origins,
    })
    try {
      const answer = (await own.evaluate(`(async () => {
      window.planted = false
      Object.prototype.closedShadowRoot = () => { window.planted = true; return null }
      const result = await (${injectedExpression(randomHookName())}).run('{}')
      delete Object.prototype.closedShadowRoot
      return { planted: window.planted, shadowRoots: result.report.shadowRoots }
    })()`)) as { planted: boolean; shadowRoots: string }
      assert.deepEqual(answer, { planted: false, shadowRoots: 'open-only' })
    } finally {
      await own.close()
    }
  },
)

test(
  'every root counts toward limits.nodes, and one over the limit is refused',
  BROWSER_TEST,
  async () => {
    const setup = body(
      '<div id="a"></div><div id="b"></div>',
      `document.getElementById('a').attachShadow({ mode: 'closed' }).innerHTML = '<p>x</p>'
     document.getElementById('b').attachShadow({ mode: 'open' })`,
    )
    // html, head, meta, title, title text, body, 2 divs, 2 roots, p and its text.
    await assertNodeLimitIsTight(sessions.pageWorld, setup, (result) => opsOf(result).length)
  },
)

test('a late walk with an open root is not flagged as replaced', BROWSER_TEST, async () => {
  const result = await walked(
    sessions.late,
    body(
      '<div id="a"><i>light</i></div>',
      `document.getElementById('a').attachShadow({ mode: 'open' }).innerHTML = '<p>inside</p>'`,
    ),
    `(${injectedExpression(randomHookName())}).walk('{}')`,
  )
  assert.equal(result.getters, 'late-unflagged')
  assert.deepEqual(
    result.losses.map((loss) => loss.code),
    ['getters-unverified'],
  )
  assert.deepEqual(textsOf(result).slice(-2), ['inside', 'light'])
  assert.equal(result.shadowRoots, 'open-only')
})

/** A page whose `firstChild` getter is a JavaScript function, as a library that wraps it would leave it. */
const WRAP_FIRST_CHILD = `(() => {
  const native = Object.getOwnPropertyDescriptor(Node.prototype, 'firstChild').get
  Object.defineProperty(Node.prototype, 'firstChild', { get() { return native.call(this) }, configurable: true })
})()`

/** Runs `use` in a session of its own, with `earlyScripts` first: the page keeps what a test breaks. */
async function inOwnSession<Answer>(
  earlyScripts: { source: string }[],
  use: (session: ChromeSession) => Promise<Answer>,
): Promise<Answer> {
  const own = await openLimitedSession({
    url: sessions.pages.url('plain.html'),
    localOrigins: sessions.pages.server.origins,
    earlyScripts,
  })
  try {
    return await use(own)
  } finally {
    await own.close()
  }
}

/** Closed root on `#a`, a host with two light children, made by script in the page's own world. */
const CLOSED_ROOT_WITH_LIGHT_CHILDREN = body(
  '<div id="a"><i>one</i><u>two</u></div>',
  `document.getElementById('a').attachShadow({ mode: 'closed' }).innerHTML = '<p>closed text</p>'`,
)

test(
  'a host hook that answers null for a root that the tracker knows falls back to the tracker',
  BROWSER_TEST,
  async () => {
    const result = await walked(
      sessions.pageWorld,
      CLOSED_ROOT_WITH_LIGHT_CHILDREN,
      hookWalkExpression(HOOK, '{ closedShadowRoot: () => null }'),
    )
    assert.equal(opsOf(result).filter((op) => op.op === 'shadow').length, 1)
    assert.deepEqual(textsOf(result).slice(-3), ['closed text', 'one', 'two'])
    assert.equal(result.losses.length, 0)
    assert.equal(result.shadowRoots, 'tracked')
  },
)

test('a host hook that answers undefined falls back to the tracker too', BROWSER_TEST, async () => {
  const result = await walked(
    sessions.pageWorld,
    CLOSED_ROOT_WITH_LIGHT_CHILDREN,
    hookWalkExpression(HOOK, '{ closedShadowRoot: () => undefined }'),
  )
  assert.equal(opsOf(result).filter((op) => op.op === 'shadow').length, 1)
  assert.ok(textsOf(result).includes('closed text'))
})

test(
  'a replaced attachShadow makes the report open-only even when the host passes a hook',
  BROWSER_TEST,
  async () => {
    const result = await inOwnSession([{ source: installScript('new-document', HOOK) }], (own) =>
      walked(
        own,
        `${CLOSED_ROOT_WITH_LIGHT_CHILDREN}
         const original = Element.prototype.attachShadow
         Element.prototype.attachShadow = function (init) { return original.call(this, init) }`,
        hookWalkExpression(HOOK, '{ closedShadowRoot: () => null }'),
      ),
    )
    assert.equal(result.shadowRoots, 'open-only')
    assert.ok(textsOf(result).includes('closed text'))
  },
)

test(
  'a root that the host gives is read once, although the tracker knows it too',
  BROWSER_TEST,
  async () => {
    // Two roots cannot share a host, so "the host's root wins over a different one" cannot be built:
    // this shows that the tracker adds no second root. That the host is asked first is shown by the
    // forged-answer test below: asking the tracker first would read the real root.
    const result = await walked(
      sessions.pageWorld,
      `${body('<div id="a"><i>one</i><u>two</u></div>')}
       const mine = document.getElementById('a').attachShadow({ mode: 'closed' })
       mine.innerHTML = '<p>closed text</p>'`,
      hookWalkExpression(HOOK, "{ closedShadowRoot: (host) => (host.id === 'a' ? mine : null) }"),
    )
    assert.equal(opsOf(result).filter((op) => op.op === 'shadow').length, 1)
    assert.deepEqual(textsOf(result).slice(-3), ['closed text', 'one', 'two'])
    assert.equal(result.losses.length, 0)
  },
)

test(
  'a host hook with no answer and an empty tracker means no root, with no loss',
  BROWSER_TEST,
  async () => {
    const result = await walked(
      sessions.pageWorld,
      body('<div id="a"><i>one</i></div>'),
      hookWalkExpression(HOOK, '{ closedShadowRoot: () => null }'),
    )
    assert.equal(
      opsOf(result).some((op) => op.op === 'shadow'),
      false,
    )
    assert.deepEqual(result.losses, [])
    assert.equal(result.shadowRoots, 'tracked')
  },
)

test(
  'a forged answer is refused and does not fall back to the real root of the tracker',
  BROWSER_TEST,
  async () => {
    const run = (await sessions.pageWorld.evaluate(`(async () => {
      ${CLOSED_ROOT_WITH_LIGHT_CHILDREN}
      return ${runExpression(HOOK, '{}', '{ closedShadowRoot: (host) => ({ host, nodeType: 11, firstChild: null }) }')}
    })()`)) as RunResult
    assert.deepEqual(
      run.report.losses.map((loss) => loss.code),
      ['shadow-root-dropped'],
    )
    assert.equal(run.report.status, 'partial')
    assert.doesNotMatch(bytesOf(run).toString('utf8'), /closed text/)
  },
)

test('a throwing host hook does not fall back to the tracker either', BROWSER_TEST, async () => {
  const result = await walked(
    sessions.pageWorld,
    CLOSED_ROOT_WITH_LIGHT_CHILDREN,
    hookWalkExpression(HOOK, "{ closedShadowRoot: () => { throw new Error('no') } }"),
  )
  assert.deepEqual(
    result.losses.map((loss) => loss.code),
    ['shadow-root-dropped'],
  )
  assert.equal(textsOf(result).includes('closed text'), false)
})

test(
  'an early install that finds a suspect getter reports getters-replaced and open-only',
  BROWSER_TEST,
  async () => {
    const result = await inOwnSession(
      [{ source: WRAP_FIRST_CHILD }, { source: installScript('new-document', HOOK) }],
      (own) => walked(own, CLOSED_ROOT_WITH_LIGHT_CHILDREN, hookWalkExpression(HOOK)),
    )
    assert.deepEqual(
      result.losses.map((loss) => loss.code),
      ['getters-replaced'],
    )
    assert.equal(result.shadowRoots, 'open-only')
    assert.ok(textsOf(result).includes('closed text'))
  },
)

/** `shadowRoots` of a late capture of a page where `setup` ran first, with the host's hook or without. */
async function lateShadowRoots(setup: string, withHook: boolean): Promise<string | undefined> {
  const hooks = withHook ? '{ closedShadowRoot: () => null }' : 'undefined'
  return inOwnSession([], async (own) => {
    const run = (await own.evaluate(
      `(async () => { ${setup}; return ${runExpression(randomHookName(), '{}', hooks)} })()`,
    )) as RunResult
    return run.report.shadowRoots
  })
}

test('a late install with no suspects and no hook reports open-only', BROWSER_TEST, async () => {
  assert.equal(await lateShadowRoots('', false), 'open-only')
})

test('a late install with no suspects and a host hook reports tracked', BROWSER_TEST, async () => {
  assert.equal(await lateShadowRoots('', true), 'tracked')
})

test(
  'a late install with a suspect getter and a host hook reports open-only',
  BROWSER_TEST,
  async () => {
    assert.equal(await lateShadowRoots(WRAP_FIRST_CHILD, true), 'open-only')
  },
)

test(
  'a late install that only the frame comparison flags leaves shadowRoots as the hook says',
  BROWSER_TEST,
  async () => {
    // A Proxy around the native getter looks native, so only the read through a fresh frame differs.
    const proxied = `(() => {
      const native = Object.getOwnPropertyDescriptor(Node.prototype, 'nextSibling').get
      const fake = new Proxy(native, { apply(target, self, args) { const next = Reflect.apply(target, self, args); return self && self.id === 'victim' ? null : next } })
      Object.defineProperty(Node.prototype, 'nextSibling', { get: fake, configurable: true })
      document.body.innerHTML = '<div id="victim"></div><p>after</p>'
    })()`
    const reportOf = await inOwnSession([], async (own) => {
      const run = (await own.evaluate(
        `(async () => { ${proxied}; return ${runExpression(randomHookName(), '{}', '{ closedShadowRoot: () => null }')} })()`,
      )) as RunResult
      return run.report
    })
    assert.equal(reportOf.getters, 'late-flagged')
    assert.equal(reportOf.shadowRoots, 'tracked')
  },
)

/** The fixtures, saved by the bundle: the file scores like the hand-written one in every engine. */
const FIXTURE_CASES = [
  { fixture: 'shadow-plain', mode: 'new-document' },
  { fixture: 'shadow-plain', mode: 'isolated-world' },
  { fixture: 'shadow-closed', mode: 'new-document' },
] as const

let folder = ''
before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'pm-shadow-'))
}, BROWSER_TEST)
after(() => rm(folder, { recursive: true, force: true }), BROWSER_TEST)

for (const { fixture, mode } of FIXTURE_CASES) {
  test(
    `the ${fixture} fixture, saved in ${mode} mode, scores like the hand-written file`,
    SLOW_BROWSER_TEST,
    async () => {
      const result = await checkSavedFixture(fixture, mode, WORLD, folder)
      assert.equal(result.report.status, 'complete')
      assert.equal(result.report.shadowRoots, mode === 'new-document' ? 'tracked' : 'open-only')
    },
  )
}

test(
  'a file that lost the children of its shadow roots fails the text score',
  SLOW_BROWSER_TEST,
  async () => {
    const server = await startFixtureServer()
    try {
      const url = `${server.origins[0]}/shadow-plain/page.html`
      const hook = randomHookName()
      const [result] = (await evaluateInChrome([runExpression(hook)], {
        url,
        localOrigins: server.origins,
        earlyScripts: [{ source: installScript('new-document', hook) }],
      })) as [RunResult]
      const emptied = bytesOf(result)
        .toString('utf8')
        .replace(/(<template shadowrootmode="open">)[\s\S]*?(<\/template>)/g, '$1$2')
      const path = join(folder, 'emptied.html')
      await writeFile(path, emptied)
      await assert.rejects(
        assertScoresLikeSavedFixture(
          'shadow-plain',
          path,
          await readLiveMeasures(url, server.origins),
        ),
      )
    } finally {
      await server.close()
    }
  },
)

test(
  'a closed root made before a late install costs the text score',
  SLOW_BROWSER_TEST,
  async () => {
    const server = await startFixtureServer()
    try {
      const url = `${server.origins[0]}/shadow-closed/page.html`
      const [result] = (await evaluateInChrome([runExpression(randomHookName())], {
        url,
        localOrigins: server.origins,
      })) as [RunResult]
      const path = join(folder, 'late-closed.html')
      await writeFile(path, bytesOf(result))
      const live = await readLiveMeasures(url, server.origins)
      const scores = compare(live.text, await readSavedText(path))
      assert.ok(scores.kept < 1, `kept is ${scores.kept}`)
      assert.equal(result.report.shadowRoots, 'open-only')
    } finally {
      await server.close()
    }
  },
)
