import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CdpError, type CdpSession } from '../src/client.ts'
import { type PreparedTopFrame, prepareTopFrame, walkTopFrame } from '../src/driver.ts'
import { newCaptureNames } from '../src/world.ts'
import { contextGone, type VmSession, vmSession } from './vm-session.ts'

const URL_A = 'https://a.test/'
const WALK = {
  url: URL_A,
  records: [{ kind: 'frame', frame: 0, url: URL_A, compatMode: 'standards' }],
  losses: [],
  getters: 'isolated',
  flags: [],
}

const isHookCheck = (expression: string) => expression.includes('isFrozen')
const isKeep = (expression: string) => expression.includes("'the result is not text'")

/** A prepared capture whose world has context 7, and a page that holds `walk` and a frozen hook. */
function pageWith(
  walk: unknown = WALK,
  hookIsFrozen = true,
  extra: Parameters<typeof vmSession>[1] = {},
) {
  const names = newCaptureNames()
  const page = vmSession(
    {},
    {
      ...extra,
      rewrite: (expression) => {
        if (isHookCheck(expression)) return String(hookIsFrozen)
        if (isKeep(expression)) {
          const text = JSON.stringify(JSON.stringify(walk))
          const start = expression.indexOf('const text = ') + 'const text = '.length
          const end = expression.indexOf(';\n    if (typeof text')
          return `${expression.slice(0, start)}${text}${expression.slice(end)}`
        }
        return expression
      },
    },
  )
  const prepared: PreparedTopFrame = {
    names,
    world: { mainFrameId: 'main', current: () => 7, stop() {} },
    async release() {},
  }
  return { page, prepared }
}

const walked = (page: VmSession) => page.expressions.some(isKeep)

test('the walk of the document that was waited for comes back with its records', async () => {
  const { page, prepared } = pageWith()
  assert.deepEqual(await walkTopFrame(page.session, prepared, URL_A), WALK)
  assert.equal(page.holds(prepared.names.holder), false)
})

test('a second walk in the same world finds the same hook', async () => {
  const { page, prepared } = pageWith()
  assert.deepEqual(await walkTopFrame(page.session, prepared, URL_A), WALK)
  assert.deepEqual(await walkTopFrame(page.session, prepared, URL_A), WALK)
})

test('the walk asks for the hook that the capture named, and passes the limits on', async () => {
  const { page, prepared } = pageWith()
  await walkTopFrame(page.session, prepared, URL_A, { limits: { nodes: 5 } })
  const text = page.expressions.join('\n')
  assert.ok(text.includes(prepared.names.hook))
  assert.ok(text.includes('{\\"limits\\":{\\"nodes\\":5}}'))
})

test('a page with no frozen hook is hook-missing, and nothing is walked', async () => {
  const { page, prepared } = pageWith(WALK, false)
  await assert.rejects(walkTopFrame(page.session, prepared, URL_A), (error) => {
    assert.ok(error instanceof CdpError)
    assert.equal(error.kind, 'hook-missing')
    return true
  })
  assert.equal(walked(page), false)
})

test('a document at another address than the one waited for is NAVIGATION, with no records', async () => {
  const { page, prepared } = pageWith({ ...WALK, url: 'https://b.test/' })
  await assert.rejects(walkTopFrame(page.session, prepared, URL_A), {
    code: 'NAVIGATION',
    message: /navigated away/,
  })
})

test('a context that a navigation destroyed before the walk is NAVIGATION', async () => {
  const { page, prepared } = pageWith(WALK, true, {
    failOn: (expression) => (isKeep(expression) ? contextGone() : undefined),
  })
  await assert.rejects(walkTopFrame(page.session, prepared, URL_A), { code: 'NAVIGATION' })
})

test('a page that is lost or silent during the walk is NAVIGATION with a reason', async () => {
  for (const [error, reason] of [
    [new CdpError('detached', 'gone'), /lost/],
    [new CdpError('timeout', 'no reply'), /did not answer/],
  ] as const) {
    const { page, prepared } = pageWith(WALK, true, {
      failOn: (expression) => (isKeep(expression) ? error : undefined),
    })
    await assert.rejects(walkTopFrame(page.session, prepared, URL_A), {
      code: 'NAVIGATION',
      message: reason,
    })
  }
})

