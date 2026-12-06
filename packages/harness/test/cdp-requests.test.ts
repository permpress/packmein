import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  type CdpClient,
  createContext,
  openPage,
  type RequestRecord,
  RequestTable,
  type RequestTableOptions,
  TargetTree,
} from '@packmein/cdp'
import { withCdpClient } from './cdp-helpers.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import { PIXEL, type Site, type SiteFile, startSite } from './request-site.ts'

const png = { type: 'image/png', body: PIXEL }
const html = (body: string, head = ''): SiteFile => ({
  body: `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">${head}${body}`,
})

/** A site, a Chrome that may reach only it, and a capture of `/page.html` with its table. */
async function withCapture(
  files: (origins: [string, string]) => Record<string, SiteFile>,
  use: (capture: {
    table: RequestTable
    site: Site
    client: CdpClient
    tree: TargetTree
  }) => Promise<void>,
  options: RequestTableOptions = {},
) {
  const site = await startSite(files)
  try {
    await withCdpClient(site.origins, async (client) => {
      const table = new RequestTable(client, options)
      const context = await createContext(client)
      const page = await openPage(client, context)
      await table.watch(page.session)
      const tree = await TargetTree.start(client, page, {
        onTarget: (target) => table.watch(target.session, target.gone),
      })
      await page.session.send('Page.navigate', { url: `${site.origins[0]}/page.html` })
      await use({ table, site, client, tree })
      table.stop()
      tree.stop()
    })
  } finally {
    await site.close()
  }
}

async function until(what: string, ready: () => boolean, ms = 20_000) {
  const deadline = Date.now() + ms
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`gave up waiting for ${what}`)
    await sleep(50)
  }
}

const one = (records: RequestRecord[], what: string): RequestRecord => {
  assert.equal(records.length, 1, `${what}: ${records.length} records`)
  return records[0] as RequestRecord
}

test(
  'every subresource of the three frames is listed, the cross-origin middle frame too',
  BROWSER_TEST,
  async (t) => {
    await withCapture(
      ([a, b]) => ({
        '/page.html': html(`<img src="/top.png"><iframe src="${b}/middle.html"></iframe>`),
        '/top.png': png,
        '/middle.html': html(`<img src="${b}/middle.png"><iframe src="${a}/inner.html"></iframe>`),
        '/middle.png': png,
        '/inner.html': html('<img src="/inner.png">'),
        '/inner.png': png,
      }),
      async ({ table, site, tree }) => {
        const [a, b] = site.origins
        await until('the inner image', () => table.byUrl(`${a}/inner.png`).length > 0)
        await table.whenQuiet(300)
        const kinds = tree.targets().map(({ kind }) => kind)
        t.diagnostic(`targets: ${kinds.join(',')}`)
        // Without a target of its own for the middle frame, the page's session would see its requests
        // and this test would not show that the table reads frame sessions.
        assert.ok(kinds.includes('frame'), `no frame target: ${kinds.join(',')}`)
        for (const [url, status, type] of [
          [`${a}/page.html`, 200, 'Document'],
          [`${a}/top.png`, 200, 'Image'],
          [`${b}/middle.html`, 200, 'Document'],
          [`${b}/middle.png`, 200, 'Image'],
          [`${a}/inner.html`, 200, 'Document'],
          [`${a}/inner.png`, 200, 'Image'],
        ] as const) {
          const record = one(table.byUrl(url), url)
          assert.equal(record.status, status, url)
          assert.equal(record.resourceType, type, url)
          assert.equal(record.state, 'finished', url)
          assert.equal(record.url, url)
        }
        const middleFrame = one(table.byUrl(`${b}/middle.html`), 'middle').frameId
        assert.equal(one(table.byUrl(`${b}/middle.png`), 'middle image').frameId, middleFrame)
        assert.equal(table.forFrame(middleFrame as string).length, 2)
        assert.equal(table.all().length, 6)
        assert.equal(table.truncated, false)
      },
    )
  },
)

test('a redirect of two hops is one record with the whole chain', BROWSER_TEST, async () => {
  await withCapture(
    ([a]) => ({
      '/page.html': html('<img src="/one">'),
      '/one': { status: 302, headers: { location: '/two' } },
      '/two': { status: 301, headers: { location: `${a}/final.png` } },
      '/final.png': png,
    }),
    async ({ table, site }) => {
      const [a] = site.origins
      await until('the image', () => table.byUrl(`${a}/final.png`).length > 0)
      await table.whenQuiet(300)
      const record = one(table.byUrl(`${a}/final.png`), 'redirected image')
      assert.deepEqual(record.chain, [`${a}/one`, `${a}/two`, `${a}/final.png`])
      assert.equal(record.status, 200)
      assert.equal(record.state, 'finished')
      assert.equal(one(table.byUrl(`${a}/one`), 'by first address'), record)
    },
  )
})

test(
  'a second fetch of one cached file is marked as served from the cache',
  BROWSER_TEST,
  async () => {
    await withCapture(
      () => ({
        '/page.html': html(
          '<script>fetch("/cached.png").then((first) => first.arrayBuffer()).then(() => fetch("/cached.png")).then((second) => second.arrayBuffer())</script>',
        ),
        '/cached.png': { ...png, headers: { 'cache-control': 'max-age=3600' } },
      }),
      async ({ table, site }) => {
        const [a] = site.origins
        await until('both fetches', () => table.byUrl(`${a}/cached.png`).length === 2)
        await table.whenQuiet(300)
        const [first, second] = table.byUrl(`${a}/cached.png`)
        assert.equal(first?.fromCache, false)
        assert.equal(second?.fromCache, true)
        assert.equal(second?.state, 'finished')
        assert.equal(site.hits('/cached.png'), 1)
      },
    )
  },
)

