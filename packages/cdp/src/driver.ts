import { type ListTools, resolveStylesheets } from '@packmein/browser'
import {
  type CaptureItem,
  type CaptureOptions,
  type CaptureRecord,
  type FetchResource,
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
import { type ByteFetcher, createByteFetcher } from './bytes.ts'
import { CdpError, type CdpSession } from './client.ts'
import { closedRootLosses } from './closed-hosts.ts'
import {
  type BrowserFrame,
  DEFAULT_FRAME_READ_MS,
  type FrameEnv,
  readChildFrames,
  type WalkedFrame,
  walkFrame,
} from './frames.ts'
import { type CaptureTab, navigate } from './navigate.ts'
import { itemsOfResources } from './resource-items.ts'
import { type ScrollResult, scrollThrough } from './scroll.ts'
import type { Target, TargetTree } from './targets.ts'
import { chromeVerifier } from './verifier.ts'
import {
  MAX_TIMER_MS,
  resolveTimeouts,
  restoreDeadline,
  type Timeouts,
  waitDeadline,
} from './wait.ts'
import type { FrameResourceRequest } from './walk-answer.ts'
import { type CaptureNames, HOOK_MISSING_MARK, installSource, newCaptureNames } from './world.ts'

export interface TopFrameOptions {
  timeouts?: Timeouts | undefined
  /** `performance.now()` at the start of the capture, as `navigate` takes it. */
  startedAt?: number | undefined
  /**
   * Scroll the page from top to bottom and back before the copy, so that lazy content loads
   * (default `true`). It changes the page; `false` sends no input event.
   */
  scroll?: boolean | undefined
  /** The walk reads `limits.nodes` and `limits.frameDepth` only; the text and attribute limits are the packer's. */
  limits?: CaptureOptions['limits'] | undefined
  /**
   * The most that the read of one child frame may take, in milliseconds (default
   * `DEFAULT_FRAME_READ_MS`). A frame whose process crashed may never say so, and this ends its read.
   */
  frameReadMs?: number | undefined
  /** Where the bytes that Chrome gave wait until the packer takes them. In memory if left out; a spool passed in is the caller's. */
  spool?: Spool | undefined
  /** `embed` (the default) fetches the fonts that the page loaded; `local` and `omit` fetch none. */
  fonts?: CaptureOptions['fonts'] | undefined
  signal?: AbortSignal | undefined
}

/** What the walk read in the top frame and in every frame below it, and what is needed to pack it. */
export interface TopFrameCapture {
  /**
   * The top frame's records as the walker made them, then those of each frame that the browser
   * holds in another process or another origin, each frame's after its parent's, then the
   * resources that the records name, with the bytes that Chrome read as each load finished.
   * Read it before `release`, which stops the reads.
   */
  items: AsyncIterable<CaptureItem>
  /** The address that was asked for. */
  url: string
  /** The address of the document that was copied, as Chrome has it. */
  finalUrl: string
  /** The waits' and the walk's losses. */
  losses: Loss[]
  getters: GettersSource
  /**
   * `open-only` until the host resolves closed roots: the isolated world cannot see them. While it
   * is, `losses` holds a `shadow-root-dropped` for the closed roots that the protocol shows.
   */
  shadowRoots: ShadowRootsSource
  flags: ReportFlag[]
  /** How the scroll ended; `undefined` when `scroll` was `false`. */
  scrolled: ScrollResult | undefined
  /** Removes the early script and stops the byte reads. Safe to call again. */
  release(): Promise<void>
}

/** What a capture keeps between registering the early script and the walk. */
export interface PreparedTopFrame {
  names: CaptureNames
  /** The ids of the frame targets whose setup ran after Chrome had let them start. */
  lateTargets: ReadonlySet<string>
  /**
   * Registers the early script in a target that has a session of its own, before Chrome lets it
   * run. The tree calls it for every frame that attaches after `prepareTopFrame`.
   */
  setUpTarget(target: Target): Promise<void>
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
 *
 * Frames in a process of their own need the script in their own sessions. With a `tree`, each
 * frame that attaches while the capture runs gets it before Chrome lets it start.
 */
export async function prepareTopFrame(
  session: CdpSession,
  signal?: AbortSignal,
  tree?: TargetTree,
): Promise<PreparedTopFrame> {
  const names = newCaptureNames()
  if (signal?.aborted) throw signal.reason
  const registered: Array<{ session: CdpSession; identifier: string }> = []
  let released = false
  // A page or frame may be gone already, and then there is nothing left to remove.
  const removeScript = (where: CdpSession, identifier: string) =>
    where
      .send(
        'Page.removeScriptToEvaluateOnNewDocument',
        { identifier },
        { timeoutMs: RELEASE_TIMEOUT_MS },
      )
      .catch(() => {})
  const register = async (where: CdpSession): Promise<void> => {
    const answer = await where.send<{ identifier?: unknown }>(
      'Page.addScriptToEvaluateOnNewDocument',
      { source: installSource(names.hook), worldName: names.world, runImmediately: true },
      { timeoutMs: REGISTER_TIMEOUT_MS },
    )
    if (typeof answer?.identifier !== 'string') return
    // A setup that finishes after the release has nobody left to remove its script.
    if (released) {
      await removeScript(where, answer.identifier)
      return
    }
    registered.push({ session: where, identifier: answer.identifier })
  }
  const lateTargets = new Set<string>()
  let stopSetups = () => {}
  const prepared: PreparedTopFrame = {
    names,
    lateTargets,
    async setUpTarget(target) {
      if (target.kind !== 'frame') return
      if (!target.waitingForDebugger) lateTargets.add(target.targetId)
      // Chrome runs a registered script only for a session whose page domain is on.
      try {
        await target.session.send('Page.enable')
        await register(target.session)
      } catch (error) {
        // A frame whose script could not be registered is read with the hook installed late,
        // which costs that frame and not the tree: a failed setup would leave later frames paused.
        if (target.gone.aborted) return
        if (error instanceof PackmeinError) throw error
        lateTargets.add(target.targetId)
      }
    },
    async release() {
      if (released) return
      released = true
      stopSetups()
      await Promise.all(
        registered.map(({ session: where, identifier }) => removeScript(where, identifier)),
      )
    },
  }
  if (tree !== undefined) stopSetups = tree.addSetup((target) => prepared.setUpTarget(target))
  try {
    await register(session)
  } catch (error) {
    await prepared.release()
    throw error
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
  /** Where frames in other processes are found. Without it, the walk places no frame. */
  tree?: TargetTree | undefined
}

const frameEnvOf = (prepared: PreparedTopFrame, tree: TargetTree | undefined): FrameEnv => ({
  names: prepared.names,
  tree,
  lateTargets: prepared.lateTargets,
})

/**
 * Walks the document that is on show, in the world that the early script ran in, and reads the
 * result back in slices. The walk's own expression checks the hook first: with no frozen hook in
 * the world it lands in, nothing is read. A document whose loader is not `expected.loaderId` is a
 * different document from the one that was waited for (a reload keeps the address, not the
 * loader), and its records are not returned. With a `tree`, it also says which frame of the
 * browser holds each `iframe` that the walk could not read.
 */
export async function walkTopFrame(
  session: CdpSession,
  prepared: PreparedTopFrame,
  expected: { loaderId: string },
  options: WalkOptions = {},
): Promise<WalkedFrame> {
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
    const optionsJson = JSON.stringify(
      options.limits === undefined ? {} : { limits: options.limits },
    )
    const top: BrowserFrame = {
      frameId: undefined,
      session,
      gone: undefined,
      level: 0,
      setUpLate: false,
    }
    const env = frameEnvOf(prepared, options.tree)
    return await walkFrame(top, env, {
      optionsJson,
      loaderId: expected.loaderId,
      installNow: options.installNow,
      signal,
      timeoutMs,
    })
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

/** Plain lists for the stylesheet step, which runs on the host and not in the page. */
const HOST_LIST_TOOLS: ListTools = {
  plain: () => Object.create(null) as Record<number, unknown>,
  append: (list, value) => {
    list.push(value)
  },
}

async function* itemsOf(
  records: readonly CaptureRecord[],
  resourceRequests: readonly FrameResourceRequest[],
  fetchResource: FetchResource,
  signal: AbortSignal | undefined,
): AsyncGenerator<CaptureItem> {
  yield* records
  yield* itemsOfResources(resourceRequests, fetchResource, signal)
}

function throwIfAborted(signal: AbortSignal | undefined, cause?: unknown): void {
  if (signal?.aborted) throw new PackmeinError('ABORTED', 'the capture was aborted', { cause })
}

/**
 * Opens `url` in the page of `tab` and copies its top frame through the injected bundle, which runs
 * in an isolated world with the getters it saved at document start. Frames that the walk cannot
 * read itself (another origin, a sandbox, another process) are read each in its own session and
 * world, and get frame ids of this capture. `tab` must carry its page settings and be watched (see
 * `navigate`), and its tree must set up each frame target (see `prepareTopFrame`). Closed shadow
 * roots and resource bytes are not read here. The caller packs `items` and then calls `release`.
 */
export async function captureTopFrame(
  tab: CaptureTab,
  url: string,
  options: TopFrameOptions = {},
): Promise<TopFrameCapture> {
  const { signal } = options
  const { session } = tab.page
  throwIfAborted(signal)
  const { frameReadMs } = options
  if (
    frameReadMs !== undefined &&
    !(Number.isInteger(frameReadMs) && frameReadMs > 0 && frameReadMs <= MAX_TIMER_MS)
  ) {
    throw new PackmeinError(
      'INVALID_INPUT',
      `frameReadMs must be a whole number above 0 and at most ${MAX_TIMER_MS}`,
    )
  }
  if (options.scroll !== undefined && typeof options.scroll !== 'boolean') {
    throw new PackmeinError('INVALID_INPUT', 'scroll must be true or false')
  }

  const prepared = await prepareTopFrame(session, signal, tab.tree).catch((error: unknown) => {
    throwIfAborted(signal, error)
    throw error
  })
  let fetcher: ByteFetcher | undefined
  const releaseAll = async () => {
    const results = await Promise.allSettled([prepared.release(), fetcher?.stop()])
    const failed = results.find((result) => result.status === 'rejected')
    if (failed !== undefined) throw failed.reason
  }
  try {
    // Made before the page loads, so that no request ends unwatched.
    fetcher = createByteFetcher({
      client: tab.client,
      table: tab.table,
      resourceBytes: options.limits?.resourceBytes,
      spool: options.spool,
      tab,
    })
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
    const top = await walkTopFrame(session, prepared, navigation, {
      ...options,
      deadlineAt,
      tree: tab.tree,
    })
    const children = await readChildFrames(top, {
      env: frameEnvOf(prepared, tab.tree),
      limits: options.limits,
      deadlineAt,
      frameReadMs: options.frameReadMs,
      signal,
    })
    const { walk } = top
    const shadowRoots = children.shadowRoots === 'open-only' ? 'open-only' : walk.shadowRoots
    // `open-only` means the isolated world could not see closed roots, so they are counted.
    const walkFollowedEveryRoot = shadowRoots === 'tracked'
    const timeLeftMs = Math.max(1, Math.ceil(deadlineAt - performance.now())) + DEADLINE_SLACK_MS
    const closedRootLoss = walkFollowedEveryRoot
      ? []
      : await closedRootLosses(tab.tree, {
          signal,
          pageMs: timeLeftMs,
          frameMs: Math.min(frameReadMs ?? DEFAULT_FRAME_READ_MS, timeLeftMs),
        }).catch((error: unknown) => {
          // Time ran out during the count, as it can during the walk.
          if (
            error instanceof CdpError &&
            error.kind === 'timeout' &&
            performance.now() >= deadlineAt
          ) {
            throw new PackmeinError(
              'TIMEOUT_NO_SNAPSHOT',
              "the capture's time limit ended while the closed shadow roots were counted",
              { cause: error },
            )
          }
          throw namedFailure(error)
        })
    // The walk read each sheet's text and base; the references become handles here, on the host.
    const sheets = resolveStylesheets(
      HOST_LIST_TOOLS,
      [...walk.records, ...children.records],
      [...walk.resourceRequests, ...children.resourceRequests],
      // An address the page never asked for (a hover sprite, an unused font format) has no bytes.
      (address) => fetcher?.wasRequested(address) === true,
      { fonts: options.fonts, requests: fetcher },
    )
    return {
      items: itemsOf(sheets.records, sheets.resourceRequests, fetcher.fetchResource, signal),
      url,
      finalUrl: navigation.finalUrl,
      losses: [
        ...navigation.losses,
        ...walk.losses,
        ...children.losses,
        ...closedRootLoss,
        ...sheets.losses,
      ],
      getters: walk.getters,
      shadowRoots,
      flags: [...walk.flags, ...children.flags.filter((flag) => !walk.flags.includes(flag))],
      scrolled,
      release: releaseAll,
    }
  } catch (error) {
    // Report the failure that ended the capture. A cleanup failure after it is dropped.
    await releaseAll().catch(() => {})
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
  // `pack` releases the spool it is given, but the fetcher still discards from it. So `pack` gets a
  // view whose release does nothing, and `cleanUp` releases the real spool after the fetcher stopped.
  const spoolWithoutRelease: Spool | undefined =
    spool === undefined
      ? undefined
      : {
          write: (handle, index, data) => spool.write(handle, index, data),
          read: (handle) => spool.read(handle),
          discard: (handle) => spool.discard(handle),
          release: async () => {},
        }
  let capture: TopFrameCapture | undefined
  // Stops the fetcher, then releases the spool and the verifier whatever happened; throws the
  // failure of stopping the fetcher, if any, once everything is released.
  const cleanUp = async (): Promise<void> => {
    const stopped = await Promise.allSettled([capture?.release()])
    await spool?.release().catch(() => {})
    await verifier.close().catch(() => {})
    if (stopped[0]?.status === 'rejected') throw stopped[0].reason
  }
  let report: Report
  try {
    capture = await captureTopFrame(tab, url, options)
    report = await pack(capture.items, {
      verify: verifier.verify,
      sink,
      ...(spoolWithoutRelease === undefined ? {} : { spool: spoolWithoutRelease }),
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
        ...(options.fonts === undefined ? {} : { fonts: options.fonts }),
      },
    })
  } catch (error) {
    // Report the failure that ended the capture. A cleanup failure after it is dropped.
    await cleanUp().catch(() => {})
    throw unwrapVerifierRefusal(error) ?? error
  }
  await cleanUp()
  return report
}
