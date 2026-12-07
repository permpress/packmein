import { cleanReference, type TokenNames } from './address.ts'
import { NEUTRAL_URL, rewriteSegments } from './css.ts'
import { cssViolation } from './css-check.ts'
import { CssTooLongError } from './css-output.ts'
import { PackmeinError } from './errors.ts'
import { copyItem } from './items.ts'
import { MAX_FRAME_DEPTH, MAX_SKELETON_LENGTH, RECORD_LIMITS } from './limits.ts'
import { createLossLog, type LossCode, type LossLog } from './losses.ts'
import type {
  Attribute,
  AttributeValue,
  CssResourceSegment,
  CssSegment,
  ElementOp,
  FrameId,
  FrameRecord,
  NodeOp,
  ResourceHandle,
  ResourceRecord,
  StateRecord,
  StylesheetRecord,
} from './records.ts'
import type { Loss } from './report.ts'
import {
  ADDRESS_ATTRIBUTES,
  ATTRIBUTE_NAME,
  CSS_RESOURCE_SLOTS,
  canHostShadowRoot,
  ELEMENT_NAME,
  EMBEDDING_ELEMENTS,
  FOREIGN_LOOKALIKE_ELEMENTS,
  HEAD_HAZARD_ELEMENTS,
  IFRAME_ATTRIBUTES,
  IFRAME_POLICY_ATTRIBUTES,
  isKeptLinkAddress,
  isPolicyAttribute,
  isPresentationAttribute,
  LINK_ELEMENTS,
  MAX_DIR_LENGTH,
  MAX_ELEMENT_DEPTH,
  MAX_LANG_LENGTH,
  POLICY,
  RENAMED_TO_PRE,
  RESOURCE_SLOTS,
  SCRIPTING_ELEMENTS,
  TEXT_ONLY_ELEMENTS,
} from './rules.ts'
import {
  cleanCss,
  DOCUMENT_SCOPE,
  FrameSheets,
  HANDLE_WRITTEN_LENGTH,
  isKeptMedia,
} from './sheets.ts'
import {
  buildSource,
  invalidInput,
  isElement,
  isRecordObject,
  NestingTooDeepError,
  type SourceChild,
  type SourceElement,
  type SourceShadow,
} from './source.ts'
import { cleanText, escapedAttributeLength } from './text.ts'
import {
  doctypeTag,
  endTag,
  startTag,
  type TreeDocument,
  type TreeElement,
  type TreeNode,
  writeTree,
  writtenText,
} from './tree.ts'

export interface ResourceUse {
  handle: ResourceHandle
  /** The unique text that stands where the base64 of the resource goes. */
  token: string
  mediaType: string
}

export interface SerializedFrame {
  html: string
  /** What a correct parser must read from `html`. */
  tree: TreeDocument
  losses: Loss[]
  uses: ResourceUse[]
}

export interface SerializeContext {
  resources: ReadonlyMap<ResourceHandle, ResourceRecord>
  /** From `chooseTokenPrefix`, over every string of the capture. */
  tokenPrefix: string
  /** The counter part of the next token, from one `createTokenCounter` for the whole capture. */
  nextToken: () => string
  /** The records of every captured frame, by id, including the top frame. */
  frames: ReadonlyMap<FrameId, FrameInput>
  /**
   * The deepest depth at which a captured child frame is written; the top document is depth 0.
   * Required: an integer from 0 to `MAX_FRAME_DEPTH`. The caller passes `DEFAULT_FRAME_DEPTH`
   * when the options set none.
   */
  frameDepth: number
  /** The most UTF-16 code units all frames of one call may write, nested copies included; `DEFAULT_SKELETON_LENGTH` if absent. */
  maxSkeletonLength?: number
  /** The names of parameters to remove from kept links; `BUILT_IN_TOKEN_NAMES` if absent. */
  tokenNames?: TokenNames
  /**
   * Where losses are noted; a new log if absent. A caller that notes losses of its own in the
   * same log gets one entry per code, and reads them with `log.losses()`.
   */
  log?: LossLog
}

/** What a frame is written from. `ignored` holds its state records, which are counted and not written. */
export interface FrameInput {
  frame: FrameRecord
  ops: readonly NodeOp[]
  /** In stream order, which is the cascade order. */
  stylesheets?: readonly StylesheetRecord[]
  ignored?: readonly StateRecord[]
}

const DEFAULT_SKELETON_LENGTH = MAX_SKELETON_LENGTH
const NONCE_BYTES = 16
const NONCE_HEX_LENGTH = NONCE_BYTES * 2
const NONCE_PATTERN = new RegExp(`^[0-9a-f]{${NONCE_HEX_LENGTH}}$`)
const NONCE_ATTEMPTS = 4
const COUNTER_WIDTH = 8
const TOKEN_COUNTER = new RegExp(`^[a-z0-9]{${COUNTER_WIDTH}}$`)
const COUNTER_BASE = 36
const COUNTER_LIMIT = COUNTER_BASE ** COUNTER_WIDTH
/** Lowercase letters and digits are base64 characters that no escaping or case folding changes. */
const TOKEN_PREFIX = /^[a-z0-9]+$/
const WHITESPACE_ONLY = /^[\t\n\f\r ]*$/

/** Core names no `crypto` type, so the one global it needs is described here. */
interface SecureRandom {
  getRandomValues: (bytes: Uint8Array) => Uint8Array
}

