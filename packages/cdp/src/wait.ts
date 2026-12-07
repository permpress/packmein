import { PackmeinError } from '@packmein/core'

// Every default below is our proposal. Plan 7.2 asks only for a capture within 60 seconds, and the
// stated-page-size step measures real pages and may change these.

/** The capture as a whole, launch included. */
export const DEFAULT_TOTAL_MS = 60_000
/** From the start of the navigation to the page's load event. */
export const DEFAULT_LOAD_MS = 30_000
/** From the load event to a quiet network. */
export const DEFAULT_SETTLE_MS = 3_000
/** How long the network must have stood still to count as quiet. */
export const QUIET_MS = 500
/** How long scrolling for lazy content may take, from the first wheel event to the last step. */
export const DEFAULT_SCROLL_MS = 10_000
/** The share of `totalMs` kept for the copy, the fetches and the pack. */
export const COPY_RESERVE = 0.25

/** The longest time a timer takes; a longer one fires at once. */
export const MAX_TIMER_MS = 2_147_483_647

export interface Timeouts {
  totalMs?: number | undefined
  loadMs?: number | undefined
  settleMs?: number | undefined
  scrollMs?: number | undefined
}

export type StopReason = 'settled' | 'load-timeout' | 'settle-timeout'

/** The three limits as numbers, with the defaults filled in. */
export interface ResolvedTimeouts {
  totalMs: number
  loadMs: number
  settleMs: number
  scrollMs: number
}

export function resolveTimeouts(timeouts: Timeouts = {}): ResolvedTimeouts {
  // `null` is not 'unset': a caller that passes it has made a mistake that `??` would hide.
  const limits = {
    totalMs: timeouts.totalMs === undefined ? DEFAULT_TOTAL_MS : timeouts.totalMs,
    loadMs: timeouts.loadMs === undefined ? DEFAULT_LOAD_MS : timeouts.loadMs,
    settleMs: timeouts.settleMs === undefined ? DEFAULT_SETTLE_MS : timeouts.settleMs,
    scrollMs: timeouts.scrollMs === undefined ? DEFAULT_SCROLL_MS : timeouts.scrollMs,
  }
  for (const [name, value] of Object.entries(limits)) {
    if (typeof value !== 'number' || !(value > 0 && value <= MAX_TIMER_MS)) {
      throw new PackmeinError(
        'INVALID_INPUT',
        `timeouts.${name} must be above 0 and at most ${MAX_TIMER_MS}`,
      )
    }
  }
  return limits
}

/** When waiting must end, on the clock's scale: the capture's start plus `totalMs` less the reserve. */
export function waitDeadline(startedAt: number, totalMs: number): number {
  return startedAt + totalMs * (1 - COPY_RESERVE)
}

/**
 * When putting a scrolled page back must end: half of the copy's reserve is spent past the
 * waits' deadline, so that a slow restore cannot leave the copy with no time.
 */
export function restoreDeadline(startedAt: number, totalMs: number): number {
  return startedAt + totalMs * (1 - COPY_RESERVE / 2)
}

/** Time as the waits read it, so that a test can run the deadlines without waiting for them. */
export interface Clock {
  now(): number
  /** Resolves after `ms`, or as soon as the signal aborts. Never rejects. */
  sleep(ms: number, signal: AbortSignal): Promise<void>
}

export const realClock: Clock = {
  now: () => performance.now(),
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      const done = () => {
        clearTimeout(handle)
        signal.removeEventListener('abort', done)
        resolve()
      }
      const handle = setTimeout(done, Math.min(ms, MAX_TIMER_MS))
      signal.addEventListener('abort', done, { once: true })
      if (signal.aborted) done()
    }),
}

/** What the waits read from the page. None of it needs a script in the page, so scripts off change nothing. */
export interface PageWaits {
  /** Settles when the main frame's load event fires. */
  loaded: Promise<unknown>
  /** The request table's `whenQuiet`; it must reject when `signal` aborts. */
  quiet(signal: AbortSignal): Promise<void>
  /** How many documents the main frame has committed since the one that is being waited for. */
  navigationCount(): number
  /** Calls `listener` when the main frame commits a document; returns what stops it. */
  onNavigation(listener: () => void): () => void
}

