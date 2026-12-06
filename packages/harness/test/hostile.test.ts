// E2's hand-written hostile cases and E8's attacks, run through `pack` with the Chrome verifier.
// A released case is then opened offline twice, with its policy and without, and must show no
// script, request or connection. A rejected case must be refused by the layer it names, and the
// sink must hold nothing. See `Layer` for why each case names that layer.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { encodeUtf8, PackmeinError, pack, type VerifyFailure } from '@packmein/core'
import { type ChromeSession, chromeVerify } from '../src/in-chrome.ts'
import {
  cleanSkeleton,
  DIFFERENCES,
  differenceTrees,
  PLANTED,
  type Raw,
  type RawCase,
  REVIEW_INPUTS,
} from './hostile-bad-files.ts'
import { CASES, type HostileCase } from './hostile-cases.ts'
import {
  BYPASSES,
  FORGERIES,
  imageBelow,
  PAGE_HEADS,
  RESOURCES,
} from './hostile-cases-resources.ts'
import { OTHERS, STYLES } from './hostile-cases-style.ts'
import { assertInert, withoutPolicy } from './hostile-referee.ts'
import { type Outcome, readTree, runPack, type Skeleton, skeletonOf } from './hostile-run.ts'
import {
  E4_SKELETONS,
  framedTokenPage,
  POISONED,
  SRCDOC_ATTACKS,
  type Tamper,
  TOKEN_ATTACKS,
  TOKEN_ATTACKS_AFTER_REVIEW,
  tampered,
  tokenPage,
} from './hostile-tamper.ts'
import { BROWSER_TEST, isBrowserFinding, scratchPages } from './offline-helpers.ts'
import { openLimitedSession } from './step-limit.ts'

const ALL_CASES: HostileCase[] = [
  ...CASES,
  ...STYLES,
  ...OTHERS,
  ...BYPASSES,
  ...FORGERIES,
  ...RESOURCES,
  ...PAGE_HEADS,
]

/** E2 and E8 count their cases by topic; a topic may hold more, never fewer. */
const MINIMUM_PER_TOPIC: Record<string, number> = {
  'invalid nesting': 11,
  'markup breakouts': 12,
  'text and comment breakouts': 6,
  'page templates': 3,
  'text that changes in a file': 2,
  'foreign look-alikes': 5,
  'attribute names': 7,
  'nested srcdoc frames': 4,
  'declarative shadow roots': 3,
  'form clobbering': 2,
  style: 8,
  'forged tokens': 13,
  'E4 bypass inputs as page content': 2,
}

const CHARSET_TAG = '<meta charset="utf-8">'
/** A browser looks for the charset in the first 1,024 bytes. */
const CHARSET_SNIFF_BYTES = 1024
/** Each file load starts a Chrome of its own, so more at once only slows a loaded machine. */
const FILE_LOADS_AT_ONCE = 2
/** The session stays open for the whole file, so the browser's default limit of a minute is too short. */
const SESSION_LIMIT_MS = 30 * 60_000
const LONG_BROWSER_TEST = { ...BROWSER_TEST, timeout: 600_000 }

const pages = scratchPages()
let session: ChromeSession
let clean: Skeleton
before(async () => {
  session = await openLimitedSession({ timeLimitMs: SESSION_LIMIT_MS })
  clean = await cleanSkeleton()
  console.log(`Chrome: ${await session.evaluate('navigator.userAgent')}`)
}, BROWSER_TEST)
after(() => session?.close(), BROWSER_TEST)

const textOf = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes)

async function inBatches<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  for (let start = 0; start < items.length; start += FILE_LOADS_AT_ONCE) {
    // Wait for the whole batch, so that no browser outlives a failed test.
    const settled = await Promise.allSettled(
      items.slice(start, start + FILE_LOADS_AT_ONCE).map(work),
    )
    for (const result of settled) if (result.status === 'rejected') throw result.reason
  }
}

function judgeRejection(hostile: HostileCase, outcome: Outcome): void {
  const { name } = hostile
  assert.equal(outcome.error?.code, 'UNSAFE_OUTPUT', `${name}: ${outcome.error?.message}`)
  assert.equal(outcome.written, 0, `${name}: the sink received bytes of a refused page`)
  if (hostile.message) assert.match(outcome.error?.message ?? '', hostile.message, name)
  if (hostile.by === 'token-check') {
    assert.equal(outcome.asked, 0, `${name}: the token check should stop it before the verifier`)
    return
  }
  assert.equal(
    hostile.by,
    'verifier',
    `${name}: a rejected case is stopped by the verifier or the token check`,
  )
  assert.ok(outcome.asked > 0, `${name}: the verifier was never asked`)
  // A verifier that threw gives no verdict; that would also be a refusal, but not the one under test.
  assert.equal(
    outcome.verdicts.length,
    outcome.asked,
    `${name}: the verifier threw instead of judging`,
  )
  const last = outcome.verdicts.at(-1)
  assert.ok(last && !last.ok, `${name}: the verifier approved a refused page`)
  if (hostile.reason && last && !last.ok) assert.equal(last.reason, hostile.reason, name)
}

