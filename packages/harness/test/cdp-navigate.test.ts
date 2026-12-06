import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer as createSecureServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  applyPageSettings,
  type CaptureTab,
  type CdpClient,
  createContext,
  type NavigateOptions,
  type NavigationResult,
  navigate,
  openPage,
  type PageSettingsOptions,
  RequestTable,
  resolvePageSettings,
  type Target,
  TargetTree,
} from '@packmein/cdp'
import { withCdpClient } from './cdp-helpers.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import { type Site, type SiteFile, startSite } from './request-site.ts'

const html = (body: string, head = ''): SiteFile => ({
  body: `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><title></title>${head}${body}`,
})
const VERSION = '0.0.0-test'

interface Tab extends CaptureTab {
  tree: TargetTree
}

/** One capture in its own context: its settings applied to the page and every frame, its table watching. */
async function openTab(
  client: CdpClient,
  settings: Omit<PageSettingsOptions, 'version'> = {},
): Promise<Tab> {
  const resolved = await resolvePageSettings(client, { version: VERSION, ...settings })
  const table = new RequestTable(client)
  const context = await createContext(client)
  const page = await openPage(client, context)
  await applyPageSettings({ kind: 'page', session: page.session }, resolved)
  await table.watch(page.session)
  const tree = await TargetTree.start(client, page, {
    onTarget: async (target) => {
      await applyPageSettings(target, resolved)
      await table.watch(target.session, target.gone)
    },
  })
  return { client, context, page, table, tree }
}

async function closeTab(tab: Tab): Promise<void> {
  tab.table.stop()
  tab.tree.stop()
  await tab.context.dispose()
}

/** A site, a Chrome that may reach only it (and `more`), and the use of it. */
async function withSite(
  files: (origins: [string, string]) => Record<string, SiteFile>,
  use: (client: CdpClient, site: Site) => Promise<void>,
  more: readonly string[] = [],
) {
  const site = await startSite(files)
  try {
    await withCdpClient([...site.origins, ...more], (client) => use(client, site))
  } finally {
    await site.close()
  }
}

/** A capture of `path` on the first origin, closed afterwards. */
async function capture(
  client: CdpClient,
  site: Site,
  path: string,
  options: NavigateOptions & { spentMs?: number } = {},
  settings: Omit<PageSettingsOptions, 'version'> = {},
): Promise<{ tab: Tab; result: NavigationResult; waitedMs: number }> {
  const tab = await openTab(client, settings)
  const startedAt = performance.now()
  try {
    const result = await navigate(tab, `${site.origins[0]}${path}`, {
      ...options,
      // A capture that has already spent time starting Chrome, counted from the moment of navigating.
      startedAt: startedAt - (options.spentMs ?? 0),
    })
    return { tab, result, waitedMs: performance.now() - startedAt }
  } catch (error) {
    await closeTab(tab)
    throw error
  }
}

async function evaluateIn(target: Target | Tab, expression: string): Promise<unknown> {
  const session = 'page' in target ? target.page.session : target.session
  const { result } = await session.send<{ result: { value: unknown } }>('Runtime.evaluate', {
    expression,
    returnByValue: true,
  })
  return result.value
}

/** Reads the page's own title and text through an isolated world, which scripts off do not stop. */
async function readDocument(session: Tab['page']['session'], frameId: string) {
  const { executionContextId } = await session.send<{ executionContextId: number }>(
    'Page.createIsolatedWorld',
    { frameId, worldName: 'reader' },
  )
  const { result } = await session.send<{ result: { value: string } }>('Runtime.evaluate', {
    contextId: executionContextId,
    expression: 'document.title + "|" + document.body.textContent',
    returnByValue: true,
  })
  return result.value
}

async function mainFrameId(tab: Tab): Promise<string> {
  const { frameTree } = await tab.page.session.send<{ frameTree: { frame: { id: string } } }>(
    'Page.getFrameTree',
  )
  return frameTree.frame.id
}

