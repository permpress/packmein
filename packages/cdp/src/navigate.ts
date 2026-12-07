import { type Loss, PackmeinError } from '@packmein/core'
import { type CdpClient, CdpError, type CdpSendOptions, type CdpSession } from './client.ts'
import type { CaptureContext, OpenedPage } from './context.ts'
import type { RequestRecord, RequestTable } from './requests.ts'
import type { TargetTree } from './targets.ts'
import {
  type PageWaits,
  QUIET_MS,
  type ResolvedTimeouts,
  realClock,
  resolveTimeouts,
  type StopReason,
  type Timeouts,
  waitDeadline,
  waitForPage,
} from './wait.ts'

/** The error page that Chrome shows when a navigation fails. */
const CHROME_ERROR_SCHEME = 'chrome-error:'
/** The documents that a capture can copy. */
const HTML_TYPES: ReadonlySet<string> = new Set(['text/html', 'application/xhtml+xml'])
/** A word of Chrome's that goes into an error message, cut so that a hostile page cannot flood it. */
const MAX_CHROME_TEXT = 200
/** Lets the navigation's own deadline, not the client's default timeout, end a slow `Page.navigate`. */
const COMMAND_SLACK_MS = 1_000
/** A page that navigates or frames without end cannot grow what the watch remembers past this. */
const MAX_TRACKED_LOADERS = 1_000
const WAIT_TIMED_OUT = 'wait-timed-out'

export interface CaptureTab {
  client: CdpClient
  context: CaptureContext
  page: OpenedPage
  /** Watching the page's session, and every frame and worker below it. */
  table: RequestTable
  /** The targets below the page, which the capture sets up and reads. */
  tree: TargetTree
}

export interface NavigateOptions {
  timeouts?: Timeouts | undefined
  /**
   * `performance.now()` at the start of the capture. Starting Chrome counts toward `totalMs`: a
   * first start has taken 17 seconds. Default: when `navigate` is called.
   */
  startedAt?: number | undefined
  signal?: AbortSignal | undefined
}

export interface NavigationResult {
  /**
   * The address of the document that the page ended on, after redirects and client navigations.
   * It is as Chrome has it, user name and token parameters included: clean it before recording it.
   */
  finalUrl: string
  /**
   * The loader of the document that was copied-ready: Chrome's id for that one document, which a
   * reload of the same address does not keep. A copy compares it to be sure it reads the document
   * that was waited for.
   */
  loaderId: string
  /** The status of that document's last response. */
  status: number
  mimeType: string
  stopReason: StopReason
  /** `wait-timed-out` when a wait ended at its limit; the file is then partial. */
  losses: Loss[]
}

function chromeText(value: unknown): string {
  const text = typeof value === 'string' ? value : ''
  return text.slice(0, MAX_CHROME_TEXT).replace(/[^\x20-\x7e]/g, '?')
}

