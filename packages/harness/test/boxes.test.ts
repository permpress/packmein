import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { type PageBox, readLiveBoxes, readSavedBoxes } from '../src/boxes.ts'
import { compareBoxes } from '../src/compare.ts'
import { FIXTURES_ROOT } from '../src/manifest.ts'
import { startFixtureServer } from '../src/server.ts'
import {
  FIXTURE_BOX_LIMIT_PX,
  FIXTURE_BOX_THRESHOLDS,
  failedScores,
  REAL_PAGE_BOX_LIMIT_PX,
  REAL_PAGE_BOX_THRESHOLDS,
} from '../src/thresholds.ts'
import { BROWSER_TEST, scratchPages, serving } from './offline-helpers.ts'

const { write } = scratchPages()
const BODY_MARGIN_PX = 8
const NAMES = [
  'text',
  'shadow',
  'shadow-plain',
  'shadow-closed',
  'frames',
  'frames-same-origin',
  'image',
  'font',
  'stylesheet',
]
const savedPath = (name: string) => join(FIXTURES_ROOT, name, 'saved.html')

const box = (
  kind: string,
  x: number,
  y: number,
  width: number,
  height: number,
  isLeaf = true,
): PageBox => ({ kind, x, y, width, height, isLeaf })

test('a box within the limit is kept, and one past it is lost with its area', () => {
  const reference = [box('<p>', 0, 0, 10, 10), box('<p>', 0, 20, 30, 10)]
  const near = [box('<p>', 1, 0, 10, 10), box('<p>', 0, 20, 30, 10)]
  assert.deepEqual(compareBoxes(reference, near, 1), { boxes: 1, placed: 1 })
  // The second paragraph moved by 2 pixels; it is three quarters of the area.
  const moved = [box('<p>', 0, 0, 10, 10), box('<p>', 0, 22, 30, 10)]
  assert.deepEqual(compareBoxes(reference, moved, 1), { boxes: 0.25, placed: 0.5 })
  assert.deepEqual(compareBoxes(reference, moved, 2), { boxes: 1, placed: 1 })
})

test('a missing box is lost, an added box lowers placed, and no box at all scores 1', () => {
  const reference = [
    box('<p>', 0, 0, 10, 10),
    box('<h1>', 0, 20, 10, 10),
    box('<p>', 0, 40, 10, 10),
  ]
  assert.equal(compareBoxes(reference, [box('<p>', 0, 0, 10, 10)], 1).boxes, 1 / 3)
  assert.equal(compareBoxes(reference, [], 1).boxes, 0)
  const added = [...reference, box('<div>', 0, 60, 10, 10)]
  assert.deepEqual(compareBoxes(reference, added, 1), { boxes: 1, placed: 0.75 })
  assert.deepEqual(compareBoxes([], [], 1), { boxes: 1, placed: 1 })
})

test('a box added early does not shift the boxes after it', () => {
  const reference = [box('<p>', 0, 0, 10, 10), box('<p>', 0, 40, 10, 10), box('<p>', 0, 80, 10, 10)]
  const withExtra = [
    reference[0],
    box('<p>', 0, 20, 10, 10),
    reference[1],
    reference[2],
  ] as PageBox[]
  assert.deepEqual(compareBoxes(reference, withExtra, 1), { boxes: 1, placed: 0.75 })
})

test('only innermost boxes count in the area, so a wrapper cannot hide a lost leaf', () => {
  const reference = [box('<body>', 0, 0, 100, 100, false), box('<p>', 0, 0, 10, 10)]
  const saved = [box('<body>', 0, 0, 100, 100, false), box('<p>', 0, 50, 10, 10)]
  assert.deepEqual(compareBoxes(reference, saved, 1), { boxes: 0, placed: 0.5 })
})

test('the thresholds for fixtures want every box and those for real pages most of the area', () => {
  assert.equal(failedScores({ boxes: 0.99, placed: 1 }, FIXTURE_BOX_THRESHOLDS).length, 1)
  assert.deepEqual(failedScores({ boxes: 0.97, placed: 0.9 }, REAL_PAGE_BOX_THRESHOLDS), [])
  assert.equal(failedScores({ boxes: 0.96, placed: 1 }, REAL_PAGE_BOX_THRESHOLDS).length, 1)
  assert.ok(FIXTURE_BOX_LIMIT_PX < REAL_PAGE_BOX_LIMIT_PX)
})

/** The score of the saved HTML, changed by `change`, against the live page of fixture `name`. */
async function scoreOfChanged(name: string, change: (html: string) => string) {
  const html = await readFile(savedPath(name), 'utf8')
  const changed = change(html)
  assert.notEqual(changed, html, `the change left "${name}" as it was`)
  const server = await startFixtureServer()
  try {
    const live = await readLiveBoxes(`${server.origins[0]}/${name}/page.html`, server.origins)
    return compareBoxes(live, await readSavedBoxes(await write(changed)), FIXTURE_BOX_LIMIT_PX)
  } finally {
    await server.close()
  }
}

