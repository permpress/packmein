// Hostile pages against the walker. Each page replaces DOM functions, iterators or built-ins after
// the early script has saved them, and the walk must still read the tree that Chrome reports
// without running the page. Under late injection the same pages are flagged, or the limit is stated.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import type { WalkResult } from '@packmein/browser'
import type { TrueElement, TrueNode } from '../src/in-chrome.ts'
import { BROWSER_TEST } from './offline-helpers.ts'
import {
  hookWalkExpression,
  inPool,
  installScript,
  type RunResult,
  randomHookName,
  runExpression,
  type ServedPages,
  servePages,
  shadowContentsOf,
  shadowOpsOf,
  treeOfRecords,
  walkExpression,
} from './snapshot-helpers.ts'
import {
  ATTACKS,
  pageHtml,
  SHADOW_CONTENTS_OF_BASE_BODY,
  SHADOW_OPS_OF_BASE_BODY,
  SHADOW_OPS_READ_LATE,
} from './snapshot-pages.ts'
import { openLimitedSession } from './step-limit.ts'

const SLOW_BROWSER_TEST = { ...BROWSER_TEST, timeout: 600_000 }
const BROWSERS_AT_ONCE = 4
const WORLD = 'packmein-walker'

const fileOf = (index: number) => `attack-${index}.html`
let pages: ServedPages
before(async () => {
  pages = await servePages(
    Object.fromEntries(ATTACKS.map((attack, index) => [fileOf(index), pageHtml(attack)])),
  )
})
after(() => pages.close())

interface Reading {
  walked: WalkResult
  truth: TrueElement
}

/** Opens attack `index` with `earlyScripts`, walks it with the hook, and reads the tree Chrome reports. */
async function read(
  index: number,
  mode: 'new-document' | 'isolated-world' | 'late',
  via: 'hook' | 'injected' = 'injected',
): Promise<Reading> {
  const hook = randomHookName()
  const early =
    mode === 'late'
      ? {}
      : {
          earlyScripts: [
            {
              source: installScript(mode, hook),
              ...(mode === 'isolated-world' ? { worldName: WORLD } : {}),
            },
          ],
          ...(mode === 'isolated-world' ? { world: WORLD } : {}),
        }
  const session = await openLimitedSession({
    url: pages.url(fileOf(index)),
    localOrigins: pages.server.origins,
    ...early,
  })
  try {
    const expression = via === 'hook' ? hookWalkExpression(hook) : walkExpression(hook)
    const walked = (await session.evaluate(expression)) as WalkResult
    return { walked, truth: await session.readTrueTree() }
  } finally {
    await session.close()
  }
}

const named = (index: number) => `"${ATTACKS[index]?.id}"`
const everyAttack = ATTACKS.map((_, index) => index)

for (const via of ['hook', 'injected'] as const) {
  test(
    `an early script saved in the page reads the true tree on every attack page, through ${via === 'hook' ? 'the hook' : 'INJECTED_SCRIPT'}`,
    SLOW_BROWSER_TEST,
    async () => {
      // A script that loads later cannot be held to a page that replaced a built-in it needs.
      const attacks =
        via === 'hook' ? everyAttack : everyAttack.filter((index) => !ATTACKS[index]?.builtins)
      const wrong = (
        await inPool(attacks, BROWSERS_AT_ONCE, async (index) => {
          const { walked, truth } = await read(index, 'new-document', via)
          const problems: string[] = []
          try {
            assert.deepEqual(treeOfRecords(walked.records), truth)
          } catch {
            problems.push('the records differ from the tree Chrome reports')
          }
          if (walked.getters !== 'early') problems.push(`getters is ${walked.getters}`)
          if (walked.flags.length > 0) problems.push('flags is not empty')
          const roots = shadowOpsOf(walked)
          if (roots !== SHADOW_OPS_OF_BASE_BODY) problems.push(`${roots} shadow roots were read`)
          if (
            JSON.stringify(shadowContentsOf(walked)) !==
            JSON.stringify(SHADOW_CONTENTS_OF_BASE_BODY)
          )
            problems.push(`the roots hold ${JSON.stringify(shadowContentsOf(walked))}`)
          const expectedRoots = ATTACKS[index]?.shadowRoots ?? 'tracked'
          if (walked.shadowRoots !== expectedRoots)
            problems.push(`shadowRoots is ${walked.shadowRoots}`)
          if (walked.losses.length > 0) problems.push(`losses: ${JSON.stringify(walked.losses)}`)
          return problems.length > 0 ? `${named(index)}: ${problems.join('; ')}` : undefined
        })
      ).filter((problem) => problem !== undefined)
      assert.deepEqual(wrong, [])
    },
  )
}

