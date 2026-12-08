// Runs JavaScript in the isolated Chrome that the offline checks use: one browser, one page, many
// evaluations. The browser sits behind the sinkhole, so a page that asks for anything beyond the
// local origins it was given makes the session fail.
import { parseTree, verifyWith } from '@packmein/browser'
import type { TreeDocument, Verifier } from '@packmein/core'
import {
  type DevTools,
  FRAMES_ON_THE_PAGE_SESSION,
  withCleanUp,
  withIsolatedChrome,
} from './chrome.ts'
import { attachNewPage, pageFailure, TIME_LIMIT_MS } from './open-offline.ts'
import { fallQuiet, unlessAborted } from './quiet.ts'
import { type Sinkhole, startSinkhole } from './sinkhole.ts'

/** A script that Chrome runs at the start of every document, before the page's own scripts. */
interface EarlyScript {
  source: string
  /** Runs the script in an isolated world of this name, out of the page's reach; the page's own world if left out. */
  worldName?: string
}

export interface InChromeOptions {
  /** The page to open before the first evaluation; an empty page if left out. */
  url?: string
  /** The local servers the browser may reach, as `startSinkhole` takes them; none if left out. */
  localOrigins?: readonly string[]
  /** The folder that holds the browser's temporary profile. */
  tempRoot?: string
  /** Scripts registered before the page opens, so that `url` runs them at its document start. */
  earlyScripts?: readonly EarlyScript[]
  /**
   * The isolated world that `evaluate` runs in, named as an early script's `worldName`. The page's
   * own world if left out. `evaluateIsolated` always has its own world.
   */
  world?: string
  /** How long the whole session may last, from the browser's start to its end; `TIME_LIMIT_MS` if left out. */
  timeLimitMs?: number
}

/** One element of the tree that Chrome reports without running the page: text is a string. */
export type TrueNode = string | TrueElement
export interface TrueElement {
  name: string
  attributes: [name: string, value: string][]
  children: TrueNode[]
}

export interface ChromeSession {
  /** Evaluates one expression in the page. Rejects with the page's message when it throws. */
  evaluate(expression: string): Promise<unknown>
  /**
   * Evaluates one expression in an isolated world of the page: the page's own script cannot
   * replace the DOM functions that the expression calls.
   */
  evaluateIsolated(expression: string): Promise<unknown>
  /**
   * The light tree of the page as Chrome's DevTools Protocol reports it, which runs no page script
   * and so shows what a page that replaced DOM functions cannot change. It holds elements and text
   * only, with no comment, doctype, shadow root, template content or frame.
   */
  readTrueTree(): Promise<TrueElement>
  /**
   * Ends the session and removes the browser and its profile. Rejects when the page asked for
   * anything beyond the local origins, or when the session failed earlier.
   */
  close(): Promise<void>
}

/** The part of a DevTools Protocol node that `readTrueTree` uses. */
export interface CdpNode {
  nodeType: number
  localName?: string
  nodeValue?: string
  attributes?: string[]
  children?: CdpNode[]
}

const ELEMENT_NODE = 1
const TEXT_NODE = 3

function trueNodeOf(node: CdpNode): TrueNode[] {
  if (node.nodeType === TEXT_NODE) return [node.nodeValue ?? '']
  if (node.nodeType !== ELEMENT_NODE) return []
  const flat = node.attributes ?? []
  const attributes: [string, string][] = []
  for (let at = 0; at < flat.length; at += 2) attributes.push([flat[at] ?? '', flat[at + 1] ?? ''])
  return [
    {
      name: node.localName ?? '',
      attributes,
      children: (node.children ?? []).flatMap(trueNodeOf),
    },
  ]
}

/** The root element of the light tree under a document node that `DOM.getDocument` returned. */
export function trueRootOf(document: CdpNode): TrueElement {
  const [html] = (document.children ?? []).flatMap(trueNodeOf)
  if (typeof html !== 'object') throw new Error('the page has no root element')
  return html
}

interface Evaluated {
  result: { value?: unknown }
  exceptionDetails?: { text: string; exception?: { description?: string } }
}

