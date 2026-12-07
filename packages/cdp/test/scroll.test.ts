import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CdpError } from '../src/client.ts'
import {
  DEFAULT_MAX_STEPS,
  type ScrollOptions,
  type ScrollResult,
  type ScrollTab,
  STEP_DWELL_MS,
  STEP_LIMIT_MS,
  scrollThrough,
} from '../src/scroll.ts'
import { FakeClock, settle } from './fake-clock.ts'

const VIEWPORT = 800

interface FakePageOptions {
  contentHeight: number
  /** Called after each wheel event that scrolled down, with the step's number; may change the page. */
  onStep?: (page: PageState, step: number) => void
  /** Called after every wheel event, up or down; may move the page. */
  afterWheel?: (page: PageState) => void
  /** Chrome never answers a wheel event. */
  wheelHangs?: boolean
  /** Chrome answers the focus command with an error. */
  focusRefused?: boolean
  /** Chrome never answers the wheel events for which this is true. */
  hangOnWheel?: (deltaY: number) => boolean
  /** Chrome's answer to `Page.getLayoutMetrics`, if it should be wrong. */
  rawMetrics?: unknown
  /** Whether the network is ever quiet. */
  quiet?: 'at once' | 'never'
}

interface PageState {
  contentHeight: number
  offsetY: number
}

/** A page that scrolls as Chrome's does: a wheel event moves the offset, which stops at both ends. */
function fakePage(options: FakePageOptions) {
  const state: PageState = { contentHeight: options.contentHeight, offsetY: 0 }
  const wheels: number[] = []
  const focus: boolean[] = []
  let down = 0
  const metrics = () =>
    Object.hasOwn(options, 'rawMetrics')
      ? options.rawMetrics
      : {
          cssContentSize: { width: 1280, height: state.contentHeight },
          cssLayoutViewport: { clientWidth: 1280, clientHeight: VIEWPORT, pageY: state.offsetY },
        }
  const tab: ScrollTab = {
    page: {
      session: {
        async send(method: string, params?: object, sendOptions?: { signal?: AbortSignal }) {
          sendOptions?.signal?.throwIfAborted()
          if (method === 'Page.getLayoutMetrics') return metrics() as never
          if (method === 'Emulation.setFocusEmulationEnabled') {
            focus.push((params as { enabled: boolean }).enabled)
            if (options.focusRefused) throw new CdpError('command', 'not allowed')
            return {} as never
          }
          assert.equal(method, 'Input.dispatchMouseEvent')
          const { type, deltaY, x, y } = params as {
            type: string
            deltaY: number
            x: number
            y: number
          }
          assert.deepEqual([type, x, y], ['mouseWheel', 640, 400])
          wheels.push(deltaY)
          if (options.wheelHangs || options.hangOnWheel?.(deltaY))
            throw new CdpError('timeout', 'Input.dispatchMouseEvent got no reply')
          const max = Math.max(0, state.contentHeight - VIEWPORT)
          state.offsetY = Math.min(max, Math.max(0, state.offsetY + deltaY))
          if (deltaY > 0) {
            down += 1
            options.onStep?.(state, down)
          }
          options.afterWheel?.(state)
          return {} as never
        },
      },
    },
    table: {
      whenQuiet: (_quietMs, signal) =>
        options.quiet === 'never'
          ? new Promise<void>((_, reject) =>
              signal?.addEventListener('abort', () => reject(signal.reason), { once: true }),
            )
          : Promise.resolve(),
    },
  }
  return { tab, state, wheels, focus }
}

/** Runs `scrollThrough` on a fake clock, moving time on whenever the scroll waits for it. */
async function run(
  page: ReturnType<typeof fakePage>,
  options: ScrollOptions = {},
): Promise<ScrollResult> {
  const clock = new FakeClock()
  const result = scrollThrough(page.tab, { ...options, clock })
  let done = false
  const finish = () => {
    done = true
  }
  result.then(finish, finish)
  for (let tick = 0; !done && tick < 2_000; tick += 1) await clock.advance(STEP_DWELL_MS)
  assert.ok(done, 'scrollThrough did not finish')
  return result
}

test('a page no taller than the viewport is left alone: no wheel event, nothing to restore', async () => {
  const page = fakePage({ contentHeight: VIEWPORT })
  assert.deepEqual(await run(page), { stopReason: 'fits', steps: 0, restored: true })
  assert.deepEqual(page.wheels, [])
})

