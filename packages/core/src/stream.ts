import type { AbortGuard } from './abort.ts'
import { PackmeinError } from './errors.ts'
import { createFingerprintReader, type Fingerprint, type FingerprintReader } from './fingerprint.ts'
import { copyItem } from './items.ts'
import {
  DEFAULT_RESOURCE_BYTES,
  DEFAULT_TOTAL_BYTES,
  MAX_FRAME_DEPTH,
  RECORD_LIMITS,
} from './limits.ts'
import { type CaptureOptions, type FontsOption, OPTION_DEFAULTS } from './options.ts'
import type {
  Attribute,
  AttributeValue,
  CaptureItem,
  CssSegment,
  FrameId,
  FrameRecord,
  NodeOp,
  ResourceChunk,
  ResourceHandle,
  ResourceRecord,
  StateRecord,
  StylesheetRecord,
} from './records.ts'
import { HANDLE_WRITTEN_LENGTH, SEGMENT_UNITS } from './sheets.ts'
import { isRecordObject } from './source.ts'
import type { Spool } from './spool.ts'

/** The limits of one call: what the caller set, and the default for each one it left out. */
export interface PackLimits {
  resourceBytes: number
  /** Bounds the raw bytes of everything the file embeds, not the spool. */
  totalBytes: number
  nodes: number
  /** Left undefined here; `pack` applies `DEFAULT_FRAME_DEPTH`. */
  frameDepth: number | undefined
}

function refuse(message: string): never {
  throw new PackmeinError('INVALID_INPUT', message)
}

function limitOf(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value
  return refuse(`limits.${name} is not a non-negative integer`)
}

/** Reads each option once: the options may come from a page, so a getter that throws is a refusal. */
export function readLimits(options: CaptureOptions | undefined): PackLimits {
  try {
    const raw: unknown = options?.limits
    if (raw !== undefined && !isRecordObject(raw)) refuse('limits is not an object')
    const { resourceBytes, totalBytes, nodes, frameDepth } = raw ?? {}
    const depth = limitOf(frameDepth, 'frameDepth')
    if (depth !== undefined && depth > MAX_FRAME_DEPTH) {
      refuse(`limits.frameDepth is over ${MAX_FRAME_DEPTH}`)
    }
    return {
      resourceBytes: limitOf(resourceBytes, 'resourceBytes') ?? DEFAULT_RESOURCE_BYTES,
      totalBytes: limitOf(totalBytes, 'totalBytes') ?? DEFAULT_TOTAL_BYTES,
      // The serializer's own budget is RECORD_LIMITS.nodes, so a larger value cannot raise the limit.
      nodes: Math.min(limitOf(nodes, 'nodes') ?? RECORD_LIMITS.nodes, RECORD_LIMITS.nodes),
      frameDepth: depth,
    }
  } catch (cause) {
    if (cause instanceof PackmeinError) throw cause
    throw new PackmeinError('INVALID_INPUT', 'the options cannot be read', { cause })
  }
}

const FONTS_OPTIONS: readonly unknown[] = ['embed', 'local', 'omit']

/** `options.fonts`, read once, or the default; any other value is refused. */
export function readFonts(options: CaptureOptions | undefined): FontsOption {
  try {
    const fonts: unknown = options?.fonts
    if (fonts === undefined) return OPTION_DEFAULTS.fonts as FontsOption
    if (FONTS_OPTIONS.includes(fonts)) return fonts as FontsOption
  } catch (cause) {
    throw new PackmeinError('INVALID_INPUT', 'the options cannot be read', { cause })
  }
  return refuse("fonts is not 'embed', 'local' or 'omit'")
}

/** What a stream says about one frame; assignable to the serializer's `FrameInput`. */
interface FrameState {
  frame: FrameRecord
  ops: NodeOp[]
  /** In stream order, which is the cascade order. */
  stylesheets: StylesheetRecord[]
  /** State records, which the serializer counts and does not write yet. */
  ignored: StateRecord[]
}

