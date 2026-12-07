import type {
  Attribute,
  CaptureItem,
  CssSegment,
  ElementOp,
  NodeOp,
  NodesRecord,
  ResourceChunk,
  StylesheetRecord,
} from './records.ts'
import { CSS_CONTEXTS } from './records.ts'

/**
 * The numbers come from the table of provisional limits in experiment E4 (large-page memory).
 * A test on deployed Workers may change them.
 */
export const RECORD_LIMITS = {
  /** Raw bytes in one resource chunk. */
  chunkBytes: 262_144,
  /** Node operations in one `nodes` record. Our own number, not from E4. */
  opsPerBatch: 1_000,
  /** UTF-16 code units in one text node or one stylesheet segment. */
  textLength: 1_048_576,
  /** UTF-16 code units in one attribute value, `url` or `media` string. */
  attributeLength: 4_194_304,
  /** Attributes on one element. Our own number, not from E4. */
  attributesPerElement: 1_000,
  /** Elements plus text nodes in one capture. */
  nodes: 100_000,
} as const

/**
 * The bytes of one resource when the options set no `limits.resourceBytes`. Provisional, until
 * the Chrome step measures real pages; a route may override it later.
 */
export const DEFAULT_RESOURCE_BYTES = 25 * 1_048_576
/**
 * The raw bytes a file may embed when the options set no `limits.totalBytes`, a resource used
 * twice counted twice. It does not bound what is spooled. Provisional, like the limit above.
 */
export const DEFAULT_TOTAL_BYTES = 200 * 1_048_576

/** The deepest frame whose own document is written, when the options set no `limits.frameDepth`. From D25. */
export const DEFAULT_FRAME_DEPTH = 8
/** The most `limits.frameDepth` may ask for, so that nesting cannot grow the call stack without bound. */
export const MAX_FRAME_DEPTH = 64

/**
 * Compilation fails for a new kind that a switch does not handle. At run time an item from
 * outside the type system, such as JSON from a page, still gets a message, not a pass.
 */
function unknownKind(unhandled: never): string {
  const { kind, op } = unhandled as { kind?: unknown; op?: unknown }
  return `unknown item kind ${String(kind ?? op)}`
}

function overLimit(
  subject: string,
  length: number,
  limit: number,
  unit: string,
): string | undefined {
  return length > limit ? `${subject} holds ${length} ${unit}, over ${limit}` : undefined
}

function firstViolation<T>(
  values: readonly T[],
  violationOf: (value: T) => string | undefined,
): string | undefined {
  for (const value of values) {
    const violation = violationOf(value)
    if (violation) return violation
  }
  return undefined
}

function attributeViolation(attribute: Attribute): string | undefined {
  const { value } = attribute
  if (typeof value === 'object') {
    return 'css' in value ? firstViolation(value.css, segmentViolation) : undefined
  }
  return overLimit(
    `attribute "${attribute.name}"`,
    value.length,
    RECORD_LIMITS.attributeLength,
    'code units',
  )
}

function elementViolation(op: ElementOp): string | undefined {
  const tooManyAttributes = overLimit(
    `element ${op.id}`,
    op.attributes.length,
    RECORD_LIMITS.attributesPerElement,
    'attributes',
  )
  return tooManyAttributes ?? firstViolation(op.attributes, attributeViolation)
}

function nodeOpViolation(op: NodeOp): string | undefined {
  switch (op.op) {
    case 'text':
      return overLimit(`text node ${op.id}`, op.text.length, RECORD_LIMITS.textLength, 'code units')
    case 'element':
      return elementViolation(op)
    case 'shadow':
      return undefined
    default:
      return unknownKind(op)
  }
}

function urlViolation(url: string): string | undefined {
  return overLimit('url', url.length, RECORD_LIMITS.attributeLength, 'code units')
}

function chunkViolation(chunk: ResourceChunk): string | undefined {
  return overLimit(
    `chunk ${chunk.index} of resource "${chunk.handle}"`,
    chunk.data.length,
    RECORD_LIMITS.chunkBytes,
    'bytes',
  )
}

function nodesViolation(record: NodesRecord): string | undefined {
  return (
    overLimit(
      `nodes record of frame ${record.frame}`,
      record.ops.length,
      RECORD_LIMITS.opsPerBatch,
      'operations',
    ) ?? firstViolation(record.ops, nodeOpViolation)
  )
}

function segmentViolation(segment: CssSegment): string | undefined {
  if (typeof segment !== 'string') {
    return CSS_CONTEXTS.includes(segment.context)
      ? undefined
      : `stylesheet segment has the unknown context ${String(segment.context)}`
  }
  return overLimit('stylesheet segment', segment.length, RECORD_LIMITS.textLength, 'code units')
}

function stylesheetViolation(sheet: StylesheetRecord): string | undefined {
  const segment = firstViolation(sheet.segments, segmentViolation)
  if (segment) return segment
  const base =
    sheet.base === undefined
      ? undefined
      : overLimit('base', sheet.base.length, RECORD_LIMITS.attributeLength, 'code units')
  if (base) return base
  if (sheet.media === undefined) return undefined
  return overLimit('media', sheet.media.length, RECORD_LIMITS.attributeLength, 'code units')
}

/**
 * Says why an item breaks `RECORD_LIMITS`, or returns `undefined` when it is within them. It
 * judges one item: `nodes` limits a whole capture, which the packer checks, and a stylesheet split
 * into many segments passes here because the packer also sums the text of each stylesheet.
 */
export function boundsViolation(item: CaptureItem): string | undefined {
  switch (item.kind) {
    case 'chunk':
      return chunkViolation(item)
    case 'nodes':
      return nodesViolation(item)
    case 'stylesheet':
      return stylesheetViolation(item)
    case 'frame':
      return (
        urlViolation(item.url) ??
        (item.base === undefined
          ? undefined
          : overLimit('base', item.base.length, RECORD_LIMITS.attributeLength, 'code units'))
      )
    case 'resource':
      return urlViolation(item.url)
    case 'state':
      return undefined
    default:
      return unknownKind(item)
  }
}

/** The most repairs `settleNesting` makes in one call. The measured recipes took at most 9 steps on 416 catalogued trees and 30 on random trees; this is twice the larger, and untested beyond it. */
export const DEFAULT_REPAIR_STEPS = 60

/** A string cannot pass about 2^29 code units, so a skeleton is refused well before that. */
export const MAX_SKELETON_LENGTH = 2 ** 27
