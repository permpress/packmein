import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type FontTimeline, fontsLoadedBy } from '../src/font-timing.ts'
import type { SavedGetters } from '../src/getters.ts'

/** A page with a timeline of `names`; the saved functions read plain objects. */
function pageWith(names: readonly string[], overrides: Record<string, unknown> = {}) {
  const global = { performance: { entries: names.map((name) => ({ name, initiator: 'css' })) } }
  const document = { view: global, fonts: { status: 'loaded' } }
  const saved = {
    global,
    plain: () => Object.create(null),
    call: (fn: (...args: unknown[]) => unknown, self: object, args: unknown[] = []) =>
      fn(self, ...args),
    timingEntries: (timeline: { entries: unknown[] }) => timeline.entries,
    entryName: (entry: { name: string }) => entry.name,
    entryInitiator: (entry: { initiator: string }) => entry.initiator,
    defaultView: (doc: { view: unknown }) => doc.view,
    documentFonts: (doc: { fonts: unknown }) => doc.fonts,
    fontSetStatus: (set: { status: string }) => set.status,
    ...overrides,
  }
  return { saved: saved as unknown as SavedGetters, document: document as unknown as Document }
}

const wasLoaded = (timeline: FontTimeline) => {
  assert.equal(timeline.kind, 'trusted')
  return (timeline as { wasLoaded: (address: string, frame: number) => boolean }).wasLoaded
}

const doubtOf = (timeline: FontTimeline) =>
  timeline.kind === 'untrusted' ? timeline.doubt : undefined

test('a font is loaded when the timeline names its address, with or without a fragment', () => {
  const { saved, document } = pageWith(['https://x.test/a.woff2', 'https://x.test/b.eot'])
  const loaded = wasLoaded(fontsLoadedBy(saved, document))
  assert.equal(loaded('https://x.test/a.woff2', 0), true)
  assert.equal(loaded('https://x.test/b.eot#iefix', 0), true)
  assert.equal(loaded('https://x.test/c.woff2', 0), false)
})

test('a font of another frame counts as loaded, since that frame has its own timeline', () => {
  const { saved, document } = pageWith(['https://x.test/a.woff2'])
  assert.equal(wasLoaded(fontsLoadedBy(saved, document))('https://x.test/other.woff2', 3), true)
})

test('an empty timeline, a full buffer and one entry short of full are told apart', () => {
  const empty = pageWith([])
  assert.equal(doubtOf(fontsLoadedBy(empty.saved, empty.document)), 'no-entries')
  const names = (count: number) => Array.from({ length: count }, (_, at) => `https://x.test/${at}`)
  const full = pageWith(names(250))
  assert.equal(doubtOf(fontsLoadedBy(full.saved, full.document)), 'buffer-full')
  const almost = pageWith(names(249))
  assert.equal(doubtOf(fontsLoadedBy(almost.saved, almost.document)), undefined)
})

test('a document of another window cannot be read', () => {
  const other = pageWith(['https://x.test/a'])
  const foreign = { view: {} } as unknown as Document
  assert.equal(doubtOf(fontsLoadedBy(other.saved, foreign)), 'read-failed')
})

test('a function that the page took away is named, so no font is left out', () => {
  const gone = pageWith(['https://x.test/a'], { timingEntries: undefined })
  assert.equal(doubtOf(fontsLoadedBy(gone.saved, gone.document)), 'function-missing')
})

test('a read that throws or gives a name that is no string is named', () => {
  const throwing = pageWith(['https://x.test/a'], {
    entryName: () => {
      throw new Error('hostile')
    },
  })
  assert.equal(doubtOf(fontsLoadedBy(throwing.saved, throwing.document)), 'read-failed')
  const odd = pageWith(['https://x.test/a'], { entryName: () => 7 })
  assert.equal(doubtOf(fontsLoadedBy(odd.saved, odd.document)), 'read-failed')
})

test('a timeline that holds nothing that CSS started is not trusted', () => {
  const afterClear = pageWith(['https://x.test/favicon.ico'], {
    entryInitiator: () => 'other',
  })
  assert.equal(doubtOf(fontsLoadedBy(afterClear.saved, afterClear.document)), 'no-css-entries')
})

test('a timeline that was cleared has no entries to trust', () => {
  const cleared = pageWith(['https://x.test/a.woff2'], {
    timingEntries: () => [],
  })
  assert.equal(doubtOf(fontsLoadedBy(cleared.saved, cleared.document)), 'no-entries')
})

test('while a font is still loading its entry is missing, so the timeline is not trusted', () => {
  const { saved, document } = pageWith(['https://x.test/a.woff2'])
  ;(document as unknown as { fonts: { status: string } }).fonts.status = 'loading'
  assert.equal(doubtOf(fontsLoadedBy(saved, document)), 'fonts-loading')
})