test('a tall page is scrolled one viewport at a time to its bottom, then put back', async () => {
  const page = fakePage({ contentHeight: 2_400 })
  const result = await run(page)
  assert.deepEqual(result, { stopReason: 'bottom', steps: 2, restored: true })
  assert.deepEqual(page.wheels, [800, 800, -1_600])
  assert.equal(page.state.offsetY, 0)
})

test('a page that grows at the bottom is followed until it stops growing', async () => {
  const page = fakePage({
    contentHeight: 1_600,
    onStep: (state, step) => {
      if (step <= 2) state.contentHeight += 800
    },
  })
  const result = await run(page)
  assert.equal(result.stopReason, 'bottom')
  assert.equal(result.steps, 3)
  assert.equal(page.state.offsetY, 0)
})

test('an endless feed stops at maxSteps with scroll-limit, and the page is restored', async () => {
  const page = fakePage({
    contentHeight: 1_600,
    onStep: (state) => {
      state.contentHeight += 800
    },
  })
  const result = await run(page, { maxSteps: 5 })
  assert.deepEqual(result, { stopReason: 'scroll-limit', steps: 5, restored: true })
  assert.equal(page.wheels.filter((delta) => delta > 0).length, 5)
})

test('the default is 40 steps', async () => {
  const page = fakePage({
    contentHeight: 1_600,
    onStep: (state) => {
      state.contentHeight += 800
    },
  })
  assert.equal(DEFAULT_MAX_STEPS, 40)
  assert.equal((await run(page)).steps, 40)
})

test('scrollMs ends the scroll by the clock, with the page restored', async () => {
  const page = fakePage({
    contentHeight: 1_600,
    onStep: (state) => {
      state.contentHeight += 800
    },
  })
  // Each step takes the dwell of 100 ms, as the network is quiet at once.
  const result = await run(page, { scrollMs: 500, maxSteps: 40 })
  assert.equal(result.stopReason, 'scroll-limit')
  assert.equal(result.steps, 5)
  assert.equal(result.restored, true)
})

test('a network that is never quiet waits only the step limit for each step', async () => {
  const page = fakePage({ contentHeight: 1_600, quiet: 'never' })
  const clock = new FakeClock()
  const pending = scrollThrough(page.tab, { clock })
  await settle()
  await clock.advance(STEP_DWELL_MS + STEP_LIMIT_MS - 1)
  assert.equal(page.wheels.length, 1)
  // The step gives up at its limit, not later: the restore's wheel follows at once.
  await clock.advance(1)
  await settle()
  assert.equal(page.wheels.length, 2)
  let finished = false
  const finish = () => {
    finished = true
  }
  pending.then(finish, finish)
  for (let at = 0; !finished && at < 100; at += 1) await clock.advance(STEP_LIMIT_MS)
  assert.ok(finished, 'scrollThrough did not finish')
  assert.equal((await pending).stopReason, 'bottom')
})

test('a page that scrolls itself back to the top ends at the bound and does not crash', async () => {
  const page = fakePage({
    contentHeight: 4_000,
    onStep: (state) => {
      state.offsetY = 0
      state.contentHeight += 10
    },
  })
  // It grows a little each time, so it is not stuck; only the bound ends it.
  const result = await run(page, { maxSteps: 6 })
  assert.deepEqual(result, { stopReason: 'scroll-limit', steps: 6, restored: true })
})

test('the capture deadline ends the scroll before scrollMs does', async () => {
  const page = fakePage({
    contentHeight: 1_600,
    onStep: (state) => {
      state.contentHeight += 800
    },
  })
  const result = await run(page, { deadlineAt: 250 })
  assert.equal(result.stopReason, 'scroll-limit')
  assert.equal(result.steps, 2)
})

test('a page that began scrolled is put back at its own offset, not at 0', async () => {
  const page = fakePage({ contentHeight: 3_200 })
  page.state.offsetY = 600
  const result = await run(page)
  assert.equal(result.restored, true)
  assert.equal(page.state.offsetY, 600)
})

test('a page that will not go back reports restored: false after three tries', async () => {
  // Whatever the wheel does, the page jumps to the bottom.
  const page = fakePage({ contentHeight: 1_600, afterWheel: (state) => (state.offsetY = 800) })
  const result = await run(page)
  assert.equal(result.restored, false)
  assert.equal(page.wheels.filter((delta) => delta < 0).length, 3)
})

