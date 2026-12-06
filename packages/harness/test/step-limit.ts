// A step of a browser test that fails with its own name when it does not settle. The browser's
// time limit covers a whole session and a test's timeout does not cancel what the test awaits, so
// under load a stuck step otherwise ends as a bare timeout, or never.
import { loadavg } from 'node:os'
import { type ChromeSession, type InChromeOptions, openChromeSession } from '../src/in-chrome.ts'

/** Below `BROWSER_TEST`'s 120 s, so that the step's message comes before the runner's. */
export const STEP_LIMIT_MS = 100_000
/** A session that lasts a whole file, as long as the file takes under heavy load. */
export const FILE_SESSION_LIMIT_MS = 900_000

const SHOWN_STEP_CHARS = 80

/** Settles as `work` does; rejects with the step, the limit and the load once `limitMs` has passed. */
export async function withinLimit<T>(step: string, limitMs: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const expiry = new Promise<never>((_, reject) => {
    const [load = 0] = loadavg()
    const message = `${step} did not settle within ${limitMs} ms (load average ${load.toFixed(1)})`
    timer = setTimeout(reject, limitMs, new Error(message))
  })
  try {
    return await Promise.race([work, expiry])
  } finally {
    clearTimeout(timer)
  }
}

const shown = (expression: string) =>
  JSON.stringify(
    expression.length > SHOWN_STEP_CHARS
      ? `${expression.slice(0, SHOWN_STEP_CHARS)}...`
      : expression,
  )

/** The session with each evaluation and the close under a limit that names the step. */
export function withStepLimits(session: ChromeSession, limitMs = STEP_LIMIT_MS): ChromeSession {
  return {
    evaluate: (expression) =>
      withinLimit(`evaluate ${shown(expression)}`, limitMs, session.evaluate(expression)),
    evaluateIsolated: (expression) =>
      withinLimit(
        `evaluateIsolated ${shown(expression)}`,
        limitMs,
        session.evaluateIsolated(expression),
      ),
    readTrueTree: () => withinLimit('readTrueTree', limitMs, session.readTrueTree()),
    close: () => withinLimit('closing the session', limitMs, session.close()),
  }
}

/** `openChromeSession`, with the opening and each later step limited. */
export async function openLimitedSession(options: InChromeOptions = {}): Promise<ChromeSession> {
  const opening = openChromeSession(options)
  const session = await withinLimit('opening the session', STEP_LIMIT_MS, opening)
  return withStepLimits(session)
}
