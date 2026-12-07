import { encodeUtf8 } from './bytes.ts'
import { NEUTRAL_URL } from './css.ts'
import { PackmeinError } from './errors.ts'
import { DEFAULT_REPAIR_STEPS, MAX_SKELETON_LENGTH } from './limits.ts'
import { createLossLog } from './losses.ts'
import {
  type Ancestors,
  BUTTON_SCOPE_LIMITS,
  CLOSES_P,
  isOpenAbove,
  NESTS_IN_ITSELF,
  P_ELEMENTS,
  TABLE_STRUCTURE,
} from './nesting-rules.ts'
import { type PathStep, parsePath } from './path.ts'
import type { Loss } from './report.ts'
import { RESOURCE_SLOTS, VOID_ELEMENTS } from './rules.ts'
import { shown } from './text.ts'
import {
  type TreeDocument,
  type TreeElement,
  type TreeNode,
  type Verifier,
  type VerifyResult,
  writeTree,
} from './tree.ts'

export type RepairClass = 'p-closed-by-block' | 'table-part' | 'element-in-itself'
export type RepairKind = 'split' | 'wrap' | 'retag'

export interface RepairStep {
  class: RepairClass
  kind: RepairKind
  /** `split` names the parent; `wrap` the node and the wrapper; `retag` the node and its new name. */
  names: string[]
  /** Where the verifier found the difference, in the grammar of `matchTrees`. */
  path: string
  /** A `retag` removed the node's `href`, so the link's address is gone from the file. */
  droppedHref?: true
}

/** What one recipe made: the new tree, and the step's `names` and `droppedHref`. */
interface Repaired {
  doc: TreeDocument
  names: string[]
  droppedHref?: true
}

type Failure = Extract<VerifyResult, { ok: false }>

// Where a node stands, as the chain of elements from the top document down to its parent.

type Slot = 'children' | 'content' | 'srcdoc'

/**
 * One step down the tree. `element` is the parent that holds the next node, and `index` is that
 * node's place in the parent's `slot`; a `srcdoc` hop leads to the frame's root. In a list of hops
 * the last one therefore names the parent of the node the list ends at, not the node itself.
 */
interface Hop {
  element: TreeElement
  slot: Slot
  index: number
}

function isNodeStep(step: PathStep | undefined): step is { name: string; index: number } {
  return typeof step === 'object'
}

function isElement(node: TreeNode | undefined): node is TreeElement {
  return typeof node === 'object' && node !== null && 'name' in node
}

function agrees(node: TreeNode | undefined, step: { name: string; index: number }, length: number) {
  if (step.name === '#missing') return node === undefined && step.index >= length
  if (typeof node === 'string') return step.name === '#text'
  if (node !== undefined && 'comment' in node) return step.name === '#comment'
  return isElement(node) && node.name === step.name
}

/** The hops down to the node a path names, the last one holding that node's own index; `null` if the path does not fit the tree. */
function locate(doc: TreeDocument, path: string): Hop[] | null {
  const steps = parsePath(path)
  const [first, ...below] = steps ?? []
  if (!isNodeStep(first) || first.name !== doc.root.name || first.index !== 0) return null
  const hops: Hop[] = []
  let element = doc.root
  let slot: Slot = 'children'
  let at = 0
  while (at < below.length) {
    const step = below[at]
    at += 1
    if (step === 'content') {
      slot = 'content'
    } else if (step === 'srcdoc') {
      const frameRoot = element.srcdoc?.root
      const rootStep = below[at]
      if (!frameRoot || !isNodeStep(rootStep)) return null
      if (rootStep.name !== frameRoot.name || rootStep.index !== 0) return null
      hops.push({ element, slot: 'srcdoc', index: 0 })
      element = frameRoot
      slot = 'children'
      at += 1
    } else if (isNodeStep(step)) {
      const list = slot === 'content' ? element.content : element.children
      const node = list?.[step.index]
      if (!list || !agrees(node, step, list.length)) return null
      hops.push({ element, slot, index: step.index })
      if (at === below.length) return hops
      if (!isElement(node)) return null
      element = node
      slot = 'children'
    } else {
      return null
    }
  }
  return null
}

function nodesOf(hop: Hop): TreeNode[] {
  return (hop.slot === 'content' ? hop.element.content : hop.element.children) ?? []
}

function elementAt(hops: readonly Hop[]): TreeElement | undefined {
  const hop = hops.at(-1)
  const node = hop && nodesOf(hop)[hop.index]
  return isElement(node) ? node : undefined
}