test('a crash during the walk ends it at once instead of waiting for a reply', async () => {
  const { page, prepared } = pageWith()
  const hangsAfterKeep = page.session.send.bind(page.session)
  page.session.send = (method, params, options) => {
    const { expression = '' } = (params ?? {}) as { expression?: string }
    if (!isKeep(expression)) return hangsAfterKeep(method, params, options)
    queueMicrotask(() => page.emit('Inspector.targetCrashed'))
    return new Promise((_, reject) =>
      options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
        once: true,
      }),
    )
  }
  await assert.rejects(walkTopFrame(page.session, prepared, URL_A), {
    code: 'NAVIGATION',
    message: /crashed/,
  })
})

test('the signal of the caller stops the walk with its own reason', async () => {
  const { page, prepared } = pageWith()
  const stop = new AbortController()
  stop.abort(new Error('stopped'))
  await assert.rejects(walkTopFrame(page.session, prepared, URL_A, { signal: stop.signal }), {
    message: 'stopped',
  })
})

test('an answer that is not a walk is a protocol failure', async () => {
  for (const walk of [null, 7, { url: URL_A }, { ...WALK, records: 'no' }, { ...WALK, url: 3 }]) {
    const { page, prepared } = pageWith(walk)
    await assert.rejects(walkTopFrame(page.session, prepared, URL_A), { kind: 'protocol' })
  }
})

test('a document that was loaded first gets a world of its own and the install script', async () => {
  const { page, prepared } = pageWith()
  const sent: Array<{ method: string; params: unknown }> = []
  const send = page.session.send.bind(page.session)
  page.session.send = (method, params, options) => {
    sent.push({ method, params })
    if (method === 'Page.createIsolatedWorld')
      return Promise.resolve({ executionContextId: 9 } as never)
    return send(method, params, options)
  }
  const noContext: PreparedTopFrame = {
    ...prepared,
    world: { ...prepared.world, current: () => undefined },
  }
  assert.deepEqual(await walkTopFrame(page.session, noContext, URL_A), WALK)
  const world = sent.find(({ method }) => method === 'Page.createIsolatedWorld')
  assert.deepEqual(world?.params, { frameId: 'main', worldName: prepared.names.world })
  const install = sent.find(({ params }) => JSON.stringify(params).includes('isolated-world'))
  assert.ok(install)
})

/** A page session that answers what `prepareTopFrame` asks, and keeps what it was sent. */
function recordingPage(mainFrameId = 'main') {
  const sent: Array<{
    method: string
    params: { worldName?: string; runImmediately?: boolean; source?: string } | undefined
  }> = []
  const listeners = new Set<(event: { method: string; params: unknown }) => void>()
  const session: CdpSession = {
    sessionId: 'page',
    on(listener) {
      listeners.add(listener as never)
      return () => listeners.delete(listener as never)
    },
    async send(method, params) {
      sent.push({ method, params })
      if (method === 'Page.getFrameTree')
        return { frameTree: { frame: { id: mainFrameId } } } as never
      if (method === 'Page.addScriptToEvaluateOnNewDocument')
        return { identifier: `script-${sent.length}` } as never
      return {} as never
    },
  }
  const emit = (method: string, params: unknown) => {
    for (const listener of [...listeners]) listener({ method, params })
  }
  return { session, sent, emit }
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

test('the world watch follows the main frame context of its own world only', async () => {
  const { session, emit } = recordingPage()
  const { names, world } = await prepareTopFrame(session)
  const created = (id: number, name: string, frameId: string) =>
    emit('Runtime.executionContextCreated', { context: { id, name, auxData: { frameId } } })
  created(1, 'other-world', 'main')
  created(2, names.world, 'child')
  assert.equal(world.current(), undefined)
  created(3, names.world, 'main')
  assert.equal(world.current(), 3)
  emit('Runtime.executionContextDestroyed', { executionContextId: 99 })
  assert.equal(world.current(), 3)
  emit('Runtime.executionContextDestroyed', { executionContextId: 3 })
  assert.equal(world.current(), undefined)
  created(4, names.world, 'main')
  emit('Runtime.executionContextsCleared', {})
  assert.equal(world.current(), undefined)
})

test('release removes the early script once and stops the watch', async () => {
  const { session, sent, emit } = recordingPage()
  const prepared = await prepareTopFrame(session)
  await prepared.release()
  await prepared.release()
  assert.equal(
    sent.filter(({ method }) => method === 'Page.removeScriptToEvaluateOnNewDocument').length,
    1,
  )
  emit('Runtime.executionContextCreated', {
    context: { id: 5, name: prepared.names.world, auxData: { frameId: 'main' } },
  })
  assert.equal(prepared.world.current(), undefined)
})
