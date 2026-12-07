// The capture that `snapshot(document, options, hooks)` makes (`snapshotWith`, through INJECTED_SCRIPT's
// `run`) end to end in Chrome, with the host's `closedShadowRoot` hook as the only way to a closed
// shadow root: the install is an isolated world's, which has no tracker. `snapshot` itself installs
// late, whose report always carries `getters-unverified`.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BROWSER_TEST } from './offline-helpers.ts'
import {
  bytesOf,
  installScript,
  type RunResult,
  randomHookName,
  runExpression,
  servePages,
} from './snapshot-helpers.ts'
import { openLimitedSession } from './step-limit.ts'

const WORLD = 'packmein-walker'
const PAGE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>hook</title></head><body><div id="known"></div><div id="unknown"></div></body></html>'

test('a closedShadowRoot hook passed to snapshot gives the text of a closed root to the file', {
  ...BROWSER_TEST,
  timeout: 120_000,
}, async () => {
  const pages = await servePages({ 'hook.html': PAGE })
  const hook = randomHookName()
  const session = await openLimitedSession({
    url: pages.url('hook.html'),
    localOrigins: pages.server.origins,
    earlyScripts: [{ source: installScript('isolated-world', hook), worldName: WORLD }],
    world: WORLD,
  })
  try {
    const run = (await session.evaluate(`(async () => {
        const closed = (id, text) => {
          const root = document.getElementById(id).attachShadow({ mode: 'closed' })
          root.innerHTML = '<p>' + text + '</p>'
          return root
        }
        const known = closed('known', 'text in the known root')
        closed('unknown', 'text in the root the hook does not know')
        return ${runExpression(hook, '{}', "{ closedShadowRoot: (host) => (host.id === 'known' ? known : null) }")}
      })()`)) as RunResult
    const file = bytesOf(run).toString('utf8')
    assert.match(file, /text in the known root/)
    assert.doesNotMatch(file, /the hook does not know/)
    assert.equal(run.report.shadowRoots, 'tracked')
    assert.equal(run.report.status, 'complete')
    assert.equal(run.report.losses.length, 0)
  } finally {
    try {
      await session.close()
    } finally {
      await pages.close()
    }
  }
})
