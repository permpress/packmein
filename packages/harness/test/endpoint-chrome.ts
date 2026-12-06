// Starts Chrome the way a person who supplies an endpoint would: with a debugging port that it
// picks itself, on loopback. The harness's sealed launcher speaks pipes only, so this one has the
// same own-traffic switches and an unreachable proxy, but no way to reach the browser but the port.
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { findChrome } from '@packmein/node'
import {
  OWN_TRAFFIC_FEATURES,
  OWN_TRAFFIC_SWITCHES,
  PREFERENCES,
  withCleanUp,
} from '../src/chrome.ts'

const PORT_FILE_WAIT_MS = 60_000
const STOP_TIME_LIMIT_MS = 10_000

export interface EndpointChrome {
  /** For example `ws://127.0.0.1:41234/devtools/browser/<id>`. */
  endpoint: string
  pid: number
}

/** True while a process with this id exists. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means that it exists and is not ours.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Chrome writes its port and the path of its WebSocket address, one to a line, once it listens. */
async function readEndpoint(profile: string, browser: ChildProcess): Promise<string> {
  const deadline = Date.now() + PORT_FILE_WAIT_MS
  while (Date.now() < deadline) {
    if (browser.exitCode !== null) throw new Error(`Chrome exited early (${browser.exitCode})`)
    const text = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')
    const [port, path] = text.split('\n')
    if (port && path) return `ws://127.0.0.1:${port}${path}`
    await sleep(50)
  }
  throw new Error('Chrome did not write DevToolsActivePort')
}

async function stop(pid: number): Promise<void> {
  const deadline = Date.now() + STOP_TIME_LIMIT_MS
  for (;;) {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      // macOS answers EPERM while the last processes of a group are still ending.
      if (code !== 'EPERM') return
    }
    if (Date.now() > deadline) throw new Error(`Chrome's process group ${pid} did not end`)
    await sleep(50)
  }
}

/**
 * Runs `use` with a Chrome that listens on a debugging port. The browser can reach no network: its
 * proxy is a port that refuses connections, and it resolves no name. Its processes and its profile
 * (made under `tempRoot`) are gone when this settles.
 */
export async function withEndpointChrome<T>(
  tempRoot: string,
  use: (chrome: EndpointChrome) => Promise<T>,
): Promise<T> {
  const profile = await mkdtemp(join(tempRoot, 'packmein-chrome-'))
  let pid: number | undefined
  const run = async () => {
    await mkdir(join(profile, 'Default'))
    await writeFile(join(profile, 'Default', 'Preferences'), JSON.stringify(PREFERENCES))
    const browser = spawn(
      await findChrome(),
      [
        '--headless=new',
        '--remote-debugging-port=0',
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--use-mock-keychain',
        '--password-store=basic',
        '--disable-breakpad',
        '--disable-crash-reporter',
        '--disable-extensions',
        // Port 9 refuses connections: a request that reached the proxy goes nowhere.
        '--proxy-server=socks5://127.0.0.1:9',
        '--proxy-bypass-list=<-loopback>',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        '--disable-quic',
        `--disable-features=${OWN_TRAFFIC_FEATURES.join(',')}`,
        ...OWN_TRAFFIC_SWITCHES,
        'about:blank',
      ],
      {
        detached: true,
        stdio: 'ignore',
        env: { PATH: '/usr/bin:/bin', HOME: profile, TMPDIR: profile, LANG: 'en_US.UTF-8' },
      },
    )
    pid = browser.pid
    if (pid === undefined) throw new Error('Chrome could not be started')
    return use({ endpoint: await readEndpoint(profile, browser), pid })
  }
  const endProcesses = async () => {
    if (pid !== undefined) await stop(pid)
  }
  const removeProfile = () =>
    rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  return withCleanUp(run, () => withCleanUp(endProcesses, removeProfile))
}
