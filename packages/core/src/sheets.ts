import type { NodeId, StylesheetRecord } from './records.ts'

/** The scope of a sheet that belongs to the document and not to a shadow root. */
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

/**
 * CSS reads a carriage return, a CRLF pair and a form feed as one newline, and so does an HTML
 * parser for the first two. Written as `\n`, the text means the same to both and the tree matches.
 */
export const withNewlines = (css: string): string => css.replace(/\r\n?|\f/g, '\n')
