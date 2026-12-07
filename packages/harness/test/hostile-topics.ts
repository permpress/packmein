// The test bodies of the hostile cases, by topic: each case goes through `pack` with the Chrome
// verifier. A released case is then opened offline twice, with its policy and without, and must
// show no script, request or connection. A rejected case must be refused by the layer it names,
// and the sink must hold nothing. See `Layer` for why each case names that layer.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import type { HostileCase } from './hostile-cases.ts'
import { assertInert } from './hostile-referee.ts'
import { type Outcome, runPack } from './hostile-run.ts'
import { LONG_BROWSER_TEST, openHostileSession, textOf } from './hostile-session.ts'
import { MINIMUM_PER_TOPIC, TOPIC_FILES, topics } from './hostile-topic-list.ts'
import { openLimitedSession } from './step-limit.ts'

const CHARSET_TAG = '<meta charset="utf-8">'
/** A browser looks for the charset in the first 1,024 bytes. */
const CHARSET_SNIFF_BYTES = 1024
/** Each file load starts a Chrome of its own, so more at once only slows a loaded machine. */
const FILE_LOADS_AT_ONCE = 2

const chrome = openHostileSession()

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
  const reportText = JSON.stringify(outcome.report)
  for (const pattern of hostile.absentFromReport ?? []) {
    assert.doesNotMatch(reportText, pattern, `${name}: ${pattern} is in the report`)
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
  if (hostile.by === 'serializer' || hostile.by === 'rewriter') {
    assert.ok(hostile.losses?.length, `${name}: a ${hostile.by} case names the loss it expects`)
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
  await assertInert(chrome.pages, hostile.name, html)
  await openLoaded(hostile, await chrome.pages.write(html))
}

/**
 * Defines the test of each topic of the topics file at `testFile` (pass `import.meta.filename`),
 * whose name gives its number: `hostile-topics-2.test.ts` runs the second list of `TOPIC_FILES`.
 */
export function defineTopicTests(testFile: string): void {
  const fileNumber = Number(/hostile-topics-(\d+)\.test\.ts$/.exec(testFile)?.[1])
  const topicNames = TOPIC_FILES[fileNumber - 1]
  if (!topicNames) throw new Error(`there is no topic list for topics file ${fileNumber}`)
  for (const topic of topicNames) {
    const cases = topics.get(topic)
    if (!cases) throw new Error(`no cases for the topic ${topic}`)
    test(`hostile cases: ${topic}`, LONG_BROWSER_TEST, async () => {
      const minimum = MINIMUM_PER_TOPIC[topic] ?? 1
      assert.ok(
        cases.length >= minimum,
        `${topic}: ${cases.length} cases, E2 and E8 count ${minimum}`,
      )
      const released: [HostileCase, string][] = []
      for (const hostile of cases) {
        const outcome = await runPack(chrome.session, hostile.items(), hostile.options)
        if (hostile.expect === 'rejected') judgeRejection(hostile, outcome)
        else released.push([hostile, assertReleased(hostile, outcome)])
      }
      await inBatches(released, ([hostile, html]) => referee(hostile, html))
    })
  }
}