/** A page whose load event waits 20 seconds for an image: far past every limit the tests set. */
const slowImageSite = () => ({
  '/page.html': html('<body><p>shown</p><img src="/slow.png">'),
  '/slow.png': { type: 'image/png', delayMs: 20_000 },
})

const SCRIPTED = `<script>
  document.title = 'early'
  setTimeout(() => document.body.append('timer-text'), 100)
  addEventListener('load', () => { document.title = 'load-ran' })
</script>`

test(
  'a page that loads and goes quiet is settled, and the result names its document',
  BROWSER_TEST,
  async () => {
    await withSite(
      () => ({
        '/page.html': html('<body><img src="/late.png"><p>hello'),
        '/late.png': { type: 'image/png', delayMs: 400 },
      }),
      async (client, site) => {
        const { tab, result, waitedMs } = await capture(client, site, '/page.html')
        assert.equal(result.stopReason, 'settled')
        assert.deepEqual(result.losses, [])
        assert.equal(result.finalUrl, `${site.origins[0]}/page.html`)
        assert.equal(result.status, 200)
        assert.equal(result.mimeType, 'text/html')
        assert.equal(site.hits('/late.png'), 1)
        assert.ok(waitedMs >= 400, `the load event waited for the delayed image: ${waitedMs} ms`)
        await closeTab(tab)
      },
    )
  },
)

test(
  'a load event that comes after loadMs ends the wait with a partial result',
  BROWSER_TEST,
  async () => {
    await withSite(slowImageSite, async (client, site) => {
      const { tab, result, waitedMs } = await capture(client, site, '/page.html', {
        timeouts: { loadMs: 1_500 },
      })
      assert.equal(result.stopReason, 'load-timeout')
      assert.deepEqual(
        result.losses.map(({ code }) => code),
        ['wait-timed-out'],
      )
      assert.ok(waitedMs >= 1_400 && waitedMs < 5_000, `waited ${waitedMs} ms`)
      assert.match(String(await evaluateIn(tab, 'document.body.textContent')), /shown/)
      await closeTab(tab)
    })
  },
)

test(
  'totalMs below loadMs ends the wait at the capture deadline without an error',
  BROWSER_TEST,
  async () => {
    await withSite(slowImageSite, async (client, site) => {
      const { tab, result, waitedMs } = await capture(client, site, '/page.html', {
        timeouts: { totalMs: 4_000, loadMs: 30_000 },
      })
      assert.equal(result.stopReason, 'load-timeout')
      // 4,000 less the quarter that the copy keeps.
      assert.ok(waitedMs >= 2_900 && waitedMs < 3_900, `waited ${waitedMs} ms`)
      await closeTab(tab)
    })
  },
)

test('a launch time already spent counts toward totalMs', BROWSER_TEST, async () => {
  await withSite(slowImageSite, async (client, site) => {
    const { tab, result, waitedMs } = await capture(client, site, '/page.html', {
      timeouts: { totalMs: 12_000, loadMs: 30_000 },
      spentMs: 7_000,
    })
    assert.equal(result.stopReason, 'load-timeout')
    assert.ok(waitedMs < 3_500, `the 9,000 ms deadline was 2,000 ms away; waited ${waitedMs} ms`)
    await closeTab(tab)
  })
})

test(
  'a document that streams for ever is a partial page, and one that never starts has no snapshot',
  BROWSER_TEST,
  async () => {
    await withSite(
      () => ({
        '/endless.html': {
          hang: true,
          type: 'text/html; charset=utf-8',
          body: '<!doctype html><p>so far</p>',
        },
        '/silent.html': { silent: true },
      }),
      async (client, site) => {
        const { tab, result } = await capture(client, site, '/endless.html', {
          timeouts: { loadMs: 1_500 },
        })
        assert.equal(result.stopReason, 'load-timeout')
        assert.deepEqual(
          result.losses.map(({ code }) => code),
          ['wait-timed-out'],
        )
        assert.match(String(await evaluateIn(tab, 'document.body.textContent')), /so far/)
        await closeTab(tab)
        await assert.rejects(
          capture(client, site, '/silent.html', { timeouts: { loadMs: 1_500 } }),
          { code: 'TIMEOUT_NO_SNAPSHOT' },
        )
      },
    )
  },
)

