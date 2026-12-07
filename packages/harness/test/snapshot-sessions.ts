// What the walker's browser tests of one file share: the three sessions that a walk runs in, how a
// setup script and a walk are evaluated together, and a fixture saved by the bundle and checked.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before } from 'node:test'
import type { WalkResult } from '@packmein/browser'
import { type ChromeSession, evaluateInChrome } from '../src/in-chrome.ts'
import { fillOrigins, loadManifest } from '../src/manifest.ts'
import { checkOffline } from '../src/open-offline.ts'
import { startFixtureServer } from '../src/server.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import {
  type Attempt,
  attempting,
  bytesOf,
  hookWalkExpression,
  installScript,
  type RunResult,
  randomHookName,
  runExpression,
  type ServedPages,
  servePages,
} from './snapshot-helpers.ts'
import { FILE_SESSION_LIMIT_MS, openLimitedSession } from './step-limit.ts'
import { assertScoresLikeSavedFixture, readLiveMeasures } from './text-scores.ts'

/** The worlds that a host may walk a page in: its own, an isolated one, and a late script's. */
export interface WalkSessions {
  pages: ServedPages
  pageWorld: ChromeSession
  isolated: ChromeSession
  late: ChromeSession
  close(): Promise<void>
}

/**
 * Serves `files` and opens a session for each world, with the install script of `hook` in the first
 * two. The sessions last the whole file.
 */
async function openWalkSessions(
  files: Record<string, string | Buffer>,
  hook: string,
  world: string,
): Promise<WalkSessions> {
  const pages = await servePages(files)
  const common = { timeLimitMs: FILE_SESSION_LIMIT_MS, localOrigins: pages.server.origins }
  const opened: ChromeSession[] = []
  try {
    const open = async (options: Parameters<typeof openLimitedSession>[0]) => {
      const session = await openLimitedSession(options)
      opened.push(session)
      return session
    }
    const pageWorld = await open({
      ...common,
      url: pages.url('plain.html'),
      earlyScripts: [{ source: installScript('new-document', hook) }],
    })
    const isolated = await open({
      ...common,
      url: pages.url('plain.html'),
      earlyScripts: [{ source: installScript('isolated-world', hook), worldName: world }],
      world,
    })
    const late = await open({ ...common, url: pages.url('plain.html') })
    return {
      pages,
      pageWorld,
      isolated,
      late,
      async close() {
        try {
          await Promise.all(opened.map((session) => session.close()))
        } finally {
          await pages.close()
        }
      },
    }
  } catch (error) {
    await Promise.allSettled(opened.map((session) => session.close()))
    await pages.close()
    throw error
  }
}

/**
 * Opens the sessions before the tests of a file and closes them after, and hands them to `use`. Bun
 * runs a hook even when every test is skipped, and three sessions outlast its 5 s hook limit.
 */
export function useWalkSessions(
  files: Record<string, string | Buffer>,
  hook: string,
  world: string,
): WalkSessions {
  let opened: WalkSessions | undefined
  const opening = (): WalkSessions => {
    if (opened === undefined) throw new Error('the sessions are not open yet')
    return opened
  }
  before(async () => {
    if (BROWSER_TEST.skip) return
    opened = await openWalkSessions(files, hook, world)
  }, BROWSER_TEST)
  after(async () => {
    await opened?.close()
  }, BROWSER_TEST)
  // Getters, because a test file asks for a session only once its tests run, after `before`.
  return {
    get pages() {
      return opening().pages
    },
    get pageWorld() {
      return opening().pageWorld
    },
    get isolated() {
      return opening().isolated
    },
    get late() {
      return opening().late
    },
    close: () => opening().close(),
  }
}

/** Evaluates a setup script and a walk together, in the sessions of one file's hook. */
export function walkerFor(hook: string, prelude = '') {
  /** Runs `setup` (page script, which may await) in `session`, then the walk, and gives the result or the refusal. */
  async function attemptWalk(
    session: ChromeSession,
    setup: string,
    walk = hookWalkExpression(hook),
  ): Promise<Attempt<WalkResult>> {
    const expression = `(async () => { ${prelude}; ${setup}; return ${walk} })()`
    return (await session.evaluate(attempting(expression))) as Attempt<WalkResult>
  }

  async function walked(session: ChromeSession, setup: string, walk?: string): Promise<WalkResult> {
    const result = await attemptWalk(session, setup, walk)
    assert.equal(result.ok, true, result.ok ? '' : `${result.code}: ${result.message}`)
    if (!result.ok) throw new Error('unreachable')
    return result.value
  }

  /** The walk is refused at one node less than the page holds, and passes at exactly that many. */
  async function assertNodeLimitIsTight(
    session: ChromeSession,
    setup: string,
    countNodes: (result: WalkResult) => number,
  ): Promise<void> {
    const whole = countNodes(await walked(session, setup))
    const exact = await attemptWalk(
      session,
      setup,
      hookWalkExpression(hook, `{ limits: { nodes: ${whole} } }`),
    )
    assert.equal(exact.ok, true)
    const over = await attemptWalk(
      session,
      setup,
      hookWalkExpression(hook, `{ limits: { nodes: ${whole - 1} } }`),
    )
    assert.ok(!over.ok && over.code === 'INVALID_INPUT' && /limits\.nodes/.test(over.message))
  }

  return { attemptWalk, walked, assertNodeLimitIsTight }
}

/**
 * Saves `fixture` with the bundle in `mode`, writes the file under `folder`, and checks that it
 * opens offline in all three engines, scores like the hand-written file and reports what the
 * manifest's `page` route lists. Returns the run for the checks that differ by fixture.
 */
export async function checkSavedFixture(
  fixture: string,
  mode: 'new-document' | 'isolated-world',
  world: string,
  folder: string,
): Promise<RunResult> {
  const server = await startFixtureServer()
  try {
    const url = `${server.origins[0]}/${fixture}/page.html`
    const hook = randomHookName()
    const isolatedMode = mode === 'isolated-world'
    const [result] = (await evaluateInChrome([runExpression(hook)], {
      url,
      localOrigins: server.origins,
      earlyScripts: [
        { source: installScript(mode, hook), ...(isolatedMode ? { worldName: world } : {}) },
      ],
      ...(isolatedMode ? { world } : {}),
    })) as [RunResult]

    const path = join(folder, `${fixture}-${mode}.html`)
    await writeFile(path, bytesOf(result))
    for (const engine of ['chromium', 'firefox', 'webkit'] as const) {
      assert.deepEqual(await checkOffline(path, { engine }), [], engine)
    }
    await assertScoresLikeSavedFixture(fixture, path, await readLiveMeasures(url, server.origins))
    const expected = (await loadManifest(fixture)).routes.page
    assert.deepEqual(
      result.report.losses.map((loss) => loss.code),
      expected.losses,
    )
    // Each resource that the page route names is embedded, and no other is listed.
    assert.deepEqual(
      result.report.resources.map(({ url: address, outcome }) => [address, outcome]).sort(),
      expected.resources
        .map((address) => [fillOrigins(address, server.origins), 'embedded'])
        .sort(),
    )
    return result
  } finally {
    await server.close()
  }
}