// A silent connection, one that has not named its destination, can still be in its handshake. This
// waits for it, at most the sinkhole's `settleMs`, before it counts the connection as refused. A page
// lost during the wait rejects with the loss, not with a refusal that the loss may have caused. A
// refusal that names its destination was made before the loss, so the loss message carries it.
export async function refusedConnections(
  sinkhole: Sinkhole,
  lost: AbortSignal,
): Promise<Error | undefined> {
  try {
    await unlessAborted(lost, sinkhole.settled())
  } catch (loss) {
    const namedRefusals = sinkhole.notPassedOn().filter((entry) => entry.includes(':'))
    if (namedRefusals.length === 0 || !(loss instanceof Error)) throw loss
    throw new Error(`${loss.message}; refused before the loss: ${namedRefusals.join(', ')}`, {
      cause: loss,
    })
  }
  const refused = sinkhole.notPassedOn()
  if (refused.length === 0) return undefined
  return new Error(`the page asked for more than the local origins: ${refused.join(', ')}`)
}

/** Opens `url` in the page, and waits for its load event and for a quiet second after it. */
async function navigate(
  devTools: DevTools,
  sessionId: string,
  sinkhole: Sinkhole,
  url: string,
  lost: AbortSignal,
): Promise<void> {
  // Counts the events of every session; `fallQuiet` only needs to see activity stop.
  let eventsSeen = 0
  const loaded = Promise.withResolvers<void>()
  // The empty page's own load event came before our request, so it must not end the wait.
  let isNavigating = false
  devTools.listen((event) => {
    eventsSeen += 1
    const isLoad = event.method === 'Page.loadEventFired' && event.sessionId === sessionId
    if (isNavigating && isLoad) loaded.resolve()
  })
  isNavigating = true
  const { errorText } = await unlessAborted(
    lost,
    devTools.send<{ errorText?: string }>('Page.navigate', { url }, sessionId),
  )
  if (errorText) throw new Error(`could not open ${url}: ${errorText}`)
  await unlessAborted(lost, loaded.promise)
  await fallQuiet(() => eventsSeen + sinkhole.arrivals(), lost)
}

async function evaluateIn(
  devTools: DevTools,
  sessionId: string,
  lost: AbortSignal,
  expression: string,
  contextId?: number,
): Promise<unknown> {
  const answer = await unlessAborted(
    lost,
    devTools.send<Evaluated>(
      'Runtime.evaluate',
      {
        expression,
        awaitPromise: true,
        returnByValue: true,
        ...(contextId === undefined ? {} : { contextId }),
      },
      sessionId,
    ),
  )
  const { exceptionDetails } = answer
  if (exceptionDetails) {
    throw new Error(
      `the page threw: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`,
    )
  }
  return answer.result.value
}

/**
 * Registers the early scripts, which must happen before the page opens, and follows the context
 * that the named world gets in the main frame: a new document gets a new one, so the number is
 * read again at each evaluation.
 */
async function prepareEarlyScripts(
  devTools: DevTools,
  sessionId: string,
  lost: AbortSignal,
  { earlyScripts = [], world }: Pick<InChromeOptions, 'earlyScripts' | 'world'>,
): Promise<() => number> {
  let contextId: number | undefined
  if (world !== undefined) {
    const { frameTree } = await unlessAborted(
      lost,
      devTools.send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree', {}, sessionId),
    )
    devTools.listen((event) => {
      if (event.sessionId !== sessionId) return
      const params = event.params as {
        context?: { id: number; name: string; auxData?: { frameId?: string } }
        executionContextId?: number
      }
      if (event.method === 'Runtime.executionContextCreated') {
        const { context } = params
        if (context?.name === world && context.auxData?.frameId === frameTree.frame.id) {
          contextId = context.id
        }
      } else if (event.method === 'Runtime.executionContextDestroyed') {
        if (params.executionContextId === contextId) contextId = undefined
      } else if (event.method === 'Runtime.executionContextsCleared') {
        contextId = undefined
      }
    })
    await unlessAborted(lost, devTools.send('Runtime.enable', {}, sessionId))
  }
  for (const { source, worldName } of earlyScripts) {
    const parameters = worldName === undefined ? { source } : { source, worldName }
    await unlessAborted(
      lost,
      devTools.send('Page.addScriptToEvaluateOnNewDocument', parameters, sessionId),
    )
  }
  return () => {
    if (contextId === undefined) throw new Error(`the world "${world}" has no context in the page`)
    return contextId
  }
}

/**
 * One sealed Chrome, one page, many evaluations; the caller closes it. The time limit covers the
 * whole session, and a page that crashes or goes away fails each evaluation that waits.
 */
