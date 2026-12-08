import { type AbortGuard, createAbortGuard } from './abort.ts'
import { cleanAddress, cleanReference, type TokenNames, tokenNames } from './address.ts'
import { PackmeinError } from './errors.ts'
import { DEFAULT_FRAME_DEPTH } from './limits.ts'
import { createLossLog, dropsContent, type LossLog } from './losses.ts'
import type { AbortSignalLike, CaptureOptions, FontsOption } from './options.ts'
import type {
  CaptureItem,
  CssSegment,
  ResourceHandle,
  ResourceRecord,
  StylesheetRecord,
} from './records.ts'
import { repairLosses, settleNesting } from './repair.ts'
import type {
  GettersSource,
  Loss,
  Report,
  ReportFlag,
  ReportResource,
  ResourceOutcome,
  ShadowRootsSource,
} from './report.ts'
import { type SerializedFrame, serializeFrame } from './serialize.ts'
import { chooseTokenPrefix, createTokenCounter } from './serialize-tokens.ts'
import { checkTokens, writeSkeleton } from './skeleton.ts'
import { memorySpool, type Sink, type Spool } from './spool.ts'
import { type Capture, type PackLimits, readCapture, readFonts, readLimits } from './stream.ts'
import { shown } from './text.ts'
import type { Verifier, VerifyResult } from './tree.ts'

export interface PackOptions {
  verify: Verifier
  /** Gets output only after verification passed. If it fails, discard what it holds. */
  sink: Sink
  /** `memorySpool()` if left out. */
  spool?: Spool
  /** For `Report.route`, such as `'page'`. */
  route: string
  /** For `Report.version`: the caller's package version. */
  version: string
  /** Losses found before packing, such as by the walker; added to the report. */
  losses?: readonly Loss[]
  /** How the walker read the page's getters; copied into `Report.getters`. */
  getters?: GettersSource
  /** Whether closed shadow roots were tracked; copied into `Report.shadowRoots`. */
  shadowRoots?: ShadowRootsSource
  /** Copied into `Report.flags`. */
  flags?: readonly ReportFlag[]
  /** The page's address; the report holds it without credentials and token parameters. */
  url?: string
  /** Where the page ended up; cleaned like `url`. */
  finalUrl?: string
  /**
   * More parameter names to remove from the report's addresses and from kept links, such as
   * `code`, `key` or `state`, which the built-in list leaves out (D57). Compared in lower case,
   * after percent-decoding.
   */
  tokenParameters?: readonly string[]
  /** Only `limits`, `signal` and `fonts` are read. */
  options?: CaptureOptions
  /** For tests. */
  now?: () => Date
  /** For tests: where the token nonce comes from, as in `chooseTokenPrefix`. */
  randomHex?: (bytes: number) => string
}

function signalOf(options: CaptureOptions | undefined): AbortSignalLike | undefined {
  try {
    return options?.signal
  } catch (cause) {
    throw new PackmeinError('INVALID_INPUT', 'the options cannot be read', { cause })
  }
}

function* segmentStrings(segments: readonly CssSegment[]): Iterable<string> {
  for (const segment of segments) {
    if (typeof segment === 'string') yield segment
  }
}

function* stylesheetStrings({ segments, media }: StylesheetRecord): Iterable<string> {
  if (media !== undefined) yield media
  yield* segmentStrings(segments)
}

/** Every string that can reach the skeleton, for the token prefix to avoid. */
function* capturedStrings(capture: Capture): Iterable<string> {
  for (const { frame, ops, stylesheets } of capture.frames.values()) {
    yield frame.url
    for (const sheet of stylesheets) yield* stylesheetStrings(sheet)
    for (const op of ops) {
      if (op.op === 'text') yield op.text
      if (op.op !== 'element') continue
      yield op.name
      for (const attribute of op.attributes) {
        yield attribute.name
        const { value } = attribute
        if (typeof value === 'string') yield value
        else if ('css' in value) yield* segmentStrings(value.css)
      }
    }
  }
  for (const { record } of capture.resources.values()) {
    yield record.url
    if (record.mediaType !== undefined) yield record.mediaType
  }
}

