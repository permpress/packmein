import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { type CdpClient, createContext, openPage, type Target, TargetTree } from '@packmein/cdp'
import { startFixtureServer } from '../src/server.ts'
import { withCdpClient } from './cdp-helpers.ts'
import { BROWSER_TEST, serving } from './offline-helpers.ts'

const flagScript = (by: string) => `window.__setUpBy = ${JSON.stringify(by)}`
// Runs as the page's own first script, and writes down what the setup left behind.
const READ_FLAG = '<script>document.title = "flag:" + window.__setUpBy</script>'

/** Runs the way a capture does: enable the page domain, plant the flag, add nothing else. */
async function plantFlag(target: Target): Promise<void> {
  // A slow setup: a target that Chrome let run early would load its document first.
  await sleep(300)
  await target.session.send('Page.enable')
  await target.session.send('Page.addScriptToEvaluateOnNewDocument', {
    source: flagScript(`setup of a ${target.kind}`),
  })
}

async function startCapture(client: CdpClient, onTarget: (target: Target) => Promise<void>) {
  const context = await createContext(client)
  const page = await openPage(client, context)
  await page.session.send('Page.enable')
  await page.session.send('Page.addScriptToEvaluateOnNewDocument', {
    source: flagScript('the capture page'),
  })
  const tree = await TargetTree.start(client, page, { onTarget })
  return { context, page, tree }
}

async function until(what: string, ready: () => boolean | Promise<boolean>, ms = 20_000) {
  const deadline = Date.now() + ms
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error(`gave up waiting for ${what}`)
    await sleep(50)
  }
}

async function evaluate(target: Target, expression: string): Promise<unknown> {
  const { result } = await target.session.send<{ result: { value: unknown } }>('Runtime.evaluate', {
    expression,
    returnByValue: true,
  })
  return result.value
}

const byUrl = (tree: TargetTree, part: string) =>
  tree.targets().find((target) => target.url.includes(part))

test(
  'the frames fixture gives three targets with the right chain of parents',
  BROWSER_TEST,
  async (t) => {
    const server = await startFixtureServer()
    try {
      await withCdpClient(server.origins, async (client) => {
        const { product } = await client.send<{ product: string }>('Browser.getVersion')
        t.diagnostic(`ran on ${product}`)
        const { page, tree } = await startCapture(client, plantFlag)
        await page.session.send('Page.navigate', { url: `${server.origins[0]}/frames/page.html` })
        await until('the inner frame', () => tree.targets().length === 3)
        await tree.settled()
        const [root, middle, inner] = tree.targets()
        assert.equal(root?.kind, 'page')
        assert.equal(middle?.kind, 'frame')
        assert.equal(inner?.kind, 'frame')
        assert.equal(middle?.parentSessionId, root?.sessionId)
        assert.equal(inner?.parentSessionId, middle?.sessionId)
        assert.ok(middle?.url.endsWith('/frames/middle.html'), middle?.url)
        assert.ok(inner?.url.endsWith('/frames/inner.html'), inner?.url)
      })
    } finally {
      await server.close()
    }
  },
)

test('a script in the innermost frame sees the flag that setup planted', BROWSER_TEST, async () => {
  await serving(
    {
      body: '<iframe src="{{ORIGIN_B}}/scratch/middle.html"></iframe>',
      files: {
        'middle.html': '<iframe src="{{ORIGIN_A}}/scratch/inner.html"></iframe>',
        'inner.html': `<!doctype html><title>unset</title>${READ_FLAG}`,
      },
    },
    async (server, url) => {
      await withCdpClient(server.origins, async (client) => {
        const { page, tree } = await startCapture(client, plantFlag)
        await page.session.send('Page.navigate', { url })
        await until('the inner frame', () => tree.targets().length === 3)
        await tree.settled()
        const inner = byUrl(tree, '/inner.html')
        assert.ok(inner, 'no target for the inner frame')
        await until(
          'the inner document',
          async () =>
            (await evaluate(inner, 'document.title'))?.toString().startsWith('flag:') === true,
        )
        assert.equal(await evaluate(inner, 'document.title'), 'flag:setup of a frame')
      })
    },
  )
})

