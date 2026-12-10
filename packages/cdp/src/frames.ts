import {
  type CaptureOptions,
  type CaptureRecord,
  DEFAULT_FRAME_DEPTH,
  type FrameId,
  type Loss,
  PackmeinError,
  RECORD_LIMITS,
  type ReportFlag,
  type ShadowRootsSource,
} from '@packmein/core'
import { CdpError, type CdpSession } from './client.ts'
import type { Target, TargetTree } from './targets.ts'
import {
  checkedWalk,
  type FramePlace,
  type FrameResourceRequest,
  type FrameWalk,
} from './walk-answer.ts'
import { evaluateInContext, printable, readJson } from './walk-read.ts'
import {
  type CaptureNames,
  createOrFindIsolatedWorld,
  HOOK_MISSING_MARK,
  type IsolatedWorld,
  installInto,
  walkSource,
} from './world.ts'

/** The most that one read of a frame may take, in milliseconds, whatever time the capture has left. */
export const DEFAULT_FRAME_READ_MS = 30_000
/** The address of the page that Chrome shows in a frame that failed to load. */
const CHROME_ERROR_SCHEME = 'chrome-error:'
const OWNER_GROUP = 'packmein-frame-owners'
const RELEASE_TIMEOUT_MS = 2_000

/** One frame of the browser as the capture reaches it: through which session, and how deep it is. */
export interface BrowserFrame {
  /** Chrome's id for it. Left out for the capture's top frame, which the world lookup finds. */
  frameId: string | undefined
  /** The session of the process that runs the frame: its own for a frame in a process of its own, else its parent's. */
  session: CdpSession
  /** Aborts when the frame's own target has gone or crashed; left out for frames of the capture's page process. */
  gone: AbortSignal | undefined
  /** How many frames hold it: 0 for the top frame. */
  level: number
  /** Chrome did not hold the target before its first script, so the page's own code may have run first. */
  setUpLate: boolean
}

/** What a frame needs from its capture. */
export interface FrameEnv {
  names: CaptureNames
  /** Where the frames in other processes are found; without it a frame is read with no children. */
  tree: TargetTree | undefined
  /** The ids of the frame targets that Chrome had already let run when they were set up. */
  lateTargets: ReadonlySet<string>
}

/** A frame of the browser whose `iframe` element the walk placed. */
export interface PlacedFrame {
  place: FramePlace
  frame: BrowserFrame
}

export interface WalkedFrame {
  walk: FrameWalk
  placed: PlacedFrame[]
  /** `document.readyState` when it was asked for. */
  readyState: string | undefined
  /** The early script had not run in the frame, so its hook was installed once the document was there. */
  hookInstalledNow: boolean
}

export interface WalkRequest {
  /** The walk's options as JSON text. */
  optionsJson: string
  /** The document on show must be the one with this loader. */
  loaderId?: string | undefined
  /** Install the early script now: the document was loaded before it was registered. */
  installNow?: boolean | undefined
  /** Ask the document whether it has finished loading. */
  askReadyState?: boolean | undefined
  signal?: AbortSignal | undefined
  timeoutMs?: number | undefined
}

/** The frames that a walk of `frame` can be asked to place: those of its process below it, and the targets that hang from them. */
function placeableFramesBelow(
  frame: BrowserFrame,
  world: IsolatedWorld,
  env: FrameEnv,
): BrowserFrame[] {
  const depthBelow = new Map([[world.frameId, 0]])
  const local: BrowserFrame[] = []
  // The page's own process has no signal of its own on the top frame, but the tree watches it.
  const gone = frame.gone ?? env.tree?.targets().find(({ kind }) => kind === 'page')?.gone
  for (const { frameId, below } of world.localDescendants) {
    depthBelow.set(frameId, below)
    local.push({ ...frame, frameId, gone, level: frame.level + below })
  }
  const targets: BrowserFrame[] = []
  for (const target of env.tree?.targets() ?? []) {
    const parentDepth =
      target.parentFrameId === undefined ? undefined : depthBelow.get(target.parentFrameId)
    if (target.kind !== 'frame' || parentDepth === undefined) continue
    targets.push(frameOfTarget(target, frame.level + parentDepth + 1, env))
  }
  return [...local, ...targets]
}