for (const name of NAMES) {
  test(`the saved file of "${name}" keeps every box`, BROWSER_TEST, async () => {
    const server = await startFixtureServer()
    try {
      const url = `${server.origins[0]}/${name}/page.html`
      const live = await readLiveBoxes(url, server.origins)
      assert.ok(live.length > 3, `${name} reads as nearly empty`)
      const scores = compareBoxes(live, await readSavedBoxes(savedPath(name)), FIXTURE_BOX_LIMIT_PX)
      assert.deepEqual(failedScores(scores, FIXTURE_BOX_THRESHOLDS), [])
      // Two reads of one page must not differ, or the limit would have to allow for the noise.
      assert.deepEqual(await readLiveBoxes(url, server.origins), live)
    } finally {
      await server.close()
    }
  })

  test(`a shift of "${name}" by 5 pixels fails`, BROWSER_TEST, async () => {
    const score = await scoreOfChanged(name, (html) =>
      html.replace('<body>', '<body><div style="height:5px"></div>'),
    )
    assert.ok(score.boxes < 1, `the shift moved no innermost box: ${score.boxes}`)
  })
}

test(
  'a box inside a frame that moves fails, and so does one that grows',
  BROWSER_TEST,
  async () => {
    const moved = await scoreOfChanged('frames', (html) =>
      html.replace('<p>Middle frame', "<p style='margin-left:10px'>Middle frame"),
    )
    assert.ok(moved.placed < 1)
    const grown = await scoreOfChanged('frames', (html) =>
      html.replace('width="400" height="220"', 'width="400" height="260"'),
    )
    assert.ok(grown.placed < 1)
  },
)

test('an animated page is read as the same boxes twice', BROWSER_TEST, async () => {
  const head = `<style>
    @keyframes slide { from { margin-left: 0 } to { margin-left: 120px } }
    @keyframes pulse { from { width: 100px } to { width: 200px } }
    .slides { animation: slide 0.4s forwards }
    .pulses { animation: pulse 1s infinite alternate; height: 20px; background: #888 }</style>`
  const body = '<p class="slides">Slides in</p><div class="pulses"></div>'
  await serving({ body, head }, async (server, url) => {
    const first = await readLiveBoxes(url, server.origins)
    assert.deepEqual(await readLiveBoxes(url, server.origins), first)
    const slid = first.find(({ kind }) => kind === '<P>')
    // A finite animation rests at its end, an endless one at its start.
    assert.equal(slid?.x, BODY_MARGIN_PX + 120)
    assert.equal(first.find(({ kind }) => kind === '<DIV>')?.width, 100)
  })
})

test('a box only inside a shadow tree is measured', BROWSER_TEST, async () => {
  const body = '<div><template shadowrootmode="open"><p>Inside the shadow tree</p></template></div>'
  await serving({ body }, async (server, url) => {
    const boxes = await readLiveBoxes(url, server.origins)
    assert.ok(boxes.some(({ kind }) => kind === 'text:Inside the shadow tree'))
  })
})

test('a box that is hidden is not read, nor are those inside it', BROWSER_TEST, async () => {
  const body = `<div style="opacity:0;width:300px;height:300px"><span>ghost text</span></div>
    <div style="visibility:hidden;height:50px">unseen</div><p>Seen text</p>`
  await serving({ body }, async (server, url) => {
    const kinds = (await readLiveBoxes(url, server.origins)).map(({ kind }) => kind)
    assert.ok(kinds.includes('text:Seen text'))
    assert.ok(!kinds.some((kind) => /ghost|unseen/.test(kind)), kinds.join())
  })
})

test(
  'a saved file is read with its animations stopped as a live page is',
  BROWSER_TEST,
  async () => {
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Slide</title>
    <style>@keyframes slide { from { margin-left: 0 } to { margin-left: 120px } }
    p { animation: slide 0.4s forwards }</style></head><body><p>Slides in</p></body></html>`
    const first = await readSavedBoxes(await write(html))
    assert.equal(first.find(({ kind }) => kind === '<P>')?.x, BODY_MARGIN_PX + 120)
    assert.deepEqual(await readSavedBoxes(await write(html)), first)
  },
)

test(
  'a live page that shows no box is an error and not an empty reference',
  BROWSER_TEST,
  async () => {
    await serving({ body: '', head: '<style>body{display:none}</style>' }, async (server, url) => {
      await assert.rejects(readLiveBoxes(url, server.origins), /shows no box/)
    })
  },
)
