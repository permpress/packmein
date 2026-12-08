// The load-time byte read in real Chrome: each response is read when its request ends and compared
// with the bytes that the local site sent. The cases are those of the byte-retrieval research that this method must
// serve, and those that it must name as misses.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { crc32 } from 'node:zlib'
import {
  type ByteFetcher,
  type ByteFetcherOptions,
  type CaptureItem,
  type CdpClient,
  createByteFetcher,
  navigate,
} from '@packmein/cdp'
import { FIXTURES_ROOT } from '../src/manifest.ts'
import { closeTab, openTab, type Tab, withCdpClient } from './cdp-helpers.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import { PIXEL, type Site, type SiteFile, startSite } from './request-site.ts'
import { withinLimit } from './step-limit.ts'

const MEBIBYTE = 1024 * 1024
const STEP_LIMIT_MS = 100_000
const BIG_TEST = { ...BROWSER_TEST, timeout: 240_000 }

const html = (body: string, head = ''): SiteFile => ({
  body: `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">${head}${body}`,
})
const png = (body: Buffer = PIXEL): SiteFile => ({ type: 'image/png', body })

interface Capture {
  site: Site
  client: CdpClient
  tab: Tab
  fetcher: ByteFetcher
}

const limited = <T>(step: string, work: Promise<T>) => withinLimit(step, STEP_LIMIT_MS, work)

/**
 * A site, a Chrome that may reach only it, a tab with the fetcher created before the page loads, and
 * a capture of `/page.html` that has settled.
 */
async function withCapture(
  files: (origins: [string, string]) => Record<string, SiteFile>,
  use: (capture: Capture) => Promise<void>,
  options: Partial<ByteFetcherOptions> = {},
  page = '/page.html',
) {
  const site = await startSite(files)
  try {
    await withCdpClient(
      site.origins,
      async (client) => {
        const tab = await limited('opening the tab', openTab(client))
        const fetcher = createByteFetcher({ client, table: tab.table, ...options })
        try {
          await limited('navigating', navigate(tab, `${site.origins[0]}${page}`))
          await limited('the test', use({ site, client, tab, fetcher }))
        } finally {
          await fetcher.stop()
          await closeTab(tab)
        }
      },
      { timeLimitMs: 200_000 },
    )
  } finally {
    await site.close()
  }
}

async function collectRecords(items: AsyncIterable<CaptureItem>): Promise<CaptureItem[]> {
  const all: CaptureItem[] = []
  for await (const item of items) all.push(item)
  return all
}

/** What the hook hands over for `url`: the header and the bytes of its chunks joined. */
async function handedOver(fetcher: ByteFetcher, url: string) {
  const items = await collectRecords(fetcher.fetchResource({ url, frame: 0, kind: 'image' }))
  const [header, ...rest] = items
  assert.equal(header?.kind, 'resource', `${url}: the first item is the resource record`)
  const chunks = rest.flatMap((item) => (item.kind === 'chunk' ? [item] : []))
  assert.equal(chunks.filter(({ last }) => last).length, 1, `${url}: one last chunk`)
  assert.equal(chunks.at(-1)?.last, true)
  assert.deepEqual(
    chunks.map(({ index }) => index),
    chunks.map((_, index) => index),
  )
  return {
    header: header as Extract<CaptureItem, { kind: 'resource' }>,
    bytes: Buffer.concat(chunks.map(({ data }) => data)),
  }
}

/** The resource as a record without bytes, for the cases that are not served. */
async function recordOf(fetcher: ByteFetcher, url: string) {
  const items = await collectRecords(fetcher.fetchResource({ url, frame: 0, kind: 'image' }))
  assert.equal(items.length, 1, `${url}: a record and no chunk`)
  return items[0] as Extract<CaptureItem, { kind: 'resource' }>
}