/** The elements above the node, outermost first, up to the root of its own document. */
function ancestorsOf(hops: readonly Hop[]): TreeElement[] {
  const ancestors: TreeElement[] = []
  for (let at = hops.length - 1; at >= 0; at -= 1) {
    ancestors.unshift((hops[at] as Hop).element)
    if (hops[at - 1]?.slot === 'srcdoc') break
  }
  return ancestors
}

// The classes, found from the node at a path.

interface Defect {
  repairClass: RepairClass
  /** The hops down to the defective node. */
  hops: Hop[]
  /** The recipes, in the order they are tried. */
  kinds: RepairKind[]
}

function classOf(
  node: TreeElement,
  above: Ancestors,
): Pick<Defect, 'repairClass' | 'kinds'> | null {
  const parentName = above.at(-1)?.name
  const isRowOutsideBody = node.name === 'tr' && parentName === 'table'
  const isCellOutsideRow =
    (node.name === 'td' || node.name === 'th') &&
    TABLE_STRUCTURE.has(parentName ?? '') &&
    parentName !== 'tr'
  const isInsideTable = above.some((ancestor) => ancestor.name === 'table')
  if ((isRowOutsideBody || isCellOutsideRow) && isInsideTable) {
    return { repairClass: 'table-part', kinds: ['wrap'] }
  }
  if (CLOSES_P.has(node.name) && isOpenAbove(above, P_ELEMENTS, BUTTON_SCOPE_LIMITS)) {
    return { repairClass: 'p-closed-by-block', kinds: ['split'] }
  }
  if (NESTS_IN_ITSELF.get(node.name)?.(above)) {
    return { repairClass: 'element-in-itself', kinds: ['split', 'retag'] }
  }
  return null
}

/**
 * The first defect at the node `hops` ends at or below it, in document order. A parser that moves
 * a node can leave the difference at an element above the defect (`a>div>a` differs at the `div`).
 */
// `hops` and `above` are scratch stacks: they are balanced on a miss and left as they are on a hit,
// where the caller drops them.
function firstDefect(hops: Hop[], above: TreeElement[]): Defect | null {
  const node = elementAt(hops) as TreeElement
  const found = classOf(node, above)
  if (found) return { ...found, hops: [...hops] }
  above.push(node)
  for (let index = 0; index < node.children.length; index += 1) {
    if (!isElement(node.children[index])) continue
    hops.push({ element: node, slot: 'children', index })
    const below = firstDefect(hops, above)
    hops.pop()
    if (below) return below
  }
  above.pop()
  return null
}

/** The node of the path; for text the parser merged, the element after it; for `#missing`, the last child. */
function nodeToInspect(hops: readonly Hop[]): Hop[] | null {
  const hop = hops.at(-1) as Hop
  const nodes = nodesOf(hop)
  const node = nodes[hop.index]
  const index =
    typeof node === 'string' ? hop.index + 1 : node === undefined ? nodes.length - 1 : hop.index
  const start = [...hops.slice(0, -1), { ...hop, index }]
  return isElement(nodes[index]) ? start : null
}

function findDefect(doc: TreeDocument, path: string): Defect | null {
  const hops = locate(doc, path)
  if (!hops || hops.some((hop) => hop.slot === 'content')) return null
  const start = nodeToInspect(hops)
  return start && firstDefect(start, ancestorsOf(start))
}

/**
 * Null when the difference is outside the three classes. Looks at the node at `path`, at the
 * element after it when the path names merged text, and at everything below that node, because a
 * parser that moves a node can leave the difference above the defect.
 */
export function classifyDifference(doc: TreeDocument, path: string): RepairClass | null {
  return findDefect(doc, path)?.repairClass ?? null
}

// The recipes. Each returns a new tree and shares what it does not change with the old one.

function withNodes(element: TreeElement, slot: Slot, nodes: TreeNode[]): TreeElement {
  return slot === 'content' ? { ...element, content: nodes } : { ...element, children: nodes }
}

/** The `srcdoc` attribute holds the nested document as text, and a tree match compares it. */
function withFrame(element: TreeElement, frame: TreeDocument): TreeElement {
  const written = writeTree(frame)
  const attributes = element.attributes.map(([name, value]): [string, string] => [
    name,
    name === 'srcdoc' ? written : value,
  ])
  return { ...element, attributes, srcdoc: frame }
}

