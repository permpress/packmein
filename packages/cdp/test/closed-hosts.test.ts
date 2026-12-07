import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CdpError, type CdpSession } from '../src/client.ts'
import { closedRootLosses, countClosedHosts, countClosedRoots } from '../src/closed-hosts.ts'
import type { TargetKind, TargetTree } from '../src/targets.ts'

const root = (type: string, children: object[] = []) => ({ shadowRootType: type, children })
const element = (parts: object = {}) => ({ nodeType: 1, ...parts })

/** A session that answers `DOM.getDocument` with `document`, and keeps the parameters it was asked with. */
function sessionAnswering(document: unknown) {
  const asked: Array<{ method: string; params: unknown }> = []
  const session: CdpSession = {
    sessionId: 's',
    on: () => () => {},
    async send(method, params) {
      asked.push({ method, params })
      if (method === 'DOM.disable') return {} as never
      if (document instanceof Error) throw document
      return { root: document } as never
    },
  }
  return { session, asked }
}

function treeOf(...targets: Array<{ session: CdpSession; kind?: TargetKind; gone?: boolean }>) {
  return {
    targets: () =>
      targets.map(({ session, kind = 'frame', gone = false }) => ({
        kind,
        session,
        gone: gone ? AbortSignal.abort() : new AbortController().signal,
      })),
  } as unknown as TargetTree
}

test("only closed roots are counted: open roots and the browser's own are not", () => {
  const document = element({
    children: [
      element({ shadowRoots: [root('closed')] }),
      element({ shadowRoots: [root('open')] }),
      element({ shadowRoots: [root('user-agent')] }),
    ],
  })
  assert.equal(countClosedRoots(document), 1)
})

test('a closed root inside a closed root, in an open root, and in a frame of the process is counted', () => {
  const nested = root('closed', [element({ shadowRoots: [root('closed')] })])
  const inOpen = root('open', [element({ shadowRoots: [root('closed')] })])
  const frame = { nodeType: 9, children: [element({ shadowRoots: [root('closed')] })] }
  const document = element({
    children: [
      element({ shadowRoots: [nested] }),
      element({ shadowRoots: [inOpen] }),
      element({ contentDocument: frame }),
    ],
  })
  assert.equal(countClosedRoots(document), 4)
})

test('a page with no root has a count of 0', () => {
  assert.equal(countClosedRoots(element({ children: [element(), element()] })), 0)
})

test('hostile shapes are skipped, and a very deep or very wide page does not overflow', () => {
  let deep: object = element()
  for (let level = 0; level < 200_000; level += 1) deep = element({ children: [deep] })
  const wide = element({
    children: Array.from({ length: 300_000 }, () => element({ shadowRoots: [root('closed')] })),
  })
  assert.equal(countClosedRoots(deep), 0)
  assert.equal(countClosedRoots(wide), 300_000)
  const odd = element({
    children: [null, 7, 'x', { shadowRootType: 'closed' }],
    shadowRoots: 'closed',
  })
  assert.equal(countClosedRoots(odd), 1)
})

test('one DOM.getDocument per session asks for the whole tree and pierces roots', async () => {
  const { session, asked } = sessionAnswering(
    element({
      children: Array.from({ length: 10_000 }, () => element({ shadowRoots: [root('closed')] })),
    }),
  )
  assert.equal(await countClosedHosts(session), 10_000)
  assert.deepEqual(asked, [{ method: 'DOM.getDocument', params: { depth: -1, pierce: true } }])
})

test('a page with one closed root gets one loss that holds the count and no page text', async () => {
  const { session } = sessionAnswering(
    element({
      children: [element({ shadowRoots: [root('closed', [{ nodeValue: 'secret text' }])] })],
    }),
  )
  const losses = await closedRootLosses(treeOf({ session, kind: 'page' }))
  assert.deepEqual(losses, [
    {
      code: 'shadow-root-dropped',
      detail: 'shadow roots that could not be read, on 1 closed host',
    },
  ])
})

test('a page with only open roots has no loss', async () => {
  const { session } = sessionAnswering(element({ shadowRoots: [root('open')] }))
  assert.deepEqual(await closedRootLosses(treeOf({ session, kind: 'page' })), [])
})

test("a closed root in a frame of another process is counted through that frame's session, once", async () => {
  const top = sessionAnswering(element({ shadowRoots: [root('closed')] }))
  const frame = sessionAnswering(
    element({
      children: [
        element({ shadowRoots: [root('closed')] }),
        element({ shadowRoots: [root('closed')] }),
      ],
    }),
  )
  const worker = sessionAnswering(element({ shadowRoots: [root('closed')] }))
  const losses = await closedRootLosses(
    treeOf(
      { session: top.session, kind: 'page' },
      { session: frame.session },
      { session: worker.session, kind: 'worker' },
    ),
  )
  assert.equal(losses[0]?.detail, 'shadow roots that could not be read, on 3 closed hosts')
  assert.equal(worker.asked.length, 0)
})

test('a frame whose target is gone is not asked', async () => {
  const gone = sessionAnswering(new Error('would reject'))
  assert.deepEqual(await closedRootLosses(treeOf({ session: gone.session, gone: true })), [])
  assert.equal(gone.asked.length, 0)
})

test('a failing command, or an answer that is not a document, fails the count', async () => {
  const failing = sessionAnswering(new CdpError('command', 'no'))
  await assert.rejects(
    countClosedHosts(failing.session),
    (error: unknown) => error instanceof CdpError,
  )
  const odd = sessionAnswering(undefined)
  await assert.rejects(
    countClosedHosts(odd.session),
    (error: unknown) => error instanceof CdpError && error.kind === 'protocol',
  )
})

test('a frame whose command fails costs only itself; a failing page ends the capture', async () => {
  const page = sessionAnswering(element({ shadowRoots: [root('closed')] }))
  const broken = sessionAnswering(new CdpError('timeout', 'did not answer'))
  const losses = await closedRootLosses(
    treeOf({ session: page.session, kind: 'page' }, { session: broken.session }),
  )
  assert.equal(losses[0]?.detail, 'shadow roots that could not be read, on 1 closed host')
  await assert.rejects(
    closedRootLosses(treeOf({ session: broken.session, kind: 'page' }, { session: page.session })),
    (error: unknown) => error instanceof CdpError && error.kind === 'timeout',
  )
})

test('the DOM agent is switched off after each count, also when the count failed', async () => {
  const counted = sessionAnswering(element())
  const failing = sessionAnswering(new CdpError('command', 'no'))
  await closedRootLosses(
    treeOf({ session: counted.session, kind: 'page' }, { session: failing.session }),
  )
  for (const { asked } of [counted, failing]) {
    assert.deepEqual(
      asked.map(({ method }) => method),
      ['DOM.getDocument', 'DOM.disable'],
    )
  }
})

test("an abort ends the count with the signal's reason", async () => {
  const page = sessionAnswering(element())
  const reason = new Error('stopped')
  await assert.rejects(
    closedRootLosses(treeOf({ session: page.session, kind: 'page' }), {
      signal: AbortSignal.abort(reason),
    }),
    (error: unknown) => error === reason,
  )
})
