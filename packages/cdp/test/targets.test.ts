import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyPageSettings,
  applyViewport,
  CdpClient,
  createContext,
  openPage,
  type Target,
  TargetTree,
  type TargetTreeOptions,
} from '../src/index.ts'
import { FakeConnection } from './fake-connection.ts'

interface Sent {
  method: string
  sessionId?: string
  params?: Record<string, unknown>
}

/** Chrome's side: answers each command at once with `{}` unless the test holds it back. */
function fakeChrome() {
  const connection = new FakeConnection()
  const client = new CdpClient(connection)
  const sent: Sent[] = []
  const held: Array<{ id: number; method: string }> = []
  let holding: string | undefined
  const answers: Record<string, object> = {
    'Target.createBrowserContext': { browserContextId: 'ctx' },
    'Target.createTarget': { targetId: 't-new' },
    'Target.attachToTarget': { sessionId: 'new' },
  }
  let failing: string | undefined
  connection.onWrite = () => {
    const command = JSON.parse(connection.written.at(-1) as string) as Sent & { id: number }
    sent.push(command)
    if (command.method === holding) held.push(command)
    else if (command.method === failing) {
      connection.receive({ id: command.id, error: { code: -32000, message: 'no such context' } })
    } else connection.receive({ id: command.id, result: answers[command.method] ?? {} })
  }
  return {
    client,
    connection,
    sent,
    /** Commands of this method get an error from Chrome. */
    fail(method: string) {
      failing = method
    },
    /** Commands of this method wait until `release`. */
    hold(method: string) {
      holding = method
    },
    release() {
      holding = undefined
      for (const { id } of held.splice(0)) connection.receive({ id, result: {} })
    },
    methods: () => sent.map(({ method, sessionId }) => `${method}@${sessionId ?? 'browser'}`),
    emit(method: string, params: object, sessionId?: string) {
      connection.receive({ method, params, ...(sessionId ? { sessionId } : {}) })
    },
    attach(
      parent: string,
      sessionId: string,
      type: string,
      url = `http://a.test/${sessionId}`,
      extra: { waitingForDebugger?: boolean; parentFrameId?: string } = {},
    ) {
      const { waitingForDebugger = true, parentFrameId } = extra
      this.emit(
        'Target.attachedToTarget',
        {
          sessionId,
          targetInfo: {
            targetId: `t-${sessionId}`,
            type,
            url,
            ...(parentFrameId === undefined ? {} : { parentFrameId }),
          },
          waitingForDebugger,
        },
        parent,
      )
    },
  }
}

type Chrome = ReturnType<typeof fakeChrome>

async function startTree(
  chrome: Chrome,
  onTarget: TargetTreeOptions['onTarget'] = async () => {},
  maxTargets?: number,
  onPrerenderShown?: TargetTreeOptions['onPrerenderShown'],
) {
  return TargetTree.start(
    chrome.client,
    { targetId: 't-page', session: chrome.client.session('page') },
    { onTarget, maxTargets, onPrerenderShown },
  )
}

const kinds = (tree: TargetTree) =>
  tree.targets().map(({ sessionId, kind }) => `${sessionId}:${kind}`)

test('auto-attach starts on the capture page and never on the browser', async () => {
  const chrome = fakeChrome()
  await startTree(chrome)
  assert.deepEqual(chrome.methods(), ['Inspector.enable@page', 'Target.setAutoAttach@page'])
  const command = chrome.sent[1]
  assert.equal(command?.params?.flatten, true)
  assert.equal(command?.params?.waitForDebuggerOnStart, true)
})

test('a frame gets auto-attach, then its setup, then the resume, in that order', async () => {
  const chrome = fakeChrome()
  const order: string[] = []
  const tree = await startTree(chrome, async (target) => {
    order.push(`setup ${target.sessionId}`)
    await target.session.send('Page.enable')
  })
  chrome.attach('page', 'frame-1', 'iframe')
  await tree.settled()
  assert.deepEqual(chrome.methods().slice(2), [
    'Target.setAutoAttach@frame-1',
    'Inspector.enable@frame-1',
    'Page.enable@frame-1',
    'Runtime.runIfWaitingForDebugger@frame-1',
  ])
  assert.deepEqual(order, ['setup frame-1'])
})

test('the target is not resumed while its setup still runs', async () => {
  const chrome = fakeChrome()
  const tree = await startTree(chrome, (target) =>
    target.session.send('Page.enable').then(() => {}),
  )
  chrome.hold('Page.enable')
  chrome.attach('page', 'frame-1', 'iframe')
  await new Promise((resolve) => setImmediate(resolve))
  assert.ok(!chrome.methods().includes('Runtime.runIfWaitingForDebugger@frame-1'))
  chrome.release()
  await tree.settled()
  assert.ok(chrome.methods().includes('Runtime.runIfWaitingForDebugger@frame-1'))
})

