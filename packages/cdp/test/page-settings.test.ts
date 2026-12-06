import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CdpClient, type CdpSession } from '../src/index.ts'
import { applyPageSettings, resolvePageSettings } from '../src/page-settings.ts'
import { FakeConnection } from './fake-connection.ts'

const CHROME = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 HeadlessChrome/158.0.0.0 Safari/537.36'

/** A browser that answers `Browser.getVersion` with `userAgent`. */
function browser(userAgent: unknown = CHROME) {
  const connection = new FakeConnection()
  connection.onWrite = () => {
    const { id } = JSON.parse(connection.written.at(-1) as string) as { id: number }
    connection.receive({ id, result: { userAgent } })
  }
  return new CdpClient(connection)
}

/** A session that writes down what it was sent. */
function recordingSession() {
  const sent: Array<{ method: string; params: unknown }> = []
  const session: CdpSession = {
    sessionId: 's',
    send: (method, params) => {
      sent.push({ method, params })
      return Promise.resolve({} as never)
    },
    on: () => () => {},
  }
  return { session, sent }
}

test("the user agent keeps Chrome's own string and adds the packmein token", async () => {
  const settings = await resolvePageSettings(browser(), { version: '1.2.3' })
  assert.equal(
    settings.userAgent,
    `${CHROME} packmein/1.2.3 (+https://github.com/permpress/packmein)`,
  )
  assert.ok(settings.userAgent.includes('HeadlessChrome'))
})

test('the defaults are scripts on and a viewport of 1280 by 800 at scale 1', async () => {
  const settings = await resolvePageSettings(browser(), { version: '1.0.0' })
  assert.equal(settings.javascript, true)
  assert.deepEqual(settings.viewport, { width: 1280, height: 800, scale: 1 })
})

test('a version that could break the header is INVALID_INPUT', async () => {
  for (const version of ['', '1.0\r\nX: y', 'a b', 'x'.repeat(100), 3 as never]) {
    await assert.rejects(resolvePageSettings(browser(), { version }), { code: 'INVALID_INPUT' })
  }
})

test('a viewport that is not whole, positive and sensible is INVALID_INPUT', async () => {
  const bad = [
    { width: 0, height: 800 },
    { width: 1280, height: -1 },
    { width: 1.5, height: 800 },
    { width: Number.NaN, height: 800 },
    { width: 1280, height: 100_000 },
    { width: '800' as never, height: 600 },
    { width: 800, height: 600, scale: 0 },
    { width: 800, height: 600, scale: Number.POSITIVE_INFINITY },
    { width: 800, height: 600, scale: 50 },
    { width: 800, height: 600, scale: null as never },
  ]
  for (const viewport of bad) {
    await assert.rejects(
      resolvePageSettings(browser(), { version: '1', viewport }),
      { code: 'INVALID_INPUT' },
      JSON.stringify(viewport),
    )
  }
})

test('a Chrome that gives no user agent is a failure, not an empty string', async () => {
  for (const userAgent of [null, '', 5]) {
    await assert.rejects(resolvePageSettings(browser(userAgent), { version: '1' }), /user agent/)
  }
})

test('a page gets scripts off, the user agent and the viewport; a frame gets no viewport', async () => {
  const settings = await resolvePageSettings(browser(), {
    version: '1',
    javascript: false,
    viewport: { width: 800, height: 600, scale: 2 },
  })
  const page = recordingSession()
  await applyPageSettings({ kind: 'page', session: page.session }, settings)
  assert.deepEqual(
    page.sent.map(({ method }) => method),
    [
      'Emulation.setScriptExecutionDisabled',
      'Emulation.setUserAgentOverride',
      'Emulation.setDeviceMetricsOverride',
    ],
  )
  assert.deepEqual(page.sent[2]?.params, {
    width: 800,
    height: 600,
    deviceScaleFactor: 2,
    mobile: false,
  })
  const frame = recordingSession()
  await applyPageSettings({ kind: 'frame', session: frame.session }, settings)
  assert.deepEqual(
    frame.sent.map(({ method }) => method),
    ['Emulation.setScriptExecutionDisabled', 'Emulation.setUserAgentOverride'],
  )
})

test('scripts stay on unless javascript is false', async () => {
  const settings = await resolvePageSettings(browser(), { version: '1', javascript: true })
  const page = recordingSession()
  await applyPageSettings({ kind: 'page', session: page.session }, settings)
  assert.equal(
    page.sent.some(({ method }) => method === 'Emulation.setScriptExecutionDisabled'),
    false,
  )
})

test('a worker gets the user agent through Network and nothing else', async () => {
  const settings = await resolvePageSettings(browser(), { version: '1', javascript: false })
  const worker = recordingSession()
  await applyPageSettings({ kind: 'worker', session: worker.session }, settings)
  assert.deepEqual(worker.sent, [
    { method: 'Network.setUserAgentOverride', params: { userAgent: settings.userAgent } },
  ])
})

test('a popup and any other target get nothing', async () => {
  const settings = await resolvePageSettings(browser(), { version: '1', javascript: false })
  for (const kind of ['popup', 'other']) {
    const target = recordingSession()
    await applyPageSettings({ kind, session: target.session }, settings)
    assert.deepEqual(target.sent, [], kind)
  }
})

test('javascript must be a boolean, so that scripts never come on by a wrong value', async () => {
  for (const javascript of ['false', 0, null]) {
    await assert.rejects(
      resolvePageSettings(browser(), { version: '1', javascript: javascript as never }),
      { code: 'INVALID_INPUT' },
    )
  }
  await assert.rejects(resolvePageSettings(browser(), { version: '1', viewport: null as never }), {
    code: 'INVALID_INPUT',
  })
})
