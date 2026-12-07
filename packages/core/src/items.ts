import { PackmeinError } from './errors.ts'
import { boundsViolation, RECORD_LIMITS } from './limits.ts'
import type {
  CaptureItem,
  CssContext,
  CssSegment,
  ElementState,
  FrameRecord,
  NodesRecord,
  ResourceChunk,
  ResourceRecord,
  StateRecord,
  StylesheetRecord,
} from './records.ts'
import { CSS_CONTEXTS } from './records.ts'
import { HANDLE_WRITTEN_LENGTH } from './sheets.ts'
import { copyOperationOrRefuse, isRecordObject } from './source.ts'

function refuse(message: string): never {
  throw new PackmeinError('INVALID_INPUT', message)
}

function textOf(value: unknown, what: string): string {
  return typeof value === 'string' ? value : refuse(`${what} is not a string`)
}

function idOf(value: unknown, what: string): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : refuse(`${what} is not a non-negative integer`)
}

/** A string that is kept though it is never written, so it has a limit of its own. */
function shortText(value: unknown, what: string): string {
  const text = textOf(value, what)
  if (text.length > RECORD_LIMITS.attributeLength) {
    refuse(`${what} holds ${text.length} code units, over ${RECORD_LIMITS.attributeLength}`)
  }
  return text
}

function booleanOf(value: unknown, what: string): boolean {
  return typeof value === 'boolean' ? value : refuse(`${what} is not a boolean`)
}

function copyFrame(raw: Record<string, unknown>): FrameRecord {
  const { frame, url, compatMode } = raw
  if (compatMode !== 'standards' && compatMode !== 'quirks') refuse('compatMode is not valid')
  return { kind: 'frame', frame: idOf(frame, 'frame'), url: textOf(url, 'url'), compatMode }
}

function copyNodes(raw: Record<string, unknown>): NodesRecord {
  const frame = idOf(raw.frame, 'frame')
  const { ops } = raw
  if (!Array.isArray(ops)) return refuse('ops is not a list')
  // Read once: a Proxy may answer differently each time, and a long list is refused before copying.
  const length = ops.length
  if (length > RECORD_LIMITS.opsPerBatch) {
    refuse(
      `nodes record of frame ${frame} holds ${length} operations, over ${RECORD_LIMITS.opsPerBatch}`,
    )
  }
  const copies: NodesRecord['ops'] = []
  for (let index = 0; index < length; index += 1) {
    const copy = copyOperationOrRefuse(frame, ops[index])
    if (!copy) refuse(`operation ${index} of frame ${frame} has a shape no record has`)
    copies.push(copy)
  }
  return { kind: 'nodes', frame, ops: copies }
}

const isCssContext = (value: unknown): value is CssContext =>
  CSS_CONTEXTS.includes(value as CssContext)

/** One segment of a stylesheet: text, or a handle with its context. Only its shape is judged here. */
function copySegment(segment: unknown, index: number): CssSegment {
  if (typeof segment === 'string') {
    return segment
  }
  const { resource, context } = isRecordObject(segment) ? segment : ({} as Record<string, unknown>)
  if (typeof resource !== 'string' || !isCssContext(context)) {
    return refuse(`segment ${index} of a stylesheet has a shape no record has`)
  }
  return { resource: shortText(resource, 'a segment handle'), context }
}

/** The packer keeps the segments until the serializer writes them, so their text is bounded here. */
function copyStylesheet(raw: Record<string, unknown>): StylesheetRecord {
  const { segments, media, owner } = raw
  if (!Array.isArray(segments)) return refuse('segments is not a list')
  const copy: StylesheetRecord = {
    kind: 'stylesheet',
    frame: idOf(raw.frame, 'frame'),
    scope: idOf(raw.scope, 'scope'),
    segments: [],
  }
  if (owner !== undefined) copy.owner = idOf(owner, 'owner')
  if (media !== undefined) copy.media = textOf(media, 'media')
  // Read once: a Proxy may report a new length on every read.
  const length = segments.length
  if (length > RECORD_LIMITS.nodes) {
    refuse(`a stylesheet holds ${length} segments, over ${RECORD_LIMITS.nodes}`)
  }
  let textLength = 0
  for (let index = 0; index < length; index += 1) {
    const segment = copySegment(segments[index], index)
    textLength += typeof segment === 'string' ? segment.length : HANDLE_WRITTEN_LENGTH
    if (textLength > RECORD_LIMITS.textLength) {
      refuse(
        `a stylesheet would hold more than ${RECORD_LIMITS.textLength} code units once written`,
      )
    }
    copy.segments.push(segment)
  }
  return copy
}

