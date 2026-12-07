import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CaptureRecord } from '@packmein/core'
import { CdpError, type CdpSession } from '../src/client.ts'
import { prepareTopFrame } from '../src/driver.ts'
import {
  type BrowserFrame,
  type FrameEnv,
  readChildFrames,
  type WalkedFrame,
  walkFrame,
} from '../src/frames.ts'
import type { Target, TargetTree } from '../src/targets.ts'
import type { FramePlace, FrameWalk } from '../src/walk-answer.ts'
import { TEXT_START } from '../src/walk-read.ts'
import { newCaptureNames } from '../src/world.ts'

/** What a frame's walk says; the page's own answer to the walk expression. */
const walkOf = (parts: Partial<FrameWalk> = {}, text = 'text'): FrameWalk => ({
  url: 'https://frame.test/',
  records: [
    { kind: 'frame', frame: 0, url: 'https://frame.test/', compatMode: 'standards' },
    {
      kind: 'nodes',
      frame: 0,
      ops: [{ op: 'text', id: 1, parent: 0, text }],
    },
  ],
  losses: [],
  getters: 'isolated',
  shadowRoots: 'open-only',
  flags: [],
  resourceRequests: [],
  frameRequests: [],
  firstFreeFrame: 1,
  ownerPlaces: [],
  ...parts,
})

interface FakeFrame {
  /** What the walk answers, or a function for a walk that fails. */
  walk: FrameWalk | (() => FrameWalk | Error)
  /** The frames of the browser below this one in its process, as `Page.getFrameTree` shows them. */
  below?: Array<{ id: string; children?: string[] }>
  loaders?: string[]
  readyState?: string
  /** Owners that resolve; other frames have none. */
  owners?: readonly string[]
  /** Replaces the sending of one method. */
  override?: (method: string, params: unknown) => unknown
}

/** A session whose answers come from `frame`; a call that never answers ends with its signal, as Chrome's would. */
function fakeSession(id: string, frame: FakeFrame) {
  const expressions: string[] = []
  const methods: string[] = []
  let text = ''
  let loaderReads = 0
  const session: CdpSession = {
    sessionId: id,
    on: () => () => {},
    async send(method, params, options) {
      methods.push(method)
      if (options?.signal?.aborted) throw options.signal.reason
      const custom = frame.override?.(method, params)
      if (custom !== undefined) {
        const stopped = new Promise<never>((_, reject) => {
          options?.signal?.addEventListener('abort', () => reject(options.signal?.reason))
        })
        return (await Promise.race([custom, stopped])) as never
      }
      const { expression = '' } = (params ?? {}) as { expression?: string }
      switch (method) {
        case 'Page.getFrameTree': {
          const loaders = frame.loaders ?? ['loader']
          const loaderId = loaders[Math.min(loaderReads++, loaders.length - 1)]
          const nodes = frame.below ?? []
          const tree = (frameId: string): object => ({
            frame: { id: frameId, loaderId },
            childFrames: (nodes.find((node) => node.id === frameId)?.children ?? []).map(tree),
          })
          return { frameTree: tree(`frame-of-${id}`) } as never
        }
        case 'Page.addScriptToEvaluateOnNewDocument':
          return { identifier: `script-of-${id}` } as never
        case 'Page.createIsolatedWorld':
          return { executionContextId: 7 } as never
        case 'DOM.getFrameOwner': {
          const { frameId } = params as { frameId: string }
          if (!(frame.owners ?? []).includes(frameId)) {
            throw new CdpError('command', 'Frame with the given id does not belong to the target.')
          }
          return { backendNodeId: 1 } as never
        }
        case 'DOM.resolveNode':
          return { object: { objectId: `object-${methods.length}` } } as never
        case 'Runtime.evaluate': {
          expressions.push(expression)
          if (expression.includes(TEXT_START)) {
            const answer = typeof frame.walk === 'function' ? frame.walk() : frame.walk
            if (answer instanceof Error) throw answer
            text = JSON.stringify(answer)
            return { result: { value: text.length } } as never
          }
          if (expression.includes('text.slice')) {
            return { result: { value: { piece: text, end: text.length } } } as never
          }
          if (expression === 'document.readyState') {
            return { result: { value: frame.readyState ?? 'complete' } } as never
          }
          return { result: { value: true } } as never
        }
        default:
          return {} as never
      }
    },
  }
  return { session, expressions, methods }
}

