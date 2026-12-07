// The lowest score of each measure that a page passes with. The thresholds below are
// proposals to calibrate against the noise of measured runs.

import type { BoxScores, PixelScores, ResourceScores, Scores, StateScores } from './compare.ts'
import type { SizeScores } from './cost.ts'

/** The lowest score that a page passes with, for each measure that a set of scores has. */
export type Thresholds<S> = Record<keyof S, number>

/** Test fixtures are small and fixed, so nothing may be lost, added or moved. */
export const FIXTURE_THRESHOLDS: Thresholds<Scores> = { kept: 1, noExtra: 1, order: 1 }

/** Real pages change between two loads, so a little noise is allowed. */
export const REAL_PAGE_THRESHOLDS: Thresholds<Scores> = { kept: 0.995, noExtra: 0.99, order: 0.98 }

/** Nothing of an image, a font or the style may be lost from a fixture. */
export const FIXTURE_RESOURCE_THRESHOLDS: Thresholds<ResourceScores> = { resources: 1, styles: 1 }

/** At most 1% of the weight of the resources may be missing from a real page; the style is as strict. */
export const REAL_PAGE_RESOURCE_THRESHOLDS: Thresholds<ResourceScores> = {
  resources: 0.99,
  styles: 0.99,
}

/** How far, in pixels, a box of a fixture may stand from where it is on the live page. */
export const FIXTURE_BOX_LIMIT_PX = 1

/** A real page may differ by a little more; 2 px is the plan's figure, not yet measured on a real page. */
export const REAL_PAGE_BOX_LIMIT_PX = 2

/** Every box of a fixture must be kept. */
export const FIXTURE_BOX_THRESHOLDS: Thresholds<BoxScores> = { boxes: 1, placed: 1 }

/** 97% of the area of a real page's innermost boxes must be kept; the 90% of all boxes is a proposal. */
export const REAL_PAGE_BOX_THRESHOLDS: Thresholds<BoxScores> = { boxes: 0.97, placed: 0.9 }

/** How far, in each channel of 255, a pixel of a fixture may differ: not at all, as reads agree exactly. */
export const FIXTURE_PIXEL_TOLERANCE = 0

/** A real page may differ by the anti-aliasing of a font or an image that is drawn again. */
export const REAL_PAGE_PIXEL_TOLERANCE = 8

/** At most one pixel in a thousand of a fixture may differ. */
export const FIXTURE_PIXEL_THRESHOLDS: Thresholds<PixelScores> = { pixels: 0.999 }

/**
 * A fixture whose frames the file writes sandboxed. On Linux (CI) Chrome smooths the text of those frames
 * another way than the live page's: 0.82% of the pixels of `frames-same-origin`, the same on every run, and
 * none on macOS. The text, box and state scores still hold such a fixture to the live page exactly.
 */
const SANDBOXED_FRAMES_PIXEL_THRESHOLDS: Thresholds<PixelScores> = { pixels: 0.99 }

/** The pixel thresholds of the fixture called `name`. */
export function fixturePixelThresholds(name: string): Thresholds<PixelScores> {
  return name === 'frames-same-origin'
    ? SANDBOXED_FRAMES_PIXEL_THRESHOLDS
    : FIXTURE_PIXEL_THRESHOLDS
}

/** A real page passes with at most 1% of its pixels differing. */
const REAL_PAGE_PIXEL_THRESHOLDS: Thresholds<PixelScores> = { pixels: 0.99 }

/** Below this share of equal pixels a real page always fails. */
const REAL_PAGE_PIXEL_REVIEW_FLOOR = 0.95

/**
 * What becomes of a real page with this share of equal pixels: it passes at the threshold and above,
 * fails below the floor, and between the two a person looks at it.
 */
export function pixelVerdict({ pixels }: PixelScores): 'pass' | 'review' | 'fail' {
  if (pixels >= REAL_PAGE_PIXEL_THRESHOLDS.pixels) return 'pass'
  return pixels >= REAL_PAGE_PIXEL_REVIEW_FLOOR ? 'review' : 'fail'
}

/** Every form, dialog, shadow and canvas state of a fixture must be held. The plan sets none for real pages. */
export const FIXTURE_STATE_THRESHOLDS: Thresholds<StateScores> = { state: 1 }

/** A fixture's output may not go past the size budget of `compareSize`. */
export const FIXTURE_SIZE_THRESHOLDS: Thresholds<SizeScores> = { size: 1 }

/** What each score that is below its threshold says, empty when the text passes. */
export function failedScores<S extends object>(scores: S, thresholds: Thresholds<S>): string[] {
  // Object.keys is typed as strings; the keys of a Thresholds are exactly those of its scores.
  return (Object.keys(thresholds) as (keyof S & string)[])
    .filter((name) => Number(scores[name]) < thresholds[name])
    .map((name) => `${name} is ${scores[name]}, below ${thresholds[name]}`)
}
