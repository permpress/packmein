// Scores a saved file against a live page on every measure of the harness, for the tests that save
// the "text" fixture by different routes and expect what the hand-written file scores.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readLiveBoxes, readSavedBoxes } from '../src/boxes.ts'
import {
  compare,
  compareBoxes,
  comparePixels,
  compareResources,
  compareState,
} from '../src/compare.ts'
import { compareSize, readOutputSize } from '../src/cost.ts'
import { FIXTURES_ROOT } from '../src/manifest.ts'
import { readLivePixels, readSavedPixels } from '../src/pixels.ts'
import { readLiveText, readSavedText } from '../src/reference.ts'
import { readLiveResources, readSavedResources } from '../src/resources.ts'
import { readLiveState, readSavedState } from '../src/state.ts'
import {
  FIXTURE_BOX_LIMIT_PX,
  FIXTURE_BOX_THRESHOLDS,
  FIXTURE_PIXEL_TOLERANCE,
  FIXTURE_RESOURCE_THRESHOLDS,
  FIXTURE_SIZE_THRESHOLDS,
  FIXTURE_STATE_THRESHOLDS,
  FIXTURE_THRESHOLDS,
  failedScores,
  fixturePixelThresholds,
} from '../src/thresholds.ts'

/** Every measure of the harness, for the file at `path` against the live measures `live`. */
async function scoresOf(path: string, live: LiveMeasures) {
  const [text, resources, boxes, pixels, state] = await Promise.all([
    readSavedText(path),
    readSavedResources(path),
    readSavedBoxes(path),
    readSavedPixels(path),
    readSavedState(path),
  ])
  return {
    text: compare(live.text, text),
    resources: compareResources(live.resources, resources),
    boxes: compareBoxes(live.boxes, boxes, FIXTURE_BOX_LIMIT_PX),
    pixels: comparePixels(live.pixels, pixels, FIXTURE_PIXEL_TOLERANCE),
    state: compareState(live.state, state),
    // The output may take a share of the bytes that the live page loaded, each of different bytes once.
    size: compareSize(live.resources.uniqueBytes, await readOutputSize(path)),
  }
}

export type LiveMeasures = Awaited<ReturnType<typeof readLiveMeasures>>

export async function readLiveMeasures(url: string, origins: readonly string[]) {
  const [text, resources, boxes, pixels, state] = await Promise.all([
    readLiveText(url, origins),
    readLiveResources(url, origins),
    readLiveBoxes(url, origins),
    readLivePixels(url, origins),
    readLiveState(url, origins),
  ])
  return { text, resources, boxes, pixels, state }
}

/** Fails unless `path` passes every threshold and scores exactly what the hand-written `saved.html` of `fixture` scores. */
export async function assertScoresLikeSavedFixture(
  fixture: string,
  path: string,
  live: LiveMeasures,
): Promise<void> {
  const made = await scoresOf(path, live)
  const handWritten = await scoresOf(join(FIXTURES_ROOT, fixture, 'saved.html'), live)
  assert.deepEqual(failedScores(made.text, FIXTURE_THRESHOLDS), [])
  assert.deepEqual(failedScores(made.resources, FIXTURE_RESOURCE_THRESHOLDS), [])
  assert.deepEqual(failedScores(made.boxes, FIXTURE_BOX_THRESHOLDS), [])
  assert.deepEqual(failedScores(made.pixels, fixturePixelThresholds(fixture)), [])
  assert.deepEqual(failedScores(made.state, FIXTURE_STATE_THRESHOLDS), [])
  assert.deepEqual(failedScores(made.size, FIXTURE_SIZE_THRESHOLDS), [])
  assert.deepEqual(made, handWritten)
}

/** `assertScoresLikeSavedFixture` for the "text" fixture. */
export const assertScoresLikeSavedTextFixture = (path: string, live: LiveMeasures): Promise<void> =>
  assertScoresLikeSavedFixture('text', path, live)
