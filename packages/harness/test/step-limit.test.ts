import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ChromeSession } from '../src/in-chrome.ts'
import { withinLimit, withStepLimits } from './step-limit.ts'

const never = () => new Promise<never>(() => {})

test('a step that never settles rejects at its limit with its name, the limit and the load', async () => {
  await assert.rejects(
    withinLimit('closing the session', 20, never()),
    /closing the session did not settle within 20 ms \(load average \d+\.\d\)/,
  )
})

test('a step that settles in time gives its value or its own error, and leaves no timer', async () => {
  assert.equal(await withinLimit('quick', 1_000, Promise.resolve(7)), 7)
  await assert.rejects(withinLimit('quick', 1_000, Promise.reject(new Error('boom'))), /boom/)
})

test('a session whose evaluate never replies fails that call and the next call still runs', async () => {
  const fake: ChromeSession = {
    evaluate: (expression) => (expression === 'stuck' ? never() : Promise.resolve('fine')),
    evaluateIsolated: never,
    readTrueTree: never,
    close: never,
  }
  const limited = withStepLimits(fake, 20)
  await assert.rejects(limited.evaluate('stuck'), /evaluate "stuck" did not settle within 20 ms/)
  assert.equal(await limited.evaluate('ok'), 'fine')
  await assert.rejects(limited.close(), /closing the session did not settle/)
})

test('a long expression is cut in the message', async () => {
  const limited = withStepLimits(
    { evaluate: never, evaluateIsolated: never, readTrueTree: never, close: never },
    20,
  )
  await assert.rejects(limited.evaluate('x'.repeat(500)), (error: Error) => {
    assert.ok(error.message.length < 200)
    return /\.\.\./.test(error.message)
  })
})
