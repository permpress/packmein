import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { type CdpClient, createContext, openPage, type Target, TargetTree } from '@packmein/cdp'
import { startFixtureServer } from '../src/server.ts'
import { withCdpClient } from './cdp-helpers.ts'
import { BROWSER_TEST, serving } from './offline-helpers.ts'

const FLAG_SCRIPT = 'window.__setUpBy = "setup"'
// Runs as the page's own first script, and writes down what the setup left behind.
const READ_FLAG = '<script>document.title = String(window.__setUpBy)</script>'

/** Runs the way a capture does: enable the page domain, plant the flag, add nothing else. */
async function plantFlag(target: Target): Promise<void> {
  await target.session.send('Page.enable')
  await target.session.send('Page.addScriptToEvaluateOnNewDocument', { source: FLAG_SCRIPT })
}

async function startCapture(client: CdpClient, onTarget: (target: Target) => Promise<void>) {
  const context = await createContext(client)
  const page = await openPage(client, context)
  await page.session.send('Page.enable')
  await page.session.send('Page.addScriptToEvaluateOnNewDocument', { source: FLAG_SCRIPT })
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
  'the frames fixture gives three targets, each set up before its first script',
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
          async () => (await evaluate(inner, 'document.title')) !== 'unset',
        )
        assert.equal(await evaluate(inner, 'document.title'), 'setup')
      })
    },
  )
})

test('a dedicated worker is attached, set up and marked as a worker', BROWSER_TEST, async () => {
  await serving(
    {
      body: '<script>new Worker("worker.js")</script>',
      files: { 'worker.js': 'setInterval(() => {}, 1000)' },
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
        await withCdpClient(
          server.origins,
          async (client) => {
            const { page, tree } = await startCapture(client, plantFlag)
            await page.session.send('Page.navigate', { url })
            await until('the sandboxed frame', () => tree.targets().length === 2)
            await tree.settled()
            const frame = byUrl(tree, '/sandboxed.html')
            assert.equal(frame?.kind, 'frame')
            await until(
              'the document',
              async () => (await evaluate(frame as Target, 'document.title')) !== 'unset',
            )
            assert.equal(await evaluate(frame as Target, 'document.title'), 'setup')
          },
          { isolateSandboxedIframes: true },
        )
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
        await withCdpClient(server.origins, async (client) => {
          const { page, tree } = await startCapture(client, plantFlag)
          await page.session.send('Page.navigate', { url })
          await until('the local frame', () =>
            tree.localFrames().some((frame) => frame.url.endsWith('/sandboxed.html')),
          )
          assert.equal(tree.targets().length, 1)
        })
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
      const own = await page.session.send<{ cookies: unknown[] }>('Network.getCookies', {
        urls: [url],
      })
      assert.equal(own.cookies.length, 1)
      await first.dispose()
      await first.dispose()
      await assert.rejects(
        client.send('Storage.getCookies', { browserContextId: first.browserContextId }),
        /context/i,
      )
      const second = await createContext(client)
      const fresh = await openPage(client, second)
      await fresh.session.send('Network.enable')
      const after = await fresh.session.send<{ cookies: unknown[] }>('Network.getCookies', {
        urls: [url],
      })
      assert.deepEqual(after.cookies, [])
      await second.dispose()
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
        const setUp: string[] = []
        const { page, tree } = await startCapture(client, async (target) => {
          setUp.push(target.kind)
        })
        await page.session.send('Page.navigate', { url })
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
        )
        assert.deepEqual(setUp, [])
        assert.equal(await evaluate(tree.targets()[0] as Target, '1 + 1'), 2)
      })
    },
  )
})

test('a crashed frame is marked and rejects its commands', BROWSER_TEST, async () => {
  await serving(
    {
      body: '<iframe src="{{ORIGIN_B}}/scratch/inner.html"></iframe>',
      files: { 'inner.html': '<!doctype html><title>x</title>' },
    },
    async (server, url) => {
      await withCdpClient(server.origins, async (client) => {
        const { page, tree } = await startCapture(client, async (target) => {
          await target.session.send('Inspector.enable')
        })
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
      })
    },
  )
})

/** The addresses that any attached session reports a request for, by `Network.requestWillBeSent`. */
function watchRequests(client: CdpClient): string[] {
  const urls: string[] = []
  client.on(({ method, params }) => {
    if (method === 'Network.requestWillBeSent') {
      urls.push((params as { request: { url: string } }).request.url)
    }
  })
  return urls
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
                requested.some((at) => at.endsWith('/pixel.png')),
              )
              await tree.settled()
              assert.equal(tree.targets().length, isolateSandboxedIframes ? 2 : 1)
            },
            { isolateSandboxedIframes },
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
        await first.page.session.send('Page.navigate', { url })
        await until('the frame', () => first.tree.targets().length === 2)
        await sleep(500)
        assert.equal(second.tree.targets().length, 1)
        await first.context.dispose()
        await second.context.dispose()
      })
    },
  )
})