function frameOfTarget(target: Target, level: number, env: FrameEnv): BrowserFrame {
  return {
    frameId: target.targetId,
    session: target.session,
    // Chrome gives a frame in a process of its own the same id as its target.
    gone: target.gone,
    level,
    setUpLate: env.lateTargets.has(target.targetId),
  }
}

/** The `iframe` element that holds a frame, as an object in the context, or `undefined` when the browser has no such frame. */
async function ownerObject(
  session: CdpSession,
  contextId: number,
  frameId: string,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  try {
    const owner = await session.send<{ backendNodeId?: unknown }>(
      'DOM.getFrameOwner',
      { frameId },
      { signal },
    )
    if (typeof owner?.backendNodeId !== 'number') return undefined
    const resolved = await session.send<{ object?: { objectId?: unknown } }>(
      'DOM.resolveNode',
      {
        backendNodeId: owner.backendNodeId,
        executionContextId: contextId,
        objectGroup: OWNER_GROUP,
      },
      { signal },
    )
    const objectId = resolved?.object?.objectId
    return typeof objectId === 'string' ? objectId : undefined
  } catch (error) {
    // A frame that is gone, or whose owner is not in this process, is not a frame to place.
    if (error instanceof CdpError && error.kind === 'command') return undefined
    throw error
  }
}

/**
 * Puts the `iframe` elements of `candidates` into the context under `holder`, in the order of the
 * frames that it returns: the walk places them, and the host matches each to a request by its place.
 */
async function keepOwners(
  session: CdpSession,
  contextId: number,
  candidates: readonly BrowserFrame[],
  holder: string,
  signal: AbortSignal | undefined,
): Promise<BrowserFrame[]> {
  const kept: BrowserFrame[] = []
  const objects: Array<{ objectId: string }> = []
  for (const candidate of candidates) {
    if (candidate.frameId === undefined) continue
    const objectId = await ownerObject(session, contextId, candidate.frameId, signal)
    if (objectId === undefined) continue
    kept.push(candidate)
    objects.push({ objectId })
  }
  if (kept.length === 0) return []
  await session.send(
    'Runtime.callFunctionOn',
    {
      executionContextId: contextId,
      functionDeclaration: `function (...owners) { Object.defineProperty(globalThis, ${JSON.stringify(holder)}, { value: owners, configurable: true }) }`,
      arguments: objects,
    },
    { signal },
  )
  return kept
}

/** Lets go of the elements and the name that held them. The context may be gone, and then nothing is left to free. */
async function dropOwners(session: CdpSession, contextId: number, holder: string): Promise<void> {
  const options = { timeoutMs: RELEASE_TIMEOUT_MS }
  await evaluateInContext(
    session,
    contextId,
    `(() => { delete globalThis[${JSON.stringify(holder)}]; return true })()`,
    options,
  ).catch(() => {})
  await session
    .send('Runtime.releaseObjectGroup', { objectGroup: OWNER_GROUP }, options)
    .catch(() => {})
}

/**
 * Walks one frame in the isolated world of its own process and says which frames of the browser
 * its `iframe` elements hold, so that the requests of the walk can be matched to them. Without a
 * tree, no frame is placed.
 */
export async function walkFrame(
  frame: BrowserFrame,
  env: FrameEnv,
  request: WalkRequest,
): Promise<WalkedFrame> {
  const { session } = frame
  const { names } = env
  const { signal, timeoutMs } = request
  const world = await createOrFindIsolatedWorld(
    session,
    names.world,
    request.loaderId,
    signal,
    frame.frameId,
  )
  const { contextId } = world
  if (request.installNow) await installInto(session, contextId, names.hook, signal)
  const readyState = request.askReadyState
    ? await evaluateInContext<string>(session, contextId, 'document.readyState', { signal })
    : undefined
  const candidates = env.tree === undefined ? [] : placeableFramesBelow(frame, world, env)
  let ownedFrames: BrowserFrame[] = []
  try {
    ownedFrames = await keepOwners(session, contextId, candidates, names.owners, signal)
    const walk = checkedWalk(
      await readJson(
        session,
        contextId,
        walkSource(
          names.hook,
          request.optionsJson,
          ownedFrames.length > 0 ? names.owners : undefined,
        ),
        { holder: names.holder, signal, timeoutMs },
      ),
    )
    const placed: PlacedFrame[] = []
    walk.ownerPlaces.forEach((place, at) => {
      const found = ownedFrames[at]
      if (place !== null && found !== undefined) placed.push({ place, frame: found })
    })
    return { walk, placed, readyState, hookInstalledNow: request.installNow === true }
  } finally {
    // Also after a failure part of the way through, which may have left elements in the group.
    if (candidates.length > 0) await dropOwners(session, contextId, names.owners)
  }
}

