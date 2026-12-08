// Checks a saved file twice: by the static scan, and by opening it from disk in an isolated browser.
// The browser shows less than all there is: see the limits on `checkOffline`. Its load signals cover
// each other: the sinkhole sees connections, the network events see requests that never connect, and
// the policy issues name what the file's own policy blocked. Its debugger reports each script that
// Chrome compiles, and a snapshot of the page holds what it shows.
//
// The watching of a page in that browser is here too: `watchPage` and `watchIsolated` also serve
// the opening of live pages.
import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  type DevTools,
  type DevToolsEvent,
  FRAMES_ON_THE_PAGE_SESSION,
  withIsolatedChrome,
} from './chrome.ts'
import { type FrameFollower, followFrames, isTargetGoneError, WATCHED_DOMAINS } from './frames.ts'
import { checkInEngine, type PlaywrightEngine } from './open-offline-engines.ts'
import { fallQuiet, unlessAborted } from './quiet.ts'
import { type ResourceReads, readResourceBodies } from './resource-reads.ts'
import {
  backToFront,
  type Finding,
  type FindingKind,
  findSecrets,
  type Reading,
  refuseEmptySecret,
  scanFile,
  shortAddress,
} from './scan.ts'
import { serviceWorkersAreSettled } from './service-workers.ts'
import { startSinkhole } from './sinkhole.ts'

// A first start of Chrome on a busy machine has taken 17 seconds.
export const TIME_LIMIT_MS = 60_000
// Requests for these load nothing from outside the file.
const EMBEDDED = /^(data|about):/

/** The part of a `Network.requestWillBeSent` event read here and by the opening of live pages. */
export interface RequestSent {
  requestId: string
  /** What Chrome files the request under, such as "Document" for the page of a frame. */
  type: string
  /** The frame that asks; absent for some, such as a worker. */
  frameId?: string
  request: {
    url: string
    urlFragment?: string
    headers: Record<string, string>
    /** True when the request has a body, which `postData` leaves out for some, such as a blob. */
    hasPostData?: boolean
    postData?: string
  }
}

/** What `Network.getRequestPostData` answers. */
interface RequestBody {
  postData: string
  base64Encoded: boolean
}

interface ScriptSeen {
  /** The address of what holds the script, which the script cannot rename; empty for some. */
  embedderName?: string
  executionContextAuxData?: { isDefault: boolean }
}

/** The part of `DOMSnapshot.captureSnapshot` read here. Texts are indexes into `strings`. */
export interface Snapshot {
  strings: string[]
  documents: SnapshotDocument[]
}

export interface SnapshotDocument {
  /** How far the document is scrolled; its boxes are in the document's own coordinates. */
  scrollOffsetX?: number
  scrollOffsetY?: number
  nodes: {
    nodeType: number[]
    nodeName: number[]
    nodeValue: number[]
    backendNodeId: number[]
    /** For each image, the address it shows, as indexes into `strings`; only for images. */
    currentSourceURL: { index: number[]; value: number[] }
    /** For the nodes of frames in this process, the index of the document that each holds. */
    contentDocumentIndex: { index: number[]; value: number[] }
    /** For each node, the index of its parent; -1 for a document. */
    parentIndex: number[]
    /** For each node, the names and values of its attributes in turn. */
    attributes: number[][]
    /** For the inputs, the value, as indexes into `strings`; text areas are in `textValue`. */
    inputValue: { index: number[]; value: number[] }
    /** For the text areas, the value, as indexes into `strings`. */
    textValue: { index: number[]; value: number[] }
    /** The nodes of the checkboxes and radio buttons that are checked. */
    inputChecked: { index: number[] }
    /** The nodes of the options that are selected. */
    optionSelected: { index: number[] }
  }
  layout: {
    /** For each laid-out node, the index of its DOM node. */
    nodeIndex: number[]
    /** For each laid-out node, its box as x, y, width and height. */
    bounds: number[][]
    /** For each laid-out node, the values of `SNAPSHOT_STYLES` in order, as indexes into `strings`. */
    styles: number[][]
    text: number[]
  }
}

