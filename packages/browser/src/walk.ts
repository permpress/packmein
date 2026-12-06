import {
  type Attribute,
  type CaptureOptions,
  type CaptureRecord,
  type ElementOp,
  type FrameRecord,
  type GettersSource,
  type Loss,
  type NodeOp,
  PackmeinError,
  RECORD_LIMITS,
  type ReportFlag,
  type ShadowOp,
  type ShadowRootsSource,
  type TextOp,
} from '@packmein/core'
import type { ClosedRoots } from './closed-roots.ts'
import type { SavedGetters } from './getters.ts'
import type { ClosedShadowRootOf } from './hooks.ts'
import type { Installed } from './install.ts'

export interface WalkOptions {
  limits?: Pick<NonNullable<CaptureOptions['limits']>, 'nodes'>
  /**
   * The host's way to a closed shadow root, which a page cannot read. It takes precedence over the
   * early hook's, which it replaces whole: a root only the early hook knows is not read. It may
   * throw or return anything; a root that is not the host's own is refused. A late walk calls it
   * twice for each host (the frame comparison reads again), so it should have no side effect.
   */
  closedShadowRoot?: ClosedShadowRootOf
}

export interface WalkResult {
  /** The address of the document, as the saved getter reads it. */
  url: string
  records: CaptureRecord[]
  losses: Loss[]
  getters: GettersSource
  flags: ReportFlag[]
  /** Whether closed shadow roots were tracked, so that a missing one is a limit, not a drop. */
  shadowRoots: ShadowRootsSource
}

/** What `readTree` finds, before it is cut into records. */
export interface Tree {
  url: string
  compatMode: FrameRecord['compatMode']
  /** Elements, shadow roots and text in document order; parents come first. A root comes before its host's light children. */
  ops: (ElementOp | TextOp | ShadowOp)[]
  losses: Loss[]
}

const HTML = 'http://www.w3.org/1999/xhtml'
const SVG = 'http://www.w3.org/2000/svg'
const MATH = 'http://www.w3.org/1998/Math/MathML'
const ELEMENT_NODE = 1
const TEXT_NODE = 3
/** The most distinct element names that one loss lists. */
const MAX_NAMES_LISTED = 20
const MAX_NAME_LENGTH = 40

function refuse(message: string): never {
  throw new PackmeinError('INVALID_INPUT', message)
}

/**
 * The node limit: a missing one means the default, and a value that is not a count, or is over
 * what a record can hold, is refused. Only own data properties are read: an option that a page put
 * on `Object.prototype` is not the host's.
 */
function nodeLimitOf(saved: SavedGetters, options: WalkOptions): number {
  const limits = saved.ownValue(options, 'limits')
  const limit =
    typeof limits === 'object' && limits !== null ? saved.ownValue(limits, 'nodes') : undefined
  if (limit === undefined) return RECORD_LIMITS.nodes
  // Operators only, as the page may have replaced `Number` and `Math`. Written as a negation so
  // that NaN, which fails every comparison, is refused.
  if (typeof limit !== 'number' || !(limit >= 0 && limit % 1 === 0)) {
    refuse('limits.nodes is not a non-negative integer')
  }
  if (limit > RECORD_LIMITS.nodes) {
    refuse(`limits.nodes is over the ${RECORD_LIMITS.nodes} nodes that a capture may hold`)
  }
  return limit
}

function namespaceOf(uri: string | null): ElementOp['namespace'] | undefined {
  // Comparisons, not a lookup table: a table is an object that the page's prototypes can reach.
  if (uri === HTML) return 'html'
  if (uri === SVG) return 'svg'
  return uri === MATH ? 'math' : undefined
}

/** Counts the elements that a loss names, by name, in the order each name first appears. */
function createNameCounts(saved: SavedGetters) {
  const counts = saved.plain() as Record<string, number>
  const names: string[] = []
  return {
    note(name: string): void {
      const shown = name.length > MAX_NAME_LENGTH ? '(long name)' : name
      const before = counts[shown]
      if (before === undefined) saved.append(names, shown)
      counts[shown] = (before ?? 0) + 1
    },
    detail(): string {
      let text = ''
      // biome-ignore lint/complexity/useMathMinMax: the page may have replaced `Math`
      const listed = names.length < MAX_NAMES_LISTED ? names.length : MAX_NAMES_LISTED
      for (let at = 0; at < listed; at++) {
        const name = names[at] as string
        text += `${at > 0 ? ', ' : ''}${name} (${counts[name]})`
      }
      return names.length > listed ? `${text}, and ${names.length - listed} more` : text
    },
    isEmpty: () => names.length === 0,
  }
}

