import { type ChildProcess, spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { type CaptureOptions, type CdpConnection, PackmeinError } from '@packmein/cdp'
import { askForProduct } from './browser-version.ts'
import { type CookiePolicy, cookiePolicy } from './cookies.ts'
import type { AddressPolicy } from './egress/addresses.ts'
import { type Refusal, startEgressProxy } from './egress/proxy.ts'
import { findChrome } from './find.ts'
import {
  MAX_MESSAGE_BYTES_LIMIT,
  MAX_TIMER_MS,
  type PipeConnection,
  pipeConnection,
  requireWholeNumber,
} from './pipe.ts'
import {
  type ChromeVersion,
  chromeVersion,
  MIN_CHROME_MAJOR,
  requireSupportedVersion,
} from './version.ts'

/** A first start of Chrome has taken 17 s, so the limit leaves room. */
export const DEFAULT_LAUNCH_MS = 30_000
const MAX_PORT = 65_535
const BROWSER_CLOSE_WAIT_MS = 2000
const GROUP_KILL_LIMIT_MS = 10_000
const KILL_RETRY_MS = 50

// Without these, WebRTC sends UDP packets past any proxy, the browser's own safety check connects
// to a Google server, and on Linux it fetches a spelling dictionary from one.
export const PREFERENCES = {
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

/**
 * Every switch of a browser that packmein or its tests start, except the way it is driven. Chrome
 * sends all traffic to the proxy at `proxyPort`, resolves no name itself and sends no UDP.
 */
export function chromeSwitches(
  profile: string,
  proxyPort: number,
  extra: { noSandbox?: boolean | undefined; disabledFeatures?: readonly string[] | undefined } = {},
): string[] {
  return [
    `--user-data-dir=${profile}`,
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--use-mock-keychain',
    '--password-store=basic',
    '--disable-breakpad',
    '--disable-crash-reporter',
    '--disable-extensions',
    // Every connection goes to the proxy, those to loopback addresses too, and the browser itself
    // resolves no name: a name that would reach the browser's resolver maps to nothing.
    `--proxy-server=socks5://127.0.0.1:${proxyPort}`,
    '--proxy-bypass-list=<-loopback>',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    // QUIC runs over UDP, which a proxy does not carry.
    '--disable-quic',
    // The profile preference says the same; the switch holds even if the profile is changed.
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    `--disable-features=${[...OWN_TRAFFIC_FEATURES, ...(extra.disabledFeatures ?? [])].join(',')}`,
    '--disable-background-networking',
    '--disable-component-update',
    // Chrome refuses to connect to port 9, so its account check goes nowhere.
    '--gaia-url=http://127.0.0.1:9',
    ...(extra.noSandbox ? ['--no-sandbox'] : []),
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
  /**
   * `'off'` starts Chrome with a profile that blocks every cookie, so none is sent or stored; page
   * storage and service workers stop working too. `'isolated'` (the default) changes nothing at
   * launch, because each capture's own context keeps its cookies in memory. `{ file }` and
   * `{ profile }` are `UNSUPPORTED_OPTION`; any other value is `INVALID_INPUT`. `cookiePolicy` tells the capture what to check and report.
   */
  cookies?: CaptureOptions['cookies'] | undefined
  /**
   * `false` (the default) refuses every request of the browser to a private, loopback or
   * link-local address, and to a name that resolves to one. `true` allows those, and still
   * refuses cloud metadata addresses. The proxy that enforces this listens on a random loopback
   * port and has no credentials, so while the browser runs any local process can use it: with
   * `true`, as a relay into the private network.
   */
  allowPrivateNetwork?: boolean | undefined
}

export interface LaunchedChrome {
  connection: CdpConnection
  version: ChromeVersion
  /** What the capture must check and report for the `cookies` option this browser was started for; use this, not a second `cookiePolicy` call. */
  cookies: CookiePolicy
  /** The requests that the network policy refused so far, oldest first; see `blockedFrom`. */
  refused(): Refusal[]
  /**
   * Ends the browser with every helper process, removes the profile and stops the proxy. Safe to call again and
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
  const { allowPrivateNetwork, browser, launchMs, maxMessageBytes, noSandbox } = options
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
  if (allowPrivateNetwork !== undefined && typeof allowPrivateNetwork !== 'boolean') {
    throw new PackmeinError('INVALID_INPUT', 'allowPrivateNetwork must be true or false')
  }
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
  proxyPort: number,
  extra: { noSandbox: boolean; disabledFeatures: readonly string[] },
  extraPreferences: Readonly<Record<string, unknown>>,
): Promise<ChildProcess> {
  await mkdir(join(profile, 'Default'))
  // Top-level keys of the extra preferences replace the launcher's own; they are not merged. Written before the spawn: a browser must never start without the preference that was promised.
  await writeFile(
    join(profile, 'Default', 'Preferences'),
    JSON.stringify({ ...PREFERENCES, ...extraPreferences }),
  )
  return spawn(
    path,
    ['--remote-debugging-pipe', ...chromeSwitches(profile, proxyPort, extra), 'about:blank'],
    {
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
    },
  )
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

// Far above the ids that a `CdpClient` counts up from, so that this reply matches none of its commands.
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

function closeOnce(
  endGroup: () => Promise<void>,
  connection: PipeConnection,
  profile: string,
  stopRoute: () => Promise<void>,
) {
  let closing: Promise<void> | undefined
  const end = async () => {
    try {
      connection.send(JSON.stringify({ id: CLOSE_ID, method: 'Browser.close' }))
      await untilClosed(connection, BROWSER_CLOSE_WAIT_MS)
    } catch {
      // The connection is already closed, for example after a crash.
    }
    connection.close()
    // The profile is removed even when a process would not end, and the proxy stops even when the
    // profile stays.
    // Helpers that outlive a failed kill may write into the profile, so it is removed last.
    await runAll([endGroup, stopRoute, () => removeProfile(profile)])
  }
  return (): Promise<void> => {
    if (closing) return closing.catch(() => {})
    closing = end()
    return closing
  }
}

/** Where the browser's traffic goes, and what to do about it when the browser ends. */
export interface Route {
  /** The loopback port of the SOCKS5 proxy that Chrome is pointed at. */
  proxyPort: number
  refused(): Refusal[]
  /** Called once, when the browser is gone or never started. */
  stop(): Promise<void>
}

/** What only a test may set: where the profile goes, more preferences, and features to switch off. */
export interface TestSettings {
  tempRoot?: string | undefined
  preferences?: Readonly<Record<string, unknown>> | undefined
  /** Only `IsolateSandboxedIframes` may be switched off; any other name is `INVALID_INPUT`. */
  disabledFeatures?: readonly 'IsolateSandboxedIframes'[] | undefined
}

/** Starts the proxy that holds back private addresses, for a browser that has none of its own. */
async function egressRoute(policy: AddressPolicy): Promise<Route> {
  const proxy = await startEgressProxy({ policy })
  return { proxyPort: proxy.port, refused: proxy.refused, stop: proxy.close }
}

/**
 * Starts a browser whose traffic goes where `startRoute` says. It runs after the browser has been
 * found and checked, and the route is stopped when the launch fails or the browser is closed.
 * `launchChrome` is this with the egress proxy; the harness passes its own sinkhole.
 */
export async function launchChromeVia(
  options: LaunchChromeOptions,
  startRoute: () => Promise<Route>,
  settings: TestSettings = {},
): Promise<LaunchedChrome> {
  requireValidOptions(options)
  const { launchMs = DEFAULT_LAUNCH_MS, noSandbox = false, maxMessageBytes } = options
  const policy = cookiePolicy(options.cookies)
  const disabledFeatures = settings.disabledFeatures ?? []
  if (disabledFeatures.some((name) => name !== 'IsolateSandboxedIframes')) {
    throw new PackmeinError('INVALID_INPUT', 'only IsolateSandboxedIframes may be switched off')
  }
  requireSandboxableUser(noSandbox)
  const path = await findChrome({ browser: options.browser })
  const version = await chromeVersion(path)
  requireSupportedVersion(path, version)

  const profile = await mkdtemp(join(settings.tempRoot ?? tmpdir(), 'packmein-chrome-')).catch(
    (cause: unknown) => {
      throw new PackmeinError('NO_BROWSER', `no folder for the Chrome profile: ${cause}`, { cause })
    },
  )
  let endGroup = groupEnder(undefined)
  let connection: PipeConnection | undefined
  let route: Route | undefined
  // Once, from `close()` or from the browser's exit, whichever comes first: the proxy has no
  // credentials, so it must not outlive the browser.
  let stopping: Promise<void> | undefined
  const stopRoute = () => {
    stopping ??= Promise.resolve(route?.stop())
    return stopping
  }
  try {
    route = await startRoute()
    requireWholeNumber('proxyPort', route.proxyPort, MAX_PORT)
    const browser = await startBrowser(
      path,
      profile,
      route.proxyPort,
      { noSandbox, disabledFeatures },
      // The launcher's own keys win: a test cannot replace the WebRTC or cookie preferences.
      { ...settings.preferences, ...policy.preferences, ...PREFERENCES },
    )
    endGroup = groupEnder(browser.pid)
    // A group is ended as soon as its leader is gone, before its id can be reused.
    browser.once('exit', () => {
      void endGroup().catch(() => {})
      void stopRoute().catch(() => {})
    })
    // `connection` may be undefined to the compiler inside the closure below; `piped` is not.
    const piped = pipeConnection(browser, { maxMessageBytes })
    connection = piped
    const product = await askForProduct(piped, launchMs, (why) => noBrowserError(why, piped))
    requireProductMajor(product, version, piped)
  } catch (error) {
    connection?.close()
    try {
      await runAll([endGroup, stopRoute, () => removeProfile(profile)])
    } catch (cleanUpError) {
      throw failedCleanUp(error, cleanUpError)
    }
    throw error instanceof PackmeinError
      ? error
      : new PackmeinError('NO_BROWSER', `Chrome could not be started: ${error}`, { cause: error })
  }
  return {
    connection,
    version,
    cookies: policy,
    refused: () => route?.refused() ?? [],
    close: closeOnce(endGroup, connection, profile, stopRoute),
  }
}

/**
 * Starts an installed Chromium browser, headless, in a new temporary profile, behind a proxy that
 * refuses private addresses (see `allowPrivateNetwork`), and returns a connection to it over its
 * pipes. When the caller's process is killed, Chrome leaves because its pipes close, but the
 * profile is not removed then. Every failure to start is `NO_BROWSER`, except a proxy port that is not a port (`INVALID_INPUT`, a caller's mistake).
 */
export async function launchChrome(options: LaunchChromeOptions = {}): Promise<LaunchedChrome> {
  requireValidOptions(options)
  const policy = { allowPrivateNetwork: options.allowPrivateNetwork === true }
  return launchChromeVia(options, () => egressRoute(policy))
}
