// Starts Chrome the way a person who supplies an endpoint would: with a debugging port that it
// picks itself, on loopback. The harness's sealed launcher speaks pipes only, so this one has the
// same own-traffic switches and an unreachable proxy, but no way to reach the browser but the port.
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  CHROME_PATHS,
  OWN_TRAFFIC_FEATURES,
  OWN_TRAFFIC_SWITCHES,
  PREFERENCES,
  stop,
  withCleanUp,
} from '../src/chrome.ts'

const PORT_FILE_WAIT_MS = 60_000

export interface EndpointChrome {
  /** For example `ws://127.0.0.1:41234/devtools/browser/<id>`. */
  endpoint: string
  /** True until the browser's main process has ended and been collected. */
  isRunning(): boolean
}

/** The Chrome that the harness's own launcher uses, so that both start the same browser. */
function chromePath(): string {
  const path = CHROME_PATHS.find((candidate) => existsSync(candidate))
  if (!path) throw new Error(`Google Chrome is not installed at ${CHROME_PATHS.join(' or ')}`)
  return path
}

/** Chrome writes its port and the path of its WebSocket address, one to a line, once it listens. */
async function readEndpoint(
  profile: string,
  browser: ChildProcess,
  startFailure: () => Error | undefined,
): Promise<string> {
  const deadline = Date.now() + PORT_FILE_WAIT_MS
  while (Date.now() < deadline) {
    const failure = startFailure()
    if (failure) throw failure
    if (browser.exitCode !== null) throw new Error(`Chrome exited early (${browser.exitCode})`)
    const text = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')
    const [port, path] = text.split('\n')
    if (port && path && /^\/devtools\/browser\/\S+$/.test(path))
      return `ws://127.0.0.1:${port}${path}`
    await sleep(50)
  }
  throw new Error('Chrome did not write DevToolsActivePort')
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
  let browser: ChildProcess | undefined
  const run = async () => {
    await mkdir(join(profile, 'Default'))
    await writeFile(join(profile, 'Default', 'Preferences'), JSON.stringify(PREFERENCES))
    const started = spawn(
      chromePath(),
      [
        '--headless=new',
        '--remote-debugging-port=0',
        // Chrome quits when this process dies and the pipes close; nothing is sent over them.
        '--remote-debugging-pipe',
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
        stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
        env: { PATH: '/usr/bin:/bin', HOME: profile, TMPDIR: profile, LANG: 'en_US.UTF-8' },
      },
    )
    browser = started
    // A failed start is reported by this event, which would otherwise end the test run.
    let startFailure: Error | undefined
    started.once('error', (error) => {
      startFailure = error
    })
    const endpoint = await readEndpoint(profile, started, () => startFailure)
    return use({
      endpoint,
      isRunning: () => started.exitCode === null && started.signalCode === null,
    })
  }
  const endProcesses = async () => {
    if (browser) await stop(browser)
  }
  const removeProfile = () =>
    rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  return withCleanUp(run, () => withCleanUp(endProcesses, removeProfile))
}
