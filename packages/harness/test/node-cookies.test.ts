// Cookies 'isolated' and 'off' against a real Chrome that can reach only a request-logging site. The
// site sets a cookie in every response and writes down each request that carries one, so a Chrome
// that keeps its promise shows no cookie in either direction, and the isolated run (the control)
// shows both.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type CdpClient, navigate, requireNoStoredCookies, storedCookies } from '@packmein/cdp'
import { cookiePolicy } from '@packmein/node'
import { closeTab, openTab, type Tab, withCdpClient } from './cdp-helpers.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import { type Site, type SiteFile, startSite } from './request-site.ts'
import { withinLimit } from './step-limit.ts'

const STEP_LIMIT_MS = 30_000
const limited = <T>(step: string, work: Promise<T>) => withinLimit(step, STEP_LIMIT_MS, work)

/** A response that sets the cookie `name`; `attributes` are cookie attributes such as `; SameSite=None; Secure`, with the leading `; `. */
const setting = (name: string, file: SiteFile = {}, attributes = ''): SiteFile => ({
  ...file,
  headers: { ...file.headers, 'set-cookie': `${name}=1; Path=/${attributes}` },
})
const FRAME_COOKIE = '; SameSite=None; Secure'

/** Every way that a page sends or stores a cookie. */
const FULL_PAGE = (origins: [string, string]) => `<!doctype html><meta charset="utf-8">
<link rel="icon" href="data:,"><title>full</title>
<img src="/pixel.png"><script src="/script.js"></script>
<iframe src="${origins[1]}/frame.html"></iframe>
<script type="module">
  window.pageDone = (async () => {
  const out = {}
  const attempt = async (name, work) => {
    try { out[name] = await work() } catch (error) { out[name] = 'threw ' + error.name }
  }
  document.cookie = 'inline=1'
  out.cookieAfterWrite = document.cookie
  await attempt('localStorage', () => { localStorage.setItem('a', '1'); return localStorage.getItem('a') })
  await attempt('sessionStorage', () => { sessionStorage.setItem('a', '1'); return sessionStorage.getItem('a') })
  await attempt('serviceWorker', async () => { await navigator.serviceWorker.register('/sw.js'); return 'registered' })
  await attempt('redirect', async () => (await fetch('/redirect')).status)
  await attempt('beacon', async () => navigator.sendBeacon('/beacon', 'x'))
  await attempt('worker', () => new Promise((resolve, reject) => {
    const worker = new Worker('/worker.js')
    worker.onmessage = () => resolve('answered')
    worker.onerror = () => reject(new Error('worker'))
  }))
  return out
  })()
</script>`

const PIXEL_FILE: SiteFile = { type: 'image/png', body: 'x' }

const cookieSite = () =>
  startSite((origins) => ({
    '/seed': setting('seed', { body: 'seed' }),
    '/full.html': setting('main', { body: FULL_PAGE(origins) }),
    '/script.js': setting('script', { type: 'text/javascript', body: "document.cookie = 'ext=1'" }),
    '/pixel.png': setting('pixel', PIXEL_FILE),
    '/redirect': setting('redirect', { status: 302, headers: { location: '/after' } }),
    '/after': setting('after', { body: 'after' }),
    '/echo': setting('echo', { body: 'echo' }),
    '/beacon': setting('beacon', { body: 'ok' }),
    '/sw.js': setting('sw', { type: 'text/javascript', body: '' }),
    '/worker.js': setting('worker', {
      type: 'text/javascript',
      body: "fetch('/from-worker').finally(() => postMessage('done'))",
    }),
    '/from-worker': setting('fromworker', { body: 'ok' }),
    '/frame.html': setting(
      'frame',
      {
        body: `<!doctype html><link rel="icon" href="data:,"><img src="/frame-pixel.png"><script>document.cookie = 'framejs=1; SameSite=None; Secure'</script>`,
      },
      FRAME_COOKIE,
    ),
    '/frame-pixel.png': setting('framepixel', PIXEL_FILE, FRAME_COOKIE),
  }))

/** A site and a Chrome that can reach only it. `cookies` is the option that the Chrome is started for. */
async function withCookieChrome(
  cookies: 'isolated' | 'off',
  use: (client: CdpClient, site: Site) => Promise<void>,
) {
  const site = await cookieSite()
  try {
    await withCdpClient([...site.origins], (client) => use(client, site), {
      preferences: cookiePolicy(cookies).preferences,
    })
  } finally {
    await site.close()
  }
}

const open = (client: CdpClient) => limited('opening a tab', openTab(client))
const close = (tab: Tab) => limited('closing a tab', closeTab(tab))