export async function openChromeSession(options: InChromeOptions = {}): Promise<ChromeSession> {
  const { url = 'about:blank', localOrigins, tempRoot, timeLimitMs = TIME_LIMIT_MS } = options
  const sinkhole = await startSinkhole(localOrigins)
  // `ready` settles with the session, or fails if the start fails; `closing` is settled by `close()`;
  // `ended` is the browser's whole run, which `close()` waits for.
  const ready = Promise.withResolvers<ChromeSession>()
  const closing = Promise.withResolvers<void>()
  const chromeOptions = {
    proxyPort: sinkhole.port,
    timeLimitMs,
    tempRoot,
    disabledFeatures: FRAMES_ON_THE_PAGE_SESSION,
  }
  const ended = withIsolatedChrome(chromeOptions, async (devTools) => {
    const sessionId = await attachNewPage(devTools)
    const pageLost = new AbortController()
    const lost = AbortSignal.any([devTools.closed, pageLost.signal])
    devTools.listen((event) => {
      const failure = pageFailure(event, sessionId)
      if (failure) pageLost.abort(new Error(failure))
    })
    await unlessAborted(lost, devTools.send('Page.enable', {}, sessionId))
    const worldContext = await prepareEarlyScripts(devTools, sessionId, lost, options)
    if (url !== 'about:blank') await navigate(devTools, sessionId, sinkhole, url, lost)
    const refusedAtOpen = await refusedConnections(sinkhole, lost)
    if (refusedAtOpen) throw refusedAtOpen
    const { frameTree } = await unlessAborted(
      lost,
      devTools.send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree', {}, sessionId),
    )
    const { executionContextId } = await unlessAborted(
      lost,
      devTools.send<{ executionContextId: number }>(
        'Page.createIsolatedWorld',
        { frameId: frameTree.frame.id, worldName: 'packmein-isolated' },
        sessionId,
      ),
    )
    // Registered once the world exists: a navigation before this point is the page's own load, but
    // a new document later gets new worlds, and an old context number may name another one then.
    devTools.listen((event) => {
      const frame = (event.params as { frame?: { parentId?: string } }).frame
      const isMainFrame =
        event.method === 'Page.frameNavigated' &&
        event.sessionId === sessionId &&
        frame?.parentId === undefined
      if (isMainFrame)
        pageLost.abort(new Error('the page navigated, which ends its isolated world'))
    })
    const evaluating = async (expression: string, contextId?: number) => {
      const value = await evaluateIn(devTools, sessionId, lost, expression, contextId)
      // A verdict is not released after a request that the sinkhole refused.
      const refused = await refusedConnections(sinkhole, lost)
      if (refused) throw refused
      return value
    }
    ready.resolve({
      evaluate: (expression) =>
        evaluating(expression, options.world === undefined ? undefined : worldContext()),
      evaluateIsolated: (expression) => evaluating(expression, executionContextId),
      readTrueTree: async () => {
        const { root } = await unlessAborted(
          lost,
          devTools.send<{ root: CdpNode }>(
            'DOM.getDocument',
            { depth: -1, pierce: true },
            sessionId,
          ),
        )
        return trueRootOf(root)
      },
      close: async () => {
        closing.resolve()
        await ended
      },
    })
    await unlessAborted(lost, closing.promise)
    const refusedLater = await refusedConnections(sinkhole, lost)
    if (refusedLater) throw refusedLater
  }).finally(() => sinkhole.close())
  // Nothing else waits on `ended` until the caller closes, and a failure then must not go unhandled.
  ended.catch(ready.reject)
  return ready.promise
}

/** Opens a session, evaluates each expression in order, closes. */
export async function evaluateInChrome(
  expressions: readonly string[],
  options: InChromeOptions = {},
): Promise<unknown[]> {
  const session = await openChromeSession(options)
  return withCleanUp(
    async () => {
      const results: unknown[] = []
      for (const expression of expressions) results.push(await session.evaluate(expression))
      return results
    },
    () => session.close(),
  )
}

/**
 * A `Verifier` that decodes in Node, parses in an isolated world of the session's Chrome with
 * `parseTree` (so that script of a page opened with `url` cannot patch the DOM it reads) and
 * judges in Node with `matchTrees`. The session's time limit runs from the browser's start, so a
 * long-lived session ends at it and every later verdict is refused.
 * Each verdict is independent: the parse runs in a new `DOMParser` document and keeps nothing.
 */
export function chromeVerify(session: ChromeSession): Verifier {
  return verifyWith(async (text, depthLimit) => {
    // As JSON text: a tree nested near the parser's limit is too deep to return by value.
    const call = `(${parseTree})(${JSON.stringify(text)}, ${depthLimit})`
    const json = await session.evaluateIsolated(`JSON.stringify(${call})`)
    // `matchTrees` throws on a tree of the wrong shape, so a page cannot turn this cast into a pass.
    return JSON.parse(String(json)) as TreeDocument
  })
}