export interface ChildFramesOptions {
  env: FrameEnv
  limits?: CaptureOptions['limits'] | undefined
  /** `performance.now()` by which the copy must be done; the frames not read by then are lost. */
  deadlineAt?: number | undefined
  /** The most that one frame's read may take; `DEFAULT_FRAME_READ_MS` if left out. */
  frameReadMs?: number | undefined
  signal?: AbortSignal | undefined
}

/** What the frames below the top frame add to the capture. */
export interface ChildFrames {
  records: CaptureRecord[]
  /** The resources that those records name, with the frame ids of the capture. */
  resourceRequests: FrameResourceRequest[]
  losses: Loss[]
  flags: ReportFlag[]
  /** `open-only` as soon as one frame's walk could not follow closed roots. */
  shadowRoots: ShadowRootsSource
}

/** The walker names a frame by its id in that walk; a detail that starts `frame N:` gets the id of the capture. */
const globalDetail = (detail: string, toGlobal: (local: FrameId) => FrameId): string =>
  detail.replace(/^frame (\d+): /, (_, local: string) => `frame ${toGlobal(Number(local))}: `)

const COMMAND_SLACK_MS = 1_000

/** A frame that still shows its first `about:blank` although the page gave it an address. */
const isNeverLoaded = (shown: string, requested: string): boolean =>
  shown === 'about:blank' && requested !== '' && requested !== 'about:blank'

const placeKey = (place: FramePlace) => `${place.parent}:${place.index}`

function countNodes(records: readonly CaptureRecord[]): number {
  let nodes = 0
  for (const record of records) if (record.kind === 'nodes') nodes += record.ops.length
  return nodes
}

/** `record` with its frame ids replaced, so that frames of different walks do not meet in one id. */
function renumbered(record: CaptureRecord, toGlobal: (local: FrameId) => FrameId): CaptureRecord {
  if (record.kind === 'resource') return record
  if (record.kind !== 'nodes') return { ...record, frame: toGlobal(record.frame) }
  return {
    ...record,
    frame: toGlobal(record.frame),
    ops: record.ops.map((op) =>
      op.op === 'element' && op.childFrame !== undefined
        ? { ...op, childFrame: toGlobal(op.childFrame) }
        : op,
    ),
  }
}

/** `record` with the handles in `renames` replaced; the walk of a frame names only images (`{ resource }`) and canvases. */
function withRenamedHandles(
  record: CaptureRecord,
  renames: ReadonlyMap<string, string>,
): CaptureRecord {
  if (record.kind === 'state' && record.state.type === 'canvas') {
    const image = renames.get(record.state.image)
    return image === undefined ? record : { ...record, state: { type: 'canvas', image } }
  }
  if (record.kind !== 'nodes') return record
  return {
    ...record,
    ops: record.ops.map((op) => {
      if (op.op !== 'element') return op
      return {
        ...op,
        attributes: op.attributes.map((attribute) => {
          const { value } = attribute
          if (typeof value === 'string' || !('resource' in value)) return attribute
          const handle = renames.get(value.resource)
          return handle === undefined ? attribute : { ...attribute, value: { resource: handle } }
        }),
      }
    }),
  }
}

function isHookMissing(error: unknown): boolean {
  return (
    error instanceof CdpError &&
    (error.kind === 'hook-missing' || error.message.includes(HOOK_MISSING_MARK))
  )
}

/** Why a read of a frame failed, in words of ours: nothing the page wrote reaches a loss. */
function reasonOf(error: unknown, frame: BrowserFrame, timer: AbortSignal, ms: number): string {
  if (frame.gone?.aborted) return 'its process ended or crashed while it was read'
  if (timer.aborted) return `it did not answer within ${ms} ms`
  if (error instanceof PackmeinError) return printable(error.message)
  if (error instanceof CdpError) {
    if (isHookMissing(error)) return 'the early script did not run in it'
    if (error.kind === 'detached') return 'its process ended while it was read'
    if (error.kind === 'timeout') return 'it did not answer in time'
    return printable(error.message)
  }
  return 'it could not be read'
}

