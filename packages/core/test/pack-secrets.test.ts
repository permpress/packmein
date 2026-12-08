import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PackmeinError, pack } from '../src/index.ts'
import { h } from './helpers.ts'
import { collectingSink, pageItems, pageOf, setupFor } from './pack-helpers.ts'

const PAGE = pageOf(
  h('input', { type: 'text', value: 'Ada' }),
  h('input', { type: 'password', value: 'PLANTED' }),
  h('textarea', {}, 'Dear Ada'),
)

async function packedText(options?: object): Promise<{ text: string; status: string }> {
  const out = collectingSink()
  const report = await pack(pageItems(PAGE), setupFor(out.sink, options ? { options } : {}))
  return { text: Buffer.from(out.bytes()).toString('utf8'), status: report.status }
}

test('pack keeps typed text only when the option is exactly true', async () => {
  for (const formText of [undefined, false, 'true', 1]) {
    const { text, status } = await packedText({ formText })
    assert.equal(text.includes('Ada'), false, String(formText))
    assert.equal(status, 'partial')
  }
  const { text } = await packedText({ formText: true })
  assert.equal(text.includes('value="Ada"'), true)
  assert.equal(text.includes('Dear Ada'), true)
})

test('pack never writes a secret, with the option on', async () => {
  assert.equal((await packedText({ formText: true })).text.includes('PLANTED'), false)
})

test('an option that throws when read is refused', async () => {
  const options = {
    get formText(): boolean {
      throw new Error('hostile')
    },
  }
  await assert.rejects(
    pack(pageItems(PAGE), setupFor(collectingSink().sink, { options })),
    (error: unknown) => error instanceof PackmeinError && error.code === 'INVALID_INPUT',
  )
})
