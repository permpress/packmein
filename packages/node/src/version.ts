import { execFile } from 'node:child_process'
import { PackmeinError } from '@packmein/cdp'

/**
 * The major version of the Chrome that CI runs, and the oldest that is promised to work. Older
 * versions may work and are not tested. Raise it when a capture method needs a newer Chrome and
 * when CI moves to one. Chrome's rule that a default profile cannot be driven (since 136) is a
 * separate fact: this launcher always uses a profile of its own.
 */
export const MIN_CHROME_MAJOR = 158

const VERSION_TIME_LIMIT_MS = 10_000
/** `<name> <major>.<minor>.<build>.<patch>`, as in "Google Chrome 158.0.8127.108". */
const VERSION_LINE = /^(\S.*?) (\d+)\.(\d+)\.(\d+)\.(\d+)(?:\s|$)/

export interface ChromeVersion {
  /** For example "Google Chrome". */
  name: string
  major: number
  /** For example "158.0.8127.108". */
  full: string
}

/** What `--version` printed, read as a Chromium version, or `undefined` when it is none. */
export function parseVersionLine(output: string): ChromeVersion | undefined {
  const match = VERSION_LINE.exec(output.trim())
  if (!match) return undefined
  const [, name = '', major = '', ...rest] = match
  return { name, major: Number(major), full: [major, ...rest].join('.') }
}

/** Runs `<path> --version` with a minimal environment and reads the answer. */
export async function chromeVersion(path: string): Promise<ChromeVersion> {
  const output = await new Promise<string>((resolve, reject) => {
    execFile(
      path,
      ['--version'],
      {
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
        timeout: VERSION_TIME_LIMIT_MS,
        killSignal: 'SIGKILL',
        maxBuffer: 64 * 1024,
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    )
  }).catch((cause: unknown) => {
    throw new PackmeinError('NO_BROWSER', `${path} --version did not answer: ${cause}`, { cause })
  })
  const version = parseVersionLine(output)
  if (!version) {
    throw new PackmeinError(
      'NO_BROWSER',
      `${path} is not a Chromium browser: --version printed ${JSON.stringify(output.slice(0, 200))}`,
    )
  }
  return version
}
