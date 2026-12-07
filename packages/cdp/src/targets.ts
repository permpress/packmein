import { PackmeinError } from '@packmein/core'
import { type CdpClient, CdpError, type CdpEvent, type CdpSession } from './client.ts'

/**
 * What a target is to the capture. `page` is the capture's own page. `frame` and `worker` belong to
 * it and are set up. A `popup` (another page that the capture's page opened) and `other` (service
 * and shared workers) are listed and resumed, and are not part of the capture.
 */
export type TargetKind = 'page' | 'frame' | 'worker' | 'popup' | 'other'

/**
 * A page, frame or worker that has a session of its own. A frame that stays in its parent's
 * process has no target; see `LocalFrame`.
 */
export interface Target {
  readonly targetId: string
  readonly sessionId: string
  /** Chrome's word for it: `page`, `iframe`, `worker`, `service_worker` and so on. */
  readonly type: string
  readonly kind: TargetKind
  /** The session this target was attached under; none for the capture's own page. */
  readonly parentSessionId: string | undefined
  /** The frame that holds this one (Chrome's `parentFrameId`); none for the capture's page and for a worker. */
  readonly parentFrameId: string | undefined
  readonly url: string
  /**
   * Whether Chrome is holding the target before its first line of code. It is the value of
   * `attachedToTarget.waitingForDebugger` while the setups run, so a setup that sees `false` runs
   * late: the target's first scripts may have run already. It is `false` once the tree has sent
   * `Runtime.runIfWaitingForDebugger`.
   */
  readonly waitingForDebugger: boolean
  /** Set when Chrome reported `Inspector.targetCrashed` on its session. */
  readonly crashed: boolean
  /**
   * Commands through this session reject with `CdpError('detached')` once the target is gone or
   * has crashed, instead of waiting for a timeout.
   */
  readonly session: CdpSession
  /** Aborts, with that error, when the target is gone or has crashed. */
  readonly gone: AbortSignal
}

/**
 * A frame that runs in the process of its parent, so that it has no target and no session. It is
 * known from `Page.frameAttached` and `Page.frameNavigated` on the session of the process.
 */
export interface LocalFrame {
  readonly frameId: string
  readonly parentFrameId: string | undefined
  readonly url: string
  /** The session of the target whose process holds this frame. */
  readonly sessionId: string
}

export interface TargetTreeOptions {
  /**
   * Runs once when a prerendered page becomes the document on show (Chrome reports it by dropping
   * the `prerender` subtype of the target), so that settings that only the shown page takes, such
   * as the viewport, can be applied then. A failure fails the capture, as a failed setup does.
   */
  onPrerenderShown?: ((target: Target) => Promise<void>) | undefined
  /**
   * Runs for each frame and worker, before Chrome lets it run; the target is not resumed until it
   * returns. It gets no signal: a setup that must give up after a time limit does so itself, by
   * throwing or by never returning, and the target then stays paused until its context is disposed.
   */
  onTarget(target: Target): Promise<void>
  /** The most targets, and the most in-process frames, that are tracked. Default `DEFAULT_MAX_TARGETS`. */
  maxTargets?: number | undefined
}

/** A hostile page can start frames and workers without end; this stops the tree growing with them. */
export const DEFAULT_MAX_TARGETS = 1000

const AUTO_ATTACH = {
  autoAttach: true,
  waitForDebuggerOnStart: true,
  flatten: true,
  // Everything that this session can start is attached, so that nothing runs unseen; the tree
  // resumes what is not part of the capture. Anything else would not be attached at all.
  filter: [
    { type: 'iframe' },
    { type: 'worker' },
    { type: 'page' },
    { type: 'shared_worker' },
    { type: 'service_worker' },
    { exclude: true },
  ],
}

// A Map: Chrome's type is a string that a page influences, and `KINDS['constructor']` must not answer.
// A `page` below the capture's page is a popup; the capture's own page is built in `start`.
const KINDS = new Map<string, TargetKind>([
  ['iframe', 'frame'],
  ['worker', 'worker'],
  ['page', 'popup'],
])

interface TargetDetails {
  targetId: string
  sessionId: string
  type: string
  kind: TargetKind
  parentSessionId: string | undefined
  parentFrameId: string | undefined
  url: string
  waitingForDebugger: boolean
  isPrerender: boolean
}

