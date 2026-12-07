// The image that a `srcset` or a `picture` chose: the walker writes it as the `src` handle of the
// `img` and leaves out the other candidates. The walk rows run in the page's world, and the end-to-end
// tests run the whole capture through the bundle in Chrome.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import type { WalkResult } from '@packmein/browser'
import { type Attribute, type ElementOp, RECORD_LIMITS } from '@packmein/core'
import { readLiveBoxes, readSavedBoxes } from '../src/boxes.ts'
import { compare, compareBoxes, comparePixels, compareResources } from '../src/compare.ts'
import { evaluateInChrome } from '../src/in-chrome.ts'
import { FIXTURES_ROOT, loadManifest, type Origins } from '../src/manifest.ts'
import { checkOffline } from '../src/open-offline.ts'
import { readLivePixels, readSavedPixels } from '../src/pixels.ts'
import { readSavedText } from '../src/reference.ts'
import { readSavedResources } from '../src/resources.ts'
import { startFixtureServer } from '../src/server.ts'
import {
  FIXTURE_BOX_LIMIT_PX,
  FIXTURE_BOX_THRESHOLDS,
  FIXTURE_PIXEL_TOLERANCE,
  FIXTURE_RESOURCE_THRESHOLDS,
  FIXTURE_THRESHOLDS,
  failedScores,
  fixturePixelThresholds,
} from '../src/thresholds.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import {
  bytesOf,
  hookWalkExpression,
  installScript,
  type RunResult,
  randomHookName,
  runExpression,
} from './snapshot-helpers.ts'
import { useWalkSessions, walkerFor } from './snapshot-sessions.ts'
import { readLiveMeasures } from './text-scores.ts'

const SLOW_BROWSER_TEST = { ...BROWSER_TEST, timeout: 300_000 }
const HOOK = randomHookName()
const FIXTURE = 'srcset'

const fixtureFile = (name: string) => readFile(join(FIXTURES_ROOT, FIXTURE, name))
const small = await fixtureFile('small.png')
const large = await fixtureFile('large.png')
const wide = await fixtureFile('wide.png')
const narrow = await fixtureFile('narrow.png')

const sessions = useWalkSessions(
  {
    'plain.html': '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>',
    'small.png': small,
    'large.png': large,
    'wide.png': wide,
    'narrow.png': narrow,
  },
  HOOK,
  'packmein-srcset-walker',
)
const address = (name: string) => sessions.pages.url(name)

const SETTLE = `const settle = () => Promise.all([...document.images].map((image) =>
  image.complete ? 0 : new Promise((done) => { image.onload = image.onerror = done })))`
const { walked } = walkerFor(HOOK, `${SETTLE}; document.body.innerHTML = ''`)

/** Builds the body, waits for its images and walks the page; `walk` replaces the plain walk. */
const walkedWith = (body: string, walk?: string) =>
  walked(
    sessions.pageWorld,
    `document.body.innerHTML = ${JSON.stringify(body)}; await settle()`,
    walk,
  )

const elementsNamed = (result: WalkResult, name: string): ElementOp[] =>
  result.records.flatMap((record) =>
    record.kind === 'nodes'
      ? record.ops.flatMap((op) => (op.op === 'element' && op.name === name ? [op] : []))
      : [],
  )
const attributesOf = (result: WalkResult, name = 'img'): Attribute[][] =>
  elementsNamed(result, name).map(({ attributes }) => attributes)
const named = (attributes: Attribute[], name: string) =>
  attributes.find((attribute) => attribute.name === name)?.value
const attributeNames = (attributes: Attribute[]) => attributes.map(({ name }) => name)
const urls = (result: WalkResult) => result.resourceRequests.map(({ url }) => url)

const BY_WIDTH = `srcset="small.png 400w, large.png 800w" sizes="800px" width="40" height="40"`

test(
  'an img with a srcset gets the chosen image as its src, and no srcset or sizes',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(`<img ${BY_WIDTH}>`)
    const [attributes] = attributesOf(result)
    assert.deepEqual(named(attributes ?? [], 'src'), { resource: address('large.png') })
    assert.deepEqual(attributeNames(attributes ?? []), ['width', 'height', 'src'])
    assert.deepEqual(urls(result), [address('large.png')])
    assert.equal(result.resourceRequests[0]?.loaded, true)
  },
)

test(
  'an img with both a src and a srcset keeps one src, the chosen one',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(`<img src="small.png" ${BY_WIDTH}>`)
    assert.deepEqual(
      attributesOf(result).map((attributes) => named(attributes, 'src')),
      [{ resource: address('large.png') }],
    )
    assert.deepEqual(attributeNames(attributesOf(result)[0] ?? []), ['src', 'width', 'height'])
    assert.deepEqual(urls(result), [address('large.png')])
  },
)

