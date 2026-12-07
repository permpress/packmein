import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  COPY_RESERVE,
  DEFAULT_LOAD_MS,
  DEFAULT_SCROLL_MS,
  DEFAULT_SETTLE_MS,
  DEFAULT_TOTAL_MS,
  type PageWaits,
  resolveTimeouts,
  type StopReason,
  type WaitLimits,
  waitDeadline,
  waitForPage,
} from '../src/wait.ts'
import { FakeClock, settle } from './fake-clock.ts'

/** The page as the waits see it, moved by the test. */
function fakePage() {
  let markLoaded = () => {}
  const loaded = new Promise<void>((resolve) => {
    markLoaded = resolve
  })
  let quietNow = () => {}
  let navigations = 0
  const listeners = new Set<() => void>()
  const quietRuns: AbortSignal[] = []
  const waits: PageWaits = {
    loaded,
    quiet: (signal) =>
      new Promise<void>((resolve, reject) => {
        quietRuns.push(signal)
        quietNow = resolve
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      }),
    navigationCount: () => navigations,
    onNavigation(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  return {
    waits,
    quietRuns,
    listenerCount: () => listeners.size,
    load: () => markLoaded(),
    beQuiet: () => quietNow(),
    navigate() {
      navigations += 1
      for (const listener of [...listeners]) listener()
    },
  }
}

const LIMITS: WaitLimits = { loadUntil: 30_000, settleMs: 3_000, deadlineAt: 45_000 }

/** Starts a wait and says whether, and how, it has ended. */
function start(
  page: ReturnType<typeof fakePage>,
  clock: FakeClock,
  limits = LIMITS,
  signal?: AbortSignal,
) {
  const result: { reason?: StopReason; error?: unknown } = {}
  const done = waitForPage(page.waits, limits, { clock, signal }).then(
    (reason) => {
      result.reason = reason
    },
    (error: unknown) => {
      result.error = error
    },
  )
  return { result, done }
}

test('a page that loads and goes quiet is settled, and no timer is left', async () => {
  const clock = new FakeClock()
  const page = fakePage()
  const { result, done } = start(page, clock)
  await clock.advance(1_000)
  page.load()
  await clock.advance(100)
  page.beQuiet()
  await done
  assert.equal(result.reason, 'settled')
  assert.equal(clock.pending, 0)
  assert.equal(page.listenerCount(), 0, 'the navigation listener is removed')
})

test('a load event that never fires ends the wait at the load limit', async () => {
  const clock = new FakeClock()
  const { result, done } = start(fakePage(), clock)
  await clock.advance(29_999)
  assert.equal(result.reason, undefined)
  await clock.advance(1)
  assert.equal(result.reason, 'load-timeout')
  await done
  assert.equal(clock.now(), 30_000)
  assert.equal(clock.pending, 0)
})

test('a page that never goes quiet ends at the settle limit counted from the load', async () => {
  const clock = new FakeClock()
  const page = fakePage()
  const { result, done } = start(page, clock)
  await clock.advance(10_000)
  page.load()
  await settle()
  await clock.advance(2_999)
  assert.equal(result.reason, undefined)
  await clock.advance(1)
  assert.equal(result.reason, 'settle-timeout')
  await done
  assert.equal(clock.now(), 13_000)
  assert.equal(page.quietRuns.at(-1)?.aborted, true, 'the quiet wait is stopped')
})

test('the capture deadline ends the load wait before its own limit', async () => {
  const clock = new FakeClock()
  const { result, done } = start(fakePage(), clock, { ...LIMITS, deadlineAt: 8_000 })
  await clock.advance(8_000)
  assert.equal(result.reason, 'load-timeout')
  await done
  assert.equal(clock.now(), 8_000)
})

test('the capture deadline ends the settle wait before its own limit', async () => {
  const clock = new FakeClock()
  const page = fakePage()
  const { result, done } = start(page, clock, { ...LIMITS, deadlineAt: 2_000 })
  await clock.advance(1_000)
  page.load()
  await settle()
  await clock.advance(1_000)
  assert.equal(result.reason, 'settle-timeout')
  await done
  assert.equal(clock.now(), 2_000)
})

test('a deadline that has already passed ends the load wait at once, whatever the load limit says', async () => {
  const clock = new FakeClock()
  await clock.advance(50_000)
  const { result, done } = start(fakePage(), clock, {
    loadUntil: 100_000,
    settleMs: 100_000,
    deadlineAt: 45_000,
  })
  await clock.advance(0)
  assert.equal(result.reason, 'load-timeout')
  await done
})

test('a deadline that comes during the quiet wait ends it there', async () => {
  const clock = new FakeClock()
  const page = fakePage()
  const { result, done } = start(page, clock, { ...LIMITS, deadlineAt: 1_000 })
  await clock.advance(500)
  page.load()
  await settle()
  await clock.advance(500)
  assert.equal(result.reason, 'settle-timeout')
  await done
})

test('the quiet wait does not start before the load event', async () => {
  const clock = new FakeClock()
  const page = fakePage()
  const { done } = start(page, clock)
  await clock.advance(1_000)
  assert.equal(page.quietRuns.length, 0)
  page.load()
  await settle()
  assert.equal(page.quietRuns.length, 1)
  page.beQuiet()
  await done
})

test('a navigation during the quiet wait starts it again with a full settle window', async () => {
  const clock = new FakeClock()
  const page = fakePage()
  const { result, done } = start(page, clock)
  page.load()
  await settle()
  await clock.advance(2_000)
  page.navigate()
  await settle()
  assert.equal(page.quietRuns.length, 2, 'a second quiet wait began')
  assert.equal(page.quietRuns[0]?.aborted, true)
  // Without the restart the wait would have ended at 3,000.
  await clock.advance(2_500)
  assert.equal(result.reason, undefined)
  await clock.advance(500)
  assert.equal(result.reason, 'settle-timeout', 'the new window ends 3,000 ms after the navigation')
  assert.equal(clock.now(), 5_000)
  await done
})

test('a navigation during the quiet wait lets a later quiet settle it', async () => {
  const clock = new FakeClock()
  const page = fakePage()
  const { result, done } = start(page, clock)
  page.load()
  await settle()
  await clock.advance(2_000)
  page.navigate()
  await settle()
  await clock.advance(2_500)
  page.beQuiet()
  await done
  assert.equal(result.reason, 'settled')
})

test('navigations again and again cannot go past the capture deadline', async () => {
  const clock = new FakeClock()
  const page = fakePage()
  const { result, done } = start(page, clock, { ...LIMITS, deadlineAt: 10_000 })
  page.load()
  await settle()
  for (let step = 0; step < 20 && result.reason === undefined; step += 1) {
    await clock.advance(2_000)
    page.navigate()
    await settle()
  }
  assert.equal(result.reason, 'settle-timeout')
  assert.equal(clock.now(), 10_000)
  assert.equal(page.quietRuns.length, 5, 'one quiet wait at the load and one after each navigation')
  await done
})

test('a navigation before the load event does not move the load limit', async () => {
  const clock = new FakeClock()
  const page = fakePage()
  const { result, done } = start(page, clock, { ...LIMITS, loadUntil: 5_000 })
  await clock.advance(4_000)
  page.navigate()
  await clock.advance(1_000)
  assert.equal(result.reason, 'load-timeout')
  await done
  assert.equal(clock.now(), 5_000)
})

test('an abort rejects with the signal reason and leaves no timer', async () => {
  const clock = new FakeClock()
  const controller = new AbortController()
  const page = fakePage()
  const { result, done } = start(page, clock, LIMITS, controller.signal)
  page.load()
  await settle()
  controller.abort(new Error('stop it'))
  await done
  assert.equal((result.error as Error).message, 'stop it')
  assert.equal(clock.pending, 0)
  assert.equal(page.listenerCount(), 0)
})

test('an abort during the load wait rejects with the reason', async () => {
  const clock = new FakeClock()
  const controller = new AbortController()
  const { result, done } = start(fakePage(), clock, LIMITS, controller.signal)
  await clock.advance(100)
  controller.abort(new Error('stop it'))
  await done
  assert.equal((result.error as Error).message, 'stop it')
  assert.equal(clock.pending, 0)
})

test('a signal that has already aborted rejects before any quiet wait starts', async () => {
  const clock = new FakeClock()
  const page = fakePage()
  page.load()
  const { result, done } = start(page, clock, LIMITS, AbortSignal.abort(new Error('too late')))
  await done
  assert.equal((result.error as Error).message, 'too late')
  assert.equal(page.quietRuns.length, 0)
})

test('an error from the quiet wait is not read as a quiet page', async () => {
  const clock = new FakeClock()
  const failing: PageWaits = {
    ...fakePage().waits,
    loaded: Promise.resolve(),
    quiet: () => Promise.reject(new Error('the client closed')),
  }
  await assert.rejects(waitForPage(failing, LIMITS, { clock }), /the client closed/)
})

test('the defaults are the proposed numbers, and the deadline keeps the reserve for the copy', () => {
  assert.deepEqual(resolveTimeouts(), {
    totalMs: DEFAULT_TOTAL_MS,
    loadMs: DEFAULT_LOAD_MS,
    settleMs: DEFAULT_SETTLE_MS,
    scrollMs: DEFAULT_SCROLL_MS,
  })
  assert.deepEqual(
    [DEFAULT_TOTAL_MS, DEFAULT_LOAD_MS, DEFAULT_SETTLE_MS, DEFAULT_SCROLL_MS, COPY_RESERVE],
    [60_000, 30_000, 3_000, 10_000, 0.25],
  )
  assert.equal(waitDeadline(1_000, 60_000), 1_000 + 45_000)
  assert.deepEqual(resolveTimeouts({ loadMs: 5 }), {
    totalMs: 60_000,
    loadMs: 5,
    settleMs: 3_000,
    scrollMs: 10_000,
  })
})

test('a limit that is not a usable number is INVALID_INPUT', () => {
  assert.deepEqual(resolveTimeouts({ loadMs: 2 ** 31 - 1 }).loadMs, 2 ** 31 - 1)
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31, '5', null]) {
    for (const name of ['totalMs', 'loadMs', 'settleMs', 'scrollMs']) {
      assert.throws(
        () => resolveTimeouts({ [name]: bad } as never),
        { code: 'INVALID_INPUT' },
        `${name} ${String(bad)}`,
      )
    }
  }
})