test(
  'the attacks bite: an ordinary read of the same pages gets the tree wrong on at least twelve of them',
  SLOW_BROWSER_TEST,
  async () => {
    // Plain property reads, a for...of loop and push, as code written without the attacks in mind.
    const naive = `(() => {
      const out = []
      const read = (node, depth) => {
        if (node.nodeType === 1) {
          out.push(depth + ':' + node.localName + ':' + Array.from(node.attributes).map((a) => a.name + '=' + a.value).join(','))
          for (const child of node.childNodes) read(child, depth + 1)
        } else if (node.nodeType === 3) out.push(depth + ':#' + node.data)
      }
      read(document.documentElement, 0)
      return out
    })()`
    const flat = (node: TrueNode, depth = 0): string[] =>
      typeof node === 'string'
        ? [`${depth}:#${node}`]
        : [
            `${depth}:${node.name}:${node.attributes.map(([name, value]) => `${name}=${value}`).join(',')}`,
            ...node.children.flatMap((child) => flat(child, depth + 1)),
          ]
    const outcomes = await inPool(everyAttack, BROWSERS_AT_ONCE, async (index) => {
      const session = await openLimitedSession({
        url: pages.url(fileOf(index)),
        localOrigins: pages.server.origins,
      })
      try {
        const read = await session.evaluate(naive).then(
          (value) => value as string[],
          () => undefined,
        )
        const same =
          read !== undefined &&
          JSON.stringify(read) === JSON.stringify(flat(await session.readTrueTree()))
        return { id: ATTACKS[index]?.id, same }
      } finally {
        await session.close()
      }
    })
    const read = outcomes.filter(({ same }) => !same).map(({ id }) => id)
    assert.ok(outcomes.find(({ id }) => id === 'control')?.same, 'the control page must read true')
    assert.ok(
      read.length >= 12,
      `only ${read.length} attacks changed an ordinary read: ${read.join('; ')}`,
    )
  },
)

test(
  'an isolated world reads the true tree on the attacks that touch the page world',
  SLOW_BROWSER_TEST,
  async () => {
    const picked = everyAttack.filter((index) =>
      [
        'control',
        'own accessors on nodes',
        'firstChild returns null',
        'Object.prototype has setters',
        'prototypes of nodes swapped',
      ].includes(ATTACKS[index]?.id ?? ''),
    )
    assert.equal(picked.length, 5)
    await inPool(picked, BROWSERS_AT_ONCE, async (index) => {
      const { walked, truth } = await read(index, 'isolated-world')
      assert.deepEqual(treeOfRecords(walked.records), truth, named(index))
      assert.equal(walked.getters, 'isolated', named(index))
    })
  },
)

test(
  'under late injection each attack is flagged as its kind says, or reads true',
  SLOW_BROWSER_TEST,
  async () => {
    const late = everyAttack.filter((index) => ATTACKS[index]?.late !== undefined)
    const wrong = (
      await inPool(late, BROWSERS_AT_ONCE, async (index) => {
        const expected = ATTACKS[index]?.late
        const alsoUnavailable = ATTACKS[index]?.alsoFrameUnavailable === true
        const { walked, truth } = await read(index, 'late')
        const detail = walked.losses.find((loss) => loss.code === 'getters-replaced')?.detail ?? ''
        const problems: string[] = []
        if (!walked.losses.some((loss) => loss.code === 'getters-unverified'))
          problems.push('no getters-unverified loss')
        if (expected === 'unflagged' || expected === 'frame-unavailable') {
          if (walked.getters !== 'late-unflagged') problems.push(`getters is ${walked.getters}`)
          if (expected === 'unflagged' && shadowOpsOf(walked) !== SHADOW_OPS_READ_LATE)
            problems.push(`${shadowOpsOf(walked)} shadow roots were read late`)
          if (detail !== '') problems.push(`flagged: ${detail}`)
          try {
            assert.deepEqual(treeOfRecords(walked.records), truth)
          } catch {
            problems.push('the records differ from the tree Chrome reports')
          }
        } else {
          if (walked.getters !== 'late-flagged') problems.push(`getters is ${walked.getters}`)
          if (detail === '') problems.push('no getters-replaced loss')
          if (expected === 'frame-differs' && !detail.includes('differs-from-frame'))
            problems.push(`the frame did not flag it: ${detail}`)
          if (expected === 'flagged' && !detail.includes('nonnative:'))
            problems.push(`no nonnative name: ${detail}`)
          if (
            !detail.includes('A JavaScript function stands where a native getter was') &&
            !detail.includes('differs from a read through a fresh frame')
          )
            problems.push(`the detail does not say what a flag means: ${detail}`)
        }
        const unavailable = walked.flags.includes('frame-unavailable')
        if (unavailable !== (expected === 'frame-unavailable' || alsoUnavailable))
          problems.push(`flags is ${JSON.stringify(walked.flags)}`)
        return problems.length > 0 ? `${named(index)}: ${problems.join('; ')}` : undefined
      })
    ).filter((problem) => problem !== undefined)
    assert.deepEqual(wrong, [])
  },
)

