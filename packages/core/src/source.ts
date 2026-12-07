import { PackmeinError } from './errors.ts'
import { boundsViolation, RECORD_LIMITS } from './limits.ts'
import type { Attribute, ElementOp, FrameId, NodeId, NodeOp, TextOp } from './records.ts'
import { MAX_ELEMENT_DEPTH } from './rules.ts'
import { copySegments } from './segments.ts'

/** Thrown when elements nest past the parser's limit; a frame inside a frame may be written without its content instead. */
export class NestingTooDeepError extends PackmeinError {
  constructor(frame: FrameId) {
    super('INVALID_INPUT', `frame ${frame}: nesting deeper than ${MAX_ELEMENT_DEPTH}`)
  }
}

export function invalidInput(frame: FrameId, message: string): PackmeinError {
  return new PackmeinError('INVALID_INPUT', `frame ${frame}: ${message}`)
}

export interface SourceShadow {
  /** The node id of the shadow root, which an adopted stylesheet names as its scope. */
  id: NodeId
  children: SourceChild[]
  /** Counted like an element's depth: the root is one open level, as the `template` that is written for it. */
  depth: number
}

export interface SourceElement {
  op: ElementOp
  children: SourceChild[]
  /** Elements open from the top document down to this one, frames above it included. */
  depth: number
  /** The element's shadow root, which every host has at most once. */
  shadow?: SourceShadow
}
export type SourceChild = SourceElement | TextOp

export function isElement(child: SourceChild): child is SourceElement {
  return 'children' in child
}

type PlacedNode =
  | { kind: 'element'; source: SourceElement }
  | { kind: 'shadow'; shadow: SourceShadow }
  | { kind: 'text' }

export function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** A copy of one attribute, with each property read once, or `undefined` if it has a forbidden shape. */
function copyAttribute(value: unknown): Attribute | undefined {
  if (!isRecordObject(value)) return undefined
  const { name, namespace, value: attributeValue } = value
  if (typeof name !== 'string') return undefined
  if (namespace !== undefined && typeof namespace !== 'string') return undefined
  const copied: Attribute = { name, value: '' }
  if (namespace !== undefined) copied.namespace = namespace
  if (typeof attributeValue === 'string') {
    copied.value = attributeValue
  } else if (!isRecordObject(attributeValue)) {
    return undefined
  } else {
    // Each property is read once: a getter could answer a string to the test and an object to the copy.
    const { resource, css } = attributeValue
    if (typeof resource === 'string') {
      copied.value = { resource }
    } else if (name === 'style' && 'css' in attributeValue) {
      // Only a `style` attribute reads CSS; on any other name the shape is one no record has.
      copied.value = { css: copySegments(css, 'a style attribute') }
    } else {
      return undefined
    }
  }
  return copied
}

function copyAttributes(value: unknown): Attribute[] | undefined {
  if (!Array.isArray(value)) return undefined
  // Read once: a Proxy may report a new length on every read.
  const length = value.length
  if (length > RECORD_LIMITS.attributesPerElement) return undefined
  const copies: Attribute[] = []
  // An index loop, because a sparse array has holes that `every` and `map` skip.
  for (let index = 0; index < length; index += 1) {
    const copy = copyAttribute(value[index])
    if (!copy) return undefined
    copies.push(copy)
  }
  return copies
}

/**
 * A plain copy of one operation, or `undefined` for a shape no record has. Records may come from
 * a page, so each property is read once, here, and only the copy is judged and written: a getter
 * cannot show one value to a check and another to the writer.
 */
function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
}

function copyOperation(op: unknown): NodeOp | undefined {
  if (!isRecordObject(op)) return undefined
  const { id, parent, host, text, name, namespace, mode } = op
  if (!isInteger(id)) return undefined
  switch (op.op) {
    case 'text':
      if (!isInteger(parent) || typeof text !== 'string') return undefined
      return { op: 'text', id, parent, text }
    case 'shadow':
      if (!isInteger(host)) return undefined
      return { op: 'shadow', id, host, mode: mode === 'closed' ? 'closed' : 'open' }
    case 'element': {
      const attributes = copyAttributes(op.attributes)
      const isNamespace = namespace === 'html' || namespace === 'svg' || namespace === 'math'
      if (!isInteger(parent) || typeof name !== 'string') return undefined
      if (!isNamespace || !attributes) return undefined
      const { childFrame } = op
      if (childFrame === undefined) {
        return { op: 'element', id, parent, namespace, name, attributes }
      }
      if (!isInteger(childFrame)) return undefined
      return { op: 'element', id, parent, namespace, name, attributes, childFrame }
    }
    default:
      return undefined
  }
}