export const ELEMENT_NODE = 1
export const TEXT_NODE = 3

/** The styles that a snapshot reports for each laid-out node, in this order. */
const SNAPSHOT_STYLES = ['visibility', 'opacity', 'content-visibility', 'font-family'] as const

/** Where each style stands in the values that a snapshot gives for a laid-out node. */
export const STYLE_AT = { visibility: 0, opacity: 1, contentVisibility: 2, fontFamily: 3 } as const

interface IssueAdded {
  issue: { details: { contentSecurityPolicyIssueDetails?: PolicyIssue } }
}

interface PolicyIssue {
  violatedDirective: string
  /** Absent when the policy blocked something written in the file itself, such as a script. */
  blockedURL?: string
}

/**
 * Where a finding of the browser run says it was seen. No finding of the static scan is at one of
 * these.
 */
export const BROWSER_SIGNALS = [
  'sinkhole',
  'browser request',
  'browser script',
  'browser page',
  'content security policy',
  'name lookup',
] as const
export type BrowserSignal = (typeof BROWSER_SIGNALS)[number]

const browserFinding = (
  where: BrowserSignal,
  detail: string,
  kind: FindingKind = 'load',
): Finding => ({ kind, where, detail })

// The request for the file itself carries the identifier of the navigation that asked for it.
const isForTheFile = ({ requestId }: RequestSent, navigationLoaderId: string): boolean =>
  requestId === navigationLoaderId

function requestFindings(requestSent: RequestSent, navigationLoaderId: string): Finding[] {
  const { request } = requestSent
  if (isForTheFile(requestSent, navigationLoaderId) || EMBEDDED.test(request.url)) return []
  return [browserFinding('browser request', `requested ${shortAddress(request.url)}`)]
}

function policyFindings({ issue }: IssueAdded): Finding[] {
  const policy = issue.details.contentSecurityPolicyIssueDetails
  if (!policy) return []
  const { violatedDirective, blockedURL } = policy
  const blocked = blockedURL ? shortAddress(blockedURL) : 'something in the file'
  const kind = violatedDirective.startsWith('script') ? 'script' : 'load'
  return [
    browserFinding('content security policy', `${violatedDirective} blocked ${blocked}`, kind),
  ]
}

function scriptFindings(
  { embedderName = '', executionContextAuxData }: ScriptSeen,
  verb: 'compiled' | 'could not parse',
): Finding[] {
  // When a load fails, Chrome puts an error page of its own in place of the page. That page's address
  // starts with "chrome-error:", and its scripts are Chrome's. Chrome also runs scripts of its own in
  // isolated worlds, which are script contexts apart from the default one where a page's scripts run.
  const isChromesOwn =
    executionContextAuxData?.isDefault === false || embedderName.startsWith('chrome-error:')
  if (isChromesOwn) return []
  const source = embedderName ? shortAddress(embedderName) : 'no address'
  return [browserFinding('browser script', `${verb} a script from ${source}`, 'script')]
}

function eventFindings({ method, params }: DevToolsEvent, navigationLoaderId: string): Finding[] {
  if (method === 'Network.requestWillBeSent')
    return requestFindings(params as RequestSent, navigationLoaderId)
  if (method === 'Audits.issueAdded') return policyFindings(params as IssueAdded)
  if (method === 'Debugger.scriptParsed') return scriptFindings(params as ScriptSeen, 'compiled')
  if (method === 'Debugger.scriptFailedToParse')
    return scriptFindings(params as ScriptSeen, 'could not parse')
  return []
}

const browserReading = (where: BrowserSignal, text: string): Reading => ({ where, text })

/** The request that an event reports, unless it is the one for the file itself. */
function requestOfPage(
  { method, params }: DevToolsEvent,
  navigationLoaderId: string,
): RequestSent | undefined {
  if (method !== 'Network.requestWillBeSent') return undefined
  const requestSent = params as RequestSent
  return isForTheFile(requestSent, navigationLoaderId) ? undefined : requestSent
}

