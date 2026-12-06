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

test('only the first 16 bytes are read', () => {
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
