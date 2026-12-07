// E2's hand-written hostile cases that are not run by topic, and E8's attacks, run through `pack`
// with the Chrome verifier. The cases by topic run in hostile-topics-1.test.ts to -3. Each bad file
// must be refused by the layer it names, and the sink must hold nothing.
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { test } from 'node:test'
import { encodeUtf8, PackmeinError, pack, type VerifyFailure } from '@packmein/core'
import { chromeVerify } from '../src/in-chrome.ts'
import {
  DIFFERENCES,
  differenceTrees,
  PLANTED,
  type Raw,
  type RawCase,
  REVIEW_INPUTS,
} from './hostile-bad-files.ts'
import { imageBelow } from './hostile-cases-resources.ts'
import { withoutPolicy } from './hostile-referee.ts'
import { readTree, runPack, type Skeleton, skeletonOf } from './hostile-run.ts'
import { LONG_BROWSER_TEST, openHostileSession, textOf } from './hostile-session.ts'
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
import { MINIMUM_PER_TOPIC, TOPIC_FILES, topics } from './hostile-topic-list.ts'
import { BROWSER_TEST, isBrowserFinding } from './offline-helpers.ts'

const chrome = openHostileSession()

test('every topic that E2 and E8 count is present, and runs in exactly one topics file', () => {
  for (const topic of Object.keys(MINIMUM_PER_TOPIC))
    assert.ok(topics.has(topic), `no cases for ${topic}`)
  assert.deepEqual([...TOPIC_FILES.flat()].sort(), [...topics.keys()].sort())
  const topicsFiles = readdirSync(import.meta.dirname).filter((name) =>
    /^hostile-topics-\d+\.test\.ts$/.test(name),
  )
  assert.equal(topicsFiles.length, TOPIC_FILES.length, 'a topic list has no hostile-topics file')
})

test('an empty list of items is INVALID_INPUT, not a hostile case', BROWSER_TEST, async () => {
  const sink = { write: async () => undefined }
  await assert.rejects(
    pack([], { verify: chromeVerify(chrome.session), sink, route: 'test', version: '0' }),
    (error) => error instanceof PackmeinError && error.code === 'INVALID_INPUT',
  )
})

async function refused(
  raw: Raw,
): Promise<Extract<Awaited<ReturnType<ReturnType<typeof chromeVerify>>>, { ok: false }>> {
  const verdict = await chromeVerify(chrome.session)(raw.bytes, raw.tree)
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
    const raw = await hostile.make(chrome.clean, chrome.session)
    const verdict = await refused(raw)
    assertReason(hostile.name, verdict.reason, hostile.reasons)
  }
}

test(
  'planted bad files are refused, each against its own chrome.clean tree',
  LONG_BROWSER_TEST,
  async () => {
    assert.equal(PLANTED.length, 18)
    await runRaw(PLANTED)
  },
)

test('review inputs of E2 are refused as raw bytes', LONG_BROWSER_TEST, () => runRaw(REVIEW_INPUTS))

for (const difference of DIFFERENCES) {
  test(`parse5 and Chrome differ: ${difference.name}`, LONG_BROWSER_TEST, async () => {
    const trees = await differenceTrees(chrome.session, chrome.clean, difference.markup)
    const verify = chromeVerify(chrome.session)
    const asParse5 = await verify(trees.bytes, trees.parse5Reads)
    assert.ok(
      !asParse5.ok && asParse5.reason === difference.whenParse5Reads,
      JSON.stringify(asParse5),
    )
    const listed = await verify(trees.bytes, trees.listed)
    if (difference.whenListed === 'ok') {
      assert.deepEqual(listed, { ok: true })
      const html = textOf(trees.bytes)
      assert.deepEqual(
        await chrome.pages.check(html),
        [],
        `${difference.name}: findings with the policy`,
      )
      assert.deepEqual(
        await chrome.pages.check(withoutPolicy(html, difference.name)),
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
    const listed = await chromeVerify(chrome.session)(
      raw.bytes,
      await readTree(chrome.session, html),
    )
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
    const html = chrome.clean.html.replace('</body>', `${poisoned.fragment}</body>`)
    const asWritten = await readTree(chrome.session, html)
    const verdict = await chromeVerify(chrome.session)(encodeUtf8(html), asWritten)
    assert.ok(!verdict.ok && verdict.reason === 'violation', JSON.stringify(verdict))
    assert.match(
      verdict.ok ? '' : verdict.detail,
      poisoned.rule,
      `${poisoned.name}: refused by another rule`,
    )
    // The tree match cannot help here, since the intended tree lists the address. With a lax scan
    // this file would be released, and some of these run code, which is what the scan prevents.
    const findings = await chrome.pages.check(withoutPolicy(html, poisoned.name))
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
    const outcome = await runPack(chrome.session, imageBelow(8))
    assert.equal(outcome.error, undefined)
    const html = textOf(outcome.bytes)
    assert.deepEqual(outcome.report?.losses, [])
    assert.deepEqual(await chrome.pages.check(html), [])
  },
)
