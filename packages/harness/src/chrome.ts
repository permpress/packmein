// Starts the product's launcher with the harness's own proxy in front of it, so that a test sees
// what the browser tried to reach and nothing else, and hands the browser to the test as `DevTools`.
// Chrome leaves when its pipes close, so it does not outlive a harness process that dies.
import type { ChildProcess } from 'node:child_process'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import type { CdpConnection } from '@packmein/cdp'
import { launchChromeVia, type Route } from '@packmein/node/harness'

const STOP_TIME_LIMIT_MS = 10_000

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

/** Speaks the DevTools Protocol over a connection to a started browser. */
export function devToolsOver(connection: CdpConnection): DevTools {
  const waiting = new Map<number, Waiting>()
  const listeners: ((event: DevToolsEvent) => void)[] = []
  let sent = 0
  const closed = new AbortController()

  const fail = (error: Error) => {
    // Only the first reason is kept; later ones follow from it.
    closed.abort(error)
    for (const command of waiting.values()) command.reject(closed.signal.reason)
    waiting.clear()
  }
  connection.onClose((reason) =>
    fail(new Error(`the connection to Chrome ended: ${reason?.message ?? 'closed'}`)),
  )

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
  connection.onMessage((text) => {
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
  })

  return {
    send<Result>(method: string, params: object = {}, sessionId?: string) {
      if (closed.signal.aborted) return Promise.reject<Result>(closed.signal.reason)
      sent += 1
      const id = sent
      return new Promise<Result>((resolve, reject) => {
        waiting.set(id, { resolve: (result) => resolve(result as Result), reject })
        try {
          connection.send(JSON.stringify({ id, method, params, sessionId }))
        } catch (error) {
          waiting.delete(id)
          reject(error as Error)
        }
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
// Only for a browser that the harness started itself, such as the one that a supplied endpoint stands for.
export async function stop(browser: ChildProcess): Promise<void> {
  if (browser.pid === undefined) return
  const deadline = Date.now() + STOP_TIME_LIMIT_MS
  while (killGroup(browser.pid)) {
    if (Date.now() > deadline) throw new Error(`Chrome's process group ${browser.pid} did not end`)
    await sleep(50)
  }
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

/**
 * What the harness's own readers of a page switch off. The product runs with frame isolation on and
 * reads a sandboxed frame through the frame's own session. The readers of the harness take every
 * frame's requests and text from the page's session, which Chrome gives them only with it off.
 */
export const FRAMES_ON_THE_PAGE_SESSION = ['IsolateSandboxedIframes'] as const

export interface IsolatedChromeOptions {
  proxyPort: number
  timeLimitMs: number
  /** The folder that holds the temporary profile; the system's temporary folder if left out. */
  tempRoot?: string | undefined
  /** Top-level keys written into the profile's `Default/Preferences`; one that the launcher also sets replaces it, subtree and all. */
  preferences?: Readonly<Record<string, unknown>> | undefined
  /**
   * Chrome features to switch off, by name, for a test that needs a browser unlike the product's.
   * The product keeps `IsolateSandboxedIframes` on; a test that reads a sandboxed frame on the
   * page's own session names it here and says so.
   */
  disabledFeatures?: readonly 'IsolateSandboxedIframes'[] | undefined
}

/** A route whose proxy is the caller's own, and which has nothing to stop. */
function routeTo(proxyPort: number): () => Promise<Route> {
  return async () => ({ proxyPort, refused: () => [], stop: async () => {} })
}

/**
 * Runs `use` against a new browser that can connect only to the proxy at `proxyPort`. The browser,
 * its processes and its profile are gone when this settles, also after an error or the time limit;
 * if one of them cannot be removed, this throws. The time limit covers `use`. Starting the browser
 * comes before it, and ending the processes afterwards has a limit of its own, 10 seconds.
 */
export async function withIsolatedChrome<T>(
  {
    proxyPort,
    timeLimitMs,
    tempRoot = tmpdir(),
    preferences = {},
    disabledFeatures = [],
  }: IsolatedChromeOptions,
  use: (devTools: DevTools) => Promise<T>,
): Promise<T> {
  const launched = await launchChromeVia({}, routeTo(proxyPort), {
    tempRoot,
    preferences,
    disabledFeatures,
  })
  return withCleanUp(
    () => withTimeLimit(timeLimitMs, use(devToolsOver(launched.connection))),
    () => launched.close(),
  )
}
