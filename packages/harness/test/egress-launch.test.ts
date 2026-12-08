// The egress policy in a real Chrome started by the product's launcher: the frames fixture loads
// only with the option, a refused navigation is named from the proxy's log, a refused subresource
// is `blocked`, and metadata addresses and restricted ports behave as decided.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createByteFetcher, navigate } from '@packmein/cdp'
import { blockedFrom } from '@packmein/node'
import { startFixtureServer } from '../src/server.ts'
import type { Tab } from './cdp-helpers.ts'
import { inEgressTab, withEgressSite, withProductChrome } from './egress-chrome.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import { PIXEL, type SiteFile } from './request-site.ts'
import { withinLimit } from './step-limit.ts'

const html = (body: string): SiteFile => ({
  body: `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">${body}`,
})

/** Starts a navigation and says how it ended: Chrome's `errorText`, and when it began and ended. */
async function navigateRaw(tab: Tab, url: string) {
  const startedAt = Date.now()
  const answer = await withinLimit(
    `navigating to ${url}`,
    60_000,
    tab.page.session.send<{ errorText?: string }>('Page.navigate', { url }),
  )
  return { url, errorText: answer.errorText ?? '', startedAt, endedAt: Date.now() }
}

async function until(what: string, isReady: () => boolean) {
  const giveUpAt = Date.now() + 20_000
  for (; !isReady(); await sleep(50)) {
    if (Date.now() > giveUpAt) throw new Error(`gave up waiting for ${what}`)
  }
}

const blockedMessage = (host: string, range: string) =>
  `${host} is in a blocked address range (${range})`

test(
  'with allowPrivateNetwork the frames fixture loads in three targets',
  BROWSER_TEST,
  async () => {
    const server = await startFixtureServer()
    try {
      await withProductChrome({ allowPrivateNetwork: true }, (client, launched) =>
        inEgressTab(client, async (tab) => {
          const answer = await navigateRaw(tab, `${server.origins[0]}/frames/page.html`)
          assert.equal(answer.errorText, '')
          await until('the inner frame', () => tab.tree.targets().length === 3)
          assert.deepEqual(launched.refused(), [])
        }),
      )
    } finally {
      await server.close()
    }
  },
)

test(
  'without it the same navigation is BLOCKED_ADDRESS, named from the proxy log',
  BROWSER_TEST,
  async () => {
    const server = await startFixtureServer()
    try {
      await withProductChrome({}, (client, launched) =>
        inEgressTab(client, async (tab) => {
          const failure = await navigateRaw(
            tab,
            `${server.origins[0]}/frames/page.html?token=secret`,
          )
          assert.notEqual(failure.errorText, '')
          const error = blockedFrom(launched.refused(), failure)
          assert.equal(error?.code, 'BLOCKED_ADDRESS')
          assert.equal(error?.message, blockedMessage('127.0.0.1', 'private or local'))
          // The same failure with the log of another host is not a policy refusal.
          assert.equal(blockedFrom([], failure), undefined)
          assert.equal(tab.tree.targets().length, 1)
        }),
      )
    } finally {
      await server.close()
    }
  },
)

test(
  'a navigation by name to a loopback host is refused whichever name Chrome sends',
  BROWSER_TEST,
  async () => {
    const server = await startFixtureServer()
    const port = new URL(server.origins[0]).port
    try {
      await withProductChrome({}, (client, launched) =>
        inEgressTab(client, async (tab) => {
          for (const [url, host] of [
            [`http://localhost:${port}/frames/page.html`, 'localhost'],
            [`http://127.1:${port}/frames/page.html`, '127.0.0.1'],
            [`http://[::1]:${port}/frames/page.html`, '::1'],
            [`http://2130706433:${port}/frames/page.html`, '127.0.0.1'],
          ] as const) {
            const failure = await navigateRaw(tab, url)
            assert.equal(blockedFrom(launched.refused(), failure)?.code, 'BLOCKED_ADDRESS', host)
          }
        }),
      )
    } finally {
      await server.close()
    }
  },
)

test(
  'with allowPrivateNetwork a metadata address is still refused, and a restricted port never reaches the proxy',
  BROWSER_TEST,
  async () => {
    await withProductChrome({ allowPrivateNetwork: true }, (client, launched) =>
      inEgressTab(client, async (tab) => {
        for (const host of [
          '169.254.169.254',
          '168.63.129.16',
          '[fd00:ec2::254]',
          // Other members of the metadata ranges.
          '169.254.7.7',
          '[fd00:ec2::7]',
          '[fd20:ce::7]',
          '[fd00:c1::7]',
        ]) {
          const failure = await navigateRaw(tab, `http://${host}/latest/meta-data`)
          const error = blockedFrom(launched.refused(), failure)
          assert.equal(error?.code, 'BLOCKED_ADDRESS', host)
          assert.match(error?.message ?? '', /\(metadata\)/)
        }
        const unsafe = await navigateRaw(tab, 'http://127.0.0.1:25/')
        assert.match(unsafe.errorText, /ERR_UNSAFE_PORT/)
        assert.equal(
          launched.refused().filter(({ port }) => port === 25).length,
          0,
          'Chrome refused the port itself',
        )
      }),
    )
  },
)

test('a refused subresource is blocked and the capture goes on', BROWSER_TEST, async () => {
  await withEgressSite(
    (origins) => ({
      '/page.html': html(
        `<p>public text</p><img src="${origins[0]}/private.png"><img src="/public.png">`,
      ),
      '/private.png': { type: 'image/png', body: PIXEL },
      '/public.png': { type: 'image/png', body: PIXEL },
    }),
    async ({ client, launched, publicOrigin, site }) =>
      inEgressTab(client, async (tab) => {
        const fetcher = createByteFetcher({ client, table: tab.table })
        try {
          await withinLimit('navigating', 60_000, navigate(tab, `${publicOrigin}/page.html`))
          assert.deepEqual(await fetcher.outcomeOf(`${site.origins[0]}/private.png`), {
            kind: 'blocked',
          })
          assert.equal((await fetcher.outcomeOf(`${publicOrigin}/public.png`)).kind, 'loaded')
          assert.equal(site.hits('/private.png'), 0, 'the private address was never reached')
          const [refusal] = launched.refused()
          assert.equal(refusal?.reason, 'blocked-address')
        } finally {
          await fetcher.stop()
        }
      }),
  )
})
