// Child frames through the product's own client: a frame of another origin is read in its own
// session and world, and its records join the capture's under ids of the capture.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import {
  type CdpClient,
  captureTopFrame,
  navigate,
  prepareTopFrame,
  readChildFrames,
  walkTopFrame,
} from '@packmein/cdp'
import type { CaptureRecord, ElementOp, Report } from '@packmein/core'
import { loadManifest } from '../src/manifest.ts'
import { checkOffline } from '../src/open-offline.ts'
import { type FixtureServer, startFixtureServer } from '../src/server.ts'
import { collectRecords, inTab, type openTab, packPage, withCdpClient } from './cdp-helpers.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import { type ServedPages, servePages } from './snapshot-helpers.ts'
import { withinLimit } from './step-limit.ts'
import { assertScoresLikeSavedFixture, readLiveMeasures } from './text-scores.ts'

const SLOW_BROWSER_TEST = { ...BROWSER_TEST, timeout: 300_000 }
const STEP_LIMIT_MS = 100_000
const TIME_LIMIT_MS = 280_000

const page = (body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body>${body}</body></html>`

/** A page that writes `leaf:<its window name>` into itself, so that frames with one address tell themselves apart. */
const LEAF = page(
  `<p id="t"></p><script>document.getElementById('t').textContent = 'leaf:' + window.name</script>`,
)

/**
 * A page that holds one frame on the other origin until `max` frames deep, each page naming its
 * depth. `n` and `max` come in the query.
 */
const DEEP = page(`<p id="t"></p><script>
  const params = new URLSearchParams(location.search)
  const depth = Number(params.get('n') ?? 0)
  document.getElementById('t').textContent = 'deep ' + depth
  if (depth < Number(params.get('max'))) {
    const other = location.origin === '{{ORIGIN_A}}' ? '{{ORIGIN_B}}' : '{{ORIGIN_A}}'
    const frame = document.createElement('iframe')
    frame.src = other + '/pages/deep.html?n=' + (depth + 1) + '&max=' + params.get('max')
    document.body.append(frame)
  }
</script>`)

/** A frame that has replaced what a page can replace before the copy reads it. */
const HOSTILE_FRAME = page(`<p>Hostile frame text.</p><script>
  const refuse = () => { throw new Error('the page answered') }
  for (const name of ['getOwnPropertyDescriptor', 'defineProperty', 'freeze', 'keys', 'getPrototypeOf']) Object[name] = refuse
  for (const name of ['push', 'indexOf', 'includes']) Array.prototype[name] = refuse
  JSON.stringify = refuse
  Object.defineProperty(Object.prototype, 'index', { get: refuse, set: refuse, configurable: true })
  Object.defineProperty(Object.prototype, 'parent', { get: refuse, set: refuse, configurable: true })
  Object.defineProperty(Object.prototype, 'frame', { get: refuse, set: refuse, configurable: true })
  for (const name of ['attachShadow', 'getAttribute']) Element.prototype[name] = refuse
  Object.defineProperty(HTMLIFrameElement.prototype, 'contentDocument', { get: refuse })
</script>`)

let folder = ''
let fixtures: FixtureServer | undefined
let pages: ServedPages | undefined
let otherPages: ServedPages | undefined
let slowServer: Server | undefined
let slowOrigin = ''
const slowResponses = new Set<{ destroy(): void }>()

before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'pm-cdp-frames-'))
  fixtures = await startFixtureServer()
  otherPages = await servePages({ 'plain.html': page('<p>Same-site frame text.</p>') })
  const [, other] = otherPages.server.origins
  const slow = createServer((_request, response) => {
    slowResponses.add(response)
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    // The document starts and then stalls, so the frame is still loading when it is read.
    response.write('<!doctype html><p>Slow frame, first part.</p>')
  })
  await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve))
  slowServer = slow
  slowOrigin = `http://127.0.0.1:${(slow.address() as AddressInfo).port}`
  pages = await servePages({
    'leaf.html': LEAF,
    'deep.html': DEEP,
    'plain.html': page('<p>Plain frame text.</p>'),
    'hostile-frame.html': HOSTILE_FRAME,
    'many.html': page(Array.from({ length: 300 }, (_, at) => `<p>row ${at}</p>`).join('')),
    'twins.html': page(`<p>Twins page.</p><div id="host"></div>
      <iframe name="light-one" src="{{ORIGIN_B}}/pages/leaf.html"></iframe>
      <iframe name="light-two" src="{{ORIGIN_B}}/pages/leaf.html"></iframe>
      <script>document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML =
        '<iframe name="in-shadow" src="{{ORIGIN_B}}/pages/leaf.html"></iframe>'</script>`),
    // Two images with different data: addresses that the report shows alike, one in each of two processes.
    'alike-parent.html': page(
      '<img src="data:image/png;base64,AAAA"><iframe src="{{ORIGIN_B}}/pages/alike-child.html"></iframe>',
    ),
    'alike-child.html': page('<img src="data:image/png;base64,BBBB">'),
    'sandboxed.html': page('<p>Sandboxed page.</p><iframe sandbox src="plain.html"></iframe>'),
    'same-site.html': page(
      `<p>Same-site page.</p><iframe src="${other}/pages/plain.html"></iframe>`,
    ),
    'plain-twice.html': page(
      '<iframe src="{{ORIGIN_B}}/pages/plain.html"></iframe><iframe src="{{ORIGIN_B}}/pages/plain.html"></iframe>',
    ),
    // Two processes: the frame of the other site, and the sandboxed frame that gets one of its own.
    'two-processes.html': page(
      '<iframe src="{{ORIGIN_B}}/pages/plain.html"></iframe><iframe sandbox src="plain.html"></iframe>',
    ),
    'hostile-parent.html': page(
      '<p>Parent text.</p><iframe src="{{ORIGIN_B}}/pages/hostile-frame.html"></iframe>',
    ),
    'many-parent.html': page(
      '<p>Parent text.</p><iframe src="{{ORIGIN_B}}/pages/many.html"></iframe>',
    ),
    'slow-parent.html': page(`<p>Parent text.</p><iframe src="${slowOrigin}/slow.html"></iframe>`),
    'blocked-parent.html': page(
      '<p>Parent text.</p><iframe src="http://blocked.invalid/x.html"></iframe>',
    ),
    'object-parent.html': page(
      '<p>Parent text.</p><object data="plain.html" type="text/html"></object>',
    ),
  })
})
after(async () => {
  for (const response of slowResponses) response.destroy()
  await Promise.allSettled([
    fixtures?.close(),
    pages?.close(),
    otherPages?.close(),
    new Promise<void>((resolve) => (slowServer ? slowServer.close(() => resolve()) : resolve())),
    rm(folder, { recursive: true, force: true }),
  ])
})

