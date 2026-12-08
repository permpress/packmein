// The content and network reads that follow the load-time read, in real Chrome. A fetcher made after
// the first load sees only the later requests, which Chrome answers from its cache or by revalidation,
// so the load-time read misses them and the fallbacks have to serve them.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { test } from 'node:test'
import {
  ancestorsInOrigin,
  type ByteFetcher,
  type ByteFetcherOptions,
  type CaptureItem,
  type CdpClient,
  createByteFetcher,
  fromNetwork,
  navigate,
  rescue,
} from '@packmein/cdp'
import { closeTab, openTab, type Tab, withCdpClient } from './cdp-helpers.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import { PIXEL, pngOfSize, type Site, type SiteFile, startSite } from './request-site.ts'
import { withinLimit } from './step-limit.ts'

const MEBIBYTE = 1024 * 1024
const STEP_LIMIT_MS = 100_000
const BIG_TEST = { ...BROWSER_TEST, timeout: 240_000 }
const limited = <T>(step: string, work: Promise<T>) => withinLimit(step, STEP_LIMIT_MS, work)

const html = (body: string, head = ''): SiteFile => ({
  body: `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">${head}${body}`,
})
const png = (extra: Partial<SiteFile> = {}): SiteFile => ({
  type: 'image/png',
  body: PIXEL,
  ...extra,
})
/** Kept by the browser's cache, so that a second page gets it without a data event. */
const CACHED = { 'cache-control': 'max-age=3600' }

interface Run {
  site: Site
  tab: Tab
  client: CdpClient
  /** A fetcher made now: it sees the requests that end from here on. */
  fetcher(options?: Partial<ByteFetcherOptions>): ByteFetcher
}

/** A site, a sealed Chrome and a tab, and the fetchers that the test makes, all stopped afterwards. */
async function withRun(
  files: (origins: [string, string]) => Record<string, SiteFile>,
  use: (run: Run) => Promise<void>,
  settings: Parameters<typeof openTab>[1] = {},
) {
  const site = await startSite(files)
  try {
    await withCdpClient(
      site.origins,
      async (client) => {
        const tab = await limited('opening the tab', openTab(client, settings))
        const made: ByteFetcher[] = []
        const fetcher = (options: Partial<ByteFetcherOptions> = {}) => {
          const one = createByteFetcher({ client, table: tab.table, tab, ...options })
          made.push(one)
          return one
        }
        try {
          await limited('the test', use({ site, tab, client, fetcher }))
        } finally {
          await Promise.all(made.map((one) => one.stop()))
          await closeTab(tab)
        }
      },
      { timeLimitMs: 220_000 },
    )
  } finally {
    await site.close()
  }
}

async function handedOver(fetcher: ByteFetcher, url: string) {
  const items: CaptureItem[] = []
  for await (const item of fetcher.fetchResource({ url, frame: 0, kind: 'image' })) items.push(item)
  const [header, ...rest] = items
  assert.equal(header?.kind, 'resource')
  const chunks = rest.flatMap((item) => (item.kind === 'chunk' ? [item] : []))
  return {
    header: header as Extract<CaptureItem, { kind: 'resource' }>,
    bytes: Buffer.concat(chunks.map(({ data }) => data)),
  }
}

/** With no budget for reads at load, every load is a miss and the fallbacks serve the page's resources. */
const NONE_AT_LOAD = { eagerBudgetBytes: 0 }

const page = (...bodies: string[]) => html(bodies.join(''))

test('a revalidated 304 image is served by the network read', BROWSER_TEST, async () => {
  await withRun(
    () => ({
      '/page.html': page('<img src="/e.png">'),
      '/second.html': page('<img src="/e.png">'),
      '/e.png': png({ headers: { etag: '"v1"', 'cache-control': 'no-cache' } }),
    }),
    async ({ site, tab, fetcher }) => {
      const [a] = site.origins
      await limited('first page', navigate(tab, `${a}/page.html`))
      const late = fetcher(NONE_AT_LOAD)
      await limited('second page', navigate(tab, `${a}/second.html`))
      assert.deepEqual(
        tab.table.byUrl(`${a}/e.png`).map(({ status }) => status),
        [200, 304],
      )
      const { header, bytes } = await handedOver(late, `${a}/e.png`)
      assert.deepEqual([header.status, header.via], ['loaded', 'network'])
      assert.deepEqual(bytes, PIXEL)
    },
  )
})