/** What an event shows the page sending: addresses, headers and the body it holds. */
function requestReadings(event: DevToolsEvent, navigationLoaderId: string): Reading[] {
  const toReading = (text: string) => browserReading('browser request', text)
  if (event.method === 'Network.webSocketCreated')
    return [toReading((event.params as { url: string }).url)]
  const requestSent = requestOfPage(event, navigationLoaderId)
  if (!requestSent) return []
  const { url, urlFragment = '', headers, postData = '' } = requestSent.request
  const headerLines = Object.entries(headers).map(([name, value]) => `${name}: ${value}`)
  return [url + urlFragment, ...headerLines, postData].map(toReading)
}

/** Sends a command to the page, or to the session of a frame in another process. */
type SendToPage = <Result>(method: string, params?: object, sessionId?: string) => Promise<Result>

/**
 * Asks for each body that its request's event leaves out. One that cannot be had is a finding,
 * unless `watchingFailed` has aborted: then this throws, as the page or the browser is gone.
 * `events` may grow meanwhile: the loop also reaches the requests reported while a body is awaited.
 */
async function readLeftOutBodies(
  events: readonly DevToolsEvent[],
  navigationLoaderId: string,
  sendToPage: SendToPage,
  watchingFailed: AbortSignal,
): Promise<{ findings: Finding[]; sent: Reading[] }> {
  const findings: Finding[] = []
  const bodies: Reading[] = []
  for (const event of events) {
    const requestSent = requestOfPage(event, navigationLoaderId)
    if (!requestSent?.request.hasPostData || requestSent.request.postData !== undefined) continue
    const { requestId, request } = requestSent
    const { sessionId } = event
    try {
      const body = await sendToPage<RequestBody>(
        'Network.getRequestPostData',
        { requestId },
        sessionId,
      )
      const { postData, base64Encoded } = body
      const text = base64Encoded ? Buffer.from(postData, 'base64').toString('utf8') : postData
      bodies.push(browserReading('browser request', text))
    } catch (error) {
      watchingFailed.throwIfAborted()
      const detail = `could not read the body sent to ${shortAddress(request.url)}: ${error}`
      findings.push(browserFinding('browser request', detail, 'unreadable'))
    }
  }
  return { findings, sent: bodies }
}

/**
 * Every string the snapshot holds, attributes and the values of inputs included, and the text of
 * each document joined, so that tags in the middle of a word do not hide it. Each joined text is
 * also read from its end, as a bidirectional override or a reversed row shows it.
 */
function pageReadings({ documents, strings }: Snapshot): Reading[] {
  // An index of -1 stands for no text.
  const join = (indexes: number[]) => indexes.map((index) => strings[index] ?? '').join('')
  const documentTexts = documents.flatMap(({ nodes, layout }) => [
    join(nodes.nodeValue.filter((_, nodeIndex) => nodes.nodeType[nodeIndex] === TEXT_NODE)),
    // Only the laid-out text holds what CSS adds.
    join(layout.text),
  ])
  return [...strings, ...documentTexts, ...documentTexts.map(backToFront)].map((text) =>
    browserReading('browser page', text),
  )
}

/** What `pageReadings` finds in the page and in each frame in another process. */
function treeReadings({ snapshot, frames }: SnapshotTree): Reading[] {
  return [...pageReadings(snapshot), ...[...frames.values()].flatMap(treeReadings)]
}

/** Why the page of this session can no longer be watched, if the event says so. */
export function pageFailure(
  { method, params, sessionId }: DevToolsEvent,
  pageSessionId: string,
): string | undefined {
  if (method === 'Inspector.targetCrashed' && sessionId === pageSessionId) return 'the page crashed'
  if (
    method === 'Target.detachedFromTarget' &&
    (params as { sessionId: string }).sessionId === pageSessionId
  )
    return 'the page went away'
  return undefined
}

