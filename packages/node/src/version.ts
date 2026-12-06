import { spawn } from 'node:child_process'
import { PackmeinError } from '@packmein/cdp'

/**
 * The major version of the Chrome that CI runs, and the oldest that is promised to work. Older
 * versions may work and are not tested. Raise it when a capture method needs a newer Chrome and
 * when CI moves to one. Chrome's rule that a default profile cannot be driven (since 136) is a
 * separate fact: this launcher always uses a profile of its own.
 */
export const MIN_CHROME_MAJOR = 158

const VERSION_TIME_LIMIT_MS = 10_000
/** A real answer is one short line. */
const MAX_OUTPUT_BYTES = 64 * 1024
/** `<name> <major>.<minor>.<build>.<patch>`, as in "Google Chrome 158.0.8127.108". */
/** `<name>/<major>.<minor>.<build>.<patch>`, as in the "Chrome/158.0.8127.108" of `Browser.getVersion`. */
const PRODUCT = /^([^/\s]+)\/(\d+)\.(\d+)\.(\d+)\.(\d+)$/
const VERSION_LINE = /^(\S.*?) (\d+)\.(\d+)\.(\d+)\.(\d+)(?:\s|$)/

export interface ChromeVersion {
  /** What the source calls it: "Google Chrome" from `--version`, "Chrome" or "HeadlessChrome" from `Browser.getVersion`. */
  name: string
  major: number
  /** For example "158.0.8127.108". */
  full: string
}

/** What `--version` printed, read as a Chromium version, or `undefined` when it is none. */
export function parseVersionLine(output: string): ChromeVersion | undefined {
  return versionOf(VERSION_LINE.exec(output.trim()))
}

/** The name and the four numbers of a match of `VERSION_LINE` or `PRODUCT`. */
function versionOf(match: RegExpExecArray | null): ChromeVersion | undefined {
  if (!match) return undefined
  const [, name = '', major = '', ...rest] = match
  return { name, major: Number(major), full: [major, ...rest].join('.') }
}

/** Kills the process group of a child that was spawned detached; a group already gone is fine. */
function killGroupQuietly(leader: number | undefined): void {
  if (leader === undefined) return
  try {
    process.kill(-leader, 'SIGKILL')
  } catch {
    // Nothing is left in the group.
  }
}

/**
 * What `<path> --version` prints. The program runs in a group of its own, so that the limit also
 * ends a wrapper script's children, which would otherwise keep the output open.
 */
function readVersionOutput(path: string, timeLimitMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(path, ['--version'], {
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      // No HOME: Chrome would create folders under it, even to print its version.
      env: { PATH: process.env.PATH || '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
    })
    const pieces: Buffer[] = []
    let bytes = 0
    let timer: NodeJS.Timeout | undefined
    let settled = false
    // The group is signalled once: after that its id may belong to another group.
    const settle = (outcome: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      killGroupQuietly(child.pid)
      outcome()
    }
    const fail = (why: string) => settle(() => reject(new Error(why)))
    child.stdout?.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > MAX_OUTPUT_BYTES) fail('it printed too much')
      else pieces.push(chunk)
    })
    child.on('error', (error) => fail(error.message))
    child.on('close', (code, signal) => {
      if (code === 0) settle(() => resolve(Buffer.concat(pieces).toString('utf8')))
      else fail(`it exited with ${signal ?? code}`)
    })
    timer = setTimeout(() => fail(`no answer within ${timeLimitMs} ms`), timeLimitMs)
  })
}

/**
 * Runs `<path> --version` with a minimal environment and reads the answer. `timeLimitMs` is for
 * tests; the limit is 10 seconds.
 */
export async function chromeVersion(
  path: string,
  timeLimitMs: number = VERSION_TIME_LIMIT_MS,
): Promise<ChromeVersion> {
  const output = await readVersionOutput(path, timeLimitMs).catch((cause: unknown) => {
    throw new PackmeinError(
      'NO_BROWSER',
      `${path} --version failed: ${cause instanceof Error ? cause.message : cause}`,
      {
        cause,
      },
    )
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

/** Throws `NO_BROWSER` naming `subject`, the browser's version and the floor when it is below it. */
export function requireSupportedVersion(subject: string, version: ChromeVersion): void {
  if (version.major >= MIN_CHROME_MAJOR) return
  throw new PackmeinError(
    'NO_BROWSER',
    `${subject} is ${version.name} ${version.full}; version ${MIN_CHROME_MAJOR} or newer is needed`,
  )
}

/** The version that a browser's `product` names, or `undefined` when it is not in that form. */
export function parseProduct(product: string): ChromeVersion | undefined {
  return versionOf(PRODUCT.exec(product))
}
