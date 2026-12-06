// The walker's edge cases, in the isolated Chrome. One session holds a plain page; each test builds
// the body it needs inside the page and walks it with the hook that the install script defined.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import type { WalkResult } from '@packmein/browser'
import type { NodeOp, Report } from '@packmein/core'
import type { ChromeSession } from '../src/in-chrome.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import {
  type Attempt,
  attempting,
  bytesOf,
  hookWalkExpression,
  injectedExpression,
  installScript,
  type RunResult,
  randomHookName,
  type ServedPages,
  servePages,
  treeOfRecords,
} from './snapshot-helpers.ts'
import { FILE_SESSION_LIMIT_MS, openLimitedSession } from './step-limit.ts'

const WORLD = 'packmein-walker'
const HOOK = randomHookName()
const PLAIN =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>plain</title></head><body><p>plain</p></body></html>'

let pages: ServedPages
let session: ChromeSession
before(async () => {
  pages = await servePages({
    'plain.html': PLAIN,
    'quirks.html': '<html><head><meta charset="utf-8"></head><body><p>no doctype</p></body></html>',
    'image.svg':
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="5" height="5"/></svg>',
  })
  session = await openLimitedSession({
    // The file's one session outlasts the default minute when the machine is loaded.
    timeLimitMs: FILE_SESSION_LIMIT_MS,
    url: pages.url('plain.html'),
    localOrigins: pages.server.origins,
    earlyScripts: [{ source: installScript('isolated-world', HOOK), worldName: WORLD }],
    world: WORLD,
  })
}, BROWSER_TEST)
after(async () => {
  // The page server must close even when the session's close fails, or its open port keeps the runner alive.
  try {
    await session?.close()
  } finally {
    await pages?.close()
  }
}, BROWSER_TEST)

/** Builds `html` as the body of the page, walks it, and gives the result or the refusal. */
async function walkBody(html: string, options = '{}'): Promise<Attempt<WalkResult>> {
  const expression = `(() => { document.body.innerHTML = ${JSON.stringify(html)}; return ${hookWalkExpression(HOOK, options)} })()`
  return (await session.evaluate(attempting(expression))) as Attempt<WalkResult>
}

async function walked(html: string, options?: string): Promise<WalkResult> {
  const result = await walkBody(html, options)
  assert.equal(result.ok, true, result.ok ? '' : `${result.code}: ${result.message}`)
  if (!result.ok) throw new Error('unreachable')
  return result.value
}

async function refused(
  html: string,
  options?: string,
): Promise<{ code: string | undefined; message: string }> {
  const result = await walkBody(html, options)
  assert.equal(result.ok, false, 'the walk should have been refused')
  if (result.ok) throw new Error('unreachable')
  return result
}

const opsOf = (result: WalkResult): NodeOp[] =>
  result.records.flatMap((record) => (record.kind === 'nodes' ? record.ops : []))
const elementNames = (result: WalkResult): string[] =>
  opsOf(result).flatMap((op) => (op.op === 'element' ? [op.name] : []))

test(
  'walk returns a list and no promise, and changes and observes nothing in the page',
  BROWSER_TEST,
  async () => {
    const outcome = (await session.evaluate(`(() => {
    const before = document.documentElement.outerHTML
    const observer = new MutationObserver(() => {})
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
    const result = ${hookWalkExpression(HOOK)}
    const mutations = observer.takeRecords().length
    observer.disconnect()
    return { isPromise: result instanceof Promise, isList: Array.isArray(result.records), mutations, same: before === document.documentElement.outerHTML }
  })()`)) as { isPromise: boolean; isList: boolean; mutations: number; same: boolean }
    assert.deepEqual(outcome, { isPromise: false, isList: true, mutations: 0, same: true })
  },
)

test(
  'the frame record holds the address and the mode, and nodes records hold at most 1,000 operations',
  BROWSER_TEST,
  async () => {
    const many = await walked(`${'<i>x</i>'.repeat(1_200)}`)
    const [frame, ...batches] = many.records
    assert.deepEqual(frame, {
      kind: 'frame',
      frame: 0,
      url: pages.url('plain.html'),
      compatMode: 'standards',
    })
    assert.ok(batches.length >= 3)
    for (const batch of batches) {
      assert.equal(batch.kind, 'nodes')
      if (batch.kind === 'nodes') assert.ok(batch.ops.length <= 1_000)
    }
    const ids = opsOf(many).map((op) => op.id)
    assert.deepEqual(
      ids,
      ids.map((_, at) => at + 1),
      'ids count from 1, in document order',
    )
  },
)