test('a page that asks for something every 200 ms ends at settleMs', BROWSER_TEST, async () => {
  await withSite(
    () => ({
      '/page.html': html(
        '<body><script>setInterval(() => fetch("/ping").catch(() => {}), 200)</script>',
      ),
      '/ping': { body: 'pong' },
    }),
    async (client, site) => {
      const { tab, result, waitedMs } = await capture(client, site, '/page.html', {
        timeouts: { settleMs: 1_500 },
      })
      assert.equal(result.stopReason, 'settle-timeout')
      assert.deepEqual(
        result.losses.map(({ code }) => code),
        ['wait-timed-out'],
      )
      assert.ok(waitedMs >= 1_400 && waitedMs < 8_000, `waited ${waitedMs} ms`)
      await closeTab(tab)
    },
  )
})

test(
  'a redirect through two hosts ends on the last, and the chain stays in the table',
  BROWSER_TEST,
  async () => {
    await withSite(
      ([a, b]) => ({
        '/start': { status: 302, headers: { location: `${b}/middle` } },
        '/middle': { status: 301, headers: { location: `${a}/final.html` } },
        '/final.html': html('<body>arrived'),
      }),
      async (client, site) => {
        const [a, b] = site.origins
        const { tab, result } = await capture(client, site, '/start')
        assert.equal(result.finalUrl, `${a}/final.html`)
        assert.equal(result.status, 200)
        const [record] = tab.table.byUrl(`${a}/start`)
        assert.deepEqual(record?.chain, [`${a}/start`, `${b}/middle`, `${a}/final.html`])
        await closeTab(tab)
      },
    )
  },
)

test(
  'a navigation inside the wait is followed and the final address is read at the end',
  BROWSER_TEST,
  async () => {
    await withSite(
      () => ({
        '/first.html': html(
          '<body><script>new Image().src = "/slow1.png"; setTimeout(() => location.replace("/second.html"), 1300)</script>',
        ),
        '/slow1.png': { type: 'image/png', delayMs: 1_000 },
        '/second.html': html('<body>second<script>new Image().src = "/slow2.png"</script>'),
        '/slow2.png': { type: 'image/png', delayMs: 1_500 },
      }),
      async (client, site) => {
        // The first page loads at once and is quiet at about 1,550 ms; the redirect at 1,300 ms comes first.
        // Without a fresh settle window the limit falls at about 2,900 ms, before the second page is
        // quiet at about 3,400 ms. With one, it falls at about 4,100 ms.
        const { tab, result } = await capture(client, site, '/first.html', {
          timeouts: { settleMs: 2_800 },
        })
        assert.equal(result.finalUrl, `${site.origins[0]}/second.html`)
        assert.equal(result.stopReason, 'settled')
        assert.match(String(await evaluateIn(tab, 'document.body.textContent')), /second/)
        await closeTab(tab)
      },
    )
  },
)

test(
  'a status of 400 or more, a download and a file that is not a page are NAVIGATION',
  BROWSER_TEST,
  async () => {
    await withSite(
      () => ({
        '/missing.html': { status: 404, body: '<!doctype html><p>a real page with a body' },
        '/forbidden.html': { status: 403, body: 'no' },
        '/file.zip': {
          type: 'application/octet-stream',
          headers: { 'content-disposition': 'attachment; filename="a.zip"' },
          body: 'PK',
        },
        '/notes.txt': { type: 'text/plain', body: 'plain words' },
      }),
      async (client, site) => {
        const refused = async (path: string, message: RegExp) => {
          await assert.rejects(capture(client, site, path), { code: 'NAVIGATION', message })
        }
        await refused('/missing.html', /status 404/)
        await refused('/forbidden.html', /status 403/)
        await refused('/file.zip', /download, not a page/)
        await refused('/notes.txt', /text\/plain is not a page/)
      },
    )
  },
)

