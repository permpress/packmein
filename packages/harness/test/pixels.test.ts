// Tests of the pixel reading: the PNG decoder, the score, and each saved fixture against its page.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { deflateSync } from 'node:zlib'
import { readLiveBoxes, readSavedBoxes } from '../src/boxes.ts'
import { compare, compareBoxes, comparePixels } from '../src/compare.ts'
import { FIXTURES_ROOT } from '../src/manifest.ts'
import { readLivePixels, readSavedPixels } from '../src/pixels.ts'
import { decodePng, type Pixels } from '../src/png.ts'
import { readLiveText, readSavedText } from '../src/reference.ts'
import { startFixtureServer } from '../src/server.ts'
import {
  FIXTURE_BOX_LIMIT_PX,
  FIXTURE_BOX_THRESHOLDS,
  FIXTURE_PIXEL_THRESHOLDS,
  FIXTURE_PIXEL_TOLERANCE,
  FIXTURE_THRESHOLDS,
  failedScores,
  fixturePixelThresholds,
  pixelVerdict,
  REAL_PAGE_PIXEL_TOLERANCE,
} from '../src/thresholds.ts'
import { BROWSER_TEST, scratchPages } from './offline-helpers.ts'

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
const { write } = scratchPages()

/** An image of one colour, `width` by `height`. */
const plain = (width: number, height: number, [red, green, blue]: number[]): Pixels => {
  const rgba = new Uint8Array(width * height * 4)
  for (let at = 0; at < rgba.length; at += 4) rgba.set([red ?? 0, green ?? 0, blue ?? 0, 255], at)
  return { width, height, rgba }
}

/** A copy of `image` with a block of `size` pixels from the corner set to `color`. */
function withBlock(image: Pixels, size: number, color: number[]): Pixels {
  const rgba = Uint8Array.from(image.rgba)
  for (let y = 0; y < size; y += 1)
    for (let x = 0; x < size; x += 1) rgba.set([...color, 255], (y * image.width + x) * 4)
  return { ...image, rgba }
}

/** The Paeth predictor, written out again here so that the decoder is not checked against itself. */
function paethOf(left: number, up: number, upLeft: number): number {
  const guess = left + up - upLeft
  const distances = [left, up, upLeft].map((neighbour) => Math.abs(guess - neighbour))
  return [left, up, upLeft][distances.indexOf(Math.min(...distances))] ?? 0
}

