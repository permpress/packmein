import { PackmeinError } from '@packmein/core'
import { CdpError, type CdpSession } from './client.ts'
import type { RequestTable } from './requests.ts'
import { type Clock, DEFAULT_SCROLL_MS, MAX_TIMER_MS, realClock, timer } from './wait.ts'

// Every number below is our proposal. No experiment measured scrolling, and the real-page run may
// change them.

/** The most wheel steps; each step is one viewport high. */
export const DEFAULT_MAX_STEPS = 40
/** After a wheel event, how long to let the page start the loads that the new position calls for. */
export const STEP_DWELL_MS = 100
/** How long the network must have stood still before a step counts as done. */
export const STEP_QUIET_MS = 250
/** The longest a step waits for a quiet network. */
export const STEP_LIMIT_MS = 2_000
/** A command that Chrome does not answer in this time ends the scroll: the page is not taking input. */
const COMMAND_TIMEOUT_MS = STEP_LIMIT_MS
/** An aborted capture waits this long for the focus to be given back. */
const ABORTED_FOCUS_RESET_MS = 300
/** How long putting the page back may take after the scroll's own time is spent. */
const RESTORE_BUDGET_MS = 3_000
/** Wheel events that put the page back at its first offset, before giving up. */
const RESTORE_TRIES = 3
/** A scroll offset within this many pixels of its target counts as there. */
const TOLERANCE_PX = 1

export type ScrollStop =
  /** The page is no taller than the viewport, so nothing was sent. */
  | 'fits'
  /** The bottom was reached and the page had stopped growing. */
  | 'bottom'
  /** Wheel events no longer moved the page and it did not grow: something else takes them. */
  | 'stuck'
  /** `maxSteps`, `scrollMs` or the capture's deadline ended the scroll first, or Chrome stopped answering. */
  | 'scroll-limit'

export interface ScrollResult {
  stopReason: ScrollStop
  /** Wheel events sent while scrolling down; the restore's are not counted. */
  steps: number
  /** Whether the page is back at the offset it had before the scroll. */
  restored: boolean
}

export interface ScrollOptions {
  /** From the first layout read to the last step. Default `DEFAULT_SCROLL_MS`. */
  scrollMs?: number | undefined
  /** Default `DEFAULT_MAX_STEPS`. */
  maxSteps?: number | undefined
  /** `performance.now()` at which scrolling down must stop, whatever `scrollMs` says. */
  deadlineAt?: number | undefined
  /** `performance.now()` by which the page must be back at its offset; the restore stops there. */
  restoreDeadlineAt?: number | undefined
  signal?: AbortSignal | undefined
  clock?: Clock | undefined
}

/** What scrolling needs of a capture: the page's session, and the table that says when it is quiet. */
export interface ScrollTab {
  page: { session: Pick<CdpSession, 'send'> }
  table: Pick<RequestTable, 'whenQuiet'>
}

/** The page's size and place, in CSS pixels. */
interface Layout {
  contentHeight: number
  viewportWidth: number
  viewportHeight: number
  offsetY: number
}

function size(value: unknown, name: string, { above = -1 } = {}): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= above) {
    throw new CdpError('protocol', `Page.getLayoutMetrics answered a bad ${name}`)
  }
  return value
}

/** Chrome's answer is untrusted: a number that is not a size is a protocol failure. */
function layoutOf(answer: unknown): Layout {
  const metrics = (answer ?? {}) as Record<string, Record<string, unknown> | undefined>
  const viewport = metrics.cssLayoutViewport
  return {
    contentHeight: size(metrics.cssContentSize?.height, 'content height'),
    viewportWidth: size(viewport?.clientWidth, 'viewport width'),
    viewportHeight: size(viewport?.clientHeight, 'viewport height', { above: 0 }),
    offsetY: size(viewport?.pageY, 'scroll offset'),
  }
}

function readLayout(
  session: ScrollTab['page']['session'],
  signal: AbortSignal | undefined,
  timeoutMs: number,
) {
  return session.send('Page.getLayoutMetrics', undefined, { signal, timeoutMs }).then(layoutOf)
}

/** A wheel event at the middle of the viewport, as a reader's mouse sends it. */
function sendWheel(
  session: ScrollTab['page']['session'],
  layout: Layout,
  deltaY: number,
  signal: AbortSignal | undefined,
  timeoutMs: number,
) {
  return session.send(
    'Input.dispatchMouseEvent',
    {
      type: 'mouseWheel',
      x: Math.round(layout.viewportWidth / 2),
      y: Math.round(layout.viewportHeight / 2),
      deltaX: 0,
      deltaY,
    },
    { signal, timeoutMs },
  )
}

const atBottom = (layout: Layout) =>
  layout.offsetY + layout.viewportHeight >= layout.contentHeight - TOLERANCE_PX

/**
 * Scrolls the top document from its first offset to its bottom in steps of one viewport, so that
 * lazy images, lazy frames and scroll-triggered content load, then scrolls back to where it began.
 * Only wheel events are sent, never a click or a key. A scroll container inside the page and a
 * frame are not scrolled: the wheel goes to the middle of the top document, and a scroll that
 * stops moving the page ends as `stuck`. Headless Chrome reports the page as visible, which a test
 * checks. Scrolling changes the page, which is why it can be switched off.
 */