interface ResourceEntry {
  /**
   * A copy; `status` changes when a limit or a wrong size makes the resource unusable. `finish`
   * replaces `mediaType`, `bytes` and `sha256` with what the bytes show.
   */
  record: ResourceRecord
  /** Raw bytes counted from the chunks, whether they were kept or not. */
  bytes: number
  /** Fixed when the header arrives; `record.status` changes later. */
  expectsChunks: boolean
  nextIndex: number
  sealed: boolean
  /** Reads the bytes that are kept; it stops at the chunk that makes the resource oversized. */
  fingerprint: FingerprintReader
}

export interface Capture {
  frames: Map<FrameId, FrameState>
  resources: Map<ResourceHandle, ResourceEntry>
}

interface ReaderEnvironment {
  spool: Spool
  limits: PackLimits
  abort: AbortGuard
}

/** The most UTF-16 code units of page text, names, values and addresses the reader holds, as many as the serializer writes. */
const MAX_HELD_UNITS = 2 ** 27

/** A handle costs the longer of its name and what is written for it, so many long names cannot hide. */
function segmentCost(segment: CssSegment): number {
  const textUnits =
    typeof segment === 'string'
      ? segment.length
      : Math.max(segment.resource.length, HANDLE_WRITTEN_LENGTH)
  return SEGMENT_UNITS + textUnits
}

/** What a list of segments costs the reader: each slot, and the text or the handle. */
function segmentUnits(segments: readonly CssSegment[]): number {
  let units = 0
  for (const segment of segments) units += segmentCost(segment)
  return units
}

function valueUnits(value: AttributeValue): number {
  if (typeof value === 'string') return value.length
  return 'css' in value ? segmentUnits(value.css) : value.resource.length
}

function attributeUnits(attributes: readonly Attribute[]): number {
  let units = 0
  for (const attribute of attributes) {
    units += attribute.name.length + valueUnits(attribute.value)
  }
  return units
}

function opUnits(op: NodeOp): number {
  if (op.op === 'text') return op.text.length
  return op.op === 'element' ? op.name.length + attributeUnits(op.attributes) : 0
}

function resourceUnits(record: ResourceRecord): number {
  const texts = [record.handle, record.url, record.mediaType, record.sha256, record.via]
  return texts.reduce((units, text) => units + (text?.length ?? 0), 0)
}

function stateUnits(item: StateRecord): number {
  const { state } = item
  if (state.type === 'value') return state.value.length
  return state.type === 'canvas' ? state.image.length : 0
}

function stylesheetUnits(record: StylesheetRecord): number {
  return segmentUnits(record.segments) + (record.media?.length ?? 0)
}

/** What an item adds to the text the reader holds. */
function heldUnits(item: CaptureItem): number {
  switch (item.kind) {
    case 'frame':
      return item.url.length
    case 'resource':
      return resourceUnits(item)
    case 'nodes':
      return item.ops.reduce((units, op) => units + opUnits(op), 0)
    case 'state':
      return stateUnits(item)
    case 'stylesheet':
      return stylesheetUnits(item)
    default:
      return 0
  }
}

/** A resource that was not loaded has no bytes of ours to vouch for what its header says. */
function dropUnverifiedHeaderValues(entry: ResourceEntry): void {
  const { record } = entry
  delete record.sha256
  // An oversized resource's size was counted from every chunk, though the bytes after the limit were not kept.
  if (record.status === 'oversized' && entry.expectsChunks) record.bytes = entry.bytes
  else delete record.bytes
}

/** True when the header claims a size or a hash that the bytes do not have. */
function headerContradicts(record: ResourceRecord, found: Fingerprint): boolean {
  const wrongSize = record.bytes !== undefined && record.bytes !== found.bytes
  const wrongHash = record.sha256 !== undefined && record.sha256.toLowerCase() !== found.sha256
  return wrongSize || wrongHash
}

