// Lets the package under test, `@packmein/cdp`, drive the harness's sealed Chrome: the browser that
// can reach only the sinkhole. The sealed Chrome speaks `DevTools`; this wraps it as the
// `CdpConnection` that `CdpClient` takes. For tests only: the product connects through
// `@packmein/node`.
import { after, before } from 'node:test'
import {
  applyPageSettings,
  applyViewport,
  type CaptureTab,
  CdpClient,
  type CdpConnection,
  createContext,
  openPage,
  type PageSettingsOptions,
  packTopFrame,
  RequestTable,
  resolvePageSettings,
  TargetTree,
} from '@packmein/cdp'
import type { CaptureItem, CaptureRecord, Sink } from '@packmein/core'
import { type DevTools, type IsolatedChromeOptions, withIsolatedChrome } from '../src/chrome.ts'
import { type FixtureServer, startFixtureServer } from '../src/server.ts'
import { startSinkhole } from '../src/sinkhole.ts'
import { withinLimit } from './step-limit.ts'

/** Replies and events as the wire carries them, so that `CdpClient` reads what Chrome sent. */
function connectionOf(devTools: DevTools): CdpConnection {
  const messageListeners: Array<(message: string) => void> = []
  const closeListeners: Array<(reason?: Error) => void> = []
  const deliver = (message: object) => {
    const text = JSON.stringify(message)
    for (const listener of messageListeners) listener(text)
  }
  devTools.listen((event) => deliver(event))
  const announceClose = () => {
    for (const listener of closeListeners) listener(devTools.closed.reason as Error)
  }
  devTools.closed.addEventListener('abort', announceClose)
  return {
    send(message) {
      const { id, method, params, sessionId } = JSON.parse(message) as {
        id: number
        method: string
        params?: object
        sessionId?: string
      }
      devTools.send(method, params, sessionId).then(
        (result) => deliver({ id, result }),
        (error: Error) => deliver({ id, error: { code: -32000, message: error.message } }),
      )
    },
    onMessage: (listener) => messageListeners.push(listener),
    onClose(listener) {
      closeListeners.push(listener)
      // A browser that left before the client existed has already aborted the signal.
      if (devTools.closed.aborted) listener(devTools.closed.reason as Error)
    },
    // The sealed Chrome ends when `withIsolatedChrome` returns.
    close() {},
  }
}

/**
 * Runs `use` with a client of a new sealed Chrome that may reach `localOrigins` and nothing else.
 * The browser, its processes and its profile are gone when this settles.
 */
export async function withCdpClient<T>(
  localOrigins: readonly string[],
  use: (client: CdpClient) => Promise<T>,
  options: Partial<
    Pick<IsolatedChromeOptions, 'disabledFeatures' | 'preferences' | 'tempRoot' | 'timeLimitMs'>
  > = {},
): Promise<T> {
  const sinkhole = await startSinkhole(localOrigins)
  try {
    return await withIsolatedChrome(
      { proxyPort: sinkhole.port, timeLimitMs: 90_000, ...options },
      (devTools) => use(new CdpClient(connectionOf(devTools))),
    )
  } finally {
    await sinkhole.close()
  }
}

/** The version that a test capture names in its user agent. */
export const TEST_VERSION = '0.0.0-test'

export interface Tab extends CaptureTab {
  tree: TargetTree
}

/** One capture in its own context: its settings applied to the page and every frame, its table watching. */
export async function openTab(
  client: CdpClient,
  settings: Omit<PageSettingsOptions, 'version'> = {},
): Promise<Tab> {
  const resolved = await resolvePageSettings(client, { version: TEST_VERSION, ...settings })
  const table = new RequestTable(client)
  const context = await createContext(client)
  const page = await openPage(client, context)
  await applyPageSettings({ kind: 'page', session: page.session }, resolved)
  await table.watch(page.session)
  const tree = await TargetTree.start(client, page, {
    onTarget: async (target) => {
      await applyPageSettings(target, resolved)
      await table.watch(target.session, target.gone)
    },
    onPrerenderShown: (target) => applyViewport(target, resolved),
  })
  return { client, context, page, table, tree }
}

export async function closeTab(tab: Tab): Promise<void> {
  tab.table.stop()
  tab.tree.stop()
  await tab.context.dispose()
}

/** Below the browser's own limit for a test, so that a step that does not settle names itself. */
const STEP_LIMIT_MS = 100_000

/** A new tab, closed afterwards whatever `use` does; opening and closing each run under a step limit. */
export async function inTab<T>(
  client: CdpClient,
  use: (tab: Tab) => Promise<T>,
  settings?: Parameters<typeof openTab>[1],
): Promise<T> {
  const tab = await withinLimit('opening a tab', STEP_LIMIT_MS, openTab(client, settings))
  try {
    return await use(tab)
  } finally {
    await withinLimit('closing a tab', STEP_LIMIT_MS, closeTab(tab))
  }
}

/** The records of a capture's items: the chunks of resource bytes are left out. */
export async function collectRecords(items: AsyncIterable<CaptureItem>): Promise<CaptureRecord[]> {
  const collected: CaptureRecord[] = []
  for await (const item of items) {
    if (item.kind !== 'chunk') collected.push(item)
  }
  return collected
}

/** A sink that keeps what it is given. */
export function memorySink() {
  const chunks: Uint8Array[] = []
  const sink: Sink = {
    write: async (bytes) => {
      chunks.push(bytes)
    },
  }
  return { sink, bytes: () => Buffer.concat(chunks), writes: () => chunks.length }
}

/** `packTopFrame` on a new tab: the report and the file's bytes. */
export function packPage(
  client: CdpClient,
  url: string,
  tabSettings?: Parameters<typeof openTab>[1],
) {
  return inTab(
    client,
    async (tab) => {
      const out = memorySink()
      const report = await withinLimit(
        `packing ${url}`,
        STEP_LIMIT_MS,
        packTopFrame(tab, url, { sink: out.sink, version: TEST_VERSION }),
      )
      return { report, bytes: out.bytes() }
    },
    tabSettings,
  )
}

/** The fixture server of one test file, started before its tests and closed after them; Bun skips the tests that need it, so it starts none. */
export function useFixtureServer(): () => FixtureServer {
  let server: FixtureServer | undefined
  before(async () => {
    if (!('bun' in process.versions)) server = await startFixtureServer()
  })
  after(async () => {
    await server?.close()
  })
  return () => {
    if (server === undefined) throw new Error('the fixture server did not start')
    return server
  }
}
