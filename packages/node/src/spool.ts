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
}

function requireMaxBytes(maxBytes: number): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new PackmeinError(
      'INVALID_INPUT',
      `maxBytes must be a whole number of bytes, not ${String(maxBytes)}`,
    )
  }
}

/**
 * A spool that keeps each resource in a file of its own, so a large page does not live in memory.
 * It makes a folder (mode 0700) under `directory`; `release()` removes the folder and everything
 * in it. Resource handles never become file names, because a handle comes from the page's capture.
 */
export async function fileSpool(
  directory: string,
  { maxBytes = DEFAULT_SPOOL_MAX_BYTES }: FileSpoolOptions = {},
): Promise<Spool> {
  requireMaxBytes(maxBytes)
  const folder = await mkdtemp(join(directory, 'packmein-spool-'))
  const resources = new Map<string, SpooledResource>()
  let heldBytes = 0
  let fileCount = 0
  let releasing: Promise<void> | undefined

  function forget(handle: string): void {
    const resource = resources.get(handle)
    if (resource === undefined) return
    resources.delete(handle)
    for (const length of resource.chunkLengths) heldBytes -= length
  }

  return {
    async write(handle, index, data) {
      if (releasing !== undefined) {
        throw new PackmeinError('INVALID_INPUT', 'the spool was released and takes no more chunks')
      }
      let resource = resources.get(handle)
      const chunksSoFar = resource?.chunkLengths.length ?? 0
      if (index !== chunksSoFar) {
        throw new PackmeinError(
          'INVALID_INPUT',
          `chunk ${index} of resource "${handle}" arrived after ${chunksSoFar} chunks`,
        )
      }
      if (heldBytes + data.length > maxBytes) {
        throw new PackmeinError(
          'INVALID_INPUT',
          `the spool would hold ${heldBytes + data.length} bytes, over its limit of ${maxBytes} bytes`,
        )
      }
      if (resource === undefined) {
        fileCount += 1
        resource = { path: join(folder, `resource-${fileCount}`), chunkLengths: [] }
        resources.set(handle, resource)
      }
      try {
        await appendFile(resource.path, data, { mode: 0o600 })
      } catch (error) {
        // A failed append can leave part of the chunk in the file, so the resource is dropped
        // whole instead of being read back misaligned.
        forget(handle)
        await rm(resource.path, { force: true })
        throw error
      }
      resource.chunkLengths.push(data.length)
      heldBytes += data.length
    },
    async *read(handle) {
      const resource = resources.get(handle)
      if (resource === undefined) return
      const file = await open(resource.path, 'r')
      try {
        for (const length of resource.chunkLengths) {
          const chunk = new Uint8Array(length)
          const { bytesRead } = await file.read(chunk, 0, length, null)
          if (bytesRead !== length) {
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
    async discard(handle) {
      const resource = resources.get(handle)
      forget(handle)
      if (resource !== undefined) await rm(resource.path, { force: true })
    },
    release() {
      releasing ??= rm(folder, { recursive: true, force: true }).then(() => {
        resources.clear()
        heldBytes = 0
      })
      return releasing
    },
  }
}