/** A valid PNG with `extra` bytes of a private chunk before its end, so that Chrome reads the whole body. */
function pngOfSize(extra: number): Buffer {
  const body = Buffer.concat([Buffer.from('prVt'), randomBytes(extra)])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(extra)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(body) >>> 0)
  const end = PIXEL.subarray(PIXEL.length - 12)
  return Buffer.concat([PIXEL.subarray(0, PIXEL.length - 12), length, body, checksum, end])
}

const svgWithScript = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><script>alert(1)</script><rect width="4" height="4"/></svg>',
)
const sprite = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><symbol id="a" viewBox="0 0 4 4"><rect width="4" height="4"/></symbol></svg>',
)

test(
  'a 24 MiB image is handed over byte for byte, and the host memory it took is recorded',
  BIG_TEST,
  async (t) => {
    const big = pngOfSize(24 * MEBIBYTE)
    // The high-water mark of this process, which holds the test site and its 24 MiB body too, and
    // none of Chrome. The file runs this test first, so that earlier tests have not raised it.
    const highWaterMiB = () => Math.round(process.resourceUsage().maxRSS / 1024)
    const before = highWaterMiB()
    await withCapture(
      () => ({ '/page.html': html('<img src="/big.png">'), '/big.png': png(big) }),
      async ({ site, fetcher }) => {
        const [a] = site.origins
        const { bytes } = await handedOver(fetcher, `${a}/big.png`)
        assert.ok(bytes.equals(big))
      },
    )
    t.diagnostic(`host high-water mark ${before} MiB before and ${highWaterMiB()} MiB after`)
  },
)

test(
  'stylesheets, images, a web font, a CSS image and a sprite arrive as the server sent them',
  BROWSER_TEST,
  async () => {
    const font = await readFile(join(FIXTURES_ROOT, 'font', 'boxes.ttf'))
    const sheet =
      'p { background: url(/bg.png); font-family: f; }\n@font-face { font-family: f; src: url(/f.ttf); }\n'
    const crossOrigin = Buffer.concat([PIXEL, Buffer.from('cross-origin')])
    await withCapture(
      ([, b]) => ({
        '/page.html': html(
          `<p>text</p><img src="/same.png"><img src="${b}/other.png"><svg width="4" height="4"><use href="/sprite.svg#a"/></svg>`,
          '<link rel="stylesheet" href="/s.css">',
        ),
        '/s.css': { type: 'text/css', body: sheet },
        '/same.png': png(),
        '/other.png': png(crossOrigin),
        '/bg.png': png(Buffer.concat([PIXEL, Buffer.from('background')])),
        '/f.ttf': { type: 'font/ttf', body: font },
        '/sprite.svg': { type: 'image/svg+xml', body: sprite },
      }),
      async ({ site, fetcher }) => {
        const [a, b] = site.origins
        const expected: Array<[string, Buffer]> = [
          [`${a}/s.css`, Buffer.from(sheet)],
          [`${a}/same.png`, PIXEL],
          [`${b}/other.png`, crossOrigin],
          [`${a}/bg.png`, Buffer.concat([PIXEL, Buffer.from('background')])],
          [`${a}/f.ttf`, font],
          [`${a}/sprite.svg`, sprite],
        ]
        for (const [url, sent] of expected) {
          const { header, bytes } = await handedOver(fetcher, url)
          assert.equal(header.status, 'loaded', url)
          assert.equal(header.via, 'load', url)
          assert.equal(header.bytes, sent.length, url)
          assert.deepEqual(bytes, sent, url)
        }
      },
    )
  },
)

test('an image used twice is one request and one resource', BROWSER_TEST, async () => {
  await withCapture(
    () => ({
      '/page.html': html('<img src="/x.png"><img src="/x.png">'),
      '/x.png': png(),
    }),
    async ({ site, fetcher, tab }) => {
      const [a] = site.origins
      const first = await handedOver(fetcher, `${a}/x.png`)
      const second = await handedOver(fetcher, `${a}/x.png`)
      assert.deepEqual(first.bytes, PIXEL)
      assert.deepEqual(second.bytes, PIXEL)
      assert.equal(site.hits('/x.png'), 1)
      assert.equal(tab.table.byUrl(`${a}/x.png`).length, 1)
    },
  )
})

