import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { compare } from '../src/compare.ts'
import { FIXTURES_ROOT, loadManifest } from '../src/manifest.ts'
import { checkOffline } from '../src/open-offline.ts'
import { readLiveText, readSavedText } from '../src/reference.ts'
import { startFixtureServer } from '../src/server.ts'
import { FIXTURE_THRESHOLDS, failedScores, REAL_PAGE_THRESHOLDS } from '../src/thresholds.ts'
import { BROWSER_TEST, savedFramesPage } from './offline-helpers.ts'

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// The fixtures with a hand-written saved file: the others need an embedded resource or a frame.
// The saved file of "shadow" is the flattened form of its page, each text once in reading order; the
// scan refuses comments, so the file cannot say so itself.
const SAVED_FIXTURES = [
  'text',
  'shadow',
  'shadow-plain',
  'shadow-closed',
  'frames',
  'frames-same-origin',
]
// Of these, the ones whose text blocks can each be deleted from the file without a frame.
const BLOCK_FIXTURES = ['text', 'shadow']

test('equal texts score 1 on every measure', () => {
  assert.deepEqual(compare(['a b', 'c'], ['a', 'b c']), { kept: 1, noExtra: 1, order: 1 })
  assert.deepEqual(compare([], []), { kept: 1, noExtra: 1, order: 1 })
})

test('lost words lower kept, and added words lower noExtra', () => {
  assert.deepEqual(compare(['one two three four'], ['one two']), {
    kept: 0.5,
    noExtra: 1,
    order: 1,
  })
  assert.deepEqual(compare(['one two'], ['one two three four']), {
    kept: 1,
    noExtra: 0.5,
    order: 1,
  })
})

test('the same words in another order lower only order', () => {
  const scores = compare(['one two three four'], ['three four one two'])
  assert.equal(scores.kept, 1)
  assert.equal(scores.noExtra, 1)
  assert.equal(scores.order, 0.5)
})

test('a repeated word counts as often as both texts have it', () => {
  assert.equal(compare(['go go go'], ['go']).kept, 1 / 3)
  assert.equal(compare(['go'], ['go go go']).noExtra, 1 / 3)
})

test('a saved text with none of the words scores 0, and 1 when nothing was to be kept', () => {
  assert.deepEqual(compare(['one'], ['two']), { kept: 0, noExtra: 0, order: 0 })
  assert.deepEqual(compare([], ['two']), { kept: 1, noExtra: 0, order: 1 })
})

test('fixture thresholds fail any loss, real page thresholds allow a little noise', () => {
  const scores = { kept: 0.996, noExtra: 0.995, order: 0.99 }
  assert.equal(failedScores(scores, FIXTURE_THRESHOLDS).length, 3)
  assert.deepEqual(failedScores(scores, REAL_PAGE_THRESHOLDS), [])
  assert.match(
    failedScores({ kept: 0.9, noExtra: 1, order: 1 }, REAL_PAGE_THRESHOLDS)[0] ?? '',
    /kept/,
  )
})

/** Scores the text of the saved file `html` against the live text of the fixture `name`. */
async function scoresOfSavedHtml(name: string, html: string) {
  const { routes } = await loadManifest(name)
  const folder = await mkdtemp(join(tmpdir(), 'packmein-compare-test-'))
  try {
    const file = join(folder, 'changed.html')
    await writeFile(file, html)
    return compare(routes.chrome.text, await readSavedText(file))
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

const savedHtml = (name: string) => readFile(join(FIXTURES_ROOT, name, 'saved.html'), 'utf8')

/** `html` with one replacement made; fails when the text to replace is not there exactly once. */
function replaced(html: string, old: string, replacement: string): string {
  assert.equal(html.split(old).length, 2, `"${old}" is not in the file exactly once`)
  return html.replace(old, () => replacement)
}

for (const name of SAVED_FIXTURES) {
  test(
    `the saved file of "${name}" passes the offline check and every score`,
    BROWSER_TEST,
    async () => {
      assert.deepEqual(await checkOffline(join(FIXTURES_ROOT, name, 'saved.html')), [])
      const scores = await scoresOfSavedHtml(name, await savedHtml(name))
      assert.deepEqual(failedScores(scores, FIXTURE_THRESHOLDS), [])
    },
  )
}

for (const name of BLOCK_FIXTURES) {
  test(`deleting each text block of "${name}" fails a score`, BROWSER_TEST, async () => {
    const { routes } = await loadManifest(name)
    const html = await savedHtml(name)
    for (const text of routes.chrome.text) {
      const block = html.match(new RegExp(`<(p|li|h1)[^>]*>${escapeRegExp(text)}</\\1>\\n?`))?.[0]
      assert.ok(block, `"${text}" is not in a p, li or h1 of the file`)
      const failed = failedScores(
        await scoresOfSavedHtml(name, replaced(html, block, '')),
        FIXTURE_THRESHOLDS,
      )
      assert.ok(failed.length > 0, `deleting "${text}" went unnoticed`)
    }
  })
}

test(
  'the manifest text of each saved fixture is what Chrome shows live',
  BROWSER_TEST,
  async () => {
    const server = await startFixtureServer()
    try {
      for (const name of SAVED_FIXTURES) {
        const { entry, routes } = await loadManifest(name)
        const live = await readLiveText(`${server.origins[0]}/${name}/${entry}`, server.origins)
        assert.deepEqual(
          failedScores(compare(live, routes.chrome.text), FIXTURE_THRESHOLDS),
          [],
          name,
        )
      }
    } finally {
      await server.close()
    }
  },
)

test('a long common start and end leave the order exact', () => {
  const words = Array.from({ length: 6 }, (_, at) => `w${at}`)
  assert.equal(compare([words.join(' ')], ['w0 w1 w3 w2 w4 w5']).order, 5 / 6)
})

test('the saved file of "frames" is the one the tests build', async () => {
  const committed = await savedHtml('frames')
  assert.equal(committed, `${savedFramesPage()}\n`)
})

test('deleting each frame of the saved file of "frames" fails a score', BROWSER_TEST, async () => {
  for (const without of [{ middle: false }, { inner: false }]) {
    const scores = await scoresOfSavedHtml('frames', savedFramesPage(without))
    assert.ok(scores.kept < 1, `deleting ${JSON.stringify(without)} went unnoticed`)
  }
})

test('text that is present but hidden counts as lost', BROWSER_TEST, async () => {
  const html = await savedHtml('text')
  const scores = await scoresOfSavedHtml('text', replaced(html, '<p>A paper', '<p hidden>A paper'))
  assert.ok(scores.kept < 1, 'hidden text still counted as kept')
})

test('extra visible text fails noExtra', BROWSER_TEST, async () => {
  const html = await savedHtml('text')
  const extra = replaced(html, '</body>', '<p>A sentence that was never there.</p></body>')
  assert.ok((await scoresOfSavedHtml('text', extra)).noExtra < 1, 'extra text went unnoticed')
})

test('a moved heading fails order only', BROWSER_TEST, async () => {
  const heading = '<h1>Field notes on paper boats</h1>'
  const html = await savedHtml('text')
  const moved = replaced(replaced(html, heading, ''), '</body>', `${heading}</body>`)
  const scores = await scoresOfSavedHtml('text', moved)
  assert.equal(scores.kept, 1)
  assert.equal(scores.noExtra, 1)
  assert.ok(scores.order < 1, 'moved text went unnoticed')
})
