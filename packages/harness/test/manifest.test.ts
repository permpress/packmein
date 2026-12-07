import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  type Expectation,
  fillOrigins,
  loadFixtures,
  loadManifest,
  ROUTES,
} from '../src/manifest.ts'

const expectation = () => ({
  text: ['Hello'],
  resources: ['{{ORIGIN_B}}/sample/a.png'],
  losses: [],
})
const manifest = () => ({
  entry: 'page.html',
  routes: { page: expectation(), chrome: expectation(), static: expectation() },
})

async function withFixture(
  content: string | undefined,
  run: (root: string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'harness-'))
  try {
    await mkdir(join(root, 'sample'))
    await writeFile(join(root, 'sample', 'page.html'), 'Hello')
    await writeFile(join(root, 'sample', 'a.png'), 'not really an image')
    if (content !== undefined) await writeFile(join(root, 'sample', 'fixture.json'), content)
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const rejects = (content: string | undefined, problem: RegExp) =>
  withFixture(content, async (root) => {
    for (const load of [() => loadManifest('sample', root), () => loadFixtures(root)])
      await assert.rejects(load, (error: Error) => {
        assert.match(error.message, /^fixture "sample": /)
        assert.match(error.message, problem)
        return true
      })
  })

test('every committed manifest loads and covers every route', async () => {
  for (const fixture of await loadFixtures()) {
    assert.deepEqual(Object.keys(fixture.routes), [...ROUTES])
    assert.ok(fixture.routes.chrome.text.length > 0, fixture.name)
  }
})

test('a valid manifest loads with its fixture name', () =>
  withFixture(JSON.stringify(manifest()), async (root) => {
    assert.deepEqual(await loadManifest('sample', root), { name: 'sample', ...manifest() })
  }))

test('an options object is kept, and anything else in its place fails', async () => {
  const options = { limits: { resourceBytes: 100 } }
  await withFixture(JSON.stringify({ ...manifest(), options }), async (root) => {
    assert.deepEqual((await loadManifest('sample', root)).options, options)
  })
  for (const bad of [null, [], 'limits', 3])
    await rejects(JSON.stringify({ ...manifest(), options: bad }), /options must be an object/)
})

test('a missing field fails, naming the fixture', async () => {
  const { entry, routes } = manifest()
  await rejects(JSON.stringify({ routes }), /the manifest is missing the field "entry"/)
  await rejects(JSON.stringify({ entry }), /the manifest is missing the field "routes"/)
  const { static: _, ...two } = routes
  await rejects(JSON.stringify({ entry, routes: two }), /routes is missing the field "static"/)
  const page = { text: [], resources: [] }
  await rejects(
    JSON.stringify({ entry, routes: { ...routes, page } }),
    /routes\.page is missing the field "losses"/,
  )
})

test('an unknown field fails, naming the fixture', async () => {
  const { entry, routes } = manifest()
  await rejects(JSON.stringify({ ...manifest(), extra: 1 }), /unknown field "extra"/)
  await rejects(
    JSON.stringify({ entry, routes: { ...routes, fax: expectation() } }),
    /routes has an unknown field "fax"/,
  )
  const chrome = { ...expectation(), pixels: [] }
  await rejects(
    JSON.stringify({ entry, routes: { ...routes, chrome } }),
    /routes\.chrome has an unknown field "pixels"/,
  )
})

test('a value of the wrong kind fails, naming the fixture', async () => {
  const { routes } = manifest()
  await rejects('[]', /the manifest must be an object/)
  await rejects('null', /the manifest must be an object/)
  await rejects(JSON.stringify({ ...manifest(), routes: 'all' }), /routes must be an object/)
  for (const entry of [3, 'absent.html', '../sample/page.html', ''])
    await rejects(JSON.stringify({ entry, routes }), /is not a file in the fixture folder/)
  for (const text of ['Hello', [1], ['']]) {
    const page = { ...expectation(), text }
    await rejects(
      JSON.stringify({ ...manifest(), routes: { ...routes, page } }),
      /routes\.page\.text must be a list of non-empty strings/,
    )
  }
  const page = { ...expectation(), resources: ['https://example.com/a.png'] }
  await rejects(
    JSON.stringify({ ...manifest(), routes: { ...routes, page } }),
    /must start with an origin placeholder/,
  )
})

const withPage = (change: Partial<Expectation>): string => {
  const { entry, routes } = manifest()
  return JSON.stringify({ entry, routes: { ...routes, page: { ...expectation(), ...change } } })
}

test('an entry that is not an .html file fails', async () => {
  const { routes } = manifest()
  await rejects(JSON.stringify({ entry: 'a.png', routes }), /entry "a\.png" is not an \.html file/)
})

test('a resource that is not a served file fails', async () => {
  for (const path of [
    'sample/absent.png',
    'unknown/a.png',
    'sample',
    'sample/./a.png',
    'sample/../sample/a.png',
    'sample/%2e%2e/sample/a.png',
    'sample/%zz',
  ])
    await rejects(withPage({ resources: [`{{ORIGIN_A}}/${path}`] }), /is not a served file/)
})

test('an encoded address or a query still names its file', () =>
  withFixture(withPage({ resources: ['{{ORIGIN_A}}/sample/%61.png?v=1'] }), async (root) => {
    await loadManifest('sample', root)
  }))

test('a repeated entry in a list fails', async () => {
  const resource = '{{ORIGIN_B}}/sample/a.png'
  await rejects(withPage({ text: ['Hello', 'Hello'] }), /routes\.page\.text lists "Hello" twice/)
  await rejects(withPage({ resources: [resource, resource] }), /resources lists ".*a\.png" twice/)
  await rejects(withPage({ losses: ['gone', 'gone'] }), /routes\.page\.losses lists "gone" twice/)
  for (const spelling of ['{{ORIGIN_B}}/sample/%61.png', `${resource}?v=1`])
    await rejects(withPage({ resources: [resource, spelling] }), /twice/)
})

test('broken JSON or no manifest fails, naming the fixture', async () => {
  await rejects('{', /JSON/i)
  await rejects(undefined, /fixture\.json|ENOENT/)
})

test('origins replace their placeholders', () => {
  assert.equal(fillOrigins('{{ORIGIN_A}}/x {{ORIGIN_B}}/y', ['one', 'two']), 'one/x two/y')
})