type NameCounts = ReturnType<typeof createNameCounts>

function readText(saved: SavedGetters, node: Node, id: number, parent: number): TextOp {
  const text = saved.call(saved.data, node)
  if (text.length > RECORD_LIMITS.textLength) {
    refuse(
      `the text of node ${id} is ${text.length} code units, over textLength (${RECORD_LIMITS.textLength})`,
    )
  }
  return { op: 'text', id, parent, text }
}

/**
 * The value that the file keeps for a link: the resolved address, so that a relative link still
 * leads somewhere, except for a link that only names a place in the page.
 */
function linkValue(saved: SavedGetters, element: Element, name: string, raw: string): string {
  if (raw.length > 0 && raw[0] === '#') return raw
  return saved.call(name === 'a' ? saved.anchorHref : saved.areaHref, element)
}

function readAttributes(
  saved: SavedGetters,
  element: Element,
  id: number,
  namespace: ElementOp['namespace'],
  name: string,
): Attribute[] {
  const { call } = saved
  const map = call(saved.attributes, element)
  const length = call(saved.attributesLength, map)
  if (length > RECORD_LIMITS.attributesPerElement) {
    refuse(
      `element ${id} holds ${length} attributes, over attributesPerElement (${RECORD_LIMITS.attributesPerElement})`,
    )
  }
  const isLink = namespace === 'html' && (name === 'a' || name === 'area')
  const isInput = namespace === 'html' && name === 'input'
  const attributes: Attribute[] = []
  for (let at = 0; at < length; at++) {
    const attr = call(saved.attributesItem, map, [at])
    if (attr === null) continue
    const attributeName = call(saved.attrName, attr)
    const attributeNamespace = call(saved.attrNamespaceURI, attr)
    const isPlain = attributeNamespace === null
    // Typed and default text of a field is a secret until form text is read reads it by its rules.
    if (isInput && isPlain && attributeName === 'value') continue
    let value = call(saved.attrValue, attr)
    if (value.length > RECORD_LIMITS.attributeLength) {
      refuse(
        `attribute "${attributeName.length > MAX_NAME_LENGTH ? '(long name)' : attributeName}" of element ${id} holds ${value.length} code units, over attributeLength (${RECORD_LIMITS.attributeLength})`,
      )
    }
    if (isLink && isPlain && attributeName === 'href')
      value = linkValue(saved, element, name, value)
    // A literal, not an assignment: a setter on `Object.prototype` cannot catch a literal.
    saved.append(
      attributes,
      attributeNamespace === null
        ? { name: attributeName, value }
        : { name: attributeName, namespace: attributeNamespace, value },
    )
  }
  return attributes
}

function readElement(saved: SavedGetters, element: Element, id: number, parent: number): ElementOp {
  const { call } = saved
  const namespace = namespaceOf(call(saved.namespaceURI, element))
  if (namespace === undefined) {
    refuse(`element ${id} is in a namespace other than HTML, SVG and MathML`)
  }
  const name = call(saved.localName, element)
  const attributes = readAttributes(saved, element, id, namespace, name)
  return { op: 'element', id, parent, namespace, name, attributes }
}

/** A shadow root and how the walker found it. */
interface FoundRoot {
  root: Node
  mode: ShadowOp['mode']
}

/**
 * Whether `value` is the shadow root of `host`: its own `host` getter says so. A lookup that
 * returns an element, a forged object or another host's root fails this and is not read.
 */
function isRootOf(saved: SavedGetters, value: unknown, host: Element): boolean {
  try {
    return saved.call(saved.shadowHost, value as ShadowRoot) === host
  } catch {
    return false
  }
}

/**
 * The shadow root of `element`: the open one through the saved getter, else a closed one that the
 * lookup knows. A lookup that throws, or answers with something that is not the host's root, is
 * counted in `unreadable` and gives no root.
 */
function rootOf(
  saved: SavedGetters,
  element: Element,
  name: string,
  closedRoots: ClosedRoots | undefined,
  unreadable: NameCounts,
): FoundRoot | undefined {
  const open = saved.call(saved.shadowRoot, element)
  if (open !== null) {
    if (isRootOf(saved, open, element)) return { root: open, mode: 'open' }
    // A late page may fake the getter: an answer that is no root of this host is not read.
    unreadable.note(name)
    return undefined
  }
  if (closedRoots === undefined) return undefined
  let answer: unknown
  try {
    answer = saved.call(closedRoots.lookup, closedRoots, [element])
  } catch {
    unreadable.note(name)
    return undefined
  }
  if (answer === null || answer === undefined) return undefined
  if (isRootOf(saved, answer, element)) return { root: answer as ShadowRoot, mode: 'closed' }
  unreadable.note(name)
  return undefined
}