test('Chrome answering with sizes that are not usable ends the scroll, and nothing is sent', async () => {
  for (const rawMetrics of [
    undefined,
    {},
    { cssContentSize: { height: '9' }, cssLayoutViewport: {} },
    {
      cssContentSize: { height: Number.NaN },
      cssLayoutViewport: { clientWidth: 1, clientHeight: 1, pageY: 0 },
    },
    {
      cssContentSize: { height: 10 },
      cssLayoutViewport: { clientWidth: 1, clientHeight: 1, pageY: -1 },
    },
    {
      cssContentSize: { height: 10 },
      cssLayoutViewport: { clientWidth: 1, clientHeight: 0, pageY: 0 },
    },
  ]) {
    const page = fakePage({ contentHeight: 2_000, rawMetrics })
    assert.deepEqual(await run(page), { stopReason: 'scroll-limit', steps: 0, restored: false })
    assert.deepEqual(page.wheels, [])
    assert.deepEqual(page.focus, [true, false])
  }
})

test('a wheel that moves nothing on a page that does not grow ends the scroll as stuck', async () => {
  const page = fakePage({ contentHeight: 4_000, afterWheel: (state) => (state.offsetY = 0) })
  assert.deepEqual(await run(page), { stopReason: 'stuck', steps: 1, restored: true })
})

test('an abort ends the scroll with the signal reason', async () => {
  const page = fakePage({ contentHeight: 2_400, quiet: 'never' })
  const stop = new AbortController()
  const clock = new FakeClock()
  const pending = scrollThrough(page.tab, { clock, signal: stop.signal })
  const outcome = assert.rejects(pending, /stopped/)
  await settle()
  await clock.advance(STEP_DWELL_MS)
  stop.abort(new Error('stopped'))
  await outcome
  assert.deepEqual(page.focus, [true, false])
})

test('limits that are not usable are INVALID_INPUT, and nothing is sent', async () => {
  for (const options of [
    { maxSteps: 0 },
    { maxSteps: 1.5 },
    { scrollMs: 0 },
    { scrollMs: Number.NaN },
  ]) {
    const page = fakePage({ contentHeight: 2_400 })
    await assert.rejects(scrollThrough(page.tab, options), { code: 'INVALID_INPUT' })
    assert.deepEqual(page.wheels, [])
  }
})

test('a page that never answers a wheel event is copied as it stands, with the focus given back', async () => {
  const page = fakePage({ contentHeight: 2_400, wheelHangs: true })
  const result = await run(page)
  assert.deepEqual(result, { stopReason: 'scroll-limit', steps: 1, restored: true })
  assert.deepEqual(page.focus, [true, false])
})

test('the focus is given back after a failure too', async () => {
  const page = fakePage({ contentHeight: 2_400 })
  page.tab.table.whenQuiet = () => Promise.reject(new Error('the client closed'))
  await assert.rejects(run(page), /the client closed/)
  assert.deepEqual(page.focus, [true, false])
  assert.equal(page.state.offsetY, 0)
})

test('a restore that gets no answer is reported as not restored, without a failure', async () => {
  const page = fakePage({ contentHeight: 2_400, hangOnWheel: (deltaY) => deltaY < 0 })
  const result = await run(page)
  assert.deepEqual(result, { stopReason: 'bottom', steps: 2, restored: false })
  assert.deepEqual(page.focus, [true, false])
})

test('a deadline that has already passed sends no wheel event and gives the focus back', async () => {
  const page = fakePage({ contentHeight: 2_400 })
  assert.deepEqual(await run(page, { deadlineAt: 0 }), {
    stopReason: 'scroll-limit',
    steps: 0,
    restored: true,
  })
  assert.deepEqual(page.wheels, [])
  assert.deepEqual(page.focus, [true, false])
})

test('the restore stops at its deadline instead of using its three tries', async () => {
  // The page jumps back to the bottom after each wheel, and the network is never quiet.
  const page = fakePage({
    contentHeight: 1_600,
    quiet: 'never',
    afterWheel: (state) => (state.offsetY = 800),
  })
  const result = await run(page, { scrollMs: 100, restoreDeadlineAt: 1_500 })
  assert.equal(result.restored, false)
  assert.equal(page.wheels.filter((delta) => delta < 0).length, 1)
})

test('a Chrome that refuses the focus command is scrolled without it', async () => {
  const page = fakePage({ contentHeight: 2_400, focusRefused: true })
  assert.equal((await run(page)).stopReason, 'bottom')
  assert.ok(page.wheels.length > 0)
})
