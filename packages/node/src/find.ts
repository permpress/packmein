import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { PackmeinError } from '@packmein/cdp'

const MACOS_APPLICATIONS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
]
const LINUX_COMMANDS = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']
const LINUX_FIXED_DIRECTORIES = ['/usr/bin', '/snap/bin']

export interface FindChromeOptions {
  /** A browser to use instead of searching. It must exist and be executable. */
  browser?: string | undefined
}

/** The paths `findChrome` tries, in order. A seam for tests. */
export function candidateBrowserPaths(
  searchPath: string = process.env.PATH ?? '',
  applications: string[] = MACOS_APPLICATIONS,
): string[] {
  const directories = [
    ...searchPath.split(delimiter).filter(isAbsolute),
    ...LINUX_FIXED_DIRECTORIES,
  ]
  const unique = [...new Set(directories)]
  return [
    ...applications,
    ...unique.flatMap((dir) => LINUX_COMMANDS.map((name) => join(dir, name))),
  ]
}

async function isExecutableFile(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false
    await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * The path of an installed Chromium browser. Nothing is downloaded. Windows is not supported: no
 * test runs there, and its processes have no group to end.
 */
export async function findChrome(
  options: FindChromeOptions = {},
  places: string[] = candidateBrowserPaths(),
): Promise<string> {
  if (process.platform === 'win32') {
    throw new PackmeinError('NO_BROWSER', 'Windows is not supported yet: no test runs there')
  }
  if (typeof options !== 'object' || options === null) {
    throw new PackmeinError('INVALID_INPUT', 'the options must be an object')
  }
  const { browser } = options
  if (browser !== undefined) {
    if (typeof browser !== 'string' || browser === '') {
      throw new PackmeinError('INVALID_INPUT', 'browser must be the path of an executable file')
    }
    // An absolute path, so that the file that is checked is the file that runs.
    const absolute = resolve(browser)
    if (await isExecutableFile(absolute)) return absolute
    throw new PackmeinError('NO_BROWSER', `${browser} does not exist or is not an executable file`)
  }
  for (const place of places) {
    if (await isExecutableFile(place)) return place
  }
  throw new PackmeinError(
    'NO_BROWSER',
    `No Chromium browser was found. Looked at: ${places.join(', ')}. Install Google Chrome or Chromium, or name one with the browser option.`,
  )
}
