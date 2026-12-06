// Starts the installed Google Chrome, headless, with a temporary profile and no way past a local
// proxy, and drives it over the DevTools Protocol through two pipes. Chrome leaves when the pipes
// close, so it does not outlive a harness process that dies.
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'

// Only a Chrome that is already installed is used; the harness downloads none.
export const CHROME_PATHS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
]
const STOP_TIME_LIMIT_MS = 10_000
// Enough of the end of Chrome's error output to name why it left.
const KEPT_ERROR_OUTPUT_CHARS = 4000
// A helper process that outlives the browser holds the end of that output back.
const ERROR_OUTPUT_WAIT_MS = 500

// Without these, WebRTC sends UDP packets past the proxy, the browser's own safety check connects
// to a Google server, and on Linux it fetches a spelling dictionary from one.
export const PREFERENCES = {
  browser: { enable_spellchecking: false },
  safebrowsing: { enabled: false },
  spellcheck: { dictionaries: [] },
  webrtc: { ip_handling_policy: 'disable_non_proxied_udp' },
}

// Chrome connects to Google on its own, even on an empty page. These features and switches stop
// that, so that every connection left is one the opened page caused. Each one, removed alone,
// brought a connection back in Chrome 158. The autofill one did so on a served page with a form.
export const OWN_TRAFFIC_FEATURES = [
  'AimEnabled',
  'AutofillServerCommunication',
  'NetworkTimeServiceQuerying',
  'OptimizationHints',
  'PreconnectToSearch',
]
export const OWN_TRAFFIC_SWITCHES = [
  '--disable-background-networking',
  '--disable-component-update',
  // Chrome refuses to connect to port 9, so its account check goes nowhere.
  '--gaia-url=http://127.0.0.1:9',
]

function switches(profile: string, proxyPort: number, isolateSandboxedIframes: boolean): string[] {
  const disabledFeatures = [...OWN_TRAFFIC_FEATURES]
  // With frames in the page's own process, one session sees what they request.
  if (!isolateSandboxedIframes) disabledFeatures.push('IsolateSandboxedIframes')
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
    // Every connection goes to the proxy, those to loopback addresses too, and the browser itself
    // resolves no name. QUIC runs over UDP, which the proxy does not carry.
    `--proxy-server=socks5://127.0.0.1:${proxyPort}`,
    '--proxy-bypass-list=<-loopback>',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--disable-quic',
    `--disable-features=${disabledFeatures.join(',')}`,
    ...OWN_TRAFFIC_SWITCHES,
    'about:blank',
  ]
}

export interface DevToolsEvent {
  method: string
  params: unknown
  /** The attached target that sent it; absent for the browser itself. */
  sessionId?: string
}

export interface DevTools {
  /** Sends one command and resolves with its result, which the caller names the shape of. */
  send<Result = unknown>(method: string, params?: object, sessionId?: string): Promise<Result>
  listen(listener: (event: DevToolsEvent) => void): void
  /** Aborts, with the reason, once the browser has left or can no longer be understood. */
  closed: AbortSignal
}

interface Message extends DevToolsEvent {
  id?: number
  result?: unknown
  error?: { message: string }
}

interface Waiting {
  resolve(result: unknown): void
  reject(error: Error): void
}

/** The message in `text`; throws when it holds none. */
function readMessage(text: string): Message {
  const message: unknown = JSON.parse(text)
  if (typeof message !== 'object' || message === null) throw new TypeError('not an object')
  return message as Message
}

/** Speaks the DevTools Protocol over the pipes of a started browser. */
export function connect(browser: ChildProcess): DevTools {
  // Chrome reads commands from file descriptor 3 and writes answers to 4, each ending in a zero.
  const commands = browser.stdio[3] as Writable
  const answers = browser.stdio[4] as Readable
  const waiting = new Map<number, Waiting>()
  const listeners: ((event: DevToolsEvent) => void)[] = []
  let sent = 0
  let unfinished = ''
  const closed = new AbortController()

  const fail = (error: Error) => {
    // Only the first reason is kept; later ones follow from it.
    closed.abort(error)
    for (const command of waiting.values()) command.reject(closed.signal.reason)
    waiting.clear()
  }
  browser.on('error', fail)
  let errorOutput = ''
  browser.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    errorOutput = (errorOutput + chunk).slice(-KEPT_ERROR_OUTPUT_CHARS)
  })
  browser.on('exit', (code, signal) => {
    const left = () => fail(new Error(`Chrome exited early (${signal ?? code}): ${errorOutput}`))
    // "close" follows once the error output has been read to its end.
    const timer = setTimeout(left, ERROR_OUTPUT_WAIT_MS)
    browser.once('close', () => {
      clearTimeout(timer)
      left()
    })
  })
  // A pipe breaks when the browser leaves, and "close" then reports why.
  commands.on('error', () => {})
  answers.on('error', () => {})

  const receive = (message: Message) => {
    if (message.id === undefined) {
      for (const listener of listeners) listener(message)
      return
    }
    const command = waiting.get(message.id)
    waiting.delete(message.id)
    if (message.error) command?.reject(new Error(`DevTools: ${message.error.message}`))
    else command?.resolve(message.result)
  }
  // Nothing here may throw: the error would end the whole process.
  const take = (text: string) => {
    let message: Message
    try {
      message = readMessage(text)
    } catch (cause) {
      fail(new Error(`Chrome sent a message that cannot be read: ${text.slice(0, 200)}`, { cause }))
      return
    }
    try {
      receive(message)
    } catch (cause) {
      fail(new Error(`could not handle a message from Chrome: ${cause}`, { cause }))
    }
  }
  answers.setEncoding('utf8').on('data', (chunk: string) => {
    const messages = (unfinished + chunk).split('\0')
    unfinished = messages.pop() ?? ''
    for (const text of messages) take(text)
  })

  return {
    send<Result>(method: string, params: object = {}, sessionId?: string) {
      if (closed.signal.aborted) return Promise.reject<Result>(closed.signal.reason)
      sent += 1
      const id = sent
      return new Promise<Result>((resolve, reject) => {
        waiting.set(id, { resolve: (result) => resolve(result as Result), reject })
        commands.write(`${JSON.stringify({ id, method, params, sessionId })}\0`)
      })
    },
    listen: (listener) => {
      listeners.push(listener)
    },
    closed: closed.signal,
  }
}