/** The resource records, noting which ones the serializer looked up: those are the resources some attribute used. */
/**
 * The serializer looks a resource up only when an attribute reaches it, so the lookups say which
 * resources were used. `serialized.uses` lists the embedded ones only, and the report also needs
 * the blocked and failed ones.
 */
class UsageTrackingResources extends Map<ResourceHandle, ResourceRecord> {
  readonly usedHandles = new Set<ResourceHandle>()

  override get(handle: ResourceHandle): ResourceRecord | undefined {
    this.usedHandles.add(handle)
    return super.get(handle)
  }
}

/** How addresses are cleaned in one run, and where each removal is noted (names only). */
interface AddressCleaning {
  names: TokenNames
  log: LossLog
}

interface Skeleton {
  serialized: SerializedFrame
  tokenPrefix: string
  /** Handles that some attribute used, whether or not they were embedded. */
  usedHandles: ReadonlySet<ResourceHandle>
}

/** Only `true` keeps typed text; an option that cannot be read, or holds anything else, keeps none. */
function readFormText(options: CaptureOptions | undefined): boolean {
  try {
    return options?.formText === true
  } catch (cause) {
    throw new PackmeinError('INVALID_INPUT', 'the options cannot be read', { cause })
  }
}

function serializeTop(
  capture: Capture,
  limits: PackLimits,
  fonts: FontsOption,
  formText: boolean,
  cleaning: AddressCleaning,
  randomHex?: PackOptions['randomHex'],
): Skeleton {
  const tokenPrefix = chooseTokenPrefix(capturedStrings(capture), randomHex)
  const resources = new UsageTrackingResources()
  for (const [handle, entry] of capture.resources) resources.set(handle, entry.record)
  const top = capture.frames.get(0)
  if (!top) throw new PackmeinError('INVALID_INPUT', 'the stream has no top frame')
  const serialized = serializeFrame(
    top.frame,
    top.ops,
    {
      resources,
      tokenPrefix,
      nextToken: createTokenCounter(),
      frames: capture.frames,
      frameDepth: limits.frameDepth ?? DEFAULT_FRAME_DEPTH,
      fonts,
      formText,
      tokenNames: cleaning.names,
      log: cleaning.log,
    },
    top.ignored,
    top.stylesheets,
  )
  return { serialized, tokenPrefix, usedHandles: resources.usedHandles }
}

/** Why the verifier refused, in one line. */
function refusalMessage(failure: Extract<VerifyResult, { ok: false }>): string {
  return `output refused: ${shown(failure.reason)} at ${shown(failure.path)}: ${shown(failure.detail)}`
}

/**
 * An address as the report shows it, or `undefined` for text that is not an address. A caller's
 * `url` that is no string is refused, because the report would hold it as it came. The removals
 * go into `removed`; they are noted once the serializer's own losses are in the log.
 */
function reportedAddress(
  value: unknown,
  field: string,
  cleaning: AddressCleaning,
  removed: string[],
): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string')
    throw new PackmeinError('INVALID_INPUT', `${field} is not a string`)
  const cleaned = cleanAddress(value, cleaning.names)
  if (cleaned === undefined) return undefined
  removed.push(...cleaned.removed)
  return cleaned.address
}

/** A host's name for a resource, which may be relative, as the report shows it. */
function cleanedForReport(text: string, cleaning: AddressCleaning): string {
  const cleaned = cleanReference(text, cleaning.names)
  for (const name of cleaned.removed) cleaning.log.note('address-cleaned', name)
  return cleaned.address
}

interface ReportAddresses {
  url: string | undefined
  finalUrl: string | undefined
  /** What cleaning took out of both, to be noted as losses. */
  removed: string[]
}