const environment = (): FrameEnv => ({
  names: newCaptureNames(),
  tree: { targets: () => [] as Target[] } as unknown as TargetTree,
  lateTargets: new Set(),
})

const frameOn = (session: CdpSession, extra: Partial<BrowserFrame> = {}): BrowserFrame => ({
  frameId: `frame-of-${session.sessionId}`,
  session,
  gone: undefined,
  level: 1,
  setUpLate: false,
  ...extra,
})

/** A top frame's walk that asks for the frames of `places`, in order, and the browser frames that hold them. */
function topOf(
  places: Array<[FramePlace, BrowserFrame | undefined]>,
  topParts: Partial<FrameWalk> = {},
): WalkedFrame {
  const walk = walkOf({
    frameRequests: places.map(([place], at) => ({ frame: at + 1, url: '', ...place })),
    firstFreeFrame: places.length + 1,
    ...topParts,
  })
  const placed = places.flatMap(([place, frame]) => (frame === undefined ? [] : [{ place, frame }]))
  return { walk, placed, readyState: undefined, hookInstalledNow: false }
}

const frameRecords = (records: readonly CaptureRecord[]) =>
  records.flatMap((record) => (record.kind === 'frame' ? [record.frame] : []))

const textsOf = (records: readonly CaptureRecord[], frame: number) =>
  records.flatMap((record) =>
    record.kind === 'nodes' && record.frame === frame
      ? record.ops.flatMap((op) => (op.op === 'text' ? [op.text] : []))
      : [],
  )

test('each request is read in the frame that holds its iframe, whatever the order of the frames', async () => {
  const first = fakeSession('first', { walk: walkOf({}, 'first text') })
  const second = fakeSession('second', { walk: walkOf({}, 'second text') })
  const top = topOf([
    [{ parent: 0, index: 0 }, frameOn(second.session)],
    [{ parent: 0, index: 1 }, frameOn(first.session)],
  ])
  const { records, losses } = await readChildFrames(top, { env: environment() })
  assert.deepEqual(losses, [])
  assert.deepEqual(frameRecords(records), [1, 2])
  assert.deepEqual(textsOf(records, 1), ['first text'.replace('first', 'second')])
  assert.deepEqual(textsOf(records, 2), ['first text'])
})

test("a frame's resource requests come back under the frame ids of the capture", async () => {
  const image = {
    handle: 'https://a.test/i.png',
    url: 'https://a.test/i.png',
    kind: 'image' as const,
  }
  const top = topOf([
    [
      { parent: 0, index: 0 },
      frameOn(
        fakeSession('a', {
          walk: walkOf({ resourceRequests: [{ ...image, frame: 0, loaded: true }] }),
        }).session,
      ),
    ],
  ])
  const { resourceRequests } = await readChildFrames(top, { env: environment() })
  assert.deepEqual(resourceRequests, [{ ...image, frame: 1, loaded: true }])
})