test('a picture source that matches gives the img the source image', BROWSER_TEST, async () => {
  const result = await walkedWith(
    `<picture><source media="(min-width: 1px)" srcset="wide.png"><img src="narrow.png" width="60" height="20"></picture>`,
  )
  assert.deepEqual(urls(result), [address('wide.png')])
  assert.deepEqual(named(attributesOf(result)[0] ?? [], 'src'), { resource: address('wide.png') })
})

test(
  'a picture source that does not match leaves the img its own image',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(
      `<picture><source media="(max-width: 1px)" srcset="wide.png"><img src="narrow.png"></picture>`,
    )
    assert.deepEqual(urls(result), [address('narrow.png')])
  },
)

test('a picture source whose type the browser cannot show is skipped', BROWSER_TEST, async () => {
  const result = await walkedWith(
    `<picture><source type="image/x-unknown" srcset="wide.png"><img src="narrow.png"></picture>`,
  )
  assert.deepEqual(urls(result), [address('narrow.png')])
})

test('a picture img with no src takes the source image as its src', BROWSER_TEST, async () => {
  const result = await walkedWith(
    `<picture><source srcset="wide.png"><img width="60" height="20"></picture>`,
  )
  assert.deepEqual(named(attributesOf(result)[0] ?? [], 'src'), { resource: address('wide.png') })
})

test(
  'the walk still lists the sources, and the serializer decides about them',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(
      `<picture><source srcset="wide.png"><img src="narrow.png"></picture>`,
    )
    assert.equal(elementsNamed(result, 'source').length, 1)
  },
)

test('sizes alone is left out of an img', BROWSER_TEST, async () => {
  const result = await walkedWith(`<img src="small.png" sizes="100vw">`)
  assert.deepEqual(attributeNames(attributesOf(result)[0] ?? []), ['src'])
})

test('a srcset beside an empty src still gives the chosen image', BROWSER_TEST, async () => {
  const result = await walkedWith(`<img src="" srcset="large.png 1x">`)
  assert.deepEqual(urls(result), [address('large.png')])
  assert.equal(result.resourceRequests[0]?.loaded, true)
})

test(
  'a srcset whose images fail is one failed request for the candidate the browser tried',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(`<img srcset=" , absent.png 1x, absent-2.png 2x">`)
    assert.deepEqual(
      result.resourceRequests.map(({ url, loaded }) => [url, loaded]),
      [[address('absent.png'), false]],
    )
    assert.deepEqual(named(attributesOf(result)[0] ?? [], 'src'), {
      resource: address('absent.png'),
    })
  },
)

test(
  'a picture source whose image fails is a failed request, with or without a src on the img',
  BROWSER_TEST,
  async () => {
    const bare = await walkedWith(`<picture><source srcset="absent.png"><img></picture>`)
    assert.deepEqual(
      bare.resourceRequests.map(({ url, loaded }) => [url, loaded]),
      [[address('absent.png'), false]],
    )
    const withSrc = await walkedWith(
      `<picture><source srcset="absent.png"><img src="narrow.png"></picture>`,
    )
    assert.deepEqual(urls(withSrc), [address('absent.png')])
  },
)

test(
  'a picture img with an empty src still gets the image that the source chose',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(`<picture><source srcset="wide.png"><img src=""></picture>`)
    assert.deepEqual(
      result.resourceRequests.map(({ url, loaded }) => [url, loaded]),
      [[address('wide.png'), true]],
    )
  },
)

test(
  'a srcset with no address does not turn an empty src into a request',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(`<img src="" srcset=" , ">`)
    assert.deepEqual(
      result.resourceRequests.map(({ url, loaded }) => [url, loaded]),
      [[address('plain.html'), false]],
    )
  },
)

test('the srcset of a source is not copied, however long', BROWSER_TEST, async () => {
  const long = 'a'.repeat(5000)
  const result = await walkedWith(
    `<picture><source srcset="${long}.png"><img src="narrow.png"></picture>`,
  )
  assert.deepEqual(attributeNames(attributesOf(result, 'source')[0] ?? []), [])
})

test(
  'an img with the most attributes and no src is refused, not written over the limit',
  BROWSER_TEST,
  async () => {
    const names = Array.from(
      { length: RECORD_LIMITS.attributesPerElement },
      (_, at) => `data-a${at}=""`,
    ).join(' ')
    const attempt = await sessions.pageWorld.evaluate(
      `(async () => { ${SETTLE}; document.body.innerHTML = ${JSON.stringify(`<img srcset="large.png 1x" ${names}>`)}; await settle(); try { await ${hookWalkExpression(HOOK)}; return 'walked' } catch (error) { return error.code ?? String(error) } })()`,
    )
    assert.equal(attempt, 'INVALID_INPUT')
  },
)

test(
  'an img with neither a src nor a srcset and no image is left alone',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(`<img alt="nothing">`)
    assert.deepEqual(attributeNames(attributesOf(result)[0] ?? []), ['alt'])
    assert.deepEqual(result.resourceRequests, [])
  },
)

test('the same chosen image used twice is one request', BROWSER_TEST, async () => {
  const result = await walkedWith(`<img ${BY_WIDTH}><img src="large.png">`)
  assert.deepEqual(urls(result), [address('large.png')])
})