/** A PNG of 8-bit RGBA rows, each stored with the filter named, as a writer that is not Chrome would. */
function encodePng({ width, height, rgba }: Pixels, filters: number[]): Buffer {
  const stride = width * 4
  const rows: number[] = []
  for (let y = 0; y < height; y += 1) {
    const filter = filters[y % filters.length] ?? 0
    rows.push(filter)
    for (let at = 0; at < stride; at += 1) {
      const current = rgba[y * stride + at] ?? 0
      const left = at >= 4 ? (rgba[y * stride + at - 4] ?? 0) : 0
      const up = y > 0 ? (rgba[(y - 1) * stride + at] ?? 0) : 0
      const upLeft = y > 0 && at >= 4 ? (rgba[(y - 1) * stride + at - 4] ?? 0) : 0
      const predicted = [0, left, up, (left + up) >> 1, paethOf(left, up, upLeft)][filter] ?? 0
      rows.push((current - predicted) & 0xff)
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(data.length)
    head.write(type, 4, 'latin1')
    return Buffer.concat([head, data, Buffer.alloc(4)])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

test('a PNG is decoded whatever filter its rows use', () => {
  const image = withBlock(plain(7, 6, [10, 200, 90]), 3, [250, 0, 128])
  // A varied image, so that each predictor guesses differently from the others.
  for (let at = 0; at < image.rgba.length; at += 1)
    image.rgba[at] = (image.rgba[at] ?? 0) ^ ((at * 37) & 0x3f)
  for (const filters of [[0], [1], [2], [3], [4], [0, 1, 2, 3, 4]])
    assert.deepEqual(decodePng(encodePng(image, filters)), image, `with filters ${filters}`)
})

test('data that is not a PNG is refused', () => {
  assert.throws(() => decodePng(Buffer.from('not a png')), /not a PNG/)
})

test('a PNG that is not 8-bit is refused, and so is one that is cut short', () => {
  // The signature, the length and type of the header chunk, then width and height, then the depth.
  const BIT_DEPTH_OFFSET = 8 + 8 + 8
  const png = Buffer.from(encodePng(plain(2, 2, [1, 2, 3]), [0]))
  const sixteenBit = Buffer.from(png)
  sixteenBit[BIT_DEPTH_OFFSET] = 16
  assert.throws(() => decodePng(sixteenBit), /not 8-bit/)
  assert.throws(() => decodePng(png.subarray(0, png.length - 20)), /cut short/)
})

test('the PNGs of the image fixture are decoded', async () => {
  const quarters = decodePng(await readFile(join(FIXTURES_ROOT, 'image', 'quarters.png')))
  assert.deepEqual([quarters.width, quarters.height], [40, 40])
  const colors = new Set<string>()
  for (let at = 0; at < quarters.rgba.length; at += 4)
    colors.add(quarters.rgba.slice(at, at + 3).join())
  assert.ok(colors.size >= 2, 'the image reads as one colour')
})

test('equal images score 1, and a recoloured block fails', () => {
  const image = plain(100, 100, [255, 255, 255])
  assert.deepEqual(comparePixels(image, image, 0), { pixels: 1 })
  const recoloured = comparePixels(image, withBlock(image, 10, [200, 0, 0]), 0)
  assert.equal(recoloured.pixels, 0.99)
  assert.equal(failedScores(recoloured, FIXTURE_PIXEL_THRESHOLDS).length, 1)
  // A change within the tolerance of a real page does not count; a fixture has none.
  const faint = withBlock(image, 10, [250, 250, 250])
  assert.equal(comparePixels(image, faint, REAL_PAGE_PIXEL_TOLERANCE).pixels, 1)
  assert.equal(comparePixels(image, faint, FIXTURE_PIXEL_TOLERANCE).pixels, 0.99)
})

test('images of different sizes fail and do not crash', () => {
  const scores = comparePixels(plain(100, 100, [0, 0, 0]), plain(100, 90, [0, 0, 0]), 0)
  assert.deepEqual(scores, { pixels: 0 })
  assert.equal(comparePixels(plain(0, 0, [0, 0, 0]), plain(0, 0, [0, 0, 0]), 0).pixels, 1)
})

test('fixtures allow a thousandth of the pixels to differ', () => {
  assert.deepEqual(failedScores({ pixels: 0.999 }, FIXTURE_PIXEL_THRESHOLDS), [])
  assert.equal(failedScores({ pixels: 0.998 }, FIXTURE_PIXEL_THRESHOLDS).length, 1)
})

test('a real page passes within a hundredth, fails past a twentieth, and is looked at between', () => {
  assert.equal(pixelVerdict({ pixels: 0.99 }), 'pass')
  assert.equal(pixelVerdict({ pixels: 0.989 }), 'review')
  assert.equal(pixelVerdict({ pixels: 0.95 }), 'review')
  assert.equal(pixelVerdict({ pixels: 0.949 }), 'fail')
})

for (const name of NAMES) {
  test(
    `the saved file of "${name}" draws the same pixels, and two reads agree`,
    BROWSER_TEST,
    async () => {
      const server = await startFixtureServer()
      try {
        const url = `${server.origins[0]}/${name}/page.html`
        const live = await readLivePixels(url, server.origins)
        assert.deepEqual([live.width, live.height], [800, 600])
        const scores = comparePixels(
          live,
          await readSavedPixels(savedPath(name)),
          FIXTURE_PIXEL_TOLERANCE,
        )
        assert.deepEqual(failedScores(scores, fixturePixelThresholds(name)), [])
        // The noise of reading one page twice is none, so the fixture threshold is not for noise.
        const again = await readLivePixels(url, server.origins)
        assert.deepEqual(again.rgba, live.rgba)
      } finally {
        await server.close()
      }
    },
  )
}

test('a recoloured block of a saved file fails', BROWSER_TEST, async () => {
  const server = await startFixtureServer()
  try {
    const live = await readLivePixels(`${server.origins[0]}/text/page.html`, server.origins)
    const html = await readFile(savedPath('text'), 'utf8')
    const recoloured = html.replace('<h1>', '<h1 style="color:#c00">')
    assert.notEqual(recoloured, html)
    const scores = comparePixels(
      live,
      await readSavedPixels(await write(recoloured)),
      FIXTURE_PIXEL_TOLERANCE,
    )
    assert.ok(failedScores(scores, FIXTURE_PIXEL_THRESHOLDS).length > 0, `${scores.pixels}`)
  } finally {
    await server.close()
  }
})

test('a change that only the pixels show fails them and nothing else', BROWSER_TEST, async () => {
  const server = await startFixtureServer()
  try {
    const url = `${server.origins[0]}/shadow/page.html`
    const html = await readFile(savedPath('shadow'), 'utf8')
    // The paragraph keeps its words, its place and its size, and loses only its colour.
    const plainColour = html.replace(' style="color: rgb(31 78 160)"', '')
    assert.notEqual(plainColour, html)
    const path = await write(plainColour)
    const [text, boxes, pixels] = await Promise.all([
      readLiveText(url, server.origins),
      readLiveBoxes(url, server.origins),
      readLivePixels(url, server.origins),
    ])
    assert.deepEqual(failedScores(compare(text, await readSavedText(path)), FIXTURE_THRESHOLDS), [])
    const boxScores = compareBoxes(boxes, await readSavedBoxes(path), FIXTURE_BOX_LIMIT_PX)
    assert.deepEqual(failedScores(boxScores, FIXTURE_BOX_THRESHOLDS), [])
    const scores = comparePixels(pixels, await readSavedPixels(path), FIXTURE_PIXEL_TOLERANCE)
    assert.ok(failedScores(scores, FIXTURE_PIXEL_THRESHOLDS).length > 0, `${scores.pixels}`)
  } finally {
    await server.close()
  }
})
