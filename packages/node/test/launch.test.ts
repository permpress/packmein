import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import fsPromises, { readdir, readFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { connect } from 'node:net'
import { mock, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { launchChrome, MIN_CHROME_MAJOR } from '../src/index.ts'
import { launchChromeVia, requireSandboxableUser } from '../src/launch.ts'
import { fakeChrome, isAlive, readInfo, withScratch } from './fake-chrome.ts'

const NO_BROWSER = { code: 'NO_BROWSER' }

async function untilDead(pid: number): Promise<void> {
  for (let tries = 0; isAlive(pid) && tries < 100; tries += 1) await sleep(50)
}

test('a Chrome below the floor is refused, naming both versions, and is never started', async () => {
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
    await assert.rejects(launchChrome({ browser: chrome.path, launchMs: 3000 }), NO_BROWSER)
    const pid = Number(await readFile(chrome.pidFile, 'utf8'))
    const helper = Number(await readFile(chrome.helperPidFile, 'utf8'))
    assert.equal(isAlive(pid), false)
    assert.equal(isAlive(helper), false)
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
    { launchMs: 3_000_000_000 },
    { browser: 42 },
    null,
    { maxMessageBytes: -1 },
    { noSandbox: 'yes' },
    { allowPrivateNetwork: 'yes' },
    { allowPrivateNetwork: 1 },
  ]) {
    await assert.rejects(launchChrome(options as never), { code: 'INVALID_INPUT' })
  }
})