/** The bytes decide what a loaded resource is: the record takes the sniffed type and the computed size and hash. */
function applyFingerprint(record: ResourceRecord, found: Fingerprint): void {
  record.bytes = found.bytes
  record.sha256 = found.sha256
  if (found.mediaType === undefined) delete record.mediaType
  else record.mediaType = found.mediaType
}

const TOP_FRAME: FrameId = 0

/**
 * Checks the order and the limits of a stream while it is read, and sends the bytes of resources
 * straight to the spool. The reader keeps counts, never the bytes.
 */
function createReader(environment: ReaderEnvironment) {
  const { spool, limits, abort } = environment
  const capture: Capture = { frames: new Map(), resources: new Map() }
  let nodeCount = 0
  /** Operations of every kind and unwritten records: the serializer's budget, applied before the bytes are spooled. */
  let operationCount = 0
  let heldUnitCount = 0
  /** Frames, resources and chunks: a ceiling, so that none can pile up. */
  let framesResourcesChunksCount = 0

  function countFramesResourcesChunks(count: number): void {
    framesResourcesChunksCount += count
    if (framesResourcesChunksCount > RECORD_LIMITS.nodes) {
      refuse(`more than ${RECORD_LIMITS.nodes} frames, resources and chunks`)
    }
  }

  function chargeSerializerBudget(count: number): void {
    operationCount += count
    if (operationCount > RECORD_LIMITS.nodes) {
      refuse(`more than ${RECORD_LIMITS.nodes} operations and unwritten records`)
    }
  }

  function chargeUnits(item: CaptureItem): void {
    heldUnitCount += heldUnits(item)
    if (heldUnitCount > MAX_HELD_UNITS) {
      refuse(`the stream holds more than ${MAX_HELD_UNITS} code units of text`)
    }
  }

  function frameOf(id: FrameId): FrameState {
    return capture.frames.get(id) ?? refuse(`a record names frame ${id}, which has no frame record`)
  }

  function acceptFrame(record: FrameRecord): void {
    if (capture.frames.has(record.frame)) refuse(`frame ${record.frame} has two frame records`)
    countFramesResourcesChunks(1)
    capture.frames.set(record.frame, { frame: record, ops: [], stylesheets: [], ignored: [] })
  }

  function acceptNodes(frame: FrameState, ops: NodeOp[]): void {
    for (const op of ops) {
      if (op.op !== 'shadow') nodeCount += 1
    }
    chargeSerializerBudget(ops.length)
    if (nodeCount > limits.nodes) {
      refuse(`more than ${limits.nodes} element and text operations (limits.nodes)`)
    }
    for (const op of ops) frame.ops.push(op)
  }

  function acceptResource(record: ResourceRecord): void {
    if (capture.resources.has(record.handle)) refuse(`resource "${record.handle}" has two records`)
    countFramesResourcesChunks(1)
    const expectsChunks = record.status === 'loaded'
    capture.resources.set(record.handle, {
      record,
      bytes: 0,
      expectsChunks,
      nextIndex: 0,
      sealed: !expectsChunks,
      fingerprint: createFingerprintReader(),
    })
  }

  async function markOversized(entry: ResourceEntry): Promise<void> {
    entry.record.status = 'oversized'
    await abort.race(spool.discard(entry.record.handle))
  }

  async function acceptChunk(chunk: ResourceChunk): Promise<void> {
    const entry = capture.resources.get(chunk.handle)
    if (!entry) refuse(`chunk ${chunk.index} comes before the record of resource "${chunk.handle}"`)
    if (!entry.expectsChunks) refuse(`resource "${chunk.handle}" is not loaded and has no chunks`)
    if (entry.sealed)
      refuse(`chunk ${chunk.index} of resource "${chunk.handle}" follows its last chunk`)
    if (chunk.index !== entry.nextIndex) {
      refuse(`resource "${chunk.handle}" has chunk ${chunk.index}, expected ${entry.nextIndex}`)
    }
    // An empty chunk costs a spool entry, so chunks count against the ceiling for frames and resources.
    countFramesResourcesChunks(1)
    entry.nextIndex += 1
    entry.bytes += chunk.data.length
    entry.sealed = chunk.last
    // An earlier chunk made it oversized: later chunks are still counted in `entry.bytes`, but not written.
    if (entry.record.status !== 'loaded') return
    if (entry.bytes > limits.resourceBytes) {
      await markOversized(entry)
      return
    }
    entry.fingerprint.add(chunk.data)
    await abort.race(spool.write(chunk.handle, chunk.index, chunk.data))
  }

  async function accept(item: CaptureItem): Promise<void> {
    chargeUnits(item)
    switch (item.kind) {
      case 'frame':
        return acceptFrame(item)
      case 'nodes':
        return acceptNodes(frameOf(item.frame), item.ops)
      case 'stylesheet':
      case 'state': {
        chargeSerializerBudget(1)
        const frame = frameOf(item.frame)
        if (item.kind === 'stylesheet') frame.stylesheets.push(item)
        else frame.ignored.push(item)
        return
      }
      case 'resource':
        return acceptResource(item)
      case 'chunk':
        return acceptChunk(item)
    }
  }

  /** A header that contradicts the bytes makes a loaded resource as unusable as one that failed. */
  async function settleResource(entry: ResourceEntry): Promise<void> {
    const { record } = entry
    if (record.status !== 'loaded') {
      dropUnverifiedHeaderValues(entry)
      return
    }
    const found = entry.fingerprint.finish()
    const contradicted = headerContradicts(record, found)
    applyFingerprint(record, found)
    if (!contradicted) return
    record.status = 'failed'
    await abort.race(spool.discard(record.handle))
  }

  async function finish(): Promise<Capture> {
    if (!capture.frames.has(TOP_FRAME))
      refuse('the stream has no frame record for the top frame, 0')
    for (const entry of capture.resources.values()) {
      if (!entry.sealed) refuse(`the stream ends inside resource "${entry.record.handle}"`)
      await settleResource(entry)
    }
    return capture
  }

  return { accept, finish }
}