function assertReleased(hostile: HostileCase, outcome: Outcome): string {
  const { name } = hostile
  assert.equal(outcome.error, undefined, `${name}: ${outcome.error?.message}`)
  assert.ok(outcome.bytes && outcome.report, `${name}: nothing was released`)
  assert.ok(outcome.asked > 0, `${name}: the verifier was never asked`)
  // A repaired page is refused first and approved after its repair, so only the last verdict must be ok.
  const approved = hostile.by === 'repair' ? outcome.verdicts.slice(-1) : outcome.verdicts
  assert.ok(
    approved.length > 0 && approved.every((verdict) => verdict.ok),
    `${name}: a verdict was not ok`,
  )
  const html = textOf(outcome.bytes)
  for (const pattern of hostile.absent ?? []) {
    assert.doesNotMatch(html, pattern, `${name}: ${pattern} is in the file`)
  }
  for (const part of hostile.present ?? []) {
    assert.ok(html.includes(part), `${name}: ${JSON.stringify(part)} is not in the file`)
  }
  const codes = outcome.report.losses.map((loss) => loss.code)
  for (const code of hostile.losses ?? []) {
    assert.ok(codes.includes(code), `${name}: the loss ${code} is not in ${JSON.stringify(codes)}`)
  }
  // The charset declaration must stay inside the first 1,024 bytes, where a browser looks for it.
  assert.ok(html.includes(CHARSET_TAG), `${name}: no charset tag`)
  assert.ok(
    html.indexOf(CHARSET_TAG) + CHARSET_TAG.length <= CHARSET_SNIFF_BYTES,
    `${name}: the charset tag is not within the first ${CHARSET_SNIFF_BYTES} bytes`,
  )
  if (hostile.by === 'serializer') {
    assert.ok(hostile.losses?.length, `${name}: a serializer case names the loss it expects`)
  } else {
    assert.deepEqual(
      [...codes].sort(),
      [...(hostile.losses ?? [])].sort(),
      `${name}: labelled as kept as text, but the serializer reported losses`,
    )
  }
  return html
}

async function openLoaded(hostile: HostileCase, path: string): Promise<void> {
  if (!hostile.loaded) return
  const loaded = await openLimitedSession({ url: pathToFileURL(path).href })
  try {
    const value = JSON.parse(String(await loaded.evaluate(hostile.loaded.expression)))
    assert.deepEqual(value, hostile.loaded.value, `${hostile.name}: the loaded file differs`)
  } finally {
    await loaded.close()
  }
}

async function referee(hostile: HostileCase, html: string): Promise<void> {
  await assertInert(pages, hostile.name, html)
  await openLoaded(hostile, await pages.write(html))
}

const topics = Map.groupBy(ALL_CASES, (hostile) => hostile.topic)

test('every topic that E2 and E8 count is present', () => {
  for (const topic of Object.keys(MINIMUM_PER_TOPIC))
    assert.ok(topics.has(topic), `no cases for ${topic}`)
})

for (const [topic, cases] of topics) {
  test(`hostile cases: ${topic}`, LONG_BROWSER_TEST, async () => {
    const minimum = MINIMUM_PER_TOPIC[topic] ?? 1
    assert.ok(
      cases.length >= minimum,
      `${topic}: ${cases.length} cases, E2 and E8 count ${minimum}`,
    )
    const released: [HostileCase, string][] = []
    for (const hostile of cases) {
      const outcome = await runPack(session, hostile.items(), hostile.options)
      if (hostile.expect === 'rejected') judgeRejection(hostile, outcome)
      else released.push([hostile, assertReleased(hostile, outcome)])
    }
    await inBatches(released, ([hostile, html]) => referee(hostile, html))
  })
}

test('an empty list of items is INVALID_INPUT, not a hostile case', BROWSER_TEST, async () => {
  const sink = { write: async () => undefined }
  await assert.rejects(
    pack([], { verify: chromeVerify(session), sink, route: 'test', version: '0' }),
    (error) => error instanceof PackmeinError && error.code === 'INVALID_INPUT',
  )
})

async function refused(
  raw: Raw,
): Promise<Extract<Awaited<ReturnType<ReturnType<typeof chromeVerify>>>, { ok: false }>> {
  const verdict = await chromeVerify(session)(raw.bytes, raw.tree)
  if (verdict.ok) assert.fail('the verifier released bytes it should refuse')
  return verdict
}

function assertReason(name: string, reason: VerifyFailure, allowed: VerifyFailure[]): void {
  assert.ok(
    allowed.includes(reason),
    `${name}: refused as ${reason}, expected ${allowed.join(' or ')}`,
  )
}