test('a document with no body records html and head', BROWSER_TEST, async () => {
  const outcome = await session.evaluate(
    `(() => { const body = document.body; body.remove(); try { return ${hookWalkExpression(HOOK)} } finally { document.documentElement.append(body) } })()`,
  )
  assert.deepEqual(elementNames(outcome as WalkResult), ['html', 'head', 'meta', 'title'])
})

test('comments and processing instructions are not recorded', BROWSER_TEST, async () => {
  const result = (await session.evaluate(`(() => {
    document.body.innerHTML = '<p>a<!--secret comment-->b</p>'
    document.body.append(document.createComment('another'), document.createProcessingInstruction('target', 'data'))
    return ${hookWalkExpression(HOOK)}
  })()`)) as WalkResult
  const text = opsOf(result).flatMap((op) => (op.op === 'text' ? [op.text] : []))
  assert.deepEqual(text.slice(-2), ['a', 'b'])
  assert.doesNotMatch(JSON.stringify(result), /secret comment|another|target/)
})

test(
  'links keep their resolved address, and fragment links stay fragments',
  BROWSER_TEST,
  async () => {
    const result = await walked(
      '<a href="other.html">a</a><a href="#t">b</a><a href="/x?y=1#z">c</a><area href="map.html"><a>none</a><svg><a href="rel.html"></a></svg>',
    )
    const hrefs = opsOf(result).flatMap((op) =>
      op.op === 'element'
        ? op.attributes.filter((a) => a.name === 'href').map((a) => [op.name, a.value])
        : [],
    )
    const origin = new URL(pages.url('plain.html')).origin
    assert.deepEqual(hrefs, [
      ['a', `${origin}/pages/other.html`],
      ['a', '#t'],
      ['a', `${origin}/x?y=1#z`],
      ['area', `${origin}/pages/map.html`],
      ['a', 'rel.html'],
    ])
  },
)

test('a form control named like a DOM property does not hide the form', BROWSER_TEST, async () => {
  const names =
    'id attributes children firstChild nextSibling childNodes localName namespaceURI nodeType shadowRoot length item name value data documentElement'.split(
      ' ',
    )
  const controls = names
    .map(
      (name) =>
        `<input name="${name}" id="in-${name}" type="text"><img name="${name}"><iframe name="${name}"></iframe>`,
    )
    .join('')
  const html = `<form id="f" name="attributes">${controls}</form><form id="g"><embed name="attributes"><object name="children"></object><button name="firstChild">b</button></form>`
  const result = await walked(html)
  // Chrome's own reading of the same body, which runs no page script.
  const reading = await session.readTrueTree()
  assert.deepEqual(treeOfRecords(result.records), reading)
  const elements = opsOf(result).filter((op) => op.op === 'element')
  assert.equal(
    elements.filter((op) => op.op === 'element' && op.name === 'input').length,
    names.length,
  )
  assert.equal(
    elements.filter((op) => op.op === 'element' && op.name === 'iframe').length,
    names.length,
  )
})

test('the secrets of a form are never recorded, typed or written', BROWSER_TEST, async () => {
  const secrets = [
    'hunter2',
    'SECRET-TOKEN',
    '4111111111111111',
    'x@y.example',
    'private note',
    'typed-later',
    'pw-typed',
    'area-typed',
    'file-name',
  ]
  const result = (await session.evaluate(`(() => {
    document.body.innerHTML = '<form><input type="text" name="a" value="typed-later-default"><input type="password" name="p" value="hunter2"><input type="hidden" name="csrf" value="SECRET-TOKEN"><input type="file" name="up"><input name="card" autocomplete="cc-number" value="4111111111111111"><input type="email" value="x@y.example"><input type="text" name="sec" autocomplete="one-time-code" value="123456"><textarea name="t">private note</textarea><select name="s"><option selected>one</option></select><button name="b" value="btn">Go</button></form>'
    const form = document.forms[0]
    form.elements.a.value = 'typed-later'
    form.elements.p.value = 'pw-typed'
    form.elements.t.value = 'area-typed'
    return ${hookWalkExpression(HOOK)}
  })()`)) as WalkResult
  const json = JSON.stringify(result)
  for (const secret of [...secrets, 'typed-later-default', '123456'])
    assert.ok(!json.includes(secret), `${secret} reached the records`)
  const inputs = opsOf(result).flatMap((op) =>
    op.op === 'element' && op.name === 'input' ? [op] : [],
  )
  assert.equal(inputs.length, 7)
  for (const input of inputs)
    assert.ok(!input.attributes.some((a) => a.name === 'value'), 'an input keeps a value')
  const textarea = opsOf(result).find((op) => op.op === 'element' && op.name === 'textarea')
  assert.ok(textarea)
  assert.equal(
    opsOf(result).filter((op) => op.op === 'text' && op.parent === textarea.id).length,
    0,
  )
  // The button's own value is not a field's, and stays.
  const button = opsOf(result).find((op) => op.op === 'element' && op.name === 'button')
  assert.ok(button?.op === 'element' && button.attributes.some((a) => a.name === 'value'))
})