/** Reads the frames that the walk of the top frame could not, each in its own session, and gives them frame ids of one capture. */
class ChildReader {
  readonly records: CaptureRecord[] = []
  readonly resourceRequests: FrameResourceRequest[] = []
  readonly losses: Loss[] = []
  readonly flags: ReportFlag[] = []
  shadowRoots: ShadowRootsSource = 'tracked'
  readonly #options: ChildFramesOptions
  readonly #frameReadMs: number
  readonly #deadline: AbortSignal | undefined
  #nextFrame: FrameId
  #nodesUsed: number
  /** The address that each handle of the capture stands for, so that two walks never use one handle for two addresses. */
  readonly #addressOfHandle = new Map<string, string>()

  constructor(top: WalkedFrame, options: ChildFramesOptions) {
    this.#options = options
    this.#frameReadMs = options.frameReadMs ?? DEFAULT_FRAME_READ_MS
    this.#nextFrame = top.walk.firstFreeFrame
    this.#nodesUsed = countNodes(top.walk.records)
    for (const { handle, url } of top.walk.resourceRequests) this.#addressOfHandle.set(handle, url)
    const { deadlineAt } = options
    this.#deadline =
      deadlineAt === undefined
        ? undefined
        : AbortSignal.timeout(Math.max(1, Math.ceil(deadlineAt - performance.now())))
  }

  async readRequestsOf(walked: WalkedFrame, toGlobal: (local: FrameId) => FrameId): Promise<void> {
    const placedFrames = new Map(walked.placed.map(({ place, frame }) => [placeKey(place), frame]))
    for (const request of walked.walk.frameRequests) {
      const id = toGlobal(request.frame)
      const frame = placedFrames.get(placeKey(request))
      if (frame === undefined) {
        this.#lose('frame-unreadable', id, 'no frame of the browser holds this iframe')
        continue
      }
      await this.#read(frame, id, request.url)
    }
  }

