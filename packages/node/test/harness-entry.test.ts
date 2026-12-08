import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

const PACKAGES = new URL('../../', import.meta.url).pathname

async function sourceFiles(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true, recursive: true })
  return entries
    .filter((entry) => entry.isFile() && /\.(ts|mjs|js)$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
}

// The harness entry holds a launcher that can skip the policy, so only the test harness may use it.
test('no package but the harness imports @packmein/node/harness', async () => {
  const folders = (await readdir(PACKAGES)).filter((name) => name !== 'harness')
  const importers: string[] = []
  for (const name of folders) {
    const files = await sourceFiles(join(PACKAGES, name, 'src')).catch(() => [])
    for (const file of files) {
      if (file.includes('/dist/')) continue
      if ((await readFile(file, 'utf8')).includes('@packmein/node/harness')) importers.push(file)
    }
  }
  assert.deepEqual(importers, [])
})

// Inside the package, only the entry file itself may name the harness module.
test('nothing in @packmein/node but its harness entry imports ./harness', async () => {
  const importers: string[] = []
  for (const file of await sourceFiles(join(PACKAGES, 'node', 'src'))) {
    if (file.endsWith('/harness.ts')) continue
    if (/from ['"]\.{1,2}\/(?:.*\/)?harness(?:\.js)?['"]/.test(await readFile(file, 'utf8'))) {
      importers.push(file)
    }
  }
  assert.deepEqual(importers, [])
})