/** Read before the stream, so a bad `url` is refused before anything is written. */
function reportAddresses(setup: PackOptions, cleaning: AddressCleaning): ReportAddresses {
  const removed: string[] = []
  return {
    url: reportedAddress(setup.url, 'url', cleaning, removed),
    finalUrl: reportedAddress(setup.finalUrl, 'finalUrl', cleaning, removed),
    removed,
  }
}

function reportedResources(
  capture: Capture,
  skeleton: Skeleton,
  cleaning: AddressCleaning,
): ReportResource[] {
  const embedded = new Set(skeleton.serialized.uses.map((use) => use.handle))
  const listed: ReportResource[] = []
  for (const handle of skeleton.usedHandles) {
    const entry = capture.resources.get(handle)
    if (!entry) continue
    const { record } = entry
    const outcome: ResourceOutcome | undefined = embedded.has(handle)
      ? 'embedded'
      : record.status === 'loaded'
        ? undefined
        : record.status
    if (outcome === undefined) continue
    const url = cleanedForReport(record.url, cleaning)
    const resource: ReportResource = { url, outcome }
    if (record.bytes !== undefined) resource.bytes = record.bytes
    if (record.sha256 !== undefined) resource.sha256 = record.sha256
    if (record.via !== undefined) resource.via = record.via
    listed.push(resource)
  }
  return listed
}

function copiedLosses(losses: readonly Loss[] | undefined): Loss[] {
  if (losses !== undefined && !Array.isArray(losses)) {
    throw new PackmeinError('INVALID_INPUT', 'losses is not a list')
  }
  return (losses ?? []).map(({ code, detail }) => ({ code: shown(code), detail: shown(detail) }))
}

async function discardUnused(
  capture: Capture,
  skeleton: Skeleton,
  spool: Spool,
  abort: AbortGuard,
): Promise<void> {
  const embedded = new Set(skeleton.serialized.uses.map((use) => use.handle))
  for (const [handle, entry] of capture.resources) {
    abort.check()
    if (entry.record.status === 'loaded' && !embedded.has(handle))
      await abort.race(spool.discard(handle))
  }
}

function buildReport(
  setup: PackOptions,
  capture: Capture,
  skeleton: Skeleton,
  repairs: readonly Loss[],
  cleaning: AddressCleaning,
  { url, finalUrl, removed }: ReportAddresses,
): Report {
  for (const name of removed) cleaning.log.note('address-cleaned', name)
  const resources = reportedResources(capture, skeleton, cleaning)
  // `serializeFrame` wrote into `cleaning.log`, so the log already holds its losses; adding
  // `serialized.losses`, an earlier snapshot of the same log, would count them twice.
  const losses = [...copiedLosses(setup.losses), ...cleaning.log.losses(), ...repairs]
  const hasMissingContent =
    losses.some(dropsContent) || resources.some((resource) => resource.outcome !== 'embedded')
  const report: Report = {
    status: hasMissingContent ? 'partial' : 'complete',
    route: setup.route,
    stopReason: 'finished',
    capturedAt: (setup.now ?? (() => new Date()))().toISOString(),
    version: setup.version,
    resources,
    losses,
  }
  if (url !== undefined) report.url = url
  if (finalUrl !== undefined) report.finalUrl = finalUrl
  if (setup.getters !== undefined) report.getters = setup.getters
  if (setup.shadowRoots !== undefined) report.shadowRoots = setup.shadowRoots
  if (setup.flags !== undefined) report.flags = [...setup.flags]
  return report
}

/**
 * `limits.totalBytes` bounds what is written and nothing else: a resource used twice is written
 * twice, so the raw bytes of all embeds may not add up to more than it. A loaded resource that
 * no attribute uses is discarded and does not count.
 */