/** Kills every process in the group; false once none is left. */
function killGroup(leader: number): boolean {
  try {
    process.kill(-leader, 'SIGKILL')
    return true
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code === 'ESRCH') return false
    // macOS answers this while the last processes of a group are still ending.
    if (code === 'EPERM') return true
    throw error
  }
}

// Chrome's helper processes can outlast its main process, so wait until the whole group is gone.
export async function stop(browser: ChildProcess): Promise<void> {
  if (browser.pid === undefined) return
  const deadline = Date.now() + STOP_TIME_LIMIT_MS
  while (killGroup(browser.pid)) {
    if (Date.now() > deadline) throw new Error(`Chrome's process group ${browser.pid} did not end`)
    await sleep(50)
  }
}

async function launch(
  profile: string,
  proxyPort: number,
  isolateSandboxedIframes: boolean,
  extraPreferences: Readonly<Record<string, unknown>>,
): Promise<ChildProcess> {
  const path = CHROME_PATHS.find((candidate) => existsSync(candidate))
  if (!path) throw new Error(`Google Chrome is not installed at ${CHROME_PATHS.join(' or ')}`)
  await mkdir(join(profile, 'Default'))
  await writeFile(
    join(profile, 'Default', 'Preferences'),
    JSON.stringify({ ...PREFERENCES, ...extraPreferences }),
  )
  return spawn(path, switches(profile, proxyPort, isolateSandboxedIframes), {
    // A process group of its own, so that all of it can be killed at once.
    detached: true,
    stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
    // Nothing of the caller's environment, which may hold credentials.
    env: { PATH: '/usr/bin:/bin', HOME: profile, TMPDIR: profile, LANG: 'en_US.UTF-8' },
  })
}

async function withTimeLimit<T>(timeLimitMs: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const expiry = new Promise<never>((_, reject) => {
    const error = new Error(`the browser did not finish within ${timeLimitMs} ms`)
    timer = setTimeout(reject, timeLimitMs, error)
  })
  try {
    return await Promise.race([work, expiry])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Runs `work`, then `cleanUp` whether or not the work succeeded. When both fail, the error thrown
 * names the failure of the work first and holds both.
 */
export async function withCleanUp<T>(
  work: () => Promise<T>,
  cleanUp: () => Promise<void>,
): Promise<T> {
  let result: T
  try {
    result = await work()
  } catch (error) {
    await cleanUp().catch((also: unknown) => {
      throw new AggregateError([error, also], `${error}; then the clean up failed: ${also}`)
    })
    throw error
  }
  await cleanUp()
  return result
}

export interface IsolatedChromeOptions {
  proxyPort: number
  timeLimitMs: number
  /** The folder that holds the temporary profile; the system's temporary folder if left out. */
  tempRoot?: string | undefined
  /**
   * Leaves Chrome's own setting on, so that a sandboxed frame gets a process and a session of its
   * own. Off by default: one session then sees what such a frame requests.
   */
  isolateSandboxedIframes?: boolean | undefined
  /** Top-level keys written into the profile's `Default/Preferences`; one that the harness also sets replaces it, subtree and all. */
  preferences?: Readonly<Record<string, unknown>> | undefined
}

/**
 * Runs `use` against a new browser that can connect only to the proxy at `proxyPort`. The browser,
 * its processes and its profile are gone when this settles, also after an error or the time limit;
 * if one of them cannot be removed, this throws. The time limit covers `use`. Writing the profile
 * comes before it, and ending the processes afterwards has a limit of its own, 10 seconds.
 */
export async function withIsolatedChrome<T>(
  {
    proxyPort,
    timeLimitMs,
    tempRoot = tmpdir(),
    isolateSandboxedIframes = false,
    preferences = {},
  }: IsolatedChromeOptions,
  use: (devTools: DevTools) => Promise<T>,
): Promise<T> {
  const profile = await mkdtemp(join(tempRoot, 'packmein-chrome-'))
  let browser: ChildProcess | undefined
  const run = async () => {
    browser = await launch(profile, proxyPort, isolateSandboxedIframes, preferences)
    return withTimeLimit(timeLimitMs, use(connect(browser)))
  }
  const endProcesses = async () => {
    if (browser) await stop(browser)
  }
  const removeProfile = () =>
    rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  // The profile is removed even when a process would not end.
  return withCleanUp(run, () => withCleanUp(endProcesses, removeProfile))
}