async function runRaw(cases: RawCase[]): Promise<void> {
  for (const hostile of cases) {
    const raw = await hostile.make(clean, session)
    const verdict = await refused(raw)
    assertReason(hostile.name, verdict.reason, hostile.reasons)
  }
}

test(
  'planted bad files are refused, each against its own clean tree',
  LONG_BROWSER_TEST,
  async () => {
    assert.equal(PLANTED.length, 18)
    await runRaw(PLANTED)
  },
)

test('review inputs of E2 are refused as raw bytes', LONG_BROWSER_TEST, () => runRaw(REVIEW_INPUTS))

for (const difference of DIFFERENCES) {
  test(`parse5 and Chrome differ: ${difference.name}`, LONG_BROWSER_TEST, async () => {
    const trees = await differenceTrees(session, clean, difference.markup)
    const verify = chromeVerify(session)
    const asParse5 = await verify(trees.bytes, trees.parse5Reads)
    assert.ok(
      !asParse5.ok && asParse5.reason === difference.whenParse5Reads,
      JSON.stringify(asParse5),
    )
    const listed = await verify(trees.bytes, trees.listed)
    if (difference.whenListed === 'ok') {
      assert.deepEqual(listed, { ok: true })
      const html = textOf(trees.bytes)
      assert.deepEqual(await pages.check(html), [], `${difference.name}: findings with the policy`)
      assert.deepEqual(
        await pages.check(withoutPolicy(html, difference.name)),
        [],
        `${difference.name}: findings with the policy removed`,
      )
    } else {
      assert.ok(!listed.ok && listed.reason === difference.whenListed, JSON.stringify(listed))
    }
  })
}

async function runTampers(attacks: Tamper[], skeleton: Skeleton): Promise<void> {
  for (const attack of attacks) {
    const raw = tampered(skeleton, attack)
    assert.notEqual(textOf(raw.bytes), skeleton.html, `${attack.name}: the edit changed nothing`)
    assertReason(attack.name, (await refused(raw)).reason, attack.reasons)
    const html = textOf(raw.bytes)
    const listed = await chromeVerify(session)(raw.bytes, await readTree(session, html))
    assert.equal(
      listed.ok,
      !attack.scanAlone,
      `${attack.name}: with the tampered text listed as intended, the scan ${attack.scanAlone ? 'must' : 'cannot'} refuse it`,
    )
  }
}

test('E8 token attacks are refused by the tree match or the scan', LONG_BROWSER_TEST, async () => {
  assert.equal(TOKEN_ATTACKS.length, 28)
  await runTampers(TOKEN_ATTACKS, await skeletonOf(tokenPage()))
})

test('E8 attacks added after its review are refused', LONG_BROWSER_TEST, async () => {
  await runTampers(TOKEN_ATTACKS_AFTER_REVIEW, await skeletonOf(tokenPage()))
})

test(
  'E8 srcdoc tampering is refused, inside the frame and at its depth',
  LONG_BROWSER_TEST,
  async () => {
    await runTampers(SRCDOC_ATTACKS, await skeletonOf(framedTokenPage()))
  },
)

test(
  'E4 skeletons with a real handler after a 300-letter run are refused',
  LONG_BROWSER_TEST,
  async () => {
    await runTampers(E4_SKELETONS, await skeletonOf(tokenPage()))
  },
)

for (const poisoned of POISONED) {
  test(`a serializer with a hole: ${poisoned.name}`, LONG_BROWSER_TEST, async () => {
    const html = clean.html.replace('</body>', `${poisoned.fragment}</body>`)
    const asWritten = await readTree(session, html)
    const verdict = await chromeVerify(session)(encodeUtf8(html), asWritten)
    assert.ok(!verdict.ok && verdict.reason === 'violation', JSON.stringify(verdict))
    assert.match(
      verdict.ok ? '' : verdict.detail,
      poisoned.rule,
      `${poisoned.name}: refused by another rule`,
    )
    // The tree match cannot help here, since the intended tree lists the address. With a lax scan
    // this file would be released, and some of these run code, which is what the scan prevents.
    const findings = await pages.check(withoutPolicy(html, poisoned.name))
    assert.ok(findings.length > 0, `${poisoned.name}: the offline check finds nothing`)
    assert.equal(
      findings.some(isBrowserFinding),
      poisoned.runs,
      `${poisoned.name}: what Chrome did`,
    )
  })
}

test(
  'an image 8 frames down is released and the offline scan accepts it',
  LONG_BROWSER_TEST,
  async () => {
    const outcome = await runPack(session, imageBelow(8))
    assert.equal(outcome.error, undefined)
    const html = textOf(outcome.bytes)
    assert.deepEqual(outcome.report?.losses, [])
    assert.deepEqual(await pages.check(html), [])
  },
)
