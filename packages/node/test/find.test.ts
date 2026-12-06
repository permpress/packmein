import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { candidateBrowserPaths, findChrome } from '../src/find.ts'
import { chromeVersion, parseVersionLine } from '../src/version.ts'
import { isAlive } from './fake-chrome.ts'

async function withFolder(use: (folder: string) => Promise<void>): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), 'pm-find-'))
  try {
    await use(folder)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

async function script(path: string, body: string): Promise<string> {
  await writeFile(path, `#!/bin/sh\n${body}\n`)
  await chmod(path, 0o755)
  return path
}

const NO_BROWSER = { code: 'NO_BROWSER' }

test('a named browser that does not exist is NO_BROWSER and names the path', async () => {
  await assert.rejects(findChrome({ browser: '/nonexistent/chrome' }), (error: Error) => {
    assert.equal((error as { code?: string }).code, 'NO_BROWSER')
    assert.match(error.message, /\/nonexistent\/chrome/)
    return true
  })
})

test('a named browser that is not executable is NO_BROWSER', async () => {
  await withFolder(async (folder) => {
    const file = join(folder, 'chrome')
    await writeFile(file, 'text')
    await chmod(file, 0o644)
    await assert.rejects(findChrome({ browser: file }), NO_BROWSER)
  })
})

test('a named folder is not a browser', async () => {
  await withFolder(async (folder) => {
    await assert.rejects(findChrome({ browser: folder }), NO_BROWSER)
  })
})

test('a browser option that is not a path is INVALID_INPUT', async () => {
  for (const browser of ['', 7, {}]) {
    await assert.rejects(findChrome({ browser: browser as string }), { code: 'INVALID_INPUT' })
  }
})

test('no browser anywhere lists every place that was searched', async () => {
  const places = ['/nowhere/one', '/nowhere/two']
  await assert.rejects(findChrome({}, places), (error: Error) => {
    assert.equal((error as { code?: string }).code, 'NO_BROWSER')
    for (const place of places) assert.match(error.message, new RegExp(place))
    assert.match(error.message, /browser option/)
    return true
  })
})

test('the first place that holds an executable wins', async () => {
  await withFolder(async (folder) => {
    const first = await script(join(folder, 'first'), 'true')
    const second = await script(join(folder, 'second'), 'true')
    assert.equal(await findChrome({}, [join(folder, 'missing'), first, second]), first)
  })
})

test('the search covers the macOS applications, the path and the fixed Linux folders', () => {
  const places = candidateBrowserPaths('/custom/bin:/usr/bin')
  assert.ok(places.includes('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'))
  assert.ok(places.includes('/Applications/Chromium.app/Contents/MacOS/Chromium'))
  assert.ok(places.includes('/custom/bin/chromium-browser'))
  assert.ok(places.includes('/snap/bin/google-chrome-stable'))
  assert.equal(places.filter((place) => place === '/usr/bin/chromium').length, 1)
})

test('--version output is read as a Chromium version, or refused', () => {
  assert.deepEqual(parseVersionLine('Google Chrome 158.0.8127.108 \n'), {
    name: 'Google Chrome',
    major: 158,
    full: '158.0.8127.108',
  })
  assert.equal(parseVersionLine('Chromium 120.0.6099.109 built on Debian')?.major, 120)
  for (const output of ['', 'hello', 'Chrome 158.0', 'GNU bash, version 5.2.15(1)']) {
    assert.equal(parseVersionLine(output), undefined, output)
  }
})

test('a file that prints something else is "not a Chromium browser"', async () => {
  await withFolder(async (folder) => {
    const path = await script(join(folder, 'other'), 'echo hello')
    await assert.rejects(chromeVersion(path), (error: Error) => {
      assert.equal((error as { code?: string }).code, 'NO_BROWSER')
      assert.match(error.message, /not a Chromium browser/)
      return true
    })
  })
})

test('a file that fails on --version is NO_BROWSER', async () => {
  await withFolder(async (folder) => {
    const path = await script(join(folder, 'broken'), 'exit 2')
    await assert.rejects(chromeVersion(path), NO_BROWSER)
  })
})

test('--version runs without the caller secrets', async () => {
  await withFolder(async (folder) => {
    const seen = join(folder, 'seen')
    const path = await script(
      join(folder, 'env'),
      `echo "token=$TOKEN_FOR_TEST" > ${seen}\necho "Chromium 158.0.1.2"`,
    )
    process.env.TOKEN_FOR_TEST = 'secret'
    try {
      await chromeVersion(path)
    } finally {
      delete process.env.TOKEN_FOR_TEST
    }
    assert.equal((await readFile(seen, 'utf8')).trim(), 'token=')
  })
})

test('a hung --version is ended with its forked children', async () => {
  await withFolder(async (folder) => {
    const childPid = join(folder, 'child-pid')
    const path = await script(join(folder, 'hang'), `sleep 300 &\necho $! > ${childPid}\nsleep 300`)
    const started = Date.now()
    await assert.rejects(chromeVersion(path, 500), NO_BROWSER)
    assert.ok(Date.now() - started < 5000)
    const forked = Number(await readFile(childPid, 'utf8'))
    for (let tries = 0; tries < 40 && isAlive(forked); tries += 1) await sleep(50)
    assert.equal(isAlive(forked), false)
  })
})

test('relative PATH entries are not searched, and a named browser is made absolute', async () => {
  assert.ok(!candidateBrowserPaths('.:bin::/usr/bin').some((place) => !place.startsWith('/')))
  await withFolder(async (folder) => {
    const path = await script(join(folder, 'chrome'), 'true')
    assert.equal(await findChrome({ browser: relative(process.cwd(), path) }), path)
  })
})

test('options that are not an object are INVALID_INPUT', async () => {
  await assert.rejects(findChrome(null as never), { code: 'INVALID_INPUT' })
})
