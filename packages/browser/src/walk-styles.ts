import {
  type Attribute,
  type ElementOp,
  type FrameId,
  type Loss,
  type NodeId,
  RECORD_LIMITS,
  type StylesheetRecord,
} from '@packmein/core'
import type { SavedGetters } from './getters.ts'

/** `CSSRule.type` of an `@import` rule. The property is legacy, but every engine still has it. */
const IMPORT_RULE = 3
/** The `type` of a `CSSNamespaceRule`. */
const NAMESPACE_RULE = 10
/** The most rule text that the sheets of one capture may add up to, as a page can read one sheet many times. */
const MAX_TOTAL_TEXT = 16 * RECORD_LIMITS.textLength
/** How many `@import` levels one sheet may hold; deeper imports are left out with a loss. */
const MAX_IMPORT_DEPTH = 16

/** The saved functions that every sheet read needs; the layer and supports readers are newer and optional. */
const REQUIRED_TOOLS = [
  'sheetRules',
  'sheetHref',
  'sheetMedia',
  'sheetDisabled',
  'mediaText',
  'ruleListLength',
  'ruleListItem',
  'ruleType',
  'ruleCssText',
  'importSheet',
  'importMedia',
  'baseURI',
] as const

type RequiredTool = (typeof REQUIRED_TOOLS)[number]
type Tools = { [Name in RequiredTool]: NonNullable<SavedGetters[Name]> } & Pick<
  SavedGetters,
  'importLayerName' | 'importSupportsText'
>

function toolsOf(saved: SavedGetters): Tools | undefined {
  for (let at = 0; at < REQUIRED_TOOLS.length; at++) {
    if (saved[REQUIRED_TOOLS[at] as RequiredTool] === undefined) return undefined
  }
  return saved as unknown as Tools
}

/** What a sheet read needs from the walk of its frame. */
export interface SheetReading {
  readonly saved: SavedGetters
  readonly frame: FrameId
  /** The records of this frame, in cascade order. */
  readonly sheets: StylesheetRecord[]
  readonly losses: Loss[]
  /** Counts one sheet against the node budget of the capture. */
  countSheet(): void
  /** Counts code units of rule text against what all the sheets of the capture may hold. */
  countSheetText(length: number): void
  /** Fails the capture or the frame, as every record limit does. */
  refuseOver(message: string, detail: string): never
}

/** The text total after `length` more code units, which fails the capture past `MAX_TOTAL_TEXT`. */
export function withSheetText(
  total: number,
  length: number,
  refuseOver: SheetReading['refuseOver'],
): number {
  if (total + length > MAX_TOTAL_TEXT) {
    refuseOver(
      `the stylesheets of the page hold more than ${MAX_TOTAL_TEXT} code units of rules together`,
      `stylesheets of over ${MAX_TOTAL_TEXT} code units together`,
    )
  }
  return total + length
}

/** A place on an object without a prototype: a getter a page put on Object.prototype cannot answer for a field. */
function placeOf(saved: SavedGetters, scope: NodeId, owner: NodeId | undefined): Place {
  const place = saved.plain() as unknown as Place
  place.scope = scope
  place.owner = owner
  return place
}

/** Where a sheet stands: the root it belongs to and, unless it is adopted, the element that owns it. */
interface Place {
  scope: NodeId
  owner: NodeId | undefined
}

/** How the walk reads the sheets of one document. */
export interface SheetReader {
  /** The sheets of a `style` or `link` element; none for any other element. */
  readOwned(element: Element, op: ElementOp, scope: NodeId): void
  /** The constructed sheets that a document or a shadow root adopted. */
  readAdopted(root: Document | ShadowRoot, scope: NodeId): void
}

/** Whether `rel` has the token `alternate` in any case, as an alternate sheet applies only when the user picks it. */
function listsAlternate(rel: string): boolean {
  const word = 'alternate'
  let start = 0
  while (start <= rel.length) {
    let end = start
    while (end < rel.length && !isSpace(rel.charCodeAt(end))) end++
    if (end - start === word.length && matchesLowerCase(rel, start, word)) return true
    start = end + 1
  }
  return false
}

/** ASCII whitespace, which separates the tokens of `rel`. */
function isSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13
}

