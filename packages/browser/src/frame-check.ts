import type { AttributeValue, CssSegment } from '@packmein/core'
import type { ClosedRoots } from './closed-roots.ts'
import type { SavedGetters } from './getters.ts'
import { readGetters } from './getters.ts'
import { type CaptureRead, readCapture, type Tree, type WalkLimits } from './walk.ts'

/**
 * `unavailable` means that the frame could not be made or read, so nothing was compared. The frame
 * is only ever a comparison: its getters are never the source of what the walker records.
 */
export type FrameVerdict = 'same' | 'differs' | 'unavailable'

/** Two values are the same text, handles of the same resource, or the same CSS. */
function sameValue(a: AttributeValue, b: AttributeValue): boolean {
  if (typeof a === 'string' || typeof b === 'string') return a === b
  if ('css' in a || 'css' in b) return 'css' in a && 'css' in b && sameSegments(a.css, b.css)
  return a.resource === b.resource
}

function sameSegments(a: readonly CssSegment[], b: readonly CssSegment[]): boolean {
  if (a.length !== b.length) return false
  // An index loop: a page can replace Array.prototype.every.
  for (let at = 0; at < a.length; at++) {
    const left = a[at]
    const right = b[at]
    if (left === undefined || right === undefined) return false
    if (typeof left === 'string' || typeof right === 'string') {
      if (left !== right) return false
    } else if (left.resource !== right.resource || left.context !== right.context) {
      return false
    }
  }
  return true
}

function sameAttributes(a: Tree['ops'][number], b: Tree['ops'][number]): boolean {
  if (a.op !== 'element' || b.op !== 'element') return false
  if (a.attributes.length !== b.attributes.length) return false
  for (let at = 0; at < a.attributes.length; at++) {
    const left = a.attributes[at]
    const right = b.attributes[at]
    if (left === undefined || right === undefined) return false
    if (left.name !== right.name || left.namespace !== right.namespace) return false
    if (!sameValue(left.value, right.value)) return false
  }
  return true
}

/** Whether two reads found the same stylesheets: their place, conditions, address and text. */
function sameSheets(a: Tree['sheets'], b: Tree['sheets']): boolean {
  if (a.length !== b.length) return false
  for (let at = 0; at < a.length; at++) {
    const left = a[at]
    const right = b[at]
    if (left === undefined || right === undefined) return false
    if (left.scope !== right.scope || left.owner !== right.owner) return false
    if (left.media !== right.media || left.base !== right.base) return false
    if (!sameSegments(left.segments, right.segments)) return false
  }
  return true
}

/** Whether two reads found the same tree, compared one operation at a time. */
function sameTree(a: Tree, b: Tree): boolean {
  if (
    a.frame !== b.frame ||
    a.url !== b.url ||
    a.base !== b.base ||
    a.compatMode !== b.compatMode ||
    a.ops.length !== b.ops.length
  )
    return false
  if (a.losses.length !== b.losses.length) return false
  for (let at = 0; at < a.losses.length; at++) {
    if (a.losses[at]?.detail !== b.losses[at]?.detail) return false
  }
  if (!sameSheets(a.sheets, b.sheets)) return false
  for (let at = 0; at < a.ops.length; at++) {
    const left = a.ops[at]
    const right = b.ops[at]
    if (left === undefined || right === undefined) return false
    if (left.op !== right.op || left.id !== right.id) return false
    // Both checks on `right` only narrow the union: `left.op === right.op` is known here.
    if (left.op === 'shadow' && right.op === 'shadow') {
      if (left.host !== right.host || left.mode !== right.mode) return false
    }
    if (left.op !== 'shadow' && right.op !== 'shadow' && left.parent !== right.parent) return false
    if (left.op === 'text' && right.op === 'text' && left.text !== right.text) return false
    if (left.op === 'element' && right.op === 'element') {
      if (left.namespace !== right.namespace || left.name !== right.name) return false
      if (left.childFrame !== right.childFrame) return false
      if (!sameAttributes(left, right)) return false
    }
  }
  return true
}

/** Whether two reads listed the same resources, each with the same state. */
function sameResourceRequests(a: CaptureRead, b: CaptureRead): boolean {
  if (a.resourceRequests.length !== b.resourceRequests.length) return false
  for (let at = 0; at < a.resourceRequests.length; at++) {
    const left = a.resourceRequests[at]
    const right = b.resourceRequests[at]
    if (left?.handle !== right?.handle || left?.loaded !== right?.loaded) return false
    if (left?.frame !== right?.frame) return false
  }
  return true
}

/**
 * Whether two reads found the same frames (each tree op by op), left out the same frames (by loss
 * detail; every such loss is `frame-over-limit`), and asked for the same requests, identity included.
 */
function sameCapture(a: CaptureRead, b: CaptureRead): boolean {
  if (a.trees.length !== b.trees.length || a.requests.length !== b.requests.length) return false
  if (a.losses.length !== b.losses.length) return false
  for (let at = 0; at < a.losses.length; at++) {
    if (a.losses[at]?.detail !== b.losses[at]?.detail) return false
  }
  for (let at = 0; at < a.trees.length; at++) {
    if (!sameTree(a.trees[at] as Tree, b.trees[at] as Tree)) return false
  }
  for (let at = 0; at < a.requests.length; at++) {
    const left = a.requests[at]
    const right = b.requests[at]
    if (
      left?.frame !== right?.frame ||
      left?.url !== right?.url ||
      left?.parent !== right?.parent ||
      left?.index !== right?.index
    ) {
      return false
    }
  }
  return sameResourceRequests(a, b)
}

/**
 * Reads `document` again through the getters of a fresh `about:blank` frame, and compares that
 * read with `pageRead`. A page that replaced a getter with a Proxy or a faked native function
 * passes the other late checks and can still fail this one.
 * The closed roots come from the same lookup in both reads. The frame adds one node, two mutation
 * records and one `load` event to the page, and is removed before the second read.
 */
export function compareWithFrame(
  document: Document,
  saved: SavedGetters,
  pageRead: CaptureRead,
  limits: WalkLimits,
  closedRoots: ClosedRoots | undefined,
): FrameVerdict {
  const { call, createElement, appendChild, remove, contentWindow } = saved
  if (!createElement || !appendChild || !remove || !contentWindow) return 'unavailable'
  let frame: Element | undefined
  let removed = false
  try {
    frame = call(createElement, document, ['iframe'])
    const host = call(saved.documentElement, document)
    if (host === null) return 'unavailable'
    call(appendChild, host, [frame])
    const frameWindow = call(contentWindow, frame)
    if (typeof frameWindow !== 'object' || frameWindow === null || frameWindow === globalThis) {
      return 'unavailable'
    }
    const framed = readGetters(frameWindow as typeof globalThis)
    // The frame must not be part of the tree that is read.
    call(remove, frame)
    removed = true
    // Appending the frame fires a `load` event on the page, so a listener may already have changed
    // what stands in the frame. A fresh `about:blank` frame has no legitimate replacement or gap.
    if (framed.suspects.length > 0 || framed.missing.length > 0) return 'differs'
    try {
      return sameCapture(pageRead, readCapture(document, framed.saved, limits, closedRoots))
        ? 'same'
        : 'differs'
    } catch {
      // The page read passed with the page's getters, so a refusal here is a difference.
      return 'differs'
    }
  } catch {
    return 'unavailable'
  } finally {
    if (frame !== undefined && !removed) {
      try {
        call(remove, frame)
      } catch {
        // The page refused the removal; the frame stays and the verdict is already settled.
      }
    }
  }
}
