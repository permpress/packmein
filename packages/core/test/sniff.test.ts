import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SNIFF_BYTES, sniffMediaType } from '../src/sniff.ts'

function ascii(text: string): number[] {
  return Array.from(text, (character) => character.charCodeAt(0))
}

/** The bytes padded with zeros to a plausible file head. */
function head(...parts: number[][]): Uint8Array {
  const bytes = parts.flat()
  return Uint8Array.from({ length: Math.max(bytes.length, SNIFF_BYTES) }, (_, i) => bytes[i] ?? 0)
}

const SIZE = [0x24, 0x00, 0x00, 0x00]

const SIGNATURES: readonly [string, Uint8Array][] = [
  ['image/png', head([0x89, ...ascii('PNG'), 0x0d, 0x0a, 0x1a, 0x0a])],
  ['image/jpeg', head([0xff, 0xd8, 0xff, 0xe0])],
  ['image/gif', head(ascii('GIF87a'))],
  ['image/gif', head(ascii('GIF89a'))],
  ['image/webp', head(ascii('RIFF'), SIZE, ascii('WEBPVP8 '))],
  ['image/avif', head(SIZE, ascii('ftypavif'))],
  ['image/avif', head(SIZE, ascii('ftypavis'))],
  ['video/mp4', head(SIZE, ascii('ftypisom'))],
  ['audio/ogg', head(ascii('OggS'))],
  ['audio/wav', head(ascii('RIFF'), SIZE, ascii('WAVEfmt '))],
  ['video/webm', head([0x1a, 0x45, 0xdf, 0xa3])],
  ['audio/mpeg', head(ascii('ID3'), [4, 0])],
  ['audio/mpeg', head([0xff, 0xfb, 0x90, 0x00])],
  ['font/woff2', head(ascii('wOF2'))],
  ['font/woff', head(ascii('wOFF'))],
  ['font/ttf', head([0x00, 0x01, 0x00, 0x00, 0x00])],
  ['font/ttf', head(ascii('true'))],
  ['font/otf', head(ascii('OTTO'))],
]

for (const [mediaType, bytes] of SIGNATURES) {
  test(`${mediaType} is found from ${Buffer.from(bytes.subarray(0, 12)).toString('hex')}`, () => {
    assert.equal(sniffMediaType(bytes), mediaType)
  })
}

test('a head of SNIFF_BYTES bytes is enough for a PNG', () => {
  const [, png] = SIGNATURES[0] as [string, Uint8Array]
  assert.equal(sniffMediaType(png.subarray(0, SNIFF_BYTES)), 'image/png')
})

test('RIFF alone is neither WebP nor WAV', () => {
  assert.equal(sniffMediaType(head(ascii('RIFF'), SIZE, ascii('AVI '))), undefined)
  assert.equal(sniffMediaType(head(ascii('RIFF'))), undefined)
})

test('SVG, HTML and plain text have no type', () => {
  for (const text of ['<svg xmlns="http://www.w3.org/2000/svg"/>', '<!doctype html>', 'hello']) {
    assert.equal(sniffMediaType(new TextEncoder().encode(text)), undefined, text)
  }
})

