// Tests of what a page's events say about its service workers.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { DevToolsEvent } from '../src/chrome.ts'
import { serviceWorkersAreSettled } from '../src/service-workers.ts'

const version = (versionId: string, status: string, scriptURL = 'http://127.0.0.1:1/quiet.js') => ({
  method: 'ServiceWorker.workerVersionUpdated',
  params: { versions: [{ versionId, status, scriptURL }] },
})

test('a page with no service worker is settled', () => {
  assert.equal(serviceWorkersAreSettled([]), true)
  assert.equal(serviceWorkersAreSettled([{ method: 'Page.loadEventFired', params: {} }]), true)
})

test('a worker is settled once its latest report is installed or later', () => {
  const settled = (...events: DevToolsEvent[]) => serviceWorkersAreSettled(events)
  assert.equal(settled(version('3', 'new')), false)
  assert.equal(settled(version('3', 'new'), version('3', 'installing')), false)
  assert.equal(settled(version('3', 'new'), version('3', 'installed')), true)
  assert.equal(settled(version('3', 'new'), version('3', 'activated')), true)
  assert.equal(settled(version('3', 'installing'), version('3', 'redundant')), true)
})

test('every web worker must have finished, and a worker of a Chrome extension is not counted', () => {
  const settled = (...events: DevToolsEvent[]) => serviceWorkersAreSettled(events)
  assert.equal(settled(version('3', 'activated'), version('4', 'installing')), false)
  assert.equal(settled(version('1', 'new', 'chrome-extension://abc/background.js')), true)
})

test('a worker whose script was answered with an error status is settled', () => {
  const answer = (status: number) => ({
    method: 'Network.responseReceived',
    params: { response: { url: 'http://127.0.0.1:1/quiet.js', status } },
  })
  assert.equal(serviceWorkersAreSettled([version('3', 'new'), answer(200)]), false)
  assert.equal(serviceWorkersAreSettled([version('3', 'new'), answer(404)]), true)
})