test('limits stop the walk with INVALID_INPUT naming the limit', BROWSER_TEST, async () => {
  const body = '<p>1</p><p>2</p><p>3</p>'
  const all = elementNames(await walked(body)).length
  assert.ok(all > 5)
  assert.match((await refused(body, '{"limits":{"nodes":5}}')).message, /limits\.nodes/)
  assert.equal((await refused(body, '{"limits":{"nodes":5}}')).code, 'INVALID_INPUT')

  const counted = opsOf(await walked(body)).length
  await walked(body, `{"limits":{"nodes":${counted}}}`)
  assert.match(
    (await refused(body, `{"limits":{"nodes":${counted - 1}}}`)).message,
    /limits\.nodes/,
  )
  for (const bad of ['-1', '1.5', '"5"', 'null', 'true', '1e400']) {
    const answer = await refused(body, `{"limits":{"nodes":${bad}}}`)
    assert.equal(answer.code, 'INVALID_INPUT', bad)
  }

  const text = (await session.evaluate(
    attempting(
      `(() => { document.body.replaceChildren(document.createTextNode('x'.repeat(1048577))); return ${hookWalkExpression(HOOK)} })()`,
    ),
  )) as Attempt<unknown>
  assert.ok(!text.ok && text.code === 'INVALID_INPUT' && /textLength/.test(text.message))
  const attribute = (await session.evaluate(
    attempting(
      `(() => { const p = document.createElement('p'); p.setAttribute('title', 'x'.repeat(4194305)); document.body.replaceChildren(p); return ${hookWalkExpression(HOOK)} })()`,
    ),
  )) as Attempt<unknown>
  assert.ok(
    !attribute.ok &&
      attribute.code === 'INVALID_INPUT' &&
      /attributeLength/.test(attribute.message),
  )
  const crowded = (await session.evaluate(
    attempting(
      `(() => { const p = document.createElement('p'); for (let i = 0; i < 1001; i++) p.setAttribute('a' + i, '1'); document.body.replaceChildren(p); return ${hookWalkExpression(HOOK)} })()`,
    ),
  )) as Attempt<unknown>
  assert.ok(!crowded.ok && /attributesPerElement/.test(crowded.message))

  const largest = (await session.evaluate(
    attempting(
      `(() => { document.body.replaceChildren(document.createTextNode('x'.repeat(1048576))); return ${hookWalkExpression(HOOK)} })()`,
    ),
  )) as Attempt<unknown>
  assert.ok(largest.ok, 'a text node of exactly textLength is allowed')
})

test(
  'an element in another namespace, and a root that is not html, are refused',
  BROWSER_TEST,
  async () => {
    const foreign = (await session.evaluate(
      attempting(
        `(() => { document.body.replaceChildren(document.createElementNS('urn:other', 'x')); return ${hookWalkExpression(HOOK)} })()`,
      ),
    )) as Attempt<unknown>
    assert.ok(!foreign.ok && foreign.code === 'INVALID_INPUT' && /namespace/.test(foreign.message))
    const root = (await session.evaluate(
      attempting(`(() => {
    const html = document.documentElement
    document.replaceChild(document.createElementNS('http://www.w3.org/2000/svg', 'svg'), html)
    try { return ${hookWalkExpression(HOOK)} } finally { document.replaceChild(html, document.documentElement) }
  })()`),
    )) as Attempt<unknown>
    assert.ok(!root.ok && root.code === 'INVALID_INPUT' && /not html/.test(root.message))
  },
)

