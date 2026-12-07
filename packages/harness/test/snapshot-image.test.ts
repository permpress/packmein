// The page route's images: the walker names each one by a handle, and the page's own `fetch`
// supplies the bytes. The walk tests use the install script's hook in the page's world, and the
// end-to-end tests run the whole capture through the bundle in Chrome.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import type { WalkResult } from '@packmein/browser'
import type { Attribute, Report } from '@packmein/core'
import { compare, compareResources } from '../src/compare.ts'
import { type ChromeSession, evaluateInChrome } from '../src/in-chrome.ts'
import { FIXTURES_ROOT, loadManifest } from '../src/manifest.ts'
import { checkOffline } from '../src/open-offline.ts'
import { readSavedText } from '../src/reference.ts'
import { readSavedResources } from '../src/resources.ts'
import { startFixtureServer } from '../src/server.ts'
import { FIXTURE_THRESHOLDS, failedScores } from '../src/thresholds.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import {
  type Attempt,
  attempting,
  bytesOf,
  installScript,
  type RunResult,
  randomHookName,
  runExpression,
  walkExpression,
} from './snapshot-helpers.ts'
import { useWalkSessions, walkerFor } from './snapshot-sessions.ts'
import { openLimitedSession } from './step-limit.ts'
import { readLiveMeasures } from './text-scores.ts'

