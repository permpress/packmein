import type { FrameId } from '@packmein/core'
import type { SavedGetters } from './getters.ts'

/** A page's resource timing buffer holds 250 entries unless it asked for more; a full one has dropped the later loads. */
const DEFAULT_BUFFER_SIZE = 250

const TOP_FRAME: FrameId = 0

/** `address` up to its `#`, built by index because the page may have replaced the string methods. */
function withoutFragment(address: string): string {
  let kept = ''
  for (let at = 0; at < address.length; at += 1) {
    if (address[at] === '#') break
    kept += address[at]
  }
  return kept
}

/**
 * Whether the page loaded the font at an address, from its resource timing entries, which list
 * every resource that CSS loaded, those of other origins included. Only the top frame is
 * answered: another frame has a timeline of its own, so a font there counts as loaded. With no
 * entries to go by (none yet, a full buffer, a font still loading, a document of another window, or a function that
 * the page took away) the answer is `undefined` and every font is fetched, so none is lost.
 */
export function fontsLoadedBy(
  saved: SavedGetters,
  document: Document,
): ((address: string, frame: FrameId) => boolean) | undefined {
  const { call, global, timingEntries, entryName, defaultView, documentFonts, fontSetStatus } =
    saved
  if (
    timingEntries === undefined ||
    entryName === undefined ||
    defaultView === undefined ||
    documentFonts === undefined ||
    fontSetStatus === undefined
  ) {
    return undefined
  }
  const loaded = saved.plain() as unknown as Record<string, true | undefined>
  try {
    if (call(defaultView, document) !== global) return undefined
    // A font that is still downloading has no entry yet, and must not count as unused.
    if (call(fontSetStatus, call(documentFonts, document)) !== 'loaded') return undefined
    const timeline = (global as { performance?: unknown }).performance
    if (typeof timeline !== 'object' || timeline === null) return undefined
    const entries = call(timingEntries, timeline, ['resource'])
    const count = entries.length
    if (typeof count !== 'number' || count === 0 || count >= DEFAULT_BUFFER_SIZE) return undefined
    for (let at = 0; at < count; at += 1) {
      const name = call(entryName, entries[at] as object)
      if (typeof name !== 'string') return undefined
      loaded[withoutFragment(name)] = true
    }
  } catch {
    return undefined
  }
  return (address, frame) => frame !== TOP_FRAME || loaded[withoutFragment(address)] === true
}
