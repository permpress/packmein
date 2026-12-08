// Every remote host here ends in ".invalid", which never resolves, and the browser under test can
// connect only to the sinkhole.
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { type DevTools, type DevToolsEvent, withIsolatedChrome } from '../src/chrome.ts'
import { checkOffline, watchPage } from '../src/open-offline.ts'
import { startSinkhole } from '../src/sinkhole.ts'
import {
  BROWSER_TEST,
  leavesNothingBehind,
  page,
  processesNaming,
  type RunningProcess,
  runningProcesses,
  scratchPages,
} from './offline-helpers.ts'

const { folder: scratch, write, check } = scratchPages()

test('a browser that stops answering fails in time and leaves nothing', BROWSER_TEST, async () => {
  const endless = page('<script>for (;;) {}</script>', '')
  await leavesNothingBehind((tempRoot) =>
    assert.rejects(
      check(endless, { timeLimitMs: 5000, tempRoot }),
      /did not finish within 5000 ms/,
    ),
  )
})

test('a folder is refused, with or without a closing slash', async () => {
  const folder = join(scratch(), 'folder.html')
  await mkdir(folder)
  for (const path of [folder, `${folder}/`])
    await assert.rejects(checkOffline(path), /is not a regular file/)
})

test('a path with nothing at it is refused', async () => {
  await assert.rejects(checkOffline(join(scratch(), 'absent.html')), /ENOENT/)
})

test('a file that cannot be opened fails and leaves nothing', BROWSER_TEST, async () => {
  const unreadable = await write(page(''))
  await chmod(unreadable, 0o000)
  await leavesNothingBehind((tempRoot) =>
    assert.rejects(checkOffline(unreadable, { tempRoot }), /could not open/),
  )
})

// Starts to ask for images only once it has loaded, and then never falls quiet.
const BUSY = page(
  "<script>addEventListener('load', () => setInterval(() => { new Image().src = 'http://busy.invalid/' + Math.random() }, 100))</script>",
  '',
)

/** Waits until `look` finds something. */
async function waitFor<T>(what: string, look: () => T | undefined): Promise<T> {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const found = look()
    if (found !== undefined) return found
    await sleep(50)
  }
  throw new Error(`waited in vain for ${what}`)
}

// The main process leads the group of the others.
const isMain = ({ pid, group }: RunningProcess) => pid === group

/** Kills the process; false when it had already left. */
function kill(pid: number): boolean {
  try {
    return process.kill(pid, 'SIGKILL')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw error
  }
}

/** Kills the processes that match among those of the browser whose profile is under `folder`. */
async function killInBrowser(
  folder: string,
  matches: (found: RunningProcess) => boolean,
): Promise<void> {
  const main = await waitFor('a browser', () => processesNaming(folder).find(isMain))
  let killedCount = 0
  for (const found of runningProcesses())
    if (found.group === main.pid && matches(found) && kill(found.pid)) killedCount += 1
  assert.ok(killedCount > 0, `found nothing to kill in the browser under ${folder}`)
}

const DEATHS = {
  'the browser dies': { matches: isMain, reason: /Chrome exited/ },
  'the page crashes': {
    matches: ({ command }: RunningProcess) => command.includes('--type=renderer'),
    reason: /the page crashed/,
  },
}

/**
 * Watches the busy page, runs `afterLoad` once a request shows that it has loaded, and expects the
 * watch to fail for `reason` and to leave nothing behind.
 */
async function assertBusyPageFails(
  timeLimitMs: number,
  reason: RegExp,
  afterLoad: (tempRoot: string) => Promise<void> = async () => {},
): Promise<void> {
  const url = pathToFileURL(await write(BUSY)).href
  // The sinkhole is the test's own, so that it can tell when the page has loaded.
  const sinkhole = await startSinkhole()
  try {
    await leavesNothingBehind(async (tempRoot) => {
      const chromeOptions = { proxyPort: sinkhole.port, timeLimitMs, tempRoot }
      const watching = withIsolatedChrome(chromeOptions, (devTools) =>
        watchPage(devTools, url, sinkhole.arrivals),
      )
      const rejected = assert.rejects(watching, reason)
      await waitFor('a request after the load', () => sinkhole.notPassedOn()[0])
      await afterLoad(tempRoot)
      await rejected
    })
  } finally {
    await sinkhole.close()
  }
}