test('the frames inside a frame take ids that no other frame uses', async () => {
  const nested: FrameWalk = walkOf({
    records: [
      { kind: 'frame', frame: 0, url: 'https://a.test/', compatMode: 'standards' },
      {
        kind: 'nodes',
        frame: 0,
        ops: [
          {
            op: 'element',
            id: 1,
            parent: 0,
            namespace: 'html',
            name: 'iframe',
            attributes: [],
            childFrame: 1,
          },
        ],
      },
      { kind: 'frame', frame: 1, url: 'about:srcdoc', compatMode: 'standards' },
      { kind: 'nodes', frame: 1, ops: [{ op: 'text', id: 1, parent: 0, text: 'inside' }] },
    ],
    firstFreeFrame: 2,
  })
  const a = fakeSession('a', { walk: nested })
  const b = fakeSession('b', { walk: walkOf({}, 'b text') })
  const top = topOf([
    [{ parent: 0, index: 0 }, frameOn(a.session)],
    [{ parent: 0, index: 1 }, frameOn(b.session)],
  ])
  const { records } = await readChildFrames(top, { env: environment() })
  // The top asked for frames 1 and 2, and the one inside frame 1 comes after them.
  assert.deepEqual(frameRecords(records), [1, 3, 2])
  const link = records.flatMap((record) =>
    record.kind === 'nodes' && record.frame === 1
      ? record.ops.flatMap((op) => (op.op === 'element' ? [op.childFrame] : []))
      : [],
  )
  assert.deepEqual(link, [3])
  assert.deepEqual(textsOf(records, 3), ['inside'])
  assert.deepEqual(textsOf(records, 2), ['b text'])
})

test('a request that no frame of the browser holds costs that frame only', async () => {
  const kept = fakeSession('kept', { walk: walkOf({}, 'kept') })
  const top = topOf([
    [{ parent: 0, index: 0 }, undefined],
    [{ parent: 0, index: 1 }, frameOn(kept.session)],
  ])
  const { records, losses } = await readChildFrames(top, { env: environment() })
  assert.deepEqual(losses, [
    { code: 'frame-unreadable', detail: 'frame 1: no frame of the browser holds this iframe' },
  ])
  assert.deepEqual(frameRecords(records), [2])
})

const iframeOp = (childFrame: number) => ({
  op: 'element' as const,
  id: 1,
  parent: 0,
  namespace: 'html' as const,
  name: 'iframe',
  attributes: [],
  childFrame,
})

/** The target that `tree.targets()` lists for a frame in a process of its own. */
const targetOf = (frame: BrowserFrame, parentFrameId: string): Target =>
  ({
    kind: 'frame',
    targetId: frame.frameId,
    parentFrameId,
    session: frame.session,
    gone: frame.gone ?? new AbortController().signal,
  }) as unknown as Target

test("a frame below a frame in another process is placed by that frame's own walk and read in its own session", async () => {
  const inner = fakeSession('inner', { walk: walkOf({}, 'inner text') })
  const innerFrame = frameOn(inner.session, { level: 2 })
  const middle = fakeSession('middle', {
    owners: [innerFrame.frameId as string],
    walk: walkOf({
      frameRequests: [{ frame: 1, url: '', parent: 0, index: 0 }],
      firstFreeFrame: 2,
      ownerPlaces: [{ parent: 0, index: 0 }],
      records: [
        { kind: 'frame', frame: 0, url: 'https://middle.test/', compatMode: 'standards' },
        { kind: 'nodes', frame: 0, ops: [iframeOp(1)] },
      ],
    }),
  })
  const middleFrame = frameOn(middle.session)
  const env: FrameEnv = {
    ...environment(),
    tree: {
      targets: () => [targetOf(innerFrame, middleFrame.frameId as string)],
    } as unknown as TargetTree,
  }
  const { records, losses } = await readChildFrames(
    topOf([[{ parent: 0, index: 0 }, middleFrame]]),
    { env },
  )
  assert.deepEqual(losses, [])
  assert.deepEqual(frameRecords(records), [1, 2])
  assert.deepEqual(textsOf(records, 2), ['inner text'])
  assert.ok(middle.methods.includes('DOM.getFrameOwner'))
  assert.ok(inner.methods.includes('Page.createIsolatedWorld'))
  assert.ok(!middle.expressions.some((expression) => expression.includes('inner text')))
})