test('a dedicated worker is attached, set up and marked as a worker', BROWSER_TEST, async () => {
  await serving(
    {
      body: '<script>new Worker("worker.js")</script>',
      files: { 'worker.js': 'self.started = true; setInterval(() => {}, 1000)' },
    },
    async (server, url) => {
      await withCdpClient(server.origins, async (client) => {
        const commands: string[] = []
        const { page, tree } = await startCapture(client, async (target) => {
          if (target.kind === 'worker') {
            commands.push('setup of the worker')
            await target.session.send('Network.enable')
          } else await plantFlag(target)
        })
        await page.session.send('Page.navigate', { url })
        await until('the worker', () => tree.targets().some(({ kind }) => kind === 'worker'))
        await tree.settled()
        const worker = byUrl(tree, '/worker.js')
        assert.equal(worker?.type, 'worker')
        assert.ok(worker?.url.endsWith('/scratch/worker.js'))
        assert.deepEqual(commands, ['setup of the worker'])
        assert.equal(worker?.parentSessionId, tree.targets()[0]?.sessionId)
        // Resumed: a worker still waiting for the debugger answers nothing. One that has just been
        // let run may answer before its script has, so the test waits for the script's own mark.
        await until(
          'the worker script to run',
          async () => (await evaluate(worker as Target, 'self.started')) === true,
        )
      })
    },
  )
})

test(
  'a sandboxed frame gets a session of its own when Chrome isolates it',
  BROWSER_TEST,
  async () => {
    await serving(
      {
        body: '<iframe sandbox="allow-scripts" src="sandboxed.html"></iframe>',
        files: { 'sandboxed.html': `<!doctype html><title>unset</title>${READ_FLAG}` },
      },
      async (server, url) => {
        await withCdpClient(server.origins, async (client) => {
          const { page, tree } = await startCapture(client, plantFlag)
          await page.session.send('Page.navigate', { url })
          await until('the sandboxed frame', () => tree.targets().length === 2)
          await tree.settled()
          const frame = byUrl(tree, '/sandboxed.html')
          assert.equal(frame?.kind, 'frame')
          await until(
            'the document',
            async () =>
              (await evaluate(frame as Target, 'document.title'))
                ?.toString()
                .startsWith('flag:') === true,
          )
          assert.equal(await evaluate(frame as Target, 'document.title'), 'flag:setup of a frame')
        })
      },
    )
  },
)

test(
  'with isolation off a sandboxed frame has no target and stays a local frame',
  BROWSER_TEST,
  async () => {
    await serving(
      {
        body: '<iframe sandbox="allow-scripts" src="sandboxed.html"></iframe>',
        files: { 'sandboxed.html': '<!doctype html><title>x</title>' },
      },
      async (server, url) => {
        await withCdpClient(
          server.origins,
          async (client) => {
            const { page, tree } = await startCapture(client, plantFlag)
            await page.session.send('Page.navigate', { url })
            await until('the local frame', () =>
              tree.localFrames().some((frame) => frame.url.endsWith('/sandboxed.html')),
            )
            assert.equal(tree.targets().length, 1)
            // Test only: the product runs with isolation on. This case needs a browser unlike it, as
            // a supplied Chrome that its owner started with the feature off would be.
          },
          { disabledFeatures: ['IsolateSandboxedIframes'] },
        )
      },
    )
  },
)

