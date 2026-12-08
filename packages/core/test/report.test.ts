import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  GETTERS_SOURCES,
  type GettersSource,
  LOSS_CODES,
  LOSS_DROPS_CONTENT,
  pack,
  REPORT_FLAGS,
  type Report,
  type ReportFlag,
  SHADOW_ROOTS_SOURCES,
} from '../src/index.ts'
import { dropsContent } from '../src/losses.ts'
import { collectingSink, pageItems, pageOf, setupFor } from './pack-helpers.ts'

test('the getters values run from the safest read to the weakest', () => {
  assert.deepEqual([...GETTERS_SOURCES], ['early', 'isolated', 'late-unflagged', 'late-flagged'])
})

test('frame-unavailable is the one report flag', () => {
  assert.deepEqual([...REPORT_FLAGS], ['frame-unavailable'])
})

test('getters-replaced and shadow-root-dropped are loss codes that drop content', () => {
  for (const code of ['getters-replaced', 'shadow-root-dropped'] as const) {
    assert.ok(LOSS_CODES.includes(code), code)
    assert.equal(LOSS_DROPS_CONTENT[code], true, code)
    assert.equal(dropsContent({ code, detail: '' }), true, code)
  }
})

test('wait-timed-out is a loss code that drops content, so a timed-out capture is partial', async () => {
  assert.ok(LOSS_CODES.includes('wait-timed-out'))
  assert.equal(LOSS_DROPS_CONTENT['wait-timed-out'], true)
  assert.equal(dropsContent({ code: 'wait-timed-out', detail: '' }), true)
  const report = await pack(
    pageItems(pageOf()),
    setupFor(collectingSink().sink, {
      losses: [{ code: 'wait-timed-out', detail: 'the load event did not fire' }],
    }),
  )
  assert.equal(report.status, 'partial')
})

test('storage-disabled is informational, so a capture with cookies off stays complete', async () => {
  assert.ok(LOSS_CODES.includes('storage-disabled'))
  assert.equal(LOSS_DROPS_CONTENT['storage-disabled'], false)
  assert.equal(dropsContent({ code: 'storage-disabled', detail: '' }), false)
  const report = await pack(
    pageItems(pageOf()),
    setupFor(collectingSink().sink, {
      losses: [{ code: 'storage-disabled', detail: 'page storage is unavailable' }],
    }),
  )
  assert.equal(report.status, 'complete')
  assert.deepEqual(
    report.losses.map(({ code }) => code),
    ['storage-disabled'],
  )
})

test('private-network-allowed is informational, so a capture with the policy off stays complete', async () => {
  assert.ok(LOSS_CODES.includes('private-network-allowed'))
  assert.equal(LOSS_DROPS_CONTENT['private-network-allowed'], false)
  assert.equal(dropsContent({ code: 'private-network-allowed', detail: '' }), false)
  const report = await pack(
    pageItems(pageOf()),
    setupFor(collectingSink().sink, {
      losses: [{ code: 'private-network-allowed', detail: 'the private network was allowed' }],
    }),
  )
  assert.equal(report.status, 'complete')
  assert.deepEqual(
    report.losses.map(({ code }) => code),
    ['private-network-allowed'],
  )
})

test('a report may leave getters and flags out, and the types refuse other values', () => {
  const getters: GettersSource = 'late-unflagged'
  const flags: readonly ReportFlag[] = ['frame-unavailable']
  const bare: Report = {
    status: 'complete',
    route: 'static',
    stopReason: 'finished',
    capturedAt: '2026-12-05T00:00:00.000Z',
    version: '0.0.0',
    resources: [],
    losses: [],
  }
  const read: Report = { ...bare, getters, flags }
  // @ts-expect-error 'late' alone does not say whether anything was seen
  const unknownSource: GettersSource = 'late'
  void [read, unknownSource]
  assert.equal('getters' in bare, false)
})