test('a frame that is gone while it is read costs that frame, and the next one is read', async () => {
  const gone = new AbortController()
  const crashed = fakeSession('crashed', {
    walk: walkOf(),
    override: (method) =>
      method === 'Page.getFrameTree'
        ? new Promise((_, reject) => {
            gone.signal.addEventListener('abort', () => reject(gone.signal.reason))
          })
        : undefined,
  })
  const next = fakeSession('next', { walk: walkOf({}, 'next text') })
  const reading = readChildFrames(
    topOf([
      [{ parent: 0, index: 0 }, frameOn(crashed.session, { gone: gone.signal })],
      [{ parent: 0, index: 1 }, frameOn(next.session)],
    ]),
    { env: environment() },
  )
  gone.abort(new CdpError('detached', 'the target crashed'))
  const { records, losses } = await reading
  assert.deepEqual(losses, [
    { code: 'frame-unreadable', detail: 'frame 1: its process ended or crashed while it was read' },
  ])
  assert.deepEqual(textsOf(records, 2), ['next text'])
})

test('a frame that never answers is given up after the time limit of one read', async () => {
  const silent = fakeSession('silent', {
    walk: walkOf(),
    override: (method) => (method === 'Page.getFrameTree' ? new Promise(() => {}) : undefined),
  })
  const next = fakeSession('next', { walk: walkOf({}, 'next text') })
  const started = performance.now()
  const { records, losses } = await readChildFrames(
    topOf([
      [{ parent: 0, index: 0 }, frameOn(silent.session)],
      [{ parent: 0, index: 1 }, frameOn(next.session)],
    ]),
    { env: environment(), frameReadMs: 50 },
  )
  assert.ok(performance.now() - started < 5_000)
  assert.deepEqual(losses, [
    { code: 'frame-unreadable', detail: 'frame 1: it did not answer within 50 ms' },
  ])
  assert.deepEqual(textsOf(records, 2), ['next text'])
})

test('a frame that breaks a record limit is a content loss of its own and the rest is kept', async () => {
  const over = fakeSession('over', {
    walk: () =>
      ({ failure: { code: 'INVALID_INPUT', message: 'the text of node 4 is too long' } }) as never,
  })
  const next = fakeSession('next', { walk: walkOf({}, 'next text') })
  const { records, losses } = await readChildFrames(
    topOf([
      [{ parent: 0, index: 0 }, frameOn(over.session)],
      [{ parent: 0, index: 1 }, frameOn(next.session)],
    ]),
    { env: environment() },
  )
  assert.deepEqual(losses, [
    { code: 'frame-over-limit', detail: 'frame 1: the text of node 4 is too long' },
  ])
  assert.deepEqual(frameRecords(records), [2])
})

test('a frame that was set up late, or is still loading, says so', async () => {
  const late = fakeSession('late', { walk: walkOf(), readyState: 'loading' })
  const { losses } = await readChildFrames(
    topOf([[{ parent: 0, index: 0 }, frameOn(late.session, { setUpLate: true })]]),
    { env: environment() },
  )
  assert.deepEqual(losses, [
    {
      code: 'getters-unverified',
      detail: 'frame 1: set up late: its first scripts may have run before the copy took over',
    },
    { code: 'wait-timed-out', detail: 'frame 1: loaded late: read as it stood' },
  ])
})

test('a frame the early script never reached gets its hook then, and is reported', async () => {
  let walks = 0
  const bare = fakeSession('bare', {
    walk: () => {
      walks += 1
      return walks === 1
        ? new CdpError('protocol', 'the script threw in the page: Error: packmein-hook-missing')
        : walkOf({}, 'bare text')
    },
  })
  const { records, losses } = await readChildFrames(
    topOf([[{ parent: 0, index: 0 }, frameOn(bare.session)]]),
    { env: environment() },
  )
  assert.deepEqual(textsOf(records, 1), ['bare text'])
  assert.deepEqual(codes(losses), ['getters-unverified'])
  assert.ok(bare.expressions.some((expression) => expression.startsWith('((PACKMEIN_MODE')))
})

test('a frame without a hook even after the install is unreadable', async () => {
  const bare = fakeSession('bare', {
    walk: () =>
      new CdpError('protocol', 'the script threw in the page: Error: packmein-hook-missing'),
  })
  const { records, losses } = await readChildFrames(
    topOf([[{ parent: 0, index: 0 }, frameOn(bare.session)]]),
    { env: environment() },
  )
  assert.deepEqual(losses, [
    { code: 'frame-unreadable', detail: 'frame 1: the early script did not run in it' },
  ])
  assert.deepEqual(frameRecords(records), [])
})

