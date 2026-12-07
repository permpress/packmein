// The last run of every deletion: each block, image, font and rule that can be cut from a saved file
// must fail at least one of the four measures, so that no deletion goes unnoticed by all of them.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { readLiveBoxes, readSavedBoxes } from '../src/boxes.ts'
import { compare, compareBoxes, comparePixels, compareResources } from '../src/compare.ts'
import { FIXTURES_ROOT } from '../src/manifest.ts'
import { readLivePixels, readSavedPixels } from '../src/pixels.ts'
import { readLiveText, readSavedText } from '../src/reference.ts'
import { readLiveResources, readSavedResources } from '../src/resources.ts'
import { startFixtureServer } from '../src/server.ts'
import {
  FIXTURE_BOX_LIMIT_PX,
  FIXTURE_BOX_THRESHOLDS,
  FIXTURE_PIXEL_THRESHOLDS,
  FIXTURE_PIXEL_TOLERANCE,
  FIXTURE_RESOURCE_THRESHOLDS,
  FIXTURE_THRESHOLDS,
  failedScores,
} from '../src/thresholds.ts'
import { BROWSER_TEST, savedFramesPage, scratchPages } from './offline-helpers.ts'

// Each deletion is read by four browsers, and a fixture has up to six deletions.
const SLOW_BROWSER_TEST = { ...BROWSER_TEST, timeout: 300_000 }
const { write } = scratchPages()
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

/** Each way to cut one thing from a saved file: `html` with the text of one match removed. */
function cutsOf(html: string, patterns: RegExp[]): string[] {
  return patterns.flatMap((pattern) =>
    [...html.matchAll(new RegExp(pattern.source, `${pattern.flags}g`))].map(
      (found) => html.slice(0, found.index) + html.slice(found.index + found[0].length),
    ),
  )
}

const BLOCKS = [/<h1[^>]*>.*?<\/h1>/s, /<p[^>]*>.*?<\/p>/s, /<li[^>]*>.*?<\/li>/s]

/** The saved files with one thing removed, for the fixture `name`. */
async function deletionsOf(name: string): Promise<string[]> {
  const html = await readFile(join(FIXTURES_ROOT, name, 'saved.html'), 'utf8')
  if (name === 'frames')
    return [
      savedFramesPage({ middle: false }),
      savedFramesPage({ inner: false }),
      html.replace('<p>Outer page on the first origin.</p>', ''),
    ]
  if (name === 'image') return cutsOf(html, [/<img [^>]*>/, ...BLOCKS])
  if (name === 'font')
    return cutsOf(html, [/@font-face \{[^}]*\}/, /^\.boxes[^\n]*\}$/m, ...BLOCKS])
  // The paragraph that the style sheet hides shows nothing, so cutting it is no deletion.
  if (name === 'stylesheet')
    return cutsOf(html, [
      /^[:.\w][^\n]*\{[^}\n]*\}$/m,
      /<h1[^>]*>.*?<\/h1>/s,
      /<p class="note">.*?<\/p>/s,
    ])
  return cutsOf(html, BLOCKS)
}

/** The answers of all of `reads`, waiting for every one to end, so that no browser runs on past a failure. */
async function allOf<T extends readonly unknown[]>(
  reads: { [K in keyof T]: Promise<T[K]> },
): Promise<T> {
  const settled = await Promise.allSettled(reads)
  const failed = settled.find((result) => result.status === 'rejected')
  if (failed) throw failed.reason
  return settled.map((result) => (result as PromiseFulfilledResult<unknown>).value) as unknown as T
}

/** What the live page at `url` shows, for each of the four measures. */
async function readLiveMeasures(url: string, origins: readonly string[]) {
  const [text, resources, boxes, pixels] = await allOf([
    readLiveText(url, origins),
    readLiveResources(url, origins),
    readLiveBoxes(url, origins),
    readLivePixels(url, origins),
  ])
  return { text, resources, boxes, pixels }
}

for (const name of NAMES) {
  test(
    `every deletion from the saved file of "${name}" fails a measure`,
    SLOW_BROWSER_TEST,
    async () => {
      const server = await startFixtureServer()
      try {
        const url = `${server.origins[0]}/${name}/page.html`
        const { text, resources, boxes, pixels } = await readLiveMeasures(url, server.origins)
        const cuts = await deletionsOf(name)
        assert.ok(cuts.length > 0, `nothing to cut from "${name}"`)
        for (const cut of cuts) {
          const path = await write(cut)
          const [savedText, savedResources, savedBoxes, savedPixels] = await allOf([
            readSavedText(path),
            readSavedResources(path),
            readSavedBoxes(path),
            readSavedPixels(path),
          ])
          const failed = [
            ...failedScores(compare(text, savedText), FIXTURE_THRESHOLDS),
            ...failedScores(
              compareResources(resources, savedResources),
              FIXTURE_RESOURCE_THRESHOLDS,
            ),
            ...failedScores(
              compareBoxes(boxes, savedBoxes, FIXTURE_BOX_LIMIT_PX),
              FIXTURE_BOX_THRESHOLDS,
            ),
            ...failedScores(
              comparePixels(pixels, savedPixels, FIXTURE_PIXEL_TOLERANCE),
              FIXTURE_PIXEL_THRESHOLDS,
            ),
          ]
          assert.ok(
            failed.length > 0,
            `a deletion from "${name}" went unnoticed: ${cut.slice(0, 200)}`,
          )
        }
      } finally {
        await server.close()
      }
    },
  )
}
