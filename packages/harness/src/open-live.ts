// Opens a live page for the reference that a saved file is compared with, in a browser that reaches
// the local servers the caller names and nothing else.
import type { DevToolsEvent } from './chrome.ts'
import {
  type PageReport,
  type ReadOptions,
  type RequestSent,
  type Snapshot,
  watchIsolated,
} from './open-offline.ts'
import { shortAddress } from './scan.ts'

/** The parts read here of the events that report how a load went. */
interface LoadAnswered {
  type: string
  response: { url: string; status: number }
}
interface LoadingFailed {
  requestId: string
  type: string
  errorText: string
  blockedReason?: string
  canceled?: boolean
}

interface SocketCreated {
  requestId: string
  url: string
}
interface SocketFailed {
  requestId: string
  errorMessage: string
}
interface FrameDetached {
  frameId: string
  reason: string
}

interface FailedLoad {
  url: string
  /** What Chrome files the request under, such as "Image". */
  type: string
  outcome: string
}

/** What names a request among those of every session, as two processes may number alike. */
const keyOf = ({ sessionId = '', params }: DevToolsEvent): string =>
  `${sessionId}/${(params as { requestId: string }).requestId}`

/** Each load or WebSocket that was answered with an error status, or failed and was not cancelled. */
function failedLoads(events: readonly DevToolsEvent[]): FailedLoad[] {
  const addresses = new Map<string, string>()
  const failed: FailedLoad[] = []
  for (const event of events) {
    const { method, params } = event
    if (method === 'Network.requestWillBeSent') {
      const { request } = params as RequestSent
      addresses.set(keyOf(event), request.url)
    } else if (method === 'Network.responseReceived') {
      const { type, response } = params as LoadAnswered
      if (response.status >= 400)
        failed.push({ url: response.url, type, outcome: `${response.status}` })
    } else if (method === 'Network.loadingFailed') {
      const { type, errorText, blockedReason, canceled } = params as LoadingFailed
      const outcome = blockedReason ? `blocked (${blockedReason})` : errorText
      const url = addresses.get(keyOf(event)) ?? 'an unknown address'
      if (!canceled) failed.push({ url, type, outcome })
    } else if (method === 'Network.webSocketCreated') {
      const { url } = params as SocketCreated
      addresses.set(keyOf(event), url)
    } else if (method === 'Network.webSocketFrameError') {
      // A handshake answered with anything but an upgrade is reported so.
      const { errorMessage } = params as SocketFailed
      const url = addresses.get(keyOf(event)) ?? 'an unknown address'
      failed.push({ url, type: 'WebSocket', outcome: errorMessage })
    }
  }
  return failed
}

/** What each service worker reported going wrong, such as a script that could not be fetched. */
function serviceWorkerErrors(events: readonly DevToolsEvent[]): string[] {
  return events
    .filter(({ method }) => method === 'ServiceWorker.workerErrorReported')
    .map(
      ({ params }) =>
        (params as { errorMessage: { errorMessage: string } }).errorMessage.errorMessage,
    )
}

/**
 * The value of the attribute `name` among a node's `namesAndValues`, which a snapshot lists in
 * turn, a name and then its value; empty when the node has no such attribute.
 */
function attributeValue(
  namesAndValues: readonly number[],
  name: string,
  text: (index: number | undefined) => string,
): string {
  for (let nameAt = 0; nameAt < namesAndValues.length; nameAt += 2)
    if (text(namesAndValues[nameAt]) === name) return text(namesAndValues[nameAt + 1])
  return ''
}

// Each of these, for a request or for a WebSocket's handshake, says that no more is waited for.
const ENDINGS = new Set([
  'Network.loadingFinished',
  'Network.loadingFailed',
  'Network.webSocketHandshakeResponseReceived',
  'Network.webSocketFrameError',
  'Network.webSocketClosed',
])

/**
 * The address of each request and WebSocket handshake that the events leave without an end. The
 * request for the page of a frame that moved to another process is left out: Chrome reports its end
 * to that process, and not to the page.
 */
function stillLoading(events: readonly DevToolsEvent[]): string[] {
  const open = new Map<string, { url: string; documentOfFrame?: string | undefined }>()
  const movedFrames = new Set<string>()
  for (const event of events) {
    const { method, params } = event
    if (method === 'Network.requestWillBeSent') {
      const { type, frameId, request } = params as RequestSent
      const documentOfFrame = type === 'Document' ? frameId : undefined
      open.set(keyOf(event), { url: request.url, documentOfFrame })
    } else if (method === 'Network.webSocketCreated') {
      const { url } = params as SocketCreated
      open.set(keyOf(event), { url })
    } else if (method === 'Page.frameDetached') {
      const { frameId, reason } = params as FrameDetached
      if (reason === 'swap') movedFrames.add(frameId)
    } else if (ENDINGS.has(method)) open.delete(keyOf(event))
  }
  return [...open.values()]
    .filter(({ documentOfFrame = '' }) => !movedFrames.has(documentOfFrame))
    .map(({ url }) => url)
}

