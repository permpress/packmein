// A step of a browser test that fails with its own name when it does not settle. The browser's
// time limit covers a whole session and a test's timeout does not cancel what the test awaits, so
// under load a stuck step otherwise ends as a bare timeout, or never.
import { loadavg } from 'node:os'
import { type ChromeSession, type InChromeOptions, openChromeSession } from '../src/in-chrome.ts'

/** Below `BROWSER_TEST`'s 120 s, so that a test's one slow step reports itself before the runner's timeout does. */
export const STEP_LIMIT_MS = 100_000
/** A session that lasts a whole file: 15 minutes, well over the 9 minutes one file took under a load average of 200. */
export const FILE_SESSION_LIMIT_MS = 900_000

const EXCERPT_CHARS = 80

/** Settles as `work` does; rejects with the step, the limit and the load once `limitMs` has passed. */
export async function withinLimit<T>(step: string, limitMs: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const expiry = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const [load = 0] = loadavg()
      reject(
        new Error(`${step} did not settle within ${limitMs} ms (load average ${load.toFixed(1)})`),
      )
    }, limitMs)
  })
  try {
    return await Promise.race([work, expiry])
  } finally {
    clearTimeout(timer)
  }
}

/** The expression in quotes, cut to `EXCERPT_CHARS` characters. */
const quotedExcerpt = (expression: string) =>
  JSON.stringify(
    expression.length > EXCERPT_CHARS ? `${expression.slice(0, EXCERPT_CHARS)}...` : expression,
  )

/** The session with each evaluation and the close under a limit that names the step. */
export function withStepLimits(session: ChromeSession, limitMs = STEP_LIMIT_MS): ChromeSession {
  const limitedEvaluation = (method: 'evaluate' | 'evaluateIsolated') => (expression: string) =>
    withinLimit(`${method} ${quotedExcerpt(expression)}`, limitMs, session[method](expression))
  return {
    evaluate: limitedEvaluation('evaluate'),
    evaluateIsolated: limitedEvaluation('evaluateIsolated'),
    readTrueTree: () => withinLimit('readTrueTree', limitMs, session.readTrueTree()),
    close: () => withinLimit('closing the session', limitMs, session.close()),
  }
}

/** `openChromeSession`, with the opening and each later step limited. */
export async function openLimitedSession(options: InChromeOptions = {}): Promise<ChromeSession> {
  const opening = openChromeSession(options)
  try {
    return withStepLimits(await withinLimit('opening the session', STEP_LIMIT_MS, opening))
  } catch (error) {
    // A session that opens after the limit has no owner, so it ends here with its browser.
    opening.then((late) => late.close()).catch(() => {})
    throw error
  }
}