type ItemIterator = AsyncIterator<CaptureItem> | Iterator<CaptureItem>

function iteratorOf(items: unknown): ItemIterator {
  try {
    const asyncFactory = (items as AsyncIterable<CaptureItem>)[Symbol.asyncIterator]
    return typeof asyncFactory === 'function'
      ? asyncFactory.call(items)
      : (items as Iterable<CaptureItem>)[Symbol.iterator]()
  } catch (cause) {
    throw new PackmeinError('INVALID_INPUT', 'the items are not a stream', { cause })
  }
}

/** Not awaited: an iterator that is stuck would keep a close waiting just as long. */
function closeWithoutWaiting(iterator: ItemIterator): void {
  try {
    Promise.resolve(iterator.return?.()).catch(() => {})
  } catch {
    // A failed close changes nothing: the read is already ending with its own error.
  }
}

/**
 * Reads a whole stream into a `Capture`, with resource bytes in the spool. Each wait for the
 * next item gives way to an abort, and the iterator is closed when the read ends early.
 */
export async function readCapture(
  items: AsyncIterable<CaptureItem> | Iterable<CaptureItem>,
  environment: ReaderEnvironment,
): Promise<Capture> {
  const { abort } = environment
  const reader = createReader(environment)
  const iterator = iteratorOf(items)
  try {
    for (;;) {
      const step = await abort.race(Promise.resolve(iterator.next()))
      if (!isRecordObject(step)) refuse('the stream gave a step that is not an object')
      if (step.done) break
      await reader.accept(copyItem(step.value))
    }
  } catch (error) {
    closeWithoutWaiting(iterator)
    throw error
  }
  abort.check()
  return reader.finish()
}