const SLOW_BROWSER_TEST = { ...BROWSER_TEST, timeout: 300_000 }
const WORLD = 'packmein-image-walker'
const HOOK = randomHookName()
const page = (body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body>${body}</body></html>`

const quarters = await readFile(join(FIXTURES_ROOT, 'image', 'quarters.png'))
const stripes = await readFile(join(FIXTURES_ROOT, 'image', 'stripes.png'))

const sessions = useWalkSessions(
  {
    'plain.html': page('<p>plain</p>'),
    'quarters.png': quarters,
    'stripes.png': stripes,
    // Png bytes served as application/octet-stream.
    'labelled.bin': quarters,
  },
  HOOK,
  WORLD,
)

const sameOrigin = (name: string) => sessions.pages.url(name)
const otherOrigin = (name: string) => `${sessions.pages.server.origins[1]}/pages/${name}`
const gated = (name: string) => `${sessions.pages.server.origins[0]}/gated/pages/${name}`

/** Page script: `settle()` waits until every image of the page has loaded or failed. */
const SETTLE = `const settle = () => Promise.all([...document.images].filter((image) => image.loading !== 'lazy').map((image) =>
  image.complete ? 0 : new Promise((done) => { image.onload = image.onerror = done })))`

const { walked } = walkerFor(HOOK, `${SETTLE}; document.body.innerHTML = ''`)

/** Builds the page with `body`, waits for its images, and walks it. */
const walkedWith = (session: ChromeSession, body: string, extra = '', walk?: string) =>
  walked(
    session,
    `document.body.innerHTML = ${JSON.stringify(body)}; ${extra}; await settle()`,
    walk,
  )

const imageAttributes = (result: WalkResult): Attribute[][] =>
  result.records.flatMap((record) =>
    record.kind === 'nodes'
      ? record.ops.flatMap((op) =>
          op.op === 'element' && op.name === 'img' ? [op.attributes] : [],
        )
      : [],
  )

const srcOf = (attributes: Attribute[]) => attributes.find(({ name }) => name === 'src')?.value

test(
  'a loaded image is named by its address, and the request says it was loaded',
  BROWSER_TEST,
  async () => {
    const address = sameOrigin('quarters.png')
    const result = await walkedWith(
      sessions.pageWorld,
      `<img src="quarters.png" width="40" height="40">`,
    )
    assert.deepEqual(
      imageAttributes(result).map((attributes) => srcOf(attributes)),
      [{ resource: address }],
    )
    assert.deepEqual(result.resourceRequests, [
      { handle: address, url: address, frame: 0, kind: 'image', loaded: true },
    ])
    // Only the address's spelling that the page shows: nothing but the handle is kept.
    assert.equal(JSON.stringify(result.records).includes('"quarters.png"'), false)
  },
)

test('an image used three times is one request and three attributes', BROWSER_TEST, async () => {
  const address = sameOrigin('quarters.png')
  const result = await walkedWith(
    sessions.pageWorld,
    `<img src="quarters.png"><img src="./quarters.png"><img src="${address}">`,
  )
  assert.equal(result.resourceRequests.length, 1)
  assert.deepEqual(
    imageAttributes(result).map((attributes) => srcOf(attributes)),
    [{ resource: address }, { resource: address }, { resource: address }],
  )
})

test(
  'an image that failed to load is a request that is not loaded, with its resolved address',
  BROWSER_TEST,
  async () => {
    const address = sameOrigin('absent.png')
    const result = await walkedWith(sessions.pageWorld, `<img src="absent.png">`)
    assert.deepEqual(result.resourceRequests, [
      { handle: address, url: address, frame: 0, kind: 'image', loaded: false },
    ])
  },
)

test('a lazy image that never loaded is not loaded, and is not fetched', BROWSER_TEST, async () => {
  const result = await walkedWith(
    sessions.pageWorld,
    `<div style="height: 30000px"></div><img src="quarters.png?lazy" loading="lazy">`,
  )
  assert.deepEqual(
    result.resourceRequests.map(({ loaded }) => loaded),
    [false],
  )
})

test(
  'an img with no src is left alone, and one with an empty src is a request that is not loaded',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(sessions.pageWorld, `<img><img src="">`)
    // Chrome resolves an empty `src` to the page's own address, which is not an image.
    const own = sameOrigin('plain.html')
    assert.deepEqual(
      imageAttributes(result).map((attributes) => srcOf(attributes)),
      [undefined, { resource: own }],
    )
    assert.deepEqual(
      result.resourceRequests.map(({ url, loaded }) => [url, loaded]),
      [[own, false]],
    )
  },
)

test(
  'an input of type image is requested, in any letter case, and a text input is not',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(
      sessions.pageWorld,
      `<input type="IMAGE" src="quarters.png"><input src="stripes.png" type="text"><input src="stripes.png">`,
    )
    const inputs = result.records.flatMap((record) =>
      record.kind === 'nodes'
        ? record.ops.flatMap((op) =>
            op.op === 'element' && op.name === 'input' ? [op.attributes] : [],
          )
        : [],
    )
    assert.deepEqual(
      inputs.map((attributes) => srcOf(attributes)),
      [{ resource: sameOrigin('quarters.png') }, 'stripes.png', 'stripes.png'],
    )
    assert.deepEqual(
      result.resourceRequests.map(({ loaded }) => loaded),
      [true],
    )
  },
)

test(
  'the current source is read, so a srcset choice is the one that is fetched',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(
      sessions.pageWorld,
      `<img src="stripes.png" srcset="quarters.png 1x, quarters.png 2x">`,
    )
    assert.deepEqual(
      result.resourceRequests.map(({ url }) => url),
      [sameOrigin('quarters.png')],
    )
  },
)

test('a data address and a blob address are requests like any other', BROWSER_TEST, async () => {
  const data = `data:image/png;base64,${quarters.toString('base64')}`
  const result = await walkedWith(
    sessions.pageWorld,
    `<img src="${data}">`,
    `const blob = URL.createObjectURL(new Blob([Uint8Array.from(atob(${JSON.stringify(quarters.toString('base64'))}), (c) => c.charCodeAt(0))], { type: 'image/png' }))
     const image = new Image(); image.src = blob; document.body.append(image); window.blobAddress = blob`,
  )
  const blob = await sessions.pageWorld.evaluate('window.blobAddress')
  assert.deepEqual(
    result.resourceRequests.map(({ url, loaded }) => [url, loaded]),
    [
      [data, true],
      [blob, true],
    ],
  )
})

test(
  'a late walk compares its handles with a fresh frame and finds no difference',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(
      sessions.late,
      `<img src="quarters.png"><img src="absent.png"><input type="image" src="stripes.png">`,
      '',
      walkExpression(HOOK),
    )
    assert.equal(result.resourceRequests.length, 3)
    assert.equal(result.getters, 'late-unflagged')
    assert.deepEqual(
      result.losses.map(({ code }) => code),
      ['getters-unverified'],
    )
  },
)

interface Captured {
  report: Report
  file: string
  fetchesSeen?: number
}

/** Builds a page, waits for its images and runs the whole capture in `session`. */
async function capture(
  session: ChromeSession,
  body: string,
  options = '{}',
  extra = '',
  hooks = 'undefined',
): Promise<Attempt<Captured>> {
  const expression = `(async () => {
    ${SETTLE}
    document.body.innerHTML = ${JSON.stringify(body)}
    ${extra}
    await settle()
    const result = await ${runExpression(HOOK, options, hooks)}
    return { report: result.report, file: atob(result.chunks.join('')) }
  })()`
  const result = (await session.evaluate(attempting(expression))) as Attempt<Captured>
  return result
}

async function captured(session: ChromeSession, body: string, options?: string, extra?: string) {
  const result = await capture(session, body, options, extra)
  assert.ok(result.ok, result.ok ? '' : `${result.code}: ${result.message}`)
  return result.ok ? result.value : (undefined as never)
}

const outcomes = (report: Report) => report.resources.map(({ url, outcome }) => [url, outcome])
const lossCodes = (report: Report) => report.losses.map(({ code }) => code)
const dataAddresses = (file: string) => file.match(/src="data:image\/png;base64,/g)?.length ?? 0

test(
  'an image used three times is fetched once and embedded three times',
  SLOW_BROWSER_TEST,
  async () => {
    const { report, file } = await captured(
      sessions.pageWorld,
      `<img src="quarters.png"><img src="quarters.png"><img src="quarters.png">`,
    )
    assert.deepEqual(outcomes(report), [[sameOrigin('quarters.png'), 'embedded']])
    assert.equal(report.resources[0]?.via, 'fetch')
    assert.equal(report.resources[0]?.bytes, quarters.length)
    assert.equal(dataAddresses(file), 3)
    assert.equal(report.status, 'complete')
  },
)

test('the total counts every use of a repeated image', SLOW_BROWSER_TEST, async () => {
  const body = `<img src="quarters.png"><img src="quarters.png"><img src="quarters.png">`
  const tooSmall = await capture(
    sessions.pageWorld,
    body,
    JSON.stringify({ limits: { totalBytes: quarters.length * 2 } }),
  )
  assert.ok(
    !tooSmall.ok && tooSmall.code === 'INVALID_INPUT' && /totalBytes/.test(tooSmall.message),
  )
  const fits = await capture(
    sessions.pageWorld,
    body,
    JSON.stringify({ limits: { totalBytes: quarters.length * 3 } }),
  )
  assert.ok(fits.ok)
})

test(
  'an image the page could not load is failed, written without a src, and the file is partial',
  SLOW_BROWSER_TEST,
  async () => {
    const { report, file } = await captured(sessions.pageWorld, `<img src="absent.png" alt="gone">`)
    assert.deepEqual(outcomes(report), [[sameOrigin('absent.png'), 'failed']])
    assert.equal(report.status, 'partial')
    assert.ok(lossCodes(report).includes('resource-unreadable'))
    assert.equal(file.includes('absent.png'), false)
  },
)

test(
  'a cross-origin image without CORS is unreadable, and the page route does not refuse the page',
  SLOW_BROWSER_TEST,
  async () => {
    const { report } = await captured(
      sessions.pageWorld,
      `<img src="quarters.png"><img src="${otherOrigin('stripes.png')}">`,
    )
    assert.deepEqual(outcomes(report), [
      [sameOrigin('quarters.png'), 'embedded'],
      [otherOrigin('stripes.png'), 'failed'],
    ])
    assert.equal(report.status, 'partial')
    assert.deepEqual(lossCodes(report), ['resource-unreadable'])
  },
)

test(
  "an image behind a cookie is not shown without it, and is fetched with the page's own cookie when it is",
  SLOW_BROWSER_TEST,
  async () => {
    const shut = await captured(
      sessions.pageWorld,
      `<img src="${gated('quarters.png')}">`,
      '{}',
      'document.cookie = "gate=shut; path=/"',
    )
    assert.deepEqual(outcomes(shut.report), [[gated('quarters.png'), 'failed']])
    const open = await captured(
      sessions.pageWorld,
      `<img src="${gated('quarters.png')}">`,
      '{}',
      'document.cookie = "gate=open; path=/"',
    )
    assert.deepEqual(outcomes(open.report), [[gated('quarters.png'), 'embedded']])
  },
)

test(
  "png bytes under a label that is not an image's are embedded as a png",
  SLOW_BROWSER_TEST,
  async () => {
    const { report, file } = await captured(sessions.pageWorld, `<img src="labelled.bin">`)
    assert.deepEqual(outcomes(report), [[sameOrigin('labelled.bin'), 'embedded']])
    assert.equal(dataAddresses(file), 1)
  },
)

test(
  'a data image and a blob image are embedded, and the report does not repeat the data',
  SLOW_BROWSER_TEST,
  async () => {
    const data = `data:image/png;base64,${quarters.toString('base64')}`
    const { report, file } = await captured(
      sessions.pageWorld,
      `<img src="${data}">`,
      '{}',
      `const blob = URL.createObjectURL(new Blob([Uint8Array.from(atob(${JSON.stringify(quarters.toString('base64'))}), (c) => c.charCodeAt(0))], { type: 'image/png' }))
     const image = new Image(); image.src = blob; document.body.append(image)`,
    )
    assert.deepEqual(
      report.resources.map(({ outcome }) => outcome),
      ['embedded', 'embedded'],
    )
    assert.equal(report.resources[0]?.url, 'data:image/png;base64,...')
    assert.match(report.resources[1]?.url ?? '', /^blob:/)
    assert.equal(dataAddresses(file), 2)
  },
)

test(
  'credentials in an image address stay out of the report, in its loss detail too',
  SLOW_BROWSER_TEST,
  async () => {
    const address = sameOrigin('quarters.png').replace('http://', 'http://user:secret@')
    const { report } = await captured(sessions.pageWorld, `<img src="${address}">`)
    assert.equal(report.status, 'partial')
    assert.equal(JSON.stringify(report).includes('secret'), false)
  },
)

test(
  'an input of type image with an empty src is failed and not fetched',
  SLOW_BROWSER_TEST,
  async () => {
    const { report } = await captured(sessions.pageWorld, `<input type="image" src="">`)
    assert.deepEqual(
      report.resources.map(({ outcome }) => outcome),
      ['failed'],
    )
  },
)

test('an input of type image is embedded', SLOW_BROWSER_TEST, async () => {
  const { report, file } = await captured(
    sessions.pageWorld,
    `<input type="image" src="quarters.png" alt="go">`,
  )
  assert.deepEqual(outcomes(report), [[sameOrigin('quarters.png'), 'embedded']])
  assert.match(file, /<input[^>]*src="data:image\/png/)
})

test('an image over the limit is oversized and not embedded', SLOW_BROWSER_TEST, async () => {
  const { report } = await captured(
    sessions.pageWorld,
    `<img src="quarters.png">`,
    JSON.stringify({ limits: { resourceBytes: quarters.length - 1 } }),
  )
  assert.deepEqual(outcomes(report), [[sameOrigin('quarters.png'), 'oversized']])
  assert.equal(report.status, 'partial')
})

test(
  'a limit that is not a count is refused before anything is read',
  SLOW_BROWSER_TEST,
  async () => {
    const result = await capture(
      sessions.pageWorld,
      `<img src="quarters.png">`,
      JSON.stringify({ limits: { resourceBytes: -1 } }),
    )
    assert.ok(!result.ok && result.code === 'INVALID_INPUT')
  },
)

test(
  'a host hook replaces the page fetch, and a hook that fails leaves the image failed',
  SLOW_BROWSER_TEST,
  async () => {
    const address = sameOrigin('quarters.png')
    const hooks = `{ fetchResource: async function* (request) {
    if (request.url !== ${JSON.stringify(address)}) throw new Error('no')
    const bytes = Uint8Array.from(atob(${JSON.stringify(quarters.toString('base64'))}), (c) => c.charCodeAt(0))
    yield { kind: 'resource', handle: request.url, url: request.url, status: 'loaded', via: 'host' }
    yield { kind: 'chunk', handle: request.url, index: 0, data: bytes, last: true }
  } }`
    const result = await capture(
      sessions.pageWorld,
      `<img src="quarters.png"><img src="stripes.png">`,
      '{}',
      '',
      hooks,
    )
    assert.ok(result.ok)
    const { report } = result.value
    assert.deepEqual(
      report.resources.map(({ outcome, via }) => [outcome, via]),
      [
        ['embedded', 'host'],
        ['failed', undefined],
      ],
    )
  },
)

test(
  'a page that replaced fetch and the Response getters after the install does not change the capture',
  SLOW_BROWSER_TEST,
  async () => {
    const { pageWorld } = sessions
    try {
      const { report } = await captured(
        pageWorld,
        `<img src="quarters.png">`,
        '{}',
        `window.originals = {
         fetch: window.fetch,
         ok: Object.getOwnPropertyDescriptor(Response.prototype, 'ok'),
         body: Object.getOwnPropertyDescriptor(Response.prototype, 'body'),
         get: Object.getOwnPropertyDescriptor(Headers.prototype, 'get'),
         getReader: Object.getOwnPropertyDescriptor(ReadableStream.prototype, 'getReader'),
       }
       window.fetch = () => Promise.reject(new Error('replaced'))
       Object.defineProperty(Response.prototype, 'ok', { get() { return false }, configurable: true })
       Object.defineProperty(Response.prototype, 'body', { get() { return null }, configurable: true })
       Object.defineProperty(Headers.prototype, 'get', { value() { return '999999999999' }, configurable: true })
       Object.defineProperty(ReadableStream.prototype, 'getReader', { value() { throw new Error('replaced') }, configurable: true })`,
      )
      assert.deepEqual(outcomes(report), [[sameOrigin('quarters.png'), 'embedded']])
    } finally {
      await pageWorld.evaluate(`(() => {
      const { originals } = window
      window.fetch = originals.fetch
      Object.defineProperty(Response.prototype, 'ok', originals.ok)
      Object.defineProperty(Response.prototype, 'body', originals.body)
      Object.defineProperty(Headers.prototype, 'get', originals.get)
      Object.defineProperty(ReadableStream.prototype, 'getReader', originals.getReader)
    })()`)
    }
  },
)

test(
  'a late capture that finds fetch replaced says so, and still reads through it',
  SLOW_BROWSER_TEST,
  async () => {
    const server = await startFixtureServer()
    try {
      const [result] = (await evaluateInChrome(
        [
          `(async () => { const result = await ${runExpression(HOOK)}; return { report: result.report, calls: window.fetchCalls } })()`,
        ],
        {
          url: `${server.origins[0]}/image/page.html`,
          localOrigins: server.origins,
          earlyScripts: [
            {
              source: `const native = window.fetch; window.fetchCalls = 0
              window.fetch = function fetch(...args) { window.fetchCalls += 1; return native.apply(this, args) }`,
            },
          ],
        },
      )) as [{ report: Report; calls: number }]
      assert.ok(result.calls >= 1)
      assert.ok(lossCodes(result.report).includes('getters-replaced'))
      assert.equal(result.report.getters, 'late-flagged')
      assert.deepEqual(
        result.report.resources.map(({ outcome }) => outcome),
        ['embedded', 'failed'],
      )
    } finally {
      await server.close()
    }
  },
)

let folder: string
before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'pm-image-'))
}, BROWSER_TEST)
after(async () => {
  await rm(folder, { recursive: true, force: true })
}, BROWSER_TEST)

test(
  'the image fixture, saved through the bundle, is what the manifest says for the page route',
  SLOW_BROWSER_TEST,
  async () => {
    const server = await startFixtureServer()
    try {
      const fixture = await loadManifest('image')
      const url = `${server.origins[0]}/image/page.html`
      const hook = randomHookName()
      const [result] = (await evaluateInChrome(
        [runExpression(hook, JSON.stringify(fixture.options ?? {}))],
        {
          url,
          localOrigins: server.origins,
          earlyScripts: [{ source: installScript('new-document', hook) }],
        },
      )) as [RunResult]
      const path = join(folder, 'image-page-route.html')
      await writeFile(path, bytesOf(result))
      assert.deepEqual(await checkOffline(path, { engine: 'chromium' }), [])

      const expected = fixture.routes.page
      const origins = server.origins
      const withOrigins = (text: string) =>
        text.replace('{{ORIGIN_A}}', origins[0]).replace('{{ORIGIN_B}}', origins[1])
      assert.deepEqual(lossCodes(result.report), expected.losses)
      const embedded = result.report.resources.filter(({ outcome }) => outcome === 'embedded')
      assert.deepEqual(
        embedded.map(({ url: address }) => address),
        expected.resources.map(withOrigins),
      )
      assert.deepEqual(
        result.report.resources
          .filter(({ outcome }) => outcome !== 'embedded')
          .map(({ url: address }) => address),
        [`${origins[1]}/image/stripes.png`],
      )
      assert.equal(result.report.status, 'partial')

      // The saved text is the live text, and the images' score is the area that was kept: the
      // 40 by 40 quarters of the 40 by 40 and 60 by 20 that the page shows.
      const live = await readLiveMeasures(url, origins)
      assert.deepEqual(
        failedScores(compare(live.text, await readSavedText(path)), FIXTURE_THRESHOLDS),
        [],
      )
      const { resources } = compareResources(live.resources, await readSavedResources(path))
      assert.ok(Math.abs(resources - 1600 / 2800) < 1e-9, `resources score ${resources}`)
    } finally {
      await server.close()
    }
  },
)

// A session of its own: this checks that the early hook is not needed for a plain page.
test(
  'a late capture of the image fixture embeds the readable image',
  SLOW_BROWSER_TEST,
  async () => {
    const server = await startFixtureServer()
    const session = await openLimitedSession({
      url: `${server.origins[0]}/image/page.html`,
      localOrigins: server.origins,
    })
    try {
      const result = (await session.evaluate(
        `(async () => { const result = await ${runExpression(HOOK)}; return result.report })()`,
      )) as Report
      assert.deepEqual(lossCodes(result), ['getters-unverified', 'resource-unreadable'])
      assert.deepEqual(
        result.resources.map(({ outcome }) => outcome),
        ['embedded', 'failed'],
      )
    } finally {
      await session.close()
      await server.close()
    }
  },
)