export interface PageReport {
  /** The requests, scripts and policy issues of the page, and each body that could not be read. */
  findings: Finding[]
  /** What the page held once quiet, to be searched for secrets. */
  shown: Reading[]
  /** The addresses the page asked for, with the headers and bodies it sent, to be searched too. */
  sent: Reading[]
  /** The page once quiet, taken at one moment. */
  snapshot: Snapshot
  /** `snapshot` with the snapshots of the frames of the page that run in other processes. */
  tree: SnapshotTree
  /** The events that arrived before the snapshot did. */
  eventsBySnapshot: readonly DevToolsEvent[]
  /** The address of the document that took the place of the one asked for, if one did. */
  replacedBy: string | undefined
  /** What the page loaded of images and fonts and its style sheets; only if it was asked for. */
  resources: ResourceReads | undefined
  /** The PNG of the viewport once the page was quiet and its animations stopped; only if asked for. */
  screenshot: Buffer | undefined
}

/** What a page is asked to read besides what every page reports. */
export interface ReadOptions {
  /** Whether `PageReport.resources` is read; it is not if left out. */
  readResources?: boolean | undefined
  /** Whether `PageReport.screenshot` is taken; it is not if left out. */
  readPixels?: boolean | undefined
}

/** The size, in CSS pixels, at which the pixels of a page are read, at a scale of one. */
const SCREENSHOT_VIEWPORT = { width: 800, height: 600 }

/** What `Page.getFrameTree` answers, as far as it is read here. */
interface FrameTree {
  frameTree: { frame: { loaderId: string; url: string } }
}

/** The part read here of an animation in the event that reports its start. */
interface AnimationStarted {
  animation: {
    id: string
    source: { delay: number; endDelay: number; duration: number; iterations?: number }
  }
}

/**
 * Where an animation rests so that the snapshot does not depend on the moment it is taken: at its
 * end, which is what a person sees once it is over, or, when it never ends, at its start.
 * `iterations` is left out of an animation that repeats forever.
 */
function restingTime({ source }: AnimationStarted['animation']): number {
  const { delay, endDelay, duration, iterations } = source
  return iterations === undefined ? 0 : delay + duration * iterations + endDelay
}

/**
 * Stops every animation that started before now, at the place `restingTime` names. The rate goes to
 * zero first, so that no time passes between the seeks and the snapshot; the events are read after
 * that, so that an animation that started meanwhile is seeked too. One that starts after this keeps
 * running.
 */
async function freezeAnimations(
  events: readonly DevToolsEvent[],
  sessionId: string,
  sendToPage: SendToPage,
): Promise<void> {
  const send = <Result>(method: string, params: object) =>
    sendToPage<Result>(method, params, sessionId)
  await send('Animation.setPlaybackRate', { playbackRate: 0 })
  const started = events
    .filter(
      (event) => event.method === 'Animation.animationStarted' && event.sessionId === sessionId,
    )
    .map(({ params }) => (params as AnimationStarted).animation)
  for (const animation of started)
    await send('Animation.seekAnimations', {
      animations: [animation.id],
      currentTime: restingTime(animation),
    })
}

/** The PNG of the viewport, which the animations stopped by the snapshot leave as they rest. */
async function takeScreenshot(sendToPage: SendToPage): Promise<Buffer> {
  const { data } = await sendToPage<{ data: string }>('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: false,
  })
  return Buffer.from(data, 'base64')
}

/** The snapshot of a document, with those of the frames in other processes that it holds. */
export interface SnapshotTree {
  snapshot: Snapshot
  /** By the `backendNodeId` of the element in this document that holds each frame. */
  frames: Map<number, SnapshotTree>
}

/**
 * Takes the snapshot of the document of the session, then those of its frames in other processes.
 * Animations are stopped first, in each session.
 */
