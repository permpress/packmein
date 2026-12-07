// The pixels that Chrome draws of a page at a fixed viewport, read from a live page and from a saved
// file, as the reference that a saved file's appearance is scored against.
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { type LiveOptions, openLivePage } from './open-live.ts'
import { watchIsolated } from './open-offline.ts'
import { decodePng, type Pixels } from './png.ts'

function pixelsOf(screenshot: Buffer | undefined): Pixels {
  if (!screenshot) throw new Error('the page was opened without a screenshot')
  return decodePng(screenshot)
}

/** Whether the image is of one colour, as one is that was taken before anything was drawn. */
function isOneColour({ rgba }: Pixels): boolean {
  for (let at = 4; at < rgba.length; at += 4)
    for (let channel = 0; channel < 4; channel += 1)
      if (rgba[at + channel] !== rgba[channel]) return false
  return true
}

/** The pixels of the live page at `url`, which the browser reaches through `localOrigins` alone. */
export async function readLivePixels(
  url: string,
  localOrigins: readonly string[],
  options: LiveOptions = {},
): Promise<Pixels> {
  const { screenshot } = await openLivePage(url, localOrigins, { ...options, readPixels: true })
  const pixels = pixelsOf(screenshot)
  // A page that reads as blank would make every saved file pass.
  if (isOneColour(pixels)) throw new Error(`the page at ${url} is drawn in one colour`)
  return pixels
}

/** The pixels of the saved file at `path`, opened offline. */
export async function readSavedPixels(
  path: string,
  { tempRoot }: LiveOptions = {},
): Promise<Pixels> {
  const file = resolve(path)
  if (!(await stat(file)).isFile()) throw new Error(`${path} is not a regular file`)
  const { page } = await watchIsolated(pathToFileURL(file).href, {
    tempRoot,
    readPixels: true,
    waitsForSilentConnections: false,
  })
  return pixelsOf(page.screenshot)
}
