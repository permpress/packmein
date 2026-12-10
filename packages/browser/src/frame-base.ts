import { type FrameId, type Loss, RECORD_LIMITS } from '@packmein/core'
import type { SavedGetters } from './getters.ts'

/** The document's base address as the page shows it now; `undefined` for a page that lacks the getter. */
export function readBase(saved: SavedGetters, document: Document): string | undefined {
  return saved.baseURI === undefined ? undefined : saved.call(saved.baseURI, document)
}

/**
 * The document's base address at the end of its read, which `style` attributes resolve against.
 * One over `attributeLength` is refused through `refuseOver`, so a frame is lost alone. A base that
 * differs from `baseWhenRead` was added or changed by a script while the frame was read, so the
 * addresses read before it may point elsewhere; that is noted in `losses`.
 */
export function finalBase(
  saved: SavedGetters,
  document: Document,
  options: {
    frame: FrameId
    url: string
    baseWhenRead: string | undefined
    losses: Loss[]
    refuseOver: (message: string, detail: string) => never
  },
): string {
  const { frame, url, baseWhenRead, losses, refuseOver } = options
  const base = readBase(saved, document) ?? url
  if (base.length > RECORD_LIMITS.attributeLength) {
    refuseOver(
      `the base address of frame ${frame} is longer than attributeLength (${RECORD_LIMITS.attributeLength}) code units`,
      `a base address of over attributeLength (${RECORD_LIMITS.attributeLength}) code units`,
    )
  }
  if (baseWhenRead !== undefined && baseWhenRead !== base) {
    saved.append(losses, {
      code: 'style-dropped',
      detail:
        'the base address of the document changed while it was read, so a relative address in a style may point elsewhere',
    })
  }
  return base
}