/** Whether `text` holds `word` at `start`, ignoring the case of ASCII letters; read by code, as the page may have replaced the string methods. */
function matchesLowerCase(text: string, start: number, word: string): boolean {
  const FIRST_UPPER = 65
  const LAST_UPPER = 90
  const CASE_OFFSET = 32
  for (let at = 0; at < word.length; at++) {
    const code = text.charCodeAt(start + at)
    const lower = code >= FIRST_UPPER && code <= LAST_UPPER ? code + CASE_OFFSET : code
    if (lower !== word.charCodeAt(at)) return false
  }
  return true
}

function plainValue(
  saved: SavedGetters,
  attributes: readonly Attribute[],
  name: string,
): string | undefined {
  for (let at = 0; at < attributes.length; at++) {
    const attribute = attributes[at] as Attribute
    if (attribute.name === name && saved.ownValue(attribute, 'namespace') === undefined) {
      return typeof attribute.value === 'string' ? attribute.value : undefined
    }
  }
  return undefined
}

/** `text` inside each wrapper, the first one outermost. */
function wrapped(text: string, wrappers: readonly string[]): string {
  let opening = ''
  let closing = ''
  for (let at = 0; at < wrappers.length; at++) {
    opening += `${wrappers[at]} {\n`
    closing += '}\n'
  }
  return opening + text + closing
}

/** What every read of one document's sheets shares. */
interface Context {
  readonly reading: SheetReading
  readonly tools: Tools
  /** The address that relative references in `style` elements and adopted sheets resolve against. */
  documentBase(): string
}

/** `value` when it fits an address or a media condition; else the capture or the frame is refused. */
function refuseIfTooLong<T extends string | undefined | null>(
  context: Context,
  value: T,
  what: string,
): T {
  if (value !== undefined && value !== null && value.length > RECORD_LIMITS.attributeLength) {
    context.reading.refuseOver(
      `${what} is longer than attributeLength (${RECORD_LIMITS.attributeLength}) code units`,
      `${what} of over attributeLength (${RECORD_LIMITS.attributeLength}) code units`,
    )
  }
  return value
}

/** `list` with `more` after it, built without the page's array iterator. */
function concatenated(
  context: Context,
  list: readonly string[],
  more: readonly string[],
): string[] {
  const { append } = context.reading.saved
  const joined: string[] = []
  for (let at = 0; at < list.length; at++) append(joined, list[at])
  for (let at = 0; at < more.length; at++) append(joined, more[at])
  return joined
}

function mediaOf(context: Context, list: MediaList): string | undefined {
  const text = context.reading.saved.call(context.tools.mediaText, list)
  return text === '' ? undefined : refuseIfTooLong(context, text, 'a media condition')
}

/** What the rules of one sheet say, or `undefined` when the page may not read them. */
function readRules(context: Context, sheet: CSSStyleSheet): CSSRuleList | undefined {
  const { call } = context.reading.saved
  try {
    return call(context.tools.sheetRules, sheet)
  } catch {
    return undefined
  }
}

/**
 * Notes a sheet whose rules the page may not read. A sheet with an address leaves a record with no
 * text, for `resolveStylesheets` to judge: only a host that watched the requests can tell a sheet
 * that the browser never applied from one it applied and the page may not read.
 */
function noteUnreadable(context: Context, sheet: CSSStyleSheet, place: Place): void {
  const { reading } = context
  const { call, append } = reading.saved
  const href = refuseIfTooLong(context, call(context.tools.sheetHref, sheet), 'a sheet address')
  if (href === null) {
    append(reading.losses, {
      code: 'resource-unreadable',
      detail: 'stylesheet (inline) could not be read by the page',
    })
    return
  }
  const record = reading.saved.plain() as unknown as StylesheetRecord
  record.kind = 'stylesheet'
  record.frame = reading.frame
  record.scope = place.scope
  record.base = href
  record.segments = []
  if (place.owner !== undefined) record.owner = place.owner
  append(reading.sheets, record)
}