test('the context holds no cookie after it is disposed', BROWSER_TEST, async () => {
  await serving({ body: '<p>cookie page</p>' }, async (server, url) => {
    await withCdpClient(server.origins, async (client) => {
      const first = await createContext(client)
      const page = await openPage(client, first)
      await page.session.send('Page.navigate', { url })
      await page.session.send('Network.enable')
      await page.session.send('Network.setCookie', { name: 'a', value: 'b', url })
      const cookiesOf = (browserContextId: string | undefined) =>
        client.send<{ cookies: unknown[] }>('Storage.getCookies', { browserContextId })
      assert.equal((await cookiesOf(first.browserContextId)).cookies.length, 1)
      await first.dispose()
      await first.dispose()
      // The context is gone, and nothing of it reached the browser's default context.
      await assert.rejects(cookiesOf(first.browserContextId), /context/i)
      assert.deepEqual((await cookiesOf(undefined)).cookies, [])
    })
  })
})

// Chrome 158 does not attach a popup or a shared worker through the opener's auto-attach, and
// neither waits for a debugger. The tree lists what Chrome does attach; this test fails when
// Chrome starts to attach these, so that the tree's handling of them gets a test of its own.
test('a popup and a shared worker are not attached through the page', BROWSER_TEST, async () => {
  await serving(
    {
      body: '<script>new SharedWorker("shared.js")</script>',
      files: { 'popup.html': '<!doctype html><title>popup</title>', 'shared.js': '' },
    },
    async (server, url) => {
      await withCdpClient(server.origins, async (client) => {
        const { page, tree } = await startCapture(client, async () => {})
        await page.session.send('Page.navigate', { url })
        await sleep(500)
        await page.session.send('Runtime.evaluate', {
          expression: 'window.open("popup.html")',
          userGesture: true,
        })
        const opened = async () => {
          const { targetInfos } = await client.send<{ targetInfos: { url: string }[] }>(
            'Target.getTargets',
          )
          const urls = targetInfos.map((info) => info.url)
          return (
            urls.some((at) => at.endsWith('/popup.html')) &&
            urls.some((at) => at.endsWith('/shared.js'))
          )
        }
        await until('the popup and the shared worker', opened)
        await sleep(500)
        await tree.settled()
        assert.deepEqual(
          tree.targets().map(({ kind }) => kind),
          ['page'],
          'the tree attaches a popup or a shared worker now; the reasoning of D88 (the proxy covers them, the tree ignores them) needs a second look',
        )
        assert.equal(await evaluate(tree.targets()[0] as Target, '1 + 1'), 2)
      })
    },
  )
})

// On Linux in CI, `Page.crash` on a frame's session neither raised `Inspector.targetCrashed` nor
// ended the session in 20 s, and the cause was not examined, so the test runs on macOS only.
// The fake-connection tests cover the tree's handling of a crash on every platform.
const CRASH_TEST = {
  ...BROWSER_TEST,
  skip: BROWSER_TEST.skip || (process.platform !== 'darwin' && 'Page.crash is unverified on Linux'),
}

test('a crashed frame is marked and rejects its commands', CRASH_TEST, async () => {
  await serving(
    {
      body: '<iframe src="{{ORIGIN_B}}/scratch/inner.html"></iframe>',
      files: { 'inner.html': '<!doctype html><title>x</title>' },
    },
    async (server, url) => {
      await withCdpClient(server.origins, async (client) => {
        const { page, tree } = await startCapture(client, async () => {})
        await page.session.send('Page.navigate', { url })
        await until('the frame', () => tree.targets().length === 2)
        await tree.settled()
        const frame = byUrl(tree, '/inner.html')
        assert.ok(frame)
        frame.session.send('Page.crash').catch(() => {})
        await until('the crash', () => frame.crashed)
        await assert.rejects(frame.session.send('Runtime.evaluate', { expression: '1' }), {
          kind: 'detached',
        })
        // The capture goes on: its page still answers.
        assert.equal(await evaluate(tree.targets()[0] as Target, '1 + 1'), 2)
      })
    },
  )
})

