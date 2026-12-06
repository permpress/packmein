import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TreeDocument } from '@packmein/core'
import { CdpClient } from '../src/client.ts'
import { chromeVerifier, MAX_SKELETON_BYTES } from '../src/verifier.ts'
import { FakeConnection } from './fake-connection.ts'

const START = '<!doctype html><html><head><meta charset="utf-8"></head><body>'
const INTENDED: TreeDocument = {
  doctypeName: 'html',
  compatMode: 'standards',
  extra: [],
  root: { namespace: 'html', name: 'html', attributes: [], children: [] },
}
const bytesOf = (text: string) => new TextEncoder().encode(text)

test('a skeleton over the limit is INVALID_INPUT, and Chrome is asked nothing', async () => {
  const connection = new FakeConnection()
  const verifier = chromeVerifier(new CdpClient(connection), { maxSkeletonBytes: 100 })
  const skeleton = `${START}${'x'.repeat(100)}</body></html>`
  await assert.rejects(verifier.verify(bytesOf(skeleton), INTENDED), {
    code: 'INVALID_INPUT',
    message: /over the 100 that the Chrome verifier sends/,
  })
  assert.equal(connection.written.length, 0)
})

test('a skeleton whose message is over the limit, though its text is not, is refused too', async () => {
  const connection = new FakeConnection()
  const verifier = chromeVerifier(new CdpClient(connection), { maxSkeletonBytes: 1000 })
  // 300 quotes are 300 characters of text and 1,200 of message: each is escaped into the call and again into the command.
  const skeleton = `${START}${'"'.repeat(300)}</body></html>`
  assert.ok(skeleton.length < 1000)
  await assert.rejects(verifier.verify(bytesOf(skeleton), INTENDED), { code: 'INVALID_INPUT' })
  assert.equal(connection.written.length, 0)
})

test('the limit counts bytes: a multibyte skeleton under the character limit is refused', async () => {
  const connection = new FakeConnection()
  const verifier = chromeVerifier(new CdpClient(connection), { maxSkeletonBytes: 1000 })
  // 400 characters, 1,200 bytes in UTF-8.
  const skeleton = `${START}${'東'.repeat(400)}</body></html>`
  assert.ok(skeleton.length < 1000)
  await assert.rejects(verifier.verify(bytesOf(skeleton), INTENDED), { code: 'INVALID_INPUT' })
  assert.equal(connection.written.length, 0)
})

test('the limit is a third of the message that hung the driver', () => {
  assert.equal(MAX_SKELETON_BYTES, 32 * 1024 * 1024)
})

test('closing a verifier that judged nothing opens and closes nothing', async () => {
  const connection = new FakeConnection()
  const verifier = chromeVerifier(new CdpClient(connection))
  await verifier.close()
  await verifier.close()
  assert.equal(connection.written.length, 0)
})

test('bytes that are not UTF-8 are refused before any page is opened', async () => {
  const connection = new FakeConnection()
  const verifier = chromeVerifier(new CdpClient(connection))
  const verdict = await verifier.verify(new Uint8Array([0xff, 0xfe]), INTENDED)
  assert.equal(verdict.ok, false)
  assert.equal(connection.written.length, 0)
})
