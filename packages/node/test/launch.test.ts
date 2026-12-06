import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { launchChrome, MIN_CHROME_MAJOR } from '../src/index.ts'
import { requireSandboxableUser } from '../src/launch.ts'
import { fakeChrome, isAlive, readInfo, withScratch } from './fake-chrome.ts'

const NO_BROWSER = { code: 'NO_BROWSER' }

async function untilDead(pid: number): Promise<void> {
  for (let tries = 0; isAlive(pid) && tries < 100; tries += 1) await sleep(50)
}

test('a Chrome below the floor is refused by both versions and is never started', async () => {
  await withScratch(async ({ scratch, profileHome }) => {
    const chrome = await fakeChrome(scratch, { versionOutput: 'Chromium 120.0.6099.109' })
    await assert.rejects(launchChrome({ browser: chrome.path }), (error: Error) => {
      assert.equal((error as { code?: string }).code, 'NO_BROWSER')
      assert.match(error.message, new RegExp(`120.0.6099.109.*${MIN_CHROME_MAJOR}`))
      return true
    })
    assert.equal(existsSync(chrome.startedMarker), false)
    assert.deepEqual(await readdir(profileHome), [])
  })
})

test('a browser that exits at once gives NO_BROWSER with its error output, and no profile stays', async () => {
  await withScratch(async ({ scratch, profileHome }) => {
    const chrome = await fakeChrome(scratch, {
      behaviour: 'exit-at-once',
      errorText: 'GPU on fire',
    })
    await assert.rejects(launchChrome({ browser: chrome.path }), (error: Error) => {
      assert.equal((error as { code?: string }).code, 'NO_BROWSER')
      assert.match(error.message, /GPU on fire/)
      return true
    })
    assert.deepEqual(await readdir(profileHome), [])
  })
})

test('a browser that mentions its sandbox is pointed to the noSandbox option', async () => {
  await withScratch(async ({ scratch }) => {
    const errorText = 'Running as root without --no-sandbox is not supported.'
    const chrome = await fakeChrome(scratch, { behaviour: 'exit-at-once', errorText })
    await assert.rejects(launchChrome({ browser: chrome.path }), /noSandbox: true/)
  })
})

test('a browser that never answers fails after launchMs, its group is killed and no profile stays', async () => {
  await withScratch(async ({ scratch, profileHome }) => {
    const chrome = await fakeChrome(scratch, { behaviour: 'silent' })
    await assert.rejects(launchChrome({ browser: chrome.path, launchMs: 600 }), NO_BROWSER)
    const pid = Number(await readFile(chrome.pidFile, 'utf8'))
    assert.equal(isAlive(pid), false)
    assert.deepEqual(await readdir(profileHome), [])
  })
})

test('root on Linux without noSandbox is NO_BROWSER naming the option', () => {
  assert.throws(() => requireSandboxableUser(false, 'linux', 0), /noSandbox: true/)
  assert.throws(() => requireSandboxableUser(false, 'linux', 0), NO_BROWSER)
  requireSandboxableUser(true, 'linux', 0)
  requireSandboxableUser(false, 'linux', 1000)
  requireSandboxableUser(false, 'darwin', 0)
})

test('bad options are INVALID_INPUT', async () => {
  for (const options of [
    { launchMs: 0 },
    { launchMs: 1.5 },
    { maxMessageBytes: -1 },
    { noSandbox: 'yes' },
  ]) {
    await assert.rejects(launchChrome(options as never), { code: 'INVALID_INPUT' })
  }
})

test('a launch starts Chrome safely, answers, and close leaves no process and no profile', async () => {
  await withScratch(async ({ scratch, profileHome }) => {
    const chrome = await fakeChrome(scratch)
    process.env.HTTPS_PROXY = 'http://proxy.invalid'
    process.env.PACKMEIN_TOKEN = 'secret'
    let launched: Awaited<ReturnType<typeof launchChrome>>
    try {
      launched = await launchChrome({ browser: chrome.path })
    } finally {
      delete process.env.HTTPS_PROXY
      delete process.env.PACKMEIN_TOKEN
    }
    const info = await readInfo(profileHome)
    const [profile = ''] = await readdir(profileHome)
    assert.equal(launched.version.major, 158)

    const userDataDir = info.args.find((arg) => arg.startsWith('--user-data-dir='))
    assert.equal(userDataDir, `--user-data-dir=${profileHome}/${profile}`)
    for (const wanted of [
      '--headless=new',
      '--remote-debugging-pipe',
      '--disable-quic',
      '--gaia-url=http://127.0.0.1:9',
    ]) {
      assert.ok(info.args.includes(wanted), wanted)
    }
    assert.ok(!info.args.includes('--no-sandbox'))
    assert.equal(info.args.at(-1), 'about:blank')
    for (const secret of ['HTTPS_PROXY', 'PACKMEIN_TOKEN']) assert.ok(!(secret in info.env), secret)
    assert.equal(info.env.HOME, `${profileHome}/${profile}`)
    const preferences = JSON.parse(
      await readFile(`${profileHome}/${profile}/Default/Preferences`, 'utf8'),
    )
    assert.equal(preferences.safebrowsing.enabled, false)
    assert.ok(isAlive(info.helper))

    await launched.close()
    await launched.close()
    assert.equal(isAlive(info.helper), false)
    assert.equal(isAlive(Number(await readFile(chrome.pidFile, 'utf8'))), false)
    assert.deepEqual(await readdir(profileHome), [])
  })
})

test('noSandbox adds --no-sandbox, and only then', async () => {
  await withScratch(async ({ scratch, profileHome }) => {
    const chrome = await fakeChrome(scratch)
    const launched = await launchChrome({ browser: chrome.path, noSandbox: true })
    assert.ok((await readInfo(profileHome)).args.includes('--no-sandbox'))
    await launched.close()
  })
})

test('close after Chrome crashed is quiet and cleans up', async () => {
  await withScratch(async ({ scratch, profileHome }) => {
    const chrome = await fakeChrome(scratch, { behaviour: 'answer-then-crash' })
    const launched = await launchChrome({ browser: chrome.path })
    const { helper } = await readInfo(profileHome)
    await untilDead(Number(await readFile(chrome.pidFile, 'utf8')))
    await launched.close()
    await launched.close()
    await untilDead(helper)
    assert.equal(isAlive(helper), false)
    assert.deepEqual(await readdir(profileHome), [])
  })
})
