import { type ChildProcess, spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { type CdpConnection, PackmeinError } from '@packmein/cdp'
import { findChrome } from './find.ts'
import {
  MAX_MESSAGE_BYTES_LIMIT,
  MAX_TIMER_MS,
  type PipeConnection,
  pipeConnection,
  requireWholeNumber,
} from './pipe.ts'
import { type ChromeVersion, chromeVersion, MIN_CHROME_MAJOR } from './version.ts'

/** A first start of Chrome has taken 17 s, so the limit leaves room. */
export const DEFAULT_LAUNCH_MS = 30_000
const BROWSER_CLOSE_WAIT_MS = 2000
const GROUP_KILL_LIMIT_MS = 10_000
const KILL_RETRY_MS = 50

// Without these, WebRTC sends UDP packets past any proxy, the browser's own safety check connects
// to a Google server, and on Linux it fetches a spelling dictionary from one.
const PREFERENCES = {
  webrtc: { ip_handling_policy: 'disable_non_proxied_udp' },
  spellcheck: { dictionaries: [] },
  browser: { enable_spellchecking: false },
  safebrowsing: { enabled: false },
}

// Chrome connects to Google on its own, even on an empty page. These features and switches stop
// that, so that every connection left is one the opened page caused. Each one, removed alone,
// brought a connection back in Chrome 158.
const OWN_TRAFFIC_FEATURES = [
  'AimEnabled',
  'AutofillServerCommunication',
  'NetworkTimeServiceQuerying',
  'OptimizationHints',
  'PreconnectToSearch',
]

function switches(profile: string, noSandbox: boolean): string[] {
  return [
    '--headless=new',
    '--remote-debugging-pipe',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--use-mock-keychain',
    '--password-store=basic',
    '--disable-breakpad',
    '--disable-crash-reporter',
    '--disable-extensions',
    // QUIC runs over UDP, which a proxy does not carry.
    '--disable-quic',
    `--disable-features=${OWN_TRAFFIC_FEATURES.join(',')}`,
    '--disable-background-networking',
    '--disable-component-update',
    // Chrome refuses to connect to port 9, so its account check goes nowhere.
    '--gaia-url=http://127.0.0.1:9',
    ...(noSandbox ? ['--no-sandbox'] : []),
    'about:blank',
  ]
}

export interface LaunchChromeOptions {
  /** The browser to start; an installed Chromium browser is searched for if left out. */
  browser?: string | undefined
  /** How long the browser has to answer `Browser.getVersion`. Default `DEFAULT_LAUNCH_MS`. */
  launchMs?: number | undefined
  /**
   * Starts Chrome with `--no-sandbox`, which a browser that runs as root on Linux needs. It turns
   * off the protection between a hostile page and the machine, so set it only inside a container
   * or a machine that is itself the boundary. Never on by default.
   */
  noSandbox?: boolean | undefined
  /** Longest accepted message from Chrome, in bytes. Default 96 MiB. */
  maxMessageBytes?: number | undefined
}

export interface LaunchedChrome {
  connection: CdpConnection
  version: ChromeVersion
  /**
   * Ends the browser with every helper process, then removes the profile. Safe to call again and
   * after a crash. Rejects once if the profile could not be removed.
   */
  close(): Promise<void>
}

/** Throws when Chrome would refuse to start: it cannot run its sandbox as root on Linux. */
export function requireSandboxableUser(
  noSandbox: boolean,
  platform: string = process.platform,
  userId: number | undefined = process.geteuid?.(),
): void {
  if (noSandbox || platform !== 'linux' || userId !== 0) return
  throw new PackmeinError(
    'NO_BROWSER',
    'Chrome cannot run its sandbox as root. Run as another user, or set noSandbox: true on purpose; that turns off the protection between a hostile page and this machine.',
  )
}

function requireValidOptions(options: LaunchChromeOptions): void {
  if (typeof options !== 'object' || options === null) {
    throw new PackmeinError('INVALID_INPUT', 'the options must be an object')
  }
  const { browser, launchMs, maxMessageBytes, noSandbox } = options
  if (browser !== undefined && (typeof browser !== 'string' || browser === '')) {
    throw new PackmeinError('INVALID_INPUT', 'browser must be the path of an executable file')
  }
  if (launchMs !== undefined) requireWholeNumber('launchMs', launchMs, MAX_TIMER_MS)
  if (maxMessageBytes !== undefined) {
    requireWholeNumber('maxMessageBytes', maxMessageBytes, MAX_MESSAGE_BYTES_LIMIT)
  }
  if (noSandbox !== undefined && typeof noSandbox !== 'boolean') {
    throw new PackmeinError('INVALID_INPUT', 'noSandbox must be true or false')
  }
}

function requireSupportedVersion(path: string, version: ChromeVersion): void {
  if (version.major >= MIN_CHROME_MAJOR) return
  throw new PackmeinError(
    'NO_BROWSER',
    `${path} is ${version.name} ${version.full}; version ${MIN_CHROME_MAJOR} or newer is needed`,
  )
}

/** Kills every process in the group; true while the group still exists. */
function signalGroup(leader: number): boolean {
  try {
    process.kill(-leader, 'SIGKILL')
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    // macOS answers EPERM while the last processes of a group are still ending. On Linux it means
    // the group is not ours, which a reused id would be.
    if (code === 'EPERM') return process.platform === 'darwin'
    if (code === 'ESRCH') return false
    throw error
  }
  return true
}

/**
 * Ends the process group of a browser. Chrome's helper processes can outlast its main process, so
 * it kills until none is left. Once a group has been seen empty it is never signalled again,
 * because its id may have been given to another group.
 */
function groupEnder(leader: number | undefined): () => Promise<void> {
  let seenEmpty = false
  let running: Promise<void> | undefined
  const killUntilEmpty = async () => {
    if (leader === undefined) return
    const deadline = Date.now() + GROUP_KILL_LIMIT_MS
    while (!seenEmpty && signalGroup(leader)) {
      if (Date.now() > deadline) throw new Error(`Chrome's process group ${leader} did not end`)
      await sleep(KILL_RETRY_MS)
    }
    seenEmpty = true
  }
  // Callers that overlap share one loop, so that no call signals a group another has seen empty.
  return () => {
    running ??= killUntilEmpty().finally(() => {
      running = undefined
    })
    return running
  }
}

/** Runs each step even when an earlier one failed; throws the first error, naming the others. */
async function runAll(steps: Array<() => Promise<void>>): Promise<void> {
  const errors: unknown[] = []
  for (const step of steps) {
    try {
      await step()
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length === 1) throw errors[0]
  if (errors.length > 1) throw new AggregateError(errors, errors.map(String).join('; then '))
}

async function removeProfile(profile: string): Promise<void> {
  try {
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  } catch (cause) {
    throw new Error(`the Chrome profile ${profile} could not be removed: ${cause}`, { cause })
  }
}

async function startBrowser(
  path: string,
  profile: string,
  noSandbox: boolean,
): Promise<ChildProcess> {
  await mkdir(join(profile, 'Default'))
  await writeFile(join(profile, 'Default', 'Preferences'), JSON.stringify(PREFERENCES))
  return spawn(path, switches(profile, noSandbox), {
    // A process group of its own, so that all of it can be killed at once.
    detached: true,
    stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
    // Nothing of the caller's environment but what Chrome needs: it may hold credentials.
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: profile,
      TMPDIR: profile,
      LANG: 'en_US.UTF-8',
    },
  })
}

function noBrowserError(why: string, connection: PipeConnection): PackmeinError {
  const output = connection.errorOutput()
  const sandboxHint = /sandbox/i.test(output)
    ? ' Chrome mentions its sandbox: as root it needs the noSandbox: true option, set on purpose.'
    : ''
  return new PackmeinError(
    'NO_BROWSER',
    `${why}.${sandboxHint}${output ? ` Chrome's error output ended with: ${output}` : ''}`,
  )
}

// Far above the ids that a `CdpClient` counts up from, so that these replies match none of its commands.
const GET_VERSION_ID = 2_000_000_001
const CLOSE_ID = 2_000_000_002

/** The browser that answers must be the one `--version` named, and above the floor. */
function requireProductMajor(
  product: string,
  version: ChromeVersion,
  connection: PipeConnection,
): void {
  const major = Number(/\/(\d+)\./.exec(product)?.[1])
  if (major >= MIN_CHROME_MAJOR && major === version.major) return
  throw noBrowserError(
    `Chrome reports ${JSON.stringify(product.slice(0, 100))}, not version ${version.major}`,
    connection,
  )
}

/** The error to throw when the launch failed and cleaning up failed too. */
function failedCleanUp(error: unknown, cleanUpError: unknown): unknown {
  const message = error instanceof Error ? error.message : String(error)
  return new PackmeinError('NO_BROWSER', `${message} Then the clean up failed: ${cleanUpError}`, {
    cause: new AggregateError([error, cleanUpError]),
  })
}

/** Resolves with the product Chrome reports, or rejects as `NO_BROWSER`. */
function askForVersion(connection: PipeConnection, launchMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(noBrowserError(`Chrome did not answer within ${launchMs} ms`, connection)),
      launchMs,
    )
    let settled = false
    const settle = (finish: () => void) => {
      settled = true
      clearTimeout(timer)
      finish()
    }
    connection.onMessage((text) => {
      if (settled) return
      const answer = parseAnswer(text, GET_VERSION_ID)
      if (answer === undefined) return
      settle(() =>
        typeof answer.product === 'string'
          ? resolve(answer.product)
          : reject(
              noBrowserError('Chrome answered Browser.getVersion without a product', connection),
            ),
      )
    })
    connection.onClose((reason) =>
      settle(() =>
        reject(
          noBrowserError(
            `Chrome left before it answered: ${reason?.message ?? 'closed'}`,
            connection,
          ),
        ),
      ),
    )
    connection.send(JSON.stringify({ id: GET_VERSION_ID, method: 'Browser.getVersion' }))
  })
}

