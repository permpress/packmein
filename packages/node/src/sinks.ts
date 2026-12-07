import { randomBytes } from 'node:crypto'
import { type FileHandle, open, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { Writable } from 'node:stream'
import { PackmeinError, type Sink } from '@packmein/cdp'

/** A sink whose output counts only once the caller says the run succeeded. */
export interface FileSink extends Sink {
  /** Puts the written bytes at the path, replacing what was there. Call it after `pack` returns. */
  close(): Promise<void>
  /** Removes what was written. Safe to call at any time and more than once. */
  discard(): Promise<void>
}

async function statOrUndefined(
  path: string,
): Promise<Awaited<ReturnType<typeof stat>> | undefined> {
  try {
    return await stat(path)
  } catch {
    return undefined
  }
}

function causeText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Writes the packed file to `path` without ever leaving a half-written file there. The bytes go to
 * a `.partial` file in the same folder, and `close()` renames it over `path`. A symbolic link at
 * `path` is replaced by the new file, and its target is left alone. The partial file is made at the
 * first write, so a run that fails verification leaves nothing behind.
 */
export async function fileSink(path: string): Promise<FileSink> {
  const folder = dirname(path)
  if ((await statOrUndefined(folder))?.isDirectory() !== true) {
    throw new PackmeinError(
      'INVALID_INPUT',
      `the folder of the output file "${path}" does not exist`,
    )
  }
  if ((await statOrUndefined(path))?.isDirectory() === true) {
    throw new PackmeinError('INVALID_INPUT', `the output path "${path}" is a directory`)
  }

  const partialPath = join(folder, `${basename(path)}.${randomBytes(6).toString('hex')}.partial`)
  let partial: FileHandle | undefined
  let finished = false

  async function removePartial(): Promise<void> {
    finished = true
    await partial?.close().catch(() => undefined)
    partial = undefined
    await rm(partialPath, { force: true })
  }

  async function openPartial(): Promise<FileHandle> {
    if (finished) {
      throw new PackmeinError('INVALID_INPUT', `the sink for "${path}" is closed or discarded`)
    }
    partial ??= await open(partialPath, 'wx', 0o600)
    return partial
  }

  // Node's own message can include the path, never the bytes, so it is safe to pass on.
  async function failed(action: string, error: unknown): Promise<never> {
    await removePartial()
    throw new PackmeinError('INVALID_INPUT', `could not ${action} "${path}": ${causeText(error)}`, {
      cause: error,
    })
  }

  return {
    async write(bytes) {
      try {
        await (await openPartial()).write(bytes)
      } catch (error) {
        if (error instanceof PackmeinError) throw error
        return failed('write', error)
      }
    },
    async close() {
      try {
        const file = await openPartial()
        await file.sync()
        await file.close()
        partial = undefined
        await rename(partialPath, path)
        finished = true
      } catch (error) {
        if (error instanceof PackmeinError) throw error
        return failed('finish', error)
      }
    },
    discard: removePartial,
  }
}

/**
 * Writes the packed file to a stream such as standard output. Each write finishes only when the
 * stream has taken the bytes, so a slow reader slows the run and memory stays flat. The stream is
 * not ended: it may be standard output. A stream that fails, as a closed pipe does, rejects the
 * write, and so does every later one.
 */
export function streamSink(writable: Writable): Sink {
  let failure: Error | undefined
  // The listener stays for the sink's life, so an error between writes never goes unhandled.
  writable.on('error', (error) => {
    failure ??= error
  })

  return {
    write(bytes) {
      return new Promise<void>((resolve, reject) => {
        if (failure !== undefined || writable.destroyed) {
          reject(streamFailure(failure))
          return
        }
        const stop = () => reject(streamFailure(failure))
        const settle = (error?: Error | null) => {
          writable.off('error', stop)
          writable.off('close', stop)
          if (error) failure ??= error
          if (failure === undefined) resolve()
          else reject(streamFailure(failure))
        }
        writable.once('error', stop)
        writable.once('close', stop)
        writable.write(bytes, settle)
      })
    },
  }
}

function streamFailure(error: Error | undefined): PackmeinError {
  const reason = error === undefined ? 'the stream closed' : error.message
  return new PackmeinError('INVALID_INPUT', `could not write the output stream: ${reason}`, {
    cause: error,
  })
}
