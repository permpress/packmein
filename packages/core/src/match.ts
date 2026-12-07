import { cssViolation } from './css-check.ts'
import {
  ADDRESS_ATTRIBUTES,
  isKeptLinkAddress,
  MAX_ELEMENT_DEPTH,
  POLICY,
  RESOURCE_SLOTS,
} from './rules.ts'
import type { TreeDocument, TreeElement, TreeNode, VerifyResult } from './tree.ts'

type Failure = Extract<VerifyResult, { ok: false }>

/** Element names that run code, load or embed something, or whose parse depends on whether scripting is on. `style` is not here: its text is judged by `cssViolation`. */
const BANNED_ELEMENTS: ReadonlySet<string> = new Set([
  'script',
  'noscript',
  'link',
  'base',
  'object',
  'embed',
  'applet',
  'frame',
  'frameset',
  'portal',
  'fencedframe',
  // They can change a loading attribute after the scan has passed it.
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
])

/** The only `http-equiv` meta elements the scaffold writes, with the one `content` each may hold. */
const ALLOWED_HTTP_EQUIV: ReadonlyMap<string, string> = new Map([
  ['content-security-policy', POLICY],
  ['x-dns-prefetch-control', 'off'],
])

/** Attributes that hold a list of addresses, so no first entry makes the rest safe. */
const LIST_ATTRIBUTES: ReadonlySet<string> = new Set([
  'srcset',
  'imagesrcset',
  'ping',
  'attributionsrc',
])

