// Draws the fixture images and font by code, so the repository holds no third-party asset.
// `pnpm --filter @packmein/harness assets` rewrites the committed files.
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32 } from 'node:zlib'
import { FIXTURES_ROOT } from './manifest.ts'

type Colour = [number, number, number]

const BLUE: Colour = [31, 78, 160]
const SAND: Colour = [233, 196, 106]

function u16(...values: number[]): Buffer {
  const bytes = Buffer.alloc(values.length * 2)
  for (const [index, value] of values.entries()) bytes.writeUInt16BE(value & 0xffff, index * 2)
  return bytes
}

function u32(...values: number[]): Buffer {
  const bytes = Buffer.alloc(values.length * 4)
  for (const [index, value] of values.entries()) bytes.writeUInt32BE(value >>> 0, index * 4)
  return bytes
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  return Buffer.concat([u32(data.length), body, u32(crc32(body))])
}

// One uncompressed deflate block: compressors may differ between runtimes, these bytes may not.
function store(data: Buffer): Buffer {
  let low = 1
  let high = 0
  for (const byte of data) {
    low = (low + byte) % 65521
    high = (high + low) % 65521
  }
  const length = Buffer.alloc(4)
  length.writeUInt16LE(data.length, 0)
  length.writeUInt16LE(~data.length & 0xffff, 2)
  return Buffer.concat([Buffer.from([0x78, 0x01, 0x01]), length, data, u16(high, low)])
}

