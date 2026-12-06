import type {
  CaptureItem,
  FrameRecord,
  NodeOp,
  PackOptions,
  ResourceRecord,
  Sink,
  Spool,
  Verifier,
} from '../src/index.ts'
import { memorySpool, RECORD_LIMITS } from '../src/index.ts'
import { build, h, type Piece, type PieceElement } from './helpers.ts'

export const TOP: FrameRecord = {
  kind: 'frame',
  frame: 0,
  url: 'https://example.test/',
  compatMode: 'standards',
}

export function pageOf(...body: Piece[]): PieceElement {
  return h('html', {}, h('head', {}), h('body', {}, ...body))
}

export function nodesItems(ops: NodeOp[], frame = 0): CaptureItem[] {
  const items: CaptureItem[] = []
  for (let start = 0; start < ops.length; start += RECORD_LIMITS.opsPerBatch) {
    items.push({ kind: 'nodes', frame, ops: ops.slice(start, start + RECORD_LIMITS.opsPerBatch) })
  }
  return items
}

export function pageItems(page: PieceElement): CaptureItem[] {
  return [TOP, ...nodesItems(build(page))]
}

export function resourceHeader(
  handle: string,
  extra: Partial<ResourceRecord> = {},
): ResourceRecord {
  return {
    kind: 'resource',
    handle,
    url: `https://example.test/${handle}`,
    status: 'loaded',
    mediaType: 'image/png',
    ...extra,
  }
}

/** A resource record followed by its chunks, each `chunkSize` bytes long except the last. */
export function resourceItems(
  handle: string,
  bytes: Uint8Array,
  chunkSize: number = RECORD_LIMITS.chunkBytes,
  extra: Partial<ResourceRecord> = {},
): CaptureItem[] {
  const items: CaptureItem[] = [resourceHeader(handle, extra)]
  let index = 0
  for (let start = 0; start < bytes.length || index === 0; start += chunkSize) {
    items.push({
      kind: 'chunk',
      handle,
      index,
      data: bytes.slice(start, start + chunkSize),
      last: start + chunkSize >= bytes.length,
    })
    index += 1
  }
  return items
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/**
 * Deterministic bytes that are not all alike. They start with as much of a PNG signature (8 bytes)
 * as fit, so the packer takes any resource of 8 bytes or more for an image.
 */
export function sampleBytes(length: number): Uint8Array {
  const bytes = Uint8Array.from({ length }, (_, index) => (index * 31 + 7) % 256)
  bytes.set(PNG_SIGNATURE.slice(0, length))
  return bytes
}

/** `length` bytes of zeros that start like a PNG file. */
export function zeroedImageBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  bytes.set(PNG_SIGNATURE.slice(0, length))
  return bytes
}

const acceptAll: Verifier = async () => ({ ok: true })

export function recordingVerifier(): { verify: Verifier; texts: string[]; calls: () => number } {
  const texts: string[] = []
  const verify: Verifier = async (bytes) => {
    texts.push(new TextDecoder().decode(bytes))
    return { ok: true }
  }
  return { verify, texts, calls: () => texts.length }
}

export function collectingSink(): { sink: Sink; bytes: () => Uint8Array; writes: Uint8Array[] } {
  const writes: Uint8Array[] = []
  return {
    sink: {
      async write(bytes) {
        writes.push(bytes)
      },
    },
    writes,
    bytes: () => Buffer.concat(writes),
  }
}

export interface SpoolCounts {
  writes: number
  reads: number
  discards: string[]
  releases: number
}

/** A spool that counts calls and wraps `memorySpool`. */
export function countingSpool(): { spool: Spool; counts: SpoolCounts } {
  const inner = memorySpool()
  const counts: SpoolCounts = { writes: 0, reads: 0, discards: [], releases: 0 }
  const spool: Spool = {
    async write(handle, index, data) {
      counts.writes += 1
      await inner.write(handle, index, data)
    },
    read(handle) {
      counts.reads += 1
      return inner.read(handle)
    },
    async discard(handle) {
      counts.discards.push(handle)
      await inner.discard(handle)
    },
    async release() {
      counts.releases += 1
      await inner.release()
    },
  }
  return { spool, counts }
}

export function setupFor(sink: Sink, overrides: Partial<PackOptions> = {}): PackOptions {
  return {
    verify: acceptAll,
    sink,
    route: 'test',
    version: '0.0.0-test',
    now: () => new Date('2026-12-05T00:00:00.000Z'),
    ...overrides,
  }
}

export const TOKEN_PATTERN = /pm[0-9a-f]{32}[0-9a-z]{8}/g

/** Standard base64, from the platform and not from the code under test. */
export function platformBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64')
}
