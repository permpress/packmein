import { PackmeinError } from '@packmein/core'
import { CdpError, type CdpSession } from './client.ts'
import type { RequestTable } from './requests.ts'
import { type Clock, DEFAULT_SCROLL_MS, realClock, timer } from './wait.ts'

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
/** Wheel events that put the page back at its first offset, before giving up. */
const RESTORE_TRIES = 3
/** A scroll offset within this many pixels of its target counts as there. */
const TOLERANCE_PX = 1

export type ScrollStop =
  /** The page is no taller than the viewport, so nothing was sent. */
  | 'fits'
  /** The bottom was reached and the page had stopped growing. */
  | 'bottom'
  /** `maxSteps`, `scrollMs` or the capture's deadline ended the scroll first. */
  | 'scroll-limit'

export interface ScrollResult {
  stopReason: ScrollStop
  /** Wheel events sent while scrolling down; the restore's are not counted. */
  steps: number
  /** Whether the page is back at the offset it had before the scroll. */
  restored: boolean
}

export interface ScrollOptions {
  /** From the first wheel event to the last step. Default `DEFAULT_SCROLL_MS`. */
  scrollMs?: number | undefined
  /** Default `DEFAULT_MAX_STEPS`. */
  maxSteps?: number | undefined
  /** `performance.now()` at which scrolling down must stop, whatever `scrollMs` says. */
  deadlineAt?: number | undefined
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

function whole(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new CdpError('protocol', `Page.getLayoutMetrics answered a bad ${name}`)
  }
  return value
}

/** Chrome's answer is untrusted: a number that is not a size is a protocol failure. */
function layoutOf(answer: unknown): Layout {
  const metrics = (answer ?? {}) as Record<string, Record<string, unknown> | undefined>
  const viewport = metrics.cssLayoutViewport
  return {
    contentHeight: whole(metrics.cssContentSize?.height, 'content height'),
    viewportWidth: whole(viewport?.clientWidth, 'viewport width'),
    viewportHeight: whole(viewport?.clientHeight, 'viewport height'),
    offsetY: whole(viewport?.pageY, 'scroll offset'),
  }
}

function readLayout(session: ScrollTab['page']['session'], signal: AbortSignal | undefined) {
  return session
    .send('Page.getLayoutMetrics', undefined, { signal, timeoutMs: COMMAND_TIMEOUT_MS })
    .then(layoutOf)
}

/** A wheel event at the middle of the viewport, as a reader's mouse sends it. */
function sendWheel(
  session: ScrollTab['page']['session'],
  layout: Layout,
  deltaY: number,
  signal: AbortSignal | undefined,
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
    { signal, timeoutMs: COMMAND_TIMEOUT_MS },
  )
}

const atBottom = (layout: Layout) =>
  layout.offsetY + layout.viewportHeight >= layout.contentHeight - TOLERANCE_PX

/**
 * Scrolls the top document from its first offset to its bottom in steps of one viewport, so that
 * lazy images, lazy frames and scroll-triggered content load, then scrolls back to where it began.
 * Only wheel events are sent, never a click or a key. A scroll container inside the page and a
 * frame are not scrolled: the wheel goes to the middle of the top document. The page must be
 * visible, which headless Chrome reports. Scrolling changes the page, which is why it can be
 * switched off.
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
  if (!(scrollMs > 0)) {
    throw new PackmeinError('INVALID_INPUT', 'timeouts.scrollMs must be above 0')
  }
  const { session } = tab.page
  const began = await readLayout(session, signal)
  if (began.contentHeight <= began.viewportHeight) {
    return { stopReason: 'fits', steps: 0, restored: true }
  }
  const scrollUntil = Math.min(
    clock.now() + scrollMs,
    options.deadlineAt ?? Number.POSITIVE_INFINITY,
  )

  /** Lets the page react to a wheel event: a short pause, then a quiet network or `quietLimitMs`. */
  async function letPageReact(quietLimitMs: number): Promise<void> {
    const pause = timer(clock, STEP_DWELL_MS)
    await pause.fired
    const stop = new AbortController()
    const limit = timer(clock, quietLimitMs)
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

  async function scrollDown(): Promise<ScrollStop> {
    let layout = began
    while (steps < maxSteps) {
      if (clock.now() >= scrollUntil) return 'scroll-limit'
      steps += 1
      await sendWheel(session, layout, layout.viewportHeight, signal)
      await letPageReact(Math.min(STEP_LIMIT_MS, scrollUntil - clock.now()))
      const next = await readLayout(session, signal)
      const grew = next.contentHeight > layout.contentHeight
      layout = next
      if (atBottom(next) && !grew) return 'bottom'
    }
    return 'scroll-limit'
  }

  async function scrollBack(): Promise<boolean> {
    try {
      return await tryScrollBack()
    } catch (error) {
      // A page that does not answer cannot be put back; that is reported, not thrown.
      if (error instanceof CdpError && error.kind === 'timeout') return false
      throw error
    }
  }

  async function tryScrollBack(): Promise<boolean> {
    for (let attempt = 0; attempt < RESTORE_TRIES; attempt += 1) {
      const layout = await readLayout(session, signal)
      const distance = began.offsetY - layout.offsetY
      if (Math.abs(distance) <= TOLERANCE_PX) return true
      await sendWheel(session, layout, distance, signal)
      await letPageReact(STEP_LIMIT_MS)
    }
    const last = await readLayout(session, signal)
    return Math.abs(began.offsetY - last.offsetY) <= TOLERANCE_PX
  }

  // A page that is not the browser's focused one may never answer an input event.
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true }, { signal })
  try {
    let stopReason: ScrollStop
    try {
      stopReason = await scrollDown()
    } catch (error) {
      // A page that does not answer is not a failure of the capture: it is copied as it stands.
      if (!(error instanceof CdpError && error.kind === 'timeout')) {
        // The page is put back on a failure too, but the failure is what the caller hears about.
        await scrollBack().catch(() => {})
        throw error
      }
      stopReason = 'scroll-limit'
    }
    return { stopReason, steps, restored: await scrollBack() }
  } finally {
    // The copy sees the page's own focus again. The page may be gone, and then there is nothing to undo.
    await session
      .send(
        'Emulation.setFocusEmulationEnabled',
        { enabled: false },
        { timeoutMs: COMMAND_TIMEOUT_MS },
      )
      .catch(() => {})
  }
}