function secureRandomHex(byteCount: number): string {
  const secureRandom = (globalThis as { crypto?: SecureRandom }).crypto
  if (!secureRandom) {
    throw new PackmeinError(
      'UNSAFE_OUTPUT',
      'no secure random source to draw the token prefix from',
    )
  }
  const bytes = secureRandom.getRandomValues(new Uint8Array(byteCount))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Draws `pm` and 32 random hex characters, again if any string holds them. `randomHex` is a
 * parameter so that tests can supply a fixed source. A page cannot guess a
 * nonce, so it cannot forge a token by splitting the prefix around an element that is dropped.
 */
export function chooseTokenPrefix(
  strings: Iterable<string>,
  randomHex: (bytes: number) => string = secureRandomHex,
): string {
  const pageStrings = [...strings]
  for (let attempt = 0; attempt < NONCE_ATTEMPTS; attempt += 1) {
    const nonce = randomHex(NONCE_BYTES)
    if (!NONCE_PATTERN.test(nonce)) {
      throw new PackmeinError('UNSAFE_OUTPUT', 'the random source did not give 32 hex characters')
    }
    const prefix = `pm${nonce}`
    if (!pageStrings.some((text) => text.includes(prefix))) return prefix
  }
  throw new PackmeinError('UNSAFE_OUTPUT', 'the random source keeps repeating a prefix')
}

/** Counts from 0 in base 36, padded to 8 characters, so no token is the start of another. */
export function createTokenCounter(): () => string {
  let count = 0
  return () => {
    if (count >= COUNTER_LIMIT) {
      throw new PackmeinError('INVALID_INPUT', 'too many tokens in one capture')
    }
    const counter = count.toString(COUNTER_BASE).padStart(COUNTER_WIDTH, '0')
    count += 1
    return counter
  }
}

/** What every document of one `serializeFrame` call shares: nested frames write into the same log, uses and counters. */
interface Shared {
  /**
   * The most code units all documents together may write. A frame is written inside its parent
   * as well, and the tree keeps both copies, so each copy counts.
   */
  maxLength: number
  /** What the documents have used so far; one object, so every document updates the same count. */
  used: { codeUnits: number; nodes: number }
  /** The counters of the tokens taken so far, to refuse a repeat. */
  counters: Set<string>
  /** Frames already written or being written; a frame is written once, which also ends cycles. */
  framesInUse: Set<FrameId>
  log: LossLog
  uses: ResourceUse[]
  context: SerializeContext
}

/** The document being written. The text itself comes from `writeTree`; the writer only counts it. */
interface Writer extends Shared {
  /** 0 for the top document, 1 for a frame inside it, and so on. */
  depth: number
  /** The stylesheet records of this document, which no other document writes. */
  sheets: FrameSheets
}

function tooLong(writer: Writer): PackmeinError {
  return new PackmeinError(
    'INVALID_INPUT',
    `the frames write more than ${writer.maxLength} code units`,
  )
}

/** Counts `text` against the limit as it is added to the tree, so that a call too long for the limit stops early. */
function charge(writer: Writer, text: string): void {
  writer.used.codeUnits += text.length
  if (writer.used.codeUnits > writer.maxLength) throw tooLong(writer)
}

/** The nodes a parser reads as the children of `element`: the content of a `template`, else its children. */
function nodesOf(element: TreeElement): TreeNode[] {
  return element.content ?? element.children
}

/** Writes a start tag and returns the element the parser must read from it. */
function openElement(writer: Writer, name: string, attributes: [string, string][]): TreeElement {
  charge(writer, startTag(name, attributes))
  return { namespace: 'html', name, attributes, children: [] }
}

function appendElement(
  writer: Writer,
  parent: TreeElement,
  name: string,
  attributes: [string, string][],
): TreeElement {
  const element = openElement(writer, name, attributes)
  nodesOf(parent).push(element)
  return element
}

function closeElement(writer: Writer, element: TreeElement): void {
  charge(writer, endTag(element.name))
}

function appendText(writer: Writer, parent: TreeElement, text: string): void {
  if (text === '') return
  const siblings = nodesOf(parent)
  charge(writer, writtenText(parent.name, text, siblings.length === 0))

  // A parser reads adjacent text as one node, so the tree holds one string.
  const last = siblings.at(-1)
  if (typeof last === 'string') {
    siblings.splice(-1, 1, last + text)
  } else {
    siblings.push(text)
  }
}

/**
 * The data address for a resource, or `undefined` after noting why the attribute goes. A kept
 * resource takes the next token and is recorded in `writer.uses`.
 */
function claimResourceAddress(
  writer: Writer,
  elementName: string,
  attributeName: string,
  handle: ResourceHandle,
): string | undefined {
  const allowedTypes = RESOURCE_SLOTS.get(`${elementName} ${attributeName}`)
  if (!allowedTypes) {
    writer.log.note('reference-dropped', attributeName)
    return undefined
  }
  return claimDataAddress(writer, allowedTypes, handle)
}

/** The address of a slot that takes `allowedTypes`, after noting why a resource that does not fit is left out. */
function claimDataAddress(
  writer: Writer,
  allowedTypes: ReadonlySet<string>,
  handle: ResourceHandle,
): string | undefined {
  const record = writer.context.resources.get(handle)
  if (record?.status !== 'loaded') {
    writer.log.note(
      'resource-unreadable',
      cleanReference(handle, writer.context.tokenNames).address,
    )
    return undefined
  }
  const declaredType = typeof record.mediaType === 'string' ? record.mediaType : undefined
  const mediaType = (declaredType ?? '').toLowerCase()
  if (!allowedTypes.has(mediaType)) {
    writer.log.note('media-type-refused', declaredType ?? 'unknown')
    return undefined
  }
  const counter = writer.context.nextToken()
  if (!TOKEN_COUNTER.test(counter)) {
    throw new PackmeinError(
      'INVALID_INPUT',
      `a token counter must be ${COUNTER_WIDTH} characters of 0-9 and a-z`,
    )
  }
  if (writer.counters.has(counter)) {
    throw new PackmeinError('INVALID_INPUT', `the token counter repeated ${counter}`)
  }
  writer.counters.add(counter)
  const token = writer.context.tokenPrefix + counter
  writer.uses.push({ handle, token, mediaType })
  return `data:${mediaType};base64,${token}`
}

/**
 * Characters of a value that the offline scan reads without quotes, comments, escapes or at-rules.
 * A form feed is absent because `cleanText` has replaced it before this test runs.
 */
const PLAIN_CSS = /^[-\w#%.,+()\t\n\r ]*$/
/** A function that loads an address, as the offline scan knows them. */
const LOADING_FUNCTION = /(?:url|src|image|image-set|cross-fade)\s*\(/i

/**
 * True when the offline scan could flag the value as CSS: it holds a loading function such as
 * `url(`, or a character that needs the scan's full reading (a quote, a backslash, `@`, `/`).
 * Such a value is dropped whole (D45; the widening past `url(` is recorded in B9h).
 */
const needsCssReading = (value: string): boolean =>
  !PLAIN_CSS.test(value) || LOADING_FUNCTION.test(value)

/**
 * The text of a `style` attribute, or `undefined` when there is none to write. A string or a
 * `{ css }` value goes through the rewriter with no base address, so a reference it holds becomes
 * the neutral value unless it is a handle, which takes a token. A lone handle stands for no CSS.
 * The escaping of quotes and `&` is the attribute writer's, after this text is final.
 */
function styleAttributeValue(writer: Writer, value: AttributeValue): string | undefined {
  if (typeof value === 'object' && 'resource' in value) {
    writer.log.note('style-dropped', 'style attribute')
    return undefined
  }
  const segments = typeof value === 'string' ? [value] : value.css
  let text: string
  try {
    text = rewrittenCss(writer, segments, ATTRIBUTE_SITE)
  } catch (error) {
    // Escapes can grow a value past the limit inside the rewriter: that costs the attribute only.
    if (!(error instanceof CssTooLongError)) throw error
    writer.log.note('style-dropped', ATTRIBUTE_SITE.tooLong)
    return undefined
  }
  if (text === '') return undefined
  // `cssViolation` is the verifier's own reader and may refuse text that the rewriter leaves, such
  // as a loader after a `}`: one attribute is then lost, and not the whole file.
  if (cssViolation(text) !== undefined) {
    writer.log.note('style-dropped', 'style attribute refused by the CSS check')
    return undefined
  }
  return text
}

/**
 * The value to write, or `undefined` after noting why the attribute goes. It can take a token
 * (through `claimResourceAddress`), so call it once per attribute, and only for one to keep.
 */
function keptAttributeValue(
  writer: Writer,
  elementName: string,
  attribute: Attribute,
): string | undefined {
  const { name, value } = attribute
  if (attribute.namespace !== undefined) {
    writer.log.note('attribute-dropped', name)
    return undefined
  }
  // A policy name wins over a malformed one: `onload ` is a handler, however it is spelled.
  if (isPolicyAttribute(name)) {
    writer.log.note('attribute-dropped-by-policy', name)
    return undefined
  }
  if (!ATTRIBUTE_NAME.test(name)) {
    writer.log.note('attribute-dropped', name)
    return undefined
  }
  if (name === 'style') return styleAttributeValue(writer, value)
  if (typeof value !== 'string') {
    // The copy of an operation refuses CSS on any other name, so this guards the type alone.
    if ('css' in value) throw new PackmeinError('INVALID_INPUT', `attribute "${name}" holds CSS`)
    // A handle holds no text to scan, so the name alone decides. Checked before the address is
    // claimed, so a dropped handle takes no token.
    if (isPresentationAttribute(name)) {
      writer.log.note('attribute-dropped-by-policy', name)
      return undefined
    }
    return claimResourceAddress(writer, elementName, name, value.resource)
  }

  const { text, hadControlCharacter } = cleanText(value)
  // Before any token claim below: a dropped attribute must not take one.
  if (isPresentationAttribute(name) && needsCssReading(text)) {
    writer.log.note('attribute-dropped-by-policy', name)
    return undefined
  }
  const isHref = name === 'href'
  const isKeptLink = isHref && LINK_ELEMENTS.has(elementName) && isKeptLinkAddress(text)
  if (ADDRESS_ATTRIBUTES.has(name) || (isHref && !isKeptLink)) {
    writer.log.note('reference-dropped', name)
    return undefined
  }
  if (hadControlCharacter) writer.log.note('control-character-replaced', name)
  return isKeptLink ? linkAddress(writer, cleanedLink(writer, text)) : text
}

/** A link without credentials and token parameters; each removal is noted by name only. */
function cleanedLink(writer: Writer, link: string): string {
  const cleaned = cleanReference(link, writer.context.tokenNames)
  for (const name of cleaned.removed) writer.log.note('address-cleaned', name)
  // A bare fragment link that lost its whole fragment still points at the page itself.
  return cleaned.address === '' ? '#' : cleaned.address
}

/**
 * A bare fragment link in a frame would load the parent file in some engines, so it names the
 * frame's own document.
 */
function linkAddress(writer: Writer, kept: string): string {
  const isFragment = kept.startsWith('#')
  return isFragment && writer.depth > 0 ? `about:srcdoc${kept}` : kept
}

function keptAttributes(
  writer: Writer,
  elementName: string,
  attributes: readonly Attribute[],
): [string, string][] {
  const kept: [string, string][] = []
  const keptNames = new Set<string>()
  // `sizes` only weighs the candidates of a `srcset`, and no file keeps a `srcset`.
  const dropsSizes = SRCSET_ELEMENTS.has(elementName)
  for (const attribute of attributes) {
    if (dropsSizes && attribute.name === 'sizes') continue
    // A parser keeps the first of two attributes with one name. Checked before the value is
    // judged, because judging a resource takes a token.
    if (keptNames.has(attribute.name)) {
      writer.log.note('attribute-dropped', attribute.name)
      continue
    }
    const value = keptAttributeValue(writer, elementName, attribute)
    if (value === undefined) continue
    keptNames.add(attribute.name)
    kept.push([attribute.name, value])
  }
  return kept
}

/** The elements whose `sizes` attribute belongs to a `srcset`, in a `picture` or not. */
const SRCSET_ELEMENTS: ReadonlySet<string> = new Set(['img', 'source'])

/** `lossCode: undefined` drops the element without a loss. `lossName` is what the loss lists. */
type ElementFate =
  | { action: 'write'; name: string }
  | { action: 'drop'; lossCode: LossCode | undefined; lossName: string }

function metaFate(op: ElementOp): ElementFate {
  const names = op.attributes.map((attribute) => attribute.name.toLowerCase())
  if (names.includes('http-equiv'))
    return { action: 'drop', lossCode: 'element-dropped-by-policy', lossName: 'meta' }
  // The scaffold declares the charset, so a page's own declaration needs no loss.
  if (names.includes('charset')) return { action: 'drop', lossCode: undefined, lossName: 'meta' }
  return { action: 'write', name: 'meta' }
}

function judgeElement(op: ElementOp): ElementFate {
  const { name } = op
  if (op.namespace !== 'html')
    return {
      action: 'drop',
      lossCode: 'foreign-content-dropped',
      lossName: `${op.namespace}:${name}`,
    }
  if (!ELEMENT_NAME.test(name))
    return { action: 'drop', lossCode: 'element-dropped', lossName: name }
  if (name === 'style')
    return { action: 'drop', lossCode: 'style-dropped', lossName: 'style element' }
  if (SCRIPTING_ELEMENTS.has(name) || HEAD_HAZARD_ELEMENTS.has(name)) {
    return { action: 'drop', lossCode: 'element-dropped-by-policy', lossName: name }
  }
  if (EMBEDDING_ELEMENTS.has(name) || FOREIGN_LOOKALIKE_ELEMENTS.has(name)) {
    return { action: 'drop', lossCode: 'element-dropped', lossName: name }
  }
  if (name === 'meta') return metaFate(op)
  return { action: 'write', name: RENAMED_TO_PRE.has(name) ? 'pre' : name }
}

/** Where a parser or the verifier would not keep a `style` element, so the sheet is left unwritten. */
const SHEETLESS_PARENTS: ReadonlySet<string> = new Set([
  'html',
  'select',
  'optgroup',
  'option',
  // In a column group a parser closes the group and moves the `style` out of it.
  'colgroup',
])

/**
 * A dropped `style` or `link` leaves its sheets at its own position, so the cascade order holds.
 * A `style` that is replaced by its sheets is no loss; one with no sheet is. A `link` is always
 * dropped by policy, so it keeps its loss even when its sheets are written.
 */
function writeSheetsOfDroppedElement(
  writer: Writer,
  source: SourceElement,
  fate: Extract<ElementFate, { action: 'drop' }>,
  parent: TreeElement,
): void {
  const { op } = source
  const ownsSheets = op.namespace === 'html' && (op.name === 'style' || op.name === 'link')
  const sheets =
    ownsSheets && !SHEETLESS_PARENTS.has(parent.name) ? writer.sheets.takeOwnedBy(op.id) : []
  const isReplacedBySheets = op.name === 'style' && sheets.length > 0
  if (fate.lossCode && !isReplacedBySheets) writer.log.note(fate.lossCode, fate.lossName)
  for (const sheet of sheets) writeSheet(writer, parent, sheet)
}

/**
 * What a sheet's `url()` becomes: a token in a data address, or the neutral value when the resource
 * cannot stand there. The rewriter writes the same neutral value for a reference it cannot supply.
 */
function sheetUrl(writer: Writer, { resource, context }: CssResourceSegment): string {
  const address = claimDataAddress(writer, CSS_RESOURCE_SLOTS[context], resource)
  return address === undefined ? NEUTRAL_URL : `url("${address}")`
}

/** What differs between rewriting a sheet and rewriting a `style` attribute. */
interface RewriteSite {
  /** Names the place in a `control-character-replaced` loss. */
  place: string
  /** Names a neutralized `url()` in a `reference-dropped` loss. */
  reference: string
  /** Names the value in a `style-dropped` loss for text that grew past the limit. */
  tooLong: string
  /** The text is declarations with no rule around it, as an attribute holds. */
  isDeclarationList: boolean
}

const SHEET_SITE: RewriteSite = {
  place: 'style element',
  reference: 'stylesheet url()',
  tooLong: 'sheet too long once rewritten',
  isDeclarationList: false,
}

const ATTRIBUTE_SITE: RewriteSite = {
  place: 'style attribute',
  reference: 'style attribute url()',
  tooLong: 'style attribute too long once rewritten',
  isDeclarationList: true,
}

/**
 * The text of a sheet or a `style` attribute after the rewriter has neutralized what the file may
 * not load, noting each loss, or `''` when it is too long once written. Text is cleaned before it
 * is read, so that the rewriter reads exactly what is written: a control character is a delimiter
 * in CSS, and the replacement that follows it is part of a name.
 */
function rewrittenCss(writer: Writer, segments: readonly CssSegment[], site: RewriteSite): string {
  let hadControlCharacter = false
  const cleaned = segments.map((segment) => {
    if (typeof segment !== 'string') return segment
    const clean = cleanCss(segment)
    hadControlCharacter ||= clean.hadControlCharacter
    return clean.text
  })
  if (hadControlCharacter) writer.log.note('control-character-replaced', site.place)
  const rewritten = rewriteSegments(cleaned, { isDeclarationList: site.isDeclarationList })
  for (const part of rewritten.neutralized) {
    if (part.what === 'reference') writer.log.note('reference-dropped', site.reference)
    else writer.log.note('style-dropped', part.name)
  }
  if (isTooLongOnceWritten(rewritten.segments)) {
    // Escapes and neutral values make text longer, so a value within the limit can pass it here.
    writer.log.note('style-dropped', site.tooLong)
    return ''
  }
  return rewritten.segments
    .map((segment) => (typeof segment === 'string' ? segment : sheetUrl(writer, segment)))
    .join('')
}

function sheetText(writer: Writer, sheet: StylesheetRecord): string {
  const text = rewrittenCss(writer, sheet.segments, SHEET_SITE)
  // An invariant, not a loss: the rewriter writes every `<` as an escape and a data address holds
  // none. Raw text ends at `</style`, so one that got here would end the sheet early.
  if (text.includes('<')) {
    throw new PackmeinError('UNSAFE_OUTPUT', 'the rewritten stylesheet holds a "<"')
  }
  return text
}

/** Whether a sheet would pass the verifier's limit once its handles are written, known before any of them takes a token. */
function isTooLongOnceWritten(segments: readonly CssSegment[]): boolean {
  let length = 0
  for (const segment of segments) {
    length += typeof segment === 'string' ? segment.length : HANDLE_WRITTEN_LENGTH
  }
  return length > RECORD_LIMITS.textLength
}

/** Writes one stylesheet record as a `style` element, or nothing when its text is empty or its `media` cannot be kept. */
function writeSheet(writer: Writer, parent: TreeElement, sheet: StylesheetRecord): void {
  const { media } = sheet
  if (media !== undefined && !isKeptMedia(media)) {
    writer.log.note('style-dropped', 'media')
    return
  }
  const text = sheetText(writer, sheet)
  if (text === '') return
  const style = appendElement(
    writer,
    parent,
    'style',
    media === undefined ? [] : [['media', media]],
  )
  appendText(writer, style, text)
  closeElement(writer, style)
}

function writeChild(writer: Writer, child: SourceChild, parent: TreeElement): void {
  if (!isElement(child)) {
    appendText(writer, parent, cleanAndNote(writer, child.text, TEXT_NODE_LOSS_NAME))
    return
  }
  if (TEXT_ONLY_ELEMENTS.has(parent.name)) {
    writer.log.note('invalid-nesting-dropped', child.op.name)
    return
  }
  const fate = judgeElement(child.op)
  if (fate.action === 'drop') {
    writeSheetsOfDroppedElement(writer, child, fate, parent)
    return
  }
  if (fate.name === 'iframe') {
    writeFrame(writer, child, parent)
    return
  }
  const attributes = keptAttributes(writer, fate.name, child.op.attributes)
  const element = appendElement(writer, parent, fate.name, attributes)
  writeContent(writer, child, element)
  closeElement(writer, element)
}

/** The shadow root of `source` first, as a parser reads it, then its light children. */
function writeContent(writer: Writer, source: SourceElement, element: TreeElement): void {
  if (source.shadow) writeShadowRoot(writer, source.shadow, element)
  const isPicture = source.op.namespace === 'html' && source.op.name === 'picture'
  const hasChosenImage = isPicture && source.children.some(isImageWithSrc)
  for (const child of source.children) {
    if (isPicture && isHtmlSource(child)) {
      noteLostPictureSource(writer, child, hasChosenImage)
      continue
    }
    writeChild(writer, child, element)
  }
}

const isHtmlSource = (child: SourceChild): child is SourceElement =>
  isElement(child) && child.op.namespace === 'html' && child.op.name === 'source'

const isImageWithSrc = (child: SourceChild): boolean =>
  isElement(child) &&
  child.op.namespace === 'html' &&
  child.op.name === 'img' &&
  child.op.attributes.some(({ name }) => name === 'src')

/**
 * A `source` of a `picture` is left out. The walk wrote the image the browser chose as the `src` of
 * the `img` and kept no `srcset` on the source, so nothing is lost. A source that still holds a
 * candidate list, children or a shadow root, or a picture with no image to show, loses its candidates.
 */
function noteLostPictureSource(
  writer: Writer,
  source: SourceElement,
  hasChosenImage: boolean,
): void {
  const hasContentToLose =
    source.children.length > 0 ||
    source.shadow !== undefined ||
    source.op.attributes.some(({ name }) => name === 'srcset')
  if (hasContentToLose || !hasChosenImage) writer.log.note('reference-dropped', 'srcset')
}

/**
 * Writes a root as a declarative shadow root, always `open`: a closed one cannot be verified
 * (E2), and the saved file holds no script that could tell the difference. A host that a parser
 * would not attach a root to loses the root and everything in it.
 */
function writeShadowRoot(writer: Writer, shadow: SourceShadow, host: TreeElement): void {
  if (!canHostShadowRoot(host.name)) {
    writer.log.note('element-dropped', '#shadow-root')
    return
  }
  const template = appendElement(writer, host, 'template', [['shadowrootmode', 'open']])
  template.content = []
  for (const child of shadow.children) writeChild(writer, child, template)
  // A sheet is one level below the template. Past the depth limit it stays untaken, and the end of
  // the document reports it as `style-dropped`.
  if (shadow.depth < MAX_ELEMENT_DEPTH) {
    for (const sheet of writer.sheets.takeAdopted(shadow.id)) writeSheet(writer, template, sheet)
  }
  closeElement(writer, template)
}

interface ChildDocument {
  html: string
  tree: TreeDocument
}

/** A reason is what the loss names; the frame is then written as an empty document. */
type ChildFrame =
  | { unreadable: string }
  | { id: FrameId; document: DocumentSource & { source: SourceElement } }

/** The records of a frame, each property read once. A page can hand over getters that throw, so a failure is a refusal. */
function readFrameInput(
  id: FrameId,
  input: FrameInput,
): { ops: unknown; document: DocumentSource } | undefined {
  try {
    const { frame, ops, ignored, stylesheets } = input
    if (!isRecordObject(frame)) return undefined
    const compatMode = frame.compatMode === 'quirks' ? 'quirks' : 'standards'
    const stateRecords = countIgnored(id, ignored)
    return { ops, document: { compatMode, stateRecords, sheets: copiedSheets(id, stylesheets) } }
  } catch (cause) {
    if (cause instanceof PackmeinError) throw cause
    throw new PackmeinError('INVALID_INPUT', `frame ${id}: its records cannot be read`, { cause })
  }
}

/**
 * A frame holds at most `RECORD_LIMITS.nodes` operations, and all frames of a call together as
 * many. Records that are not written count too, because noting each one costs time.
 */
function chargeNodeBudget(
  writer: Shared,
  frame: FrameId,
  ops: unknown,
  document: DocumentSource,
): void {
  // A written sheet is an element and its text, so it counts twice.
  const unwritten = document.stateRecords + 2 * document.sheets.total
  writer.used.nodes += (Array.isArray(ops) ? ops.length : 0) + unwritten
  if (writer.used.nodes > RECORD_LIMITS.nodes) {
    throw invalidInput(frame, `the frames hold more than ${RECORD_LIMITS.nodes} operations`)
  }
}

/** Elements nest across frames up to one limit, so a frame that goes past it is left empty, not fatal. */
function buildChildSource(
  frame: FrameId,
  ops: unknown,
  openElements: number,
): SourceElement | undefined | 'too deep' {
  try {
    return buildSource(frame, ops, openElements)
  } catch (error) {
    if (error instanceof NestingTooDeepError) return 'too deep'
    throw error
  }
}

function resolveChildFrame(writer: Writer, source: SourceElement): ChildFrame {
  const { childFrame } = source.op
  if (childFrame === undefined) return { unreadable: 'no captured frame' }
  const { frameDepth } = writer.context
  if (writer.depth + 1 > frameDepth) {
    return { unreadable: `depth ${writer.depth + 1} over the limit ${frameDepth}` }
  }
  if (writer.framesInUse.has(childFrame)) return { unreadable: 'frame already written' }
  const input = writer.context.frames.get(childFrame)
  // A caller outside the type system may store a null entry.
  const records = input ? readFrameInput(childFrame, input) : undefined
  if (!records) return { unreadable: 'no records for the frame' }
  const { ops, document } = records
  chargeNodeBudget(writer, childFrame, ops, document)
  const root = buildChildSource(childFrame, ops, source.depth)
  if (root === 'too deep') return { unreadable: `nesting across frames over ${MAX_ELEMENT_DEPTH}` }
  if (root?.op.namespace !== 'html' || root.op.name !== 'html') {
    return { unreadable: 'root is not html' }
  }
  return { id: childFrame, document: { ...document, source: root } }
}

function writeChildDocument(writer: Writer, resolved: ChildFrame): ChildDocument {
  if ('unreadable' in resolved) {
    writer.log.note('frame-unreadable', resolved.unreadable)
    // An empty string would parse as a quirks-mode document, so the child has a full scaffold.
    return writeDocument(
      writer,
      { compatMode: 'standards', stateRecords: 0, sheets: new FrameSheets([]) },
      writer.depth + 1,
    )
  }
  writer.framesInUse.add(resolved.id)
  return writeDocument(writer, resolved.document, writer.depth + 1)
}

/** The loss for an `iframe` attribute that is not kept: policy, an address, or the page's own content. */
function lossCodeForDroppedFrameAttribute({ name, namespace }: Attribute): LossCode {
  if (namespace !== undefined) return 'attribute-dropped'
  if (isPolicyAttribute(name) || IFRAME_POLICY_ATTRIBUTES.has(name)) {
    return 'attribute-dropped-by-policy'
  }
  return ADDRESS_ATTRIBUTES.has(name) ? 'reference-dropped' : 'attribute-dropped'
}

/** The one address that a captured frame's `srcdoc` document replaces. */
function isFrameAddress({ name, namespace }: Attribute): boolean {
  return namespace === undefined && name === 'src'
}

/**
 * Writes an `iframe` as a sandboxed `srcdoc` frame holding the child's own document, which is
 * escaped again as an attribute value. The tree holds the unescaped document and its tree.
 */
function writeFrame(writer: Writer, source: SourceElement, parent: TreeElement): void {
  // Decided before the attributes, so that a frame whose document the file holds loses no `src`.
  const resolved = resolveChildFrame(writer, source)
  const isCaptured = !('unreadable' in resolved)
  const allowed: Attribute[] = []
  for (const attribute of source.op.attributes) {
    if (IFRAME_ATTRIBUTES.has(attribute.name)) {
      allowed.push(attribute)
    } else if (isCaptured && isFrameAddress(attribute)) {
    } else {
      writer.log.note(lossCodeForDroppedFrameAttribute(attribute), attribute.name)
    }
  }
  if (source.shadow) writer.log.note('element-dropped', '#shadow-root')
  // A parser reads an iframe's content as text that is never shown, so only an element is a loss.
  for (const child of source.children) {
    if (isElement(child)) writer.log.note('invalid-nesting-dropped', child.op.name)
  }
  const attributes = keptAttributes(writer, 'iframe', allowed)
  const child = writeChildDocument(writer, resolved)
  // Count the escaped size first: escaping can grow a long document sixfold, and that string
  // must not be built if it is over the limit.
  if (writer.used.codeUnits + escapedAttributeLength(child.html) > writer.maxLength) {
    throw tooLong(writer)
  }
  attributes.push(['sandbox', ''], ['srcdoc', child.html])
  const element = appendElement(writer, parent, 'iframe', attributes)
  element.srcdoc = child.tree
  closeElement(writer, element)
}

/** What the loss lists for a text node; a leading `#` cannot start an attribute name. */
const TEXT_NODE_LOSS_NAME = '#text'

/** The cleaned value, after noting a control character replaced in it under `lossName`. */
function cleanAndNote(writer: Writer, value: string, lossName: string): string {
  const { text, hadControlCharacter } = cleanText(value)
  if (hadControlCharacter) writer.log.note('control-character-replaced', lossName)
  return text
}

/** Only `lang` and `dir` stay on `html`, and short, so the charset stays in the first 1,024 bytes. */
function rootAttributes(writer: Writer, attributes: readonly Attribute[]): [string, string][] {
  const limits = new Map([
    ['lang', MAX_LANG_LENGTH],
    ['dir', MAX_DIR_LENGTH],
  ])
  const kept: [string, string][] = []
  for (const { name, value, namespace } of attributes) {
    const limit = limits.get(name)
    const isKept =
      namespace === undefined &&
      typeof value === 'string' &&
      limit !== undefined &&
      value.length <= limit &&
      !kept.some(([keptName]) => keptName === name)
    if (isKept) kept.push([name, cleanAndNote(writer, value, name)])
    else writer.log.note('attribute-dropped-by-policy', name)
  }
  return kept
}

function writeHead(writer: Writer, html: TreeElement, source: SourceElement | undefined): void {
  const head = appendElement(writer, html, 'head', [])
  // These come first: a file load looks for the charset in its first 1,024 bytes, and the policy
  // must apply before anything of the page.
  appendElement(writer, head, 'meta', [['charset', 'utf-8']])
  appendElement(writer, head, 'meta', [
    ['http-equiv', 'content-security-policy'],
    ['content', POLICY],
  ])
  appendElement(writer, head, 'meta', [
    ['http-equiv', 'x-dns-prefetch-control'],
    ['content', 'off'],
  ])
  // The scaffold's `head` takes no attributes.
  for (const attribute of source?.op.attributes ?? []) {
    writer.log.note('attribute-dropped-by-policy', attribute.name)
  }
  if (source) writeContent(writer, source, head)
  closeElement(writer, head)
}

function writeBody(writer: Writer, html: TreeElement, source: SourceElement | undefined): void {
  const attributes = keptAttributes(writer, 'body', source?.op.attributes ?? [])
  const body = appendElement(writer, html, 'body', attributes)
  if (source) writeContent(writer, source, body)
  // Adopted sheets cascade after the document's own.
  for (const sheet of writer.sheets.takeAdopted(DOCUMENT_SCOPE)) writeSheet(writer, body, sheet)
  closeElement(writer, body)
}

function firstElementNamed(source: SourceElement, name: string): SourceElement | undefined {
  return source.children.find(
    (child): child is SourceElement =>
      isElement(child) && child.op.namespace === 'html' && child.op.name === name,
  )
}

/**
 * Writes anything beside `head` and `body` after the body, on purpose where a parser will not
 * keep it: the tree and the string then disagree and the verifier refuses the capture.
 */
function writeStrays(
  writer: Writer,
  html: TreeElement,
  source: SourceElement,
  head: SourceElement | undefined,
  body: SourceElement | undefined,
): void {
  for (const child of source.children) {
    if (child === head || child === body) continue
    if (!isElement(child) && WHITESPACE_ONLY.test(child.text)) continue
    writeChild(writer, child, html)
  }
}

/** How many state records a frame holds, reading each once. Frames come from a capture, so a count is bounded. */
function countIgnored(frame: FrameId, ignored: unknown): number {
  if (ignored === undefined) return 0
  if (!Array.isArray(ignored)) throw invalidInput(frame, 'the ignored records are not a list')
  if (ignored.length > RECORD_LIMITS.nodes) {
    throw invalidInput(frame, `${ignored.length} ignored records, over ${RECORD_LIMITS.nodes}`)
  }
  return ignored.length
}

/**
 * Plain copies of a frame's stylesheet records, in their order. A caller outside the packer may
 * hand over getters that throw, or a segment of the wrong shape, so each record is copied and judged again.
 */
function copiedSheets(frame: FrameId, stylesheets: unknown): FrameSheets {
  if (stylesheets === undefined) return new FrameSheets([])
  if (!Array.isArray(stylesheets)) {
    throw invalidInput(frame, 'the stylesheet records are not a list')
  }
  const count = stylesheets.length
  if (count > RECORD_LIMITS.nodes) {
    throw invalidInput(frame, `${count} stylesheet records, over ${RECORD_LIMITS.nodes}`)
  }
  const copies: StylesheetRecord[] = []
  for (let index = 0; index < count; index += 1) {
    const copy = copyItem(stylesheets[index])
    if (copy.kind !== 'stylesheet') throw invalidInput(frame, `record ${index} is not a stylesheet`)
    if (copy.frame !== frame)
      throw invalidInput(frame, `record ${index} belongs to frame ${copy.frame}`)
    copies.push(copy)
  }
  return new FrameSheets(copies)
}

/** What one document is written from; no `source` writes the empty scaffold. */
interface DocumentSource {
  compatMode: 'standards' | 'quirks'
  /** State records are counted and noted, not written. */
  stateRecords: number
  sheets: FrameSheets
  source?: SourceElement
}

/** Writes one document: the scaffold, then what the page held. Nested frames are written inside it. */
function writeDocument(shared: Shared, document: DocumentSource, depth: number): ChildDocument {
  const writer: Writer = { ...shared, depth, sheets: document.sheets }
  const { source } = document
  charge(writer, doctypeTag('html'))
  if (document.compatMode === 'quirks') writer.log.note('quirks-mode-changed', 'quirks')
  for (let count = 0; count < document.stateRecords; count += 1) {
    writer.log.note('state-dropped', 'state record')
  }

  const html = openElement(writer, 'html', rootAttributes(writer, source?.op.attributes ?? []))
  // An `html` element is no shadow host, so this only reports the loss.
  if (source?.shadow) writeShadowRoot(writer, source.shadow, html)
  const head = source && firstElementNamed(source, 'head')
  const body = source && firstElementNamed(source, 'body')
  writeHead(writer, html, head)
  writeBody(writer, html, body)
  if (source) writeStrays(writer, html, source, head, body)
  closeElement(writer, html)
  // A sheet that no element or scope of the written tree took was not written.
  for (let count = 0; count < writer.sheets.unclaimed; count += 1) {
    writer.log.note('style-dropped', 'stylesheet record')
  }

  // Always standards: the scaffold writes a doctype, and `quirks-mode-changed` reports the change.
  const tree: TreeDocument = { doctypeName: 'html', compatMode: 'standards', extra: [], root: html }
  return { html: writeTree(tree), tree }
}

function checkedMaxLength(maxLength: number | undefined): number {
  if (maxLength === undefined) return DEFAULT_SKELETON_LENGTH
  if (!Number.isInteger(maxLength) || maxLength < 1 || maxLength > DEFAULT_SKELETON_LENGTH) {
    throw new PackmeinError(
      'INVALID_INPUT',
      `maxSkeletonLength must be an integer from 1 to ${DEFAULT_SKELETON_LENGTH}`,
    )
  }
  return maxLength
}

function checkFrameDepth(frameDepth: number): void {
  if (!Number.isInteger(frameDepth) || frameDepth < 0 || frameDepth > MAX_FRAME_DEPTH) {
    throw new PackmeinError(
      'INVALID_INPUT',
      `frameDepth must be an integer from 0 to ${MAX_FRAME_DEPTH}`,
    )
  }
}

/**
 * Writes one frame as the skeleton of a document, and the tree a correct parser must read from it.
 * Child frames named by `iframe` elements are written inside it, from `context.frames`.
 * `ignored` holds the state records of the frame, which are counted and not written. `stylesheets`
 * holds its stylesheet records, which become `style` elements.
 */
export function serializeFrame(
  frame: FrameRecord,
  ops: readonly NodeOp[],
  context: SerializeContext,
  ignored: readonly StateRecord[] = [],
  stylesheets: readonly StylesheetRecord[] = [],
): SerializedFrame {
  if (!TOKEN_PREFIX.test(context.tokenPrefix)) {
    throw new PackmeinError('INVALID_INPUT', 'the token prefix must be letters and digits')
  }
  checkFrameDepth(context.frameDepth)
  if (typeof context.frames?.get !== 'function') {
    throw new PackmeinError('INVALID_INPUT', 'the context needs a map of frames')
  }
  const maxLength = checkedMaxLength(context.maxSkeletonLength)
  const frameId = frame.frame
  const compatMode = frame.compatMode
  const documentRecords = {
    stateRecords: countIgnored(frameId, ignored),
    sheets: copiedSheets(frameId, stylesheets),
  }
  const source = buildSource(frameId, ops)
  if (source?.op.namespace !== 'html' || source.op.name !== 'html') {
    throw invalidInput(frameId, 'the root element is not an html element')
  }
  const log = context.log ?? createLossLog()
  const shared: Shared = {
    maxLength,
    used: { codeUnits: 0, nodes: 0 },
    counters: new Set(),
    framesInUse: new Set([frameId]),
    log,
    uses: [],
    context,
  }
  chargeNodeBudget(shared, frameId, ops, { compatMode, ...documentRecords })
  const { html, tree } = writeDocument(shared, { compatMode, ...documentRecords, source }, 0)
  return { html, tree, losses: log.losses(), uses: shared.uses }
}