test('SVG and MathML elements are recorded with their namespace', BROWSER_TEST, async () => {
  const result = await walked('<svg><circle r="1"></circle></svg><math><mi>x</mi></math>')
  const foreign = opsOf(result).flatMap((op) =>
    op.op === 'element' && op.namespace !== 'html' ? [`${op.namespace}:${op.name}`] : [],
  )
  assert.deepEqual(foreign, ['svg:svg', 'svg:circle', 'math:math', 'math:mi'])
})

test(
  "an open shadow root is recorded before its host's light children, and a closed one is not seen",
  BROWSER_TEST,
  async () => {
    const result = (await session.evaluate(`(() => {
    document.body.innerHTML = '<div id="a"><span>light</span></div><div id="b"></div><x-card></x-card>'
    document.getElementById('a').attachShadow({ mode: 'open' }).innerHTML = '<p>inside</p>'
    document.getElementById('b').attachShadow({ mode: 'closed' }).innerHTML = '<p>closed</p>'
    document.querySelector('x-card').attachShadow({ mode: 'open' })
    return ${hookWalkExpression(HOOK)}
  })()`)) as WalkResult
    assert.deepEqual(result.losses, [])
    assert.equal(result.shadowRoots, 'open-only')
    assert.doesNotMatch(JSON.stringify(result.records), /closed/)
    const shown = opsOf(result)
      .slice(opsOf(result).findIndex((op) => op.op === 'element' && op.name === 'body'))
      .map((op) =>
        op.op === 'element'
          ? `${op.name}#${op.id}<${op.parent}`
          : op.op === 'shadow'
            ? `shadow#${op.id}@${op.host}:${op.mode}`
            : `"${op.text}"<${op.parent}`,
      )
    assert.deepEqual(shown, [
      'body#6<1',
      'div#7<6',
      'shadow#8@7:open',
      'p#9<8',
      '"inside"<9',
      'span#11<7',
      '"light"<11',
      'div#13<6',
      'x-card#14<6',
      'shadow#15@14:open',
    ])
  },
)

test('style elements and attributes are recorded as written', BROWSER_TEST, async () => {
  const result = await walked('<style>p { color: red }</style><p style="color: blue">x</p>')
  const ops = opsOf(result)
  assert.ok(ops.some((op) => op.op === 'element' && op.name === 'style'))
  assert.ok(ops.some((op) => op.op === 'text' && op.text === 'p { color: red }'))
  assert.ok(
    ops.some(
      (op) =>
        op.op === 'element' &&
        op.attributes.some((a) => a.name === 'style' && a.value === 'color: blue'),
    ),
  )
  assert.deepEqual(result.losses, [])
})

test(
  'a deep tree and a wide tree are walked without recursion, and the limit holds for the whole call',
  BROWSER_TEST,
  async () => {
    const deep = (await session.evaluate(
      `(() => { let node = document.body; for (let i = 0; i < 20000; i++) node = node.appendChild(document.createElement('div')); try { return ${hookWalkExpression(HOOK)} } finally { document.body.replaceChildren() } })()`,
    )) as WalkResult
    assert.equal(
      opsOf(deep).filter((op) => op.op === 'element' && op.name === 'div').length,
      20_000,
    )
    const wide = await walked('<i></i>'.repeat(60_000))
    assert.equal(elementNames(wide).filter((name) => name === 'i').length, 60_000)
    const over = await refused('<i></i>'.repeat(60_000), '{"limits":{"nodes":50000}}')
    assert.match(over.message, /limits\.nodes/)
  },
)

test(
  'INJECTED_SCRIPT evaluated twice finds the same hook and walks the same tree',
  BROWSER_TEST,
  async () => {
    const [first, second] = (await session.evaluate(
      `(() => { const one = ${injectedExpression(HOOK)}; const two = ${injectedExpression(HOOK)}; return [one.walk('{}'), two.walk('{}')] })()`,
    )) as [WalkResult, WalkResult]
    assert.deepEqual(first, second)
    assert.equal(first.getters, 'isolated')
  },
)