test('a setup that throws fails the capture and leaves the target paused', async () => {
  const chrome = fakeChrome()
  const tree = await startTree(chrome, async () => {
    throw new Error('setup broke')
  })
  chrome.attach('page', 'frame-1', 'iframe')
  await assert.rejects(tree.settled(), /setup broke/)
  assert.ok(tree.failed.aborted)
  assert.ok(!chrome.methods().includes('Runtime.runIfWaitingForDebugger@frame-1'))
  // A later target is neither set up nor resumed.
  chrome.attach('page', 'frame-2', 'iframe')
  assert.ok(!chrome.methods().some((method) => method.endsWith('@frame-2')))
})

test('a frame removed while its setup runs rejects its commands and the capture goes on', async () => {
  const chrome = fakeChrome()
  let setupError: unknown
  const tree = await startTree(chrome, async (target) => {
    try {
      await target.session.send('Page.enable')
    } catch (error) {
      setupError = error
      throw error
    }
  })
  chrome.hold('Page.enable')
  chrome.attach('page', 'frame-1', 'iframe')
  await new Promise((resolve) => setImmediate(resolve))
  chrome.emit('Target.detachedFromTarget', { sessionId: 'frame-1' }, 'page')
  await tree.settled()
  assert.equal((setupError as { kind: string }).kind, 'detached')
  assert.equal(tree.failed.aborted, false)
  assert.deepEqual(kinds(tree), ['page:page'])
})

test('a command sent to a session that is gone rejects at once', async () => {
  const chrome = fakeChrome()
  const tree = await startTree(chrome)
  chrome.attach('page', 'frame-1', 'iframe')
  await tree.settled()
  const frame = tree.targets()[1] as Target
  chrome.emit('Target.detachedFromTarget', { sessionId: 'frame-1' }, 'page')
  const before = chrome.sent.length
  await assert.rejects(frame.session.send('Page.enable'), { kind: 'detached' })
  assert.equal(chrome.sent.length, before)
  assert.ok(frame.gone.aborted)
})

test('a frame in a frame in a frame keeps its chain of parents', async () => {
  const chrome = fakeChrome()
  const tree = await startTree(chrome)
  chrome.attach('page', 'outer', 'iframe')
  chrome.attach('outer', 'inner', 'iframe')
  await tree.settled()
  const parents = tree
    .targets()
    .map(({ sessionId, parentSessionId }) => `${sessionId}<${parentSessionId}`)
  assert.deepEqual(parents, ['page<undefined', 'outer<page', 'inner<outer'])
})

test('a worker is set up and marked; other kinds are listed and resumed without setup', async () => {
  const chrome = fakeChrome()
  const setUp: string[] = []
  const tree = await startTree(chrome, async (target) => {
    setUp.push(target.sessionId)
  })
  chrome.attach('page', 'w', 'worker')
  chrome.attach('page', 'pop', 'page')
  chrome.attach('page', 'sw', 'service_worker')
  await tree.settled()
  assert.deepEqual(kinds(tree), ['page:page', 'w:worker', 'pop:popup', 'sw:other'])
  assert.deepEqual(setUp, ['w'])
  for (const session of ['pop', 'sw']) {
    assert.deepEqual(
      chrome.methods().filter((method) => method.endsWith(`@${session}`)),
      [`Runtime.runIfWaitingForDebugger@${session}`],
    )
  }
})

test('events of a session outside the tree are ignored', async () => {
  const chrome = fakeChrome()
  const tree = await startTree(chrome)
  chrome.attach('someone-elses-page', 'frame-1', 'iframe')
  chrome.emit('Target.attachedToTarget', { sessionId: 'x' }, undefined)
  await tree.settled()
  assert.deepEqual(kinds(tree), ['page:page'])
  assert.equal(chrome.sent.length, 2)
})

test('an attach event with missing fields is ignored', async () => {
  const chrome = fakeChrome()
  const tree = await startTree(chrome)
  chrome.emit('Target.attachedToTarget', { sessionId: 'f', targetInfo: { type: 5 } }, 'page')
  chrome.emit('Target.attachedToTarget', { targetInfo: 7 }, 'page')
  chrome.emit('Target.attachedToTarget', { sessionId: 'f', targetInfo: null }, 'page')
  await tree.settled()
  assert.deepEqual(kinds(tree), ['page:page'])
})