export interface WaitLimits {
  /** When the load wait ends, on the clock's scale. */
  loadUntil: number
  /** The longest wait for a quiet network, from the load event or from the last navigation. */
  settleMs: number
  /** When every wait ends, whatever its own limit says. */
  deadlineAt: number
}

/** A timer that can be cancelled; `fired` settles when it runs out and not when it is cancelled. */
export function timer(clock: Clock, ms: number) {
  // A limit that is not a number ends the wait at once instead of never.
  const wait = Number.isFinite(ms) ? Math.max(0, ms) : 0
  const stopper = new AbortController()
  const fired = new Promise<'timeout'>((resolve) => {
    // `Clock.sleep` never rejects, so there is nothing to catch.
    void clock.sleep(wait, stopper.signal).then(() => {
      if (!stopper.signal.aborted) resolve('timeout')
    })
  })
  return { fired, cancel: () => stopper.abort() }
}

/** Rejects with the signal's reason once it aborts. `release` takes the listener away. */
function whenAborted(signal: AbortSignal | undefined) {
  let release = () => {}
  const aborted = new Promise<never>((_, reject) => {
    if (signal === undefined) return
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    signal.addEventListener('abort', abort, { once: true })
    release = () => signal.removeEventListener('abort', abort)
  })
  // The race that uses it handles the rejection; this keeps one between two races from being unhandled.
  aborted.catch(() => {})
  return { aborted, release }
}

/** Resolves with 'navigated' when a document commits after the count `seen`. */
function whenNavigated(waits: PageWaits, seen: number) {
  let stop = () => {}
  const navigated = new Promise<'navigated'>((resolve) => {
    const check = () => {
      if (waits.navigationCount() !== seen) resolve('navigated')
    }
    stop = waits.onNavigation(check)
    check()
  })
  return { navigated, stop }
}

/**
 * Waits for the load event, then for a quiet network, and says how the wait ended. A navigation
 * during the quiet wait (a client redirect) starts that wait again; the load wait is not repeated.
 * A page that never ends cannot hold the capture: each wait stops at its own limit or at
 * `deadlineAt`, whichever comes first. Rejects with the signal's reason when the signal aborts.
 */
export async function waitForPage(
  waits: PageWaits,
  limits: WaitLimits,
  options: { clock?: Clock | undefined; signal?: AbortSignal | undefined } = {},
): Promise<StopReason> {
  const clock = options.clock ?? realClock
  const { aborted, release } = whenAborted(options.signal)
  try {
    const load = timer(clock, Math.min(limits.loadUntil, limits.deadlineAt) - clock.now())
    try {
      const outcome = await Promise.race([
        waits.loaded.then(() => 'loaded' as const),
        load.fired,
        aborted,
      ])
      if (outcome === 'timeout') return 'load-timeout'
    } finally {
      load.cancel()
    }
    for (;;) {
      const next = await waitForQuiet(waits, limits, clock, aborted)
      if (next !== 'restart') return next
    }
  } finally {
    release()
  }
}

/** One try at a quiet network: it ends settled, at its limit, or in a navigation that voids it ('restart'). */
async function waitForQuiet(
  waits: PageWaits,
  limits: WaitLimits,
  clock: Clock,
  aborted: Promise<never>,
): Promise<'settled' | 'settle-timeout' | 'restart'> {
  const stopQuiet = new AbortController()
  const budget = Math.min(limits.settleMs, limits.deadlineAt - clock.now())
  const limit = timer(clock, budget)
  const moved = whenNavigated(waits, waits.navigationCount())
  try {
    return await Promise.race([
      waits.quiet(stopQuiet.signal).then(() => 'settled' as const),
      limit.fired.then(() => 'settle-timeout' as const),
      moved.navigated.then(() => 'restart' as const),
      aborted,
    ])
  } finally {
    stopQuiet.abort()
    limit.cancel()
    moved.stop()
  }
}