/** Replaces the node of hop `depth` by `replacement`, and writes each frame above it again. */
function replaceAt(
  doc: TreeDocument,
  hops: readonly Hop[],
  depth: number,
  replacement: TreeNode[],
): TreeDocument {
  const edit = (element: TreeElement, at: number): TreeElement => {
    const hop = hops[at] as Hop
    if (hop.slot === 'srcdoc') {
      const frame = element.srcdoc as TreeDocument
      return withFrame(element, { ...frame, root: edit(frame.root, at + 1) })
    }
    const nodes = nodesOf(hop)
    if (at === depth) {
      return withNodes(element, hop.slot, [
        ...nodes.slice(0, hop.index),
        ...replacement,
        ...nodes.slice(hop.index + 1),
      ])
    }
    const child = edit(nodes[hop.index] as TreeElement, at + 1)
    return withNodes(element, hop.slot, nodes.with(hop.index, child))
  }
  return { ...doc, root: edit(doc.root, 0) }
}

/** Elements with a resource slot: a copy would repeat the resource's token, or the split would drop it. */
const HOLDS_RESOURCE = new Set(
  [...RESOURCE_SLOTS.keys()].map((slot) => slot.split(' ')[0] as string),
)

/**
 * Parents that cannot be cut in two and still be what they were: a copy would stand where the
 * parser expects other elements, the parent has no children to split, or it holds a resource.
 */
const NOT_SPLIT: ReadonlySet<string> = new Set([
  ...TABLE_STRUCTURE,
  ...VOID_ELEMENTS,
  ...HOLDS_RESOURCE,
  'caption',
  'colgroup',
  'td',
  'th',
  'select',
  'optgroup',
  'html',
  'head',
  'body',
  'template',
  'iframe',
  'title',
  'textarea',
])

/** A split would move light children out of the shadow root's slots, which this loop does not repair. */
function isShadowHost(element: TreeElement): boolean {
  return element.children.some(
    (child) =>
      isElement(child) &&
      child.name === 'template' &&
      child.attributes.some(([name]) => name === 'shadowrootmode'),
  )
}

function withoutId(attributes: TreeElement['attributes']): TreeElement['attributes'] {
  return attributes.filter(([name]) => name !== 'id')
}

/** A data address of any type. Once the neutral value is removed from a `style`, a token is the only one that can remain. */
const TOKEN_ADDRESS = /data:[a-z0-9.+/-]+;base64,/

/** Whether the `style` attribute holds a data address other than the neutral value, which stands for a token. */
function styleHoldsToken(element: TreeElement): boolean {
  return element.attributes.some(
    ([name, value]) => name === 'style' && TOKEN_ADDRESS.test(value.replaceAll(NEUTRAL_URL, '')),
  )
}

/** Closes the parent before the node and opens a copy after it. The copy is left out when empty and has no `id`. */
function split(doc: TreeDocument, { hops }: Defect): Repaired | null {
  const hop = hops.at(-1) as Hop
  const parent = hop.element
  const parentHop = hops.at(-2)
  if (parentHop?.slot !== 'children' || NOT_SPLIT.has(parent.name)) return null
  if (isShadowHost(parent)) return null
  const nodes = nodesOf(hop)
  const before = nodes.slice(0, hop.index)
  const after = nodes.slice(hop.index + 1)
  // An empty first half stays only to carry the `id` that links may point at; any other empty
  // half would show as an empty bullet, option, heading or button.
  const keepsFirst = before.length > 0 || parent.attributes.some(([name]) => name === 'id')
  // Both halves would write the style's token, and a token may stand once.
  if (keepsFirst && after.length > 0 && styleHoldsToken(parent)) return null
  const parts: TreeNode[] = [
    ...(keepsFirst ? [{ ...parent, children: before }] : []),
    nodes[hop.index] as TreeNode,
    ...(after.length > 0
      ? [{ ...parent, attributes: withoutId(parent.attributes), children: after }]
      : []),
  ]
  return { doc: replaceAt(doc, hops, hops.length - 2, parts), names: [parent.name] }
}

/** Puts the node in the element the parser expects around it. */
function wrap(doc: TreeDocument, { hops }: Defect): Repaired {
  const node = elementAt(hops) as TreeElement
  const wrapperName = node.name === 'tr' ? 'tbody' : 'tr'
  const wrapper: TreeElement = {
    namespace: 'html',
    name: wrapperName,
    attributes: [],
    children: [node],
  }
  return { doc: replaceAt(doc, hops, hops.length - 1, [wrapper]), names: [node.name, wrapperName] }
}