test('pack copies getters and flags into the report, and leaves them out when not given', async () => {
  const items = pageItems(pageOf())
  const bare = await pack(items, setupFor(collectingSink().sink))
  assert.equal('getters' in bare, false)
  assert.equal('flags' in bare, false)

  const flags: ReportFlag[] = ['frame-unavailable']
  const report = await pack(
    items,
    setupFor(collectingSink().sink, { getters: 'late-unflagged', flags }),
  )
  assert.equal(report.getters, 'late-unflagged')
  assert.deepEqual(report.flags, ['frame-unavailable'])
  flags.length = 0
  assert.deepEqual(report.flags, ['frame-unavailable'], 'the report holds its own copy')
  assert.equal(report.status, 'complete', 'a flag alone changes nothing about the status')
})

test('a late-flagged capture is partial through the loss getters-replaced', async () => {
  const report = await pack(
    pageItems(pageOf()),
    setupFor(collectingSink().sink, {
      getters: 'late-flagged',
      losses: [{ code: 'getters-replaced', detail: 'nonnative:firstChild' }],
    }),
  )
  assert.equal(report.status, 'partial')
  assert.equal(report.getters, 'late-flagged')
})

test('getters-unverified is an informational loss code, so a report with only it is complete', async () => {
  assert.ok(LOSS_CODES.includes('getters-unverified'))
  assert.equal(LOSS_DROPS_CONTENT['getters-unverified'], false)
  assert.equal(dropsContent({ code: 'getters-unverified', detail: '' }), false)
  const report = await pack(
    pageItems(pageOf()),
    setupFor(collectingSink().sink, {
      getters: 'late-unflagged',
      losses: [{ code: 'getters-unverified', detail: 'saved after the page ran' }],
    }),
  )
  assert.equal(report.status, 'complete')
  assert.deepEqual(
    report.losses.map((loss) => loss.code),
    ['getters-unverified'],
  )
})

test('a flagged late capture is partial and keeps getters-replaced before getters-unverified', async () => {
  const report = await pack(
    pageItems(pageOf()),
    setupFor(collectingSink().sink, {
      getters: 'late-flagged',
      losses: [
        { code: 'getters-replaced', detail: 'nonnative:firstChild' },
        { code: 'getters-unverified', detail: '' },
      ],
    }),
  )
  assert.equal(report.status, 'partial')
  assert.deepEqual(
    report.losses.map((loss) => loss.code),
    ['getters-replaced', 'getters-unverified'],
  )
})

test('a late capture whose frame check was unavailable is complete with the flag and getters-unverified', async () => {
  const report = await pack(
    pageItems(pageOf()),
    setupFor(collectingSink().sink, {
      getters: 'late-unflagged',
      flags: ['frame-unavailable'],
      losses: [{ code: 'getters-unverified', detail: '' }],
    }),
  )
  assert.equal(report.status, 'complete')
  assert.deepEqual(report.flags, ['frame-unavailable'])
  assert.deepEqual(
    report.losses.map((loss) => loss.code),
    ['getters-unverified'],
  )
})

test('the shadowRoots values say whether closed roots were tracked', () => {
  assert.deepEqual([...SHADOW_ROOTS_SOURCES], ['tracked', 'open-only'])
})

test('pack copies shadowRoots into the report, adds no loss and leaves it out when not given', async () => {
  const items = pageItems(pageOf())
  const bare = await pack(items, setupFor(collectingSink().sink))
  assert.equal('shadowRoots' in bare, false)
  for (const shadowRoots of SHADOW_ROOTS_SOURCES) {
    const report = await pack(items, setupFor(collectingSink().sink, { shadowRoots }))
    assert.equal(report.shadowRoots, shadowRoots)
    assert.equal(report.status, 'complete')
    assert.deepEqual(report.losses, [])
  }
})

test('frame-over-limit is a loss code that drops content, so such a capture is partial', async () => {
  assert.ok(LOSS_CODES.includes('frame-over-limit'))
  assert.equal(LOSS_DROPS_CONTENT['frame-over-limit'], true)
  const report = await pack(
    pageItems(pageOf()),
    setupFor(collectingSink().sink, {
      losses: [{ code: 'frame-over-limit', detail: 'frame 1: text over textLength' }],
    }),
  )
  assert.equal(report.status, 'partial')
})