/** The `result` of the reply with this id, if `text` is such a reply. */
function parseAnswer(text: string, id: number): Record<string, unknown> | undefined {
  try {
    const message: unknown = JSON.parse(text)
    if (typeof message !== 'object' || message === null) return undefined
    const { id: messageId, result } = message as { id?: unknown; result?: unknown }
    if (messageId !== id) return undefined
    return typeof result === 'object' && result !== null ? (result as Record<string, unknown>) : {}
  } catch {
    return undefined
  }
}

/** Resolves once the connection has closed, or after `waitMs`. */
function untilClosed(connection: CdpConnection, waitMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, waitMs)
    connection.onClose(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}

function closeOnce(endGroup: () => Promise<void>, connection: PipeConnection, profile: string) {
  let closing: Promise<void> | undefined
  const end = async () => {
    try {
      connection.send(JSON.stringify({ id: CLOSE_ID, method: 'Browser.close' }))
      await untilClosed(connection, BROWSER_CLOSE_WAIT_MS)
    } catch {
      // The connection is already closed, for example after a crash.
    }
    connection.close()
    // The profile is removed even when a process would not end.
    // Helpers that outlive a failed kill may write into the profile, so it is removed last.
    await runAll([endGroup, () => removeProfile(profile)])
  }
  return (): Promise<void> => {
    if (closing) return closing.catch(() => {})
    closing = end()
    return closing
  }
}