/** A page can hand over getters that throw, so a failure to read an operation is a refusal. */
export function copyOperationOrRefuse(frame: FrameId, op: unknown): NodeOp | undefined {
  try {
    return copyOperation(op)
  } catch (cause) {
    throw new PackmeinError('INVALID_INPUT', `frame ${frame}: an operation cannot be read`, {
      cause,
    })
  }
}

/** Refuses what no document has, and what is over the limits, before anything is read deeply. */
function copyAndCheckBounds(frame: FrameId, ops: unknown): NodeOp[] {
  if (!Array.isArray(ops)) throw invalidInput(frame, 'the operations are not a list')
  if (ops.length > RECORD_LIMITS.nodes) {
    throw invalidInput(frame, `${ops.length} operations, over ${RECORD_LIMITS.nodes}`)
  }
  const copies: NodeOp[] = []
  for (let index = 0; index < ops.length; index += 1) {
    const copy = copyOperationOrRefuse(frame, ops[index])
    if (!copy) throw invalidInput(frame, `operation ${index} has a shape no record has`)
    copies.push(copy)
  }
  for (let start = 0; start < copies.length; start += RECORD_LIMITS.opsPerBatch) {
    const batch = copies.slice(start, start + RECORD_LIMITS.opsPerBatch)
    const violation = boundsViolation({ kind: 'nodes', frame, ops: batch })
    if (violation) throw invalidInput(frame, violation)
  }
  return copies
}

/** The parent id of the root element and of nothing else; no node has it as its own id. */
const NO_PARENT = 0

type Container = { children: SourceChild[]; depth: number }

/** Where the children of a placed node go, or `undefined` for a node that cannot have any. */
function containerOf(placed: PlacedNode | undefined): Container | undefined {
  if (placed?.kind === 'element')
    return { children: placed.source.children, depth: placed.source.depth }
  if (placed?.kind === 'shadow') return placed.shadow
  return undefined
}

/**
 * Builds the tree of operations, and refuses an order or a shape that no document has. The root
 * is `undefined` when the operations hold no element; whether it is `html` is the caller's call.
 * `openElements` counts the elements above a frame's document, so that frames inside frames share
 * one nesting limit, as the writer's call stack does.
 */
export function buildSource(
  frame: FrameId,
  rawOps: unknown,
  openElements = 0,
): SourceElement | undefined {
  const ops = copyAndCheckBounds(frame, rawOps)
  const placed = new Map<NodeId, PlacedNode>()
  let root: SourceElement | undefined

  for (const op of ops) {
    if (op.id === NO_PARENT) throw invalidInput(frame, `node id ${NO_PARENT} is reserved`)
    if (placed.has(op.id)) throw invalidInput(frame, `node id ${op.id} is not unique`)
    if (op.op === 'shadow') {
      const host = placed.get(op.host)
      if (host?.kind !== 'element') {
        throw invalidInput(frame, `shadow root ${op.id} has no host element ${op.host}`)
      }
      if (host.source.shadow) {
        throw invalidInput(frame, `element ${op.host} has a second shadow root, node ${op.id}`)
      }
      const shadow: SourceShadow = { id: op.id, children: [], depth: host.source.depth + 1 }
      if (shadow.depth > MAX_ELEMENT_DEPTH) throw new NestingTooDeepError(frame)
      host.source.shadow = shadow
      placed.set(op.id, { kind: 'shadow', shadow })
      continue
    }

    const isTopLevel = op.parent === NO_PARENT
    const container = isTopLevel ? undefined : containerOf(placed.get(op.parent))
    if (!isTopLevel && !container) {
      throw invalidInput(frame, `node ${op.id} comes before its parent ${op.parent}`)
    }
    if (op.op === 'text') {
      if (!container) throw invalidInput(frame, `text node ${op.id} stands beside the root`)
      container.children.push(op)
      placed.set(op.id, { kind: 'text' })
      continue
    }

    const depth = container ? container.depth + 1 : openElements + 1
    const source: SourceElement = { op, children: [], depth }
    if (depth > MAX_ELEMENT_DEPTH) {
      throw new NestingTooDeepError(frame)
    }
    if (container) {
      container.children.push(source)
    } else {
      if (root) throw invalidInput(frame, `a second root element, node ${op.id}`)
      root = source
    }
    placed.set(op.id, { kind: 'element', source })
  }
  return root
}