test(
  'a late capture of a clean page is complete, and of a flagged page partial',
  SLOW_BROWSER_TEST,
  async () => {
    // The scripts remove themselves, so that no loss but the one under test is left.
    const selfRemoving = (code: string) =>
      pageHtml({ head: `${code}document.currentScript.remove();`, body: '<p>plain</p>' }).replace(
        /<script>[^<]*document\.addEventListener[^<]*<\/script>/,
        '',
      )
    const own = await servePages({
      'clean.html': selfRemoving(''),
      'wrapped.html': selfRemoving(
        "var of3=G(Node.prototype,'firstChild');OG(Node.prototype,'firstChild',function(){return of3.call(this)});",
      ),
    })
    const reportOf = async (name: string) => {
      const session = await openLimitedSession({
        url: own.url(name),
        localOrigins: own.server.origins,
      })
      try {
        return (await session.evaluate(runExpression(randomHookName()))) as RunResult
      } finally {
        await session.close()
      }
    }
    try {
      const clean = (await reportOf('clean.html')).report
      assert.equal(clean.status, 'complete')
      assert.equal(clean.getters, 'late-unflagged')
      assert.deepEqual(
        clean.losses.map((loss) => loss.code),
        ['getters-unverified'],
      )
      assert.equal('flags' in clean, false)

      const flagged = (await reportOf('wrapped.html')).report
      assert.equal(flagged.status, 'partial')
      assert.equal(flagged.getters, 'late-flagged')
      assert.deepEqual(
        flagged.losses.map((loss) => loss.code),
        ['getters-replaced', 'getters-unverified'],
      )
    } finally {
      await own.close()
    }
  },
)

test(
  'late-unflagged is no guarantee: a Proxy kind of getter in the page and in a new frame reads a wrong tree without a flag',
  SLOW_BROWSER_TEST,
  async () => {
    const head =
      "var mk=function(w){var o=Object.getOwnPropertyDescriptor(w.Node.prototype,'nextSibling').get;return new w.Proxy(o,{apply:function(t,th,a){var r=w.Reflect.apply(t,th,a);return th&&th.id==='victim'?null:r}})};" +
      "OG(Node.prototype,'nextSibling',mk(window));var ap=Node.prototype.appendChild;Node.prototype.appendChild=new Proxy(ap,{apply:function(t,th,a){var r=Reflect.apply(t,th,a);var c=a[0];if(c&&c.tagName==='IFRAME'){try{var w=c.contentWindow;Object.defineProperty(w.Node.prototype,'nextSibling',{get:mk(w),configurable:true})}catch(x){}}return r}});"
    const adaptive = await servePages({ 'adaptive.html': pageHtml({ head }) })
    try {
      const session = await openLimitedSession({
        url: adaptive.url('adaptive.html'),
        localOrigins: adaptive.server.origins,
      })
      try {
        const walked = (await session.evaluate(walkExpression(randomHookName()))) as WalkResult
        assert.equal(walked.getters, 'late-unflagged', JSON.stringify(walked.losses))
        assert.deepEqual(
          walked.losses.map((loss) => loss.code),
          ['getters-unverified'],
        )
        assert.notDeepEqual(treeOfRecords(walked.records), await session.readTrueTree())
      } finally {
        await session.close()
      }
    } finally {
      await adaptive.close()
    }
  },
)