function checkEmbeddedBytes(capture: Capture, skeleton: Skeleton, limits: PackLimits): void {
  let embedded = 0
  for (const use of skeleton.serialized.uses) {
    embedded += capture.resources.get(use.handle)?.bytes ?? 0
  }
  if (embedded > limits.totalBytes) {
    throw new PackmeinError(
      'INVALID_INPUT',
      `the embedded resources add up to ${embedded} bytes, over limits.totalBytes (${limits.totalBytes})`,
    )
  }
}

async function packThroughSpool(
  items: AsyncIterable<CaptureItem> | Iterable<CaptureItem>,
  setup: PackOptions,
  spool: Spool,
  abort: AbortGuard,
): Promise<Report> {
  const limits = readLimits(setup.options)
  const fonts = readFonts(setup.options)
  const cleaning: AddressCleaning = {
    names: tokenNames(setup.tokenParameters),
    log: createLossLog(),
  }
  const addresses = reportAddresses(setup, cleaning)
  abort.check()
  const capture = await readCapture(items, { spool, limits, abort })
  const skeleton = serializeTop(
    capture,
    limits,
    fonts,
    readFormText(setup.options),
    cleaning,
    setup.randomHex,
  )
  checkEmbeddedBytes(capture, skeleton, limits)
  const { uses } = skeleton.serialized
  const tokenPrefix = skeleton.tokenPrefix
  // A repair writes the skeleton again, so every version is checked; the sites come from the last.
  const checkSkeleton = (html: string) => {
    checkTokens(html, tokenPrefix, uses)
  }
  checkSkeleton(skeleton.serialized.html)
  await discardUnused(capture, skeleton, spool, abort)
  const settled = await settleNesting(
    skeleton.serialized,
    async (bytes, tree) => {
      abort.check()
      return abort.race(setup.verify(bytes, tree))
    },
    { checkSkeleton },
  )
  if (!settled.ok) throw new PackmeinError('UNSAFE_OUTPUT', refusalMessage(settled.failure))
  abort.check()
  const sites = checkTokens(settled.html, tokenPrefix, uses)
  const bytesOf = (handle: ResourceHandle) => capture.resources.get(handle)?.bytes ?? 0
  await writeSkeleton({ sink: setup.sink, spool, bytesOf, abort }, settled.html, sites)
  return buildReport(
    setup,
    capture,
    skeleton,
    repairLosses(settled.steps, settled.tree),
    cleaning,
    addresses,
  )
}

/**
 * The guard listens to the signal for the length of the run. The packer races the stream, the
 * verifier, the sink and the spool's writes and discards against it.
 */
async function packWithAbortGuard(
  items: AsyncIterable<CaptureItem> | Iterable<CaptureItem>,
  setup: PackOptions,
  spool: Spool,
): Promise<Report> {
  const abort = createAbortGuard(signalOf(setup.options))
  try {
    return await packThroughSpool(items, setup, spool, abort)
  } finally {
    abort.dispose()
  }
}

/** After a failure the release error would hide the failure, so it is dropped. */
async function releaseAfterFailure(spool: Spool): Promise<void> {
  try {
    await spool.release()
  } catch {
    // The run already failed; its error is the one the caller needs.
  }
}

/**
 * Turns a stream of capture items into output bytes and a report. It keeps resource bytes in a
 * spool, serializes the top frame as a skeleton whose binary data are tokens, checks the tokens,
 * has the verifier judge the skeleton, and only then writes it to the sink with each token
 * replaced by base64. Any failure, including an abort or a sink error, rejects: if the sink was
 * already written, what it holds is incomplete and the caller discards it.
 */
export async function pack(
  items: AsyncIterable<CaptureItem> | Iterable<CaptureItem>,
  setup: PackOptions,
): Promise<Report> {
  const spool = setup.spool ?? memorySpool()
  let report: Report
  try {
    report = await packWithAbortGuard(items, setup, spool)
  } catch (error) {
    await releaseAfterFailure(spool)
    throw error
  }
  await spool.release()
  return report
}