/** A fragment link, or one into a frame's own document: a single token without a space or a comma. */
const FRAGMENT_ADDRESS = /^(#|about:srcdoc#)[^\s,]*$/

/** Attributes that name something to load. `srcdoc` holds a document, which the tree match covers. */
const LOADING_ATTRIBUTES: ReadonlySet<string> = new Set(
  [...ADDRESS_ATTRIBUTES, 'attributionsrc'].filter((name) => name !== 'srcdoc'),
)

/** A resource address as the serializer writes it. Anchored at both ends; `$` matches only at the end without the `m` flag. */
const DATA_ADDRESS = /^data:([a-z0-9]+\/[a-z0-9.+-]+);base64,[A-Za-z0-9+/]+={0,2}$/

/** Element nesting across frames is at most `MAX_ELEMENT_DEPTH`; the factor of 2 leaves room for the scaffold and template levels, and stops the scan well before the call stack ends. */
const MAX_SCAN_DEPTH = 2 * MAX_ELEMENT_DEPTH
const SHOWN_VALUE_LENGTH = 60

function fail(reason: Failure['reason'], path: string, detail: string): Failure {
  return { ok: false, reason, path, detail }
}

function shown(value: unknown): string {
  const text = String(value)
  return JSON.stringify(
    text.length > SHOWN_VALUE_LENGTH ? `${text.slice(0, SHOWN_VALUE_LENGTH)}...` : text,
  )
}

function join(prefix: string, step: string): string {
  return prefix === '' ? step : `${prefix}/${step}`
}

function isComment(node: TreeNode): node is { comment: string } {
  return typeof node === 'object' && node !== null && 'comment' in node
}

/** The step of the path grammar for the node at `index` among its parent's children. */
function stepOf(node: TreeNode, index: number): string {
  if (typeof node === 'string') return `#text[${index}]`
  if (isComment(node)) return `#comment[${index}]`
  return `${node.name}[${index}]`
}

// The scan of the parsed tree. It runs before the comparison, so that a hole in the intended
// tree, such as a handler the serializer wrote, still stops a release.

function attributeOf(element: TreeElement, name: string): string | undefined {
  return element.attributes.find(([attributeName]) => attributeName === name)?.[1]
}

function isAllowedAddress(element: TreeElement, attribute: string, value: string): boolean {
  if (LIST_ATTRIBUTES.has(attribute)) return false
  // A fragment in `src` or `poster` loads the document itself; only `usemap` names a place in it.
  if (attribute === 'usemap' && FRAGMENT_ADDRESS.test(value)) return true
  const allowedTypes = RESOURCE_SLOTS.get(`${element.name} ${attribute}`)
  const mediaType = DATA_ADDRESS.exec(value)?.[1]
  return allowedTypes !== undefined && mediaType !== undefined && allowedTypes.has(mediaType)
}

/** `href` on an `a` or `area` may be a kept link; anywhere else only a fragment is inert. */
function isAllowedLink(element: TreeElement, value: string): boolean {
  // A fragment names a place in the document itself, on any element.
  if (FRAGMENT_ADDRESS.test(value)) return true
  const isLinkElement =
    element.namespace === 'html' && (element.name === 'a' || element.name === 'area')
  return isLinkElement && isKeptLinkAddress(value)
}

/** Says why an attribute may not appear on `element`, or returns `undefined`. */
function attributeProblem(element: TreeElement, name: string, value: string): string | undefined {
  const lowerName = name.toLowerCase()
  // `xlink:href` is judged as `href`.
  const localName = lowerName.slice(lowerName.lastIndexOf(':') + 1)
  if (lowerName.startsWith('on')) return `event handler ${name}`
  if (lowerName.startsWith('shadowroot')) {
    // Exact case on purpose: a parser lowercases the names of HTML attributes, so any other case is foreign.
    const isOpenRoot =
      element.namespace === 'html' &&
      element.name === 'template' &&
      name === 'shadowrootmode' &&
      value === 'open'
    return isOpenRoot ? undefined : `${name}=${shown(value)}`
  }
  if (lowerName === 'style') return cssProblem('style attribute', value)
  if (LOADING_ATTRIBUTES.has(localName) && !isAllowedAddress(element, lowerName, value)) {
    return `${name} loads ${shown(value)}`
  }
  if (localName === 'href' && !isAllowedLink(element, value)) return `href goes to ${shown(value)}`
  return undefined
}

const cssMessage = (place: string, reason: string) => `css-violation in ${place}: ${reason}`

/** Says why `text` may not stand in `place`, or returns `undefined`. */
function cssProblem(place: string, text: string): string | undefined {
  const reason = cssViolation(text)
  return reason === undefined ? undefined : cssMessage(place, reason)
}

/** A `style` element may hold text only, and only text that passes the CSS check. */
function styleElementProblem(element: TreeElement): string | undefined {
  const texts: string[] = []
  for (const child of element.children) {
    if (typeof child !== 'string') return cssMessage('style element', 'a node that is not text')
    texts.push(child)
  }
  return cssProblem('style element', texts.join(''))
}

/** Inside these, Chrome's parser may keep what an older parser reads as a `style` or another raw-text element. */
const SELECT_LIKE_ELEMENTS: ReadonlySet<string> = new Set(['select', 'optgroup', 'option'])
const RAW_TEXT_ELEMENTS: ReadonlySet<string> = new Set([
  'style',
  'xmp',
  'noembed',
  'noframes',
  'iframe',
  'textarea',
  'title',
  'plaintext',
])

function selectHoldsRawTextElement(element: TreeElement): boolean {
  return (
    SELECT_LIKE_ELEMENTS.has(element.name) &&
    element.children.some(
      (child) =>
        typeof child === 'object' && !isComment(child) && RAW_TEXT_ELEMENTS.has(child.name),
    )
  )
}

function elementProblem(element: TreeElement): string | undefined {
  // The serializer writes no foreign content, and a foreign element can load through `href` or a CSS `url()`.
  if (element.namespace !== 'html') return `a ${element.namespace} element`
  const name = element.name.toLowerCase()
  if (BANNED_ELEMENTS.has(name)) return `<${name}> is not allowed`
  if (name === 'style') return styleElementProblem(element)
  if (selectHoldsRawTextElement(element)) return `a raw-text element inside <${name}>`
  if (name === 'meta') {
    const httpEquiv = attributeOf(element, 'http-equiv')
    const scaffoldContent = httpEquiv === undefined ? undefined : ALLOWED_HTTP_EQUIV.get(httpEquiv)
    if (
      httpEquiv !== undefined &&
      (scaffoldContent === undefined || scaffoldContent !== attributeOf(element, 'content'))
    ) {
      return `meta http-equiv=${shown(httpEquiv)} with another content than the scaffold's`
    }
  }
  if (name === 'iframe' && attributeOf(element, 'sandbox') !== '') {
    return 'iframe without sandbox=""'
  }
  return undefined
}

function hasClosedShadowRoot(element: TreeElement): boolean {
  if (element.namespace !== 'html' || element.name !== 'template') return false
  const mode = attributeOf(element, 'shadowrootmode')
  return mode !== undefined && mode.toLowerCase() !== 'open'
}

/** What a pass over the tree looks for in one element. */
type Check = (element: TreeElement) => Pick<Failure, 'reason' | 'detail'> | undefined

const closedRootCheck: Check = (element) =>
  hasClosedShadowRoot(element)
    ? { reason: 'closed-shadow-root', detail: 'a closed shadow root' }
    : undefined

const violationCheck: Check = (element) => {
  const detail =
    elementProblem(element) ??
    element.attributes
      .map(([name, value]) => attributeProblem(element, name, value))
      .find((problem) => problem !== undefined)
  return detail === undefined ? undefined : { reason: 'violation', detail }
}

function scanElement(
  element: TreeElement,
  path: string,
  depth: number,
  check: Check,
): Failure | undefined {
  if (depth > MAX_SCAN_DEPTH) return fail('mismatch', path, `nesting deeper than ${MAX_SCAN_DEPTH}`)
  const found = check(element)
  if (found) return fail(found.reason, path, found.detail)
  return (
    scanNodes(element.children, path, depth, check) ??
    scanNodes(element.content ?? [], join(path, 'content'), depth, check) ??
    scanFrame(element, path, depth, check)
  )
}

function scanFrame(
  element: TreeElement,
  path: string,
  depth: number,
  check: Check,
): Failure | undefined {
  const frame = element.srcdoc
  if (!frame) return undefined
  const framePath = join(path, 'srcdoc')
  return scanElement(frame.root, join(framePath, stepOf(frame.root, 0)), depth + 1, check)
}

function scanNodes(
  nodes: readonly TreeNode[],
  parentPath: string,
  depth: number,
  check: Check,
): Failure | undefined {
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index]
    if (node === undefined || typeof node === 'string' || isComment(node)) continue
    const found = scanElement(node, join(parentPath, stepOf(node, index)), depth + 1, check)
    if (found) return found
  }
  return undefined
}