test(
  'an image from the cache is served, and the hot path stays the load read',
  BROWSER_TEST,
  async () => {
    await withRun(
      () => ({
        '/page.html': page('<img src="/c.png">'),
        '/c.png': png({ headers: CACHED }),
      }),
      async ({ site, tab, fetcher }) => {
        const [a] = site.origins
        const early = fetcher()
        await limited('page', navigate(tab, `${a}/page.html`))
        const hot = await handedOver(early, `${a}/c.png`)
        assert.equal(hot.header.via, 'load')
        const late = fetcher(NONE_AT_LOAD)
        const rescued = await handedOver(late, `${a}/c.png`)
        assert.equal(rescued.header.via, 'content')
        assert.deepEqual(rescued.bytes, PIXEL)
      },
    )
  },
)

test(
  'a Latin-1 stylesheet keeps its raw bytes through the network read',
  BROWSER_TEST,
  async () => {
    const latin1 = Buffer.from('a { content: "é" } /* café */\n', 'latin1')
    await withRun(
      () => ({
        '/page.html': page('<link rel="stylesheet" href="/l.css">'),
        '/second.html': page('<link rel="stylesheet" href="/l.css">'),
        '/l.css': { type: 'text/css', body: latin1, headers: CACHED },
      }),
      async ({ site, tab, fetcher }) => {
        const [a] = site.origins
        await limited('first page', navigate(tab, `${a}/page.html`))
        const late = fetcher(NONE_AT_LOAD)
        await limited('second page', navigate(tab, `${a}/second.html`))
        const { header, bytes } = await handedOver(late, `${a}/l.css`)
        // The content read gave decoded text, which is kept aside; the network read gave the file.
        assert.equal(header.via, 'network')
        assert.deepEqual(bytes, latin1)
      },
    )
  },
)

test(
  'an image negotiated on Accept comes back different from a network read, and says so',
  BROWSER_TEST,
  async () => {
    const shown = Buffer.from(PIXEL)
    const other = Buffer.concat([PIXEL, Buffer.from('no-accept')])
    await withRun(
      () => ({
        '/page.html': page('<img src="/v.png">'),
        '/v.png': {
          type: 'image/png',
          body: shown,
          // The page's image request carries `Accept: image/...`; a network read sends none.
          vary: ({ accept }) => (accept?.includes('image/') ? undefined : { body: other }),
          headers: { vary: 'Accept' },
        },
      }),
      async ({ site, tab, fetcher }) => {
        const [a] = site.origins
        const early = fetcher()
        await limited('page', navigate(tab, `${a}/page.html`))
        assert.deepEqual((await handedOver(early, `${a}/v.png`)).bytes, shown)
        const frameId = tab.table.byUrl(`${a}/v.png`)[0]?.frameId
        const read = await limited(
          'network read',
          fromNetwork({ session: tab.page.session, frameId }, `${a}/v.png`, {
            resourceBytes: MEBIBYTE,
            messageChars: 32 * MEBIBYTE,
          }),
        )
        assert.equal(read.kind, 'bytes')
        assert.deepEqual(Buffer.from((read as { bytes: Uint8Array }).bytes), other)
      },
    )
  },
)

test('a network read of a missing file is a miss', BROWSER_TEST, async () => {
  await withRun(
    () => ({ '/page.html': page('<img src="/e.png">'), '/e.png': png() }),
    async ({ site, tab }) => {
      const [a] = site.origins
      await limited('page', navigate(tab, `${a}/page.html`))
      const frameId = tab.table.byUrl(`${a}/e.png`)[0]?.frameId
      const read = await limited(
        'network read',
        fromNetwork({ session: tab.page.session, frameId }, `${a}/nothing.png`, {
          resourceBytes: MEBIBYTE,
          messageChars: 32 * MEBIBYTE,
        }),
      )
      assert.equal(read.kind, 'miss')
    },
  )
})

