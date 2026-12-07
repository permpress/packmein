// Waits that end early when the browser or its page is lost.
import { setTimeout as sleep } from 'node:timers/promises'

// After the load event, a run goes on until this long has passed with nothing new.
const QUIET_MS = 1000

/** Settles as `work` does, unless the signal aborts first; then it rejects with the reason. */
export function unlessAborted<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    signal.addEventListener('abort', abort, { once: true })
    // A signal outlives many of these waits, so each takes its listener away again.
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

/**
 * Resolves once the count has stayed the same for the quiet time and `isSettled` says that what the
 * page started has finished. Something that has not finished may be silent for longer than the
 * quiet time on a loaded machine, so the wait checks that state. A state that never comes, such as
 * a worker that waits for ever, ends the wait after `settleLimitMs`, and the page is read as it is.
 * The signal ends the wait too.
 */
export async function fallQuiet(
  count: () => number,
  signal: AbortSignal,
  {
    isSettled = () => true,
    settleLimitMs = 0,
  }: { isSettled?: () => boolean; settleLimitMs?: number } = {},
): Promise<void> {
  const settleDeadline = Date.now() + settleLimitMs
  const isStillSettling = () => !isSettled() && Date.now() < settleDeadline
  let before: number
  do {
    before = count()
    // An abort also cancels the timer, and the signal's own reason is the one thrown.
    await unlessAborted(signal, sleep(QUIET_MS, undefined, { signal }))
  } while (count() !== before || isStillSettling())
}