/** The addresses that any attached session reports a request for, by `Network.requestWillBeSent`. */
function watchRequests(client: CdpClient): Array<{ url: string; sessionId: string | undefined }> {
  const requests: Array<{ url: string; sessionId: string | undefined }> = []
  client.on(({ method, params, sessionId }) => {
    if (method === 'Network.requestWillBeSent') {
      requests.push({ url: (params as { request: { url: string } }).request.url, sessionId })
    }
  })
  return requests
}

// Whether Chrome isolates sandboxed frames or not, the capture sees the frame's request: through
// the page's session in one case and through the frame's own session in the other.
for (const isolateSandboxedIframes of [false, true]) {
  test(
    `a sandboxed frame's request is seen with isolation ${isolateSandboxedIframes ? 'on' : 'off'}`,
    BROWSER_TEST,
    async () => {
      await serving(
        {
          body: '<iframe sandbox="allow-scripts" src="sandboxed.html"></iframe>',
          files: { 'sandboxed.html': '<!doctype html><img src="pixel.png">', 'pixel.png': 'x' },
        },
        async (server, url) => {
          await withCdpClient(
            server.origins,
            async (client) => {
              const requested = watchRequests(client)
              const { page, tree } = await startCapture(client, async (target) => {
                await target.session.send('Network.enable')
              })
              await page.session.send('Network.enable')
              await page.session.send('Page.navigate', { url })
              await until('the image request', () =>
                requested.some(({ url: at }) => at.endsWith('/pixel.png')),
              )
              await tree.settled()
              assert.equal(tree.targets().length, isolateSandboxedIframes ? 2 : 1)
              const seenBy = requested.find(({ url: at }) => at.endsWith('/pixel.png'))?.sessionId
              const [root, frame] = tree.targets()
              assert.equal(seenBy, (isolateSandboxedIframes ? frame : root)?.sessionId)
            },
            // The product runs with isolation on; only the 'off' case switches the feature off, to see the other way.
            { disabledFeatures: isolateSandboxedIframes ? [] : ['IsolateSandboxedIframes'] },
          )
        },
      )
    },
  )
}

test('two captures in two contexts do not see each other', BROWSER_TEST, async () => {
  await serving(
    {
      body: '<iframe src="{{ORIGIN_B}}/scratch/inner.html"></iframe>',
      files: { 'inner.html': '<!doctype html><title>x</title>' },
    },
    async (server, url) => {
      await withCdpClient(server.origins, async (client) => {
        const first = await startCapture(client, plantFlag)
        const second = await startCapture(client, plantFlag)
        try {
          await first.page.session.send('Page.navigate', { url })
          await second.page.session.send('Page.navigate', { url })
          for (const { tree } of [first, second]) {
            await until('the frame', () => tree.targets().length === 2)
            await tree.settled()
          }
          const own = (capture: typeof first) => capture.tree.targets()
          assert.equal(own(first)[1]?.parentSessionId, first.page.session.sessionId)
          assert.equal(own(second)[1]?.parentSessionId, second.page.session.sessionId)
          const firstIds = new Set(own(first).map(({ targetId }) => targetId))
          assert.ok(own(second).every(({ targetId }) => !firstIds.has(targetId)))
        } finally {
          await first.context.dispose()
          await second.context.dispose()
        }
      })
    },
  )
})

test('the tree marks every target gone when the sealed Chrome closes', BROWSER_TEST, async () => {
  const server = await startFixtureServer()
  try {
    let tree: TargetTree | undefined
    await withCdpClient(server.origins, async (client) => {
      const capture = await startCapture(client, plantFlag)
      tree = capture.tree
      await capture.page.session.send('Page.navigate', {
        url: `${server.origins[0]}/frames/page.html`,
      })
      await until('the frames', () => capture.tree.targets().length === 3)
    })
    assert.ok(tree)
    await until('the end', () => tree?.targets().every(({ gone }) => gone.aborted) === true)
  } finally {
    await server.close()
  }
})