/** The conditions that an `@import` sets on the sheet it loads, as rules to wrap its text in. */
function conditionsOf(context: Context, rule: CSSRule): string[] {
  const { call, append } = context.reading.saved
  const { importSupportsText, importLayerName } = context.tools
  const found: string[] = []
  const supports = importSupportsText === undefined ? null : call(importSupportsText, rule)
  // The text comes without its parentheses; a second pair does no harm around a full condition.
  if (typeof supports === 'string' && supports !== '') {
    append(found, `@supports (${refuseIfTooLong(context, supports, 'an import condition')})`)
  }
  const layer = importLayerName === undefined ? null : call(importLayerName, rule)
  if (typeof layer === 'string') {
    append(
      found,
      layer === '' ? '@layer' : `@layer ${refuseIfTooLong(context, layer, 'a layer name')}`,
    )
  }
  return found
}

/** Whether a rule's text is an `@layer` statement, such as `@layer base, theme;`, and not a block. */
function isLayerStatement(cssText: string): boolean {
  if (!matchesLowerCase(cssText, 0, '@layer')) return false
  for (let at = 0; at < cssText.length; at++) if (cssText[at] === '{') return false
  return true
}

/** An `@import` whose sheet loaded, with what the import says about it. */
interface Import {
  sheet: CSSStyleSheet
  media: string | undefined
  wrappers: string[]
}

/** The text of the rules that are not imports, and the imports that loaded a sheet, in order. */
function splitRules(
  context: Context,
  rules: CSSRuleList,
): { head: string; order: string; text: string; imports: Import[] } {
  const { reading, tools } = context
  const { call, append } = reading.saved
  const length = call(tools.ruleListLength, rules)
  const imports: Import[] = []
  let head = ''
  let order = ''
  let text = ''
  for (let at = 0; at < length; at++) {
    const rule = call(tools.ruleListItem, rules, [at])
    if (rule === null) continue
    const type = call(tools.ruleType, rule)
    if (type !== IMPORT_RULE) {
      // A namespace rule is valid only at the top of a sheet, so it stays outside the wrappers.
      const cssText = call(tools.ruleCssText, rule)
      if (type === NAMESPACE_RULE) head += `${cssText}\n`
      // A layer order statement that comes before every import fixes the order of the layers that the imports fill.
      else if (imports.length === 0 && isLayerStatement(cssText)) order += `${cssText}\n`
      else text += `${cssText}\n`
      if (head.length + order.length + text.length > RECORD_LIMITS.textLength) {
        reading.refuseOver(
          `a stylesheet holds more than textLength (${RECORD_LIMITS.textLength}) code units of rules`,
          `a stylesheet of over textLength (${RECORD_LIMITS.textLength}) code units`,
        )
      }
      continue
    }
    const sheet = call(tools.importSheet, rule)
    // No sheet: the import failed, was blocked, or its `supports()` condition did not hold.
    if (sheet === null) continue
    append(imports, {
      sheet,
      media: mediaOf(context, call(tools.importMedia, rule)),
      wrappers: conditionsOf(context, rule),
    })
  }
  return { head, order, text, imports }
}

/**
 * Appends the records of `sheet`: the sheets it imports first, each inside the conditions of the
 * sheets above it, then its own rules. `inherited` holds those conditions as rules to wrap in.
 */
function readSheet(
  context: Context,
  sheet: CSSStyleSheet,
  place: Place,
  base: string,
  media: string | undefined,
  inherited: readonly string[],
  depth: number,
): void {
  const { reading, tools } = context
  const { call, append } = reading.saved
  const rules = readRules(context, sheet)
  if (rules === undefined) return noteUnreadable(context, sheet, place)
  reading.countSheet()
  const { head, order, text, imports } = splitRules(context, rules)
  // What this sheet's own media means for the sheets it imports.
  const wrappersForImports =
    media === undefined ? inherited : concatenated(context, inherited, [`@media ${media}`])
  // The layer order comes before the records of the imports, as it does in the sheet.
  if (order !== '') appendRecord(context, place, base, media, wrapped(order, inherited))
  const tooDeep = depth + 1 > MAX_IMPORT_DEPTH
  if (tooDeep && imports.length > 0) {
    append(reading.losses, {
      code: 'style-dropped',
      detail: `@import nested deeper than ${MAX_IMPORT_DEPTH} levels`,
    })
  }
  for (let at = 0; !tooDeep && at < imports.length; at++) {
    const entry = imports[at] as Import
    const href = refuseIfTooLong(context, call(tools.sheetHref, entry.sheet), 'a sheet address')
    // The record's own `media` is the import's; the importer's media and the import's layer and supports wrap the text.
    const wrappers = concatenated(context, wrappersForImports, entry.wrappers)
    readSheet(context, entry.sheet, place, href ?? base, entry.media, wrappers, depth + 1)
  }
  // An import that failed to load still has a sheet, with no rules; it adds nothing to write.
  if (depth > 0 && head === '' && text === '') return
  appendRecord(context, place, base, media, head + wrapped(text, inherited))
}

