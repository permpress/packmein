import {
  type Attribute,
  type CaptureRecord,
  type CssReference,
  type CssSegment,
  type ElementOp,
  type FontsOption,
  type FrameId,
  type Loss,
  type NodeOp,
  type NodesRecord,
  rewriteCss,
  type StylesheetRecord,
} from '@packmein/core'
import { shownAddress } from './fetch-in-page.ts'
import type { SavedGetters } from './getters.ts'
import {
  claimCssResource,
  claimOmittedFont,
  type PageResourceRequest,
  type ResourceRequests,
  requestsFrom,
} from './resource-requests.ts'

/** The two list helpers that a host without saved getters can supply too. */
export type ListTools = Pick<SavedGetters, 'plain' | 'append'>

export interface ResolvedStylesheets {
  records: CaptureRecord[]
  /** The requests of the walk plus one for each address that a sheet names. */
  resourceRequests: PageResourceRequest[]
  losses: Loss[]
}

/** Names the `url()` of a reference, or leaves it out; `unloaded` counts those left out because the page never loaded them. */
type HandleFor = ((reference: CssReference) => string | undefined) & { unloaded: number }

/** Whether the walk left this record for the next step: its text in one piece, and an address to resolve against. */
function isUnresolved(record: CaptureRecord): record is StylesheetRecord & { base: string } {
  return (
    record.kind === 'stylesheet' &&
    record.base !== undefined &&
    record.segments.length === 1 &&
    typeof record.segments[0] === 'string'
  )
}

/** A sheet that the walk could not read: it has an address and no text, and it is not a rule-less sheet, which has one empty segment. */
function isUnreadable(record: CaptureRecord): record is StylesheetRecord & { base: string } {
  return record.kind === 'stylesheet' && record.base !== undefined && record.segments.length === 0
}

/** The options of one rewrite, with every key its own: a key a page put on Object.prototype is never read. */
function rewriteOptions(
  baseUrl: string | undefined,
  handleFor: HandleFor,
  isDeclarationList: boolean,
): Parameters<typeof rewriteCss>[1] {
  return { baseUrl, handleFor, isDeclarationList } as Parameters<typeof rewriteCss>[1]
}

/** `record` with new segments and no base, built on an object without a prototype and with every key its own. */
function resolvedCopy(
  record: StylesheetRecord,
  segments: CssSegment[],
  tools: ListTools,
): StylesheetRecord {
  const copy = tools.plain() as Record<string, unknown>
  copy.kind = 'stylesheet'
  copy.frame = record.frame
  copy.scope = record.scope
  copy.owner = record.owner
  copy.media = record.media
  copy.segments = segments
  return copy as unknown as StylesheetRecord
}

/**
 * The sheet's text with each `url()` that a fetch can read turned into a handle, and with a note
 * for everything the rewriter had to remove. A sheet that grows past the text limit once escaped is
 * written empty with a loss, so that it costs its own style and not the page.
 */
function resolvedRecord(
  record: StylesheetRecord,
  base: string,
  handleFor: HandleFor,
  notes: Loss[],
  tools: ListTools,
): StylesheetRecord {
  const text = record.segments[0] as string
  // A base that is not http or https (`about:blank`, `data:`) resolves nothing: references are neutralized.
  const baseUrl = isHttp(base) ? base : undefined
  let rewritten: ReturnType<typeof rewriteCss>
  handleFor.unloaded = 0
  try {
    rewritten = rewriteCss(text, rewriteOptions(baseUrl, handleFor, false))
  } catch (error) {
    if (!isInvalidInput(error)) throw error
    tools.append(notes, { code: 'style-dropped', detail: 'sheet too long once rewritten' })
    return resolvedCopy(record, [], tools)
  }
  noteNeutralized(rewritten.neutralized, notes, tools, 'stylesheet url()', handleFor.unloaded)
  return resolvedCopy(record, rewritten.segments, tools)
}

/** The text of a `style` attribute with its fetchable `url()` references as handles, or `undefined` when it has none. */
function resolvedStyleText(
  text: string,
  base: string,
  handleFor: HandleFor,
  notes: Loss[],
  tools: ListTools,
): { css: CssSegment[] } | undefined {
  const baseUrl = isHttp(base) ? base : undefined
  let rewritten: ReturnType<typeof rewriteCss>
  handleFor.unloaded = 0
  try {
    rewritten = rewriteCss(text, rewriteOptions(baseUrl, handleFor, true))
  } catch (error) {
    // Too long once escaped: the serializer drops this one attribute, and says so.
    if (isInvalidInput(error)) return undefined
    throw error
  }
  let hasHandle = false
  for (let at = 0; at < rewritten.segments.length; at++) {
    if (typeof rewritten.segments[at] !== 'string') hasHandle = true
  }
  if (!hasHandle) return undefined
  noteNeutralized(rewritten.neutralized, notes, tools, 'style attribute url()', handleFor.unloaded)
  return { css: rewritten.segments }
}