function png(width: number, height: number, colour: (x: number, y: number) => Colour): Buffer {
  const rows = Array.from({ length: height }, (_, y) =>
    Buffer.from([0, ...Array.from({ length: width }, (_, x) => colour(x, y)).flat()]),
  )
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    chunk(
      'IHDR',
      Buffer.concat([
        u32(width, height),
        // Bit depth, colour type (RGB), compression, filter, interlace.
        Buffer.from([8, 2, 0, 0, 0]),
      ]),
    ),
    chunk('IDAT', store(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// A TrueType outline of one rectangle: one contour of four on-curve points.
function box(bottom: number, top: number): Buffer {
  return Buffer.concat([
    u16(
      1, // numberOfContours
      ...[100, bottom, 700, top], // xMin, yMin, xMax, yMax
      3, // endPtsOfContours: the last point's index
      0, // instructionLength
    ),
    Buffer.from([1, 1, 1, 1]), // flags: every point is on the curve
    u16(100, 0, 600, 0), // x of each point, as steps from the one before
    u16(bottom, top - bottom, 0, bottom - top), // y of each point, likewise
  ])
}

function names(values: [id: number, text: string][]): Buffer {
  const texts = values.map(([, text]) => Buffer.from(text, 'utf16le').swap16())
  let offset = 0
  const records = values.map(([id], index) => {
    const length = (texts[index] as Buffer).length
    const record = u16(
      3, // platformID: Windows
      1, // encodingID: Unicode BMP
      0x409, // languageID: English, United States
      id, // nameID
      length,
      offset,
    )
    offset += length
    return record
  })
  // Header: version, count, storageOffset.
  return Buffer.concat([u16(0, values.length, 6 + values.length * 12), ...records, ...texts])
}

function os2Table(): Buffer {
  return Buffer.concat([
    u16(
      4, // version
      800, // xAvgCharWidth
      400, // usWeightClass
      5, // usWidthClass
      0, // fsType: no embedding limits
    ),
    u16(
      ...[650, 600, 0, 75], // ySubscript XSize, YSize, XOffset, YOffset
      ...[650, 600, 0, 350], // ySuperscript XSize, YSize, XOffset, YOffset
      ...[50, 300], // yStrikeoutSize, yStrikeoutPosition
    ),
    Buffer.alloc(28), // sFamilyClass (2), panose (10), ulUnicodeRange1 to 4 (16)
    Buffer.from('NONE', 'latin1'), // achVendID
    u16(
      0x40, // fsSelection: regular
      65, // usFirstCharIndex
      67, // usLastCharIndex
      ...[800, -200, 0], // sTypoAscender, sTypoDescender, sTypoLineGap
      ...[800, 200], // usWinAscent, usWinDescent
    ),
    u32(1, 0), // ulCodePageRange1 (Latin 1), ulCodePageRange2
    u16(
      500, // sxHeight
      700, // sCapHeight
      0, // usDefaultChar
      32, // usBreakChar
      0, // usMaxContext
    ),
  ])
}

function headTable(): Buffer {
  return Buffer.concat([
    u32(
      0x10000, // version
      0x10000, // fontRevision
      0, // checksumAdjustment, filled in once the file is assembled
      0x5f0f3cf5, // magicNumber
    ),
    u16(
      3, // flags: baseline and left sidebearing at zero
      1000, // unitsPerEm
    ),
    Buffer.alloc(16), // created, modified: zero, so the bytes never change
    u16(
      ...[100, 0, 700, 700], // xMin, yMin, xMax, yMax
      0, // macStyle
      8, // lowestRecPPEM
      2, // fontDirectionHint
      1, // indexToLocFormat: 32-bit offsets
      0, // glyphDataFormat
    ),
  ])
}

function hheaTable(): Buffer {
  return Buffer.concat([
    u32(0x10000), // version
    u16(
      ...[800, -200, 0], // ascender, descender, lineGap
      800, // advanceWidthMax
      ...[100, 100, 700], // minLeftSideBearing, minRightSideBearing, xMaxExtent
      ...[1, 0, 0], // caretSlopeRise, caretSlopeRun, caretOffset
      ...[0, 0, 0, 0], // reserved
      0, // metricDataFormat
      4, // numberOfHMetrics
    ),
  ])
}

// advanceWidth and left sidebearing for .notdef, A, B and C.
function hmtxTable(): Buffer {
  return u16(...[800, 0], ...[800, 100], ...[800, 100], ...[800, 100])
}

function maxpTable(): Buffer {
  return Buffer.concat([
    u32(0x10000), // version
    u16(
      4, // numGlyphs
      ...[4, 1], // maxPoints, maxContours
      ...[0, 0], // maxCompositePoints, maxCompositeContours
      2, // maxZones
      0, // maxTwilightPoints
      ...[0, 0, 0], // maxStorage, maxFunctionDefs, maxInstructionDefs
      ...[0, 0], // maxStackElements, maxSizeOfInstructions
      ...[0, 0], // maxComponentElements, maxComponentDepth
    ),
  ])
}

function postTable(): Buffer {
  return Buffer.concat([
    u32(0x30000, 0), // version 3 (no glyph names), italicAngle
    u16(-100, 50), // underlinePosition, underlineThickness
    u32(0, 0, 0, 0, 0), // isFixedPitch, then four memory hints
  ])
}

function cmapTable(): Buffer {
  return Buffer.concat([
    u16(
      0, // version
      1, // numTables
      ...[3, 1], // platformID (Windows), encodingID (Unicode BMP)
    ),
    u32(12), // offset of the subtable
    // One segment for A to C, then the closing segment the format requires.
    u16(
      4, // format
      32, // length
      0, // language
      ...[4, 4, 1, 0], // segCountX2, searchRange, entrySelector, rangeShift
      ...[67, 0xffff], // endCode of each segment
      0, // reservedPad
      ...[65, 0xffff], // startCode
      ...[-64, 1], // idDelta: A becomes glyph 1
      ...[0, 0], // idRangeOffset
    ),
  ])
}

/** The glyphs of A, B and C in a font: by default a full, a lower and an upper box, unlike any fallback font. */
const BOXES: [Buffer, Buffer, Buffer] = [box(0, 700), box(0, 350), box(350, 700)]

function fontTables(letters: readonly Buffer[]): [tag: string, data: Buffer][] {
  const glyphs = [Buffer.alloc(0), ...letters]
  const offsets = [0]
  for (const glyph of glyphs) offsets.push((offsets.at(-1) as number) + glyph.length)
  // In tag order, which the table directory requires.
  return [
    ['OS/2', os2Table()],
    ['cmap', cmapTable()],
    ['glyf', Buffer.concat(glyphs)],
    ['head', headTable()],
    ['hhea', hheaTable()],
    ['hmtx', hmtxTable()],
    ['loca', u32(...offsets)],
    ['maxp', maxpTable()],
    [
      'name',
      names([
        [1, 'Packmein Boxes'],
        [2, 'Regular'],
        [4, 'Packmein Boxes Regular'],
        [6, 'PackmeinBoxes-Regular'],
      ]),
    ],
    ['post', postTable()],
  ]
}

const pad = (data: Buffer): Buffer =>
  Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)])

