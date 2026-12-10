// Tests of the state read from a page: forms, dialogs, shadow trees and canvases.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { compareState } from '../src/compare.ts'
import { FIXTURES_ROOT } from '../src/manifest.ts'
import { htmlDocument } from '../src/planted.ts'
import { type FixtureServer, startFixtureServer } from '../src/server.ts'
import { type PageState, readLiveState, readSavedState } from '../src/state.ts'
import { FIXTURE_STATE_THRESHOLDS, failedScores } from '../src/thresholds.ts'
import { BROWSER_TEST, scratchPages, serving } from './offline-helpers.ts'

const SAVED = join(FIXTURES_ROOT, 'state', 'saved.html')
const { write } = scratchPages()

test('state that the saved page holds is kept, extra state costs nothing, and none scores 1', () => {
  assert.deepEqual(compareState(['a:1', 'b:1', 'b:2'], ['b:1', 'a:1', 'b:2', 'c:1']), { state: 1 })
  assert.deepEqual(compareState(['a:1', 'b:1', 'b:2'], ['a:1', 'b:1']), { state: 2 / 3 })
  assert.deepEqual(compareState([], ['a:1']), { state: 1 })
})

test('within a kind, state is kept in order: a swap loses a line and a lost control shifts none', () => {
  const kept = (reference: string[], saved: string[]) => compareState(reference, saved).state
  assert.equal(kept(['value:Ada', 'value:Lovelace'], ['value:Lovelace', 'value:Ada']), 0.5)
  // A control that the saver dropped, and one that it added, early in the page.
  assert.equal(kept(['value:a', 'value:b', 'value:c'], ['value:b', 'value:c']), 2 / 3)
  assert.equal(kept(['value:b', 'value:c'], ['value:a', 'value:b', 'value:c']), 1)
  // Kinds are compared apart, so state of another kind cannot make up for it.
  assert.equal(kept(['radio:checked'], ['checkbox:checked']), 0)
})

let server: FixtureServer
let live: Promise<PageState> | undefined
before(async () => {
  server = await startFixtureServer()
})
after(() => server.close())

/** The state of the live page of the "state" fixture, read once for the whole file. */
function liveState(): Promise<PageState> {
  live ??= readLiveState(`${server.origins[0]}/state/page.html`, server.origins)
  return live
}

test('the state of a live page is what its script set, in every kind', BROWSER_TEST, async () => {
  const state = await liveState()
  assert.deepEqual(state.slice(0, 9), [
    'checkbox:checked',
    'value:Ada',
    'option:Large',
    'value:Lovelace',
    'radio:unchecked',
    'radio:checked',
    'value:Dear Ada',
    'dialog:open',
    'checkbox:checked',
  ])
  assert.match(state[9] ?? '', /^canvas:[0-9a-f]{16}$/)
  assert.equal(state.length, 10)
})

test('the saved file of "state" holds all the live state', BROWSER_TEST, async () => {
  const scores = compareState(await liveState(), await readSavedState(SAVED))
  assert.deepEqual(failedScores(scores, FIXTURE_STATE_THRESHOLDS), [])
  // Two reads of one page agree, canvas included.
  assert.deepEqual(
    await readLiveState(`${server.origins[0]}/state/page.html`, server.origins),
    await liveState(),
  )
})

/** The planted changes, each of a saved file's text, that must fail the state. */
const PLANTED: Record<string, [from: string, to: string] | ((html: string) => string)> = {
  'an unchecked checkbox': [
    '<input type="checkbox" checked> I agree',
    '<input type="checkbox"> I agree',
  ],
  'a changed text field': ['value="Ada"', 'value="Grace"'],
  'two text fields that swap their values': (html) =>
    html
      .replace('value="Ada"', 'value="@@"')
      .replace('value="Lovelace"', 'value="Ada"')
      .replace('value="@@"', 'value="Lovelace"'),
  'another option selected': [
    '<option>Small</option><option selected>Large</option>',
    '<option selected>Small</option><option>Large</option>',
  ],
  'the other radio checked': [
    '<input type="radio" name="plan"> Free</label>\n<label><input type="radio" name="plan" checked> Paid',
    '<input type="radio" name="plan" checked> Free</label>\n<label><input type="radio" name="plan"> Paid',
  ],
  'a changed text area': ['>Dear Ada</textarea>', '>Dear Grace</textarea>'],
  'a closed dialog': ['<dialog open>', '<dialog>'],
  'an unchecked checkbox in the shadow tree': [
    '<input type="checkbox" checked> Checked inside',
    '<input type="checkbox"> Checked inside',
  ],
  'a blank canvas': (html) =>
    html.replace(/ style="background:url\(data:image\/png;base64,[^)]*\)"/, ''),
}