test(
  'an address that is not http or https is INVALID_INPUT before anything is sent to Chrome',
  BROWSER_TEST,
  async () => {
    await withSite(
      () => ({ '/page.html': html('<body>x') }),
      async (client) => {
        const tab = await openTab(client)
        for (const url of [
          'data:text/html,<p>x',
          'file:///etc/hosts',
          'javascript:alert(1)',
          'chrome://version',
          'about:blank',
          'ftp://127.0.0.1/x',
          'not a url',
          '',
          42 as never,
        ]) {
          await assert.rejects(navigate(tab, url), { code: 'INVALID_INPUT' }, String(url))
        }
        assert.equal(await evaluateIn(tab, 'location.href'), 'about:blank')
        await closeTab(tab)
      },
    )
  },
)

test(
  "a name that does not resolve is NAVIGATION with Chrome's own text",
  BROWSER_TEST,
  async () => {
    await withSite(
      () => ({}),
      async (client) => {
        const tab = await openTab(client)
        // The sealed Chrome reaches the network only through a proxy that refuses, so Chrome's text is
        // the proxy's failure, not ERR_NAME_NOT_RESOLVED; the mapping is the same.
        await assert.rejects(navigate(tab, 'http://no-such-host.invalid/'), {
          code: 'NAVIGATION',
          message: /net::ERR_[A-Z_]+/,
        })
        await closeTab(tab)
      },
    )
  },
)

