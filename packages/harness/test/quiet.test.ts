// Tests of the wait for a page to fall quiet.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fallQuiet } from '../src/quiet.ts'

test('the wait goes on until what the page started has finished', async () => {
  const startedAt = Date.now()
  let finished = false
  setTimeout(() => {
    finished = true
  }, 1500)
  await fallQuiet(() => 0, new AbortController().signal, {
    isSettled: () => finished,
    settleLimitMs: 30_000,
  })
  assert.ok(finished)
  assert.ok(Date.now() - startedAt >= 1500)
})

test('a state that never comes ends the wait at its limit', async () => {
  const startedAt = Date.now()
  await fallQuiet(() => 0, new AbortController().signal, {
    isSettled: () => false,
    settleLimitMs: 1500,
  })
  const waitedMs = Date.now() - startedAt
  // The limit holds the wait open past the first quiet second; 10 s is only an upper bound.
  assert.ok(waitedMs >= 1500 && waitedMs < 10_000, `${waitedMs} ms`)
})
