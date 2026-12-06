import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CdpError } from '../src/client.ts'
import { readText, readWalk, SLICE_CHARS } from '../src/walk-read.ts'
import { contextGone, vmSession } from './vm-session.ts'

const HOLDER = 'pm_holder'
const textOf = (text: string) => JSON.stringify(text)

test('a text of several slices arrives whole, in pieces of at most the slice size', async () => {
  const text = 'abcdefghij'.repeat(1000)
  const { session, expressions } = vmSession()
  const read = await readText(session, 1, textOf(text), { holder: HOLDER, sliceChars: 3000 })
  assert.equal(read, text)
  // One call to keep the text, four slices, one release.
  assert.equal(expressions.length, 6)
})

test('a text above the default slice size arrives byte for byte', async () => {
  const text = `${'é€😀'.repeat(SLICE_CHARS / 2)}end`
  assert.ok(text.length > 2 * SLICE_CHARS)
  const { session } = vmSession()
  assert.equal(await readText(session, 1, textOf(text), { holder: HOLDER }), text)
})

test('a cut never separates the two halves of a surrogate pair', async () => {
  const text = '😀'.repeat(40)
  const { session } = vmSession()
  const pieces: string[] = []
  const original = session.send.bind(session)
  session.send = async (method, params, options) => {
    const answer = (await original(method, params, options)) as {
      result?: { value?: { piece?: string } }
    }
    const piece = answer.result?.value?.piece
    if (piece !== undefined) pieces.push(piece)
    return answer as never
  }
  assert.equal(await readText(session, 1, textOf(text), { holder: HOLDER, sliceChars: 3 }), text)
  assert.ok(pieces.length > 1)
  for (const piece of pieces) assert.equal(piece.isWellFormed(), true)
})

test('the text is released from the context after a read, and after a failed one', async () => {
  const good = vmSession()
  await readText(good.session, 1, textOf('x'.repeat(100)), { holder: HOLDER, sliceChars: 10 })
  assert.equal(good.holds(HOLDER), false)

  let slices = 0
  const failing = vmSession(
    {},
    {
      failOn: (expression) =>
        expression.includes('slice(') && ++slices === 2 ? contextGone() : undefined,
    },
  )
  await assert.rejects(
    readText(failing.session, 1, textOf('x'.repeat(100)), { holder: HOLDER, sliceChars: 10 }),
    { code: 'NAVIGATION' },
  )
  assert.equal(failing.holds(HOLDER), false)
})

test('a context that a navigation destroyed is NAVIGATION, not a protocol failure', async () => {
  const { session } = vmSession({}, { failOn: () => contextGone() })
  await assert.rejects(readText(session, 1, textOf('x'), { holder: HOLDER }), {
    code: 'NAVIGATION',
    message: /gone before it was copied/,
  })
})

test('a page that answers a read with a piece that does not fit is a protocol failure', async () => {
  const lies = [
    { piece: 'ab', end: 5 },
    { piece: 'abc', end: 0 },
    { piece: 'abc', end: 99 },
    { piece: 3, end: 3 },
    null,
  ]
  for (const lie of lies) {
    const { session } = vmSession({}, {})
    const original = session.send.bind(session)
    session.send = async (method, params, options) =>
      String((params as { expression?: string })?.expression).includes('slice(')
        ? ({ result: { value: lie } } as never)
        : original(method, params, options)
    await assert.rejects(readText(session, 1, textOf('abcdef'), { holder: HOLDER }), (error) => {
      assert.ok(error instanceof CdpError)
      assert.equal(error.kind, 'protocol')
      return true
    })
  }
})

test('a result that is not text, or a length that is not a count, is a failure', async () => {
  const { session } = vmSession()
  await assert.rejects(readText(session, 1, '42', { holder: HOLDER }), { kind: 'protocol' })
  const wrongLength = vmSession({ 'Runtime.evaluate': undefined })
  wrongLength.session.send = async () => ({ result: { value: -1 } }) as never
  await assert.rejects(readText(wrongLength.session, 1, textOf('x'), { holder: HOLDER }), {
    kind: 'protocol',
  })
})

test('a slice size below two characters is INVALID_INPUT before anything is sent', async () => {
  const { session, expressions } = vmSession()
  await assert.rejects(readText(session, 1, textOf('x'), { holder: HOLDER, sliceChars: 1 }), {
    code: 'INVALID_INPUT',
  })
  assert.equal(expressions.length, 0)
})

test('an aborted signal stops the read', async () => {
  const { session } = vmSession()
  session.send = async (_method, _params, options) => {
    if (options?.signal?.aborted) throw options.signal.reason
    return { result: { value: 1 } } as never
  }
  const stop = new AbortController()
  stop.abort(new Error('stopped'))
  await assert.rejects(readText(session, 1, textOf('x'), { holder: HOLDER, signal: stop.signal }), {
    message: 'stopped',
  })
})

test('readWalk parses the text, and text that is not JSON is a protocol failure', async () => {
  const { session } = vmSession()
  const walk = { records: [{ kind: 'frame', url: 'https://a.test/' }], note: 'é😀\u0000' }
  assert.deepEqual(
    await readWalk(session, 1, `JSON.stringify(${JSON.stringify(walk)})`, {
      holder: HOLDER,
      sliceChars: 7,
    }),
    walk,
  )
  await assert.rejects(readWalk(session, 1, textOf('not json'), { holder: HOLDER }), {
    kind: 'protocol',
  })
})

test('a result over the most that the host reads is refused before any slice is read', async () => {
  const { session, expressions } = vmSession()
  await assert.rejects(
    readText(session, 1, textOf('x'.repeat(100)), { holder: HOLDER, maxChars: 99 }),
    { code: 'INVALID_INPUT', message: /over the 99 that the host reads/ },
  )
  // The text was kept and released, and no slice was asked for.
  assert.equal(
    expressions.some((expression) => expression.includes('.slice(')),
    false,
  )
  assert.equal(expressions.length, 2)
})

test('a script error that names the missing hook is hook-missing', async () => {
  const { session } = vmSession()
  await assert.rejects(
    readText(session, 1, "(() => { throw new Error('packmein-hook-missing') })()", {
      holder: HOLDER,
    }),
    { kind: 'hook-missing' },
  )
})

test('an error reply that is not about a lost context is not called a navigation', async () => {
  const { session } = vmSession(
    {},
    { failOn: () => new CdpError('command', 'Invalid parameters', { chromeCode: -32602 }) },
  )
  await assert.rejects(readText(session, 1, textOf('x'), { holder: HOLDER }), { kind: 'command' })
})