// The comparison of the intended tree with the parsed one, in document order.

function sameAttributes(intended: TreeElement, parsed: TreeElement): boolean {
  if (
    !Array.isArray(parsed.attributes) ||
    parsed.attributes.length !== intended.attributes.length
  ) {
    return false
  }
  return intended.attributes.every(
    ([name, value], index) =>
      Array.isArray(parsed.attributes[index]) &&
      parsed.attributes[index]?.[0] === name &&
      parsed.attributes[index]?.[1] === value,
  )
}

function compareNode(intended: TreeNode, parsed: TreeNode, path: string): Failure | undefined {
  if (typeof intended === 'string') {
    return parsed === intended
      ? undefined
      : fail(
          'mismatch',
          path,
          `text ${shown(intended)} was read as ${shown(typeof parsed === 'string' ? parsed : 'another kind of node')}`,
        )
  }
  if (isComment(intended)) {
    const same = isComment(parsed) && parsed.comment === intended.comment
    return same ? undefined : fail('mismatch', path, 'a comment differs')
  }
  const isElement = typeof parsed === 'object' && parsed !== null && !isComment(parsed)
  if (!isElement)
    return fail('mismatch', path, `<${intended.name}> was read as another kind of node`)
  return compareElement(intended, parsed, path)
}

function compareNodes(
  intended: readonly TreeNode[],
  parsed: readonly TreeNode[],
  parentPath: string,
): Failure | undefined {
  if (!Array.isArray(parsed))
    return fail('mismatch', parentPath, 'the parsed children are not a list')
  for (let index = 0; index < Math.max(intended.length, parsed.length); index += 1) {
    const intendedNode = intended[index]
    const parsedNode = parsed[index]
    if (intendedNode === undefined) {
      return fail(
        'mismatch',
        join(parentPath, `#missing[${index}]`),
        'the parser read a node that was not intended',
      )
    }
    const path = join(parentPath, stepOf(intendedNode, index))
    if (parsedNode === undefined) return fail('mismatch', path, 'the parser read no node here')
    const found = compareNode(intendedNode, parsedNode, path)
    if (found) return found
  }
  return undefined
}