test(
  'a page that replaced String.prototype.slice does not change what is chosen',
  BROWSER_TEST,
  async () => {
    const methods = `const savedSlice = String.prototype.slice
    String.prototype.slice = () => { throw new Error('slice') }`
    const restore = 'String.prototype.slice = savedSlice'
    const result = await walked(
      sessions.pageWorld,
      `document.body.innerHTML = ${JSON.stringify(`<img srcset="absent.png 1x"><img ${BY_WIDTH}>`)}; await settle(); ${methods}`,
      `(async () => { try { return await ${hookWalkExpression(HOOK)} } finally { ${restore} } })()`,
    )
    assert.deepEqual(
      result.resourceRequests.map(({ url }) => url),
      [address('absent.png'), address('large.png')],
    )
  },
)

// The end-to-end tests: the serializer drops the sources, and no file keeps a candidate list.
let folder: string
before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'pm-srcset-'))
}, BROWSER_TEST)
after(async () => {
  await rm(folder, { recursive: true, force: true })
}, BROWSER_TEST)

/** Saves the fixture through the bundle; `hooks` replaces the page's own fetch. */
async function saveFixture(hooks?: string) {
  const server = await startFixtureServer()
  try {
    const url = `${server.origins[0]}/${FIXTURE}/page.html`
    const hook = randomHookName()
    const [result] = (await evaluateInChrome([runExpression(hook, '{}', hooks)], {
      url,
      localOrigins: server.origins,
      earlyScripts: [{ source: installScript('new-document', hook) }],
    })) as [RunResult]
    const path = join(folder, `${hooks === undefined ? 'chosen' : 'planted'}.html`)
    await writeFile(path, bytesOf(result))
    return { server, url, path, result }
  } catch (error) {
    await server.close()
    throw error
  }
}

/** The saved file's boxes and pixels match the live page's, as a fixture's thresholds ask. */
async function assertSameLayout(url: string, origins: Origins, path: string) {
  const boxScores = compareBoxes(
    await readLiveBoxes(url, origins),
    await readSavedBoxes(path),
    FIXTURE_BOX_LIMIT_PX,
  )
  const pixelScores = comparePixels(
    await readLivePixels(url, origins),
    await readSavedPixels(path),
    FIXTURE_PIXEL_TOLERANCE,
  )
  assert.deepEqual(failedScores(boxScores, FIXTURE_BOX_THRESHOLDS), [])
  assert.deepEqual(failedScores(pixelScores, fixturePixelThresholds(FIXTURE)), [])
}

test(
  'the srcset fixture, saved through the bundle, keeps the chosen images and no candidate list',
  SLOW_BROWSER_TEST,
  async () => {
    const { server, url, path, result } = await saveFixture()
    try {
      const fixture = await loadManifest(FIXTURE)
      assert.deepEqual(await checkOffline(path, { engine: 'chromium' }), [])
      assert.equal(result.report.status, 'complete')
      assert.deepEqual(result.report.losses, [])
      assert.deepEqual(
        result.report.resources.map(({ url: resource, outcome }) => [resource, outcome]),
        fixture.routes.page.resources.map((resource) => [
          resource.replace('{{ORIGIN_A}}', server.origins[0]),
          'embedded',
        ]),
      )
      const file = await readFile(path, 'utf8')
      assert.doesNotMatch(file, /srcset|sizes|<source/)
      assert.equal(file.match(/<picture/g)?.length, 1)
      assert.equal(file.match(/<img /g)?.length, 2)

      const live = await readLiveMeasures(url, server.origins)
      assert.deepEqual(
        failedScores(compare(live.text, await readSavedText(path)), FIXTURE_THRESHOLDS),
        [],
      )
      assert.deepEqual(
        failedScores(
          compareResources(live.resources, await readSavedResources(path)),
          FIXTURE_RESOURCE_THRESHOLDS,
        ),
        [],
      )
      await assertSameLayout(url, server.origins, path)
    } finally {
      await server.close()
    }
  },
)

test(
  'planted fault: embedding small.png where Chrome chose large.png fails the resources score',
  SLOW_BROWSER_TEST,
  async () => {
    const wrong = `{ fetchResource: async function* (request) {
      const bytes = Uint8Array.from(atob(${JSON.stringify(small.toString('base64'))}), (c) => c.charCodeAt(0))
      yield { kind: 'resource', handle: request.url, url: request.url, status: 'loaded', via: 'host' }
      yield { kind: 'chunk', handle: request.url, index: 0, data: bytes, last: true }
    } }`
    const { server, url, path } = await saveFixture(wrong)
    try {
      const live = await readLiveMeasures(url, server.origins)
      const scores = compareResources(live.resources, await readSavedResources(path))
      assert.notDeepEqual(failedScores(scores, FIXTURE_RESOURCE_THRESHOLDS), [])
    } finally {
      await server.close()
    }
  },
)