class TrackedTarget implements Target {
  readonly targetId: string
  readonly sessionId: string
  readonly type: string
  readonly kind: TargetKind
  readonly parentSessionId: string | undefined
  readonly parentFrameId: string | undefined
  url: string
  waitingForDebugger: boolean
  /** Whether Chrome still holds it as a prerendered page, which is not yet on show. */
  isPrerender: boolean
  crashed = false
  readonly gone: AbortSignal
  readonly session: CdpSession
  readonly #goneController = new AbortController()

  constructor(client: CdpClient, details: TargetDetails) {
    this.targetId = details.targetId
    this.sessionId = details.sessionId
    this.type = details.type
    this.kind = details.kind
    this.parentSessionId = details.parentSessionId
    this.parentFrameId = details.parentFrameId
    this.url = details.url
    this.waitingForDebugger = details.waitingForDebugger
    this.isPrerender = details.isPrerender
    this.gone = this.#goneController.signal
    const base = client.session(details.sessionId)
    this.session = {
      sessionId: details.sessionId,
      on: (listener) => base.on(listener),
      send: (method, params, options) =>
        base.send(method, params, {
          ...options,
          signal: options?.signal ? AbortSignal.any([options.signal, this.gone]) : this.gone,
        }),
    }
  }

  markGone(reason: string): void {
    if (!this.gone.aborted) {
      this.#goneController.abort(new CdpError('detached', `the target ${this.targetId} ${reason}`))
    }
  }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
}

/** The target that `Target.attachedToTarget` announces; undefined when the event is malformed. */
function readAttached(params: unknown) {
  const { sessionId, targetInfo } = record(params)
  const { targetId, type, url, subtype, parentFrameId } = record(targetInfo)
  if (typeof sessionId !== 'string' || typeof targetId !== 'string' || typeof type !== 'string') {
    return undefined
  }
  return {
    sessionId,
    targetId,
    type,
    url: text(url) ?? '',
    subtype: text(subtype),
    parentFrameId: text(parentFrameId),
    waitingForDebugger: record(params).waitingForDebugger === true,
  }
}

/**
 * Follows every target below one page of the capture. Each frame in its own process and each
 * dedicated worker is attached on a flat session while Chrome holds it before its first line of
 * code, set up by the caller, and only then resumed. The tree never attaches on the browser's
 * session, which would reach the pages of every context.
 */
export class TargetTree {
  readonly #client: CdpClient
  readonly #onTarget: (target: Target) => Promise<void>
  readonly #onPrerenderShown: ((target: Target) => Promise<void>) | undefined
  readonly #setups: Array<(target: Target) => Promise<void>> = []
  readonly #maxTargets: number
  readonly #targets = new Map<string, TrackedTarget>()
  readonly #localFrames = new Map<string, LocalFrame>()
  readonly #admitting = new Set<Promise<void>>()
  readonly #failure = new AbortController()
  readonly #stopListening: () => void
  #stopped = false
  readonly #stopSignal = new AbortController()
  readonly #rootSessionId: string