/** Whether the page itself, outside its frames, has a "link" element that names an icon. */
function namesIcon({ documents, strings }: Snapshot): boolean {
  // An index of -1 stands for no string.
  const text = (index = -1) => strings[index] ?? ''
  // The page's own document comes first. An icon that a frame names does not stand for the page's.
  const nodes = documents[0]?.nodes
  if (!nodes) return false
  return nodes.nodeName.some((elementName, node) => {
    if (text(elementName) !== 'LINK') return false
    const rel = attributeValue(nodes.attributes[node] ?? [], 'rel', text)
    return rel.toLowerCase().split(/\s+/).includes('icon')
  })
}

/**
 * Whether this is the icon that Chrome asks for on its own account, of a page that names none. A
 * server without one answers 404, and the page is no less whole.
 */
function isChromesOwnIcon({ url, type }: FailedLoad, pageUrl: string, snapshot: Snapshot): boolean {
  // Chrome files that request under "Other"; an image or a fetch of the same address is the page's.
  return type === 'Other' && url === new URL('/favicon.ico', pageUrl).href && !namesIcon(snapshot)
}

export interface LiveOptions extends ReadOptions {
  /** The folder that holds the browser's temporary profile. */
  tempRoot?: string
}

/**
 * Opens the page at `url` in an isolated browser and reports what `watchPage` saw once the page
 * had loaded and fallen quiet. The browser can reach `localOrigins` and nothing else; each is an
 * http or https origin of "127.0.0.1" or "localhost", with a port other than the scheme's own.
 *
 * The report's `findings` are what `watchPage` notes of any page, such as each request and each
 * script. Of a live page they are a record of what it did; only a policy block among them fails it.
 *
 * Throws when the page is not whole: it asks for anything else, another document takes its place,
 * a load or a WebSocket handshake is answered with an error status or fails without being cancelled,
 * its content security policy blocks something, or a load or handshake has not ended when the
 * snapshot is taken. The last also fails a page that keeps a stream open, one that never reads the
 * body of a fetch, and one that starts a dedicated or shared worker, whose script never ends for the
 * page. A WebSocket that the page closes before it connects fails it too, as Chrome reports an error.
 * A connection that has not yet said where it goes when the browser is stopped counts as asking for
 * something else, as nothing shows that it was not.
 *
 * What a service worker, a worklet or a frame in another process loads goes unnoticed unless the
 * connection is refused. Also throws for an origin that breaks the rule above, when the browser or
 * the page fails, and past the time limit that `watchIsolated` sets.
 */
export async function openLivePage(
  url: string,
  localOrigins: readonly string[],
  { tempRoot, readResources, readPixels }: LiveOptions = {},
): Promise<PageReport> {
  const events: DevToolsEvent[] = []
  const listen = (event: DevToolsEvent) => events.push(event)
  const { page, notPassedOn, silentConnections } = await watchIsolated(url, {
    localOrigins,
    tempRoot,
    listen,
    readResources,
    readPixels,
  })
  if (notPassedOn.length > 0)
    throw new Error(
      `${url} asked for more than the local origins: ${notPassedOn.join(', ')}${silentConnections.length > 0 ? ` (${silentConnections.join('; ')})` : ''}`,
    )
  if (page.replacedBy !== undefined)
    throw new Error(`${url} was replaced by ${shortAddress(page.replacedBy)}`)
  const failures = failedLoads(events)
    .filter((load) => !isChromesOwnIcon(load, url, page.snapshot))
    .map((load) => `${load.outcome} for ${shortAddress(load.url)}`)
  const workerErrors = serviceWorkerErrors(events)
  const policyBlocks = page.findings
    .filter(({ where }) => where === 'content security policy')
    .map(({ detail }) => detail)
  if (failures.length + workerErrors.length + policyBlocks.length > 0)
    throw new Error(`${url} got ${[...failures, ...workerErrors, ...policyBlocks].join(', ')}`)
  const unended = stillLoading(page.eventsBySnapshot)
  if (unended.length > 0)
    throw new Error(`${url} was still loading ${unended.map(shortAddress).join(', ')}`)
  return page
}