test('a blob image made by script is read by an isolated-world fetch', BROWSER_TEST, async () => {
  await withRun(
    () => ({
      '/page.html': page(
        `<img id="i"><script>
          fetch('/e.png').then((r) => r.blob()).then((b) => {
            document.getElementById('i').src = URL.createObjectURL(new Blob([b], { type: 'image/png' }));
          })
        </script>`,
      ),
      '/e.png': png(),
    }),
    async ({ site, tab, fetcher }) => {
      const [a] = site.origins
      const late = fetcher()
      await limited('page', navigate(tab, `${a}/page.html`))
      const shown = await limited(
        'the blob address',
        tab.page.session.send<{ result: { value: string } }>('Runtime.evaluate', {
          expression: 'document.getElementById("i").src',
          returnByValue: true,
        }),
      )
      const { header, bytes } = await handedOver(late, shown.result.value)
      assert.deepEqual(
        [header.status, header.via, header.mediaType],
        ['loaded', 'isolated-fetch', 'image/png'],
      )
      assert.deepEqual(bytes, PIXEL)
    },
  )
})

test(
  'a frame with a strict policy is read from its same-origin ancestor',
  BROWSER_TEST,
  async () => {
    await withRun(
      () => ({
        '/page.html': page('<iframe src="/frame.html"></iframe>'),
        '/frame.html': {
          ...html('<img src="/e.png">'),
          headers: { 'content-security-policy': "default-src 'none'; img-src 'self'" },
        },
        '/e.png': png({ headers: CACHED }),
      }),
      async ({ site, tab, client }) => {
        const [a] = site.origins
        await limited('page', navigate(tab, `${a}/page.html`))
        const request = tab.table.byUrl(`${a}/e.png`)[0]
        const owner = {
          session: client.session(request?.lastSessionId ?? ''),
          frameId: request?.frameId,
        }
        const limits = { resourceBytes: MEBIBYTE, messageChars: 32 * MEBIBYTE }
        assert.equal((await fromNetwork(owner, `${a}/e.png`, limits)).kind, 'refused')
        // `text-recoded` skips the content read, so that the network read is what runs.
        const rescued = await limited(
          'rescue',
          rescue({
            url: `${a}/e.png`,
            reason: 'text-recoded',
            owner,
            top: undefined,
            ancestors: () => ancestorsInOrigin(tab, client, request?.frameId ?? ''),
            limits,
          }),
        )
        assert.equal(rescued.kind, 'bytes')
        assert.equal((rescued as { via: string }).via, 'network')
        assert.deepEqual(Buffer.from((rescued as { bytes: Uint8Array }).bytes), PIXEL)
      },
    )
  },
)

test(
  'a resource that the resource tree does not list is read through the network, not the content read',
  BROWSER_TEST,
  async () => {
    await withRun(
      () => ({
        // The script's `fetch` makes a resource that the frame's resource tree does not list, so Chrome
        // reports no `contentSize` for it. A listed cache answer reports its size. A
        // revalidated 304 reports 0, which counts as unknown, so it is read through the network too.
        '/page.html': page('<script>fetch("/f.png")</script>'),
        '/f.png': png({ headers: CACHED }),
      }),
      async ({ site, tab, client }) => {
        const [a] = site.origins
        await limited('page', navigate(tab, `${a}/page.html`))
        const request = tab.table.byUrl(`${a}/f.png`)[0]
        const { session } = tab.page
        const tree = await session.send<{ frameTree: { resources?: Array<{ url: string }> } }>(
          'Page.getResourceTree',
        )
        assert.equal(
          tree.frameTree.resources?.some(({ url }) => url === `${a}/f.png`),
          false,
        )
        const methods: string[] = []
        const watching = {
          ...session,
          async send(method: string, params?: object, options?: object) {
            methods.push(method)
            return session.send(method, params, options)
          },
        } as typeof session
        const rescued = await limited(
          'rescue',
          rescue({
            url: `${a}/f.png`,
            reason: 'size-unknown',
            owner: { session: watching, frameId: request?.frameId },
            top: undefined,
            ancestors: () => ancestorsInOrigin(tab, client, request?.frameId ?? ''),
            limits: { resourceBytes: MEBIBYTE, messageChars: 32 * MEBIBYTE },
          }),
        )
        assert.equal(rescued.kind === 'bytes' && rescued.via, 'network')
        assert.deepEqual(Buffer.from((rescued as { bytes: Uint8Array }).bytes), PIXEL)
        assert.equal(methods.includes('Page.getResourceContent'), false)
      },
    )
  },
)

