import {
  type CaptureOptions,
  type CaptureRecord,
  type GettersSource,
  type Loss,
  PackmeinError,
  pack,
  type Report,
  type ReportFlag,
  type Sink,
  type Spool,
  type Verifier,
} from '@packmein/core'
import { CdpError, type CdpSession } from './client.ts'
import { type CaptureTab, navigate } from './navigate.ts'
import { chromeVerifier } from './verifier.ts'
import type { Timeouts } from './wait.ts'
import { readWalk } from './walk-read.ts'
import {
  type CaptureNames,
  installSource,
  newCaptureNames,
  requireHook,
  type WorldWatch,
  walkSource,
  watchWorld,
} from './world.ts'

export interface TopFrameOptions {
  timeouts?: Timeouts | undefined
  /** `performance.now()` at the start of the capture, as `navigate` takes it. */
  startedAt?: number | undefined
  /** Only `limits` is read: the walk honors the node, text and attribute limits. */
  limits?: CaptureOptions['limits'] | undefined
  signal?: AbortSignal | undefined
}

/** What the walk read in the top frame, and what is needed to pack it. */
export interface TopFrameCapture {
  /** The walker's records, in its order, unaltered. */
  items: AsyncIterable<CaptureRecord>
  /** The address that was asked for. */
  url: string
  /** The address of the document that was copied, as Chrome has it. */
  finalUrl: string
  /** The waits' and the walk's losses. */
  losses: Loss[]
  getters: GettersSource
  flags: ReportFlag[]
  /** Removes the early script and the page-side watch. Safe to call again. */
  release(): Promise<void>
}

/** What a capture keeps between registering the early script and the walk. */
export interface PreparedTopFrame {
  names: CaptureNames
  world: WorldWatch
  release(): Promise<void>
}

const RELEASE_TIMEOUT_MS = 2_000

/**
 * Registers the install script in a new isolated world, to run at the start of every document
 * that the page opens from now on. Call it before `navigate`, which then loads a document whose
 * hook was made before any page script ran.
 */
export async function prepareTopFrame(
  session: CdpSession,
  signal?: AbortSignal,
): Promise<PreparedTopFrame> {
  const names = newCaptureNames()
  const world = await watchWorld(session, names.world, signal)
  let identifier: unknown
  try {
    const registered = await session.send<{ identifier?: unknown }>(
      'Page.addScriptToEvaluateOnNewDocument',
      { source: installSource(names.hook), worldName: names.world, runImmediately: true },
      { signal },
    )
    identifier = registered?.identifier
  } catch (error) {
    world.stop()
    throw error
  }
  let released = false
  return {
    names,
    world,
    async release() {
      if (released) return
      released = true
      world.stop()
      if (typeof identifier !== 'string') return
      // The page may be gone already, and then there is nothing left to remove.
      await session
        .send(
          'Page.removeScriptToEvaluateOnNewDocument',
          { identifier },
          { timeoutMs: RELEASE_TIMEOUT_MS },
        )
        .catch(() => {})
    },
  }
}

/** A crash ends the copy at once: Chrome never answers a command to a page that has crashed. */
function watchForCrash(session: CdpSession) {
  const crashed = new AbortController()
  const stop = session.on(({ method }) => {
    if (method === 'Inspector.targetCrashed') {
      crashed.abort(new PackmeinError('NAVIGATION', 'the page crashed while it was copied'))
    }
  })
  return { signal: crashed.signal, stop }
}

/** The world of a document that was loaded before the early script was registered. */
async function worldOfLoadedDocument(
  session: CdpSession,
  prepared: PreparedTopFrame,
  signal: AbortSignal | undefined,
): Promise<number> {
  const { names, world } = prepared
  const made = await session.send<{ executionContextId?: unknown }>(
    'Page.createIsolatedWorld',
    { frameId: world.mainFrameId, worldName: names.world },
    { signal },
  )
  const contextId = made?.executionContextId
  if (typeof contextId !== 'number') {
    throw new CdpError('protocol', 'Page.createIsolatedWorld answered without a context')
  }
  // The world is new, and so is its global: the script that a new document would have run runs now.
  await session.send(
    'Runtime.evaluate',
    { expression: installSource(names.hook), contextId },
    { signal },
  )
  return contextId
}

interface WalkAnswer {
  url: string
  records: CaptureRecord[]
  losses: Loss[]
  getters: GettersSource
  flags: ReportFlag[]
}

/** The answer is the bundle's own, but it crossed the protocol: check its shape, not its contents. */
function walkAnswer(value: unknown): WalkAnswer {
  const answer = (value ?? {}) as Partial<Record<keyof WalkAnswer, unknown>>
  const { url, records, losses, getters, flags } = answer
  const isShaped =
    typeof url === 'string' &&
    typeof getters === 'string' &&
    Array.isArray(records) &&
    Array.isArray(losses) &&
    Array.isArray(flags)
  if (!isShaped)
    throw new CdpError('protocol', 'the walk answered with something that is not a walk')
  return { url, records, losses, getters, flags } as WalkAnswer
}