/** What to read after a shadow root: the light children of its host. */
interface Resume {
  host: Node
  hostId: number
  /** False for a `textarea`, whose children are never read. */
  readsLightChildren: boolean
}

/**
 * Reads the tree of `document` once, through the saved functions only: the light tree, and the
 * children of each shadow root, which come right after their host and before its light children.
 * It runs no page code (a host's `closedShadowRoot` hook apart) and changes nothing, so the tree it
 * returns is one instant of the page. Throws `INVALID_INPUT` for a document that is not HTML and for
 * anything over a limit. A shadow root takes an id and counts toward `nodeLimit` like a node.
 *
 * The text of a `textarea` is not read: typed and default text are secrets until form text is read.
 * Comments, processing instructions and CDATA are skipped, and so is a `template`'s content,
 * which is not part of the light tree.
 */
export function readTree(
  document: Document,
  saved: SavedGetters,
  nodeLimit: number,
  closedRoots: ClosedRoots | undefined,
): Tree {
  const { call, append } = saved
  if (call(saved.contentType, document) !== 'text/html') refuse('the document is not text/html')
  const root = call(saved.documentElement, document)
  if (root === null) refuse('the document has no root element')

  const ops: (ElementOp | TextOp | ShadowOp)[] = []
  const unreadable = createNameCounts(saved)
  // `open[depth]` is the node whose children are being read (an element or a shadow root) and
  // `openIds[depth]` is its id; `resumes[depth]` is set for a shadow root. Depth -1 means that no
  // node is open yet.
  const open = saved.plain() as Record<number, Node>
  const openIds = saved.plain() as Record<number, number>
  const resumes = saved.plain() as Record<number, Resume | undefined>
  let nodeCount = 0
  let depth = -1
  let next: Node | null = root

  const claimId = (): number => {
    nodeCount += 1
    if (nodeCount > nodeLimit) refuse(`the page holds more than ${nodeLimit} nodes (limits.nodes)`)
    return nodeCount
  }
  const openChildrenOf = (node: Node, id: number, resume: Resume | undefined): void => {
    depth += 1
    open[depth] = node
    openIds[depth] = id
    resumes[depth] = resume
  }

  while (next !== null) {
    const node: Node = next
    const type = call(saved.nodeType, node)
    const parent = depth < 0 ? 0 : (openIds[depth] as number)
    // The first node to read below this one: the shadow root's first child, else the host's first light child.
    let descendTo: Node | null = null
    if (type === TEXT_NODE) {
      append(ops, readText(saved, node, claimId(), parent))
    } else if (type === ELEMENT_NODE) {
      const element = readElement(saved, node as Element, claimId(), parent)
      if (depth < 0 && (element.namespace !== 'html' || element.name !== 'html')) {
        refuse('the root element is not html')
      }
      append(ops, element)
      const keepsChildren = !(element.namespace === 'html' && element.name === 'textarea')
      const found = rootOf(saved, node as Element, element.name, closedRoots, unreadable)
      if (found !== undefined) {
        const shadowId = claimId()
        append(ops, { op: 'shadow', id: shadowId, host: element.id, mode: found.mode })
        descendTo = call(saved.firstChild, found.root)
        if (descendTo !== null) {
          openChildrenOf(found.root, shadowId, {
            host: node,
            hostId: element.id,
            readsLightChildren: keepsChildren,
          })
        }
      }
      // Without a shadow root, or with an empty one, the host's own children come next. They are
      // read after the lookup, because a host's hook may have run page code in between.
      const firstLightChild =
        descendTo === null && keepsChildren ? call(saved.firstChild, node) : null
      if (firstLightChild !== null) {
        descendTo = firstLightChild
        openChildrenOf(node, element.id, undefined)
      }
    }
    if (descendTo !== null) {
      next = descendTo
      continue
    }
    // A leaf: go on to the next sibling, or to the next sibling of the nearest parent that has one.
    next = depth >= 0 ? call(saved.nextSibling, node) : null
    while (next === null && depth >= 0) {
      const finished = open[depth] as Node
      const resume = resumes[depth]
      depth -= 1
      if (resume === undefined) {
        next = depth >= 0 ? call(saved.nextSibling, finished) : null
      } else {
        // The shadow root is read: its host's light children follow, under the host again. They
        // are read now, not before the root, because a host's hook may have run in between.
        const firstLight = resume.readsLightChildren ? call(saved.firstChild, resume.host) : null
        if (firstLight !== null) {
          openChildrenOf(resume.host, resume.hostId, undefined)
          next = firstLight
        } else {
          next = depth >= 0 ? call(saved.nextSibling, resume.host) : null
        }
      }
    }
  }

  const losses: Loss[] = []
  if (!unreadable.isEmpty()) {
    append(losses, {
      code: 'shadow-root-dropped',
      detail: `shadow roots that could not be read, on ${unreadable.detail()}`,
    })
  }
  return {
    url: call(saved.url, document),
    compatMode: call(saved.compatMode, document) === 'BackCompat' ? 'quirks' : 'standards',
    ops,
    losses,
  }
}

