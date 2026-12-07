// The Chrome session that the hostile test files share the shape of: one browser for the whole file,
// a clean skeleton to tamper with, and a folder of scratch pages.
import { after, before } from 'node:test'
import type { ChromeSession } from '../src/in-chrome.ts'
import { cleanSkeleton } from './hostile-bad-files.ts'
import type { Skeleton } from './hostile-run.ts'
import { BROWSER_TEST, scratchPages } from './offline-helpers.ts'
import { openLimitedSession } from './step-limit.ts'

/** The session stays open for the whole file, so the browser's default limit of a minute is too short. */
const SESSION_LIMIT_MS = 30 * 60_000
export const LONG_BROWSER_TEST = { ...BROWSER_TEST, timeout: 600_000 }

export const textOf = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes)

/** Opens the browser before the file's first test and closes it after the last. */
export function openHostileSession() {
  const pages = scratchPages()
  let session: ChromeSession | undefined
  let clean: Skeleton | undefined
  // Bun skips the tests but still runs hooks, and shares one module between files, so it would
  // start a browser here that no test uses.
  if (!BROWSER_TEST.skip) {
    before(async () => {
      session = await openLimitedSession({ timeLimitMs: SESSION_LIMIT_MS })
      clean = await cleanSkeleton()
      console.log(`Chrome: ${await session.evaluate('navigator.userAgent')}`)
    }, BROWSER_TEST)
    after(() => session?.close(), BROWSER_TEST)
  }
  return {
    pages,
    get session(): ChromeSession {
      if (!session) throw new Error('the session opens in the before hook')
      return session
    },
    get clean(): Skeleton {
      if (!clean) throw new Error('the clean skeleton is made in the before hook')
      return clean
    },
  }
}