/** Writes one record, unless its text is too long once the wrappers of the imports above are in it. */
function appendRecord(
  context: Context,
  place: Place,
  base: string,
  media: string | undefined,
  segment: string,
): void {
  const { reading } = context
  if (segment.length > RECORD_LIMITS.textLength) {
    reading.saved.append(reading.losses, {
      code: 'style-dropped',
      detail: 'sheet too long once wrapped in its imports',
    })
    return
  }
  reading.countSheetText(segment.length)
  // Fields are assigned to a prototype-less object, so that a setter a page put on Object.prototype never catches one.
  const record = reading.saved.plain() as unknown as StylesheetRecord
  record.kind = 'stylesheet'
  record.frame = reading.frame
  record.scope = place.scope
  record.base = base
  record.segments = [segment]
  if (place.owner !== undefined) record.owner = place.owner
  if (media !== undefined) record.media = media
  reading.saved.append(reading.sheets, record)
}

/** A sheet that the page applies: not disabled, as a script or the user may have switched it off. */
function readAppliedSheet(context: Context, sheet: CSSStyleSheet, place: Place): void {
  const { call } = context.reading.saved
  const { tools } = context
  if (call(tools.sheetDisabled, sheet) === true) return
  const media = mediaOf(context, call(tools.sheetMedia, sheet))
  // A linked sheet resolves against its own address; a `style` element and an adopted sheet have none.
  const href = refuseIfTooLong(context, call(tools.sheetHref, sheet), 'a sheet address')
  readSheet(context, sheet, place, href ?? context.documentBase(), media, [], 0)
}

/**
 * Reads the stylesheets of one document through the saved functions only. Each sheet becomes one
 * record whose text is the `cssText` of its rules, which is what the page applies (E11): comments
 * and rules the engine dropped at parse time are gone, and a rule added by script is there. An
 * `@import` becomes a record of its own before the importer's, wrapped in the conditions it sets,
 * because the file may not load anything. Each record's `base` is the address that its relative
 * references resolve against; turning those references into handles is a later step.
 */
export function createSheetReader(
  reading: SheetReading,
  document: Document,
): SheetReader | undefined {
  const { saved } = reading
  const { call, append } = saved
  const tools = toolsOf(saved)
  if (tools === undefined) {
    append(reading.losses, {
      code: 'style-dropped',
      detail: 'stylesheets that this page does not let the walker read',
    })
    return undefined
  }
  let base: string | undefined
  const context: Context = {
    reading,
    tools,
    documentBase: () => {
      base ??= refuseIfTooLong(context, call(tools.baseURI, document), 'the document address')
      return base
    },
  }
  return {
    readOwned(element, op, scope) {
      const isSvg = op.namespace === 'svg' && op.name === 'style'
      const isHtml = op.namespace === 'html' && (op.name === 'style' || op.name === 'link')
      if (!(isHtml || isSvg)) return
      const getter =
        op.name === 'link' ? saved.linkSheet : isSvg ? saved.svgStyleSheet : saved.htmlStyleSheet
      if (getter === undefined) return
      const sheet = call(getter, element)
      if (sheet === null) return
      // An alternate sheet reports itself enabled, but the page does not apply it.
      const rel = plainValue(saved, op.attributes, 'rel')
      if (op.name === 'link' && rel !== undefined && listsAlternate(rel)) return
      readAppliedSheet(context, sheet, placeOf(saved, scope, op.id))
    },
    readAdopted(root, scope) {
      const getter = scope === 0 ? saved.documentAdopted : saved.rootAdopted
      if (getter === undefined) return
      const adopted = call(getter, root)
      const length = adopted.length
      for (let at = 0; at < length; at++) {
        const sheet = adopted[at]
        if (sheet !== undefined) readAppliedSheet(context, sheet, placeOf(saved, scope, undefined))
      }
    },
  }
}