test(
  'a certificate that Chrome does not trust is NAVIGATION, and nothing bypasses it',
  BROWSER_TEST,
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'packmein-tls-'))
    const key = join(dir, 'key.pem')
    const cert = join(dir, 'cert.pem')
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        key,
        '-out',
        cert,
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
      ],
      { stdio: 'ignore' },
    )
    const server = createSecureServer(
      { key: readFileSync(key), cert: readFileSync(cert) },
      (_, response) => {
        response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><p>secret</p>')
      },
    )
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const origin = `https://localhost:${(server.address() as AddressInfo).port}`
    try {
      await withSite(
        () => ({}),
        async (client) => {
          const tab = await openTab(client)
          await assert.rejects(navigate(tab, `${origin}/`), {
            code: 'NAVIGATION',
            message: /net::ERR_CERT/,
          })
          await closeTab(tab)
        },
        [origin],
      )
    } finally {
      server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

test('the viewport sets the width of the top page', BROWSER_TEST, async () => {
  await withSite(
    () => ({ '/page.html': html('<body>x') }),
    async (client, site) => {
      const { tab } = await capture(
        client,
        site,
        '/page.html',
        {},
        { viewport: { width: 800, height: 600, scale: 2 } },
      )
      assert.equal(
        await evaluateIn(tab, 'innerWidth + "x" + innerHeight + "@" + devicePixelRatio'),
        '800x600@2',
      )
      await closeTab(tab)
      const fallback = await capture(client, site, '/page.html')
      assert.equal(await evaluateIn(fallback.tab, 'innerWidth + "x" + innerHeight'), '1280x800')
      await closeTab(fallback.tab)
    },
  )
})

test(
  "the user agent keeps Chrome's own string and adds the packmein token, in the page and on the wire",
  BROWSER_TEST,
  async () => {
    await withSite(
      () => ({ '/page.html': html('<body>x') }),
      async (client, site) => {
        const { tab } = await capture(client, site, '/page.html')
        const inPage = String(await evaluateIn(tab, 'navigator.userAgent'))
        assert.match(inPage, /HeadlessChrome\/\d+/)
        assert.match(
          inPage,
          / packmein\/0\.0\.0-test \(\+https:\/\/github\.com\/permpress\/packmein\)$/,
        )
        assert.deepEqual(site.userAgents('/page.html'), [inPage])
        await closeTab(tab)
      },
    )
  },
)

test(
  'with scripts off a timer never builds the page, a load listener never runs, and the wait still ends',
  BROWSER_TEST,
  async () => {
    await withSite(
      () => ({ '/page.html': html('<body>static<noscript>ns</noscript>', SCRIPTED) }),
      async (client, site) => {
        const off = await capture(client, site, '/page.html', {}, { javascript: false })
        assert.equal(off.result.stopReason, 'settled')
        assert.deepEqual(off.result.losses, [])
        // Wait longer than the timer's delay, so that a timer that could run would have run.
        await new Promise((resolve) => setTimeout(resolve, 600))
        assert.equal(
          await readDocument(off.tab.page.session, await mainFrameId(off.tab)),
          '|staticns',
          'no script ran',
        )
        await closeTab(off.tab)

        const on = await capture(client, site, '/page.html')
        await new Promise((resolve) => setTimeout(resolve, 600))
        assert.equal(
          await readDocument(on.tab.page.session, await mainFrameId(on.tab)),
          'load-ran|staticnstimer-text',
          'the control page does build itself',
        )
        await closeTab(on.tab)
      },
    )
  },
)

test('with scripts off a cross-origin frame runs no script either', BROWSER_TEST, async () => {
  await withSite(
    ([, b]) => ({
      '/page.html': html(`<body><iframe src="${b}/frame.html"></iframe>`),
      '/frame.html': html(
        '<body>frame text',
        "<script>document.title = 'frame-script-ran'</script>",
      ),
    }),
    async (client, site) => {
      const readFrame = async (settings: Omit<PageSettingsOptions, 'version'>) => {
        const { tab } = await capture(client, site, '/page.html', {}, settings)
        await tab.tree.settled()
        const frame = tab.tree.targets().find(({ kind }) => kind === 'frame')
        assert.ok(frame, 'the frame has a target of its own')
        const text = await readDocument(frame.session, frame.targetId)
        await closeTab(tab)
        return text
      }
      assert.equal(await readFrame({ javascript: false }), '|frame text')
      assert.equal(await readFrame({}), 'frame-script-ran|frame text')
    },
  )
})

test(
  'a context that was allowed to download writes no file once a capture navigates in it',
  BROWSER_TEST,
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'packmein-downloads-'))
    const controlDir = join(dir, 'control')
    const refusedDir = join(dir, 'refused')
    mkdirSync(controlDir)
    mkdirSync(refusedDir)
    const downloadingPage = html(
      '<body><iframe src="/file.zip"></iframe><a id="go" href="/file.zip" download>x</a><script>document.getElementById("go").click()</script>',
    )
    try {
      await withSite(
        () => ({
          '/page.html': downloadingPage,
          '/file.zip': {
            type: 'application/zip',
            headers: { 'content-disposition': 'attachment' },
            body: 'PK',
          },
        }),
        async (client, site) => {
          const allow = (tab: Tab, downloadPath: string) =>
            client.send('Browser.setDownloadBehavior', {
              behavior: 'allow',
              downloadPath,
              browserContextId: tab.context.browserContextId,
            })
          // The control: with downloads allowed, this page does write a file.
          const control = await openTab(client)
          await allow(control, controlDir)
          await control.page.session.send('Page.navigate', { url: `${site.origins[0]}/page.html` })
          await until('a file in the download folder', () => readdirSync(controlDir).length > 0)
          await closeTab(control)

          const tab = await openTab(client)
          await allow(tab, refusedDir)
          const asked = site.hits('/file.zip')
          await navigate(tab, `${site.origins[0]}/page.html`)
          // The iframe and the clicked link both ask for the file; give both time to be refused.
          await until('both requests for the file', () => site.hits('/file.zip') >= asked + 2)
          await new Promise((resolve) => setTimeout(resolve, 1_500))
          assert.deepEqual(readdirSync(refusedDir), [])
          await closeTab(tab)
        },
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

async function until(what: string, ready: () => boolean, ms = 15_000) {
  const deadline = Date.now() + ms
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`gave up waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}