async function captureFrameTree(
  sessionId: string,
  followed: FrameFollower,
  events: readonly DevToolsEvent[],
  sendToPage: SendToPage,
): Promise<SnapshotTree> {
  await freezeAnimations(events, sessionId, sendToPage)
  const snapshot = await sendToPage<Snapshot>(
    'DOMSnapshot.captureSnapshot',
    { computedStyles: SNAPSHOT_STYLES },
    sessionId,
  )
  const frames = new Map<number, SnapshotTree>()
  const children = followed.children()
  for (const child of children.filter(({ parentSessionId }) => parentSessionId === sessionId)) {
    const owner = await sendToPage<{ backendNodeId: number }>(
      'DOM.getFrameOwner',
      { frameId: child.frameId },
      sessionId,
    ).catch((error: unknown) => {
      // Only this answer says that the frame is gone from the page; the page's own loss is not it.
      if (/Frame with the given id was not found/.test(`${error}`)) return undefined
      throw error
    })
    if (!owner) continue
    try {
      frames.set(
        owner.backendNodeId,
        await captureFrameTree(child.sessionId, followed, events, sendToPage),
      )
    } catch (error) {
      // A frame that went to another process, or away, after it was attached has no text.
      if (!followed.isGone(child.sessionId) && !isTargetGoneError(error)) throw error
    }
  }
  return { snapshot, frames }
}

/** Opens an empty page in the browser and attaches to it; the answer is the session that commands for the page name. */
export async function attachNewPage(devTools: DevTools): Promise<string> {
  const { targetId } = await devTools.send<{ targetId: string }>('Target.createTarget', {
    url: 'about:blank',
  })
  const { sessionId } = await devTools.send<{ sessionId: string }>('Target.attachToTarget', {
    targetId,
    flatten: true,
  })
  return sessionId
}

/**
 * The longest the read waits for the page's service workers to finish starting. A worker that
 * waits for another to leave, or whose install never ends, does not finish, and the page is read
 * without it, as it was before the wait.
 */
const SERVICE_WORKER_LIMIT_MS = 10_000

/**
 * Opens `url` in a new page of the browser and reports what the page does. `countConnections` only
 * helps to tell when the page has fallen quiet, so its count must never fall; reporting the
 * connections is the caller's job.
 */