test('a type named like an object property is another kind of target', async () => {
  const chrome = fakeChrome()
  const tree = await startTree(chrome)
  chrome.attach('page', 'f', 'constructor')
  chrome.attach('page', 'g', '__proto__')
  await tree.settled()
  assert.deepEqual(kinds(tree), ['page:page', 'f:other', 'g:other'])
})

test('a crash marks the target and rejects its commands', async () => {
  const chrome = fakeChrome()
  const tree = await startTree(chrome)
  chrome.attach('page', 'frame-1', 'iframe')
  await tree.settled()
  const frame = tree.targets()[1] as Target
  chrome.emit('Inspector.targetCrashed', {}, 'frame-1')
  assert.equal(frame.crashed, true)
  await assert.rejects(frame.session.send('Runtime.evaluate'), { kind: 'detached' })
  assert.equal(tree.targets().length, 2)
})

test('every target is gone when the connection ends', async () => {
  const chrome = fakeChrome()
  const tree = await startTree(chrome)
  chrome.attach('page', 'frame-1', 'iframe')
  await tree.settled()
  chrome.connection.end(new Error('Chrome left'))
  assert.deepEqual(
    tree.targets().map(({ gone }) => gone.aborted),
    [true, true],
  )
})

test('children of a target that detached first are gone too', async () => {
  const chrome = fakeChrome()
  const tree = await startTree(chrome)
  chrome.attach('page', 'outer', 'iframe')
  chrome.attach('outer', 'inner', 'iframe')
  await tree.settled()
  const inner = tree.targets()[2] as Target
  chrome.emit('Target.detachedFromTarget', { sessionId: 'outer' }, 'page')
  assert.ok(inner.gone.aborted)
  assert.deepEqual(kinds(tree), ['page:page'])
})

test('the capture page is gone when the browser says it detached', async () => {
  const chrome = fakeChrome()
  const tree = await startTree(chrome)
  const root = tree.targets()[0] as Target
  chrome.emit('Target.targetInfoChanged', {
    targetInfo: { targetId: 't-page', url: 'http://a.test/' },
  })
  assert.equal(root.url, 'http://a.test/')
  chrome.emit('Target.detachedFromTarget', { sessionId: 'page' })
  assert.ok(root.gone.aborted)
})

test('a session announced twice is set up once', async () => {
  const chrome = fakeChrome()
  const setUp: string[] = []
  const tree = await startTree(chrome, async (target) => {
    setUp.push(target.sessionId)
  })
  chrome.attach('page', 'f', 'iframe')
  chrome.attach('page', 'f', 'iframe')
  await tree.settled()
  assert.deepEqual(setUp, ['f'])
  assert.equal(tree.targets().length, 2)
})

test('a target still in setup is not resumed once another setup has failed', async () => {
  const chrome = fakeChrome()
  const tree = await startTree(chrome, async (target) => {
    if (target.sessionId === 'bad') throw new Error('setup broke')
    await target.session.send('Page.enable')
  })
  chrome.hold('Page.enable')
  chrome.attach('page', 'slow', 'iframe')
  chrome.attach('page', 'bad', 'iframe')
  await new Promise((resolve) => setImmediate(resolve))
  chrome.release()
  await assert.rejects(tree.settled(), /setup broke/)
  assert.ok(!chrome.methods().includes('Runtime.runIfWaitingForDebugger@slow'))
})

test('a limit below one is refused', async () => {
  await assert.rejects(
    startTree(fakeChrome(), async () => {}, 0),
    { code: 'INVALID_INPUT' },
  )
})

test('a frame first seen as a local frame is dropped when it gets a target', async () => {
  const chrome = fakeChrome()
  const tree = await startTree(chrome)
  chrome.emit('Page.frameAttached', { frameId: 't-f', parentFrameId: 'top' }, 'page')
  assert.equal(tree.localFrames().length, 1)
  chrome.attach('page', 'f', 'iframe')
  assert.deepEqual(tree.localFrames(), [])
})

test('a prerendered page is set up like a frame', async () => {
  const chrome = fakeChrome()
  const setUp: string[] = []
  const tree = await startTree(chrome, async (target) => {
    setUp.push(target.sessionId)
  })
  chrome.emit(
    'Target.attachedToTarget',
    {
      sessionId: 'pre',
      targetInfo: { targetId: 't-pre', type: 'page', subtype: 'prerender', url: 'http://a.test/' },
    },
    'page',
  )
  await tree.settled()
  assert.deepEqual(setUp, ['pre'])
  assert.deepEqual(kinds(tree), ['page:page', 'pre:frame'])
})

