// The walker's frames, in Chrome: a frame whose document the page can read is part of the copy, any
// other is asked of the host's `captureFrame` hook, and without an answer it is written empty with
// `frame-unreadable`. The walk tests use the install script's hook in the page's world, one session
// for the file, and the end-to-end tests run the whole capture with hooks that live in the page.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import type { WalkResult } from '@packmein/browser'
import type { FrameRecord, FrameRequest, NodeOp } from '@packmein/core'
import { compare } from '../src/compare.ts'
import { type ChromeSession, evaluateInChrome } from '../src/in-chrome.ts'
import { loadManifest } from '../src/manifest.ts'
import { readSavedText } from '../src/reference.ts'
import { startFixtureServer } from '../src/server.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import {
  type Attempt,
  bytesOf,
  hookWalkExpression,
  injectedExpression,
  installScript,
  type RunResult,
  randomHookName,
  runExpression,
} from './snapshot-helpers.ts'
import { checkSavedFixture, useWalkSessions, walkerFor } from './snapshot-sessions.ts'
import { assertScoresLikeSavedFixture, readLiveMeasures } from './text-scores.ts'

const SLOW_BROWSER_TEST = { ...BROWSER_TEST, timeout: 300_000 }
const WORLD = 'packmein-walker'
const HOOK = randomHookName()
const page = (body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body>${body}</body></html>`
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><text>vector</text></svg>'

const sessions = useWalkSessions(
  {
    'plain.html': page('<p>plain</p>'),
    'frame-a.html': page('<p>Frame A text.</p>'),
    'nest.html': page('<p>Nest text.</p><iframe src="frame-a.html"></iframe>'),
    'vector.svg': SVG,
  },
  HOOK,
  WORLD,
)

/** An address on the first origin, the page's own, or on the second, which is another origin. */
const sameOrigin = (name: string) => sessions.pages.url(name)
const otherOrigin = (name: string) => `${sessions.pages.server.origins[1]}/pages/${name}`

/** Page script that defines `loadFrame(src)`: a promise of an `iframe` that has loaded `src`. */
const LOAD_FRAME = `const loadFrame = (src, attributes = {}) => new Promise((resolve) => {
  const frame = document.createElement('iframe')
  for (const [name, value] of Object.entries(attributes)) frame.setAttribute(name, value)
  frame.addEventListener('load', () => resolve(frame))
  if (src !== undefined) frame.src = src
  document.body.append(frame)
})`

const { attemptWalk, walked, assertNodeLimitIsTight } = walkerFor(
  HOOK,
  `${LOAD_FRAME}; document.body.innerHTML = ''`,
)

const frameRecords = (result: WalkResult): FrameRecord[] =>
  result.records.filter((record): record is FrameRecord => record.kind === 'frame')

const frameIds = (result: WalkResult): number[] => frameRecords(result).map(({ frame }) => frame)

/** The operations of one frame, in order. */
const opsOfFrame = (result: WalkResult, frame: number): NodeOp[] =>
  result.records.flatMap((record) =>
    record.kind === 'nodes' && record.frame === frame ? record.ops : [],
  )

const textsOfFrame = (result: WalkResult, frame: number): string[] =>
  opsOfFrame(result, frame).flatMap((op) => (op.op === 'text' ? [op.text] : []))

/** The `childFrame` of each `iframe` element of `frame`, in order. */
const childFramesIn = (result: WalkResult, frame: number): (number | undefined)[] =>
  opsOfFrame(result, frame).flatMap((op) =>
    op.op === 'element' && op.name === 'iframe' ? [op.childFrame] : [],
  )

test('a frame the page can read is read, with its own ids', BROWSER_TEST, async () => {
  const result = await walked(
    sessions.pageWorld,
    `document.body.innerHTML = '<p>top</p>'; await loadFrame(${JSON.stringify(sameOrigin('frame-a.html'))})`,
  )
  assert.deepEqual(frameIds(result), [0, 1])
  assert.equal(frameRecords(result)[1]?.url, sameOrigin('frame-a.html'))
  assert.deepEqual(childFramesIn(result, 0), [1])
  assert.deepEqual(textsOfFrame(result, 1), ['t', 'Frame A text.'])
  const first = opsOfFrame(result, 1)[0]
  assert.ok(
    first?.op === 'element' && first.id === 1 && first.parent === 0 && first.name === 'html',
  )
  assert.deepEqual(result.frameRequests, [])
  assert.equal(result.firstFreeFrame, 2)
})

test('a frame inside a frame is read, ids in document order', BROWSER_TEST, async () => {
  const result = await walked(
    sessions.pageWorld,
    `await loadFrame(${JSON.stringify(sameOrigin('nest.html'))}); await loadFrame(${JSON.stringify(sameOrigin('frame-a.html'))})`,
  )
  assert.deepEqual(frameIds(result), [0, 1, 2, 3])
  assert.deepEqual(childFramesIn(result, 0), [1, 3])
  assert.deepEqual(childFramesIn(result, 1), [2])
  assert.deepEqual(textsOfFrame(result, 2), ['t', 'Frame A text.'])
  assert.equal(result.firstFreeFrame, 4)
})

test('an iframe with a srcdoc is read, or asked for, never read empty', BROWSER_TEST, async () => {
  const result = await walked(
    sessions.pageWorld,
    `document.body.innerHTML = '<iframe srcdoc="<p>from srcdoc</p>"></iframe>'`,
  )
  const read = textsOfFrame(result, 1).includes('from srcdoc')
  assert.ok(read || result.frameRequests.length === 1, 'neither read nor requested')
  // A loaded one is read.
  const loaded = await walked(
    sessions.pageWorld,
    `await loadFrame(undefined, { srcdoc: '<p>loaded srcdoc</p>' })`,
  )
  assert.deepEqual(textsOfFrame(loaded, 1), ['loaded srcdoc'])
  assert.equal(frameRecords(loaded)[1]?.url, 'about:srcdoc')
})

test('a frame with no address is an empty page that is read', BROWSER_TEST, async () => {
  const result = await walked(sessions.pageWorld, `document.body.innerHTML = '<iframe></iframe>'`)
  assert.deepEqual(frameIds(result), [0, 1])
  assert.equal(frameRecords(result)[1]?.url, 'about:blank')
  assert.deepEqual(result.frameRequests, [])
})

test('a frame of another origin is asked of the host', BROWSER_TEST, async () => {
  const url = otherOrigin('frame-a.html')
  const result = await walked(sessions.pageWorld, `await loadFrame(${JSON.stringify(url)})`)
  assert.deepEqual(frameIds(result), [0])
  assert.deepEqual(childFramesIn(result, 0), [1])
  assert.deepEqual(result.frameRequests, [{ frame: 1, url, parent: 0, index: 0 }])
  assert.equal(result.firstFreeFrame, 2)
})

test('a sandboxed frame without allow-same-origin is asked of the host', BROWSER_TEST, async () => {
  const result = await walked(
    sessions.pageWorld,
    `await loadFrame(undefined, { sandbox: '', srcdoc: '<p>sandboxed</p>' })`,
  )
  assert.deepEqual(frameIds(result), [0])
  assert.deepEqual(result.frameRequests, [{ frame: 1, url: '', parent: 0, index: 0 }])
  // With allow-same-origin the page can read it again.
  const same = await walked(
    sessions.pageWorld,
    `await loadFrame(undefined, { sandbox: 'allow-same-origin', srcdoc: '<p>readable</p>' })`,
  )
  assert.deepEqual(textsOfFrame(same, 1), ['readable'])
})

test(
  'a frame that has not loaded is asked of the host, not read as empty',
  BROWSER_TEST,
  async () => {
    const url = sameOrigin('frame-a.html')
    const result = await walked(
      sessions.pageWorld,
      `const frame = document.createElement('iframe'); frame.src = ${JSON.stringify(url)}; document.body.append(frame)`,
    )
    assert.deepEqual(frameIds(result), [0])
    assert.deepEqual(result.frameRequests, [{ frame: 1, url, parent: 0, index: 0 }])
  },
)

test(
  'a frame with an empty or script src is read, and the host is not sent a false address',
  BROWSER_TEST,
  async () => {
    const result = await walked(
      sessions.pageWorld,
      `document.body.innerHTML = '<iframe src=""></iframe><iframe src="javascript:&quot;&quot;"></iframe>'
     for (const frame of document.querySelectorAll('iframe')) {
       frame.contentDocument.body.textContent = 'filled by the page'
     }`,
    )
    assert.deepEqual(frameIds(result), [0, 1, 2])
    assert.deepEqual(textsOfFrame(result, 1), ['filled by the page'])
    assert.deepEqual(result.frameRequests, [])
  },
)

test(
  'a frame whose document is still being written is asked of the host',
  BROWSER_TEST,
  async () => {
    const result = await walked(
      sessions.pageWorld,
      `document.body.innerHTML = '<iframe></iframe>'
     const written = document.querySelector('iframe').contentDocument
     written.open()
     written.write('<p>first part')`,
    )
    await sessions.pageWorld.evaluate(`document.querySelector('iframe').contentDocument.close()`)
    assert.deepEqual(frameIds(result), [0])
    assert.deepEqual(result.frameRequests, [{ frame: 1, url: '', parent: 0, index: 0 }])
  },
)

test(
  'a frame with a relative src that has not loaded is asked of the host',
  BROWSER_TEST,
  async () => {
    const result = await walked(
      sessions.pageWorld,
      `document.body.innerHTML = '<div style="height: 5000px"></div>'
     const frame = document.createElement('iframe')
     frame.loading = 'lazy'
     frame.setAttribute('src', 'frame-a.html')
     document.body.append(frame)`,
    )
    assert.deepEqual(frameIds(result), [0])
    assert.deepEqual(result.frameRequests, [
      { frame: 1, url: sameOrigin('frame-a.html'), parent: 0, index: 0 },
    ])
  },
)

test('a lazy frame that never loaded is asked of the host', BROWSER_TEST, async () => {
  const url = sameOrigin('frame-a.html')
  const result = await walked(
    sessions.pageWorld,
    `document.body.innerHTML = '<div style="height: 5000px"></div>'
     const frame = document.createElement('iframe')
     frame.loading = 'lazy'
     frame.src = ${JSON.stringify(url)}
     document.body.append(frame)`,
  )
  assert.deepEqual(frameIds(result), [0])
  assert.deepEqual(result.frameRequests, [{ frame: 1, url, parent: 0, index: 0 }])
})

test('a frame whose document is not HTML is asked of the host', BROWSER_TEST, async () => {
  const url = sameOrigin('vector.svg')
  const result = await walked(sessions.pageWorld, `await loadFrame(${JSON.stringify(url)})`)
  assert.deepEqual(frameIds(result), [0])
  assert.deepEqual(result.frameRequests, [{ frame: 1, url, parent: 0, index: 0 }])
})

/** Nests `count` empty frames, each inside the last one. */
const NEST = (count: number) => `let current = document
  for (let level = 0; level < ${count}; level++) {
    const frame = current.createElement('iframe')
    current.body.append(frame)
    current = frame.contentDocument
  }`

test('frames are read down to the default depth of 8 and no further', BROWSER_TEST, async () => {
  const result = await walked(sessions.pageWorld, NEST(10))
  assert.deepEqual(frameIds(result), [0, 1, 2, 3, 4, 5, 6, 7, 8])
  assert.deepEqual(childFramesIn(result, 8), [undefined])
  assert.deepEqual(result.frameRequests, [])
})

test('limits.frameDepth sets how deep frames are read', BROWSER_TEST, async () => {
  const one = await walked(
    sessions.pageWorld,
    NEST(3),
    hookWalkExpression(HOOK, '{ limits: { frameDepth: 1 } }'),
  )
  assert.deepEqual(frameIds(one), [0, 1])
  assert.deepEqual(childFramesIn(one, 1), [undefined])
  const none = await walked(
    sessions.pageWorld,
    NEST(3),
    hookWalkExpression(HOOK, '{ limits: { frameDepth: 0 } }'),
  )
  assert.deepEqual(frameIds(none), [0])
  assert.deepEqual(childFramesIn(none, 0), [undefined])
  assert.equal(none.firstFreeFrame, 1)
})

test('a frame past the depth limit is not asked of the host either', BROWSER_TEST, async () => {
  const url = otherOrigin('frame-a.html')
  const result = await walked(
    sessions.pageWorld,
    `await loadFrame(${JSON.stringify(url)})`,
    hookWalkExpression(HOOK, '{ limits: { frameDepth: 0 } }'),
  )
  assert.deepEqual(result.frameRequests, [])
  assert.deepEqual(childFramesIn(result, 0), [undefined])
})

test('a frame depth that is not a count, or is over 64, is refused', BROWSER_TEST, async () => {
  for (const depth of ['-1', '1.5', '65', '"2"', 'NaN']) {
    const result = await attemptWalk(
      sessions.pageWorld,
      '',
      hookWalkExpression(HOOK, `{ limits: { frameDepth: ${depth} } }`),
    )
    assert.ok(!result.ok && result.code === 'INVALID_INPUT', depth)
    assert.match(result.ok ? '' : result.message, /limits\.frameDepth/, depth)
  }
})

test('all frames share limits.nodes', BROWSER_TEST, async () => {
  const setup = `await loadFrame(${JSON.stringify(sameOrigin('nest.html'))})`
  await assertNodeLimitIsTight(
    sessions.pageWorld,
    setup,
    ({ records }) =>
      records.flatMap((record) => (record.kind === 'nodes' ? record.ops : [])).length,
  )
})

test('a frame inside a shadow root is read', BROWSER_TEST, async () => {
  const result = await walked(
    sessions.pageWorld,
    `document.body.innerHTML = '<div id="h"></div>'
     const root = document.getElementById('h').attachShadow({ mode: 'closed' })
     root.innerHTML = '<iframe></iframe>'
     const frame = root.querySelector('iframe')
     frame.contentDocument.body.textContent = 'in a root'`,
  )
  assert.deepEqual(frameIds(result), [0, 1])
  assert.deepEqual(textsOfFrame(result, 1), ['in a root'])
})

test(
  'getters the page replaced after the install do not change a frame read',
  BROWSER_TEST,
  async () => {
    const result = await walked(
      sessions.pageWorld,
      `await loadFrame(${JSON.stringify(sameOrigin('frame-a.html'))})
     const proto = HTMLIFrameElement.prototype
     const saved = {
       contentDocument: Object.getOwnPropertyDescriptor(proto, 'contentDocument'),
       src: Object.getOwnPropertyDescriptor(proto, 'src'),
     }
     Object.defineProperty(proto, 'contentDocument', { get: () => null, configurable: true })
     Object.defineProperty(proto, 'src', { get: () => 'https://elsewhere.test/', configurable: true })
     globalThis.restoreFrameGetters = () => {
       Object.defineProperty(proto, 'contentDocument', saved.contentDocument)
       Object.defineProperty(proto, 'src', saved.src)
     }`,
    )
    await sessions.pageWorld.evaluate('restoreFrameGetters()')
    assert.deepEqual(frameIds(result), [0, 1])
    assert.deepEqual(textsOfFrame(result, 1), ['t', 'Frame A text.'])
    assert.deepEqual(result.frameRequests, [])
  },
)

test(
  'a frame that was read through its parent says closed roots were not tracked',
  BROWSER_TEST,
  async () => {
    const none = await walked(sessions.pageWorld, `document.body.innerHTML = '<p>no frame</p>'`)
    assert.equal(none.shadowRoots, 'tracked')
    const asked = await walked(
      sessions.pageWorld,
      `await loadFrame(${JSON.stringify(otherOrigin('frame-a.html'))})`,
    )
    assert.equal(asked.shadowRoots, 'tracked')
    const read = await walked(sessions.pageWorld, `document.body.innerHTML = '<iframe></iframe>'`)
    assert.equal(read.shadowRoots, 'open-only')
    const hosted = await walked(
      sessions.pageWorld,
      `document.body.innerHTML = '<iframe></iframe>'`,
      hookWalkExpression(HOOK, '{ closedShadowRoot: () => null }'),
    )
    assert.equal(hosted.shadowRoots, 'tracked')
  },
)

test(
  'in an isolated world a same-origin frame is read through its parent',
  BROWSER_TEST,
  async () => {
    const result = await walked(
      sessions.isolated,
      `await loadFrame(${JSON.stringify(sameOrigin('frame-a.html'))})
     await loadFrame(${JSON.stringify(otherOrigin('frame-a.html'))})`,
    )
    assert.equal(result.getters, 'isolated')
    assert.deepEqual(frameIds(result), [0, 1])
    assert.deepEqual(textsOfFrame(result, 1), ['t', 'Frame A text.'])
    assert.equal(result.frameRequests.length, 1)
  },
)

test('a late walk reads frames and its frame check agrees', BROWSER_TEST, async () => {
  const result = await walked(
    sessions.late,
    `await loadFrame(${JSON.stringify(sameOrigin('nest.html'))})
     await loadFrame(${JSON.stringify(otherOrigin('frame-a.html'))})`,
    `(${injectedExpression(randomHookName())}).walk('{}')`,
  )
  assert.equal(result.getters, 'late-unflagged')
  assert.deepEqual(
    result.losses.map((loss) => loss.code),
    ['getters-unverified'],
  )
  assert.deepEqual(frameIds(result), [0, 1, 2])
  assert.equal(result.frameRequests.length, 1)
  assert.equal(result.firstFreeFrame, 4)
})

// The identity of a request: which `iframe` of which frame it is for.

const identities = (result: WalkResult) =>
  result.frameRequests.map(({ frame, parent, index }) => ({ frame, parent, index }))

test('a request names the frame and the position of its iframe', BROWSER_TEST, async () => {
  const result = await walked(
    sessions.pageWorld,
    `await ${otherFrame()}; await loadFrame(${JSON.stringify(sameOrigin('frame-a.html'))}); await ${otherFrame()}`,
  )
  assert.deepEqual(identities(result), [
    { frame: 1, parent: 0, index: 0 },
    { frame: 3, parent: 0, index: 2 },
  ])
})

test('an iframe inside a frame is counted inside that frame only', BROWSER_TEST, async () => {
  const result = await walked(
    sessions.pageWorld,
    `const outer = await loadFrame(${JSON.stringify(sameOrigin('frame-a.html'))})
     const inner = outer.contentDocument.createElement('iframe')
     inner.src = ${JSON.stringify(otherOrigin('frame-a.html'))}
     outer.contentDocument.body.append(inner)`,
  )
  assert.deepEqual(identities(result), [{ frame: 2, parent: 1, index: 0 }])
})

test('an iframe in a shadow root counts before the light iframes', BROWSER_TEST, async () => {
  const other = JSON.stringify(otherOrigin('frame-a.html'))
  const result = await walked(
    sessions.pageWorld,
    `document.body.innerHTML = '<div id="h"><iframe src=' + ${other} + '></iframe><iframe src=' + ${other} + '></iframe></div>'
     const root = document.getElementById('h').attachShadow({ mode: 'closed' })
     root.innerHTML = '<iframe src=' + ${other} + '></iframe>'`,
  )
  assert.deepEqual(identities(result), [
    { frame: 1, parent: 0, index: 0 },
    { frame: 2, parent: 0, index: 1 },
    { frame: 3, parent: 0, index: 2 },
  ])
})

test('frame and frameset elements are not counted', BROWSER_TEST, async () => {
  const other = JSON.stringify(otherOrigin('frame-a.html'))
  const result = await walked(
    sessions.pageWorld,
    `document.body.innerHTML = ''
     document.body.append(document.createElement('frame'), document.createElement('frameset'))
     document.body.insertAdjacentHTML('beforeend', '<iframe src=' + ${other} + '></iframe>')`,
  )
  assert.deepEqual(identities(result), [{ frame: 1, parent: 0, index: 0 }])
})

test('a hostile page changes neither number of a request', BROWSER_TEST, async () => {
  const result = await walked(
    sessions.pageWorld,
    `document.body.innerHTML = '<iframe src=' + ${JSON.stringify(otherOrigin('frame-a.html'))} + '></iframe>'
     const trap = { get() { throw new Error('read from the prototype') }, set() { throw new Error('set') }, configurable: true }
     for (const name of ['index', 'parent', 'frame', 'url']) Object.defineProperty(Object.prototype, name, trap)
     globalThis.savedItem = HTMLCollection.prototype.item
     HTMLCollection.prototype.item = () => null
     globalThis.savedNumber = Number
     globalThis.Number = () => { throw new Error('Number') }
     Object.defineProperty(Array.prototype, 0, { get() { throw new Error('0') }, set() { throw new Error('0') }, configurable: true })
     globalThis.restoreObject = () => {
       for (const name of ['index', 'parent', 'frame', 'url']) delete Object.prototype[name]
       HTMLCollection.prototype.item = globalThis.savedItem
       globalThis.Number = globalThis.savedNumber
       delete Array.prototype[0]
     }`,
  )
  await sessions.pageWorld.evaluate('restoreObject()')
  assert.deepEqual(identities(result), [{ frame: 1, parent: 0, index: 0 }])
})

test(
  'a request reaches the hook frozen, and a hook cannot change the next one',
  BROWSER_TEST,
  async () => {
    const captured = await capture(
      sessions.pageWorld,
      `await ${otherFrame()}; await ${otherFrame()}`,
      `{ captureFrame: async function* (request) {
        'use strict'
        let threw = false
        try { request.index = 9 } catch { threw = true }
        seen.push({ ...request, frozen: Object.isFrozen(request), threw })
        yield* []
      } }`,
    )
    assert.deepEqual(
      captured.seen.map(({ frame, parent, index, frozen, threw }) => [
        frame,
        parent,
        index,
        frozen,
        threw,
      ]),
      [
        [1, 0, 0, true, true],
        [2, 0, 1, true, true],
      ],
    )
  },
)

// A same-origin frame that breaks a record limit is left out with a loss; the page survives.

const sameFrameUrl = () => JSON.stringify(sameOrigin('frame-a.html'))
const overLimitFrameSetup = (inside: string) =>
  `const bad = await loadFrame(${sameFrameUrl()}); const inner = bad.contentDocument; ${inside}`

const overLimitLosses = (result: WalkResult) =>
  result.losses.filter(({ code }) => code === 'frame-over-limit').map(({ detail }) => detail)

for (const [name, inside, detail] of [
  [
    'a text node over textLength',
    `inner.body.append(inner.createTextNode('x'.repeat(1048577)))`,
    'frame 1: text of 1048577 code units, over textLength (1048576)',
  ],
  [
    'an attribute over attributeLength',
    `inner.body.setAttribute('data-x', 'x'.repeat(4194305))`,
    'frame 1: an attribute of 4194305 code units, over attributeLength (4194304)',
  ],
  [
    'an element with more than attributesPerElement attributes',
    `for (let at = 0; at < 1001; at++) inner.body.setAttribute('a' + at, '')`,
    'frame 1: an element with 1001 attributes, over attributesPerElement (1000)',
  ],
  [
    'an element in another namespace',
    `inner.body.append(inner.createElementNS('urn:other', 'odd'))`,
    'frame 1: an element in a namespace other than HTML, SVG and MathML',
  ],
] as const) {
  test(
    `a same-origin frame with ${name} is left out, and the page is kept`,
    BROWSER_TEST,
    async () => {
      const result = await walked(
        sessions.pageWorld,
        `${overLimitFrameSetup(inside)}; await loadFrame(${sameFrameUrl()})`,
      )
      assert.deepEqual(overLimitLosses(result), [detail])
      assert.deepEqual(frameIds(result), [0, 2])
      assert.deepEqual(childFramesIn(result, 0), [1, 2])
      assert.deepEqual(textsOfFrame(result, 2), ['t', 'Frame A text.'])
      assert.deepEqual(result.frameRequests, [])
      assert.equal(result.firstFreeFrame, 3)
    },
  )
}

test('a same-origin frame exactly at the limits is read', BROWSER_TEST, async () => {
  const result = await walked(
    sessions.pageWorld,
    overLimitFrameSetup(
      `inner.body.append(inner.createTextNode('x'.repeat(1048576)))
       for (let at = 0; at < 1000; at++) inner.body.setAttribute('a' + at, '')`,
    ),
  )
  assert.deepEqual(overLimitLosses(result), [])
  assert.deepEqual(frameIds(result), [0, 1])
})

test(
  'a frame over a limit takes its readable grandchild with it, and its node count',
  BROWSER_TEST,
  async () => {
    const other = JSON.stringify(otherOrigin('frame-a.html'))
    const setup = `${overLimitFrameSetup(
      `const grandchild = inner.createElement('iframe')
     grandchild.src = ${other}
     inner.body.append(grandchild)
     inner.body.append(inner.createTextNode('x'.repeat(1048577)))`,
    )}; await loadFrame(${sameFrameUrl()})`
    const result = await walked(sessions.pageWorld, setup)
    assert.equal(overLimitLosses(result).length, 1)
    assert.deepEqual(frameIds(result), [0, 3])
    assert.deepEqual(result.frameRequests, [])
    assert.equal(result.firstFreeFrame, 4)
    // Only the nodes of kept frames count: the limit is tight at what the file holds.
    await assertNodeLimitIsTight(
      sessions.pageWorld,
      setup,
      ({ records }) =>
        records.flatMap((record) => (record.kind === 'nodes' ? record.ops : [])).length,
    )
  },
)

test(
  'nested frames over a limit give one loss, for the outermost frame left out',
  BROWSER_TEST,
  async () => {
    const result = await walked(
      sessions.pageWorld,
      overLimitFrameSetup(
        `const grandchild = inner.createElement('iframe')
       inner.body.append(grandchild)
       grandchild.contentDocument.body.append(grandchild.contentDocument.createTextNode('x'.repeat(1048577)))
       inner.body.append(inner.createTextNode('x'.repeat(1048577)))`,
      ),
    )
    assert.deepEqual(
      overLimitLosses(result).map((detail) => detail.slice(0, 8)),
      ['frame 1:'],
    )
    assert.deepEqual(frameIds(result), [0])
  },
)

test(
  'a page that hooks instanceof cannot make a frame give back the node limit',
  BROWSER_TEST,
  async () => {
    const result = await attemptWalk(
      sessions.pageWorld,
      `await loadFrame(${sameFrameUrl()})
     Object.defineProperty(Error, Symbol.hasInstance, { value: () => true, configurable: true })
     Object.defineProperty(Error.prototype, 'detail', { get: () => 'page text', configurable: true })
     globalThis.restoreError = () => {
       delete Error[Symbol.hasInstance]
       delete Error.prototype.detail
     }`,
      hookWalkExpression(HOOK, '{ limits: { nodes: 12 } }'),
    )
    await sessions.pageWorld.evaluate('restoreError()')
    assert.ok(!result.ok && result.code === 'INVALID_INPUT')
    assert.match(result.ok ? '' : result.message, /limits\.nodes/)
  },
)

test(
  'frames left out over a limit cannot make the walk do unbounded work',
  BROWSER_TEST,
  async () => {
    const breaker = `inner.body.append(inner.createTextNode('x'.repeat(1048577)))`
    const frames = Array.from({ length: 5 }, () => `{ ${overLimitFrameSetup(breaker)} }`).join('\n')
    const walk = hookWalkExpression(HOOK, '{ limits: { nodes: 20 } }')
    const result = await attemptWalk(sessions.pageWorld, frames, walk)
    assert.ok(!result.ok && result.code === 'INVALID_INPUT')
    assert.match(result.ok ? '' : result.message, /left out over a record limit/)
  },
)

test('the top frame over a limit still fails the capture', BROWSER_TEST, async () => {
  const result = await attemptWalk(
    sessions.pageWorld,
    `document.body.append(document.createTextNode('x'.repeat(1048577)))`,
  )
  assert.ok(!result.ok && result.code === 'INVALID_INPUT')
})

test(
  'a capture with a frame over a limit is partial and keeps the other text',
  BROWSER_TEST,
  async () => {
    const captured = await capture(
      sessions.pageWorld,
      `${overLimitFrameSetup(`inner.body.append(inner.createTextNode('x'.repeat(1048577)))`)}
     await loadFrame(${sameFrameUrl()})`,
      '{}',
    )
    const file = fileOf(captured)
    assert.match(file, /top text/)
    assert.match(file, /Frame A text\./)
    assert.equal(reportOf(captured)?.status, 'partial')
    assert.deepEqual(
      lossCodes(captured)?.filter((code) => code.startsWith('frame-')),
      ['frame-over-limit', 'frame-unreadable'],
    )
  },
)

// The end-to-end tests: the host's hooks are functions, so they live in the page with the capture.

/** A frame of one paragraph, as a hook hands it over. */
const FRAME_OF = (text: string, extra = '') => `[
  { kind: 'frame', frame: request.frame, url: request.url, compatMode: 'standards' },
  { kind: 'nodes', frame: request.frame, ops: [
    { op: 'element', id: 1, parent: 0, namespace: 'html', name: 'html', attributes: [] },
    { op: 'element', id: 2, parent: 1, namespace: 'html', name: 'body', attributes: [] },
    { op: 'element', id: 3, parent: 2, namespace: 'html', name: 'p', attributes: [] },
    { op: 'text', id: 4, parent: 3, text: ${text} },
    ${extra}
  ] },
]`

interface Captured {
  result: Attempt<RunResult>
  seen: (FrameRequest & { frozen?: boolean; threw?: boolean })[]
}

/** Builds the page with `setup`, then runs the whole capture with the hooks whose source is `hooks`. */
async function capture(session: ChromeSession, setup: string, hooks: string): Promise<Captured> {
  const expression = `(async () => {
    ${LOAD_FRAME}
    document.body.innerHTML = '<p>top text</p>'
    ${setup}
    const seen = []
    const hooks = ${hooks}
    const pending = ${runExpression(HOOK, '{}', 'hooks')}
    const result = await pending.then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, code: error && error.code, message: String(error && error.message) }),
    )
    return { result, seen }
  })()`
  return (await session.evaluate(expression)) as Captured
}

const fileOf = (captured: Captured): string => {
  assert.ok(captured.result.ok, captured.result.ok ? '' : captured.result.message)
  return captured.result.ok ? bytesOf(captured.result.value).toString('utf8') : ''
}
const reportOf = (captured: Captured) => {
  assert.ok(captured.result.ok)
  return captured.result.ok ? captured.result.value.report : undefined
}
const lossCodes = (captured: Captured) => reportOf(captured)?.losses.map(({ code }) => code)

const otherFrame = () => `loadFrame(${JSON.stringify(otherOrigin('frame-a.html'))})`

test(
  'without a hook a frame of another origin is written empty and reported',
  BROWSER_TEST,
  async () => {
    const captured = await capture(sessions.pageWorld, `await ${otherFrame()}`, '{}')
    const file = fileOf(captured)
    assert.match(file, /top text/)
    assert.match(file, /<iframe [^>]*sandbox=""/)
    assert.ok(lossCodes(captured)?.includes('frame-unreadable'))
    assert.equal(reportOf(captured)?.status, 'partial')
  },
)

test("a hook that gives a frame's records puts its text in the file", BROWSER_TEST, async () => {
  const captured = await capture(
    sessions.pageWorld,
    `await ${otherFrame()}`,
    `{ captureFrame: async function* (request) {
        seen.push({ ...request })
        yield* ${FRAME_OF("'Text from the host.'")}
      } }`,
  )
  assert.match(fileOf(captured), /Text from the host\./)
  assert.ok(!lossCodes(captured)?.includes('frame-unreadable'))
  assert.deepEqual(captured.seen, [
    { frame: 1, url: otherOrigin('frame-a.html'), parent: 0, index: 0, firstFreeFrame: 2 },
  ])
})

test(
  'a hook that throws leaves the frame empty, even after some records',
  BROWSER_TEST,
  async () => {
    const throwsAtOnce = await capture(
      sessions.pageWorld,
      `await ${otherFrame()}`,
      `{ captureFrame: async function* () { throw new Error('no') } }`,
    )
    assert.ok(lossCodes(throwsAtOnce)?.includes('frame-unreadable'))
    const throwsMidway = await capture(
      sessions.pageWorld,
      `await ${otherFrame()}`,
      `{ captureFrame: async function* (request) {
        yield* ${FRAME_OF("'Half a frame.'")}
        throw new Error('lost the connection')
      } }`,
    )
    assert.doesNotMatch(fileOf(throwsMidway), /Half a frame/)
    assert.ok(lossCodes(throwsMidway)?.includes('frame-unreadable'))
  },
)

test('a hook that is not a function of records leaves the frame empty', BROWSER_TEST, async () => {
  const captured = await capture(
    sessions.pageWorld,
    `await ${otherFrame()}`,
    `{ captureFrame: () => 42 }`,
  )
  assert.ok(lossCodes(captured)?.includes('frame-unreadable'))
})

test(
  'frames that a hook nests take ids from firstFreeFrame, with no collision',
  BROWSER_TEST,
  async () => {
    const nested = (childId: string) => `[
    { kind: 'frame', frame: request.frame, url: request.url, compatMode: 'standards' },
    { kind: 'nodes', frame: request.frame, ops: [
      { op: 'element', id: 1, parent: 0, namespace: 'html', name: 'html', attributes: [] },
      { op: 'element', id: 2, parent: 1, namespace: 'html', name: 'body', attributes: [] },
      { op: 'element', id: 3, parent: 2, namespace: 'html', name: 'iframe', attributes: [], childFrame: ${childId} },
    ] },
    { kind: 'frame', frame: ${childId}, url: request.url + '#nested', compatMode: 'standards' },
    { kind: 'nodes', frame: ${childId}, ops: [
      { op: 'element', id: 1, parent: 0, namespace: 'html', name: 'html', attributes: [] },
      { op: 'element', id: 2, parent: 1, namespace: 'html', name: 'body', attributes: [] },
      { op: 'element', id: 3, parent: 2, namespace: 'html', name: 'p', attributes: [] },
      { op: 'text', id: 4, parent: 3, text: 'nested in ' + request.frame },
    ] },
  ]`
    const captured = await capture(
      sessions.pageWorld,
      `await ${otherFrame()}; await ${otherFrame()}`,
      `{ captureFrame: async function* (request) {
        seen.push({ ...request })
        yield* ${nested('request.firstFreeFrame')}
      } }`,
    )
    const file = fileOf(captured)
    assert.match(file, /nested in 1/)
    assert.match(file, /nested in 2/)
    assert.deepEqual(
      captured.seen.map(({ frame, firstFreeFrame }) => [frame, firstFreeFrame]),
      [
        [1, 3],
        [2, 4],
      ],
    )
    assert.ok(!lossCodes(captured)?.includes('frame-unreadable'))
  },
)

test(
  'a hook that writes records for a frame it was not given is refused',
  BROWSER_TEST,
  async () => {
    const stray = await capture(
      sessions.pageWorld,
      `await ${otherFrame()}`,
      `{ captureFrame: async function* () {
        yield { kind: 'nodes', frame: 99, ops: [] }
      } }`,
    )
    assert.ok(!stray.result.ok && stray.result.code === 'INVALID_INPUT')
    const again = await capture(
      sessions.pageWorld,
      `await ${otherFrame()}`,
      `{ captureFrame: async function* (request) {
        yield { kind: 'frame', frame: 0, url: request.url, compatMode: 'standards' }
      } }`,
    )
    assert.ok(!again.result.ok && again.result.code === 'INVALID_INPUT')
  },
)

test('a frame that the walk read is not asked of the hook', BROWSER_TEST, async () => {
  const captured = await capture(
    sessions.pageWorld,
    `await loadFrame(${JSON.stringify(sameOrigin('frame-a.html'))})`,
    `{ captureFrame: async function* (request) { seen.push({ ...request }); yield* [] } }`,
  )
  assert.match(fileOf(captured), /Frame A text\./)
  assert.deepEqual(captured.seen, [])
})

let folder = ''
before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'pm-frames-'))
}, BROWSER_TEST)
after(() => rm(folder, { recursive: true, force: true }), BROWSER_TEST)

for (const mode of ['new-document', 'isolated-world'] as const) {
  test(
    `the frames-same-origin fixture, saved in ${mode} mode, scores like the hand-written file`,
    SLOW_BROWSER_TEST,
    async () => {
      const result = await checkSavedFixture('frames-same-origin', mode, WORLD, folder)
      // The walk read every frame through its parent, so no closed root was tracked inside one.
      assert.equal(result.report.shadowRoots, 'open-only')
      assert.ok(!result.report.losses.some(({ code }) => code === 'frame-unreadable'))
    },
  )
}

test(
  'the frames fixture, saved with no hook, keeps the top text and says so',
  SLOW_BROWSER_TEST,
  async () => {
    const server = await startFixtureServer()
    try {
      const url = `${server.origins[0]}/frames/page.html`
      const hook = randomHookName()
      const [result] = (await evaluateInChrome([runExpression(hook)], {
        url,
        localOrigins: server.origins,
        earlyScripts: [{ source: installScript('new-document', hook) }],
      })) as [RunResult]
      const path = join(folder, 'frames-page-route.html')
      await writeFile(path, bytesOf(result))
      const expected = (await loadManifest('frames')).routes.page
      assert.deepEqual(await readSavedText(path), expected.text)
      assert.ok(
        expected.losses.every((code) => result.report.losses.some((loss) => loss.code === code)),
      )
      assert.equal(result.report.status, 'partial')
    } finally {
      await server.close()
    }
  },
)

test(
  'the frames fixture with a hook for the middle frame holds its text, not the inner one',
  SLOW_BROWSER_TEST,
  async () => {
    const server = await startFixtureServer()
    try {
      const url = `${server.origins[0]}/frames/page.html`
      const hook = randomHookName()
      const hooks = `{ captureFrame: async function* (request) {
      yield* ${FRAME_OF("'Middle frame on the second origin.'", "{ op: 'element', id: 5, parent: 2, namespace: 'html', name: 'iframe', attributes: [] },")}
    } }`
      const [result] = (await evaluateInChrome([runExpression(hook, '{}', hooks)], {
        url,
        localOrigins: server.origins,
        earlyScripts: [{ source: installScript('new-document', hook) }],
      })) as [RunResult]
      const path = join(folder, 'frames-with-hook.html')
      await writeFile(path, bytesOf(result))
      const texts = await readSavedText(path)
      assert.deepEqual(texts, [
        'Outer page on the first origin.',
        'Middle frame on the second origin.',
      ])
      // The inner frame is the host's to supply, and it did not. Each dropped `src` is a loss too.
      assert.deepEqual(
        result.report.losses.map(({ code }) => code),
        // The captured middle frame loses no `src`; the hook's inner `iframe` has none to lose.
        ['frame-unreadable'],
      )
    } finally {
      await server.close()
    }
  },
)

test('a file whose frames were skipped fails the text score', SLOW_BROWSER_TEST, async () => {
  const server = await startFixtureServer()
  try {
    const url = `${server.origins[0]}/frames-same-origin/page.html`
    const hook = randomHookName()
    const [result] = (await evaluateInChrome([runExpression(hook)], {
      url,
      localOrigins: server.origins,
      earlyScripts: [{ source: installScript('new-document', hook) }],
    })) as [RunResult]
    const skipped = bytesOf(result)
      .toString('utf8')
      .replace(/ srcdoc="[^"]*"/g, ' srcdoc=""')
    const path = join(folder, 'skipped.html')
    await writeFile(path, skipped)
    const live = await readLiveMeasures(url, server.origins)
    const scores = compare(live.text, await readSavedText(path))
    assert.ok(scores.kept < 1, `kept is ${scores.kept}`)
    await assert.rejects(assertScoresLikeSavedFixture('frames-same-origin', path, live))
  } finally {
    await server.close()
  }
})

test(
  'the walk places the iframe elements that a host passes, by parent and index',
  BROWSER_TEST,
  async () => {
    const owners = `[
    document.querySelector('#first'),
    document.querySelector('#second'),
    document.querySelector('#second').contentDocument.querySelector('iframe'),
    document.querySelector('#holder').shadowRoot.querySelector('iframe'),
    document.createElement('iframe'),
  ]`
    const result = await walked(
      sessions.pageWorld,
      `document.body.innerHTML = '<div id="holder"></div>'
     document.querySelector('#holder').attachShadow({ mode: 'open' }).innerHTML = '<iframe id="shadowed"></iframe>'
     const first = await loadFrame(${JSON.stringify(sameOrigin('frame-a.html'))}); first.id = 'first'
     const second = await loadFrame(${JSON.stringify(sameOrigin('nest.html'))}); second.id = 'second'`,
      hookWalkExpression(HOOK, `{ owners: ${owners} }`),
    )
    // The shadow root of the host comes before its light children, so its iframe has index 0.
    assert.deepEqual(result.ownerPlaces, [
      { parent: 0, index: 1 },
      { parent: 0, index: 2 },
      { parent: 3, index: 0 },
      { parent: 0, index: 0 },
      null,
    ])
  },
)