/**
 * Cuts the ops of a tree into `nodes` records after the `frame` record. The records are the same
 * for the same tree, so two reads of one page can be compared record by record.
 */
function recordsOf(saved: SavedGetters, tree: Tree): CaptureRecord[] {
  const records: CaptureRecord[] = []
  saved.append(records, { kind: 'frame', frame: 0, url: tree.url, compatMode: tree.compatMode })
  for (let start = 0; start < tree.ops.length; start += RECORD_LIMITS.opsPerBatch) {
    const batch: NodeOp[] = []
    const batchEnd = start + RECORD_LIMITS.opsPerBatch
    // biome-ignore lint/complexity/useMathMinMax: the page may have replaced `Math`
    const end = batchEnd < tree.ops.length ? batchEnd : tree.ops.length
    for (let at = start; at < end; at++) saved.append(batch, tree.ops[at])
    saved.append(records, { kind: 'nodes', frame: 0, ops: batch })
  }
  return records
}

function appendAll<Item>(saved: SavedGetters, target: Item[], items: readonly Item[]): void {
  for (let at = 0; at < items.length; at++) saved.append(target, items[at])
}

/**
 * The host's hook if the options carry one, else the early hook's. The hook is read as an own data
 * property, so that a function a page put on `Object.prototype` is never taken for the host's.
 */
function closedRootsFor(
  saved: SavedGetters,
  installed: Installed,
  options: WalkOptions,
): ClosedRoots | undefined {
  const hook = saved.ownValue(options, 'closedShadowRoot')
  if (typeof hook !== 'function') return installed.closedRoots
  // A host's hook has no wrapper to lose, so it always counts as tracking.
  return { lookup: hook as ClosedShadowRootOf, isIntact: () => true }
}

/**
 * One synchronous copy of the page, read only through the functions that `installed` saved. It
 * never awaits and changes nothing, except that a late install adds a frame to compare with. Open
 * shadow roots are read; closed ones come from the early hook or the host's hook, and `shadowRoots`
 * says which of the two was there.
 */
export function walkInstalled(
  document: Document,
  installed: Installed,
  options: WalkOptions = {},
): WalkResult {
  const { saved } = installed
  const closedRoots = closedRootsFor(saved, installed, options)
  const tree = readTree(document, saved, nodeLimitOf(saved, options), closedRoots)
  const judgement =
    installed.judge === undefined ? undefined : installed.judge(document, tree, closedRoots)
  // Loops, not spread: the page may have replaced the array iterator. Losses read: the install's,
  // the late judgement's, then the tree's.
  const losses: Loss[] = []
  appendAll(saved, losses, installed.losses)
  if (judgement !== undefined) appendAll(saved, losses, judgement.losses)
  appendAll(saved, losses, tree.losses)
  const flags: ReportFlag[] = []
  appendAll(saved, flags, installed.flags)
  if (judgement !== undefined) appendAll(saved, flags, judgement.flags)
  return {
    url: tree.url,
    records: recordsOf(saved, tree),
    losses,
    getters: judgement === undefined ? installed.getters : judgement.getters,
    flags,
    shadowRoots: closedRoots?.isIntact() === true ? 'tracked' : 'open-only',
  }
}

/**
 * `walkInstalled`, or the copy of it that a hook made at document start when `installed` came from
 * a hook: a page that replaced a built-in since cannot change the code that reads it.
 */
export function walk(
  document: Document,
  installed: Installed,
  options: WalkOptions = {},
): WalkResult {
  return installed.walk === undefined
    ? walkInstalled(document, installed, options)
    : installed.walk(document, options)
}