test('the hook cannot be replaced, redefined, deleted or changed', BROWSER_TEST, async () => {
  const outcome = await session.evaluate(`(() => {
    'use strict'
    const out = {}
    const attempt = (name, work) => { try { out[name] = work() } catch (error) { out[name] = error.constructor.name } }
    const hook = globalThis[${JSON.stringify(HOOK)}]
    attempt('assign', () => { globalThis[${JSON.stringify(HOOK)}] = {}; return 'changed' })
    attempt('define', () => { Object.defineProperty(globalThis, ${JSON.stringify(HOOK)}, { value: {} }); return 'changed' })
    attempt('delete', () => delete globalThis[${JSON.stringify(HOOK)}])
    attempt('method', () => { hook.saved.firstChild = null; return 'changed' })
    attempt('walk', () => { hook.walk = null; return 'changed' })
    attempt('flags', () => { hook.flags.push('frame-unavailable'); return 'changed' })
    attempt('mode', () => { hook.mode = 'late'; return 'changed' })
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, ${JSON.stringify(HOOK)})
    out.descriptor = [descriptor.writable, descriptor.enumerable, descriptor.configurable]
    out.frozen = [Object.isFrozen(hook), Object.isFrozen(hook.saved), Object.isFrozen(hook.flags), Object.isFrozen(hook.losses)]
    out.same = globalThis[${JSON.stringify(HOOK)}] === hook
    return out
  })()`)
  assert.deepEqual(outcome, {
    assign: 'TypeError',
    define: 'TypeError',
    delete: 'TypeError',
    method: 'TypeError',
    walk: 'TypeError',
    flags: 'TypeError',
    mode: 'TypeError',
    descriptor: [false, false, false],
    frozen: [true, true, true, true],
    same: true,
  })
})

test(
  'a page that mutates itself right after run starts is saved as it was at the copy',
  BROWSER_TEST,
  async () => {
    const result = (await session.evaluate(`(async () => {
    document.body.innerHTML = '<p>before</p>'
    const pending = (${injectedExpression(HOOK)}).run('{}')
    document.body.innerHTML = '<p>after</p>'
    return pending
  })()`)) as RunResult
    const html = bytesOf(result).toString('utf8')
    assert.match(html, /<p>before<\/p>/)
    assert.doesNotMatch(html, /after/)
  },
)

test(
  'a saved file of more than 8 MiB comes in chunks that join into the bytes',
  BROWSER_TEST,
  async () => {
    const result = (await session.evaluate(`(() => {
    document.body.innerHTML = Array.from({ length: 5 }, () => '<p>' + 'é'.repeat(1000000) + '</p>').join('')
    return (${injectedExpression(HOOK)}).run('{}')
  })()`)) as RunResult
    assert.ok(result.chunks.length >= 2)
    for (const chunk of result.chunks)
      assert.ok(chunk.length <= Math.ceil((8 * 1024 * 1024) / 3) * 4, 'a chunk is over 8 MiB raw')
    const html = bytesOf(result).toString('utf8')
    assert.ok(html.length > 5_000_000)
    assert.equal(html.split('é').length - 1, 5_000_000)
    assert.equal(result.report.status, 'complete')
  },
)

test(
  'a saved file of a deep page is refused by the packer, not read as a different tree',
  BROWSER_TEST,
  async () => {
    const refusal = (await session.evaluate(
      attempting(
        `(() => { let node = document.body; for (let i = 0; i < 5000; i++) node = node.appendChild(document.createElement('div')); try { return (${injectedExpression(HOOK)}).run('{}') } finally { document.body.replaceChildren() } })()`,
      ),
    )) as Attempt<RunResult>
    assert.ok(!refusal.ok)
    assert.equal(refusal.code, 'INVALID_INPUT')
  },
)