/** Only `http:` and `https:` are navigated to: a `file:`, `data:`, `javascript:` or `chrome:` address never reaches Chrome. */
function webAddress(url: unknown): string {
  if (typeof url !== 'string') {
    throw new PackmeinError('INVALID_INPUT', 'the address must be a string')
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new PackmeinError('INVALID_INPUT', 'the address is not a valid URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new PackmeinError('INVALID_INPUT', 'only http: and https: addresses can be captured')
  }
  return parsed.href
}

/** No page or frame of the capture may write a file: a download is refused, not saved. */
export async function denyDownloads(
  client: CdpClient,
  context: CaptureContext,
  options?: CdpSendOptions,
): Promise<void> {
  await client.send(
    'Browser.setDownloadBehavior',
    { behavior: 'deny', browserContextId: context.browserContextId },
    options,
  )
}

/**
 * The page's load events and main-frame commits, kept from before the navigation starts. A load
 * counts only for a document that this navigation committed, so the load of an earlier document
 * (the empty page that was open first) never ends the wait.
 */
function watchPage(session: CdpSession) {
  const loaders: string[] = []
  const loadedLoaders = new Set<string>()
  const listeners = new Set<() => void>()
  let initialLoader: string | undefined
  let markLoaded = () => {}
  const loaded = new Promise<void>((resolve) => {
    markLoaded = resolve
  })
  const isLoaded = () =>
    initialLoader !== undefined &&
    [initialLoader, ...loaders].some((loader) => loadedLoaders.has(loader))
  const stop = session.on(({ method, params }) => {
    if (method === 'Page.lifecycleEvent') {
      const { name, loaderId } = (params ?? {}) as { name?: unknown; loaderId?: unknown }
      if (name === 'load' && typeof loaderId === 'string') {
        if (loadedLoaders.size < MAX_TRACKED_LOADERS) loadedLoaders.add(loaderId)
        if (isLoaded()) markLoaded()
      }
    } else if (method === 'Page.frameNavigated') {
      const frame = (params as { frame?: { parentId?: unknown; loaderId?: unknown } } | null)?.frame
      if (typeof frame?.loaderId !== 'string' || frame.parentId !== undefined) return
      if (loaders.includes(frame.loaderId)) return
      if (loaders.length >= MAX_TRACKED_LOADERS) return
      loaders.push(frame.loaderId)
      if (isLoaded()) markLoaded()
      for (const listener of [...listeners]) listener()
    }
  })
  const waits: Pick<PageWaits, 'loaded' | 'navigationCount' | 'onNavigation'> = {
    loaded,
    navigationCount: () => loaders.filter((loader) => loader !== initialLoader).length,
    onNavigation(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  return {
    ...waits,
    /** The document that `Page.navigate` committed; later ones are navigations inside the wait. */
    setInitialLoader(loaderId: string) {
      initialLoader = loaderId
      if (isLoaded()) markLoaded()
    },
    /** The newest main-frame document: the one on show. */
    currentLoader: () => loaders.at(-1) ?? initialLoader,
    stop,
  }
}

/**
 * The request of one document. Chrome gives a navigation request the id of its loader, so this
 * finds the document that is on show and not a navigation that never committed.
 */
function documentOf(table: RequestTable, loaderId: string | undefined): RequestRecord | undefined {
  return table
    .all()
    .find((record) => record.requestId === loaderId && record.resourceType === 'Document')
}

function assertHtmlDocumentLoaded(record: RequestRecord | undefined): RequestRecord {
  if (record === undefined) {
    throw new PackmeinError('NAVIGATION', 'Chrome made no request for the document')
  }
  // A document that answered and then broke off (`window.stop()`, a cut stream) is still on show.
  if (record.state === 'failed' && record.status === undefined) {
    throw new PackmeinError(
      'NAVIGATION',
      `the document failed to load: ${chromeText(record.failure?.errorText)}`,
    )
  }
  if (record.status !== undefined && record.status >= 400) {
    throw new PackmeinError('NAVIGATION', `the page answered with status ${record.status}`)
  }
  const type = (record.mimeType ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  if (type !== '' && !HTML_TYPES.has(type)) {
    throw new PackmeinError('NAVIGATION', `${chromeText(type)} is not a page`)
  }
  return record
}

async function currentUrl(session: CdpSession, signal: AbortSignal | undefined): Promise<string> {
  const history = await session.send<{ currentIndex?: unknown; entries?: unknown }>(
    'Page.getNavigationHistory',
    undefined,
    { signal },
  )
  const entry = Array.isArray(history?.entries)
    ? history.entries[Number(history.currentIndex)]
    : undefined
  const url = (entry as { url?: unknown } | undefined)?.url
  return typeof url === 'string' ? url : ''
}

function assertFinalUrlIsWebPage(url: string): void {
  if (url.startsWith(CHROME_ERROR_SCHEME)) {
    throw new PackmeinError('NAVIGATION', 'Chrome ended on its error page')
  }
  if (!url.startsWith('http:') && !url.startsWith('https:')) {
    throw new PackmeinError('NAVIGATION', 'the page ended on an address that is not a web page')
  }
}

/** Starts the navigation and returns the loader id of the document it commits, or throws a named error. */
async function startNavigation(
  { page }: CaptureTab,
  address: string,
  budgetMs: number,
  signal: AbortSignal | undefined,
): Promise<{ loaderId: string }> {
  // Both the timeout and the command's limit take whole milliseconds, and at least one.
  const wholeMs = Math.max(1, Math.ceil(budgetMs))
  const limit = AbortSignal.timeout(wholeMs)
  let answer: { frameId?: unknown; loaderId?: unknown; errorText?: unknown; isDownload?: unknown }
  try {
    answer = await page.session.send(
      'Page.navigate',
      { url: address },
      {
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
        timeoutMs: wholeMs + COMMAND_SLACK_MS,
      },
    )
  } catch (error) {
    if (signal?.aborted) throw error
    if (limit.aborted) {
      // The navigation goes on in Chrome unless it is stopped; a tab that is kept must not commit late.
      await page.session.send('Page.stopLoading', undefined, { timeoutMs: 1_000 }).catch(() => {})
      throw new PackmeinError('TIMEOUT_NO_SNAPSHOT', 'no document arrived before the time limit')
    }
    // Chrome refuses some addresses with an error reply instead of an `errorText`.
    if (error instanceof CdpError && error.kind === 'command') {
      throw new PackmeinError(
        'NAVIGATION',
        `the navigation was refused: ${chromeText(error.message)}`,
      )
    }
    throw error
  }
  // A download also reports `net::ERR_ABORTED`, so it is told first.
  if (answer?.isDownload === true) {
    throw new PackmeinError('NAVIGATION', 'the address is a download, not a page')
  }
  if (typeof answer?.errorText === 'string' && answer.errorText !== '') {
    throw new PackmeinError('NAVIGATION', `the navigation failed: ${chromeText(answer.errorText)}`)
  }
  if (typeof answer?.loaderId !== 'string') {
    throw new PackmeinError('NAVIGATION', 'Chrome answered the navigation without a document')
  }
  return { loaderId: answer.loaderId }
}

/**
 * Opens `url` in the page of a capture and waits until it is ready to copy: the load event, then a
 * quiet network. Only the host's timers and the protocol's events drive the wait, so it behaves the
 * same with page scripts off. A wait that reaches its limit with a document on show ends with the
 * loss `wait-timed-out` and a partial file; a navigation that commits no document in time fails with
 * `TIMEOUT_NO_SNAPSHOT`. The page and its frames must already carry their settings (`applyPageSettings`),
 * and `table` must watch them.
 */
export async function navigate(
  capture: CaptureTab,
  url: string,
  options: NavigateOptions = {},
): Promise<NavigationResult> {
  const address = webAddress(url)
  const { totalMs, loadMs, settleMs } = resolveTimeouts(options.timeouts)
  const clock = realClock
  const navigationStart = clock.now()
  const startedAt = options.startedAt ?? navigationStart
  if (!Number.isFinite(startedAt) || startedAt > navigationStart) {
    throw new PackmeinError(
      'INVALID_INPUT',
      'startedAt must be an earlier performance.now() reading',
    )
  }
  const deadlineAt = waitDeadline(startedAt, totalMs)
  const loadUntil = Math.min(navigationStart + loadMs, deadlineAt)
  const { client, context, page, table } = capture
  // Commands before the navigation obey the abort signal and the capture's deadline too.
  // Each gets only what is left, so that three slow commands cannot spend the budget three times.
  const setupCommandOptions = () => ({
    signal: options.signal,
    timeoutMs: Math.max(1, Math.ceil(deadlineAt - clock.now())) + COMMAND_SLACK_MS,
  })

  await denyDownloads(client, context, setupCommandOptions())
  await page.session.send('Page.enable', undefined, setupCommandOptions())
  await page.session.send(
    'Page.setLifecycleEventsEnabled',
    { enabled: true },
    setupCommandOptions(),
  )
  const watching = watchPage(page.session)
  try {
    const { loaderId } = await startNavigation(
      capture,
      address,
      loadUntil - clock.now(),
      options.signal,
    )
    watching.setInitialLoader(loaderId)
    // The document's request is in the table now, which `whenQuiet` needs: asked before the first
    // request, it reads a silent table as a quiet page.
    assertHtmlDocumentLoaded(documentOf(table, loaderId))
    const stopReason = await waitForPage(
      { ...watching, quiet: (signal) => table.whenQuiet(QUIET_MS, signal) },
      { loadUntil, settleMs, deadlineAt },
      { signal: options.signal },
    )
    // A document that the table has no request for (a full table) falls back to the first one.
    const document = assertHtmlDocumentLoaded(
      documentOf(table, watching.currentLoader()) ?? documentOf(table, loaderId),
    )
    const finalUrl = await currentUrl(page.session, options.signal)
    assertFinalUrlIsWebPage(finalUrl)
    return {
      finalUrl,
      loaderId: watching.currentLoader() ?? loaderId,
      status: document.status ?? 0,
      mimeType: document.mimeType ?? '',
      stopReason,
      losses: stopReason === 'settled' ? [] : [timedOut(stopReason, { loadMs, settleMs, totalMs })],
    }
  } finally {
    watching.stop()
  }
}

function timedOut(
  stopReason: Exclude<StopReason, 'settled'>,
  limits: Pick<ResolvedTimeouts, 'loadMs' | 'settleMs' | 'totalMs'>,
): Loss {
  const detail =
    stopReason === 'load-timeout'
      ? `the page's load event had not fired within ${limits.loadMs} ms, or the capture's time limit of ${limits.totalMs} ms came first`
      : `the network was not quiet within ${limits.settleMs} ms of the load, or the capture's time limit of ${limits.totalMs} ms came first`
  return { code: WAIT_TIMED_OUT, detail }
}