/**
 * Starts an installed Chromium browser, headless, in a new temporary profile, and returns a
 * connection to it over its pipes. When the caller's process is killed, Chrome leaves because its
 * pipes close, but the profile is not removed then. Every failure to start is `NO_BROWSER`.
 */
export async function launchChrome(options: LaunchChromeOptions = {}): Promise<LaunchedChrome> {
  requireValidOptions(options)
  const { launchMs = DEFAULT_LAUNCH_MS, noSandbox = false, maxMessageBytes } = options
  requireSandboxableUser(noSandbox)
  const path = await findChrome({ browser: options.browser })
  const version = await chromeVersion(path)
  requireSupportedVersion(path, version)

  const profile = await mkdtemp(join(tmpdir(), 'packmein-chrome-')).catch((cause: unknown) => {
    throw new PackmeinError('NO_BROWSER', `no folder for the Chrome profile: ${cause}`, { cause })
  })
  let endGroup = groupEnder(undefined)
  let connection: PipeConnection | undefined
  try {
    const browser = await startBrowser(path, profile, noSandbox)
    endGroup = groupEnder(browser.pid)
    // A group is ended as soon as its leader is gone, before its id can be reused.
    browser.once('exit', () => void endGroup().catch(() => {}))
    connection = pipeConnection(browser, { maxMessageBytes })
    const product = await askForVersion(connection, launchMs)
    requireProductMajor(product, version, connection)
  } catch (error) {
    connection?.close()
    try {
      await runAll([endGroup, () => removeProfile(profile)])
    } catch (cleanUpError) {
      throw failedCleanUp(error, cleanUpError)
    }
    throw error instanceof PackmeinError
      ? error
      : new PackmeinError('NO_BROWSER', `Chrome could not be started: ${error}`, { cause: error })
  }
  return { connection, version, close: closeOnce(endGroup, connection, profile) }
}