function served(): FixtureServer {
  if (fixtures === undefined) throw new Error('the fixture server did not start')
  return fixtures
}
function served2(): ServedPages {
  if (pages === undefined) throw new Error('the page server did not start')
  return pages
}
/** An address on the first origin of the page server, whose pages hold frames on the second. */
const pageUrl = (name: string) => `${served2().server.origins[0]}/pages/${name}`
const samePageUrl = (name: string) => `${served2().server.origins[1]}/pages/${name}`

const limited = <T>(step: string, work: Promise<T>) => withinLimit(step, STEP_LIMIT_MS, work)

/** A Chrome that may reach the fixture and page servers and nothing else; sandboxed frames get processes of their own, as in the product. */
const withChrome = <T>(use: (client: CdpClient) => Promise<T>) =>
  withCdpClient(
    [
      ...served().origins,
      ...served2().server.origins,
      ...(otherPages?.server.origins ?? []),
      slowOrigin,
    ],
    use,
    { timeLimitMs: TIME_LIMIT_MS },
  )

/** The capture of `url` with its records and losses, in a new tab. */
async function capture(
  client: CdpClient,
  url: string,
  options: Parameters<typeof captureTopFrame>[2] = {},
  settings?: Parameters<typeof openTab>[1],
) {
  return inTab(
    client,
    async (tab) => {
      const taken = await limited(`capturing ${url}`, captureTopFrame(tab, url, options))
      try {
        const records = await limited('collecting', collectRecords(taken.items))
        const frameTargets = tab.tree.targets().filter(({ kind }) => kind === 'frame').length
        return { records, losses: taken.losses, flags: taken.flags, frameTargets }
      } finally {
        await taken.release()
      }
    },
    settings,
  )
}

