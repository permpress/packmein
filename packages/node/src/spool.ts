import { appendFile, mkdtemp, open, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { PackmeinError, type Spool } from '@packmein/cdp'

/** The host's own bound on a spool (D77). `limits.totalBytes` counts embedded bytes only (D26). */
export const DEFAULT_SPOOL_MAX_BYTES = 4 * 1024 ** 3

export interface FileSpoolOptions {
  /** The most bytes the spool holds at once. A write past it fails with `INVALID_INPUT`. */
  maxBytes?: number
}

/** The file of one resource and the length of each chunk written to it, so reads give the same chunks. */
interface SpooledResource {
  path: string
  chunkLengths: number[]
  /** The last append of this resource, so that the next one starts after it: file order is chunk order. */
  lastAppend: Promise<unknown>
}

function requireMaxBytes(maxBytes: number): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new PackmeinError(
      'INVALID_INPUT',
      `maxBytes must be a whole number of bytes, not ${String(maxBytes)}`,
    )
  }
}

function sumOf(lengths: readonly number[]): number {
  return lengths.reduce((total, length) => total + length, 0)
}

/** Reads until `chunk` is full; a single read may return less than was asked. */
async function readFully(
  file: Awaited<ReturnType<typeof open>>,
  chunk: Uint8Array,
): Promise<number> {
  let filled = 0
  while (filled < chunk.length) {
    const { bytesRead } = await file.read(chunk, filled, chunk.length - filled, null)
    if (bytesRead === 0) break
    filled += bytesRead
  }
  return filled
}

/**
 * A spool that keeps each resource in a file of its own, so a large page does not live in memory.
 * It makes a folder (mode 0700) under `directory`; `release()` removes the folder and everything
 * in it. Resource handles never become file names, because a handle comes from the page's capture.
 *
 * A write counts its bytes before it starts, so two writes in flight cannot pass `maxBytes`
 * together, and a `discard` or `release` that arrives meanwhile takes those bytes back.
 */
export async function fileSpool(
  directory: string,
  { maxBytes = DEFAULT_SPOOL_MAX_BYTES }: FileSpoolOptions = {},
): Promise<Spool> {
  requireMaxBytes(maxBytes)
  const folder = await mkdtemp(join(directory, 'packmein-spool-'))
  const resources = new Map<string, SpooledResource>()
  const writesInFlight = new Set<Promise<unknown>>()
  let heldBytes = 0
  let lastFileNumber = 0
  let isReleased = false
  let removal: Promise<void> | undefined

  /** Forgets the resource, gives its bytes back to the bound and removes its file. */
  async function drop(handle: string): Promise<void> {
    const resource = resources.get(handle)
    if (resource === undefined) return
    resources.delete(handle)
    heldBytes -= sumOf(resource.chunkLengths)
    await rm(resource.path, { force: true })
  }

  async function appendChunk(handle: string, resource: SpooledResource, data: Uint8Array) {
    await resource.lastAppend.catch(() => undefined)
    try {
      await appendFile(resource.path, data, { mode: 0o600 })
    } catch (error) {
      // A failed append can leave part of the chunk in the file, so the whole resource goes
      // instead of being read back misaligned.
      if (resources.get(handle) === resource) await drop(handle)
      throw new PackmeinError('INVALID_INPUT', `could not write the spool: ${String(error)}`, {
        cause: error,
      })
    }
    // A discard or release that came while the append ran has already taken the bytes back.
    if (resources.get(handle) !== resource) await rm(resource.path, { force: true })
  }

  return {
    async write(handle, index, data) {
      if (isReleased) {
        throw new PackmeinError('INVALID_INPUT', 'the spool was released and takes no more chunks')
      }
      let resource = resources.get(handle)
      const chunksSoFar = resource?.chunkLengths.length ?? 0
      if (index !== chunksSoFar) {
        throw new PackmeinError(
          'INVALID_INPUT',
          `chunk ${index} of resource "${String(handle)}" arrived after ${chunksSoFar} chunks`,
        )
      }
      if (heldBytes + data.length > maxBytes) {
        throw new PackmeinError(
          'INVALID_INPUT',
          `the spool would hold ${heldBytes + data.length} bytes, over its limit of ${maxBytes} bytes`,
        )
      }
      if (resource === undefined) {
        lastFileNumber += 1
        resource = {
          path: join(folder, `resource-${lastFileNumber}`),
          chunkLengths: [],
          lastAppend: Promise.resolve(),
        }
        resources.set(handle, resource)
      }
      resource.chunkLengths.push(data.length)
      heldBytes += data.length

      const appended = appendChunk(handle, resource, data)
      resource.lastAppend = appended
      writesInFlight.add(appended)
      try {
        await appended
      } finally {
        writesInFlight.delete(appended)
      }
    },
    async *read(handle) {
      const resource = resources.get(handle)
      if (resource === undefined) return
      const file = await open(resource.path, 'r').catch((error: unknown) => {
        throw new PackmeinError('INVALID_INPUT', `could not read the spool: ${String(error)}`, {
          cause: error,
        })
      })
      try {
        for (const length of resource.chunkLengths) {
          const chunk = new Uint8Array(length)
          if ((await readFully(file, chunk)) !== length) {
            throw new PackmeinError(
              'INVALID_INPUT',
              `resource "${handle}" is shorter on disk than written`,
            )
          }
          yield chunk
        }
      } finally {
        await file.close()
      }
    },
    discard: drop,
    release() {
      isReleased = true
      resources.clear()
      heldBytes = 0
      // Removing the folder while an append runs can fail or leave the new file behind. A failed
      // removal can be tried again by calling `release()` again; the spool stays closed.
      removal ??= Promise.allSettled([...writesInFlight])
        .then(() => rm(folder, { recursive: true, force: true }))
        .catch((error: unknown) => {
          removal = undefined
          throw new PackmeinError(
            'INVALID_INPUT',
            `could not remove the spool folder "${folder}"`,
            {
              cause: error,
            },
          )
        })
      return removal
    },
  }
}