function copyElementState(raw: unknown): ElementState {
  if (!isRecordObject(raw)) return refuse('state is not an object')
  switch (raw.type) {
    case 'checked':
      return { type: 'checked', checked: booleanOf(raw.checked, 'checked') }
    case 'selected':
      return { type: 'selected', selected: booleanOf(raw.selected, 'selected') }
    case 'open':
      return { type: 'open', open: booleanOf(raw.open, 'open') }
    case 'canvas':
      return { type: 'canvas', image: shortText(raw.image, 'image') }
    case 'value':
      return { type: 'value', value: shortText(raw.value, 'value') }
    default:
      return refuse('state has an unknown type')
  }
}

function copyState(raw: Record<string, unknown>): StateRecord {
  return {
    kind: 'state',
    frame: idOf(raw.frame, 'frame'),
    node: idOf(raw.node, 'node'),
    state: copyElementState(raw.state),
  }
}

const RESOURCE_STATUSES = new Set(['loaded', 'failed', 'blocked', 'oversized'])

function copyResource(raw: Record<string, unknown>): ResourceRecord {
  const { status, mediaType, bytes, sha256, via } = raw
  if (typeof status !== 'string' || !RESOURCE_STATUSES.has(status)) refuse('status is not valid')
  const copy: ResourceRecord = {
    kind: 'resource',
    handle: shortText(raw.handle, 'handle'),
    url: textOf(raw.url, 'url'),
    status: status as ResourceRecord['status'],
  }
  if (mediaType !== undefined) copy.mediaType = textOf(mediaType, 'mediaType')
  if (bytes !== undefined) copy.bytes = idOf(bytes, 'bytes')
  if (sha256 !== undefined) copy.sha256 = textOf(sha256, 'sha256')
  if (via !== undefined) copy.via = textOf(via, 'via')
  return copy
}

/** The built-in `length` getter of typed arrays, so that a chunk cannot answer with a `length` of its own. */
const typedArrayLength = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  'length',
)?.get as (this: Uint8Array) => number

/**
 * A chunk is copied into a new buffer of our own: the producer may reuse its buffer, a Proxy is not
 * a typed array, and `slice` would ask the chunk's own `constructor` what to build, which could
 * hand back the producer's buffer and let it change bytes after they are hashed.
 */
function copyBytes(data: Uint8Array): Uint8Array {
  const copy = new Uint8Array(typedArrayLength.call(data))
  copy.set(data)
  return copy
}

function copyChunk(raw: Record<string, unknown>): ResourceChunk {
  const { data } = raw
  if (!(data instanceof Uint8Array)) return refuse('data is not a Uint8Array')
  return {
    kind: 'chunk',
    handle: textOf(raw.handle, 'handle'),
    index: idOf(raw.index, 'index'),
    data: copyBytes(data),
    last: booleanOf(raw.last, 'last'),
  }
}

function copyByKind(raw: Record<string, unknown>): CaptureItem {
  switch (raw.kind) {
    case 'frame':
      return copyFrame(raw)
    case 'nodes':
      return copyNodes(raw)
    case 'stylesheet':
      return copyStylesheet(raw)
    case 'state':
      return copyState(raw)
    case 'resource':
      return copyResource(raw)
    case 'chunk':
      return copyChunk(raw)
    default:
      return refuse('item has an unknown kind')
  }
}

/**
 * A plain copy of one item from a stream, with every property read once. An item may come from a
 * page, so a getter, a Proxy or a wrong type is a refusal with `INVALID_INPUT`, and only the copy
 * is judged and used afterwards.
 */
export function copyItem(raw: unknown): CaptureItem {
  let copy: CaptureItem
  try {
    if (!isRecordObject(raw)) refuse('item is not an object')
    copy = copyByKind(raw)
  } catch (cause) {
    if (cause instanceof PackmeinError) throw cause
    throw new PackmeinError('INVALID_INPUT', 'an item cannot be read', { cause })
  }
  const violation = boundsViolation(copy)
  if (violation) refuse(violation)
  return copy
}
