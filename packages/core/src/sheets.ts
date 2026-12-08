import { copyItem } from './items.ts'
import { RECORD_LIMITS } from './limits.ts'
import type { FrameId, NodeId, StylesheetRecord } from './records.ts'
import { invalidInput } from './source.ts'

/** The scope of a sheet that belongs to the document and not to a shadow root. */
/**
 * The most a handle can add to a sheet once it is written as `url("data:TYPE;base64,TOKEN")`: the
 * longest type, a 34-character prefix and an 8-character counter fit with room to spare. The
 * reader and the serializer both use it, so a sheet's size is known before any token is claimed.
 */
export const HANDLE_WRITTEN_LENGTH = 80

/** What one segment costs the reader besides its text: the slot in the list that holds it. */
export const SEGMENT_UNITS = 4

export const DOCUMENT_SCOPE: NodeId = 0

function addTo(map: Map<NodeId, StylesheetRecord[]>, key: NodeId, sheet: StylesheetRecord): void {
  const list = map.get(key) ?? []
  list.push(sheet)
  map.set(key, list)
}

/**
 * The stylesheet records of one frame, handed out at most once each. A sheet with an owner goes
 * where its owner stands, and an adopted one (no owner) at the end of its scope. What nobody takes
 * was never written, and the serializer reports it.
 */
export class FrameSheets {
  private readonly owned = new Map<NodeId, StylesheetRecord[]>()
  private readonly adopted = new Map<NodeId, StylesheetRecord[]>()
  private left: number
  /** How many sheets the frame holds, whatever has been taken. */
  readonly total: number

  constructor(sheets: readonly StylesheetRecord[]) {
    for (const sheet of sheets) {
      if (sheet.owner === undefined) addTo(this.adopted, sheet.scope, sheet)
      else addTo(this.owned, sheet.owner, sheet)
    }
    this.total = sheets.length
    this.left = sheets.length
  }

  /** How many sheets nobody has taken yet. */
  get unclaimed(): number {
    return this.left
  }

  /** The sheets of the element with this id, in stream order, which is the cascade order. */
  takeOwnedBy(owner: NodeId): StylesheetRecord[] {
    return this.take(this.owned, owner)
  }

  takeAdopted(scope: NodeId): StylesheetRecord[] {
    return this.take(this.adopted, scope)
  }

  private take(map: Map<NodeId, StylesheetRecord[]>, key: NodeId): StylesheetRecord[] {
    const sheets = map.get(key) ?? []
    map.delete(key)
    this.left -= sheets.length
    return sheets
  }
}

/** Letters, digits, spaces and the punctuation of a media query that holds no markup or quote. */
const KEPT_MEDIA = /^[A-Za-z0-9 ,():./-]*$/

/** A `media` that fails this is not written, and neither is its sheet: a sheet without its condition would apply everywhere. */
export const isKeptMedia = (media: string): boolean => KEPT_MEDIA.test(media)

/** Every control character except tab, line feed and carriage return, which the offline scan refuses. */
const CONTROL_CHARACTER = /(?![\t\n\r])\p{Cc}/gu

export interface CleanedCss {
  text: string
  hadControlCharacter: boolean
}

/**
 * Text as it may be written inside a `style` element. CSS reads a carriage return, a CRLF pair and
 * a form feed as one newline, and so does an HTML parser for the first two, so each is written as
 * `\n`. Any other control character is a delimiter in CSS, so it becomes a space: a replacement
 * character would be part of a name and join the token after it.
 */
export function cleanCss(css: string): CleanedCss {
  const withNewlines = css.toWellFormed().replace(/\r\n?|\f/g, '\n')
  const text = withNewlines.replace(CONTROL_CHARACTER, ' ')
  return { text, hadControlCharacter: text !== withNewlines }
}

/**
 * Plain copies of a frame's stylesheet records, in their order. A caller outside the packer may
 * hand over getters that throw, or a segment of the wrong shape, so each record is copied and judged again.
 */
export function copiedSheets(frame: FrameId, stylesheets: unknown): FrameSheets {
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