  #lose(code: string, frame: FrameId, reason: string): void {
    this.losses.push({ code, detail: `frame ${frame}: ${reason}` })
  }

  async #read(frame: BrowserFrame, id: FrameId, requestedUrl: string): Promise<void> {
    const { signal } = this.#options
    if (this.#deadline?.aborted) return this.#loseToDeadline(id)
    const timer = AbortSignal.timeout(this.#frameReadMs)
    const stops = [signal, this.#deadline, timer, frame.gone].filter((each) => each !== undefined)
    let walked: WalkedFrame
    try {
      walked = await this.#walk(frame, AbortSignal.any(stops))
    } catch (error) {
      if (signal?.aborted) throw error
      if (this.#deadline?.aborted) return this.#loseToDeadline(id)
      // The walk refuses a frame past the capture's node or depth limit with INVALID_INPUT.
      const isOverLimit = error instanceof PackmeinError && error.code === 'INVALID_INPUT'
      this.#lose(
        isOverLimit ? 'frame-over-limit' : 'frame-unreadable',
        id,
        reasonOf(error, frame, timer, this.#frameReadMs),
      )
      return
    }
    await this.#keep(walked, frame, id, requestedUrl)
  }

  /**
   * Walks the frame. A frame that Chrome keeps scripts out of (a sandbox without `allow-scripts`)
   * never ran the early script, so its world gets the hook now: the world's own copies of the DOM
   * are still clean, and the frame is reported as set up late.
   */
  async #walk(frame: BrowserFrame, signal: AbortSignal): Promise<WalkedFrame> {
    const request = {
      optionsJson: this.#optionsJsonFor(frame),
      askReadyState: true,
      signal,
      // The frame's own time limit ends a slow read, not the client's default for one command.
      timeoutMs: this.#frameReadMs + COMMAND_SLACK_MS,
    }
    try {
      return await walkFrame(frame, this.#options.env, request)
    } catch (error) {
      if (!isHookMissing(error)) throw error
      return await walkFrame(frame, this.#options.env, { ...request, installNow: true })
    }
  }

  /** The top frame is already read, so a frame that the time limit cuts off costs only itself. */
  #loseToDeadline(frame: FrameId): void {
    this.#lose('frame-unreadable', frame, "the capture's time limit ended before it was read")
  }

  /** The walk's limits for `frame`: the nodes that the capture has left, and the depth left below `frame.level`. */
  #optionsJsonFor(frame: BrowserFrame): string {
    const { limits } = this.#options
    const nodes = (limits?.nodes ?? RECORD_LIMITS.nodes) - this.#nodesUsed
    const frameDepth = (limits?.frameDepth ?? DEFAULT_FRAME_DEPTH) - frame.level
    return JSON.stringify({
      limits: { nodes: Math.max(0, nodes), frameDepth: Math.max(0, frameDepth) },
    })
  }

  async #keep(
    walked: WalkedFrame,
    frame: BrowserFrame,
    id: FrameId,
    requestedUrl: string,
  ): Promise<void> {
    const { walk } = walked
    if (walk.url.startsWith(CHROME_ERROR_SCHEME)) {
      this.#lose(
        'frame-unreadable',
        id,
        'it failed to load, and Chrome shows its own error page there',
      )
      return
    }
    if (isNeverLoaded(walk.url, requestedUrl)) {
      this.#lose(
        'frame-unreadable',
        id,
        'it had not loaded: only its first empty document was there',
      )
      return
    }
    // Local frame 0 is this frame, which already has `id`; its nested frames 1 up take the next unused ids.
    const base = this.#nextFrame
    const toGlobal = (local: FrameId) => (local === 0 ? id : base + local - 1)
    this.#nextFrame += walk.firstFreeFrame - 1
    this.#nodesUsed += countNodes(walk.records)
    // Each walk numbers its own handles, so two frames may use one handle for two addresses.
    const renames = this.#handleRenames(walk.resourceRequests)
    for (const record of walk.records) {
      this.records.push(renumbered(withRenamedHandles(record, renames), toGlobal))
    }
    for (const request of walk.resourceRequests) {
      const handle = renames.get(request.handle) ?? request.handle
      this.resourceRequests.push({ ...request, handle, frame: toGlobal(request.frame) })
    }
    for (const loss of walk.losses)
      this.#addLoss({ ...loss, detail: globalDetail(loss.detail, toGlobal) })
    for (const flag of walk.flags) {
      if (!this.flags.includes(flag)) this.flags.push(flag)
    }
    if (walk.shadowRoots !== 'tracked') this.shadowRoots = walk.shadowRoots
    if (frame.setUpLate) {
      this.#lose(
        'getters-unverified',
        id,
        'set up late: its first scripts may have run before the copy took over',
      )
    } else if (walked.hookInstalledNow) {
      this.#lose(
        'getters-unverified',
        id,
        'the early script did not run in it, so the hook was installed after its document began',
      )
    }
    if (walked.readyState !== undefined && walked.readyState !== 'complete') {
      this.#lose('wait-timed-out', id, 'loaded late: read as it stood')
    }
    await this.readRequestsOf(walked, toGlobal)
  }

  /**
   * The new handle for each handle of `requests` that the capture already uses for another address.
   * A handle that names the same address is shared, as one address is one resource.
   */
  #handleRenames(requests: readonly FrameResourceRequest[]): Map<string, string> {
    const renames = new Map<string, string>()
    for (const { handle, url } of requests) {
      if (renames.has(handle)) continue
      const known = this.#addressOfHandle.get(handle)
      if (known === undefined || known === url) {
        this.#addressOfHandle.set(handle, url)
        continue
      }
      let number = 2
      while (this.#addressOfHandle.has(`${handle} (${number})`)) number += 1
      const fresh = `${handle} (${number})`
      this.#addressOfHandle.set(fresh, url)
      renames.set(handle, fresh)
    }
    return renames
  }

  #addLoss(loss: Loss): void {
    const isKnown = this.losses.some(
      ({ code, detail }) => code === loss.code && detail === loss.detail,
    )
    if (!isKnown) this.losses.push(loss)
  }
}

/**
 * Reads every frame that the walk of the top frame could not read itself, and the frames inside
 * them, each through the session of its own process and in a world of its own. A frame that
 * cannot be read costs only itself, with a loss that says which and why; the capture goes on.
 */
export async function readChildFrames(
  top: WalkedFrame,
  options: ChildFramesOptions,
): Promise<ChildFrames> {
  const reader = new ChildReader(top, options)
  await reader.readRequestsOf(top, (local) => local)
  return {
    records: reader.records,
    resourceRequests: reader.resourceRequests,
    losses: reader.losses,
    flags: reader.flags,
    shadowRoots: reader.shadowRoots,
  }
}