export async function scrollThrough(
  tab: ScrollTab,
  options: ScrollOptions = {},
): Promise<ScrollResult> {
  const clock = options.clock ?? realClock
  const { signal } = options
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS
  const scrollMs = options.scrollMs ?? DEFAULT_SCROLL_MS
  if (!Number.isInteger(maxSteps) || maxSteps < 1) {
    throw new PackmeinError('INVALID_INPUT', 'maxSteps must be a whole number above 0')
  }
  if (!(scrollMs > 0 && scrollMs <= MAX_TIMER_MS)) {
    throw new PackmeinError(
      'INVALID_INPUT',
      `timeouts.scrollMs must be above 0 and at most ${MAX_TIMER_MS}`,
    )
  }
  const { session } = tab.page
  const restoreDeadline = options.restoreDeadlineAt ?? Number.POSITIVE_INFINITY
  /** A command may take its usual limit, or what is left until `until` if that is less. */
  const commandLimit = (until: number) =>
    Math.max(1, Math.min(COMMAND_TIMEOUT_MS, Math.ceil(until - clock.now())))

  /** Lets the page react to a wheel event: a short pause, then a quiet network until `reactUntil`. */
  async function letPageReact(reactUntil: number): Promise<void> {
    const pause = timer(clock, STEP_DWELL_MS)
    await pause.fired
    const stop = new AbortController()
    const limit = timer(clock, Math.min(STEP_LIMIT_MS, reactUntil - clock.now()))
    const quiet = tab.table
      .whenQuiet(STEP_QUIET_MS, signal ? AbortSignal.any([signal, stop.signal]) : stop.signal)
      .catch((error: unknown) => {
        // Stopping the wait is not a failure; any other reason (an abort, a closed client) is.
        if (!stop.signal.aborted) throw error
      })
    try {
      await Promise.race([quiet, limit.fired])
    } finally {
      stop.abort()
      limit.cancel()
      pause.cancel()
    }
  }

  let steps = 0

  async function scrollDown(began: Layout, scrollUntil: number): Promise<ScrollStop> {
    let layout = began
    while (steps < maxSteps) {
      if (clock.now() >= scrollUntil) return 'scroll-limit'
      steps += 1
      await sendWheel(session, layout, layout.viewportHeight, signal, commandLimit(scrollUntil))
      await letPageReact(scrollUntil)
      const next = await readLayout(session, signal, commandLimit(scrollUntil))
      const grew = next.contentHeight > layout.contentHeight
      const moved = Math.abs(next.offsetY - layout.offsetY) > TOLERANCE_PX
      layout = next
      if (atBottom(next) && !grew) return 'bottom'
      if (!moved && !grew) return 'stuck'
    }
    return 'scroll-limit'
  }

  /** Puts the page back at `target`, within a budget that starts when the scroll's own time is spent. */
  async function scrollBack(target: number, scrollUntil: number): Promise<boolean> {
    const restoreUntil = Math.min(
      Math.max(scrollUntil, clock.now()) + RESTORE_BUDGET_MS,
      restoreDeadline,
    )
    for (let attempt = 0; attempt < RESTORE_TRIES; attempt += 1) {
      const layout = await readLayout(session, signal, commandLimit(restoreUntil))
      const distance = target - layout.offsetY
      if (Math.abs(distance) <= TOLERANCE_PX) return true
      if (clock.now() >= restoreUntil) return false
      await sendWheel(session, layout, distance, signal, commandLimit(restoreUntil))
      await letPageReact(restoreUntil)
    }
    const last = await readLayout(session, signal, commandLimit(restoreUntil))
    return Math.abs(target - last.offsetY) <= TOLERANCE_PX
  }

  /** A page that does not answer, or answers oddly, is copied as it stands: a scroll that falls short is a known limit that the report does not mention. */
  const isSoftFailure = (error: unknown) =>
    error instanceof CdpError &&
    (error.kind === 'timeout' || error.kind === 'command' || error.kind === 'protocol')

  let mayHaveEmulatedFocus = false
  try {
    // A page that is not the browser's focused one may never answer an input event. The command is
    // only a help: a Chrome that refuses it is scrolled without it.
    try {
      // Set before sending: a command that times out may still have taken effect.
      mayHaveEmulatedFocus = true
      await session.send(
        'Emulation.setFocusEmulationEnabled',
        { enabled: true },
        { signal, timeoutMs: COMMAND_TIMEOUT_MS },
      )
    } catch (error) {
      if (!isSoftFailure(error)) throw error
    }
    const began = await readLayout(session, signal, COMMAND_TIMEOUT_MS)
    if (began.contentHeight <= began.viewportHeight) {
      return { stopReason: 'fits', steps: 0, restored: true }
    }
    const scrollUntil = Math.min(
      clock.now() + scrollMs,
      options.deadlineAt ?? Number.POSITIVE_INFINITY,
    )
    let stopReason: ScrollStop
    try {
      stopReason = await scrollDown(began, scrollUntil)
    } catch (error) {
      // The page is put back on a failure too. A restore error here must not hide the original one.
      if (!isSoftFailure(error)) {
        await scrollBack(began.offsetY, scrollUntil).catch(() => {})
        throw error
      }
      stopReason = 'scroll-limit'
    }
    try {
      return { stopReason, steps, restored: await scrollBack(began.offsetY, scrollUntil) }
    } catch (error) {
      if (!isSoftFailure(error)) throw error
      return { stopReason, steps, restored: false }
    }
  } catch (error) {
    if (!isSoftFailure(error)) throw error
    return { stopReason: 'scroll-limit', steps, restored: false }
  } finally {
    if (mayHaveEmulatedFocus) {
      // The copy sees the page's own focus again. The page may be gone, and an aborted capture does not wait long for it.
      await session
        .send(
          'Emulation.setFocusEmulationEnabled',
          { enabled: false },
          { timeoutMs: signal?.aborted ? ABORTED_FOCUS_RESET_MS : COMMAND_TIMEOUT_MS },
        )
        .catch(() => {})
    }
  }
}
