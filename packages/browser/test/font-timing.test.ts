import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fontsLoadedBy } from '../src/font-timing.ts'
import type { SavedGetters } from '../src/getters.ts'

/** A page with a timeline of `names`; the saved functions read plain objects. */
function pageWith(names: readonly string[], overrides: Record<string, unknown> = {}) {
  const global = { performance: { entries: names.map((name) => ({ name })) } }
  const document = { view: global, fonts: { status: 'loaded' } }
  const saved = {
    global,
    plain: () => Object.create(null),
    call: (fn: (...args: unknown[]) => unknown, self: object, args: unknown[] = []) =>
      fn(self, ...args),
    timingEntries: (timeline: { entries: unknown[] }) => timeline.entries,
    entryName: (entry: { name: string }) => entry.name,
    defaultView: (doc: { view: unknown }) => doc.view,
    documentFonts: (doc: { fonts: unknown }) => doc.fonts,
    fontSetStatus: (set: { status: string }) => set.status,
    ...overrides,
  }
  return { saved: saved as unknown as SavedGetters, document: document as unknown as Document }
}

test('a font is loaded when the timeline names its address, with or without a fragment', () => {
  const { saved, document } = pageWith(['https://x.test/a.woff2', 'https://x.test/b.eot'])
  const loaded = fontsLoadedBy(saved, document)
  assert.equal(loaded?.('https://x.test/a.woff2', 0), true)
  assert.equal(loaded?.('https://x.test/b.eot#iefix', 0), true)
  assert.equal(loaded?.('https://x.test/c.woff2', 0), false)
})

test('a font of another frame counts as loaded, since that frame has its own timeline', () => {
  const { saved, document } = pageWith(['https://x.test/a.woff2'])
  assert.equal(fontsLoadedBy(saved, document)?.('https://x.test/other.woff2', 3), true)
})

test('there is no answer for an empty timeline, a full buffer or a document of another window', () => {
  assert.equal(
    fontsLoadedBy(...(Object.values(pageWith([])) as [SavedGetters, Document])),
    undefined,
  )
  const full = Array.from({ length: 250 }, (_, at) => `https://x.test/${at}`)
  const page = pageWith(full)
  assert.equal(fontsLoadedBy(page.saved, page.document), undefined)
  const other = pageWith(['https://x.test/a'])
  const foreign = { view: {} } as unknown as Document
  assert.equal(fontsLoadedBy(other.saved, foreign), undefined)
})

test('there is no answer when a function is gone or throws, so no font is left out', () => {
  const gone = pageWith(['https://x.test/a'], { timingEntries: undefined })
  assert.equal(fontsLoadedBy(gone.saved, gone.document), undefined)
  const throwing = pageWith(['https://x.test/a'], {
    entryName: () => {
      throw new Error('hostile')
    },
  })
  assert.equal(fontsLoadedBy(throwing.saved, throwing.document), undefined)
  const odd = pageWith(['https://x.test/a'], { entryName: () => 7 })
  assert.equal(fontsLoadedBy(odd.saved, odd.document), undefined)
})

test('there is no answer while a font is still loading, since its entry comes only when it ends', () => {
  const { saved, document } = pageWith(['https://x.test/a.woff2'])
  ;(document as unknown as { fonts: { status: string } }).fonts.status = 'loading'
  assert.equal(fontsLoadedBy(saved, document), undefined)
})