/** Loads each path on the first origin in turn, waiting for the page and its quiet network. */
async function visit(tab: Tab, site: Site, ...pathsToLoad: string[]) {
  for (const path of pathsToLoad) {
    await limited(`navigating to ${path}`, navigate(tab, `${site.origins[0]}${path}`))
  }
}

/** Seeds both origins, loads the full page and returns what its script saw. */
async function loadFullPage(tab: Tab, site: Site): Promise<Record<string, unknown>> {
  await limited('seeding the framed origin', navigate(tab, `${site.origins[1]}/seed`))
  await visit(tab, site, '/seed', '/full.html')
  const { result } = await limited(
    'the page script finishing',
    tab.page.session.send<{ result: { value: Record<string, unknown> } }>('Runtime.evaluate', {
      expression: 'window.pageDone',
      awaitPromise: true,
      returnByValue: true,
    }),
  )
  // A beacon is only queued when the script ends, so wait for it to arrive before reading the log.
  await limited(
    'the beacon arriving',
    waitFor(() => site.hits('/beacon') > 0),
  )
  return result.value
}

/** Every request of the full page that carries the seeded cookie in the control run, and that `off` must leave bare. */
const COOKIE_PATHS = [
  '/pixel.png',
  '/script.js',
  '/redirect',
  '/after',
  '/beacon',
  '/from-worker',
  '/frame-pixel.png',
]

const paths = (site: Site) => site.cookieRequests().map(({ path }) => path)

test(
  'isolated, the control: cookies are sent and stored, so the zero-cookie tests can fail',
  BROWSER_TEST,
  () =>
    withCookieChrome('isolated', async (client, site) => {
      const tab = await open(client)
      const outcome = await loadFullPage(tab, site)
      for (const path of COOKIE_PATHS) {
        assert.ok(paths(site).includes(path), `${path} carries a cookie when cookies are kept`)
      }
      assert.equal(outcome.serviceWorker, 'registered')
      assert.equal(outcome.sessionStorage, '1')
      assert.match(String(outcome.cookieAfterWrite), /inline=1/)
      assert.equal(outcome.localStorage, '1')
      assert.ok((await storedCookies(client, tab.context)).length > 0)
      await assert.rejects(requireNoStoredCookies(client, tab.context), { kind: 'cookies-stored' })
      await close(tab)
    }),
)

test(
  'isolated: a cookie set by a response is sent with the next request, and a second capture gets none',
  BROWSER_TEST,
  () =>
    withCookieChrome('isolated', async (client, site) => {
      const first = await open(client)
      await visit(first, site, '/seed', '/echo')
      assert.deepEqual(
        site.cookieRequests().filter(({ path }) => path === '/echo'),
        [{ path: '/echo', cookie: 'seed=1' }],
      )
      const echoWithCookie = () =>
        site.cookieRequests().filter(({ path }) => path === '/echo').length
      const before = echoWithCookie()
      const second = await open(client)
      await visit(second, site, '/echo')
      assert.equal(echoWithCookie(), before, 'the new context starts with no cookie')
      assert.deepEqual(await storedCookies(client, second.context), [
        { name: 'echo', domain: '127.0.0.1' },
      ])
      await Promise.all([close(first), close(second)])
    }),
)

test('isolated: two captures at once keep their cookies apart', BROWSER_TEST, () =>
  withCookieChrome('isolated', async (client, site) => {
    const [a, b] = await Promise.all([open(client), open(client)])
    await Promise.all([visit(a, site, '/seed'), visit(b, site, '/after')])
    const named = async (tab: Tab) => (await storedCookies(client, tab.context)).map((c) => c.name)
    assert.deepEqual(await named(a), ['seed'])
    assert.deepEqual(await named(b), ['after'])
    await visit(b, site, '/echo')
    assert.deepEqual(
      site.cookieRequests().filter(({ path }) => path === '/echo'),
      [{ path: '/echo', cookie: 'after=1' }],
      'the second capture sent its own cookie and not the first one’s',
    )
    await Promise.all([close(a), close(b)])
  }),
)

test(
  'off: across the full page the server sees no Cookie header and the store stays empty',
  BROWSER_TEST,
  () =>
    withCookieChrome('off', async (client, site) => {
      const tab = await open(client)
      const outcome = await loadFullPage(tab, site)
      assert.deepEqual(site.cookieRequests(), [])
      assert.deepEqual(await storedCookies(client, tab.context), [])
      await requireNoStoredCookies(client, tab.context)
      // The page did load, and its requests did reach the server, which tried to set cookies.
      for (const path of [...COOKIE_PATHS, '/frame.html']) {
        assert.ok(site.hits(path) > 0, path)
      }
      assert.equal(outcome.redirect, 200)
      await close(tab)
    }),
)