  private constructor(client: CdpClient, page: TrackedTarget, options: TargetTreeOptions) {
    this.#client = client
    this.#onTarget = options.onTarget
    this.#onPrerenderShown = options.onPrerenderShown
    const maxTargets = options.maxTargets ?? DEFAULT_MAX_TARGETS
    if (!Number.isInteger(maxTargets) || maxTargets < 1) {
      throw new PackmeinError('INVALID_INPUT', 'maxTargets must be a whole number of 1 or more')
    }
    this.#maxTargets = maxTargets
    this.#targets.set(page.sessionId, page)
    this.#rootSessionId = page.sessionId
    this.#stopListening = client.on((event) => this.#handle(event))
    // The browser's end takes every session with it, and no `detachedFromTarget` follows.
    client.closed.addEventListener('abort', () => this.#endAll(), {
      once: true,
      signal: this.#stopSignal.signal,
    })
  }

  /**
   * Starts following below `page`, which the caller has attached and set up. Chrome starts to
   * attach targets as soon as the answer to `Target.setAutoAttach` arrives.
   */
  static async start(
    client: CdpClient,
    page: { targetId: string; session: CdpSession },
    options: TargetTreeOptions,
  ): Promise<TargetTree> {
    const root = new TrackedTarget(client, {
      targetId: page.targetId,
      sessionId: page.session.sessionId,
      type: 'page',
      kind: 'page',
      parentSessionId: undefined,
      parentFrameId: undefined,
      url: '',
      waitingForDebugger: false,
      isPrerender: false,
    })
    const tree = new TargetTree(client, root, options)
    try {
      await page.session.send('Inspector.enable')
      await page.session.send('Target.setAutoAttach', AUTO_ATTACH)
    } catch (error) {
      tree.stop()
      throw error
    }
    return tree
  }

  /**
   * Adds a setup that runs, after `onTarget`, for each frame and worker that attaches from now on,
   * before Chrome lets it run. A capture adds its own, for what it sets up in every target, because
   * it knows its names only after the tree has started. Returns the call that removes it.
   */
  addSetup(setup: (target: Target) => Promise<void>): () => void {
    this.#setups.push(setup)
    return () => {
      const at = this.#setups.indexOf(setup)
      if (at >= 0) this.#setups.splice(at, 1)
    }
  }

  /** Aborts with the error of a `onTarget` that threw; later targets are left paused. */
  get failed(): AbortSignal {
    return this.#failure.signal
  }

  /** Every target that is attached now, the capture's page first. */
  targets(): Target[] {
    return [...this.#targets.values()]
  }

  /** Frames that share a process with their parent, as far as `Page.frameAttached` has told. */
  localFrames(): LocalFrame[] {
    return [...this.#localFrames.values()]
  }

  /**
   * Resolves once every target that has attached so far is set up and resumed, those that attach
   * while it waits included. Throws what `onTarget` threw.
   */
  async settled(): Promise<void> {
    while (this.#admitting.size > 0) await Promise.all([...this.#admitting])
    if (this.#failure.signal.aborted) throw this.#failure.signal.reason
  }

  /**
   * Stops listening, so call it just before disposing the context. Targets stay attached, and
   * those that are still paused or start later stay paused until the context is disposed.
   */
  stop(): void {
    this.#stopped = true
    this.#stopSignal.abort()
    this.#stopListening()
  }

  #handle({ method, params, sessionId }: CdpEvent): void {
    if (sessionId === undefined) {
      this.#browserEvent(method, params)
      return
    }
    const owner = this.#targets.get(sessionId)
    if (owner === undefined) return
    switch (method) {
      case 'Target.attachedToTarget':
        this.#attached(owner, params)
        break
      case 'Target.detachedFromTarget':
        this.#detached(record(params).sessionId)
        break
      case 'Target.targetInfoChanged':
        this.#infoChanged(record(record(params).targetInfo))
        break
      case 'Inspector.targetCrashed':
        owner.crashed = true
        owner.markGone('crashed')
        break
      case 'Page.frameAttached': {
        const { frameId, parentFrameId } = record(params)
        this.#rememberFrame(owner, text(frameId), text(parentFrameId), undefined)
        break
      }
      case 'Page.frameNavigated': {
        const { id, parentId, url } = record(record(params).frame)
        this.#rememberFrame(owner, text(id), text(parentId), text(url))
        break
      }
      case 'Page.frameDetached': {
        const frameId = text(record(params).frameId)
        if (frameId !== undefined) this.#localFrames.delete(frameId)
        break
      }
    }
  }

  /** Chrome tells of the capture's own page on the browser's session, with no session id. */
  #browserEvent(method: string, params: unknown): void {
    if (
      method === 'Target.detachedFromTarget' &&
      record(params).sessionId === this.#rootSessionId
    ) {
      this.#detached(this.#rootSessionId)
    } else if (method === 'Target.targetInfoChanged') {
      this.#infoChanged(record(record(params).targetInfo))
    }
  }

  #attached(parent: TrackedTarget, params: unknown): void {
    const attached = readAttached(params)
    // A target that attached after the capture failed or stopped stays paused until its context is
    // disposed.
    if (attached === undefined || this.#halted() || this.#targets.has(attached.sessionId)) return
    if (this.#targets.size >= this.#maxTargets) {
      this.#fail(
        new PackmeinError(
          'INVALID_INPUT',
          `the page started more than ${this.#maxTargets} targets`,
        ),
      )
      return
    }
    // A page that Chrome prerenders can become the capture's document, so it is set up like a frame.
    const isPrerender = attached.subtype === 'prerender'
    const kind = isPrerender ? 'frame' : (KINDS.get(attached.type) ?? 'other')
    const target = new TrackedTarget(this.#client, {
      ...attached,
      kind,
      isPrerender,
      parentSessionId: parent.sessionId,
    })
    // A frame that moved to its own process is a target now, not a frame of its parent's.
    this.#localFrames.delete(attached.targetId)
    // Registered before anything is sent: events of its own children can follow at once.
    this.#targets.set(target.sessionId, target)
    const work = this.#admit(target)
    this.#admitting.add(work)
    void work.finally(() => this.#admitting.delete(work))
  }

  async #admit(target: TrackedTarget): Promise<void> {
    try {
      if (target.kind === 'frame' || target.kind === 'worker') {
        await target.session.send('Target.setAutoAttach', AUTO_ATTACH)
        // Chrome tells of a crash only to a session that has enabled this domain, which a
        // worker's session does not have.
        if (target.kind === 'frame') await target.session.send('Inspector.enable')
        // Another target's setup may have failed while this one waited for its own commands.
        if (this.#halted()) return
        await this.#onTarget(target)
        for (const setup of [...this.#setups]) {
          if (this.#halted()) return
          // A setup that was removed while an earlier one ran must not run.
          if (!this.#setups.includes(setup)) continue
          await setup(target)
        }
      }
      // A capture that has failed leaves what is still waiting paused.
      if (this.#halted()) return
      await target.session.send('Runtime.runIfWaitingForDebugger')
      target.waitingForDebugger = false
    } catch (error) {
      // A target that went away while it was set up has nothing left to protect; the capture goes on.
      if (!target.gone.aborted) this.#fail(error)
    }
  }

  #detached(sessionId: unknown): void {
    const target = typeof sessionId === 'string' ? this.#targets.get(sessionId) : undefined
    if (target === undefined) return
    this.#targets.delete(target.sessionId)
    target.markGone('detached')
    // Chrome may detach a parent before its children, and then the children's own events come on
    // a session that is no longer listed.
    for (const child of [...this.#targets.values()]) {
      if (child.parentSessionId === target.sessionId) this.#detached(child.sessionId)
    }
    for (const [frameId, frame] of this.#localFrames) {
      if (frame.sessionId === target.sessionId) this.#localFrames.delete(frameId)
    }
  }

  #infoChanged(info: Record<string, unknown>): void {
    const url = text(info.url)
    for (const target of this.#targets.values()) {
      if (target.targetId !== info.targetId) continue
      if (url !== undefined) target.url = url
      if (target.isPrerender && text(info.subtype) !== 'prerender' && !this.#halted()) {
        target.isPrerender = false
        this.#showPrerender(target)
      }
    }
  }

  #showPrerender(target: TrackedTarget): void {
    if (this.#onPrerenderShown === undefined) return
    const work = (async () => this.#onPrerenderShown?.(target))().catch((error: unknown) => {
      if (!target.gone.aborted) this.#fail(error)
    })
    this.#admitting.add(work)
    void work.finally(() => this.#admitting.delete(work))
  }

  /** A frame that the process of `owner` reports; `url` is unknown until it navigates. */
  #rememberFrame(
    owner: TrackedTarget,
    frameId: string | undefined,
    parentFrameId: string | undefined,
    url: string | undefined,
  ): void {
    // The main frame of a frame's own process is the target itself, which the tree already holds.
    if (frameId === undefined || frameId === owner.targetId) return
    const known = this.#localFrames.get(frameId)
    if (known === undefined && this.#localFrames.size >= this.#maxTargets) {
      this.#fail(
        new PackmeinError('INVALID_INPUT', `the page holds more than ${this.#maxTargets} frames`),
      )
      return
    }
    this.#localFrames.set(frameId, {
      frameId,
      parentFrameId: parentFrameId ?? known?.parentFrameId,
      url: url ?? known?.url ?? '',
      sessionId: owner.sessionId,
    })
  }

  #halted(): boolean {
    return this.#stopped || this.#failure.signal.aborted
  }

  #endAll(): void {
    for (const target of this.#targets.values()) target.markGone('went with the connection')
  }

  #fail(error: unknown): void {
    if (!this.#failure.signal.aborted) this.#failure.abort(error)
  }
}
