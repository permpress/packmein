import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CdpError, type CdpSession } from '../src/client.ts'
import {
  captureTopFrame,
  type PreparedTopFrame,
  prepareTopFrame,
  walkTopFrame,
} from '../src/driver.ts'
import type { CaptureTab } from '../src/navigate.ts'
import { readText, TEXT_END, TEXT_START } from '../src/walk-read.ts'
import { newCaptureNames, walkSource } from '../src/world.ts'
import { startTable } from './fake-network.ts'
import { contextGone, type VmSession, vmSession } from './vm-session.ts'

const URL_A = 'https://a.test/'
const WALK = {
  url: URL_A,
  records: [{ kind: 'frame', frame: 0, url: URL_A, compatMode: 'standards' }],
  losses: [],
  getters: 'isolated',
  shadowRoots: 'open-only',
  flags: [],
  resourceRequests: [],
  frameRequests: [],
  firstFreeFrame: 1,
  ownerPlaces: [],
}
const CONTEXT = 7
const LOADER = 'loader-1'
const EXPECTED = { loaderId: LOADER }

/** A capture's setup with nothing registered, for tests that only walk. */
const setUp = (names = newCaptureNames()): PreparedTopFrame => ({
  names,
  lateTargets: new Set(),
  async setUpTarget() {},
  async release() {},
})

const isInstall = (expression: string) => expression.startsWith('((PACKMEIN_MODE')
const isKeep = (expression: string) => expression.includes(TEXT_START)

/** What a page's world answers to the setup commands of a walk. */
const SETUP_ANSWERS = {
  'Page.getFrameTree': { frameTree: { frame: { id: 'main', loaderId: LOADER } } },
  'Page.createIsolatedWorld': { executionContextId: CONTEXT },
}

/**
 * A prepared capture and a page whose world answers the walk with `walk`: the walk's own text is
 * swapped for a literal, because the bundle needs a DOM that a plain JavaScript context lacks.
 */
function pageWith(walk: unknown = WALK, extra: Parameters<typeof vmSession>[1] = {}) {
  const page = vmSession(SETUP_ANSWERS, {
    ...extra,
    rewrite: (expression) => {
      // The install script needs a real DOM; a plain context takes its place by saying nothing.
      if (isInstall(expression)) return 'undefined'
      if (!isKeep(expression)) return expression
      const text = JSON.stringify(JSON.stringify(walk))
      const start = expression.indexOf(TEXT_START)
      const end = expression.lastIndexOf(TEXT_END) + TEXT_END.length
      return `${expression.slice(0, start)}${text}${expression.slice(end)}`
    },
  })
  return { page, prepared: setUp() }
}

test('the walk of the document that was waited for comes back with its records', async () => {
  const { page, prepared } = pageWith()
  assert.deepEqual((await walkTopFrame(page.session, prepared, EXPECTED)).walk, WALK)
  assert.equal(page.holds(prepared.names.holder, CONTEXT), false)
})

test('every evaluation goes to the context of the world that was asked for', async () => {
  const { page, prepared } = pageWith()
  const sent: Array<{ method: string; params: unknown }> = []
  const send = page.session.send.bind(page.session)
  page.session.send = (method, params, options) => {
    sent.push({ method, params })
    return send(method, params, options)
  }
  await walkTopFrame(page.session, prepared, EXPECTED)
  assert.deepEqual(sent.find(({ method }) => method === 'Page.createIsolatedWorld')?.params, {
    frameId: 'main',
    worldName: prepared.names.world,
  })
  assert.deepEqual(new Set(page.contextIds), new Set([CONTEXT]))
})

test('walking twice with the same names asks for the same hook and gets the same answer', async () => {
  const { page, prepared } = pageWith()
  assert.deepEqual((await walkTopFrame(page.session, prepared, EXPECTED)).walk, WALK)
  assert.deepEqual((await walkTopFrame(page.session, prepared, EXPECTED)).walk, WALK)
})