test("Chrome's error page in a frame is not copied", async () => {
  const failed = fakeSession('failed', {
    walk: walkOf({ url: 'chrome-error://chromewebdata/' }, "This site can't be reached"),
  })
  const { records, losses } = await readChildFrames(
    topOf([[{ parent: 0, index: 0 }, frameOn(failed.session)]]),
    { env: environment() },
  )
  assert.equal(codes(losses).join(), 'frame-unreadable')
  assert.deepEqual(records, [])
})

test('a frame that shows only its first empty document, though it has an address, is not copied', async () => {
  const empty = fakeSession('empty', { walk: walkOf({ url: 'about:blank' }) })
  const top = topOf([[{ parent: 0, index: 0 }, frameOn(empty.session)]])
  const withAddress = { ...top.walk.frameRequests[0], url: 'https://slow.test/' }
  const { records, losses } = await readChildFrames(
    { ...top, walk: { ...top.walk, frameRequests: [withAddress as never] } },
    { env: environment() },
  )
  assert.equal(codes(losses).join(), 'frame-unreadable')
  assert.match(losses[0]?.detail ?? '', /had not loaded/)
  assert.deepEqual(records, [])
})

test('a frame is walked with the nodes and the depth that the capture has left', async () => {
  const child = fakeSession('child', { walk: walkOf({}, 'text') })
  const top = topOf([[{ parent: 0, index: 0 }, frameOn(child.session, { level: 3 })]])
  // The top's own walk holds one node.
  await readChildFrames(top, { env: environment(), limits: { nodes: 100, frameDepth: 5 } })
  const walkExpression =
    child.expressions.find((expression) => expression.includes(TEXT_START)) ?? ''
  assert.ok(
    walkExpression.includes('{\\"limits\\":{\\"nodes\\":99,\\"frameDepth\\":2}}'),
    walkExpression,
  )
})

test('an abort ends the read', async () => {
  const silent = () =>
    fakeSession('silent', {
      walk: walkOf(),
      override: (method) => (method === 'Page.getFrameTree' ? new Promise(() => {}) : undefined),
    })
  const stop = new AbortController()
  const aborted = readChildFrames(topOf([[{ parent: 0, index: 0 }, frameOn(silent().session)]]), {
    env: environment(),
    signal: stop.signal,
  })
  stop.abort(new Error('stopped'))
  await assert.rejects(aborted, /stopped/)
})

test('the deadline of the capture costs the frames it cuts off, not the frames already read', async () => {
  const silent = fakeSession('silent', {
    walk: walkOf(),
    override: (method) => (method === 'Page.getFrameTree' ? new Promise(() => {}) : undefined),
  })
  const { losses } = await readChildFrames(
    topOf([
      [{ parent: 0, index: 0 }, frameOn(silent.session)],
      [{ parent: 0, index: 1 }, frameOn(silent.session)],
    ]),
    { env: environment(), deadlineAt: performance.now() + 30 },
  )
  assert.deepEqual(
    losses.map(({ code }) => code),
    ['frame-unreadable', 'frame-unreadable'],
  )
  assert.match(losses[1]?.detail ?? '', /time limit/)
})

test('a frame that navigates while its world is made is not read', async () => {
  const moving = fakeSession('moving', { walk: walkOf(), loaders: ['one', 'two'] })
  const { records, losses } = await readChildFrames(
    topOf([[{ parent: 0, index: 0 }, frameOn(moving.session)]]),
    { env: environment() },
  )
  assert.equal(losses[0]?.code, 'frame-unreadable')
  assert.match(losses[0]?.detail ?? '', /navigated/)
  assert.deepEqual(records, [])
})