export async function watchPage(
  devTools: DevTools,
  url: string,
  countConnections: () => number,
  { readResources = false, readPixels = false }: ReadOptions = {},
): Promise<PageReport> {
  const sessionId = await attachNewPage(devTools)
  const pageLost = new AbortController()
  const watchingFailed = AbortSignal.any([devTools.closed, pageLost.signal])
  const events: DevToolsEvent[] = []
  const loaded = Promise.withResolvers<void>()
  let isFileRequested = false
  // Listening starts before the domains are enabled, so that no report of the page's loss is missed.
  devTools.listen((event) => {
    const failure = pageFailure(event, sessionId)
    if (failure) pageLost.abort(new Error(failure))
    events.push(event)
    // A load event from before the file was asked for belongs to the empty page.
    if (isFileRequested && event.method === 'Page.loadEventFired' && event.sessionId === sessionId)
      loaded.resolve()
  })
  // A page that is lost may leave a command unanswered, so every wait for it ends with the loss.
  const sendToPage: SendToPage = <Result>(
    method: string,
    params: object = {},
    session = sessionId,
  ) => unlessAborted(watchingFailed, devTools.send<Result>(method, params, session))
  // Animation is enabled with the rest, as `freezeAnimations` reads its start events.
  // The style sheets are asked of Chrome's CSS domain, which reports each as it is enabled.
  const extraDomains = readResources ? ['DOM', 'CSS'] : []
  for (const domain of [...WATCHED_DOMAINS, ...extraDomains]) await sendToPage(`${domain}.enable`)
  // Frames in other processes are attached as they appear, and wait to be set up like the page.
  const followed = followFrames(devTools, sessionId, extraDomains)
  // A service worker reports its registration's failures here, and no other session does.
  await sendToPage('ServiceWorker.enable')
  await followed.begin()
  // A "debugger" statement would otherwise stop the page until the time limit.
  await sendToPage('Debugger.setSkipAllPauses', { skip: true })
  if (readPixels)
    await sendToPage('Emulation.setDeviceMetricsOverride', {
      ...SCREENSHOT_VIEWPORT,
      deviceScaleFactor: 1,
      mobile: false,
    })
  isFileRequested = true
  const { loaderId, errorText } = await sendToPage<{ loaderId: string; errorText?: string }>(
    'Page.navigate',
    { url },
  )
  if (errorText) throw new Error(`could not open ${url}: ${errorText}`)
  await unlessAborted(watchingFailed, loaded.promise)
  await fallQuiet(() => events.length + countConnections(), watchingFailed, {
    isSettled: () => serviceWorkersAreSettled(events),
    settleLimitMs: SERVICE_WORKER_LIMIT_MS,
  })
  await unlessAborted(watchingFailed, followed.settled())
  const attached = followed.attachedCount()
  const tree = await captureFrameTree(sessionId, followed, events, sendToPage)
  // A frame that came while the others were read may have been caught before it was set up.
  await unlessAborted(watchingFailed, followed.settled())
  if (followed.attachedCount() !== attached)
    throw new Error('a frame was attached while the page was read')
  const { snapshot } = tree
  const screenshot = readPixels ? await takeScreenshot(sendToPage) : undefined
  const resources = readResources ? await readResourceBodies(events, sendToPage) : undefined
  const eventsBySnapshot = [...events]
  const { frame } = (await sendToPage<FrameTree>('Page.getFrameTree')).frameTree
  // With the debugger off, the script of the next command is not reported as one of the page's.
  await sendToPage('Debugger.disable')
  // A page that hangs without an event would otherwise pass: only an answer shows that it is alive.
  await sendToPage('Runtime.evaluate', { expression: '0' })
  // The last wait, so that no request reported before the return goes without its body.
  const leftOut = await readLeftOutBodies(events, loaderId, sendToPage, watchingFailed)
  return {
    findings: [...events.flatMap((event) => eventFindings(event, loaderId)), ...leftOut.findings],
    shown: treeReadings(tree),
    sent: [...events.flatMap((event) => requestReadings(event, loaderId)), ...leftOut.sent],
    snapshot,
    tree,
    eventsBySnapshot,
    resources,
    screenshot,
    // A move within the document, such as to a fragment, keeps its loader.
    replacedBy: frame.loaderId === loaderId ? undefined : frame.url,
  }
}

/** The engines a saved file can be opened in. */
type Engine = 'chromium' | PlaywrightEngine

export interface CheckOptions {
  /**
   * The engine to open the file in, Chromium (the installed Google Chrome) if left out. Firefox and
   * WebKit are the test builds of `playwright-core`, which show less than Chrome: `UNOBSERVED` in `open-offline-engines.ts` lists what a quiet run there did not check.
   */
  engine?: Engine
  /** Texts that neither the file nor the browser may hold; none if left out. */
  secrets?: readonly string[]
  /**
   * How long the work with the browser may take, 60 seconds if left out; past it the check throws.
   * `withIsolatedChrome` says what happens outside this limit.
   */
  timeLimitMs?: number
  /** The folder that holds the browser's temporary profile. */
  tempRoot?: string
}

export interface IsolatedWatchOptions extends ReadOptions {
  /** The local servers the browser may reach, as `startSinkhole` takes them; none if left out. */
  localOrigins?: readonly string[]
  /** How long the work with the browser may take; `TIME_LIMIT_MS` if left out. */
  timeLimitMs?: number | undefined
  /** The folder that holds the browser's temporary profile. */
  tempRoot?: string | undefined
  /** Hears each event of the browser. */
  listen?: (event: DevToolsEvent) => void
  /**
   * Whether to wait, before the browser stops, for a connection that has not named its
   * destination. True if left out. A caller that discards `notPassedOn` sets it to false and saves
   * the wait. The wait counts against `timeLimitMs`.
   */
  waitsForSilentConnections?: boolean | undefined
  /** Awaited once the page is read and before the browser stops, while the browser is still up. */
  beforeStop?: (() => Promise<void>) | undefined
}

