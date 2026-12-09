import type { FrameId } from '@packmein/core'
import type { SavedGetters } from './getters.ts'

/** A page's resource timing buffer holds 250 entries unless it asked for more; a full one has dropped the later loads. */
const DEFAULT_BUFFER_SIZE = 250

export const TOP_FRAME: FrameId = 0

/** `address` up to its `#`, built by index because the page may have replaced the string methods. */
function withoutFragment(address: string): string {
  let kept = ''
  for (let at = 0; at < address.length; at += 1) {
    if (address[at] === '#') break
    kept += address[at]
  }
  return kept
}

/** Why the timeline cannot say which fonts the page loaded. */
/** `read-failed` covers every other unexpected answer: a document of another window, a missing `performance`, a count or an entry name of the wrong type, and a throwing read. */
type TimelineDoubt =
  | 'function-missing'
  | 'fonts-loading'
  | 'no-entries'
  | 'no-css-entries'
  | 'buffer-full'
  | 'read-failed'

/** What the page's resource timing says about its fonts. */
export type FontTimeline =
  | { kind: 'trusted'; wasLoaded: (address: string, frame: FrameId) => boolean }
  | { kind: 'untrusted'; doubt: TimelineDoubt }

const doubtful = (doubt: TimelineDoubt): FontTimeline => ({ kind: 'untrusted', doubt })

/**
 * Whether the page loaded the font at an address, from its resource timing entries, which list
 * every resource that CSS loaded, those of other origins included. Only the top frame is
 * answered: another frame has a timeline of its own, so a font there counts as loaded. With no
 * entries to go by (a function that the page took away, a font still loading, none yet, a full
 * buffer, a read that failed or a document of another window) the answer says why it is
 * `untrusted`, and every font is fetched, so none is lost.
 */
export function fontsLoadedBy(saved: SavedGetters, document: Document): FontTimeline {
  const {
    call,
    global,
    timingEntries,
    entryName,
    entryInitiator,
    defaultView,
    documentFonts,
    fontSetStatus,
  } = saved
  if (
    timingEntries === undefined ||
    entryName === undefined ||
    entryInitiator === undefined ||
    defaultView === undefined ||
    documentFonts === undefined ||
    fontSetStatus === undefined
  ) {
    return doubtful('function-missing')
  }
  let hasCssEntry = false
  const loaded = saved.plain() as unknown as Record<string, true | undefined>
  try {
    if (call(defaultView, document) !== global) return doubtful('read-failed')
    // A font that is still downloading has no entry yet, and must not count as unused.
    if (call(fontSetStatus, call(documentFonts, document)) !== 'loaded') {
      return doubtful('fonts-loading')
    }
    const timeline = (global as { performance?: unknown }).performance
    if (typeof timeline !== 'object' || timeline === null) return doubtful('read-failed')
    const entries = call(timingEntries, timeline, ['resource'])
    const count = entries.length
    if (typeof count !== 'number') return doubtful('read-failed')
    if (count === 0) return doubtful('no-entries')
    if (count >= DEFAULT_BUFFER_SIZE) return doubtful('buffer-full')
    for (let at = 0; at < count; at += 1) {
      const name = call(entryName, entries[at] as object)
      if (typeof name !== 'string') return doubtful('read-failed')
      loaded[withoutFragment(name)] = true
      if (call(entryInitiator, entries[at] as object) === 'css') hasCssEntry = true
    }
    // A page that used a font has an entry that CSS started. One that clears its timeline and then
    // loads something else (a favicon, a beacon) is no longer a timeline to go by.
    if (!hasCssEntry) return doubtful('no-css-entries')
  } catch {
    return doubtful('read-failed')
  }
  return {
    kind: 'trusted',
    wasLoaded: (address, frame) => frame !== TOP_FRAME || loaded[withoutFragment(address)] === true,
  }
}