const frameIds = (records: readonly CaptureRecord[]) =>
  records.flatMap((record) => (record.kind === 'frame' ? [record.frame] : []))

const opsOf = (records: readonly CaptureRecord[], frame: number) =>
  records.flatMap((record) => (record.kind === 'nodes' && record.frame === frame ? record.ops : []))

/** The texts of a frame that are not blank, scripts and titles included. */
const textOf = (records: readonly CaptureRecord[], frame: number) =>
  opsOf(records, frame).flatMap((op) =>
    op.op === 'text' && op.text.trim() !== '' ? [op.text.trim()] : [],
  )

/** Fails unless the frame holds `expected` as one of its texts. */
function assertText(records: readonly CaptureRecord[], frame: number, expected: string) {
  assert.ok(
    textOf(records, frame).includes(expected),
    `frame ${frame} lacks "${expected}": ${JSON.stringify(textOf(records, frame))}`,
  )
}

/** The `iframe` elements of one frame, in record order. */
const iframesOf = (records: readonly CaptureRecord[], frame: number) =>
  opsOf(records, frame).filter((op): op is ElementOp => op.op === 'element' && op.name === 'iframe')

const attributeOf = (element: ElementOp, name: string) =>
  element.attributes.find((attribute) => attribute.name === name)?.value

const codes = (losses: readonly { code: string }[]) => losses.map(({ code }) => code)

async function assertFramesFixtureIsWhole(
  report: Report,
  bytes: Buffer,
  url: string,
  expectedLosses?: Report['losses'],
) {
  const path = join(folder, 'frames.html')
  await writeFile(path, bytes)
  assert.deepEqual(await checkOffline(path), [])
  const expected = (await loadManifest('frames')).routes.chrome
  assert.deepEqual(report.losses, expectedLosses ?? expected.losses)
  assert.equal(report.status, 'complete')
  await assertScoresLikeSavedFixture('frames', path, await readLiveMeasures(url, served().origins))
}

test(
  'the frames fixture, three frames on two origins, is captured whole and scores like its hand-written file',
  SLOW_BROWSER_TEST,
  async () => {
    const url = `${served().origins[0]}/frames/page.html`
    const { report, bytes } = await withChrome((client) => packPage(client, url))
    await assertFramesFixtureIsWhole(report, bytes, url)
  },
)

test(
  'the same fixture with page scripts off is captured whole too',
  SLOW_BROWSER_TEST,
  async () => {
    const url = `${served().origins[0]}/frames/page.html`
    const { report, bytes } = await withChrome((client) =>
      packPage(client, url, { javascript: false }),
    )
    // Chrome keeps the early script out of frames when scripts are off, so each frame's hook comes later.
    const lateHook =
      'the early script did not run in it, so the hook was installed after its document began'
    await assertFramesFixtureIsWhole(report, bytes, url, [
      { code: 'getters-unverified', detail: `frame 1: ${lateHook}` },
      { code: 'getters-unverified', detail: `frame 2: ${lateHook}` },
    ])
  },
)

test(
  'the frames of a chain of other origins get numbers 0, 1 and 2, each linked to its parent',
  SLOW_BROWSER_TEST,
  async () => {
    const { records, losses } = await withChrome((client) =>
      capture(client, `${served().origins[0]}/frames/page.html`),
    )
    assert.deepEqual(losses, [])
    assert.deepEqual(frameIds(records), [0, 1, 2])
    assert.equal(iframesOf(records, 0)[0]?.childFrame, 1)
    assert.equal(iframesOf(records, 1)[0]?.childFrame, 2)
    assertText(records, 0, 'Outer page on the first origin.')
    assertText(records, 1, 'Middle frame on the second origin.')
    assertText(records, 2, 'Inner frame back on the first origin.')
  },
)

