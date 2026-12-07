import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Spool } from '@packmein/core'
import { captureTopFrame } from '../src/driver.ts'
import type { CaptureTab } from '../src/navigate.ts'
import { type Answer, startTable } from './fake-network.ts'

const IMAGE_URL = 'http://a.test/1.png'
const IMAGE_BODY = Buffer.from([1, 2, 3, 4, 5]).toString('base64')

/** A spool that says which keys it holds, and how many writes it took. */
function countingSpool() {
  const held = new Map<string, Uint8Array[]>()
  let writes = 0
  const spool: Spool = {
    async write(key, _index, data) {
      writes += 1
      held.set(key, [...(held.get(key) ?? []), data])
    },
    async *read(key) {
      yield* held.get(key) ?? []
    },
    async discard(key) {
      held.delete(key)
    },
    async release() {
      held.clear()
    },
  }
  return { spool, keys: () => [...held.keys()], writes: () => writes }
}

/**
 * A tab whose page serves one image while the capture starts, and whose navigation then fails with
 * `onNavigate`: the capture has read a body by the time it fails.
 */
async function tabThatLoadsAnImageThenFails(onNavigate: () => Answer) {
  let emit: (() => void) | undefined
  const net = await startTable({}, ['page'], (method): Answer => {
    if (method === 'Page.addScriptToEvaluateOnNewDocument') return { result: { identifier: 's' } }
    if (method === 'Network.getResponseBody') {
      return { result: { body: IMAGE_BODY, base64Encoded: true } }
    }
    if (method === 'Browser.setDownloadBehavior') {
      emit?.()
      return { result: {} }
    }
    if (method === 'Page.enable') return onNavigate()
    return { result: {} }
  })
  emit = () => {
    net.send('page', '1', IMAGE_URL)
    net.emit('page', 'responseReceived', {
      requestId: '1',
      type: 'Image',
      response: { status: 200, mimeType: 'image/png' },
    })
    net.emit('page', 'dataReceived', { requestId: '1', dataLength: 5, encodedDataLength: 5 })
    net.finish('page', '1', 5)
  }
  const tab = {
    client: net.client,
    table: net.table,
    context: { browserContextId: 'context' },
    page: { session: net.client.session('page') },
  } as unknown as CaptureTab
  return tab
}

test('a capture that fails after the fetcher read a body leaves no key in the caller spool', async () => {
  const held = countingSpool()
  const tab = await tabThatLoadsAnImageThenFails(() => ({ error: 'the page is gone' }))
  await assert.rejects(captureTopFrame(tab, 'https://a.test/', { spool: held.spool }))
  assert.ok(held.writes() > 0, 'the fetcher read the image before the failure')
  assert.deepEqual(held.keys(), [])
})

test('a capture that is aborted during the navigation leaves no key and throws ABORTED', async () => {
  const held = countingSpool()
  const stop = new AbortController()
  const tab = await tabThatLoadsAnImageThenFails(() => {
    stop.abort()
    return { error: 'the page is gone' }
  })
  await assert.rejects(
    captureTopFrame(tab, 'https://a.test/', { spool: held.spool, signal: stop.signal }),
    { code: 'ABORTED' },
  )
  assert.ok(held.writes() > 0)
  assert.deepEqual(held.keys(), [])
})

test('a spool that holds other keys keeps them when the fetcher stops', async () => {
  const held = countingSpool()
  await held.spool.write('packer-key', 0, new Uint8Array(1))
  const tab = await tabThatLoadsAnImageThenFails(() => ({ error: 'the page is gone' }))
  await assert.rejects(captureTopFrame(tab, 'https://a.test/', { spool: held.spool }))
  assert.deepEqual(held.keys(), ['packer-key'])
})