for (const [what, change] of Object.entries(PLANTED))
  test(`a saved file with ${what} fails the state`, BROWSER_TEST, async () => {
    const html = await readFile(SAVED, 'utf8')
    const changed = typeof change === 'function' ? change(html) : html.replace(change[0], change[1])
    assert.notEqual(changed, html, 'the change left the file as it was')
    const scores = compareState(await liveState(), await readSavedState(await write(changed)))
    assert.ok(failedScores(scores, FIXTURE_STATE_THRESHOLDS).length > 0, `${scores.state}`)
  })

test('the value of a password field is not state', BROWSER_TEST, async () => {
  const body =
    '<input type="password" value="hunter2"><input type="hidden" value="secret"><input value="shown">'
  await serving({ body }, async (other, url) => {
    assert.deepEqual(await readLiveState(url, other.origins), ['value:shown'])
  })
})

/**
 * A form of ordinary and secret fields, as a person left it (`filled`) or as a saver that removes
 * secrets saves it. The name field takes `name` as its value.
 */
function paymentForm(filled: boolean, name: string): string {
  const secret = (value: string) => (filled ? ` value="${value}"` : '')
  return `<input autocomplete="name" value="${name}">
<input type="text" autocomplete="cc-number"${secret('4111111111111111')}>
<input autocomplete="Section-Pay BILLING CC-CSC"${secret('123')}>
<input type="text" autocomplete="one-time-code"${secret('987654')}>
<input type="text" autocomplete="current-password"${secret('hunter2')}>
<textarea autocomplete="Section-Login NEW-PASSWORD">${filled ? 'swordfish' : ''}</textarea>
<textarea autocomplete="cc-name">${filled ? 'Ada Lovelace' : ''}</textarea>
<select autocomplete="cc-exp-month"><optgroup label="Months"><option>01</option><option${filled ? ' selected' : ''}>02</option></optgroup></select>`
}

test(
  'the value of a payment field or a one-time code is not state, and an ordinary one is',
  BROWSER_TEST,
  async () => {
    await serving({ body: paymentForm(true, 'Ada') }, async (other, url) => {
      assert.deepEqual(await readLiveState(url, other.origins), ['value:Ada'])
    })
  },
)

test(
  'a saved file that drops the secret values passes the state, and a changed ordinary value fails',
  BROWSER_TEST,
  async () => {
    await serving({ body: paymentForm(true, 'Ada') }, async (other, url) => {
      const reference = await readLiveState(url, other.origins)
      const savedState = async (name: string) =>
        readSavedState(await write(htmlDocument(paymentForm(false, name))))
      const kept = compareState(reference, await savedState('Ada'))
      assert.deepEqual(failedScores(kept, FIXTURE_STATE_THRESHOLDS), [])
      const changed = compareState(reference, await savedState('Grace'))
      assert.ok(failedScores(changed, FIXTURE_STATE_THRESHOLDS).length > 0, `${changed.state}`)
    })
  },
)

test(
  'a dialog is open by its attribute, and inputs of other types hold values',
  BROWSER_TEST,
  async () => {
    const body =
      '<div style="display:none"><dialog open>hidden</dialog></div><input type="time" value="10:00"><input type="foo" value="x">'
    await serving({ body }, async (other, url) => {
      assert.deepEqual(await readLiveState(url, other.origins), [
        'dialog:open',
        'value:10:00',
        'value:x',
      ])
    })
  },
)

test(
  'a canvas that is off the screenshot says so and does not read another place',
  BROWSER_TEST,
  async () => {
    const body = (color: string) =>
      `<canvas width="50" height="20" style="position:absolute;left:-90px;top:0"></canvas><canvas width="50" height="20" style="position:absolute;top:2000px;left:0"></canvas><div style="position:fixed;right:0;bottom:0;width:30px;height:30px;background:${color}"></div>`
    const lines: string[][] = []
    for (const color of ['green', 'red'])
      await serving({ body: body(color) }, async (other, url) => {
        lines.push(await readLiveState(url, other.origins))
      })
    assert.deepEqual(lines[0], ['canvas:outside', 'canvas:outside'])
    assert.deepEqual(lines[1], lines[0])
  },
)

test(
  'a canvas is read where it is scrolled to, as one that was never scrolled',
  BROWSER_TEST,
  async () => {
    const draw = `<script>const c = document.getElementById('c').getContext('2d'); c.fillStyle = 'rgb(200 30 30)'; c.fillRect(5, 5, 40, 20)</script>`
    const page = (spacer: number, scroll: number) =>
      `<div style="height:${spacer}px"></div><canvas id="c" width="60" height="30"></canvas><div style="height:2000px"></div>${draw}<script>scrollTo(0, ${scroll})</script>`
    const lines: string[] = []
    for (const [spacer, scroll] of [
      [1500, 1200],
      [300, 0],
    ] as const)
      await serving({ body: page(spacer, scroll) }, async (other, url) => {
        lines.push(...(await readLiveState(url, other.origins)))
      })
    assert.match(lines[0] ?? '', /^canvas:[0-9a-f]{16}$/)
    assert.equal(lines[0], lines[1])
  },
)