test(
  'two frames in two processes with different data addresses that show alike get two handles',
  SLOW_BROWSER_TEST,
  async () => {
    const { records } = await withChrome((client) => capture(client, pageUrl('alike-parent.html')))
    const handleIn = (frame: number) => {
      const image = opsOf(records, frame).find(
        (op): op is ElementOp => op.op === 'element' && op.name === 'img',
      )
      const value = image === undefined ? undefined : attributeOf(image, 'src')
      return typeof value === 'object' && 'resource' in value ? value.resource : undefined
    }
    const top = handleIn(0)
    const inner = handleIn(1)
    assert.ok(top !== undefined && inner !== undefined)
    assert.notEqual(top, inner)
    const addressOf = (handle: string) =>
      records.flatMap((record) =>
        record.kind === 'resource' && record.handle === handle ? [record.url] : [],
      )
    // Each handle stands for its own address, so each resource record keeps its own.
    assert.equal(addressOf(top).length, 1)
    assert.equal(addressOf(inner).length, 1)
  },
)

test(
  'frames with one address, one of them in a shadow root, are each read for their own iframe',
  SLOW_BROWSER_TEST,
  async () => {
    const { records, losses } = await withChrome((client) => capture(client, pageUrl('twins.html')))
    assert.deepEqual(losses, [])
    const iframes = iframesOf(records, 0)
    // The walk reads a shadow root before its host's light children.
    assert.deepEqual(
      iframes.map((iframe) => attributeOf(iframe, 'name')),
      ['in-shadow', 'light-one', 'light-two'],
    )
    for (const iframe of iframes) {
      assert.equal(typeof iframe.childFrame, 'number')
      assertText(records, iframe.childFrame as number, `leaf:${attributeOf(iframe, 'name')}`)
    }
  },
)

test(
  'a sandboxed frame without allow-scripts is read through its own session',
  SLOW_BROWSER_TEST,
  async () => {
    const { records, losses, frameTargets } = await withChrome((client) =>
      capture(client, pageUrl('sandboxed.html')),
    )
    // A sandbox without allow-scripts keeps the early script out too.
    assert.deepEqual(codes(losses), ['getters-unverified'])
    assert.equal(frameTargets, 1, 'with isolation on, the sandboxed frame is a target')
    assertText(records, 1, 'Plain frame text.')
  },
)

test(
  'a frame of another origin in the same process is read through its parent session',
  SLOW_BROWSER_TEST,
  async () => {
    const { records, losses, frameTargets } = await withChrome((client) =>
      capture(client, samePageUrl('same-site.html')),
    )
    assert.deepEqual(losses, [])
    assert.equal(frameTargets, 0, "the frame shares the page's process, so it has no target")
    assertText(records, 1, 'Same-site frame text.')
  },
)

test('two frames of one address are read one for each', SLOW_BROWSER_TEST, async () => {
  const { records, losses } = await withChrome((client) =>
    capture(client, pageUrl('plain-twice.html')),
  )
  assert.deepEqual(losses, [])
  assert.deepEqual(frameIds(records), [0, 1, 2])
  assertText(records, 1, 'Plain frame text.')
  assertText(records, 2, 'Plain frame text.')
})

test(
  'frames nested twelve deep stop at the depth limit, and the frames above it are kept',
  SLOW_BROWSER_TEST,
  async () => {
    const { records, losses } = await withChrome((client) =>
      capture(client, pageUrl('deep.html?n=0&max=12')),
    )
    // Depth 8 is the default limit: the top frame and eight frames below it.
    assert.deepEqual(frameIds(records), [0, 1, 2, 3, 4, 5, 6, 7, 8])
    for (const frame of frameIds(records)) assertText(records, frame, `deep ${frame}`)
    const last = iframesOf(records, 8)
    assert.equal(last.length, 1)
    assert.equal(last[0]?.childFrame, undefined, 'the frame past the limit is not asked for')
    assert.deepEqual(losses, [])
  },
)

test(
  'a page that frames itself without end stops at the depth limit',
  SLOW_BROWSER_TEST,
  async () => {
    const { records } = await withChrome((client) =>
      capture(client, pageUrl('deep.html?n=0&max=1000'), {
        limits: { frameDepth: 3 },
        timeouts: { loadMs: 4_000, settleMs: 2_000, totalMs: 60_000 },
      }),
    )
    assert.deepEqual(frameIds(records), [0, 1, 2, 3])
  },
)

