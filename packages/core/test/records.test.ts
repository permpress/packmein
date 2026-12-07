import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CaptureItem, CaptureRecord } from '../src/index.ts'

// Each record is built with its optional fields left out; `fullRecords` sets them.
const minimalRecords: CaptureRecord[] = [
  { kind: 'frame', frame: 0, url: 'https://example.test/', compatMode: 'standards' },
  {
    kind: 'nodes',
    frame: 0,
    ops: [
      { op: 'element', id: 1, parent: 0, namespace: 'html', name: 'html', attributes: [] },
      { op: 'text', id: 2, parent: 1, text: 'hello' },
      { op: 'shadow', id: 3, host: 1, mode: 'open' },
    ],
  },
  { kind: 'stylesheet', frame: 0, scope: 0, segments: ['a { color: red }'] },
  { kind: 'state', frame: 0, node: 1, state: { type: 'checked', checked: true } },
  { kind: 'resource', handle: 'r1', url: 'https://example.test/a.png', status: 'loaded' },
]

const fullRecords: CaptureRecord[] = [
  {
    kind: 'nodes',
    frame: 0,
    ops: [
      {
        op: 'element',
        id: 4,
        parent: 1,
        namespace: 'svg',
        name: 'image',
        attributes: [
          { name: 'href', namespace: 'http://www.w3.org/1999/xlink', value: { resource: 'r1' } },
        ],
        childFrame: 1,
      },
    ],
  },
  {
    kind: 'stylesheet',
    frame: 0,
    scope: 3,
    owner: 5,
    media: 'print',
    base: 'https://example.test/a.css',
    segments: ['a { background: url(', { resource: 'r1', context: 'image' }, ') }'],
  },
  { kind: 'state', frame: 0, node: 6, state: { type: 'canvas', image: 'r1' } },
  {
    kind: 'resource',
    handle: 'r1',
    url: 'https://example.test/a.png',
    status: 'oversized',
    mediaType: 'image/png',
    bytes: 12,
    sha256: 'ab',
    via: 'chrome',
  },
]

test('every record kind survives a JSON round trip unchanged', () => {
  for (const record of [...minimalRecords, ...fullRecords]) {
    assert.deepEqual(JSON.parse(JSON.stringify(record)), record)
  }
})

test('a stream in the documented order has the frame first, the resource before its chunks', () => {
  const stream: CaptureItem[] = [
    { kind: 'frame', frame: 0, url: 'https://example.test/', compatMode: 'standards' },
    {
      kind: 'nodes',
      frame: 0,
      ops: [
        { op: 'element', id: 1, parent: 0, namespace: 'html', name: 'html', attributes: [] },
        {
          op: 'element',
          id: 2,
          parent: 1,
          namespace: 'html',
          name: 'img',
          attributes: [{ name: 'src', value: { resource: 'r1' } }],
        },
      ],
    },
    { kind: 'stylesheet', frame: 0, scope: 0, segments: ['img { width: 5px }'] },
    { kind: 'state', frame: 0, node: 2, state: { type: 'open', open: true } },
    {
      kind: 'resource',
      handle: 'r1',
      url: 'https://example.test/a.png',
      status: 'loaded',
      bytes: 5,
    },
    { kind: 'chunk', handle: 'r1', index: 0, data: new Uint8Array([1, 2, 3]), last: false },
    { kind: 'chunk', handle: 'r1', index: 1, data: new Uint8Array([4, 5]), last: true },
  ]
  const kinds = stream.map((item) => item.kind)
  assert.equal(kinds.indexOf('frame'), 0)
  assert.ok(kinds.indexOf('resource') < kinds.indexOf('chunk'))
  const chunks = stream.filter((item) => item.kind === 'chunk')
  assert.deepEqual(
    chunks.map((chunk) => chunk.index),
    [0, 1],
  )
  assert.deepEqual(
    chunks.map((chunk) => chunk.last),
    [false, true],
  )
})