test('walking a frame places the iframes whose owners the browser can resolve, and no others', async () => {
  const first = fakeSession('first', { walk: walkOf() })
  const second = fakeSession('second', { walk: walkOf() })
  const third = fakeSession('third', { walk: walkOf() })
  const frames = [first, second, third].map(({ session }) => frameOn(session, { level: 1 }))
  const parent = fakeSession('parent', {
    // The second frame has no owner in this process.
    owners: [frames[0]?.frameId as string, frames[2]?.frameId as string],
    walk: walkOf({
      ownerPlaces: [
        { parent: 0, index: 4 },
        { parent: 2, index: 0 },
      ],
    }),
  })
  const parentFrame = frameOn(parent.session, { level: 0 })
  const env: FrameEnv = {
    ...environment(),
    tree: {
      targets: () => frames.map((frame) => targetOf(frame, parentFrame.frameId as string)),
    } as unknown as TargetTree,
  }
  const walked = await walkFrame(parentFrame, env, { optionsJson: '{}' })
  assert.deepEqual(
    walked.placed.map(({ place, frame }) => [place, frame.frameId]),
    [
      [{ parent: 0, index: 4 }, frames[0]?.frameId],
      [{ parent: 2, index: 0 }, frames[2]?.frameId],
    ],
  )
  const asked = parent.expressions.find((expression) => expression.includes(TEXT_START)) ?? ''
  assert.ok(asked.includes(`globalThis[${JSON.stringify(env.names.owners)}]`))
  // The held elements and their name are let go after the walk.
  assert.ok(parent.methods.includes('Runtime.releaseObjectGroup'))
  assert.ok(
    parent.expressions.some((expression) =>
      expression.includes(`delete globalThis[${JSON.stringify(env.names.owners)}]`),
    ),
  )
})

test('a walk with no frame to place passes no owners', async () => {
  const lone = fakeSession('lone', { walk: walkOf() })
  const env = environment()
  await walkFrame(frameOn(lone.session, { level: 0 }), env, { optionsJson: '{}' })
  const asked = lone.expressions.find((expression) => expression.includes(TEXT_START)) ?? ''
  assert.ok(!asked.includes(env.names.owners))
  assert.ok(!lone.methods.includes('Runtime.callFunctionOn'))
})

test('the setup of a frame target registers the early script, and the target is late when Chrome was not holding it', async () => {
  const page = fakeSession('page', { walk: walkOf() })
  const setups: Array<(target: Target) => Promise<void>> = []
  const tree = {
    addSetup(setup: (target: Target) => Promise<void>) {
      setups.push(setup)
      return () => setups.splice(setups.indexOf(setup), 1)
    },
  } as unknown as TargetTree
  const prepared = await prepareTopFrame(page.session, undefined, tree)
  const paused = fakeSession('paused', { walk: walkOf() })
  const unpaused = fakeSession('unpaused', { walk: walkOf() })
  const worker = fakeSession('worker', { walk: walkOf() })
  const target = (kind: string, id: string, session: CdpSession, waitingForDebugger: boolean) =>
    ({ kind, targetId: id, session, waitingForDebugger }) as unknown as Target
  const [setUp] = setups
  assert.ok(setUp)
  await setUp(target('frame', 'paused-id', paused.session, true))
  await setUp(target('frame', 'unpaused-id', unpaused.session, false))
  await setUp(target('worker', 'worker-id', worker.session, true))
  assert.deepEqual([...prepared.lateTargets], ['unpaused-id'])
  assert.ok(paused.methods.includes('Page.enable'))
  assert.ok(paused.methods.includes('Page.addScriptToEvaluateOnNewDocument'))
  assert.deepEqual(worker.methods, [], 'a worker gets nothing')
  await prepared.release()
  assert.ok(paused.methods.includes('Page.removeScriptToEvaluateOnNewDocument'))
  assert.ok(unpaused.methods.includes('Page.removeScriptToEvaluateOnNewDocument'))
  assert.equal(setups.length, 0, 'releasing the capture stops the setup')
})

const codes = (losses: readonly { code: string }[]) => losses.map(({ code }) => code)