/** Renames the node to `span`. A `span` may hold only a fragment link, so a kept `href` goes with the rename. */
function retag(doc: TreeDocument, { hops }: Defect): Repaired {
  const node = elementAt(hops) as TreeElement
  const attributes = node.attributes.filter(([name]) => name !== 'href')
  const repaired: Repaired = {
    doc: replaceAt(doc, hops, hops.length - 1, [{ ...node, name: 'span', attributes }]),
    names: [node.name, 'span'],
  }
  if (attributes.length < node.attributes.length) repaired.droppedHref = true
  return repaired
}

const RECIPES = { split, wrap, retag }

/**
 * `attempt` counts earlier tries at this path and picks among the recipes that apply; each try
 * starts from the tree before the failed one.
 */
export function repairOnce(
  doc: TreeDocument,
  path: string,
  attempt: number,
): { doc: TreeDocument; step: RepairStep } | null {
  const defect = findDefect(doc, path)
  if (!defect) return null
  let skipped = 0
  for (const kind of defect.kinds) {
    const repaired = RECIPES[kind](doc, defect)
    if (!repaired) continue
    if (skipped === attempt) {
      const step: RepairStep = { class: defect.repairClass, kind, names: repaired.names, path }
      if (repaired.droppedHref) step.droppedHref = true
      return { doc: repaired.doc, step }
    }
    skipped += 1
  }
  return null
}

// The loop.

export interface SettleOptions {
  /** How many repairs one call may make, the ones it undoes included; `DEFAULT_REPAIR_STEPS` if absent. */
  maxSteps?: number
  /** Runs on every skeleton before it is verified, and throws `UNSAFE_OUTPUT` when the skeleton is not one to write. */
  checkSkeleton: (html: string) => void
}

export type Settled =
  | { ok: true; html: string; tree: TreeDocument; steps: RepairStep[] }
  | { ok: false; failure: Failure; steps: RepairStep[] }

/** The string of a repaired tree, refused when it is longer than a skeleton may be: a split copies the attributes of its parent. */
function writeSkeleton(tree: TreeDocument): string {
  let html: string
  try {
    html = writeTree(tree)
  } catch (cause) {
    throw new PackmeinError('INVALID_INPUT', 'the repaired skeleton is too long to write', {
      cause,
    })
  }
  if (html.length > MAX_SKELETON_LENGTH) {
    throw new PackmeinError(
      'INVALID_INPUT',
      `the repaired skeleton is longer than ${MAX_SKELETON_LENGTH} code units`,
    )
  }
  return html
}

function checkedMaxSteps(maxSteps: number | undefined): number {
  if (maxSteps === undefined) return DEFAULT_REPAIR_STEPS
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 0) {
    throw new PackmeinError('INVALID_INPUT', 'maxSteps must be a non-negative integer')
  }
  return maxSteps
}

/**
 * Checks the skeleton, then returns what the verifier said about it. Anything but `ok: true` is a
 * refusal, and a verifier that throws is refused too (`UNSAFE_OUTPUT`). The failure is a copy of
 * the three fields read once, so a verifier cannot smuggle others through.
 */
async function verdictOn(
  html: string,
  tree: TreeDocument,
  verify: Verifier,
  options: SettleOptions,
): Promise<{ ok: true } | Failure> {
  options.checkSkeleton(html)
  try {
    const result = await verify(encodeUtf8(html), tree)
    if (result.ok === true) return { ok: true }
    const { reason, path, detail } = result
    return { ok: false, reason, path, detail }
  } catch (cause) {
    if (cause instanceof PackmeinError && cause.code === 'ABORTED') throw cause
    throw new PackmeinError('UNSAFE_OUTPUT', `the verifier failed: ${shown(cause)}`, { cause })
  }
}

/** The repair made at the path of the failure now being judged, and what to try if it did not help. */
interface LastRepair {
  /** The tree before the repair. */
  tree: TreeDocument
  path: string
  attempt: number
  /** How many elements stood above the defective node when it was repaired. */
  depth: number
}

function defectDepth(doc: TreeDocument, path: string): number | null {
  return findDefect(doc, path)?.hops.length ?? null
}

/**
 * Whether the repair just made did not help. The same path can mean no progress, or progress
 * below an ancestor that the parser keeps naming (a split that lifts the defect one level), so a
 * repair counts as stalled only if the defect it was aimed at has not come closer to the top.
 */
function isStalled(last: LastRepair, tree: TreeDocument, path: string): boolean {
  if (last.path !== path) return false
  const depth = defectDepth(tree, path)
  return depth === null || depth >= last.depth
}