test(
  'a redirected image is found by its first address and by its final one',
  BROWSER_TEST,
  async () => {
    await withCapture(
      ([a]) => ({
        '/page.html': html('<img src="/first">'),
        '/first': { status: 302, headers: { location: `${a}/final.png` } },
        '/final.png': png(),
      }),
      async ({ site, fetcher }) => {
        const [a] = site.origins
        for (const url of [`${a}/first`, `${a}/final.png`]) {
          assert.deepEqual((await handedOver(fetcher, url)).bytes, PIXEL, url)
        }
      },
    )
  },
)

test(
  "an image that only a cross-origin frame loaded is found by the top frame's call",
  BROWSER_TEST,
  async () => {
    const framed = Buffer.concat([PIXEL, Buffer.from('in a frame')])
    await withCapture(
      ([, b]) => ({
        '/page.html': html(`<iframe src="${b}/inner.html"></iframe>`),
        '/inner.html': html('<img src="/inner.png">'),
        '/inner.png': png(framed),
      }),
      async ({ site, fetcher, tab }) => {
        const [, b] = site.origins
        assert.ok(
          tab.tree.targets().some(({ kind }) => kind === 'frame'),
          'the frame has a session of its own',
        )
        assert.deepEqual((await handedOver(fetcher, `${b}/inner.png`)).bytes, framed)
      },
    )
  },
)

test(
  'a revalidated 304 image is a miss, empty-304, while the first load of it still serves',
  BROWSER_TEST,
  async () => {
    await withCapture(
      () => ({
        '/page.html': html('<img src="/e.png">'),
        '/second.html': html('<img src="/e.png">'),
        '/e.png': { ...png(), headers: { etag: '"v1"', 'cache-control': 'no-cache' } },
      }),
      async ({ site, fetcher, tab }) => {
        const [a] = site.origins
        // The second document asks the server whether its copy is still good, and the answer is a 304.
        await limited('second page', navigate(tab, `${a}/second.html`))
        const [first, second] = tab.table.byUrl(`${a}/e.png`)
        assert.deepEqual([first?.status, second?.status], [200, 304])
        assert.ok(second)
        assert.deepEqual(await fetcher.outcomeOfRecord(second), {
          kind: 'miss',
          reason: 'empty-304',
        })
        assert.deepEqual((await handedOver(fetcher, `${a}/e.png`)).bytes, PIXEL)
      },
    )
  },
)

test('an audio answer of 206 is a miss, partial-206', BROWSER_TEST, async () => {
  await withCapture(
    () => ({
      '/page.html': html('<audio src="/a.wav" preload="auto"></audio>'),
      '/a.wav': {
        status: 206,
        type: 'audio/wav',
        headers: { 'content-range': 'bytes 0-9/1000' },
        body: Buffer.alloc(10, 1),
      },
    }),
    async ({ site, fetcher, tab }) => {
      const [a] = site.origins
      // Chrome may follow with more range requests; the first answer is the one to look at.
      const [first] = tab.table.byUrl(`${a}/a.wav`)
      assert.equal(first?.status, 206)
      assert.ok(first)
      assert.deepEqual(await fetcher.outcomeOfRecord(first), {
        kind: 'miss',
        reason: 'partial-206',
      })
    },
  )
})