test('a changed address is recorded', async () => {
  const chrome = fakeChrome()
  const tree = await startTree(chrome)
  chrome.attach('page', 'frame-1', 'iframe', 'about:blank')
  chrome.emit(
    'Target.targetInfoChanged',
    { targetInfo: { targetId: 't-frame-1', url: 'http://b.test/' } },
    'page',
  )
  assert.equal(tree.targets()[1]?.url, 'http://b.test/')
})

test('frames of the same process come from page events and a target is not counted twice', async () => {
  const chrome = fakeChrome()
  const tree = await startTree(chrome)
  chrome.attach('page', 'frame-1', 'iframe')
  chrome.emit('Page.frameAttached', { frameId: 'local', parentFrameId: 'top' }, 'page')
  chrome.emit(
    'Page.frameNavigated',
    { frame: { id: 'local', parentId: 'top', url: 'http://a.test/l' } },
    'page',
  )
  chrome.emit(
    'Page.frameNavigated',
    { frame: { id: 't-frame-1', url: 'http://b.test/' } },
    'frame-1',
  )
  assert.deepEqual(tree.localFrames(), [
    { frameId: 'local', parentFrameId: 'top', url: 'http://a.test/l', sessionId: 'page' },
  ])
  chrome.emit('Page.frameDetached', { frameId: 'local', reason: 'remove' }, 'page')
  assert.deepEqual(tree.localFrames(), [])
})

test('a page that starts more targets than the limit fails the capture', async () => {
  const chrome = fakeChrome()
  const tree = await startTree(chrome, async () => {}, 2)
  chrome.attach('page', 'f1', 'iframe')
  chrome.attach('page', 'f2', 'iframe')
  await assert.rejects(tree.settled(), { code: 'INVALID_INPUT' })
})

test('a context holds the capture page, and disposing it twice sends one command', async () => {
  const chrome = fakeChrome()
  const context = await createContext(chrome.client)
  const page = await openPage(chrome.client, context)
  assert.equal(page.session.sessionId, 'new')
  assert.deepEqual(chrome.sent[1]?.params, { url: 'about:blank', browserContextId: 'ctx' })
  await context.dispose()
  await context.dispose()
  assert.deepEqual(
    chrome.sent.map(({ method }) => method),
    [
      'Target.createBrowserContext',
      'Target.createTarget',
      'Target.attachToTarget',
      'Target.disposeBrowserContext',
    ],
  )
})

test('a failed disposal can be tried again', async () => {
  const chrome = fakeChrome()
  const context = await createContext(chrome.client)
  chrome.fail('Target.disposeBrowserContext')
  await assert.rejects(context.dispose(), { kind: 'command' })
  chrome.fail('nothing')
  await context.dispose()
  assert.equal(
    chrome.sent.filter(({ method }) => method === 'Target.disposeBrowserContext').length,
    2,
  )
})

test('disposing resolves when Chrome has left, and rejects for any other failure', async () => {
  const left = fakeChrome()
  const gone = await createContext(left.client)
  left.client.close()
  await gone.dispose()

  const refused = fakeChrome()
  const kept = await createContext(refused.client)
  refused.fail('Target.disposeBrowserContext')
  await assert.rejects(kept.dispose(), { kind: 'command' })
})

test('an answer without an id is a protocol failure', async () => {
  const chrome = fakeChrome()
  chrome.connection.onWrite = () => chrome.connection.receive({ id: 1, result: {} })
  await assert.rejects(createContext(chrome.client), { kind: 'protocol' })
})

test('waitingForDebugger is true while the setup runs and false after the resume', async () => {
  const chrome = fakeChrome()
  const seenBySetup: boolean[] = []
  const tree = await startTree(chrome, async (target) => {
    seenBySetup.push(target.waitingForDebugger)
  })
  chrome.attach('page', 'frame-1', 'iframe')
  await tree.settled()
  assert.deepEqual(seenBySetup, [true])
  assert.equal(tree.targets()[1]?.waitingForDebugger, false)
  assert.equal(tree.targets()[0]?.waitingForDebugger, false)
})

test('a target that attached unpaused says so to its setup', async () => {
  const chrome = fakeChrome()
  const seenBySetup: boolean[] = []
  const tree = await startTree(chrome, async (target) => {
    seenBySetup.push(target.waitingForDebugger)
  })
  chrome.attach('page', 'frame-1', 'iframe', undefined, { waitingForDebugger: false })
  await tree.settled()
  assert.deepEqual(seenBySetup, [false])
})