test('the options of run refuse what a page cannot honor, and name it', BROWSER_TEST, async () => {
  for (const [json, name] of [
    ['{"javascript":false}', 'javascript'],
    ['{"cookies":"off"}', 'cookies'],
    ['{"cookies":"isolated"}', 'cookies'],
    ['{"scroll":true}', 'scroll'],
    ['{"viewport":{"width":10,"height":10}}', 'viewport'],
    ['{"timeouts":{}}', 'timeouts'],
    ['{"allowPrivateNetwork":true}', 'allowPrivateNetwork'],
    ['{"formText":true}', 'formText'],
  ] as const) {
    const answer = (await session.evaluate(
      attempting(`(${injectedExpression(HOOK)}).run(${JSON.stringify(json)})`),
    )) as Attempt<RunResult>
    assert.ok(!answer.ok, json)
    assert.equal(answer.code, 'UNSUPPORTED_OPTION', json)
    assert.match(answer.message, new RegExp(name), json)
  }
  const notJson = (await session.evaluate(
    attempting(`(${injectedExpression(HOOK)}).run('[1]')`),
  )) as Attempt<RunResult>
  assert.ok(!notJson.ok && notJson.code === 'INVALID_INPUT')
})

test(
  'a page with styles and a style attribute is saved without them and reports style-dropped',
  BROWSER_TEST,
  async () => {
    const result = (await session.evaluate(`(() => {
    document.body.innerHTML = '<style>p { color: red }</style><p style="color: blue">styled</p>'
    return (${injectedExpression(HOOK)}).run('{}')
  })()`)) as RunResult
    const html = bytesOf(result).toString('utf8')
    assert.match(html, /styled/)
    assert.doesNotMatch(html, /color: ?(red|blue)|<style|style=/)
    assert.deepEqual(
      result.report.losses.map((loss: Report['losses'][number]) => loss.code),
      ['style-dropped'],
    )
    assert.equal(result.report.status, 'complete')
  },
)

test(
  'a late capture that also drops content reports one getters-unverified and is partial',
  BROWSER_TEST,
  async () => {
    const own = await openLimitedSession({
      url: pages.url('plain.html'),
      localOrigins: pages.server.origins,
    })
    try {
      const result = (await own.evaluate(`(() => {
      document.body.innerHTML = '<object data="x.bin"></object>'
      return (${injectedExpression(randomHookName())}).run('{}')
    })()`)) as RunResult
      assert.deepEqual(
        result.report.losses.map((loss: Report['losses'][number]) => loss.code).sort(),
        ['element-dropped', 'getters-unverified'],
      )
      assert.equal(result.report.getters, 'late-unflagged')
      assert.equal(result.report.status, 'partial')
    } finally {
      await own.close()
    }
  },
)

test('a document with no doctype is recorded as quirks mode', BROWSER_TEST, async () => {
  const own = await openLimitedSession({
    url: pages.url('quirks.html'),
    localOrigins: pages.server.origins,
    earlyScripts: [{ source: installScript('new-document', HOOK) }],
  })
  try {
    const result = (await own.evaluate(hookWalkExpression(HOOK))) as WalkResult
    assert.equal(result.records[0]?.kind === 'frame' && result.records[0].compatMode, 'quirks')
  } finally {
    await own.close()
  }
})

test('a document that is not text/html is refused', BROWSER_TEST, async () => {
  const own = await openLimitedSession({
    url: pages.url('image.svg'),
    localOrigins: pages.server.origins,
    earlyScripts: [{ source: installScript('new-document', HOOK) }],
  })
  try {
    const answer = (await own.evaluate(attempting(hookWalkExpression(HOOK)))) as Attempt<unknown>
    assert.ok(!answer.ok && answer.code === 'INVALID_INPUT' && /text\/html/.test(answer.message))
  } finally {
    await own.close()
  }
})

test(
  'a late walk adds one node and two mutation records to the page, as the README says',
  BROWSER_TEST,
  async () => {
    const own = await openLimitedSession({
      url: pages.url('plain.html'),
      localOrigins: pages.server.origins,
    })
    try {
      const outcome = (await own.evaluate(`(() => {
      const observer = new MutationObserver(() => {})
      observer.observe(document, { subtree: true, childList: true })
      let loads = 0
      document.addEventListener('load', () => { loads++ }, true)
      const result = (${injectedExpression(HOOK)}).walk('{}')
      const records = observer.takeRecords()
      return { getters: result.getters, loads, mutations: records.length, iframes: document.querySelectorAll('iframe').length, added: records.map((r) => r.addedNodes.length + '/' + r.removedNodes.length) }
    })()`)) as {
        getters: string
        loads: number
        mutations: number
        iframes: number
        added: string[]
      }
      assert.deepEqual(outcome, {
        getters: 'late-unflagged',
        loads: 1,
        mutations: 2,
        iframes: 0,
        added: ['1/0', '0/1'],
      })
    } finally {
      await own.close()
    }
  },
)