test(
  'a stylesheet that is not UTF-8 comes back as the bytes that were sent or as a named miss',
  BROWSER_TEST,
  async (t) => {
    const latin1 = Buffer.from('p::before { content: "caf\u00e9"; }', 'latin1')
    const utf16 = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('p { color: red }', 'utf16le'),
    ])
    await withCapture(
      () => ({
        '/page.html': html(
          '<p>x</p>',
          '<link rel="stylesheet" href="/latin.css"><link rel="stylesheet" href="/bare.css"><link rel="stylesheet" href="/wide.css">',
        ),
        '/latin.css': { type: 'text/css; charset=iso-8859-1', body: latin1 },
        '/bare.css': { type: 'text/css', body: latin1 },
        '/wide.css': { type: 'text/css; charset=utf-16', body: utf16 },
      }),
      async ({ site, fetcher }) => {
        const [a] = site.origins
        for (const [path, sent] of [
          ['/latin.css', latin1],
          ['/bare.css', latin1],
          ['/wide.css', utf16],
        ] as const) {
          const outcome = await fetcher.outcomeOf(`${a}${path}`)
          // Chrome 158 gives such a file as base64 of the bytes; whenever it gives characters instead,
          // the size check must refuse them.
          if (outcome.kind === 'loaded') {
            assert.deepEqual((await handedOver(fetcher, `${a}${path}`)).bytes, sent, path)
          } else {
            assert.deepEqual(outcome, { kind: 'miss', reason: 'text-recoded' }, path)
          }
          t.diagnostic(`${path}: ${outcome.kind}`)
        }
      },
    )
  },
)

test(
  'an image over resourceBytes is oversized; a larger limit hands it on',
  BROWSER_TEST,
  async () => {
    const big = pngOfSize(26 * MEBIBYTE)
    const files = () => ({
      '/page.html': html('<img src="/big.png">'),
      '/big.png': png(big),
    })
    await withCapture(files, async ({ site, fetcher }) => {
      const [a] = site.origins
      const record = await recordOf(fetcher, `${a}/big.png`)
      assert.equal(record.status, 'oversized')
    })
    // Raised so that 26 MiB is within it.
    await withCapture(
      files,
      async ({ site, fetcher }) => {
        const [a] = site.origins
        assert.equal((await handedOver(fetcher, `${a}/big.png`)).bytes.length, big.length)
      },
      { resourceBytes: 40 * MEBIBYTE },
    )
  },
)

test('a data address is not a network resource', BROWSER_TEST, async () => {
  await withCapture(
    () => ({
      '/page.html': html(`<img src="data:image/png;base64,${PIXEL.toString('base64')}">`),
    }),
    async ({ fetcher }) => {
      const url = `data:image/png;base64,${PIXEL.toString('base64')}`
      assert.deepEqual(await fetcher.outcomeOf(url), { kind: 'miss', reason: 'not-network' })
      assert.equal((await recordOf(fetcher, url)).status, 'failed')
    },
  )
})

test('a missing file is failed and a policy block is blocked', BROWSER_TEST, async () => {
  await withCapture(
    ([, b]) => ({
      '/page.html': html(
        `<img src="/nothing.png"><img src="${b}/blocked.png">`,
        `<meta http-equiv="content-security-policy" content="img-src 'self' data:">`,
      ),
      '/blocked.png': png(),
      '/nothing.png': { status: 404, type: 'text/plain', body: 'no' },
    }),
    async ({ site, fetcher }) => {
      const [a, b] = site.origins
      assert.equal((await recordOf(fetcher, `${a}/nothing.png`)).status, 'failed')
      assert.equal((await recordOf(fetcher, `${b}/blocked.png`)).status, 'blocked')
    },
  )
})

test('a hostile SVG is handed on with its declared type and unaltered', BROWSER_TEST, async () => {
  await withCapture(
    () => ({
      '/page.html': html('<img src="/evil.svg">'),
      '/evil.svg': { type: 'image/svg+xml', body: svgWithScript },
    }),
    async ({ site, fetcher }) => {
      const [a] = site.origins
      const { header, bytes } = await handedOver(fetcher, `${a}/evil.svg`)
      assert.equal(header.mediaType, 'image/svg+xml')
      assert.deepEqual(bytes, svgWithScript)
    },
  )
})