function compareElement(
  intended: TreeElement,
  parsed: TreeElement,
  path: string,
): Failure | undefined {
  if (parsed.namespace !== intended.namespace || parsed.name !== intended.name) {
    return fail(
      'mismatch',
      path,
      `read as <${parsed.name}> in ${parsed.namespace}, not <${intended.name}> in ${intended.namespace}`,
    )
  }
  if (!sameAttributes(intended, parsed)) return fail('mismatch', path, 'the attributes differ')
  const isCutFrame =
    parsed.name === 'iframe' &&
    parsed.srcdoc === undefined &&
    attributeOf(parsed, 'srcdoc') !== undefined
  if (isCutFrame) return fail('depth', path, 'a frame is nested deeper than the parse went')
  return (
    compareNodes(intended.children, parsed.children, path) ??
    compareContent(intended, parsed, path) ??
    compareFrame(intended, parsed, path)
  )
}

function compareContent(
  intended: TreeElement,
  parsed: TreeElement,
  path: string,
): Failure | undefined {
  if ((intended.content === undefined) !== (parsed.content === undefined)) {
    return fail('mismatch', path, 'template content is present on one side only')
  }
  if (!intended.content || !parsed.content) return undefined
  return compareNodes(intended.content, parsed.content, join(path, 'content'))
}

function compareFrame(
  intended: TreeElement,
  parsed: TreeElement,
  path: string,
): Failure | undefined {
  if ((intended.srcdoc === undefined) !== (parsed.srcdoc === undefined)) {
    return fail('mismatch', path, 'srcdoc is present on one side only')
  }
  if (!intended.srcdoc || !parsed.srcdoc) return undefined
  return compareDocuments(intended.srcdoc, parsed.srcdoc, join(path, 'srcdoc'))
}

function compareDocuments(
  intended: TreeDocument,
  parsed: TreeDocument,
  prefix: string,
): Failure | undefined {
  const documentPath = join(prefix, '#document')
  // Only a plain `<!doctype html>` in standards mode may pass, whatever the intended tree says.
  const isPlainStandardsDocument =
    parsed.doctypeName === 'html' && parsed.compatMode === 'standards'
  if (
    !isPlainStandardsDocument ||
    intended.doctypeName !== parsed.doctypeName ||
    intended.compatMode !== parsed.compatMode
  ) {
    return fail(
      'mismatch',
      documentPath,
      `doctype ${shown(parsed.doctypeName)} in ${shown(parsed.compatMode)} mode`,
    )
  }
  if (!Array.isArray(parsed.extra) || parsed.extra.length > 0 || intended.extra.length > 0) {
    return fail('mismatch', documentPath, 'a node beside the root element')
  }
  return compareElement(intended.root, parsed.root, join(prefix, stepOf(intended.root, 0)))
}

/**
 * Judges what a parser read (`parsed`) against what the serializer meant (`intended`). It
 * releases only a parsed tree that holds no violation and equals the intended one, `srcdoc`
 * frames included. A `path` names the first difference: steps joined by `/`, each `name[i]`,
 * `#text[i]` or `#comment[i]` with `i` counted among all children of the parent, from `html[0]`;
 * `content` and `srcdoc` steps enter a template or a frame; `#document` is a document field; and
 * `#missing[i]` is a node the parser read where nothing was intended. The parsed tree is untrusted
 * data, so the comparison checks the shape of each field it reads; it throws on a tree of the wrong
 * shape, which a caller treats as a refusal.
 */
export function matchTrees(intended: TreeDocument, parsed: TreeDocument): VerifyResult {
  const rootPath = stepOf(parsed.root, 0)
  return (
    // Three passes: closed roots first, so that a closed root is named even when an earlier
    // element holds another violation; then violations; then the comparison.
    scanElement(parsed.root, rootPath, 0, closedRootCheck) ??
    scanElement(parsed.root, rootPath, 0, violationCheck) ??
    compareDocuments(intended, parsed, '') ?? { ok: true }
  )
}
