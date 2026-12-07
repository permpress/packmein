import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { fixtureAssets } from '../src/assets.ts'
import { FIXTURES_ROOT } from '../src/manifest.ts'

test('every committed image and font is exactly what the code draws', async () => {
  for (const [path, bytes] of Object.entries(fixtureAssets()))
    assert.ok(bytes.equals(await readFile(join(FIXTURES_ROOT, path))), path)
})

test("the lazy fixture's saved file holds exactly the tiles that the code draws", async () => {
  const saved = await readFile(join(FIXTURES_ROOT, 'lazy', 'saved.html'), 'utf8')
  const embedded = [...saved.matchAll(/src="data:image\/png;base64,([^"]+)"/g)].map((match) =>
    Buffer.from(match[1] ?? '', 'base64'),
  )
  const drawn = Object.entries(fixtureAssets())
    .filter(([path]) => path.startsWith('lazy/tile-'))
    .map(([, bytes]) => bytes)
  assert.equal(embedded.length, drawn.length)
  for (const [at, bytes] of embedded.entries())
    assert.ok(bytes.equals(drawn[at] as Buffer), `tile ${at}`)
})
