import { randomBytes } from 'node:crypto'
import type { Stats } from 'node:fs'
import { type FileHandle, lstat, open, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { Writable } from 'node:stream'
import { PackmeinError, type Sink } from '@packmein/cdp'

/** A sink whose output counts only once the caller says the run succeeded. */
export interface FileSink extends Sink {
  /**
   * Puts the written bytes at the path, replacing what was there, with mode 0600. Call it after
   * `pack` returns. With nothing written, it makes an empty file.
   */
  close(): Promise<void>
  /** Removes what was written. Safe to call at any time and more than once. */
  discard(): Promise<void>
}

/** A sink that holds an error listener on its stream until `detach()`. */
export interface StreamSink extends Sink {
  /** Removes the sink's error listener, so the stream's own error handling is the host's again. */
  detach(): void
}

async function statOrUndefined(
  path: string,
  statPath: typeof stat | typeof lstat,
): Promise<Stats | undefined> {
  try {
    return await statPath(path)
  } catch {
    return undefined
  }
}

/** Writes every byte; one `write` call may take only part of them. */
async function writeFully(file: FileHandle, bytes: Uint8Array): Promise<void> {
  let written = 0
  while (written < bytes.length) {
    const { bytesWritten } = await file.write(bytes, written, bytes.length - written)
    written += bytesWritten
  }
}

/**
 * Writes the packed file to `path` without ever leaving a half-written file there. The bytes go to
 * a `.partial` file in the same folder, and `close()` renames it over `path`. A symbolic link at
 * `path` is replaced by the new file, and its target is left alone. The partial file is made at the
 * first write, so a run that fails verification leaves nothing behind.
 */
export async function fileSink(path: string): Promise<FileSink> {
  const folder = dirname(path)
  if ((await statOrUndefined(folder, stat))?.isDirectory() !== true) {
    throw new PackmeinError(
      'INVALID_INPUT',
      `the folder of the output file "${path}" does not exist`,
    )
  }
  // lstat, so that a link to a directory counts as a link, which the rename replaces.
  if ((await statOrUndefined(path, lstat))?.isDirectory() === true) {
    throw new PackmeinError('INVALID_INPUT', `the output path "${path}" is a directory`)
  }

  const partialPath = join(folder, `${basename(path)}.${randomBytes(6).toString('hex')}.partial`)
  let opening: Promise<FileHandle> | undefined
  // Set when `close` starts, and by `discard` and a failed write: the sink takes no more writes.
  let isDone = false

  function requireNotDone(): void {
    if (isDone) {
      throw new PackmeinError('INVALID_INPUT', `the sink for "${path}" is closed or discarded`)
    }
  }

  async function removePartial(): Promise<void> {
    isDone = true
    await (await opening?.catch(() => undefined))?.close().catch(() => undefined)
    opening = undefined
    await rm(partialPath, { force: true })
  }

  function openPartial(): Promise<FileHandle> {
    opening ??= open(partialPath, 'wx', 0o600)
    return opening
  }

  // Node's own message can include the path, never the bytes, so it is safe to pass on.
  function fileError(action: string, error: unknown): PackmeinError {
    return new PackmeinError('INVALID_INPUT', `could not ${action} "${path}": ${String(error)}`, {
      cause: error,
    })
  }

  return {
    async write(bytes) {
      requireNotDone()
      try {
        await writeFully(await openPartial(), bytes)
      } catch (error) {
        await removePartial()
        throw fileError('write', error)
      }
    },
    async close() {
      requireNotDone()
      isDone = true
      try {
        const file = await openPartial()
        await file.sync()
        await file.close()
        opening = undefined
        await rename(partialPath, path)
      } catch (error) {
        await removePartial()
        throw fileError('finish', error)
      }
    },
    discard: removePartial,
  }
}

function streamFailure(error: Error | undefined): PackmeinError {
  const reason = error === undefined ? 'the stream closed' : error.message
  return new PackmeinError('INVALID_INPUT', `could not write the output stream: ${reason}`, {
    cause: error,
  })
}

/**
 * Writes the packed file to a stream such as standard output. Each write finishes only when the
 * stream has taken the bytes, so a slow reader slows the run and memory stays flat. The stream is
 * not ended: it may be standard output. A stream that fails, as a closed pipe does, rejects the
 * write, and so does every later one.
 *
 * The sink keeps one error listener, so an error between two writes is not unhandled. Call
 * `detach()` when the run is over, or the listener hides the stream's later errors from the host.
 */
export function streamSink(writable: Writable): StreamSink {
  let failure: Error | undefined
  const recordFailure = (error: Error) => {
    failure ??= error
  }
  writable.on('error', recordFailure)

  return {
    write(bytes) {
      return new Promise<void>((resolve, reject) => {
        if (failure !== undefined || writable.destroyed) {
          reject(streamFailure(failure))
          return
        }
        const onClose = () => finish(new Error('the stream closed'))
        const finish = (error?: Error | null) => {
          writable.off('error', finish)
          writable.off('close', onClose)
          if (error) failure ??= error
          if (failure === undefined) resolve()
          else reject(streamFailure(failure))
        }
        writable.once('error', finish)
        writable.once('close', onClose)
        try {
          writable.write(bytes, finish)
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)))
        }
      })
    },
    detach() {
      writable.off('error', recordFailure)
    },
  }
}
