import { sniffIsoMediaType } from './iso-brands.ts'

/** The bytes `sniffMediaType` reads: room for the 12-byte signatures and for twelve brands of an `ftyp` box. */
export const SNIFF_BYTES = 64

/** Bytes to match, with `undefined` for a byte that may be anything. */
type Signature = readonly (number | undefined)[]

function ascii(text: string): number[] {
  return Array.from(text, (character) => character.charCodeAt(0))
}

const ANY_FOUR_BYTES: Signature = [undefined, undefined, undefined, undefined]

const SIGNATURES: readonly { mediaType: string; signature: Signature }[] = [
  { mediaType: 'image/png', signature: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mediaType: 'image/jpeg', signature: [0xff, 0xd8, 0xff] },
  { mediaType: 'image/gif', signature: ascii('GIF87a') },
  { mediaType: 'image/gif', signature: ascii('GIF89a') },
  { mediaType: 'image/webp', signature: [...ascii('RIFF'), ...ANY_FOUR_BYTES, ...ascii('WEBP')] },
  { mediaType: 'audio/ogg', signature: ascii('OggS') },
  { mediaType: 'audio/wav', signature: [...ascii('RIFF'), ...ANY_FOUR_BYTES, ...ascii('WAVE')] },
  { mediaType: 'video/webm', signature: [0x1a, 0x45, 0xdf, 0xa3] },
  { mediaType: 'audio/mpeg', signature: ascii('ID3') },
  { mediaType: 'font/woff2', signature: ascii('wOF2') },
  { mediaType: 'font/woff', signature: ascii('wOFF') },
  { mediaType: 'font/ttf', signature: [0x00, 0x01, 0x00, 0x00] },
  { mediaType: 'font/ttf', signature: ascii('true') },
  { mediaType: 'font/otf', signature: ascii('OTTO') },
]

function startsWith(head: Uint8Array, signature: Signature): boolean {
  return signature.every((byte, index) => byte === undefined || head[index] === byte)
}

/**
 * An MPEG audio frame starts with eleven set bits, then a version, a layer, a bitrate and a sample
 * rate that are not the reserved values. The layer check keeps AAC in ADTS framing (layer 0) out.
 */
function isMpegFrameHeader(head: Uint8Array): boolean {
  const [first, second, third] = head
  if (first !== 0xff || second === undefined || third === undefined) return false
  if ((second & 0xe0) !== 0xe0) return false
  const version = (second >> 3) & 0b11
  const layer = (second >> 1) & 0b11
  const bitrateIndex = third >> 4
  const sampleRateIndex = (third >> 2) & 0b11
  // Index values of all ones, and of 11 for the rate, are reserved: UTF-16 text such as `FF FE 3C 00` has them.
  // Layer I (0b11) is left out as well: it is rare, and a UTF-16 byte order mark, `FF FE`, would match it.
  return (
    version !== 0b01 &&
    layer !== 0b00 &&
    layer !== 0b11 &&
    bitrateIndex !== 0b1111 &&
    sampleRateIndex !== 0b11
  )
}

/**
 * The media type that the first bytes of a resource show, or `undefined` for anything that is
 * not an image, a playable file or a font that packmein knows. Only the first `SNIFF_BYTES`
 * bytes are read. A signature says how a file starts, not that a decoder can read it safely.
 */
export function sniffMediaType(givenHead: Uint8Array): string | undefined {
  // A caller may pass more than `SNIFF_BYTES`; later bytes must never change the answer.
  const head = givenHead.subarray(0, SNIFF_BYTES)
  // First: the four size bytes of an `ftyp` box may spell the start of another signature.
  const isoType = sniffIsoMediaType(head)
  if (isoType) return isoType
  const known = SIGNATURES.find(({ signature }) => startsWith(head, signature))
  if (known) return known.mediaType
  return isMpegFrameHeader(head) ? 'audio/mpeg' : undefined
}
