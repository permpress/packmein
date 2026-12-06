// Opens a saved file offline in Firefox or WebKit, the test builds that Playwright installs, and
// reports what they show, as `checkOffline` does for Chrome. These engines show less than Chrome:
// `UNOBSERVED` lists, for each engine, what a run cannot see, so that a quiet run is not read as a
// clean one. The browser is reached through `playwright-core`, which installs and starts it.
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { type Browser, type Frame, firefox, type Page, type Request, webkit } from 'playwright-core'
import type { BrowserSignal } from './open-offline.ts'
import { fallQuiet, unlessAborted } from './quiet.ts'
import {
  backToFront,
  type Finding,
  type FindingKind,
  findSecrets,
  type Reading,
  shortAddress,
} from './scan.ts'
import { startSinkhole } from './sinkhole.ts'

export type PlaywrightEngine = 'firefox' | 'webkit'

/** Firefox on Linux wrote no lookup of a plain link or a dns-prefetch hint to its resolver log. */
const LINUX_FIREFOX_LOOKUPS =
  'name lookups on Linux: the resolver log of Firefox showed none for a plain link or a dns-prefetch hint, so only the static scan fails them'

/** What a run in each engine, and in Chrome, cannot see; the static scan covers some of it. */
export const UNOBSERVED = {
  chromium: ['name lookups: none of the planted hints were logged, behind the proxy or without it'],
  firefox: [
    ...(process.platform === 'linux' ? [LINUX_FIREFOX_LOOKUPS] : []),
    'scripts the browser compiled, which Playwright does not report',
    'a secret in a shadow tree or in the value of a form field: only the markup and text are read',
    'a blocked load that Firefox does not report to the console',
    'a file beside the saved one: Firefox reports no request for a local file',
    'a refresh in a sandboxed frame: Firefox says nothing about it',
    'a preconnect hint: Firefox opened no connection and looked up no name',
  ],
  webkit: [
    'UDP and loopback: WebKit has no switch for them; WebRTC and WebTransport are removed from the page, so a file that uses them is not seen by the run, and a request to a port on this machine goes there, not to the proxy (on Linux it hangs the load)',
    'name lookups: WebKit keeps no resolver log, and nothing here stops it asking the system, so a plain link and a dns-prefetch hint pass its run and the name may leave this machine',
    'scripts the browser compiled, which Playwright does not report',
    'a secret in a shadow tree or in the value of a form field: only the markup and text are read',
    'a blocked load that WebKit does not report to the console',
  ],
} as const

const TIME_LIMIT_MS = 60_000
// Requests for these load nothing from outside the file.
const EMBEDDED = /^(data|about):/

// Playwright's Firefox turns speculative connections off. The first four turn them on, the predictor
// too, which a release Firefox leaves off, so the check is stricter than a person's browser. The last
// keeps lookups on this machine: Firefox asks the system for each name, which is answered with
// "localhost" so that no query leaves, and each lookup is written to its resolver log.
const FIREFOX_PREFERENCES = {
  'network.http.speculative-parallel-limit': 6,
  'network.dns.disablePrefetch': false,
  'network.prefetch-next': true,
  'network.predictor.enabled': true,
  'network.dns.native-is-localhost': true,
  // Nothing may go around the proxy: WebRTC sends UDP to any address, HTTP/3 is UDP too, and a
  // secure resolver would send names to its own server.
  'media.peerconnection.enabled': false,
  'network.http.http3.enable': false,
  'network.trr.mode': 5,
}

const LAUNCHERS = { firefox, webkit }
const FIREFOX_BLOCKED =
  /Content-Security-Policy: The page.s settings blocked (?:the loading of a resource|an? [\w ]+?) \((?<directive>[\w-]+)\)(?: at (?<address>\S+))?/
const WEBKIT_BLOCKED_LOAD =
  /Refused to load (?<address>\S+) because it does not appear in the (?<directive>[\w-]+) directive/
const WEBKIT_REFUSED_TO_RUN = /^Refused to (?:execute|evaluate)/
// A line of Firefox's resolver log that names a host it asks the system about.
const LOOKUP_LINE = /NativeLookup host:(?<name>\S+)/g
const LOCAL_NAMES = new Set(['localhost', '127.0.0.1'])

const engineFinding = (
  where: BrowserSignal,
  detail: string,
  kind: FindingKind = 'load',
): Finding => ({ kind, where, detail })

/** The finding in a console message, if it reports a load or script that the policy refused. */
function consoleFinding(type: string, text: string): Finding[] {
  const blocked = FIREFOX_BLOCKED.exec(text)?.groups ?? WEBKIT_BLOCKED_LOAD.exec(text)?.groups
  if (blocked) {
    const { directive = '', address } = blocked
    const detail = `${directive} blocked ${address ? shortAddress(address) : 'something in the file'}`
    return [
      engineFinding(
        'content security policy',
        detail,
        directive.startsWith('script') ? 'script' : 'load',
      ),
    ]
  }
  if (WEBKIT_REFUSED_TO_RUN.test(text))
    return [
      engineFinding(
        'content security policy',
        'script-src blocked something in the file',
        'script',
      ),
    ]
  // Anything else an engine calls an error, such as a refused file, is shown rather than dropped.
  return type === 'error' ? [engineFinding('browser page', `console: ${shortAddress(text)}`)] : []
}

function requestFinding(request: Request, fileUrl: string): Finding[] {
  const url = request.url()
  const isTheFile = request.isNavigationRequest() && url === fileUrl
  if (isTheFile || EMBEDDED.test(url)) return []
  return [engineFinding('browser request', `requested ${shortAddress(url)}`)]
}