/** A page that is lost or silent during the copy is a navigation failure with a reason. */
function namedFailure(error: unknown): unknown {
  if (!(error instanceof CdpError)) return error
  if (error.kind === 'detached') {
    return new PackmeinError('NAVIGATION', 'the page was lost while it was copied', {
      cause: error,
    })
  }
  if (error.kind === 'timeout') {
    return new PackmeinError('NAVIGATION', 'the page did not answer while it was copied', {
      cause: error,
    })
  }
  return error
}

/**
 * Walks the document that is on show, in the world that the early script ran in, and reads the
 * result back in slices. The hook is checked first: with no frozen hook nothing runs. A document
 * whose address is not `expectedUrl` is a different document from the one that was waited for, and
 * its records are not returned.
 */
export async function walkTopFrame(
  session: CdpSession,
  prepared: PreparedTopFrame,
  expectedUrl: string,
  options: Pick<TopFrameOptions, 'limits' | 'signal'> = {},
): Promise<WalkAnswer> {
  const { names, world } = prepared
  const crash = watchForCrash(session)
  const signal = options.signal ? AbortSignal.any([options.signal, crash.signal]) : crash.signal
  try {
    const contextId = world.current() ?? (await worldOfLoadedDocument(session, prepared, signal))
    await requireHook(session, contextId, names.hook, signal)
    const walkOptions = JSON.stringify(
      options.limits === undefined ? {} : { limits: options.limits },
    )
    const answer = walkAnswer(
      await readWalk(session, contextId, walkSource(names.hook, walkOptions), {
        holder: names.holder,
        signal,
      }),
    )
    if (answer.url !== expectedUrl) {
      throw new PackmeinError('NAVIGATION', 'the page navigated away before it was copied')
    }
    return answer
  } catch (error) {
    if (crash.signal.aborted) throw crash.signal.reason
    throw namedFailure(error)
  } finally {
    crash.stop()
  }
}

async function* itemsOf(records: readonly CaptureRecord[]): AsyncGenerator<CaptureRecord> {
  for (const record of records) yield record
}

function throwIfAborted(signal: AbortSignal | undefined, cause?: unknown): void {
  if (signal?.aborted) throw new PackmeinError('ABORTED', 'the capture was aborted', { cause })
}

/**
 * Opens `url` in the page of `tab` and copies its top frame through the injected bundle, which runs
 * in an isolated world with the getters it saved at document start. `tab` must carry its page
 * settings and be watched (see `navigate`). Child frames, closed shadow roots and resource bytes
 * are not read here. The caller packs `items` and then calls `release`.
 */
export async function captureTopFrame(
  tab: CaptureTab,
  url: string,
  options: TopFrameOptions = {},
): Promise<TopFrameCapture> {
  const { signal } = options
  const { session } = tab.page
  throwIfAborted(signal)
  const prepared = await prepareTopFrame(session, signal).catch((error: unknown) => {
    throwIfAborted(signal, error)
    throw error
  })
  try {
    const navigation = await navigate(tab, url, options)
    const walk = await walkTopFrame(session, prepared, navigation.finalUrl, options)
    return {
      items: itemsOf(walk.records),
      url,
      finalUrl: navigation.finalUrl,
      losses: [...navigation.losses, ...walk.losses],
      getters: walk.getters,
      flags: walk.flags,
      release: prepared.release,
    }
  } catch (error) {
    await prepared.release()
    throwIfAborted(signal, error)
    throw error
  }
}

/** `pack` reports a verifier that threw as `UNSAFE_OUTPUT`; the verifier's own refusal of the input is the caller's to see. */
function verifierRefusal(error: unknown): PackmeinError | undefined {
  const cause = error instanceof PackmeinError ? error.cause : undefined
  return cause instanceof PackmeinError && cause.code === 'INVALID_INPUT' ? cause : undefined
}

export interface PackTopFrameOptions extends TopFrameOptions {
  sink: Sink
  /** The caller's package version, for the report. */
  version: string
  spool?: Spool | undefined
  /** The Chrome verifier in a page of its own if left out. */
  verify?: Verifier | undefined
}

/**
 * `captureTopFrame`, then `pack` on the route `chrome` with the browser's own parser as the
 * verifier. It releases what it made, also on failure and on abort. The tab, its context and the
 * target tree belong to the caller, who set them up and disposes them.
 */
export async function packTopFrame(
  tab: CaptureTab,
  url: string,
  options: PackTopFrameOptions,
): Promise<Report> {
  const { signal, sink, spool, version, limits } = options
  const verifier =
    options.verify === undefined
      ? chromeVerifier(tab.client, { signal })
      : { verify: options.verify, close: async () => {} }
  let capture: TopFrameCapture | undefined
  try {
    capture = await captureTopFrame(tab, url, options)
    return await pack(capture.items, {
      verify: verifier.verify,
      sink,
      ...(spool === undefined ? {} : { spool }),
      route: 'chrome',
      version,
      losses: capture.losses,
      getters: capture.getters,
      // A report with nothing to flag leaves `flags` out.
      ...(capture.flags.length > 0 ? { flags: capture.flags } : {}),
      url: capture.url,
      finalUrl: capture.finalUrl,
      options: {
        ...(limits === undefined ? {} : { limits }),
        ...(signal === undefined ? {} : { signal }),
      },
    })
  } catch (error) {
    throw verifierRefusal(error) ?? error
  } finally {
    await capture?.release()
    await verifier.close()
  }
}
