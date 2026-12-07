import { PackmeinError } from './errors.ts'
import { RECORD_LIMITS } from './limits.ts'
import type { CssContext, CssSegment } from './records.ts'
import { CSS_CONTEXTS } from './records.ts'
import { HANDLE_WRITTEN_LENGTH } from './sheets.ts'

/** A handle is a short name the route chose; the reader counts at least its length, so this bounds what one segment can hold unseen. */
const MAX_HANDLE_LENGTH = 4096

function refuse(message: string): never {
  throw new PackmeinError('INVALID_INPUT', message)
}

const isCssContext = (value: unknown): value is CssContext =>
  CSS_CONTEXTS.includes(value as CssContext)

/** One segment of CSS: text, or a handle with its context. Only its shape is judged here. */
function copySegment(segment: unknown, what: string, index: number): CssSegment {
  if (typeof segment === 'string') return segment
  const { resource, context } =
    typeof segment === 'object' && segment !== null
      ? (segment as Record<string, unknown>)
      : ({} as Record<string, unknown>)
  if (typeof resource !== 'string' || !isCssContext(context)) {
    return refuse(`segment ${index} of ${what} has a shape no record has`)
  }
  if (resource.length > MAX_HANDLE_LENGTH) {
    refuse(`a segment handle holds ${resource.length} code units, over ${MAX_HANDLE_LENGTH}`)
  }
  return { resource, context }
}

/**
 * Copies the segments of one stylesheet or one `style` attribute, reading each property once. The
 * count and the length the text will have once its handles are written are bounded as it goes, so
 * a producer cannot make the copy large before the limits are met.
 */
export function copySegments(raw: unknown, what: string): CssSegment[] {
  if (!Array.isArray(raw)) return refuse(`${what} has segments that are not a list`)
  // Read once: a Proxy may report a new length on every read.
  const length = raw.length
  if (length > RECORD_LIMITS.nodes) {
    refuse(`${what} holds ${length} segments, over ${RECORD_LIMITS.nodes}`)
  }
  const copies: CssSegment[] = []
  let textLength = 0
  for (let index = 0; index < length; index += 1) {
    const segment = copySegment(raw[index], what, index)
    textLength += typeof segment === 'string' ? segment.length : HANDLE_WRITTEN_LENGTH
    if (textLength > RECORD_LIMITS.textLength) {
      refuse(`${what} would hold more than ${RECORD_LIMITS.textLength} code units once written`)
    }
    copies.push(segment)
  }
  return copies
}