test('a launch is safe, answers, and close leaves no process and no profile', async () => {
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

async function preferencesOf(profileHome: string) {
  const [profile = ''] = await readdir(profileHome)
  return JSON.parse(await readFile(`${profileHome}/${profile}/Default/Preferences`, 'utf8'))
}

test("cookies: 'off' writes the cookie preference next to the others before Chrome starts", async () => {
  await withScratch(async ({ scratch, profileHome }) => {
    const chrome = await fakeChrome(scratch)
    const launched = await launchChrome({ browser: chrome.path, cookies: 'off' })
    const preferences = await preferencesOf(profileHome)
    assert.equal(preferences.profile.default_content_setting_values.cookies, 2)
    assert.equal(preferences.safebrowsing.enabled, false, 'the launcher keeps its own keys')
    await launched.close()
  })
})

test('the default starts with no cookie preference', async () => {
  await withScratch(async ({ scratch, profileHome }) => {
    const chrome = await fakeChrome(scratch)
    const launched = await launchChrome({ browser: chrome.path })
    assert.equal((await preferencesOf(profileHome)).profile, undefined)
    await launched.close()
  })
})

test('a cookie file, a profile and a bad value are refused before anything starts', async () => {
  await withScratch(async ({ scratch, profileHome }) => {
    const chrome = await fakeChrome(scratch)
    const refusals = [
      [{ file: '/tmp/c.json' }, 'UNSUPPORTED_OPTION'],
      [{ profile: '/tmp/p' }, 'UNSUPPORTED_OPTION'],
      ['on', 'INVALID_INPUT'],
      [null, 'INVALID_INPUT'],
    ] as const
    for (const [cookies, code] of refusals) {
      await assert.rejects(launchChrome({ browser: chrome.path, cookies } as never), { code })
    }
    assert.equal(existsSync(chrome.startedMarker), false)
    assert.deepEqual(await readdir(profileHome), [])
  })
})

// Node's builtin modules keep named exports in step with the object only on request, and Bun does not
// follow that rule, so the failure is made on Node alone.
test('a preference file that cannot be written is NO_BROWSER with the reason, and nothing starts', {
  skip: 'Bun' in globalThis,
}, async () => {
  await withScratch(async ({ scratch, profileHome }) => {
    const chrome = await fakeChrome(scratch)
    const failing = mock.method(fsPromises, 'writeFile', async () => {
      throw new Error('disk is full')
    })
    syncBuiltinESMExports()
    try {
      await assert.rejects(
        launchChrome({ browser: chrome.path, cookies: 'off' }),
        (error: Error) => {
          assert.equal((error as { code?: string }).code, 'NO_BROWSER')
          assert.match(error.message, /disk is full/)
          return true
        },
      )
    } finally {
      failing.mock.restore()
      syncBuiltinESMExports()
    }
    assert.equal(existsSync(chrome.startedMarker), false)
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

test('a browser that reports another major than --version is refused', async () => {
  await withScratch(async ({ scratch, profileHome }) => {
    const chrome = await fakeChrome(scratch, { product: 'Chrome/120.0.1.2' })
    await assert.rejects(launchChrome({ browser: chrome.path }), /Chrome\/120.*not version 158/)
    assert.deepEqual(await readdir(profileHome), [])
  })
})

test('two close calls at once end the browser once and both settle', async () => {
  await withScratch(async ({ scratch, profileHome }) => {
    const chrome = await fakeChrome(scratch)
    const launched = await launchChrome({ browser: chrome.path })
    const { helper } = await readInfo(profileHome)
    const pid = Number(await readFile(chrome.pidFile, 'utf8'))
    await Promise.all([launched.close(), launched.close()])
    assert.equal(isAlive(pid), false)
    assert.equal(isAlive(helper), false)
    assert.deepEqual(await readdir(profileHome), [])
  })
})

async function acceptsConnections(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1')
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })
}

function proxyPortOf(args: string[]): number {
  const flag = args.find((arg) => arg.startsWith('--proxy-server='))
  return Number(/^--proxy-server=socks5:\/\/127\.0\.0\.1:(\d+)$/.exec(flag ?? '')?.[1])
}

test('Chrome is pointed at a proxy that lives as long as the browser', async () => {
  await withScratch(async ({ scratch, profileHome }) => {
    const chrome = await fakeChrome(scratch)
    const launched = await launchChrome({ browser: chrome.path })
    const { args } = await readInfo(profileHome)
    const port = proxyPortOf(args)
    assert.ok(port > 0)
    assert.equal(await acceptsConnections(port), true)
    for (const wanted of [
      '--proxy-bypass-list=<-loopback>',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    ]) {
      assert.ok(args.includes(wanted), wanted)
    }
    assert.deepEqual(launched.refused(), [])
    await launched.close()
    assert.equal(await acceptsConnections(port), false)
  })
})

test("the browser keeps Chrome's sandboxed-frame isolation on", async () => {
  await withScratch(async ({ scratch, profileHome }) => {
    const chrome = await fakeChrome(scratch)
    const launched = await launchChrome({ browser: chrome.path })
    const { args } = await readInfo(profileHome)
    const disabled = args.find((arg) => arg.startsWith('--disable-features='))
    assert.ok(disabled)
    assert.doesNotMatch(disabled, /IsolateSandboxedIframes/)
    await launched.close()
  })
})

test('the proxy of a launch that fails stops with it, and none starts for a browser below the floor', async () => {
  await withScratch(async ({ scratch }) => {
    let started = 0
    let stopped = 0
    const route = async () => {
      started += 1
      return {
        proxyPort: 9,
        refused: () => [],
        stop: async () => {
          stopped += 1
        },
      }
    }
    const old = await fakeChrome(scratch, { versionOutput: 'Chromium 120.0.6099.109' })
    await assert.rejects(launchChromeVia({ browser: old.path }, route), NO_BROWSER)
    assert.equal(started, 0)
    const broken = await fakeChrome(scratch, { behaviour: 'exit-at-once' })
    await assert.rejects(launchChromeVia({ browser: broken.path }, route), NO_BROWSER)
    assert.deepEqual([started, stopped], [1, 1])
    const fine = await fakeChrome(scratch)
    const launched = await launchChromeVia({ browser: fine.path }, route, {
      disabledFeatures: ['IsolateSandboxedIframes'],
    })
    assert.equal(stopped, 1)
    await launched.close()
    await launched.close()
    assert.deepEqual([started, stopped], [2, 2])
  })
})

test('a route that cannot start leaves no profile and no browser', async () => {
  await withScratch(async ({ scratch, profileHome }) => {
    const chrome = await fakeChrome(scratch)
    const failing = async () => {
      throw new Error('no proxy today')
    }
    await assert.rejects(launchChromeVia({ browser: chrome.path }, failing), /no proxy today/)
    assert.equal(existsSync(chrome.startedMarker), false)
    assert.deepEqual(await readdir(profileHome), [])
  })
})

test('the proxy stops when Chrome crashes, before close is called', async () => {
  await withScratch(async ({ scratch, profileHome }) => {
    const chrome = await fakeChrome(scratch, { behaviour: 'answer-then-crash' })
    const launched = await launchChrome({ browser: chrome.path })
    const port = proxyPortOf((await readInfo(profileHome)).args)
    await untilDead(Number(await readFile(chrome.pidFile, 'utf8')))
    for (let tries = 0; tries < 100 && (await acceptsConnections(port)); tries += 1) await sleep(50)
    assert.equal(await acceptsConnections(port), false)
    await launched.close()
  })
})

test('a route with an unusable port is refused before Chrome starts, and a test may switch off only frame isolation', async () => {
  await withScratch(async ({ scratch }) => {
    const chrome = await fakeChrome(scratch)
    let stopped = 0
    const route = (proxyPort: number) => async () => ({
      proxyPort,
      refused: () => [],
      stop: async () => {
        stopped += 1
      },
    })
    for (const port of [0, 70_000, 1.5, Number.NaN]) {
      await assert.rejects(launchChromeVia({ browser: chrome.path }, route(port)), {
        code: 'INVALID_INPUT',
      })
    }
    assert.equal(stopped, 4)
    assert.equal(existsSync(chrome.startedMarker), false)
    await assert.rejects(
      launchChromeVia({ browser: chrome.path }, route(9), {
        disabledFeatures: ['SitePerProcess'] as never,
      }),
      { code: 'INVALID_INPUT' },
    )
  })
})