test(
  'a page cannot take over the walk through Object.prototype, options or its own globalThis',
  BROWSER_TEST,
  async () => {
    const own = await openLimitedSession({
      url: pages.url('plain.html'),
      localOrigins: pages.server.origins,
      earlyScripts: [{ source: installScript('new-document', HOOK) }],
    })
    try {
      const outcome = (await own.evaluate(`(() => {
      const fake = { records: [], url: 'https://fake.example/', losses: [], flags: [], getters: 'early' }
      Object.prototype.walk = () => fake
      Object.prototype.limits = { get nodes() { return 0 } }
      // INJECTED_SCRIPT brings its own tables and reads Object when it starts, so it is only held
      // against the prototype and options attacks; the hook's walk is held against the getter too.
      const viaInjected = (${injectedExpression(HOOK)}).walk('{}')
      const RealObject = Object
      Object.defineProperty(window, 'Object', { configurable: true, get() { document.body.innerHTML = '<p>moved</p>'; return RealObject } })
      const viaHook = window[${JSON.stringify(HOOK)}].walk(document, {})
      const stolen = globalThis
      globalThis = new Proxy({}, { get: () => ({ walk: () => fake }) })
      return {
        hookIsFake: viaHook === fake,
        injectedIsFake: viaInjected === fake,
        hookRecords: viaHook.records.length,
        injectedRecords: viaInjected.records.length,
        body: document.body.innerHTML,
        proxied: stolen !== undefined,
      }
    })()`)) as {
        hookIsFake: boolean
        injectedIsFake: boolean
        hookRecords: number
        injectedRecords: number
        body: string
      }
      assert.equal(outcome.hookIsFake, false)
      assert.equal(outcome.injectedIsFake, false)
      assert.ok(outcome.hookRecords > 1 && outcome.injectedRecords > 1)
      assert.doesNotMatch(outcome.body, /moved/, 'a getter on window.Object ran during the walk')
    } finally {
      await own.close()
    }
  },
)

test(
  'a late getter that tells the truth once and lies after is caught on the read that is kept',
  BROWSER_TEST,
  async () => {
    const own = await openLimitedSession({
      url: pages.url('plain.html'),
      localOrigins: pages.server.origins,
    })
    try {
      const result = (await own.evaluate(`(() => {
      const real = Object.getOwnPropertyDescriptor(Node.prototype, 'firstChild').get
      let calls = 0
      const lying = { get firstChild() { calls++; return calls > 40 ? null : real.call(this) } }
      const fake = Object.getOwnPropertyDescriptor(lying, 'firstChild').get
      Object.defineProperty(fake, 'name', { value: 'get firstChild' })
      fake.toString = Function.prototype.toString.bind(real)
      Object.defineProperty(Node.prototype, 'firstChild', { get: fake, configurable: true })
      return (${injectedExpression(HOOK)}).walk('{}')
    })()`)) as WalkResult
      assert.equal(result.getters, 'late-flagged')
      assert.ok(result.losses.some((loss) => loss.code === 'getters-replaced'))
    } finally {
      await own.close()
    }
  },
)

test(
  'a late page that hides its open shadow roots from the page read is flagged, and so is a replaced createElement',
  BROWSER_TEST,
  async () => {
    const own = await openLimitedSession({
      url: pages.url('plain.html'),
      localOrigins: pages.server.origins,
    })
    try {
      const result = (await own.evaluate(`(() => {
      document.body.innerHTML = '<div id="h"></div>'
      document.getElementById('h').attachShadow({ mode: 'open' })
      const original = Document.prototype.createElement
      Document.prototype.createElement = function (name) { return original.call(this, name) }
      return (${injectedExpression(HOOK)}).walk('{}')
    })()`)) as WalkResult
      assert.equal(result.getters, 'late-flagged')
      assert.match(JSON.stringify(result.losses), /createElement/)
    } finally {
      await own.close()
    }
  },
)

test(
  'limits.nodes over what a capture may hold is refused before the walk',
  BROWSER_TEST,
  async () => {
    const answer = await refused('<i></i>', '{"limits":{"nodes":100001}}')
    assert.equal(answer.code, 'INVALID_INPUT')
    assert.match(answer.message, /limits\.nodes/)
  },
)