/**
 * Verifies the skeleton and, while the parser read a difference that falls in one of the three
 * classes, repairs the intended tree one node at a time, writes it again and verifies again. It
 * releases only on an exact match (`ok: true`). A repair that leaves the same difference at the
 * same path is undone and the class's next recipe is tried on the tree from before it. Every
 * other failure, and the step cap, end the loop with the verifier's last failure.
 */
export async function settleNesting(
  first: { html: string; tree: TreeDocument },
  verify: Verifier,
  options: SettleOptions,
): Promise<Settled> {
  const maxSteps = checkedMaxSteps(options.maxSteps)
  const steps: RepairStep[] = []
  let { html, tree } = first
  // Unlike `steps.length`, this counts the repairs that were undone.
  let repairsMade = 0
  let last: LastRepair | undefined
  for (;;) {
    const verdict = await verdictOn(html, tree, verify, options)
    if (verdict.ok) return { ok: true, html, tree, steps }
    if (verdict.reason !== 'mismatch' || repairsMade >= maxSteps) {
      return { ok: false, failure: verdict, steps }
    }
    const undone = last && isStalled(last, tree, verdict.path) ? last : undefined
    const base = undone ? undone.tree : tree
    const attempt = undone ? undone.attempt + 1 : 0
    if (undone) steps.pop()
    const repaired = repairOnce(base, verdict.path, attempt)
    if (!repaired) return { ok: false, failure: verdict, steps }
    steps.push(repaired.step)
    repairsMade += 1
    last = { tree: base, path: verdict.path, attempt, depth: defectDepth(base, verdict.path) ?? 0 }
    tree = repaired.doc
    html = writeSkeleton(tree)
  }
}

const MAX_FRAME_PATH_SHOWN = 120

function frameLabel(frame: string): string {
  return frame === '' ? 'top document' : `frame ${frame.slice(0, MAX_FRAME_PATH_SHOWN)}`
}

const STYLE_WARNING = 'style rules may no longer match'

/**
 * One `nesting-repaired` loss per frame that was repaired, in the order the frames first appear.
 * A loss log merges equal names into counts and shortens long ones, which keeps a long list of
 * repairs to one line.
 */
export function repairLosses(steps: readonly RepairStep[], repaired?: TreeDocument): Loss[] {
  const logs = new Map<string, ReturnType<typeof createLossLog>>()
  const droppedLinks = new Map<string, number>()
  for (const step of steps) {
    const frame = frameOf(step.path)
    const log = logs.get(frame) ?? createLossLog()
    log.note('nesting-repaired', describe(step))
    logs.set(frame, log)
    if (step.droppedHref) droppedLinks.set(frame, (droppedLinks.get(frame) ?? 0) + 1)
  }
  return [...logs].flatMap(([frame, log]) => {
    const warning =
      repaired && holdsStyle(documentOfFrame(repaired, frame)) ? `; ${STYLE_WARNING}` : ''
    const repair = {
      code: 'nesting-repaired',
      detail: `${frameLabel(frame)}: ${log.losses()[0]?.detail}${warning}`,
    }
    const links = droppedLinks.get(frame)
    // A link without its address is content lost, unlike the repair itself.
    if (links === undefined) return [repair]
    return [repair, { code: 'reference-dropped', detail: `${frameLabel(frame)}: href (${links})` }]
  })
}

/** The document of the frame whose iframe stands at `framePath`, or `undefined` when the path fits no iframe. */
function documentOfFrame(doc: TreeDocument, framePath: string): TreeDocument | undefined {
  if (framePath === '') return doc
  const hops = locate(doc, framePath)
  const last = hops?.at(-1)
  const node = last && nodesOf(last)[last.index]
  return isElement(node) ? node.srcdoc : undefined
}

/** Whether the document holds a `style` element outside its nested frames. */
function holdsStyle(doc: TreeDocument | undefined): boolean {
  const pending: TreeElement[] = doc ? [doc.root] : []
  for (let element = pending.pop(); element; element = pending.pop()) {
    if (element.namespace === 'html' && element.name === 'style') return true
    for (const child of [...element.children, ...(element.content ?? [])]) {
      if (isElement(child)) pending.push(child)
    }
  }
  return false
}

/** The path of the iframe whose document the step is in; empty for the top document. */
function frameOf(path: string): string {
  const at = path.lastIndexOf('/srcdoc/')
  return at === -1 ? '' : path.slice(0, at)
}

function describe({ kind, names }: RepairStep): string {
  if (kind === 'split') return `split ${names[0]}`
  if (kind === 'wrap') return `wrapped ${names[0]} in ${names[1]}`
  return `retagged ${names[0]} to ${names[1]}`
}