for (const [death, { matches, reason }] of Object.entries(DEATHS)) {
  test(`the check fails when ${death} after the page has loaded`, BROWSER_TEST, () =>
    assertBusyPageFails(90_000, reason, (tempRoot) => killInBrowser(tempRoot, matches)),
  )
}

// The limit leaves a slow browser the time to load the page: without that, no request arrives and
// the test fails.
test('a page that never falls quiet fails at the time limit', BROWSER_TEST, () =>
  assertBusyPageFails(45_000, /did not finish within 45000 ms/),
)

test('the check fails at once when the browser dies before the load', BROWSER_TEST, async () => {
  const endless = page('<script>for (;;) {}</script>', '')
  await leavesNothingBehind(async (tempRoot) => {
    const rejected = assert.rejects(
      check(endless, { tempRoot, timeLimitMs: 90_000 }),
      /Chrome exited/,
    )
    await killInBrowser(tempRoot, isMain)
    await rejected
  })
})

/**
 * Stands in for a browser with one page. `react` runs as each command arrives and may send events;
 * a command it answers false to never gets an answer.
 */
function standInBrowser(
  react: (method: string, emit: (event: DevToolsEvent) => void) => boolean,
): DevTools {
  const listeners: ((event: DevToolsEvent) => void)[] = []
  const emit = (event: DevToolsEvent) => {
    for (const listener of listeners) listener(event)
  }
  return {
    closed: new AbortController().signal,
    listen: (listener) => {
      listeners.push(listener)
    },
    send<Result>(method: string) {
      const isAnswered = react(method, (event) => emit(event))
      if (!isAnswered) return new Promise<Result>(() => {})
      const answer = { targetId: 'target', sessionId: 'page', loaderId: 'load' }
      const frameTree = { frame: { loaderId: 'load', url: 'file:///saved.html' } }
      return Promise.resolve({ ...answer, frameTree, documents: [], strings: [] } as Result)
    },
  }
}

const LOADED = { method: 'Page.loadEventFired', params: {}, sessionId: 'page' }
const CRASHED = { method: 'Inspector.targetCrashed', params: {}, sessionId: 'page' }
const DETACHED = { method: 'Target.detachedFromTarget', params: { sessionId: 'page' } }

const watch = (devTools: DevTools) => watchPage(devTools, 'file:///saved.html', () => 0)

// No file was found that makes Chrome take its own page away, so a stand-in browser says it did.
test('the check fails when the page is detached after the load', async () => {
  const devTools = standInBrowser((method, emit) => {
    if (method === 'Page.navigate')
      setImmediate(() => {
        emit(LOADED)
        emit(DETACHED)
      })
    return true
  })
  await assert.rejects(watch(devTools), /the page went away/)
})

/**
 * Watches a stand-in browser and expects the watch still to wait when a quiet second after a load
 * would long have passed. The detachment of the page then ends it.
 */
async function assertStillWaiting(react: Parameters<typeof standInBrowser>[0]): Promise<void> {
  let emitLater: (event: DevToolsEvent) => void = () => {}
  const devTools = standInBrowser((method, emit) => {
    emitLater = emit
    return react(method, emit)
  })
  let isSettled = false
  const watching = watch(devTools).finally(() => {
    isSettled = true
  })
  const rejected = assert.rejects(watching, /the page went away/)
  await sleep(1500)
  assert.equal(isSettled, false)
  emitLater(DETACHED)
  await rejected
}

test('a page that stops answering after the load does not pass', async () => {
  const asked: string[] = []
  await assertStillWaiting((method, emit) => {
    asked.push(method)
    if (method === 'Page.navigate') setImmediate(() => emit(LOADED))
    return method !== 'Runtime.evaluate'
  })
  // The wait was for that answer, and not for the load.
  assert.equal(asked.at(-1), 'Runtime.evaluate')
})