test('a target carries the frame that holds it', async () => {
  const chrome = fakeChrome()
  const tree = await startTree(chrome)
  chrome.attach('page', 'frame-1', 'iframe', undefined, { parentFrameId: 'top' })
  chrome.attach('page', 'frame-2', 'iframe')
  await tree.settled()
  assert.deepEqual(
    tree.targets().map((target) => target.parentFrameId),
    [undefined, 'top', undefined],
  )
})

test('a setup that is added runs after the first, for targets that attach later, until it is removed', async () => {
  const chrome = fakeChrome()
  const order: string[] = []
  const tree = await startTree(chrome, async (target) => {
    order.push(`first ${target.sessionId}`)
  })
  const remove = tree.addSetup(async (target) => {
    order.push(`added ${target.sessionId}`)
  })
  chrome.attach('page', 'frame-1', 'iframe')
  await tree.settled()
  remove()
  chrome.attach('page', 'frame-2', 'iframe')
  await tree.settled()
  assert.deepEqual(order, ['first frame-1', 'added frame-1', 'first frame-2'])
})

test('an added setup that throws fails the capture and leaves the target paused', async () => {
  const chrome = fakeChrome()
  const tree = await startTree(chrome)
  tree.addSetup(async () => {
    throw new Error('added setup broke')
  })
  chrome.attach('page', 'frame-1', 'iframe')
  await assert.rejects(tree.settled(), /added setup broke/)
  assert.ok(!chrome.methods().includes('Runtime.runIfWaitingForDebugger@frame-1'))
})

function prerenderedPage(chrome: Chrome) {
  chrome.emit(
    'Target.attachedToTarget',
    {
      sessionId: 'pre',
      targetInfo: { targetId: 't-pre', type: 'page', subtype: 'prerender', url: 'http://a.test/' },
      waitingForDebugger: true,
    },
    'page',
  )
}

test('a prerendered page that becomes the shown document is reported once', async () => {
  const chrome = fakeChrome()
  const shown: string[] = []
  const tree = await startTree(chrome, undefined, undefined, async (target) => {
    shown.push(target.sessionId)
  })
  prerenderedPage(chrome)
  await tree.settled()
  assert.deepEqual(shown, [], 'not yet: it is still a prerender')
  chrome.emit(
    'Target.targetInfoChanged',
    {
      targetInfo: { targetId: 't-pre', type: 'page', subtype: 'prerender', url: 'http://a.test/2' },
    },
    'page',
  )
  assert.deepEqual(shown, [], 'a change that keeps the subtype is not an activation')
  const activated = { targetInfo: { targetId: 't-pre', type: 'page', url: 'http://a.test/2' } }
  chrome.emit('Target.targetInfoChanged', activated, 'page')
  chrome.emit('Target.targetInfoChanged', activated, 'page')
  await tree.settled()
  assert.deepEqual(shown, ['pre'])
})

test('a prerendered page that is shown gets the viewport and nothing before', async () => {
  const chrome = fakeChrome()
  const settings = {
    javascript: true,
    viewport: { width: 640, height: 480, scale: 2 },
    userAgent: 'agent',
  }
  const tree = await startTree(
    chrome,
    (target) => applyPageSettings(target, settings),
    undefined,
    (target) => applyViewport(target, settings),
  )
  prerenderedPage(chrome)
  await tree.settled()
  const viewportCommands = () =>
    chrome.sent.filter(({ method }) => method === 'Emulation.setDeviceMetricsOverride')
  assert.equal(viewportCommands().length, 0)
  chrome.emit(
    'Target.targetInfoChanged',
    { targetInfo: { targetId: 't-pre', type: 'page', url: 'http://a.test/' } },
    'page',
  )
  await tree.settled()
  assert.deepEqual(
    viewportCommands().map(({ sessionId, params }) => [sessionId, params]),
    [['pre', { width: 640, height: 480, deviceScaleFactor: 2, mobile: false }]],
  )
})

test('a viewport that fails to apply to a shown prerender fails the capture', async () => {
  const chrome = fakeChrome()
  const tree = await startTree(chrome, undefined, undefined, async () => {
    throw new Error('viewport broke')
  })
  prerenderedPage(chrome)
  await tree.settled()
  chrome.emit(
    'Target.targetInfoChanged',
    { targetInfo: { targetId: 't-pre', type: 'page', url: 'http://a.test/' } },
    'page',
  )
  await assert.rejects(tree.settled(), /viewport broke/)
  assert.ok(tree.failed.aborted)
})