/** What a request shows the page sending: its address, headers and body. */
function requestReadings(request: Request): Reading[] {
  const headerLines = Object.entries(request.headers()).map(([name, value]) => `${name}: ${value}`)
  return [request.url(), ...headerLines, request.postData() ?? ''].map((text) => ({
    where: 'browser request',
    text,
  }))
}

/** What the frame shows, as its markup and its text, the text also read from its end. */
async function frameReadings(frame: Frame): Promise<Reading[]> {
  // A string, as the browser's own types are not in this package's compiler settings.
  const [markup = '', text = ''] = await frame.evaluate<string[]>(
    '[document.documentElement.outerHTML, document.documentElement.textContent]',
  )
  return [markup, text, backToFront(text)].map((shown) => ({ where: 'browser page', text: shown }))
}

/** Reads every frame; one that cannot be read is a finding, as it may hold what is not seen. */
async function pageReadings(page: Page): Promise<{ readings: Reading[]; findings: Finding[] }> {
  const readings: Reading[] = []
  const findings: Finding[] = []
  for (const frame of page.frames()) {
    try {
      readings.push(...(await frameReadings(frame)))
    } catch (error) {
      const detail = `could not read the frame at ${shortAddress(frame.url())}: ${error}`
      findings.push(engineFinding('browser page', detail, 'unreadable'))
    }
  }
  return { readings, findings }
}

/** The names that Firefox's resolver log shows it asked for, other than this machine's own. */
async function lookedUpNames(logFolder: string): Promise<string[]> {
  const names = new Set<string>()
  for (const file of await readdir(logFolder)) {
    const log = await readFile(join(logFolder, file), 'utf8')
    for (const { groups } of log.matchAll(LOOKUP_LINE)) names.add(groups?.name ?? '')
  }
  return [...names].filter((name) => !LOCAL_NAMES.has(name))
}

export interface EngineOptions {
  secrets?: readonly string[]
  timeLimitMs?: number
  tempRoot?: string | undefined
}

/**
 * Opens `file` in a new Firefox or WebKit behind a new sinkhole, waits for a quiet second after the
 * load event, and reports what was seen. Both are removed, even when the run throws.
 */
export async function checkInEngine(
  engine: PlaywrightEngine,
  file: string,
  { secrets = [], timeLimitMs = TIME_LIMIT_MS, tempRoot = tmpdir() }: EngineOptions,
): Promise<Finding[]> {
  const fileUrl = pathToFileURL(file).href
  const sinkhole = await startSinkhole()
  // The browser's environment: the resolver log is here, and nothing of ours. Playwright keeps the
  // profile in its own folder, which it removes when the browser closes; if this process is killed,
  // that folder stays.
  const home = await mkdtemp(join(tempRoot, 'pm-'))
  let browser: Browser | undefined
  try {
    const logFolder = join(home, 'logs')
    await mkdir(logFolder)
    const lost = new AbortController()
    const findings: Finding[] = []
    const sent: Reading[] = []
    browser = await LAUNCHERS[engine].launch({
      headless: true,
      timeout: timeLimitMs,
      proxy: { server: `socks5://127.0.0.1:${sinkhole.port}` },
      firefoxUserPrefs: engine === 'firefox' ? FIREFOX_PREFERENCES : {},
      env: {
        PATH: '/usr/bin:/bin',
        HOME: home,
        TMPDIR: home,
        LANG: 'en_US.UTF-8',
        MOZ_LOG: 'nsHostResolver:5',
        MOZ_LOG_FILE: join(logFolder, 'resolver'),
      },
    })
    browser.on('disconnected', () => lost.abort(new Error(`${engine} exited early`)))
    const page = await browser.newPage()
    // WebKit has no switch against UDP: WebRTC and WebTransport would reach any address past the
    // proxy, so the APIs are removed. A file that uses them is found by the static scan.
    if (engine === 'webkit')
      await page.addInitScript(() => {
        for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport'])
          Reflect.deleteProperty(globalThis, name)
      })
    page.on('crash', () => lost.abort(new Error('the page crashed')))
    page.on('console', (message) =>
      findings.push(...consoleFinding(message.type(), message.text())),
    )
    page.on('request', (request) => {
      findings.push(...requestFinding(request, fileUrl))
      sent.push(...requestReadings(request))
    })
    const deadline = AbortSignal.any([lost.signal, AbortSignal.timeout(timeLimitMs)])
    await unlessAborted(deadline, page.goto(fileUrl, { timeout: timeLimitMs }))
    await fallQuiet(() => findings.length + sent.length + sinkhole.arrivals(), deadline)
    const shown = await unlessAborted(deadline, pageReadings(page))
    // Wait before closing: the close would cut a connection that is about to name its destination,
    // and it would be listed as naming none. This wait is not under `deadline`.
    await sinkhole.settled()
    await browser.close()
    const names = engine === 'firefox' ? await lookedUpNames(logFolder) : []
    const lookups = names.map((name) => engineFinding('name lookup', `looked up ${name}`))
    const notPassedOn = sinkhole.notPassedOn()
    const connections = notPassedOn.map((to) => engineFinding('sinkhole', `connection to ${to}`))
    const connectionReadings = [...notPassedOn, ...names].map((text) => ({
      where: 'sinkhole',
      text,
    }))
    const secretFindings = [shown.readings, [...sent, ...connectionReadings]].flatMap((readings) =>
      findSecrets(secrets, readings),
    )
    return [...connections, ...lookups, ...findings, ...shown.findings, ...secretFindings]
  } finally {
    await browser?.close().catch(() => {})
    await sinkhole.close()
    await rm(home, { recursive: true, force: true })
  }
}