/** A `style` attribute whose value is CSS, on an object without a prototype so that no key is read from the page's. */
function styleAttribute(tools: ListTools, css: { css: CssSegment[] }): Attribute {
  const attribute = tools.plain() as Record<string, unknown>
  attribute.name = 'style'
  attribute.namespace = undefined
  attribute.value = css
  return attribute as unknown as Attribute
}

/** Whether a request for `address` is already listed. */
function isKnown(requests: ResourceRequests, address: string): boolean {
  return requests.byAddress[address] !== undefined
}

/** Whether `address` starts with `prefix`, in any case; read by index as the page may have replaced the string methods. */
function startsWith(address: string, prefix: string): boolean {
  if (address.length < prefix.length) return false
  for (let at = 0; at < prefix.length; at++) {
    const letter = address.charCodeAt(at)
    const lower = letter >= 65 && letter <= 90 ? letter + 32 : letter
    if (lower !== prefix.charCodeAt(at)) return false
  }
  return true
}

function isHttp(address: string): boolean {
  return startsWith(address, 'http:') || startsWith(address, 'https:')
}

/** Only addresses that a fetch can read are asked for: `blob:`, `file:` and the rest are neutralized. */
function isFetchable(address: string): boolean {
  return isHttp(address) || startsWith(address, 'data:')
}

/** Whether `error` is the packer's refusal of an input that is too long; compared by code, as the page may steer `instanceof`. */
function isInvalidInput(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'INVALID_INPUT'
  )
}

/** Whether the attribute has a namespace of its own; an inherited one is the page's, not the document's. */
function hasNamespace(attribute: Attribute): boolean {
  return Object.hasOwn(attribute, 'namespace') && attribute.namespace !== undefined
}

/** A cheap filter: a `style` attribute can name an address only with a `url(`. */
function hasParenthesis(value: string): boolean {
  for (let at = 0; at < value.length; at++) if (value[at] === '(') return true
  return false
}

function noteNeutralized(
  parts: ReturnType<typeof rewriteCss>['neutralized'],
  notes: Loss[],
  tools: ListTools,
  detail: string,
  unloaded: number,
): void {
  // The references that were left out for want of a load are told apart from the neutralized ones: the page never showed them.
  let unloadedLeft = unloaded
  for (let at = 0; at < parts.length; at++) {
    const part = parts[at] as (typeof parts)[number]
    if (part.what === 'reference' && unloadedLeft > 0) {
      unloadedLeft -= 1
      tools.append(notes, { code: 'style-dropped', detail: UNLOADED_DETAIL })
    } else {
      tools.append(
        notes,
        part.what === 'reference'
          ? { code: 'reference-dropped', detail }
          : { code: 'style-dropped', detail: part.name },
      )
    }
  }
}

const UNLOADED_DETAIL = 'url() of an address that the page never loaded'

/** The ops of one `nodes` record, with each `style` attribute that names a fetchable address turned into CSS with handles. */
function resolvedNodes(
  record: NodesRecord,
  base: string,
  handleFor: HandleFor,
  notes: Loss[],
  tools: ListTools,
): NodesRecord {
  let changed = false
  const ops: NodeOp[] = []
  for (let at = 0; at < record.ops.length; at++) {
    const op = record.ops[at] as NodeOp
    const resolved = op.op === 'element' ? resolvedElement(op, base, handleFor, notes, tools) : op
    if (resolved !== op) changed = true
    tools.append(ops, resolved)
  }
  return changed ? { ...record, ops } : record
}

function resolvedElement(
  op: ElementOp,
  base: string,
  handleFor: HandleFor,
  notes: Loss[],
  tools: ListTools,
): ElementOp {
  let attributes: Attribute[] | undefined
  for (let at = 0; at < op.attributes.length; at++) {
    const attribute = op.attributes[at] as Attribute
    const { value } = attribute
    if (attribute.name !== 'style' || hasNamespace(attribute)) continue
    if (typeof value !== 'string' || !hasParenthesis(value)) continue
    const css = resolvedStyleText(value, base, handleFor, notes, tools)
    if (css === undefined) continue
    if (attributes === undefined) {
      attributes = []
      for (let copy = 0; copy < op.attributes.length; copy++) {
        tools.append(attributes, op.attributes[copy] as Attribute)
      }
    }
    attributes[at] = styleAttribute(tools, css)
  }
  return attributes === undefined ? op : { ...op, attributes }
}

/** What decides which fonts a route fetches. */
export interface StylesheetOptions {
  /** The `fonts` option; `local` and `omit` fetch no font, and the packer takes their handles out. */
  fonts?: FontsOption | undefined
  /**
   * The page route's knowledge of which fonts a frame loaded, from its resource timing. A font that
   * it says was not loaded is left out of its `src` with no loss: the page never used it. The
   * Chrome route says the same through `wasLoaded`. With neither, every font is fetched.
   */
  wasFontLoaded?: ((address: string, frame: FrameId) => boolean) | undefined
  /** What the host knows of the requests that the page made; the page route knows nothing of them. */
  requests?: SheetRequests | undefined
}