test('the walk asks for the hook that the capture named, and passes the limits on', async () => {
  const { page, prepared } = pageWith()
  await walkTopFrame(page.session, prepared, EXPECTED, { limits: { nodes: 5 } })
  const text = page.expressions.join('\n')
  assert.ok(text.includes(prepared.names.hook))
  assert.ok(text.includes('{\\"limits\\":{\\"nodes\\":5}}'))
})

test("a world with no frozen hook is hook-missing, from the walk's own expression", async () => {
  const names = newCaptureNames()
  const page = vmSession(SETUP_ANSWERS)
  await assert.rejects(walkTopFrame(page.session, setUp(names), EXPECTED), {
    kind: 'hook-missing',
  })
  assert.equal(page.holds(names.holder, CONTEXT), false)
})

test('the walk expression refuses a missing, writable, configurable, listed or unfrozen hook', async () => {
  const hook = 'pm_hook'
  const defined = (descriptor: string, value = 'Object.freeze({})') =>
    `Object.defineProperty(globalThis, ${JSON.stringify(hook)}, { value: ${value}, ${descriptor} })`
  const cases: Array<[string, string, boolean]> = [
    ['frozen, fixed and unlisted', defined(''), true],
    ['missing', '', false],
    ['writable', defined('writable: true'), false],
    ['configurable', defined('configurable: true'), false],
    ['listed', defined('enumerable: true'), false],
    ['not frozen', defined('', '{}'), false],
    ['not an object', defined('', '"text"'), false],
  ]
  for (const [name, setup, isAccepted] of cases) {
    const { session } = vmSession({}, { setup })
    // With the hook accepted, the bundle then fails in a context that has no DOM: the failure is the walk's.
    const reading = readText(session, 3, walkSource(hook, '{}'), { holder: 'pm_holder' })
    if (isAccepted) assert.match(await reading, /"failure"/, name)
    else await assert.rejects(reading, { message: /packmein-hook-missing/ }, name)
  }
})

test('a walk that did not read through the isolated hook is refused, with no records', async () => {
  for (const getters of ['late-unflagged', 'early', 'late-flagged']) {
    const { page, prepared } = pageWith({ ...WALK, getters })
    await assert.rejects(walkTopFrame(page.session, prepared, EXPECTED), { kind: 'hook-missing' })
  }
})

test('a refusal by the walk keeps its error code', async () => {
  const failure = { failure: { code: 'INVALID_INPUT', message: 'too many nodes' } }
  const { page, prepared } = pageWith(failure)
  await assert.rejects(walkTopFrame(page.session, prepared, EXPECTED), {
    code: 'INVALID_INPUT',
    message: 'too many nodes',
  })
  const unknown = pageWith({ failure: { code: 'EVIL', message: 'x'.repeat(500) } })
  await assert.rejects(walkTopFrame(unknown.page.session, unknown.prepared, EXPECTED), {
    kind: 'protocol',
  })
})

test('a document with another loader than the one waited for is NAVIGATION, with nothing read', async () => {
  const { page, prepared } = pageWith()
  await assert.rejects(walkTopFrame(page.session, prepared, { loaderId: 'older' }), {
    code: 'NAVIGATION',
    message: /navigated away/,
  })
  assert.equal(page.expressions.length, 0)
})

test('a document that changes while the world is made is NAVIGATION too', async () => {
  const { page, prepared } = pageWith()
  let asked = 0
  const send = page.session.send.bind(page.session)
  page.session.send = (method, params, options) => {
    if (method !== 'Page.getFrameTree') return send(method, params, options)
    asked += 1
    const loaderId = asked === 1 ? LOADER : 'reloaded'
    return Promise.resolve({ frameTree: { frame: { id: 'main', loaderId } } } as never)
  }
  await assert.rejects(walkTopFrame(page.session, prepared, EXPECTED), { code: 'NAVIGATION' })
  assert.equal(page.expressions.length, 0)
})

test('a context that a navigation destroyed before the walk is NAVIGATION', async () => {
  const { page, prepared } = pageWith(WALK, {
    failOn: (expression) => (isKeep(expression) ? contextGone() : undefined),
  })
  await assert.rejects(walkTopFrame(page.session, prepared, EXPECTED), { code: 'NAVIGATION' })
})

