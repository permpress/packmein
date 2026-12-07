import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  boundsViolation,
  type CaptureItem,
  type ElementOp,
  RECORD_LIMITS,
  type TextOp,
} from '../src/index.ts'

function chunkOf(byteCount: number): CaptureItem {
  return { kind: 'chunk', handle: 'r1', index: 0, data: new Uint8Array(byteCount), last: true }
}

function textOp(length: number): TextOp {
  return { op: 'text', id: 1, parent: 0, text: 'a'.repeat(length) }
}

function elementWith(value: ElementOp['attributes'][number]['value']): ElementOp {
  return {
    op: 'element',
    id: 1,
    parent: 0,
    namespace: 'html',
    name: 'a',
    attributes: [{ name: 'href', value }],
  }
}

test('a chunk at the limit passes and one byte more is named', () => {
  assert.equal(boundsViolation(chunkOf(RECORD_LIMITS.chunkBytes)), undefined)
  assert.match(
    boundsViolation(chunkOf(RECORD_LIMITS.chunkBytes + 1)) ?? '',
    /chunk 0 of resource "r1"/,
  )
})

test('a nodes record at the batch limit passes and one operation more fails', () => {
  const nodesOf = (count: number): CaptureItem => ({
    kind: 'nodes',
    frame: 0,
    ops: Array.from({ length: count }, () => textOp(1)),
  })
  assert.equal(boundsViolation(nodesOf(RECORD_LIMITS.opsPerBatch)), undefined)
  assert.match(
    boundsViolation(nodesOf(RECORD_LIMITS.opsPerBatch + 1)) ?? '',
    new RegExp(`${RECORD_LIMITS.opsPerBatch + 1} operations`),
  )
})

test('a text operation at the text limit passes and one unit more fails', () => {
  const nodesWith = (op: TextOp): CaptureItem => ({ kind: 'nodes', frame: 0, ops: [op] })
  assert.equal(boundsViolation(nodesWith(textOp(RECORD_LIMITS.textLength))), undefined)
  assert.match(
    boundsViolation(nodesWith(textOp(RECORD_LIMITS.textLength + 1))) ?? '',
    /text node 1/,
  )
})

test('an attribute value over the limit fails and a resource value never does', () => {
  const nodesWith = (op: ElementOp): CaptureItem => ({ kind: 'nodes', frame: 0, ops: [op] })
  const atLimit = 'a'.repeat(RECORD_LIMITS.attributeLength)
  assert.equal(boundsViolation(nodesWith(elementWith(atLimit))), undefined)
  assert.match(boundsViolation(nodesWith(elementWith(`${atLimit}a`))) ?? '', /attribute "href"/)
  const longHandle = { resource: 'h'.repeat(RECORD_LIMITS.attributeLength + 1) }
  assert.equal(boundsViolation(nodesWith(elementWith(longHandle))), undefined)
})

test('the text limit applies to each stylesheet segment, not to the sum over a stylesheet', () => {
  const stylesheetOf = (segments: string[]): CaptureItem => ({
    kind: 'stylesheet',
    frame: 0,
    scope: 0,
    segments,
  })
  assert.match(
    boundsViolation(stylesheetOf(['a'.repeat(RECORD_LIMITS.textLength + 1)])) ?? '',
    /stylesheet segment/,
  )
  const manySegments = Array.from({ length: 3 }, () => 'a'.repeat(RECORD_LIMITS.textLength))
  assert.equal(boundsViolation(stylesheetOf(manySegments)), undefined)
})

test('a media string, a frame url and a resource url over the limit fail', () => {
  const atLimit = 'a'.repeat(RECORD_LIMITS.attributeLength)
  const tooLong = `${atLimit}a`
  assert.equal(
    boundsViolation({ kind: 'stylesheet', frame: 0, scope: 0, media: atLimit, segments: [] }),
    undefined,
  )
  assert.equal(
    boundsViolation({ kind: 'frame', frame: 0, url: atLimit, compatMode: 'standards' }),
    undefined,
  )
  assert.equal(
    boundsViolation({ kind: 'resource', handle: 'r1', url: atLimit, status: 'loaded' }),
    undefined,
  )
  assert.match(
    boundsViolation({ kind: 'stylesheet', frame: 0, scope: 0, media: tooLong, segments: [] }) ?? '',
    /media/,
  )
  assert.match(
    boundsViolation({ kind: 'frame', frame: 0, url: tooLong, compatMode: 'standards' }) ?? '',
    /url/,
  )
  assert.match(
    boundsViolation({ kind: 'resource', handle: 'r1', url: tooLong, status: 'loaded' }) ?? '',
    /url/,
  )
})

test('a state record is always within the limits', () => {
  const state: CaptureItem = {
    kind: 'state',
    frame: 0,
    node: 1,
    state: { type: 'open', open: true },
  }
  assert.equal(boundsViolation(state), undefined)
})

test('an oversize item after valid ones in its list is still found', () => {
  const element: ElementOp = {
    ...elementWith('x'),
    attributes: [
      { name: 'id', value: 'ok' },
      { name: 'src', value: 'a'.repeat(RECORD_LIMITS.attributeLength + 1) },
    ],
  }
  assert.match(
    boundsViolation({ kind: 'nodes', frame: 0, ops: [textOp(1), element] }) ?? '',
    /attribute "src"/,
  )
  assert.match(
    boundsViolation({
      kind: 'stylesheet',
      frame: 0,
      scope: 0,
      segments: [
        'a',
        { resource: 'r1', context: 'image' },
        'a'.repeat(RECORD_LIMITS.textLength + 1),
      ],
    }) ?? '',
    /stylesheet segment/,
  )
})

test('an item of an unknown kind is reported, not passed', () => {
  const bogus = { kind: 'bogus' } as unknown as CaptureItem
  assert.equal(boundsViolation(bogus), 'unknown item kind bogus')
})

test('the base of a stylesheet is bounded like a url', () => {
  const atLimit = 'a'.repeat(RECORD_LIMITS.attributeLength)
  const sheetWith = (base: string): CaptureItem => ({
    kind: 'stylesheet',
    frame: 0,
    scope: 0,
    base,
    segments: [],
  })
  assert.equal(boundsViolation(sheetWith(atLimit)), undefined)
  assert.match(boundsViolation(sheetWith(`${atLimit}a`)) ?? '', /base/)
})
