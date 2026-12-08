// A popup and a shared worker are not attached by the target tree (see `cdp-targets.test.ts`), so
// only the proxy stands between them and a private address. Here both ask for one, and the proxy's
// log names each request.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { navigate } from '@packmein/cdp'
import { inEgressTab, withEgressSite } from './egress-chrome.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import type { SiteFile } from './request-site.ts'
import { withinLimit } from './step-limit.ts'

const page = (body: string): SiteFile => ({
  body: `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">${body}`,
})

test(
  'a popup and a shared worker that ask for a private address are refused by the proxy',
  BROWSER_TEST,
  async () => {
    await withEgressSite(
      (origins) => ({
        '/page.html': page('<script>new SharedWorker("/shared.js")</script>'),
        '/shared.js': {
          type: 'text/javascript',
          // The worker's own request, to the other loopback name so that the log tells them apart.
          body: `fetch(${JSON.stringify(`${origins[1]}/from-worker`)}, { mode: 'no-cors' }).catch(() => {})`,
        },
        '/from-popup': page('<p>popup</p>'),
        '/from-worker': page('<p>worker</p>'),
      }),
      async ({ client, launched, site, publicOrigin }) =>
        inEgressTab(client, async (tab) => {
          await withinLimit('navigating', 60_000, navigate(tab, `${publicOrigin}/page.html`))
          await tab.page.session.send('Runtime.evaluate', {
            expression: `window.open(${JSON.stringify(`${site.origins[0]}/from-popup`)})`,
            userGesture: true,
          })
          const deadline = Date.now() + 20_000
          const refusedNames = () =>
            launched.refused().map(({ name, reason }) => `${name}:${reason}`)
          while (
            !(
              refusedNames().includes('127.0.0.1:blocked-address') &&
              refusedNames().includes('localhost:localhost')
            )
          ) {
            if (Date.now() > deadline) throw new Error(`no refusal for both: ${refusedNames()}`)
            await sleep(50)
          }
          assert.equal(site.hits('/from-popup'), 0)
          assert.equal(site.hits('/from-worker'), 0)
          await tab.tree.settled()
          assert.deepEqual(
            tab.tree.targets().map(({ kind }) => kind),
            ['page'],
            'the tree still does not attach them; if it does now, the reading of D88 needs a second look',
          )
        }),
    )
  },
)