test('a page that is lost or silent during the walk is NAVIGATION with a reason', async () => {
  for (const [error, reason] of [
    [new CdpError('detached', 'gone'), /lost/],
    [new CdpError('timeout', 'no reply'), /did not answer/],
  ] as const) {
    const { page, prepared } = pageWith(WALK, {
      failOn: (expression) => (isKeep(expression) ? error : undefined),
    })
    await assert.rejects(walkTopFrame(page.session, prepared, EXPECTED), {
      code: 'NAVIGATION',
      message: reason,
    })
  }
})

/** The keep command never answers until its signal aborts, as a page that has stopped would not. */
function hangOnKeep(page: VmSession, onKeep: () => void = () => {}) {
  const original = page.session.send.bind(page.session)
  page.session.send = (method, params, options) => {
    const { expression = '' } = (params ?? {}) as { expression?: string }
    if (!isKeep(expression)) return original(method, params, options)
    onKeep()
    return new Promise((_, reject) =>
      options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
        once: true,
      }),
    )
  }
}

test('a crash during the walk ends it at once instead of waiting for a reply', {
  timeout: 5_000,
}, async () => {
  const { page, prepared } = pageWith()
  hangOnKeep(page, () => queueMicrotask(() => page.emit('Inspector.targetCrashed')))
  await assert.rejects(walkTopFrame(page.session, prepared, EXPECTED), {
    code: 'NAVIGATION',
    message: /crashed/,
  })
})

test('the walk listens for crashes before it asks for anything else', async () => {
  const { page, prepared } = pageWith()
  const methods: string[] = []
  const send = page.session.send.bind(page.session)
  page.session.send = (method, params, options) => {
    methods.push(method)
    return send(method, params, options)
  }
  await walkTopFrame(page.session, prepared, EXPECTED)
  assert.equal(methods[0], 'Inspector.enable')
})

test('a copy that is still running at the capture deadline is TIMEOUT_NO_SNAPSHOT', {
  timeout: 5_000,
}, async () => {
  const { page, prepared } = pageWith()
  hangOnKeep(page)
  await assert.rejects(
    walkTopFrame(page.session, prepared, EXPECTED, { deadlineAt: performance.now() + 20 }),
    { code: 'TIMEOUT_NO_SNAPSHOT' },
  )
})

test('the signal of the caller stops the walk with its own reason', async () => {
  const { page, prepared } = pageWith()
  const stop = new AbortController()
  stop.abort(new Error('stopped'))
  await assert.rejects(walkTopFrame(page.session, prepared, EXPECTED, { signal: stop.signal }), {
    message: 'stopped',
  })
})

test('an answer that is not a walk is a protocol failure', async () => {
  const request = { handle: 'h', url: 'u', frame: 0, kind: 'image', loaded: true }
  const walks = [
    null,
    7,
    { url: URL_A },
    { ...WALK, records: 'no' },
    { ...WALK, url: 3 },
    { ...WALK, resourceRequests: undefined },
    { ...WALK, resourceRequests: [{ ...request, kind: 'video' }] },
    { ...WALK, resourceRequests: [{ ...request, loaded: 'yes' }] },
    { ...WALK, resourceRequests: [{ ...request, frame: -1 }] },
  ]
  for (const walk of walks) {
    const { page, prepared } = pageWith(walk)
    await assert.rejects(walkTopFrame(page.session, prepared, EXPECTED), { kind: 'protocol' })
  }
})

test('a document loaded before the early script gets the install script in its world, and only then', async () => {
  for (const installNow of [true, false]) {
    const { page, prepared } = pageWith()
    await walkTopFrame(page.session, prepared, EXPECTED, { installNow })
    const installs = page.expressions.filter(isInstall)
    assert.equal(installs.length, installNow ? 1 : 0)
  }
})