test('no bytes, and a head shorter than its signature, have no type', () => {
  assert.equal(sniffMediaType(new Uint8Array()), undefined)
  assert.equal(sniffMediaType(Uint8Array.of(0x89, 0x50, 0x4e)), undefined)
  assert.equal(
    sniffMediaType(Uint8Array.of(...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WAV'))),
    undefined,
  )
})

test('an ISO media file with a brand other than avif is taken for MP4', () => {
  assert.equal(sniffMediaType(head(SIZE, ascii('ftypavio'))), 'video/mp4')
})

/** An `ftyp` box: the stated size, the major brand, a minor version and the compatible brands, then zeros up to the head length. */
function ftypBox(size: number, major: string, compatible: string[] = []): Uint8Array {
  const bytes = head(
    [(size >>> 24) & 0xff, (size >>> 16) & 0xff, (size >>> 8) & 0xff, size & 0xff],
    ascii('ftyp'),
    ascii(major),
    [0, 0, 0, 0],
    ...compatible.map(ascii),
  )
  return Uint8Array.from({ length: SNIFF_BYTES }, (_, index) => bytes[index] ?? 0)
}

/** A box that states exactly the size of its brands. */
function boxOf(major: string, compatible: string[]): Uint8Array {
  return ftypBox(16 + 4 * compatible.length, major, compatible)
}

const BRAND_CASES: readonly [string, string, string, string[]][] = [
  ['image/avif', 'a major brand of avif', 'avif', []],
  ['image/avif', 'a major brand of avis', 'avis', ['msf1']],
  ['image/avif', 'mif1 with avif among the compatible brands', 'mif1', ['miaf', 'avif']],
  ['image/avif', 'msf1 with avis', 'msf1', ['avis']],
  ['image/avif', 'mif1 with avif and heic', 'mif1', ['heic', 'avif']],
  ['image/heic', 'mif1 with heic only', 'mif1', ['heic']],
  ['image/heic', 'mif1 with heix', 'mif1', ['mif1', 'heix']],
  ['image/heic', 'msf1 with hevc', 'msf1', ['hevc']],
  ['image/heic', 'a major brand of heic', 'heic', ['mif1']],
  ['image/heic', 'a major brand of heix', 'heix', []],
  ['image/heic', 'a major brand of hevc', 'hevc', []],
  ['video/mp4', 'isom with isom and mp42', 'isom', ['isom', 'mp42']],
  ['video/mp4', 'mif1 with no image brand', 'mif1', ['miaf', 'mp42']],
  ['video/mp4', 'isom that lists avif, which is still a video file', 'isom', ['avif']],
  ['video/mp4', 'isom that lists heic', 'isom', ['heic']],
  ['video/mp4', 'a brand of upper case letters', 'MIF1', ['AVIF']],
]
for (const [mediaType, name, major, compatible] of BRAND_CASES) {
  test(`${name} is ${mediaType}`, () => {
    assert.equal(sniffMediaType(boxOf(major, compatible)), mediaType)
  })
}

test('a brand that ends exactly at the end of the head is read, and one past it is not', () => {
  // 16 bytes of fields and twelve brands fill the head.
  const fillerBrands = Array.from({ length: 11 }, () => 'miaf')
  const atEnd = ftypBox(SNIFF_BYTES, 'mif1', [...fillerBrands, 'avif'])
  assert.equal(String.fromCharCode(...atEnd.subarray(SNIFF_BYTES - 4)), 'avif')
  assert.equal(sniffMediaType(atEnd), 'image/avif')

  const pastEnd = new Uint8Array(SNIFF_BYTES + 4)
  pastEnd.set(ftypBox(SNIFF_BYTES + 4, 'mif1', [...fillerBrands, 'miaf']))
  pastEnd.set(ascii('avif'), SNIFF_BYTES)
  assert.equal(sniffMediaType(pastEnd), 'video/mp4')
})

test('a brand after the stated end of the box is not read', () => {
  assert.equal(sniffMediaType(ftypBox(20, 'mif1', ['miaf', 'avif'])), 'video/mp4')
  assert.equal(sniffMediaType(ftypBox(22, 'mif1', ['miaf', 'avif'])), 'video/mp4')
  assert.equal(sniffMediaType(ftypBox(24, 'mif1', ['miaf', 'avif'])), 'image/avif')
})

test('a box size that cannot be trusted leaves the head to decide, and nothing throws', () => {
  for (const size of [0, 1, 2, 8, 15, SNIFF_BYTES + 1, 0x7fffffff, 0xfffffffe, 0xffffffff]) {
    assert.equal(sniffMediaType(ftypBox(size, 'mif1', ['avif'])), 'image/avif', `size ${size}`)
    assert.equal(sniffMediaType(ftypBox(size, 'isom', ['mp42'])), 'video/mp4', `size ${size}`)
    assert.equal(sniffMediaType(ftypBox(size, 'mif1', ['heic'])), 'image/heic', `size ${size}`)
  }
})

test('a size that spells another signature does not change the type of an ftyp box', () => {
  for (const sizeBytes of [
    [0, 1, 0, 0],
    ascii('OggS'),
    ascii('wOFF'),
    ascii('true'),
    ascii('OTTO'),
  ]) {
    const box = ftypBox(0, 'isom', ['mp42'])
    box.set(sizeBytes)
    assert.equal(sniffMediaType(box), 'video/mp4', String(sizeBytes))
  }
})

test('the minor version is not a compatible brand', () => {
  const box = ftypBox(20, 'mif1', ['miaf'])
  box.set(ascii('avif'), 12)
  assert.equal(sniffMediaType(box), 'video/mp4')
})

test('a box of 16 bytes has no compatible brands', () => {
  assert.equal(sniffMediaType(ftypBox(16, 'mif1', ['avif'])), 'video/mp4')
})

test('a head that ends inside an ftyp box is read as far as it goes, at every length', () => {
  const full = boxOf('mif1', ['miaf', 'avif', 'mp42'])
  const FTYP_PREFIX_LENGTH = 8
  const AVIF_BRAND_END = 24
  for (let length = 0; length <= full.length; length += 1) {
    const result = sniffMediaType(full.subarray(0, length))
    const expected =
      length < FTYP_PREFIX_LENGTH ? undefined : length < AVIF_BRAND_END ? 'video/mp4' : 'image/avif'
    assert.equal(result, expected, `length ${length}`)
  }
})

test('a view into a larger buffer is read from its own start', () => {
  const box = boxOf('mif1', ['avif'])
  // The bytes before the view state a size of 16, which would hide the brand if they were read.
  const buffer = new Uint8Array(box.length + 7)
  buffer.set([0, 0, 0, 16], 0)
  buffer.set(box, 4)
  assert.equal(sniffMediaType(buffer.subarray(4, 4 + box.length)), 'image/avif')
  assert.equal(sniffMediaType(Buffer.from(box)), 'image/avif')
})

test('bytes after the first SNIFF_BYTES are never read', () => {
  const longer = new Uint8Array(SNIFF_BYTES + 8)
  longer.set(ftypBox(0xffffffff, 'mif1', ['miaf']))
  longer.set(ascii('avif'), SNIFF_BYTES)
  assert.equal(sniffMediaType(longer), 'video/mp4')
})

test('an MPEG frame sync needs a real version and layer', () => {
  assert.equal(sniffMediaType(head([0xff, 0xf1, 0x50, 0x80])), undefined, 'AAC in ADTS: layer 0')
  assert.equal(sniffMediaType(head([0xff, 0xeb, 0x90, 0x00])), undefined, 'reserved version')
  assert.equal(sniffMediaType(head([0xff, 0xc0, 0x90, 0x00])), undefined, 'sync bits missing')
  assert.equal(sniffMediaType(head([0xfe, 0xfb, 0x90, 0x00])), undefined, 'first byte not 0xff')
})

test('HTML saved as UTF-16 with a byte order mark is not audio', () => {
  const utf16 = (markup: string) =>
    Uint8Array.of(
      0xff,
      0xfe,
      ...Array.from(markup, (character) => [character.charCodeAt(0), 0]).flat(),
    )
  assert.equal(sniffMediaType(utf16('<html></html>')), undefined)
  assert.equal(sniffMediaType(utf16('<svg/>')), undefined)
  for (const text of ['\n<html>', ' <svg/>', '\t<p>', 'hello']) {
    assert.equal(sniffMediaType(utf16(text)), undefined, JSON.stringify(text))
  }
  assert.equal(sniffMediaType(head([0xff, 0xff, 0xff, 0xff])), undefined)
  assert.equal(sniffMediaType(head([0xff, 0xfb, 0xf0, 0x00])), undefined, 'bitrate index 15')
  assert.equal(sniffMediaType(head([0xff, 0xfb, 0x9c, 0x00])), undefined, 'sample rate index 3')
})

test('one byte off each signature gives no type', () => {
  for (const [mediaType, bytes] of SIGNATURES) {
    // The first four bytes of an ISO media file are a size, and an MPEG frame has its own tests.
    if (['video/mp4', 'image/avif', 'audio/mpeg'].includes(mediaType)) continue
    const damaged = bytes.slice()
    damaged[0] = (damaged[0] as number) ^ 0x01
    assert.equal(sniffMediaType(damaged), undefined, mediaType)
  }
})
