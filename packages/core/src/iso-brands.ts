/** An `ftyp` box starts with its size (4 bytes) and `ftyp`, then holds the major brand, the minor version and the compatible brands. */
const MAJOR_BRAND_OFFSET = 8
const FIRST_COMPATIBLE_BRAND_OFFSET = 16
const BRAND_LENGTH = 4

const AVIF_BRANDS: ReadonlySet<string> = new Set(['avif', 'avis'])
const HEIC_BRANDS: ReadonlySet<string> = new Set(['heic', 'heix', 'hevc'])
/** Generic image-file brands: they say "an image", and the compatible brands say which kind. */
const GENERIC_IMAGE_BRANDS: ReadonlySet<string> = new Set(['mif1', 'msf1'])

function startsWithFtyp(head: Uint8Array): boolean {
  return (
    head.length >= MAJOR_BRAND_OFFSET &&
    head[4] === 0x66 &&
    head[5] === 0x74 &&
    head[6] === 0x79 &&
    head[7] === 0x70
  )
}

function brandAt(head: Uint8Array, offset: number): string {
  return String.fromCharCode(...head.subarray(offset, offset + BRAND_LENGTH))
}

/**
 * Where the brand list ends: the box size the file states, or the end of the head. A size of 0
 * (to the end of the file), 1 (a 64-bit size that follows), one below the fixed fields or one past
 * the head cannot be trusted, so the head decides. Nothing is read past the head.
 */
function brandListEnd(head: Uint8Array): number {
  const size = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(0)
  const fixedFieldsEnd = FIRST_COMPATIBLE_BRAND_OFFSET
  return size >= fixedFieldsEnd && size <= head.length ? size : head.length
}

function compatibleBrands(head: Uint8Array): string[] {
  const brands: string[] = []
  const end = brandListEnd(head)
  for (
    let offset = FIRST_COMPATIBLE_BRAND_OFFSET;
    offset + BRAND_LENGTH <= end;
    offset += BRAND_LENGTH
  ) {
    brands.push(brandAt(head, offset))
  }
  return brands
}

/**
 * The type of an ISO base media file, read from the brands of its `ftyp` box: `image/avif` or
 * `image/heic` for a file that is an image, `video/mp4` for any other, `undefined` when the head
 * does not start with an `ftyp` box. A brand that is not in the head is not seen.
 */
export function sniffIsoMediaType(head: Uint8Array): string | undefined {
  if (!startsWithFtyp(head)) return undefined
  if (head.length < MAJOR_BRAND_OFFSET + BRAND_LENGTH) return 'video/mp4'
  const majorBrand = brandAt(head, MAJOR_BRAND_OFFSET)
  if (AVIF_BRANDS.has(majorBrand)) return 'image/avif'
  if (!GENERIC_IMAGE_BRANDS.has(majorBrand) && !HEIC_BRANDS.has(majorBrand)) return 'video/mp4'
  const compatible = compatibleBrands(head)
  if (compatible.some((brand) => AVIF_BRANDS.has(brand))) return 'image/avif'
  if (HEIC_BRANDS.has(majorBrand) || compatible.some((brand) => HEIC_BRANDS.has(brand))) {
    return 'image/heic'
  }
  return 'video/mp4'
}