test(
  'a data, a blob and a failed address are recorded, a 404 is finished',
  BROWSER_TEST,
  async () => {
    await withCapture(
      ([, b]) => ({
        '/page.html': html(
          `<img src="data:image/png;base64,${PIXEL.toString('base64')}">
         <img src="/missing.png"><img src="${b}/blocked.png">
         <script>fetch(URL.createObjectURL(new Blob(["x"]))).then(() => { document.title = "done" })</script>`,
          `<meta http-equiv="content-security-policy" content="img-src 'self' data:">`,
        ),
      }),
      async ({ table, site }) => {
        const [a, b] = site.origins
        await until('the blob', () => table.all().some(({ url }) => url.startsWith('blob:')))
        await table.whenQuiet(300)
        const urls = table.all().map(({ url }) => url.slice(0, 5))
        assert.ok(urls.includes('data:'), urls.join())
        assert.equal(one(table.byUrl(`${a}/missing.png`), 'missing').status, 404)
        assert.equal(one(table.byUrl(`${a}/missing.png`), 'missing').state, 'finished')
        const blob = table.all().find(({ url }) => url.startsWith('blob:'))
        assert.equal(blob?.state, 'finished')
        const blocked = one(table.byUrl(`${b}/blocked.png`), 'blocked')
        assert.equal(blocked.state, 'failed')
        assert.equal(blocked.failure?.blockedReason, 'csp')
        assert.equal(site.hits('/blocked.png'), 0)
      },
    )
  },
)

test("a dedicated worker's own requests are in the table", BROWSER_TEST, async () => {
  await withCapture(
    () => ({
      '/page.html': html('<script>new Worker("/worker.js")</script>'),
      '/worker.js': {
        type: 'text/javascript',
        body: 'fetch("/from-worker.json").then((answer) => answer.text()).then(() => setInterval(() => {}, 1000))',
      },
      '/from-worker.json': { type: 'application/json', body: '{}' },
    }),
    async ({ table, site, tree }) => {
      const [a] = site.origins
      await until('the worker request', () => table.byUrl(`${a}/from-worker.json`).length > 0)
      await table.whenQuiet(300)
      const record = one(table.byUrl(`${a}/from-worker.json`), 'worker fetch')
      const worker = tree.targets().find(({ kind }) => kind === 'worker')
      assert.equal(record.sessionId, worker?.sessionId)
      assert.equal(record.state, 'finished')
      // Which session reports the script depends on Chrome's worker loading; it is one record.
      const script = one(table.byUrl(`${a}/worker.js`), 'worker script')
      assert.equal(script.state, 'finished')
      assert.equal(script.status, 200)
    },
  )
})

test(
  'a WebSocket that never opens and a hung request do not hold up quiet',
  BROWSER_TEST,
  async () => {
    await withCapture(
      ([a]) => ({
        '/page.html': html(
          `<script>new WebSocket("${a.replace('http', 'ws')}/socket"); fetch("/hang")</script>`,
        ),
        '/hang': { hang: true },
      }),
      async ({ table, site }) => {
        const [a] = site.origins
        await until(
          'both',
          () =>
            table.byUrl(`${a}/hang`).length > 0 && table.all().some(({ longLived }) => longLived),
        )
        await table.whenQuiet(300)
        const socket = one(table.byUrl(`${a.replace('http', 'ws')}/socket`), 'socket')
        assert.equal(socket.longLived, true)
        assert.equal(socket.state, 'pending')
        const hung = one(table.byUrl(`${a}/hang`), 'hung')
        assert.equal(hung.state, 'pending')
        assert.deepEqual(table.stuck(), [hung])
      },
      { stuckMs: 1500 },
    )
  },
)

test('whenQuiet does not resolve while a request is pending', BROWSER_TEST, async () => {
  await withCapture(
    () => ({
      '/page.html': html('<script>fetch("/hang")</script>'),
      '/hang': { hang: true },
    }),
    async ({ table, site }) => {
      const [a] = site.origins
      await until('the hung request', () => table.byUrl(`${a}/hang`).length > 0)
      const stop = new AbortController()
      const outcome = await Promise.race([
        table.whenQuiet(100, stop.signal).then(() => 'quiet'),
        sleep(1500, 'waiting'),
      ])
      stop.abort()
      assert.equal(outcome, 'waiting')
    },
  )
})

test('two captures in one Chrome keep two tables', BROWSER_TEST, async () => {
  const site = await startSite(() => ({
    '/one.html': html('<img src="/one.png">'),
    '/one.png': png,
    '/two.html': html('<img src="/two.png">'),
    '/two.png': png,
  }))
  try {
    await withCdpClient(site.origins, async (client) => {
      const [a] = site.origins
      const tables: RequestTable[] = []
      for (const name of ['one', 'two']) {
        const table = new RequestTable(client)
        const page = await openPage(client, await createContext(client))
        await table.watch(page.session)
        await page.session.send('Page.navigate', { url: `${a}/${name}.html` })
        tables.push(table)
      }
      const [first, second] = tables as [RequestTable, RequestTable]
      await until(
        'both images',
        () => first.byUrl(`${a}/one.png`).length + second.byUrl(`${a}/two.png`).length === 2,
      )
      await first.whenQuiet(300)
      await second.whenQuiet(300)
      assert.deepEqual(
        first.all().map(({ url }) => url.slice(a.length)),
        ['/one.html', '/one.png'],
      )
      assert.deepEqual(
        second.all().map(({ url }) => url.slice(a.length)),
        ['/two.html', '/two.png'],
      )
    })
  } finally {
    await site.close()
  }
})
