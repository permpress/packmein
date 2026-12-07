import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { buildScripts } from '../scripts/bundle.mjs'
import { INJECTED_SCRIPT, INSTALL_SCRIPT } from '../src/index.ts'
import { VERSION } from '../src/version.ts'

const generated = new URL('../src/generated/injected.ts', import.meta.url)

test('the committed scripts equal a fresh build', async () => {
  assert.equal(
    await readFile(generated, 'utf8'),
    await buildScripts(),
    'src/generated/injected.ts is stale: run `pnpm --filter @packmein/browser bundle` and commit it',
  )
})

test('the scripts hold no module syntax, no Node name and no path of this machine', () => {
  const scripts: [string, string][] = [
    ['INSTALL_SCRIPT', INSTALL_SCRIPT],
    ['INJECTED_SCRIPT', INJECTED_SCRIPT],
  ]
  for (const [name, script] of scripts) {
    assert.ok(script.length > 1_000, `${name} is empty`)
    assert.doesNotMatch(script, /^\s*(import|export)\s/m, `${name} has module syntax`)
    assert.doesNotMatch(
      script,
      /\brequire\(|["'`]node:[a-z]|\bprocess\.(env|versions|argv)/,
      `${name} names Node`,
    )
    assert.doesNotMatch(script, /\/Users\/|\/home\/|[A-Z]:\\\\/, `${name} holds a local path`)
    assert.doesNotMatch(script, /\/dist\//, `${name} was built from a build, not from source`)
  }
})

test('INJECTED_SCRIPT is one expression and INSTALL_SCRIPT a list of statements', () => {
  assert.match(INJECTED_SCRIPT, /^\(\(\) => \{\n"use strict";/)
  assert.match(INJECTED_SCRIPT, /return injected;\n\}\)\(\)\n$/)
  assert.doesNotThrow(() => new Function(`return ${INJECTED_SCRIPT}`))
  assert.doesNotThrow(() => new Function('PACKMEIN_MODE', 'PACKMEIN_HOOK', INSTALL_SCRIPT))
})

test('the install script holds no serializer or packer', () => {
  assert.doesNotMatch(INSTALL_SCRIPT, /serializeFrame|settleNesting/)
  assert.match(INJECTED_SCRIPT, /serializeFrame/)
})

test('the version in the reports is the version of the package', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(VERSION, manifest.version)
})

test('a namespace object of a bundled module is built from own keys and a descriptor with no prototype', () => {
  for (const script of [INSTALL_SCRIPT, INJECTED_SCRIPT]) {
    assert.doesNotMatch(script, /for \(var name in all\)/)
    if (script.includes('__export')) {
      assert.match(script, /for \(var name of Object\.keys\(all\)\)/)
      assert.match(script, /\{ __proto__: null, get: all\[name\], enumerable: true \}/)
    }
  }
})