test(
  'a frame that replaced the built-ins and prototypes is still read',
  SLOW_BROWSER_TEST,
  async () => {
    const { records, losses } = await withChrome((client) =>
      capture(client, pageUrl('hostile-parent.html')),
    )
    assert.deepEqual(losses, [])
    assertText(records, 1, 'Hostile frame text.')
  },
)

test('a frame over the nodes limit costs only itself', SLOW_BROWSER_TEST, async () => {
  const { records, losses } = await withChrome((client) =>
    capture(client, pageUrl('many-parent.html'), { limits: { nodes: 100 } }),
  )
  assert.deepEqual(codes(losses), ['frame-over-limit'])
  assert.match(losses[0]?.detail ?? '', /^frame 1: /)
  assert.deepEqual(frameIds(records), [0])
  assertText(records, 0, 'Parent text.')
})

test('a frame that did not load shows no error page', SLOW_BROWSER_TEST, async () => {
  const { records, losses } = await withChrome((client) =>
    capture(client, pageUrl('blocked-parent.html')),
  )
  assert.deepEqual(codes(losses), ['frame-unreadable'])
  assert.match(losses[0]?.detail ?? '', /^frame 1: it failed to load/)
  assert.deepEqual(frameIds(records), [0])
})

test(
  'a frame that is still loading is read as it stands and says so',
  SLOW_BROWSER_TEST,
  async () => {
    const { records, losses } = await withChrome((client) =>
      capture(client, pageUrl('slow-parent.html'), {
        timeouts: { loadMs: 2_000, settleMs: 1_000, totalMs: 60_000 },
      }),
    )
    assertText(records, 1, 'Slow frame, first part.')
    const late = losses.filter(({ detail }) => detail.startsWith('frame 1: loaded late'))
    assert.deepEqual(codes(late), ['wait-timed-out'])
  },
)

test('an object that holds a document is no frame of the capture', SLOW_BROWSER_TEST, async () => {
  const { report } = await withChrome((client) => packPage(client, pageUrl('object-parent.html')))
  assert.ok(codes(report.losses).includes('element-dropped'))
  assert.ok(!codes(report.losses).includes('frame-unreadable'))
})

test(
  'a frame whose process crashes is unreadable, and the page and its other frames are kept',
  SLOW_BROWSER_TEST,
  async () => {
    const { records, losses } = await withChrome((client) =>
      inTab(client, async (tab) => {
        const prepared = await prepareTopFrame(tab.page.session, undefined, tab.tree)
        try {
          const navigation = await limited(
            'navigating',
            navigate(tab, pageUrl('two-processes.html')),
          )
          const first = tab.tree
            .targets()
            .find(({ url }) => url.startsWith(served2().server.origins[1]))
          assert.ok(first, 'the frame of the other site is a target')
          // Chrome may never answer a command to a page that is crashing.
          void first.session.send('Page.crash').catch(() => {})
          const top = await limited(
            'walking',
            walkTopFrame(tab.page.session, prepared, navigation, { tree: tab.tree }),
          )
          // macOS reports the crash at once; on Linux Chrome 158 gave no sign within 20 s, so the read's own limit ends it.
          const children = await limited(
            'reading the frames',
            readChildFrames(top, {
              env: { names: prepared.names, tree: tab.tree, lateTargets: prepared.lateTargets },
              frameReadMs: 4_000,
            }),
          )
          return { records: [...top.walk.records, ...children.records], losses: children.losses }
        } finally {
          await prepared.release()
        }
      }),
    )
    const unreadable = losses.filter(({ code }) => code === 'frame-unreadable')
    assert.equal(unreadable.length, 1)
    assert.match(
      unreadable[0]?.detail ?? '',
      /^frame 1: (its process ended|it did not answer within 4000 ms|no frame of the browser)/,
    )
    assert.equal(iframesOf(records, 0).length, 2)
    assert.deepEqual(frameIds(records), [0, 2], 'the top frame and the frame that did not crash')
    assertText(records, 2, 'Plain frame text.')
  },
)
