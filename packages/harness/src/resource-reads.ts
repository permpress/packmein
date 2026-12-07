// Reads, through the debugging interface, the bytes of the images and fonts that a page loaded and the
// text of its style sheets, while the page is still open, as nothing can be asked of it after.
import { createHash } from 'node:crypto'
import type { DevToolsEvent } from './chrome.ts'
import { isTargetGoneError } from './frames.ts'

/** What Chrome files the requests that carry what a page shows under. */
const RESOURCE_TYPES = ['Image', 'Font'] as const
type ResourceType = (typeof RESOURCE_TYPES)[number]

export interface LoadedResource {
  /** The addresses that were asked for, the first before any redirect; a `data:` address is whole. */
  urls: string[]
  type: ResourceType
  /** The SHA-256 of the bytes that came, in hexadecimal. */
  hash: string
  /** How many bytes came. */
  bytes: number
}

export interface StyleSheetText {
  text: string
  /** The address that a relative address in `text` is read against. */
  baseUrl: string
}

export interface ResourceReads {
  loads: LoadedResource[]
  styleSheets: StyleSheetText[]
}

/** Sends a command to the page or, with a session, to a frame in another process. */
type Send = <Result>(method: string, params?: object, sessionId?: string) => Promise<Result>

interface LoadingRequest {
  urls: string[]
  type: string
  sessionId: string
  requestId: string
  status: number
  isFinished: boolean
}

/** Request ids repeat from one session to the next, so a request is named by both. */
const keyOf = ({ sessionId = '', params }: DevToolsEvent): string =>
  `${sessionId}/${(params as { requestId: string }).requestId}`

/** The requests that the events report, with how each one went. */
function requestsOf(events: readonly DevToolsEvent[]): LoadingRequest[] {
  const requests = new Map<string, LoadingRequest>()
  for (const event of events) {
    const { method, params, sessionId = '' } = event
    if (method === 'Network.requestWillBeSent') {
      const { requestId, type, request } = params as {
        requestId: string
        type: string
        request: { url: string }
      }
      const known = requests.get(keyOf(event))
      // A redirect repeats the event of the request it follows, under the same id.
      if (known) known.urls.push(request.url)
      else
        requests.set(keyOf(event), {
          urls: [request.url],
          type,
          sessionId,
          requestId,
          // The status stays 0 until a response comes.
          status: 0,
          isFinished: false,
        })
    }
    const request = requests.get(keyOf(event))
    if (!request) continue
    if (method === 'Network.responseReceived')
      request.status = (params as { response: { status: number } }).response.status
    if (method === 'Network.loadingFinished') request.isFinished = true
  }
  return [...requests.values()]
}

const isResourceType = (type: string): type is ResourceType =>
  (RESOURCE_TYPES as readonly string[]).includes(type)

async function readLoads(events: readonly DevToolsEvent[], send: Send): Promise<LoadedResource[]> {
  const loads: LoadedResource[] = []
  for (const { urls, type, sessionId, requestId, status, isFinished } of requestsOf(events)) {
    // An error page is no image or font, and a load that did not finish has no body.
    if (!isResourceType(type) || !isFinished || status >= 400) continue
    const answer = await send<{ body: string; base64Encoded: boolean }>(
      'Network.getResponseBody',
      { requestId },
      sessionId,
    ).catch((error: unknown) => {
      // A frame that went away took its loads with it.
      if (isTargetGoneError(error)) return undefined
      throw new Error(`could not read the body of ${(urls[0] ?? '').slice(0, 80)}: ${error}`)
    })
    if (!answer) continue
    const bytes = Buffer.from(answer.body, answer.base64Encoded ? 'base64' : 'utf8')
    loads.push({
      urls,
      type,
      hash: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
    })
  }
  return loads
}

interface SheetAdded {
  header: { styleSheetId: string; origin: string; sourceURL: string }
}

/**
 * The text that the page's own engine writes for `text`: a constructed sheet is given the text and
 * read back. The debugger gives a sheet as it was served and a saved file's sheet is written from
 * the CSSOM, which re-spells every value (`#e33` is `rgb(238, 51, 51)`, a shorthand is its
 * longhands). Both sides go through the same step, so that a spelling is no loss. A text that the
 * engine cannot read back stays as it is.
 */
async function respelled(text: string, send: Send, sessionId: string | undefined): Promise<string> {
  const expression = `(() => {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(${JSON.stringify(text)})
    return Array.from(sheet.cssRules, (rule) => rule.cssText).join('\\n')
  })()`
  try {
    const { result } = await send<{ result: { value?: unknown } }>(
      'Runtime.evaluate',
      { expression, returnByValue: true },
      sessionId,
    )
    return typeof result.value === 'string' ? result.value : text
  } catch {
    return text
  }
}

async function readStyleSheets(
  events: readonly DevToolsEvent[],
  send: Send,
): Promise<StyleSheetText[]> {
  const sheets: StyleSheetText[] = []
  for (const { method, params, sessionId } of events) {
    if (method !== 'CSS.styleSheetAdded') continue
    const { styleSheetId, origin, sourceURL } = (params as SheetAdded).header
    // Chrome's own sheets, and the ones that tools add, are no part of the page.
    if (origin !== 'regular') continue
    try {
      const { text } = await send<{ text: string }>(
        'CSS.getStyleSheetText',
        { styleSheetId },
        sessionId,
      )
      sheets.push({ text: await respelled(text, send, sessionId), baseUrl: sourceURL })
    } catch (error) {
      // A sheet that the page removed after it added it is no longer part of the page.
      if (!isTargetGoneError(error) && !isStyleSheetGoneError(error)) throw error
    }
  }
  return sheets
}

/** Whether the error says that a style sheet is gone, in the words that Chrome 158 uses. */
const isStyleSheetGoneError = (error: unknown): boolean => `${error}`.includes('No style sheet')

/** Reads the loaded images and fonts and the style sheets that the events of a page report. */
export async function readResourceBodies(
  events: readonly DevToolsEvent[],
  send: Send,
): Promise<ResourceReads> {
  return { loads: await readLoads(events, send), styleSheets: await readStyleSheets(events, send) }
}