/**
 * Watches `url` in a new isolated browser behind a new sinkhole, and removes both. `notPassedOn`
 * holds the sinkhole's entry for each connection it did not pass on.
 */
export async function watchIsolated(
  url: string,
  {
    localOrigins,
    timeLimitMs = TIME_LIMIT_MS,
    tempRoot,
    listen,
    readResources,
    readPixels,
    waitsForSilentConnections = true,
    beforeStop,
  }: IsolatedWatchOptions = {},
): Promise<{ page: PageReport; notPassedOn: string[]; silentConnections: string[] }> {
  const sinkhole = await startSinkhole(localOrigins)
  try {
    const chromeOptions = {
      proxyPort: sinkhole.port,
      timeLimitMs,
      tempRoot,
      disabledFeatures: FRAMES_ON_THE_PAGE_SESSION,
    }
    const page = await withIsolatedChrome(chromeOptions, async (devTools) => {
      if (listen) devTools.listen(listen)
      const report = await watchPage(devTools, url, sinkhole.arrivals, {
        readResources,
        readPixels,
      })
      // Whatever the caller still has to do with the browser comes first, so that nothing is left
      // between the last check of the sinkhole and the stop.
      await beforeStop?.()
      // Wait before stopping: the stop would cut a connection that is about to name its destination,
      // and it would be listed as naming none. A connection opened after the wait is still listed,
      // as silent, because `notPassedOn()` is read once the browser has stopped.
      if (waitsForSilentConnections) await sinkhole.settled()
      return report
    })
    return {
      page,
      notPassedOn: sinkhole.notPassedOn(),
      silentConnections: sinkhole.silentConnections(),
    }
  } finally {
    await sinkhole.close()
  }
}

async function checkInChrome(
  file: string,
  { secrets = [], timeLimitMs, tempRoot }: CheckOptions,
): Promise<Finding[]> {
  const url = pathToFileURL(file).href
  const { page, notPassedOn } = await watchIsolated(url, { timeLimitMs, tempRoot })
  const connectionFindings = notPassedOn.map((to) =>
    browserFinding('sinkhole', `connection to ${to}`),
  )
  const connectionReadings = notPassedOn.map((to) => browserReading('sinkhole', to))
  // Searched apart, so that a secret the page both shows and sends is reported as both.
  const secretFindings = [page.shown, [...page.sent, ...connectionReadings]].flatMap((readings) =>
    findSecrets(secrets, readings),
  )
  return [...connectionFindings, ...page.findings, ...secretFindings]
}

/**
 * Reports what `scanFile` finds in the saved file at `path`, and what opening it offline in headless
 * Chrome shows: each connection and request it attempts, everything its content security policy
 * blocks, each script Chrome compiles, and each secret in what the page shows or sends. The browser
 * run ends after a quiet second that follows the load event. In Chrome it does not observe name lookups, and
 * misses what waits for a click, a scroll or a longer delay, so an empty list does not show that a
 * file is inert. Throws when a secret is empty, `path` is not a regular file or cannot be opened,
 * the browser or its page fails, or the page does not load and fall quiet within the time limit. See
 * `withIsolatedChrome` for what that limit covers. With `engine: 'firefox'` or `'webkit'` the run
 * shows less, and sees name lookups in Firefox only; `UNOBSERVED` lists the gaps.
 */
export async function checkOffline(path: string, options: CheckOptions = {}): Promise<Finding[]> {
  refuseEmptySecret(options.secrets ?? [])
  const file = resolve(path)
  // Chrome would list a folder, load nothing, and so pass it.
  if (!(await stat(file)).isFile()) throw new Error(`${path} is not a regular file`)
  // An unreadable file must fail with "could not open", so the browser goes before readFile.
  const { engine = 'chromium' } = options
  const browserFindings =
    engine === 'chromium'
      ? await checkInChrome(file, options)
      : await checkInEngine(engine, file, options)
  return [...scanFile(await readFile(file), options.secrets), ...browserFindings]
}