test('a body over the load limit is read by the network read in pieces', BIG_TEST, async () => {
  const big = pngOfSize(70 * MEBIBYTE)
  await withRun(
    () => ({ '/page.html': page('<img src="/big.png">'), '/big.png': png({ body: big }) }),
    async ({ site, tab, fetcher }) => {
      const [a] = site.origins
      const early = fetcher({ resourceBytes: 100 * MEBIBYTE })
      await limited('page', navigate(tab, `${a}/page.html`))
      const { header, bytes } = await handedOver(early, `${a}/big.png`)
      assert.deepEqual([header.status, header.via], ['loaded', 'network'])
      assert.ok(bytes.equals(big))
      // The test process holds the site's copy and the reply too, so this is an upper bound on the host.
      console.log(
        `peak resident set of the test process: ${Math.round(process.resourceUsage().maxRSS / 1024)} MiB`,
      )
    },
  )
})

test('a stream is closed after a network read', BROWSER_TEST, async () => {
  await withRun(
    () => ({ '/page.html': page('<img src="/e.png">'), '/e.png': png() }),
    async ({ site, tab }) => {
      const [a] = site.origins
      await limited('page', navigate(tab, `${a}/page.html`))
      const frameId = tab.table.byUrl(`${a}/e.png`)[0]?.frameId
      const { session } = tab.page
      const handles: string[] = []
      const watching = {
        ...session,
        async send(method: string, params?: object, options?: object) {
          const reply = await session.send(method, params, options)
          const stream = (reply as { resource?: { stream?: string } })?.resource?.stream
          if (method === 'Network.loadNetworkResource' && stream) handles.push(stream)
          return reply
        },
      } as typeof session
      const limits = { resourceBytes: MEBIBYTE, messageChars: 32 * MEBIBYTE }
      assert.equal(
        (await fromNetwork({ session: watching, frameId }, `${a}/e.png`, limits)).kind,
        'bytes',
      )
      assert.equal(handles.length, 1)
      // A closed handle is unknown to Chrome.
      await assert.rejects(session.send('IO.read', { handle: handles[0] }), /handle/i)
    },
  )
})

test(
  'a blob address is still read by the isolated-world fetch when scripts are off',
  BROWSER_TEST,
  async () => {
    await withRun(
      () => ({ '/page.html': page('<img id="i" src="/e.png">'), '/e.png': png() }),
      async ({ site, tab, fetcher }) => {
        const [a] = site.origins
        await limited('page', navigate(tab, `${a}/page.html`))
        // A blob made while scripts were on, read after they are off.
        const made = await tab.page.session.send<{ result: { value: string } }>(
          'Runtime.evaluate',
          {
            expression: 'URL.createObjectURL(new Blob(["abc"], { type: "image/png" }))',
            returnByValue: true,
          },
        )
        await tab.page.session.send('Emulation.setScriptExecutionDisabled', { value: true })
        const { header, bytes } = await handedOver(fetcher(), made.result.value)
        assert.deepEqual([header.status, header.via], ['loaded', 'isolated-fetch'])
        assert.equal(Buffer.from(bytes).toString(), 'abc')
      },
    )
  },
)
