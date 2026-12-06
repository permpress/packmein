import { type Loss, PackmeinError } from '@packmein/core'
import type { CdpClient, CdpSession } from './client.ts'
import type { CaptureContext, OpenedPage } from './context.ts'
import type { RequestRecord, RequestTable } from './requests.ts'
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
const WAIT_TIMED_OUT = 'wait-timed-out'

export interface CaptureTab {
  client: CdpClient
  context: CaptureContext
  page: OpenedPage
  /** Watching the page's session, and every frame and worker below it. */
  table: RequestTable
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
  /** The address of the document that the page ended on, after redirects and client navigations. */
  finalUrl: string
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
  let parsed: URL
  try {
    parsed = new URL(url as string)
  } catch {
    throw new PackmeinError('INVALID_INPUT', 'the address is not a valid URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new PackmeinError('INVALID_INPUT', 'only http: and https: addresses can be captured')
  }
  return parsed.href
}

/** No page or frame of the capture may write a file: a download is refused, not saved. */
export async function denyDownloads(client: CdpClient, context: CaptureContext): Promise<void> {
  await client.send('Browser.setDownloadBehavior', {
    behavior: 'deny',
    browserContextId: context.browserContextId,
  })
}

/** The page's load events and main-frame commits, kept from before the navigation starts. */
function watchPage(session: CdpSession) {
  const loaders: string[] = []
  const listeners = new Set<() => void>()
  let initialLoader: string | undefined
  let markLoaded = () => {}
  const loaded = new Promise<void>((resolve) => {
    markLoaded = resolve
  })
  const stop = session.on(({ method, params }) => {
    if (method === 'Page.loadEventFired') {
      markLoaded()
    } else if (method === 'Page.frameNavigated') {
      const frame = (params as { frame?: { parentId?: unknown; loaderId?: unknown } } | null)?.frame
      if (typeof frame?.loaderId !== 'string' || frame.parentId !== undefined) return
      if (loaders.includes(frame.loaderId)) return
      loaders.push(frame.loaderId)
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
    setInitialLoader(loaderId: unknown) {
      if (typeof loaderId === 'string') initialLoader = loaderId
    },
    stop,
  }
}

/** The newest document request of the main frame: after a client redirect, the page that is shown. */
function latestDocument(table: RequestTable, frameId: string): RequestRecord | undefined {
  return table
    .forFrame(frameId)
    .filter((record) => record.resourceType === 'Document')
    .at(-1)
}

function requirePage(record: RequestRecord | undefined): RequestRecord {
  if (record === undefined) {
    throw new PackmeinError('NAVIGATION', 'Chrome made no request for the document')
  }
  if (record.state === 'failed') {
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

async function currentUrl(session: CdpSession): Promise<string> {
  const history = await session.send<{ currentIndex?: unknown; entries?: unknown }>(
    'Page.getNavigationHistory',
  )
  const entry = Array.isArray(history?.entries)
    ? history.entries[Number(history.currentIndex)]
    : undefined
  const url = (entry as { url?: unknown } | undefined)?.url
  return typeof url === 'string' ? url : ''
}

function requireDocument(url: string): void {
  if (url.startsWith(CHROME_ERROR_SCHEME)) {
    throw new PackmeinError('NAVIGATION', 'Chrome ended on its error page')
  }
  if (url === '' || url === 'about:blank') {
    throw new PackmeinError('NAVIGATION', 'no document was shown')
  }
}

/** Starts the navigation and answers the committed document's frame, or fails with a named error. */
async function commit(
  { page }: CaptureTab,
  address: string,
  budgetMs: number,
  signal: AbortSignal | undefined,
): Promise<{ frameId: string; loaderId: unknown }> {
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
    if (signal?.aborted || !limit.aborted) throw error
    throw new PackmeinError('TIMEOUT_NO_SNAPSHOT', 'no document arrived before the time limit')
  }
  // A download also reports `net::ERR_ABORTED`, so it is told first.
  if (answer?.isDownload === true) {
    throw new PackmeinError('NAVIGATION', 'the address is a download, not a page')
  }
  if (typeof answer?.errorText === 'string' && answer.errorText !== '') {
    throw new PackmeinError('NAVIGATION', `the navigation failed: ${chromeText(answer.errorText)}`)
  }
  if (typeof answer?.frameId !== 'string') {
    throw new PackmeinError('NAVIGATION', 'Chrome answered the navigation without a frame')
  }
  return { frameId: answer.frameId, loaderId: answer.loaderId }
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
  const startedAt = options.startedAt ?? clock.now()
  const deadlineAt = waitDeadline(startedAt, totalMs)
  const loadUntil = Math.min(startedAt + loadMs, deadlineAt)
  const { client, context, page, table } = capture

  await denyDownloads(client, context)
  await page.session.send('Page.enable')
  const watching = watchPage(page.session)
  try {
    const { frameId, loaderId } = await commit(
      capture,
      address,
      loadUntil - clock.now(),
      options.signal,
    )
    watching.setInitialLoader(loaderId)
    // The document's request is in the table now, which `whenQuiet` needs: asked before the first
    // request, it reads a silent table as a quiet page.
    requirePage(latestDocument(table, frameId))
    const stopReason = await waitForPage(
      { ...watching, quiet: (signal) => table.whenQuiet(QUIET_MS, signal) },
      { loadUntil, settleMs, deadlineAt },
      { signal: options.signal },
    )
    const finalUrl = await currentUrl(page.session)
    requireDocument(finalUrl)
    const document = requirePage(latestDocument(table, frameId))
    return {
      finalUrl,
      status: document.status ?? 0,
      mimeType: document.mimeType ?? '',
      stopReason,
      losses: stopReason === 'settled' ? [] : [timedOut(stopReason, { loadMs, settleMs, totalMs })],
    }
  } finally {
    watching.stop()
  }
}

function timedOut(stopReason: Exclude<StopReason, 'settled'>, limits: ResolvedTimeouts): Loss {
  const detail =
    stopReason === 'load-timeout'
      ? `the page's load event had not fired within ${limits.loadMs} ms, or the capture's time limit of ${limits.totalMs} ms came first`
      : `the network was not quiet within ${limits.settleMs} ms of the load, or the capture's time limit of ${limits.totalMs} ms came first`
  return { code: WAIT_TIMED_OUT, detail }
}
