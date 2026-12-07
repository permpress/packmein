import {
  type CaptureOptions,
  type CaptureRecord,
  ERROR_CODES,
  type GettersSource,
  type Loss,
  PackmeinError,
  pack,
  type Report,
  type ReportFlag,
  type ShadowRootsSource,
  type Sink,
  type Spool,
  type Verifier,
} from '@packmein/core'
import { CdpError, type CdpSession } from './client.ts'
import { type CaptureTab, navigate } from './navigate.ts'
import { type ScrollResult, scrollThrough } from './scroll.ts'
import { chromeVerifier } from './verifier.ts'
import { resolveTimeouts, restoreDeadline, type Timeouts, waitDeadline } from './wait.ts'
import { printable, readJson } from './walk-read.ts'
import {
  type CaptureNames,
  createOrFindIsolatedWorld,
  HOOK_MISSING_MARK,
  installInto,
  installSource,
  newCaptureNames,
  walkSource,
} from './world.ts'

export interface TopFrameOptions {
  timeouts?: Timeouts | undefined
  /** `performance.now()` at the start of the capture, as `navigate` takes it. */
  startedAt?: number | undefined
  /**
   * Scroll the page from top to bottom and back before the copy, so that lazy content loads
   * (default `true`). It changes the page; `false` sends no input event.
   */
  scroll?: boolean | undefined
  /** The walk reads `limits.nodes` only; the text and attribute limits are the packer's. */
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
  /** Always `open-only`: the isolated world cannot see closed roots until the host resolves them. */
  shadowRoots: ShadowRootsSource
  flags: ReportFlag[]
  /** How the scroll ended; `undefined` when `scroll` was `false`. */
  scrolled: ScrollResult | undefined
  /** Removes the early script. Safe to call again. */
  release(): Promise<void>
}

/** What a capture keeps between registering the early script and the walk. */
export interface PreparedTopFrame {
  names: CaptureNames
  release(): Promise<void>
}

/** Chrome registers a script even when the caller stops waiting for the answer, so this one is not cut by the capture's signal. */
const REGISTER_TIMEOUT_MS = 10_000
const RELEASE_TIMEOUT_MS = 2_000
/** The command's own limit is this much later than the deadline signal, so the signal speaks first. */
const DEADLINE_SLACK_MS = 1_000

/**
 * Registers the install script in a new isolated world, to run at the start of every document
 * that the page opens from now on. Call it before `navigate`, which then loads a document whose
 * hook was made before any page script ran. A signal that aborts while Chrome registers the script
 * does not leave it behind: the script is removed before the abort is thrown.
 */