test(
  'off: a script that writes document.cookie stores nothing and raises no error',
  BROWSER_TEST,
  () =>
    withCookieChrome('off', async (client, site) => {
      const tab = await open(client)
      const outcome = await loadFullPage(tab, site)
      assert.equal(outcome.cookieAfterWrite, '')
      assert.deepEqual(await storedCookies(client, tab.context), [])
      await close(tab)
    }),
)

test(
  'off: localStorage and sessionStorage throw in the page and the capture goes on',
  BROWSER_TEST,
  () =>
    withCookieChrome('off', async (client, site) => {
      const tab = await open(client)
      const outcome = await loadFullPage(tab, site)
      assert.equal(outcome.localStorage, 'threw SecurityError')
      assert.equal(outcome.sessionStorage, 'threw SecurityError')
      assert.equal(outcome.worker, 'answered', 'a plain worker still runs')
      await close(tab)
    }),
)

test('off: a service worker does not register', BROWSER_TEST, () =>
  withCookieChrome('off', async (client, site) => {
    const tab = await open(client)
    const outcome = await loadFullPage(tab, site)
    assert.notEqual(outcome.serviceWorker, 'registered')
    assert.match(String(outcome.serviceWorker), /^threw /)
    await close(tab)
  }),
)

test('off: a frame of another origin sends nothing and stores nothing', BROWSER_TEST, () =>
  withCookieChrome('off', async (client, site) => {
    const tab = await open(client)
    await loadFullPage(tab, site)
    assert.ok(site.hits('/frame.html') > 0 && site.hits('/frame-pixel.png') > 0)
    assert.equal(paths(site).filter((path) => path.startsWith('/frame')).length, 0)
    assert.deepEqual(await storedCookies(client, tab.context), [])
    await close(tab)
  }),
)

/** Loads two pages in the browser's default context, each to its end, and returns its stored cookies. */
async function usingDefaultContext(client: CdpClient, site: Site): Promise<unknown[]> {
  for (const path of ['/seed', '/echo']) {
    // A page made without a context of its own lives in the default one.
    const { targetId } = await client.send<{ targetId: string }>('Target.createTarget', {
      url: `${site.origins[0]}${path}`,
    })
    const { sessionId } = await client.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId,
      flatten: true,
    })
    const session = client.session(sessionId)
    await limited(
      `${path} loading in the default context`,
      waitForAsync(async () => {
        const { result } = await session.send<{ result: { value: string } }>('Runtime.evaluate', {
          expression: 'document.readyState + " " + location.href',
          returnByValue: true,
        })
        return result.value === `complete ${site.origins[0]}${path}`
      }),
    )
    await client.send('Target.closeTarget', { targetId })
  }
  return (await client.send<{ cookies: unknown[] }>('Storage.getCookies')).cookies
}

test(
  'off: the browser’s default context sends and stores nothing, like a capture context',
  BROWSER_TEST,
  () =>
    withCookieChrome('off', async (client, site) => {
      assert.deepEqual(await usingDefaultContext(client, site), [])
      assert.deepEqual(site.cookieRequests(), [])
    }),
)

test(
  'isolated, the control for the default context: the second page sends the first one’s cookie',
  BROWSER_TEST,
  () =>
    withCookieChrome('isolated', async (client, site) => {
      assert.equal((await usingDefaultContext(client, site)).length, 2)
      assert.deepEqual(
        site.cookieRequests().filter(({ path }) => path === '/echo'),
        [{ path: '/echo', cookie: 'seed=1' }],
      )
    }),
)

test('a Chrome that ignores the setting fails the check with cookies-stored', BROWSER_TEST, () =>
  // Started for isolated, so it keeps cookies: this is what a Chrome that dropped the preference does.
  withCookieChrome('isolated', async (client, site) => {
    const tab = await open(client)
    await visit(tab, site, '/seed')
    await assert.rejects(requireNoStoredCookies(client, tab.context), (error: Error) => {
      assert.equal((error as { kind?: string }).kind, 'cookies-stored')
      assert.match(
        error.message,
        /cookies are off, yet Chrome stored 1 \(domains: "127\.0\.0\.1"\)/,
      )
      return true
    })
    await close(tab)
  }),
)

const POLL_MS = 50

/** Polls until `condition` holds; stops by itself after `STEP_LIMIT_MS`, so a failed step leaves no timer running. */
async function waitFor(condition: () => boolean): Promise<void> {
  await waitForAsync(async () => condition())
}

async function waitForAsync(condition: () => Promise<boolean>): Promise<void> {
  const stopAt = Date.now() + STEP_LIMIT_MS
  // A page that is committing can reject an evaluation; that only means "not yet".
  while (!(await condition().catch(() => false))) {
    if (Date.now() > stopAt) throw new Error('the condition did not hold in time')
    await new Promise((done) => setTimeout(done, POLL_MS))
  }
}