/** What a host that watched the page's requests can say about the address of a linked sheet. */
export interface SheetRequests {
  /** Whether every request for `address` failed, or none was made: the browser never applied the sheet. */
  didNotLoad(address: string): boolean
  /** The address that the answer came from after any redirects, or `undefined` when it is `address` or unknown. */
  finalAddress(address: string): string | undefined
}

/**
 * The loss for a sheet whose rules the page may not read. Where the host saw that the sheet never
 * loaded, the browser never applied it and no reader saw its rules; otherwise it is unreadable.
 */
function unreadableSheetLoss(address: string, requests: SheetRequests | undefined): Loss {
  const shown = shownAddress(address)
  if (requests?.didNotLoad(address) === true) {
    return {
      code: 'stylesheet-not-applied',
      detail: `stylesheet ${shown} was not applied: its request failed or was never made`,
    }
  }
  return {
    code: 'resource-unreadable',
    detail: `stylesheet ${shown} could not be read by the page`,
  }
}

/**
 * Turns the text of each stylesheet record that the walk produced into segments. A `url()` whose
 * address a fetch can read becomes a handle, named from the absolute address and listed with the
 * other resources; the host's `fetchResource` then supplies the bytes. Run after the synchronous
 * copy, by the route that packs: `snapshot` in a page, the driver for Chrome. `wasLoaded` says
 * whether the page asked for an address: the Chrome driver has the answer, a page has none. An
 * address that no image named and the page never loaded is left out and noted as `style-dropped`.
 */
export function resolveStylesheets(
  tools: ListTools,
  records: readonly CaptureRecord[],
  resourceRequests: readonly PageResourceRequest[],
  wasLoaded?: (address: string) => boolean,
  options: StylesheetOptions = {},
): ResolvedStylesheets {
  const fonts = options.fonts ?? 'embed'
  const requests: ResourceRequests = requestsFrom(tools, resourceRequests)
  const notes: Loss[] = []
  const resolved: CaptureRecord[] = []
  // What relative references in a frame's `style` attributes resolve against; its record comes first.
  const baseOfFrame = tools.plain() as unknown as Record<FrameId, string | undefined>
  // A font of an address that the page never asked for is not a lost resource: it was not used.
  const isUnusedFont = (address: string, frame: FrameId): boolean => {
    if (startsWith(address, 'data:') || isKnown(requests, address)) return false
    const timelineSaysNo = options.wasFontLoaded?.(address, frame) === false
    const tableSaysNo = wasLoaded !== undefined && !wasLoaded(address)
    return timelineSaysNo || tableSaysNo
  }
  const handlesFor = (frame: FrameId): HandleFor => {
    const handleFor = ({ address, context }: CssReference): string | 'omit' | undefined => {
      // The `fonts` option leaves this font out: a handle that no request backs, which the packer removes and reports.
      if (context === 'font' && fonts !== 'embed') return claimOmittedFont(requests, address)
      if (!isFetchable(address)) return undefined
      // The page never used this font: `'omit'` drops its `src` entry, with no loss and no request.
      if (context === 'font' && isUnusedFont(address, frame)) return 'omit'
      // An address that no image named and the page never asked for has no bytes: it is left out, not failed.
      if (wasLoaded !== undefined && !isKnown(requests, address) && !wasLoaded(address)) {
        if (!startsWith(address, 'data:')) {
          handleFor.unloaded += 1
          return undefined
        }
      }
      return claimCssResource(tools, requests, frame, address, context)
    }
    handleFor.unloaded = 0
    return handleFor
  }
  for (let at = 0; at < records.length; at++) {
    const record = records[at] as CaptureRecord
    if (record.kind === 'frame') baseOfFrame[record.frame] = record.base ?? record.url
    if (isUnreadable(record)) {
      tools.append(notes, unreadableSheetLoss(record.base, options.requests))
    } else if (record.kind === 'nodes') {
      const base = baseOfFrame[record.frame] ?? ''
      tools.append(resolved, resolvedNodes(record, base, handlesFor(record.frame), notes, tools))
    } else if (isUnresolved(record)) {
      // A linked sheet's `href` is the address that was asked for; its relative references resolve against where the answer came from.
      const isLinked = record.base !== baseOfFrame[record.frame]
      const base =
        (isLinked ? options.requests?.finalAddress(record.base) : undefined) ?? record.base
      tools.append(resolved, resolvedRecord(record, base, handlesFor(record.frame), notes, tools))
    } else {
      tools.append(resolved, record)
    }
  }
  const losses: Loss[] = []
  const seen = tools.plain() as unknown as Record<string, true | undefined>
  for (let at = 0; at < notes.length; at++) {
    const note = notes[at] as Loss
    const key = `${note.code}: ${note.detail}`
    if (seen[key] === undefined) {
      seen[key] = true
      tools.append(losses, note)
    }
  }
  return { records: resolved, resourceRequests: requests.list, losses }
}