export async function prepareTopFrame(
  session: CdpSession,
  signal?: AbortSignal,
): Promise<PreparedTopFrame> {
  const names = newCaptureNames()
  if (signal?.aborted) throw signal.reason
  const registered = await session.send<{ identifier?: unknown }>(
    'Page.addScriptToEvaluateOnNewDocument',
    { source: installSource(names.hook), worldName: names.world, runImmediately: true },
    { timeoutMs: REGISTER_TIMEOUT_MS },
  )
  const identifier = registered?.identifier
  let released = false
  const prepared: PreparedTopFrame = {
    names,
    async release() {
      if (released || typeof identifier !== 'string') return
      released = true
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
  if (signal?.aborted) {
    await prepared.release()
    throw signal.reason
  }
  return prepared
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

/** What the walk read in the top frame. */
export interface TopFrameWalk {
  url: string
  records: CaptureRecord[]
  losses: Loss[]
  getters: GettersSource
  shadowRoots: ShadowRootsSource
  flags: ReportFlag[]
}

/** The answer is the bundle's own, but it crossed the protocol: check its shape, not its contents. */
function checkedWalk(value: unknown): TopFrameWalk {
  const answer = (value ?? {}) as Partial<Record<keyof TopFrameWalk | 'failure', unknown>>
  const { failure } = answer
  if (typeof failure === 'object' && failure !== null) {
    const { code, message } = failure as { code?: unknown; message?: unknown }
    const known = ERROR_CODES.find((candidate) => candidate === code)
    if (known !== undefined) throw new PackmeinError(known, printable(message))
    throw new CdpError('protocol', `the walk failed in the page: ${printable(message)}`)
  }
  const { url, records, losses, getters, shadowRoots, flags } = answer
  const isShaped =
    typeof url === 'string' &&
    typeof getters === 'string' &&
    typeof shadowRoots === 'string' &&
    Array.isArray(records) &&
    Array.isArray(losses) &&
    Array.isArray(flags)
  if (!isShaped)
    throw new CdpError('protocol', 'the walk answered with something that is not a walk')
  if (getters !== 'isolated') {
    throw new CdpError(
      'hook-missing',
      'the walk did not read through the hook of the isolated world',
    )
  }
  return { url, records, losses, getters, shadowRoots, flags } as TopFrameWalk
}

/** A page that is lost or silent during the copy is a navigation failure with a reason. */
function namedFailure(error: unknown): unknown {
  if (!(error instanceof CdpError)) return error
  if (error.kind === 'protocol' && error.message.includes(HOOK_MISSING_MARK)) {
    return new CdpError(
      'hook-missing',
      'the install script left no frozen hook in the isolated world, so nothing was copied',
      { cause: error },
    )
  }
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

export interface WalkOptions extends Pick<TopFrameOptions, 'limits' | 'signal'> {
  /** `performance.now()` by which the copy must be done; `TIMEOUT_NO_SNAPSHOT` after it. */
  deadlineAt?: number | undefined
  /**
   * Runs the install script in the world before the walk, for a document that was loaded before
   * the early script was registered. Chrome's own isolated world keeps its own copies of the DOM,
   * so the getters are still clean. Without it, a document that the script did not reach is
   * `hook-missing`.
   */
  installNow?: boolean | undefined
}

/**
 * Walks the document that is on show, in the world that the early script ran in, and reads the
 * result back in slices. The walk's own expression checks the hook first: with no frozen hook in
 * the world it lands in, nothing is read. A document whose loader is not `expected.loaderId` is a
 * different document from the one that was waited for (a reload keeps the address, not the
 * loader), and its records are not returned.
 */
export async function walkTopFrame(
  session: CdpSession,
  prepared: PreparedTopFrame,
  expected: { loaderId: string },
  options: WalkOptions = {},
): Promise<TopFrameWalk> {
  const { names } = prepared
  const crash = watchForCrash(session)
  const deadline =
    options.deadlineAt === undefined
      ? undefined
      : AbortSignal.timeout(Math.max(1, Math.ceil(options.deadlineAt - performance.now())))
  const signal = AbortSignal.any(
    [crash.signal, options.signal, deadline].filter((each) => each !== undefined),
  )
  // Each command may take as long as the capture has left, so the deadline, not the client's own limit, ends a slow walk.
  const timeoutMs =
    options.deadlineAt === undefined
      ? undefined
      : Math.max(1, Math.ceil(options.deadlineAt - performance.now())) + DEADLINE_SLACK_MS
  try {
    // Only a session that listens for it is told that its page crashed.
    await session.send('Inspector.enable', undefined, { signal })
    const contextId = await createOrFindIsolatedWorld(
      session,
      names.world,
      expected.loaderId,
      signal,
    )
    if (options.installNow) await installInto(session, contextId, names.hook, signal)
    const walkOptions = JSON.stringify(
      options.limits === undefined ? {} : { limits: options.limits },
    )
    const answer = checkedWalk(
      await readJson(session, contextId, walkSource(names.hook, walkOptions), {
        holder: names.holder,
        signal,
        timeoutMs,
      }),
    )
    return answer
  } catch (error) {
    if (crash.signal.aborted) throw crash.signal.reason
    const isLate = deadline?.aborted === true && options.signal?.aborted !== true
    if (isLate) {
      throw new PackmeinError(
        'TIMEOUT_NO_SNAPSHOT',
        "the capture's time limit ended while the page was copied",
        {
          cause: error,
        },
      )
    }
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
  if (options.scroll !== undefined && typeof options.scroll !== 'boolean') {
    throw new PackmeinError('INVALID_INPUT', 'scroll must be true or false')
  }

  const prepared = await prepareTopFrame(session, signal).catch((error: unknown) => {
    throwIfAborted(signal, error)
    throw error
  })
  try {
    const startedAt = options.startedAt ?? performance.now()
    const navigation = await navigate(tab, url, { ...options, startedAt })
    const { totalMs, scrollMs } = resolveTimeouts(options.timeouts)
    const deadlineAt = startedAt + totalMs
    const scrolled =
      options.scroll === false
        ? undefined
        : await scrollThrough(tab, {
            scrollMs,
            deadlineAt: waitDeadline(startedAt, totalMs),
            restoreDeadlineAt: restoreDeadline(startedAt, totalMs),
            signal,
          }).catch((error: unknown) => {
            throw namedFailure(error)
          })
    const walk = await walkTopFrame(session, prepared, navigation, {
      ...options,
      deadlineAt,
    })
    return {
      items: itemsOf(walk.records),
      url,
      finalUrl: navigation.finalUrl,
      losses: [...navigation.losses, ...walk.losses],
      getters: walk.getters,
      shadowRoots: walk.shadowRoots,
      flags: walk.flags,
      scrolled,
      release: prepared.release,
    }
  } catch (error) {
    await prepared.release()
    throwIfAborted(signal, error)
    throw error
  }
}

/**
 * `pack` wraps any verifier error in `UNSAFE_OUTPUT`. A skeleton that the verifier refused as too
 * large is a problem with the caller's input, so the inner `INVALID_INPUT` is rethrown.
 */
function unwrapVerifierRefusal(error: unknown): PackmeinError | undefined {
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
      shadowRoots: capture.shadowRoots,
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
    throw unwrapVerifierRefusal(error) ?? error
  } finally {
    await capture?.release()
    await verifier.close().catch(() => {})
  }
}