function checksum(data: Buffer): number {
  let sum = 0
  for (let at = 0; at < data.length; at += 4) sum = (sum + data.readUInt32BE(at)) >>> 0
  return sum
}

function font(letters: readonly Buffer[] = BOXES): Buffer {
  const tables = fontTables(letters)
  let offset = 12 + tables.length * 16
  let headAt = 0
  const directory = tables.map(([tag, data]) => {
    // tableTag, then checksum, offset and length.
    const entry = [Buffer.from(tag, 'latin1'), u32(checksum(pad(data)), offset, data.length)]
    if (tag === 'head') headAt = offset
    offset += pad(data).length
    return Buffer.concat(entry)
  })
  const file = Buffer.concat([
    u32(0x10000), // sfntVersion: TrueType outlines
    // numTables, searchRange, entrySelector, rangeShift.
    u16(tables.length, 128, 3, tables.length * 16 - 128),
    ...directory,
    ...tables.map(([, data]) => pad(data)),
  ])
  // checksumAdjustment sits eight bytes into the head table.
  file.writeUInt32BE((0xb1b0afba - checksum(file)) >>> 0, headAt + 8)
  return file
}

/** The lazy fixture's tiles: ten images, each a different shade, so that each is a request of its own. */
export const LAZY_TILE_COUNT = 10

function lazyTiles(): Record<string, Buffer> {
  return Object.fromEntries(
    Array.from({ length: LAZY_TILE_COUNT }, (_, at) => [
      `lazy/tile-${at}.png`,
      png(40, 40, (x, y) => (x < 20 === y < 20 ? BLUE : [25 * at, 100, 255 - 25 * at])),
    ]),
  )
}

/** Every generated file, by its path under the fixtures folder. */
export function fixtureAssets(): Record<string, Buffer> {
  return {
    ...lazyTiles(),
    'font/boxes.ttf': font(),
    // The same letters in another order, so that text in it looks unlike text in `font/boxes.ttf`.
    'font-clash/swapped.ttf': font([BOXES[1], BOXES[2], BOXES[0]]),
    'image/quarters.png': png(40, 40, (x, y) => (x < 20 === y < 20 ? BLUE : SAND)),
    'image/stripes.png': png(60, 20, (x) => (x % 20 < 10 ? SAND : BLUE)),
    // The srcset fixture: one image per size, so the chosen one shows in the page's resources.
    'srcset/small.png': png(40, 40, (x, y) => (x < 20 === y < 20 ? SAND : BLUE)),
    'srcset/large.png': png(80, 80, (x, y) => (x < 40 === y < 40 ? BLUE : SAND)),
    'srcset/wide.png': png(60, 20, (x) => (x % 20 < 10 ? BLUE : SAND)),
    'srcset/narrow.png': png(30, 10, (x) => (x % 10 < 5 ? SAND : BLUE)),
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  for (const [path, bytes] of Object.entries(fixtureAssets()))
    await writeFile(join(FIXTURES_ROOT, path), bytes)