for (const command of ['Network.enable', 'Page.navigate']) {
  test(`a page that crashes and leaves ${command} unanswered fails the check at once`, {
    timeout: 5000,
  }, async () => {
    const devTools = standInBrowser((method, emit) => {
      if (method !== command) return true
      setImmediate(() => emit(CRASHED))
      return false
    })
    await assert.rejects(watch(devTools), /the page crashed/)
  })
}

test('a crash reported while the page is being set up fails the check', async () => {
  const devTools = standInBrowser((method, emit) => {
    if (method === 'Network.enable') emit(CRASHED)
    if (method === 'Page.navigate') setImmediate(() => emit(LOADED))
    return true
  })
  await assert.rejects(watch(devTools), /the page crashed/)
})

test('a load event from before the file was asked for does not end the wait', async () => {
  await assertStillWaiting((method, emit) => {
    if (method === 'Page.enable') emit(LOADED)
    return true
  })
})

/**
 * A stand-in browser whose page sends one body that its event leaves out. The request is reported
 * when the command `sentDuring` arrives. `answer` answers for the body and may send events.
 */
function browserWithBody(
  answer: (emit: (event: DevToolsEvent) => void) => Promise<unknown>,
  sentDuring = 'Page.navigate',
): DevTools {
  const request = { url: 'http://body.invalid/', headers: {}, hasPostData: true }
  const requestSent = { method: 'Network.requestWillBeSent', params: { requestId: 'r', request } }
  const devTools = standInBrowser((method, emit) => {
    if (method === sentDuring) emit(requestSent)
    if (method === 'Page.navigate') setImmediate(() => emit(LOADED))
    return true
  })
  const heard: ((event: DevToolsEvent) => void)[] = []
  const emitNow = (event: DevToolsEvent) => {
    for (const listener of heard) listener(event)
  }
  const listen: DevTools['listen'] = (listener) => {
    heard.push(listener)
    devTools.listen(listener)
  }
  const send = <Result>(method: string) =>
    method === 'Network.getRequestPostData'
      ? (answer(emitNow) as Promise<Result>)
      : devTools.send<Result>(method)
  return { ...devTools, listen, send }
}

test('a body that cannot be read is a finding', async () => {
  const devTools = browserWithBody(() => Promise.reject(new Error('no body is kept')))
  const { findings } = await watch(devTools)
  assert.ok(
    findings.some(({ kind, detail }) => kind === 'unreadable' && detail.includes('body.invalid')),
    JSON.stringify(findings),
  )
})

// The page is still watched while the last commands are answered, so a request can arrive then.
for (const command of ['Debugger.disable', 'Runtime.evaluate']) {
  test(`a body of a request reported during ${command} is read`, async () => {
    const body = { postData: 'late body', base64Encoded: false }
    const { sent } = await watch(browserWithBody(async () => body, command))
    assert.ok(
      sent.some(({ text }) => text === 'late body'),
      JSON.stringify(sent),
    )
  })
}

test('a page that crashes while a body is awaited fails the check', async () => {
  const devTools = browserWithBody((emit) => {
    setImmediate(() => emit(CRASHED))
    return new Promise(() => {})
  })
  await assert.rejects(watch(devTools), /the page crashed/)
})

test('a body given in base64 is decoded', async () => {
  const body = { postData: Buffer.from('plain body').toString('base64'), base64Encoded: true }
  const { sent } = await watch(browserWithBody(async () => body))
  assert.ok(
    sent.some(({ text }) => text === 'plain body'),
    JSON.stringify(sent),
  )
})

test('a failure to clean up does not hide why the run failed', BROWSER_TEST, async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'pm-'))
  const chromeOptions = { proxyPort: 1, timeLimitMs: 20_000, tempRoot }
  try {
    const run = withIsolatedChrome(chromeOptions, async () => {
      // The profile can then no longer be removed from its folder.
      await chmod(tempRoot, 0o500)
      throw new Error('the reason the run failed')
    })
    await assert.rejects(run, /the reason the run failed.*clean up/s)
  } finally {
    await chmod(tempRoot, 0o700)
    await rm(tempRoot, { recursive: true, force: true })
  }
})