/** A page session that answers what `prepareTopFrame` asks, and keeps what it was sent. */
function recordingPage() {
  const sent: Array<{
    method: string
    params: { worldName?: string; runImmediately?: boolean; source?: string } | undefined
  }> = []
  const session: CdpSession = {
    sessionId: 'page',
    on: () => () => {},
    async send(method, params) {
      sent.push({ method, params: params as never })
      if (method === 'Page.addScriptToEvaluateOnNewDocument') {
        return { identifier: `script-${sent.length}` } as never
      }
      return {} as never
    },
  }
  return { session, sent }
}

test('each capture registers the install script in a world and a hook of its own names', async () => {
  const names = new Set<string>()
  for (let capture = 0; capture < 2; capture += 1) {
    const { session, sent } = recordingPage()
    const prepared = await prepareTopFrame(session)
    const registered = sent.find(({ method }) => method === 'Page.addScriptToEvaluateOnNewDocument')
    assert.equal(registered?.params?.worldName, prepared.names.world)
    assert.equal(registered?.params?.runImmediately, true)
    assert.ok(registered?.params?.source?.includes(prepared.names.hook))
    assert.ok(registered?.params?.source?.includes('"isolated-world"'))
    for (const name of Object.values(prepared.names)) {
      assert.match(name, /^pm_[0-9a-f]{32}$/)
      assert.equal(names.has(name), false)
      names.add(name)
    }
  }
})

test('release removes the early script once', async () => {
  const { session, sent } = recordingPage()
  const prepared = await prepareTopFrame(session)
  await prepared.release()
  await prepared.release()
  assert.equal(
    sent.filter(({ method }) => method === 'Page.removeScriptToEvaluateOnNewDocument').length,
    1,
  )
})

test('a signal that aborts while Chrome registers the script does not leave the script behind', async () => {
  const stop = new AbortController()
  const sent: string[] = []
  const session: CdpSession = {
    sessionId: 'page',
    on: () => () => {},
    async send(method) {
      sent.push(method)
      if (method === 'Page.addScriptToEvaluateOnNewDocument') {
        stop.abort(new Error('stopped'))
        return { identifier: 'script-1' } as never
      }
      return {} as never
    },
  }
  await assert.rejects(prepareTopFrame(session, stop.signal), { message: 'stopped' })
  assert.ok(sent.includes('Page.removeScriptToEvaluateOnNewDocument'))
})

test('a time limit for frames that is not a whole number of milliseconds is refused', async () => {
  const { session } = recordingPage()
  const tab = { page: { session } } as unknown as CaptureTab
  for (const frameReadMs of [0, -1, 0.5, Number.NaN, 2 ** 32]) {
    await assert.rejects(captureTopFrame(tab, 'https://a.test/', { frameReadMs }), {
      code: 'INVALID_INPUT',
      message: /frameReadMs/,
    })
  }
})

test('a capture that fails after the early script was registered removes it', async () => {
  const { session, sent } = recordingPage()
  const net = await startTable()
  const tab = { client: net.client, table: net.table, page: { session } } as unknown as CaptureTab
  await assert.rejects(captureTopFrame(tab, 'ftp://a.test/'), { code: 'INVALID_INPUT' })
  assert.equal(
    sent.filter(({ method }) => method === 'Page.removeScriptToEvaluateOnNewDocument').length,
    1,
  )
})

test('an aborted signal ends a capture with ABORTED before Chrome is asked anything', async () => {
  const { session, sent } = recordingPage()
  const stop = new AbortController()
  stop.abort()
  const tab = { page: { session } } as unknown as CaptureTab
  await assert.rejects(captureTopFrame(tab, 'https://a.test/', { signal: stop.signal }), {
    code: 'ABORTED',
  })
  assert.deepEqual(sent, [])
})

test('a scroll option that is not a boolean is refused before anything is sent', async () => {
  const { session, sent } = recordingPage()
  const tab = { page: { session } } as unknown as CaptureTab
  await assert.rejects(captureTopFrame(tab, 'https://a.test/', { scroll: 'no' as never }), {
    code: 'INVALID_INPUT',
  })
  assert.deepEqual(sent, [])
})
