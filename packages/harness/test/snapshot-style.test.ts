// The page route's stylesheets: the walker reads each sheet's rules as the page applies them, and
// `snapshot` turns their references into handles. The walk tests use the install script's hook in
// the page's world; the end-to-end tests run the whole capture through the bundle in Chrome.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import type { WalkResult } from '@packmein/browser'
import type { CssSegment, Report, StylesheetRecord } from '@packmein/core'
import { FIXTURES_ROOT } from '../src/manifest.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import {
  type Attempt,
  attempting,
  hookWalkExpression,
  installScript,
  randomHookName,
  runExpression,
} from './snapshot-helpers.ts'
import { checkSavedFixture, useWalkSessions, walkerFor } from './snapshot-sessions.ts'
import { openLimitedSession } from './step-limit.ts'

const SLOW_BROWSER_TEST = { ...BROWSER_TEST, timeout: 300_000 }
const WORLD = 'packmein-style-walker'
const HOOK = randomHookName()
const page = (body: string, head = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title>${head}</head><body>${body}</body></html>`

const quarters = await readFile(join(FIXTURES_ROOT, 'image', 'quarters.png'))

const sessions = useWalkSessions(
  {
    'plain.html': page('<p>plain</p>'),
    'base.html': page('<p>based</p>'),
    'quarters.png': quarters,
    'plain.css': '.plain { color: rgb(1, 2, 3) }',
    'ns.css': '@namespace svg url(http://www.w3.org/2000/svg); svg|rect { fill: red }',
    // An import with a media condition, itself importing a second sheet, and a url() in each.
    'outer.css': '@import url("middle.css") screen and (min-width: 1px);\n.outer { color: red }',
    'middle.css': '@import url("inner.css");\n.middle { background: url(quarters.png) }',
    'inner.css': '.inner { color: green }',
    'layered.css': '@import url("plain.css") layer(base) supports(display: grid);',
    'bare-layer.css': '@import url("plain.css") layer;',
    'frame.html': page('<style>.framed { color: purple }</style><p class="framed">framed</p>'),
  },
  HOOK,
  WORLD,
)

const sameOrigin = (name: string) => sessions.pages.url(name)
const otherOrigin = (name: string) => `${sessions.pages.server.origins[1]}/pages/${name}`

const { walked, attemptWalk, assertNodeLimitIsTight } = walkerFor(HOOK)

/** Page script: `loaded(link)` waits until a `link` has loaded or failed. */
const LOADED = `const loaded = (link) => new Promise((done) => { link.onload = link.onerror = done; document.head.append(link) })
    const settled = async () => {
      const waiting = () => [...document.styleSheets].some((sheet) => [...sheet.cssRules].some((rule) => rule.type === 3 && !rule.styleSheet))
      for (let tries = 0; tries < 100 && waiting(); tries++) await new Promise((done) => setTimeout(done, 30))
    }`

const sheetsOf = (result: WalkResult): StylesheetRecord[] =>
  result.records.filter((record): record is StylesheetRecord => record.kind === 'stylesheet')

const textOf = (sheet: StylesheetRecord): string =>
  sheet.segments.map((segment: CssSegment) => (typeof segment === 'string' ? segment : '')).join('')

const lossCodes = (result: WalkResult) => result.losses.map(({ code }) => code)

/** Builds the page's head and body with a script and walks it. */
const walkedWith = (body: string, script = '') =>
  walked(
    sessions.pageWorld,
    `document.head.querySelectorAll('style,link').forEach((node) => node.remove())
     document.adoptedStyleSheets = []
     ${LOADED}
     document.body.innerHTML = ${JSON.stringify(body)}
     ${script}`,
  )

test(
  'a style element is one record with its rules, its owner and the document address',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith('<style>p { color: red }</style><p>x</p>')
    const sheets = sheetsOf(result)
    assert.equal(sheets.length, 1)
    const [sheet] = sheets as [StylesheetRecord]
    assert.equal(sheet.scope, 0)
    assert.equal(typeof sheet.owner, 'number')
    assert.equal(sheet.base, sameOrigin('plain.html'))
    assert.match(textOf(sheet), /^p \{ color: red; \}\s*$/)
    assert.equal(sheet.media, undefined)
    assert.deepEqual(lossCodes(result), [])
  },
)

test('a style element that holds only a comment is an empty record', BROWSER_TEST, async () => {
  const result = await walkedWith('<style>/* nothing */</style>')
  assert.deepEqual(sheetsOf(result).map(textOf), [''])
})

test('a rule that a script added with insertRule is in the text', BROWSER_TEST, async () => {
  const result = await walkedWith(
    '<style>a { color: red }</style>',
    `document.querySelector('style').sheet.insertRule('b { color: blue }', 1)`,
  )
  assert.match(textOf(sheetsOf(result)[0] as StylesheetRecord), /a \{.*\}\s*b \{ color: blue; \}/s)
})

test(
  'a style element with a media condition keeps it, and one that never matches is kept',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(
      '<style media="print">p { color: red }</style><style media="(min-width: 99999px)">p { color: blue }</style>',
    )
    assert.deepEqual(
      sheetsOf(result).map(({ media }) => media),
      ['print', '(min-width: 99999px)'],
    )
  },
)

test('a disabled sheet is not read', BROWSER_TEST, async () => {
  const result = await walkedWith(
    '<style>p { color: red }</style><style>p { color: blue }</style>',
    `document.querySelector('style').sheet.disabled = true`,
  )
  assert.deepEqual(
    sheetsOf(result)
      .map(textOf)
      .map((text) => /blue/.test(text)),
    [true],
  )
})

test('a linked sheet is a record whose base is its own address', BROWSER_TEST, async () => {
  const result = await walkedWith(
    '<p>x</p>',
    `const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = 'plain.css'; await loaded(link)`,
  )
  const [sheet] = sheetsOf(result) as [StylesheetRecord]
  assert.equal(sheet.base, sameOrigin('plain.css'))
  assert.match(textOf(sheet), /\.plain \{ color: rgb\(1, 2, 3\); \}/)
  assert.equal(typeof sheet.owner, 'number')
})

test('an alternate sheet is skipped though it reports itself enabled', BROWSER_TEST, async () => {
  const result = await walkedWith(
    '<p>x</p>',
    `const link = document.createElement('link'); link.rel = 'alternate stylesheet'; link.title = 'other'; link.href = 'plain.css'; await loaded(link)`,
  )
  assert.deepEqual(sheetsOf(result), [])
  assert.deepEqual(lossCodes(result), [])
})

test(
  'an import is its own record before the importer, with its media and its own base',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(
      '<p>x</p>',
      `const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = 'outer.css'; await loaded(link)`,
    )
    const sheets = sheetsOf(result)
    assert.deepEqual(
      sheets.map(({ base }) => base),
      ['inner.css', 'middle.css', 'outer.css'].map(sameOrigin),
    )
    assert.deepEqual(
      sheets.map(({ media }) => media),
      [undefined, 'screen and (min-width: 1px)', undefined],
    )
    // Every record of the import chain belongs to the element that links the first sheet.
    assert.equal(new Set(sheets.map(({ owner }) => owner)).size, 1)
    assert.match(textOf(sheets[1] as StylesheetRecord), /background: url\("?quarters\.png"?\)/)
    assert.doesNotMatch(textOf(sheets[2] as StylesheetRecord), /@import/)
  },
)

test('the media of an importer wraps the sheets it imports', BROWSER_TEST, async () => {
  // A sheet that the screen does not match never loads its imports, so the condition is a screen one.
  const result = await walkedWith(
    `<style media="screen">@import url("plain.css");</style>`,
    'await settled()',
  )
  const [imported] = sheetsOf(result) as [StylesheetRecord]
  assert.equal(imported.base, sameOrigin('plain.css'))
  assert.match(textOf(imported), /^@media screen \{\n\.plain \{ color: rgb\(1, 2, 3\); \}\n\}\n$/)
})

test(
  'layer() and supports() of an import wrap its text, a bare layer is anonymous',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(
      `<style>@import url("plain.css") layer(base) supports(display: grid);</style><style>@import url("plain.css") layer;</style>`,
      'await settled()',
    )
    // Each import's record comes before the style element that holds it.
    const [conditioned, , anonymous] = sheetsOf(result)
    assert.match(
      textOf(conditioned as StylesheetRecord),
      /^@supports \(display: ?grid\) \{\n@layer base \{\n/,
    )
    assert.match(textOf(anonymous as StylesheetRecord), /^@layer \{\n/)
  },
)

test('an import that failed to load adds nothing', BROWSER_TEST, async () => {
  const result = await walkedWith(
    `<style>@import url("missing.css"); p { color: red }</style>`,
    'await new Promise((done) => setTimeout(done, 300))',
  )
  assert.equal(sheetsOf(result).length, 1)
})

test(
  'an adopted sheet of the document has the document scope and no owner',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(
      '<p>x</p>',
      `const sheet = new CSSStyleSheet(); sheet.replaceSync('p { color: teal }'); document.adoptedStyleSheets = [sheet]`,
    )
    const [sheet] = sheetsOf(result) as [StylesheetRecord]
    assert.equal(sheet.scope, 0)
    assert.equal(sheet.owner, undefined)
    assert.equal(sheet.base, sameOrigin('plain.html'))
    assert.match(textOf(sheet), /color: teal/)
  },
)

test('an adopted sheet of a shadow root has the scope of that root', BROWSER_TEST, async () => {
  const result = await walkedWith(
    '<div id="host"></div>',
    `const root = document.getElementById('host').attachShadow({ mode: 'open' })
     root.innerHTML = '<style>i { color: red }</style><i>x</i>'
     const sheet = new CSSStyleSheet(); sheet.replaceSync('i { color: teal }'); root.adoptedStyleSheets = [sheet]`,
  )
  const sheets = sheetsOf(result)
  const owned = sheets.find(({ owner }) => owner !== undefined) as StylesheetRecord
  const adopted = sheets.find(({ owner }) => owner === undefined) as StylesheetRecord
  assert.notEqual(owned.scope, 0)
  assert.equal(owned.scope, adopted.scope)
  assert.equal(typeof owned.owner, 'number')
  assert.equal(adopted.owner, undefined)
})

test(
  'a base element sets the address that a style element resolves against',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(
      '<style>p { background: url(x.png) }</style>',
      `const base = document.createElement('base'); base.href = 'https://based.test/dir/'; document.head.append(base)`,
    )
    try {
      assert.equal((sheetsOf(result)[0] as StylesheetRecord).base, 'https://based.test/dir/')
    } finally {
      await sessions.pageWorld.evaluate(
        `document.querySelectorAll('base').forEach((node) => node.remove())`,
      )
    }
  },
)

test('an svg style element is a record', BROWSER_TEST, async () => {
  const result = await walkedWith(
    '<svg width="10" height="10"><style>rect { fill: red }</style><rect width="5" height="5"/></svg>',
  )
  assert.match(textOf(sheetsOf(result)[0] as StylesheetRecord), /fill: red/)
})

test('a sheet of another origin without CORS is a loss and no record', BROWSER_TEST, async () => {
  const result = await walkedWith(
    '<p>x</p>',
    `const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = ${JSON.stringify(otherOrigin('plain.css'))}; await loaded(link)`,
  )
  assert.deepEqual(sheetsOf(result), [])
  assert.deepEqual(result.losses, [
    {
      code: 'resource-unreadable',
      detail: `stylesheet ${otherOrigin('plain.css')} could not be read by the page`,
    },
  ])
})

test(
  'the sheets of a frame the page can read are records of that frame',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(
      '<style>p { color: red }</style><iframe src="frame.html"></iframe>',
      `const frame = document.querySelector('iframe'); await new Promise((done) => { frame.onload = done })`,
    )
    assert.deepEqual(
      sheetsOf(result).map(({ frame }) => frame),
      [0, 1],
    )
    assert.match(textOf(sheetsOf(result)[1] as StylesheetRecord), /\.framed \{ color: purple; \}/)
  },
)

test(
  'a sheet whose rules pass textLength refuses the capture and names the limit',
  BROWSER_TEST,
  async () => {
    const attempt = await attemptWalk(
      sessions.pageWorld,
      `document.head.querySelectorAll('style').forEach((node) => node.remove())
     const style = document.createElement('style')
     style.textContent = '.a { color: red }\\n'.repeat(70000)
     document.head.append(style)`,
    )
    assert.ok(!attempt.ok && attempt.code === 'INVALID_INPUT' && /textLength/.test(attempt.message))
    await sessions.pageWorld.evaluate(
      `document.head.querySelectorAll('style').forEach((node) => node.remove())`,
    )
  },
)

test('every sheet counts against limits.nodes', BROWSER_TEST, async () => {
  const setup = `document.head.querySelectorAll('style').forEach((node) => node.remove())
    document.body.innerHTML = '<p>x</p>'
    document.adoptedStyleSheets = Array.from({ length: 5 }, () => { const sheet = new CSSStyleSheet(); sheet.replaceSync('p { color: red }'); return sheet })`
  await assertNodeLimitIsTight(sessions.pageWorld, setup, (result) =>
    result.records.reduce(
      (count, record) =>
        count +
        (record.kind === 'nodes' ? record.ops.length : 0) +
        (record.kind === 'stylesheet' ? 1 : 0),
      0,
    ),
  )
  await sessions.pageWorld.evaluate('document.adoptedStyleSheets = []')
})

// The install script saved the getters before the page's scripts ran, so a page that replaces the
// ones that read a sheet changes nothing. Each replacement here throws or lies.
for (const [name, replacement] of [
  [
    'CSSStyleSheet.cssRules',
    `Object.defineProperty(CSSStyleSheet.prototype, 'cssRules', { get() { throw new Error('page') }, configurable: true })`,
  ],
  [
    'CSSRule.cssText',
    `Object.defineProperty(CSSRule.prototype, 'cssText', { get() { return 'p { color: pink }' }, configurable: true })`,
  ],
  [
    'HTMLStyleElement.sheet',
    `Object.defineProperty(HTMLStyleElement.prototype, 'sheet', { get() { return null }, configurable: true })`,
  ],
  [
    'CSSRuleList.length',
    `Object.defineProperty(CSSRuleList.prototype, 'length', { get() { return 0 }, configurable: true })`,
  ],
  [
    'Document.adoptedStyleSheets',
    `Object.defineProperty(Document.prototype, 'adoptedStyleSheets', { get() { return [] }, configurable: true })`,
  ],
  [
    'CSSRule.type',
    `Object.defineProperty(CSSRule.prototype, 'type', { get() { return 1 }, configurable: true })`,
  ],
] as const) {
  test(
    `a page that replaces ${name} after the install script changes nothing that is read`,
    BROWSER_TEST,
    async () => {
      const own = await openLimitedSession({
        url: sameOrigin('plain.html'),
        localOrigins: sessions.pages.server.origins,
        earlyScripts: [{ source: installScript('new-document', HOOK) }],
      })
      try {
        const expression = `(async () => {
        document.body.innerHTML = '<style>@import url("plain.css"); p { color: red }</style>'
        const sheet = new CSSStyleSheet(); sheet.replaceSync('i { color: teal }'); document.adoptedStyleSheets = [sheet]
        ${LOADED}
        await settled()
        ${replacement}
        return ${hookWalkExpression(HOOK)}
      })()`
        const result = (await own.evaluate(attempting(expression))) as Attempt<WalkResult>
        assert.ok(result.ok, result.ok ? '' : result.message)
        if (!result.ok) return
        const texts = sheetsOf(result.value).map(textOf)
        assert.equal(texts.length, 3)
        assert.match(texts.join(''), /\.plain \{ color: rgb\(1, 2, 3\); \}/)
        assert.match(texts.join(''), /p \{ color: red; \}/)
        assert.match(texts.join(''), /i \{ color: teal; \}/)
        assert.doesNotMatch(texts.join(''), /pink/)
      } finally {
        await own.close()
      }
    },
  )
}

test('a late capture after the page replaced cssText flags the getter', BROWSER_TEST, async () => {
  const own = await openLimitedSession({
    url: sameOrigin('plain.html'),
    localOrigins: sessions.pages.server.origins,
  })
  try {
    const result = (await own.evaluate(`(async () => {
      document.body.innerHTML = '<style>p { color: red }</style>'
      Object.defineProperty(CSSRule.prototype, 'cssText', { get: function cssText() { return 'p { color: pink }' }, configurable: true })
      const result = await ${runExpression(randomHookName())}
      return result.report
    })()`)) as Report
    assert.ok(result.losses.some(({ code }) => code === 'getters-replaced'))
    assert.equal(result.getters, 'late-flagged')
  } finally {
    await own.close()
  }
})

const lossCodesOf = (report: Report) => report.losses.map(({ code }) => code)

interface Captured {
  report: Report
  file: string
}

/** Builds the page and runs the whole capture in the page's world. */
async function capture(body: string, script = ''): Promise<Captured> {
  const expression = `(async () => {
    ${LOADED}
    document.head.querySelectorAll('style,link').forEach((node) => node.remove())
    document.adoptedStyleSheets = []
    document.body.innerHTML = ${JSON.stringify(body)}
    ${script}
    const result = await ${runExpression(HOOK)}
    return { report: result.report, file: atob(result.chunks.join('')) }
  })()`
  const result = (await sessions.pageWorld.evaluate(attempting(expression))) as Attempt<Captured>
  assert.ok(result.ok, result.ok ? '' : `${result.code}: ${result.message}`)
  return result.ok ? result.value : (undefined as never)
}

test(
  'a sheet is written as a style element and its url() takes the fetched bytes',
  SLOW_BROWSER_TEST,
  async () => {
    const { report, file } = await capture(
      '<p>x</p>',
      `const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = 'outer.css'; await loaded(link)`,
    )
    assert.match(file, /\.inner \{ color: green; \}/)
    assert.match(file, /@media screen and \(min-width: 1px\)|media="screen and \(min-width: 1px\)"/)
    assert.match(file, /background: url\("data:image\/png;base64,/)
    assert.deepEqual(
      report.resources.map(({ url, outcome }) => [url, outcome]),
      [[sameOrigin('quarters.png'), 'embedded']],
    )
    assert.deepEqual(lossCodesOf(report), ['element-dropped-by-policy'])
    assert.equal(report.status, 'complete')
  },
)

test(
  'a url() that cannot be fetched stays a handle and is reported unreadable',
  SLOW_BROWSER_TEST,
  async () => {
    const { report, file } = await capture(
      '<style>p { background: url(absent.png) }</style><p>x</p>',
    )
    assert.doesNotMatch(file, /absent\.png/)
    assert.deepEqual(
      report.resources.map(({ url, outcome }) => [url, outcome]),
      [[sameOrigin('absent.png'), 'failed']],
    )
    assert.ok(lossCodesOf(report).includes('resource-unreadable'))
    assert.equal(report.status, 'partial')
  },
)

test(
  'a style attribute with a relative url() takes the page route like a sheet does',
  SLOW_BROWSER_TEST,
  async () => {
    const { report, file } = await capture(
      '<div style="background: url(quarters.png); width: 10px; height: 10px">x</div>',
    )
    assert.match(file, /style="background: url\(&quot;data:image\/png;base64,/)
    assert.deepEqual(
      report.resources.map(({ outcome }) => outcome),
      ['embedded'],
    )
  },
)

test('a remote url() in a sheet is neutralized and noted', SLOW_BROWSER_TEST, async () => {
  const { report, file } = await capture(
    '<style>p { background: url(blob:https://x.test/1); } @import url(x.css);</style><p>x</p>',
  )
  assert.doesNotMatch(file, /blob:|x\.test|@import/)
  assert.ok(lossCodesOf(report).includes('reference-dropped'))
  assert.equal(report.status, 'partial')
})

let folder = ''
before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'pm-style-'))
}, BROWSER_TEST)
after(() => rm(folder, { recursive: true, force: true }), BROWSER_TEST)

for (const fixture of ['stylesheet', 'css-sources']) {
  for (const mode of ['new-document', 'isolated-world'] as const) {
    test(
      `the ${fixture} fixture, saved in ${mode} mode, scores like the hand-written file`,
      SLOW_BROWSER_TEST,
      async () => {
        const { report } = await checkSavedFixture(fixture, mode, WORLD, folder)
        assert.equal(report.status, 'complete')
        assert.ok(!lossCodesOf(report).includes('style-dropped'))
      },
    )
  }
}

test(
  'a setter on Object.prototype does not catch the owner or the media of a sheet',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(
      '<style media="print">p { color: red }</style>',
      `for (const name of ['owner', 'media', 'base']) Object.defineProperty(Object.prototype, name, { configurable: true, set() {} })`,
    )
    // The page is shared by later tests: its hostile setters are removed after the walk.
    await sessions.pageWorld.evaluate(
      `for (const name of ['owner', 'media', 'base']) delete Object.prototype[name]`,
    )
    const [sheet] = sheetsOf(result) as [StylesheetRecord]
    assert.equal(typeof sheet.owner, 'number')
    assert.equal(sheet.media, 'print')
  },
)

test(
  'an @namespace rule of an imported sheet stays outside its wrappers',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(
      `<style media="screen">@import url("ns.css");</style>`,
      'await settled()',
    )
    const [imported] = sheetsOf(result) as [StylesheetRecord]
    assert.match(textOf(imported), /^@namespace svg url\(.*\);\n@media screen \{/)
  },
)

test(
  'a layer order statement before an import comes before the imported record',
  BROWSER_TEST,
  async () => {
    const result = await walkedWith(
      `<style>@layer base, theme; @import url("plain.css") layer(theme);</style>`,
      'await settled()',
    )
    const texts = sheetsOf(result).map(textOf)
    assert.match(texts[0] as string, /^@layer base, theme;\s*$/)
    assert.match(texts[1] as string, /^@layer theme \{/)
  },
)

test(
  'a base href that a script adds while the frame is read is reported, as the addresses read before it may point elsewhere',
  BROWSER_TEST,
  async () => {
    const addBase = `{ closedShadowRoot: () => {
      if (document.querySelector('base') === null) {
        const base = document.createElement('base')
        base.href = '/elsewhere/'
        document.head.append(base)
      }
      return null
    } }`
    try {
      const result = await walked(
        sessions.pageWorld,
        `document.querySelectorAll('base').forEach((node) => node.remove())
         document.body.innerHTML = '<p style="background: url(a.png)">x</p>'`,
        hookWalkExpression(HOOK, addBase),
      )
      assert.ok(
        result.losses.some(
          ({ code, detail }) => code === 'style-dropped' && /base address .* changed/.test(detail),
        ),
      )
    } finally {
      await attemptWalk(
        sessions.pageWorld,
        "document.querySelectorAll('base').forEach((node) => node.remove())",
        '0',
      )
    }
  },
)

test(
  'a frame base address over attributeLength refuses the capture of its frame',
  BROWSER_TEST,
  async () => {
    const own = await openLimitedSession({
      url: sameOrigin('plain.html'),
      localOrigins: sessions.pages.server.origins,
    })
    try {
      // Chrome never reports an address this long, but a page can replace the getter before a late install.
      const attempt = (await own.evaluate(
        attempting(`(async () => {
        Object.defineProperty(Document.prototype, 'baseURI', { get: () => 'http://x.test/' + 'a'.repeat(4194305), configurable: true })
        return await ${runExpression(randomHookName())}
      })()`),
      )) as Attempt<unknown>
      assert.ok(
        !attempt.ok && attempt.code === 'INVALID_INPUT' && /attributeLength/.test(attempt.message),
      )
    } finally {
      await own.close()
    }
  },
)
