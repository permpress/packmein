// Seeded random pages through `pack` with the Chrome verifier, after E2's 10,000 generated trees.
// Nothing released may be active (judged on the tree that the verifier's browser read), a refused
// page writes nothing, and a sample of released files is opened offline with and without its policy.
// A failure prints its seed and a shrunk page; `HOSTILE_ONLY=<seed>` replays one seed.
//
//   HOSTILE_SEEDS   seeds 1..N, default 300
//   HOSTILE_LOADS   files opened offline, default 16
//   HOSTILE_ONLY    one seed, to replay a failure
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { PackmeinError, type TreeDocument, type TreeElement, type TreeNode } from '@packmein/core'
import { type ChromeSession, chromeVerify } from '../src/in-chrome.ts'
import { documentOf, el, frameOf, type Piece, records } from './hostile-build.ts'
import { faultsOf, isReleased, runPage, type SeedRun, type Tamper } from './hostile-fuzz-run.ts'
import {
  countOf,
  generateItems,
  generatePage,
  itemsOf,
  MAX_ELEMENTS,
  MAX_FRAMES,
  nonceSource,
} from './hostile-generate.ts'
import { documentFaults, POLICY_CONTENT } from './hostile-oracle.ts'
import { assertInert, withoutPolicy } from './hostile-referee.ts'
import { type Outcome, readTree, runPack, skeletonOf } from './hostile-run.ts'
import { shrink } from './hostile-shrink.ts'
import { POISONED } from './hostile-tamper.ts'
import { BROWSER_TEST, isBrowserFinding, scratchPages } from './offline-helpers.ts'
import { openLimitedSession } from './step-limit.ts'

const DEFAULT_SEEDS = 300
const DEFAULT_LOADS = 16
/** How many files of each parity are opened, before the ones with frames and shadow roots. */
const LOADS_PER_PARITY = 4
/** Each file load starts a Chrome of its own, so more at once only slows a loaded machine. */
const FILE_LOADS_AT_ONCE = 2
/** A failure found on opening a file is shrunk with this many tries; each costs three browser starts. */
const SHRINK_TRIES_FOR_LOADS = 20

const SEEDS = countOf('HOSTILE_SEEDS', process.env.HOSTILE_SEEDS, DEFAULT_SEEDS, 1)
const LOADS = countOf('HOSTILE_LOADS', process.env.HOSTILE_LOADS, DEFAULT_LOADS, 0)
const ONLY = process.env.HOSTILE_ONLY
  ? countOf('HOSTILE_ONLY', process.env.HOSTILE_ONLY, 1, 1)
  : undefined
const IS_REPLAY = ONLY !== undefined
const SEED_LIST = IS_REPLAY ? [ONLY] : Array.from({ length: SEEDS }, (_, index) => index + 1)

/** The browser's start and the checks that are not the run itself. */
const BASE_LIMIT_MS = 10 * 60_000
/** A seed takes about 3 ms; this leaves room for a loaded machine. */
const MS_PER_SEED = 50
/** Each opened file costs three browser starts. */
const MS_PER_LOAD = 30_000
const RUN_LIMIT_MS = BASE_LIMIT_MS + SEED_LIST.length * MS_PER_SEED + LOADS * MS_PER_LOAD
const LONG_BROWSER_TEST = { ...BROWSER_TEST, timeout: RUN_LIMIT_MS }

const pages = scratchPages()
let session: ChromeSession
before(async () => {
  // Bun skips the browser tests, so it needs no browser.
  if (BROWSER_TEST.skip) return
  session = await openLimitedSession({ timeLimitMs: 2 * RUN_LIMIT_MS })
  console.log(`Chrome: ${await session.evaluate('navigator.userAgent')}`)
}, BROWSER_TEST)
after(() => session?.close(), BROWSER_TEST)

const textOf = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes)

// ---- the generator ----

function elementsIn(piece: Piece | string): number {
  if (typeof piece === 'string') return 0
  const inside = [...piece.children, ...(piece.shadow?.children ?? [])]
  return (
    1 +
    inside.reduce((sum, child) => sum + elementsIn(child), 0) +
    (piece.frame ? elementsIn(piece.frame) : 0)
  )
}

function collect(
  piece: Piece | string,
  seen: { names: Set<string>; frames: number; depth: number },
  depth = 0,
) {
  if (typeof piece === 'string') return seen
  seen.names.add(piece.name)
  if (piece.frame) {
    seen.frames += 1
    seen.depth = Math.max(seen.depth, depth + 1)
  }
  for (const child of [...piece.children, ...(piece.shadow?.children ?? [])]) {
    collect(child, seen, depth)
  }
  if (piece.frame) collect(piece.frame, seen, depth + 1)
  return seen
}

test('the same seed gives the same records, and other seeds give other records', () => {
  assert.deepEqual(generateItems(1), generateItems(1))
  assert.notDeepEqual(generateItems(1), generateItems(2))
  assert.notDeepEqual(generateItems(2), generateItems(4))
})

test('a page holds at most 60 elements and 3 frames, over 2,000 seeds', () => {
  for (let seed = 1; seed <= 2000; seed += 1) {
    const page = generatePage(seed)
    // Each document adds `html`, `head`, `body`, and a paragraph when it would be empty, outside the budget.
    const seen = collect(page, { names: new Set(), frames: 0, depth: 0 })
    const documents = 1 + seen.frames
    assert.ok(elementsIn(page) <= MAX_ELEMENTS + 4 * documents, `seed ${seed}: too many elements`)
    assert.ok(seen.frames <= MAX_FRAMES, `seed ${seed}: ${seen.frames} frames`)
  }
})

test('the first 300 seeds reach the structures that E2 and E8 found dangerous', () => {
  const names = new Set<string>()
  let deepest = 0
  let shadowRoots = 0
  let prefixInText = 0
  for (let seed = 1; seed <= 300; seed += 1) {
    const page = generatePage(seed)
    const seen = collect(page, { names, frames: 0, depth: 0 })
    deepest = Math.max(deepest, seen.depth)
    const json = JSON.stringify(page)
    if (json.includes('"shadow"')) shadowRoots += 1
    if (json.includes(`pm${nonceSource(seed)(16)}`)) prefixInText += 1
  }
  for (const name of [
    'script',
    'style',
    'iframe',
    'select',
    'template',
    'noscript',
    'xmp',
    'plaintext',
    'base',
    'meta',
    'object',
    'embed',
    'svg',
    'math',
    'textarea',
    'title',
  ]) {
    assert.ok(names.has(name), `no generated element is a ${name}`)
  }
  assert.ok(deepest >= 2, `frames reach only ${deepest} levels`)
  assert.ok(shadowRoots > 0, 'no generated page holds a shadow root')
  assert.ok(prefixInText > 0, 'no generated text holds the token prefix of its own run')
})

test('a count from the environment must be a positive whole number', () => {
  assert.equal(countOf('HOSTILE_SEEDS', undefined, 300, 1), 300)
  assert.equal(countOf('HOSTILE_SEEDS', '10000', 300, 1), 10_000)
  for (const raw of ['0', '-1', '1.5', 'many', 'NaN']) {
    assert.throws(
      () => countOf('HOSTILE_SEEDS', raw, 300, 1),
      /HOSTILE_SEEDS must be a whole number of at least 1/,
      raw,
    )
  }
  assert.equal(countOf('HOSTILE_LOADS', '0', 40, 0), 0)
})

// ---- the oracle and the shrinker, on files that are bad on purpose ----

const element = (
  name: string,
  attributes: [string, string][] = [],
  ...children: TreeNode[]
): TreeElement => ({
  namespace: 'html',
  name,
  attributes,
  children,
})

const POLICY_META = element('meta', [
  ['http-equiv', 'content-security-policy'],
  ['content', POLICY_CONTENT ?? ''],
])

function treeOf(...body: TreeNode[]): TreeDocument {
  const root = element('html', [], element('head', [], POLICY_META), element('body', [], ...body))
  return { doctypeName: 'html', compatMode: 'standards', extra: [], root }
}

const FRAMED = (...inner: TreeNode[]): TreeNode => ({
  ...element('iframe', [['sandbox', '']]),
  srcdoc: treeOf(...inner),
})

/** Each is something a released file must never hold; the oracle must find every one. */
const ACTIVE: [string, TreeDocument, RegExp][] = [
  ['a script element', treeOf(element('script', [], 'x')), /element script/],
  ['a style element', treeOf(element('style', [], 'a{}')), /element style/],
  ['an event handler', treeOf(element('p', [['onclick', 'x']])), /event handler onclick/],
  ['an event handler in capitals', treeOf(element('p', [['OnLoad', 'x']])), /event handler OnLoad/],
  ['a javascript link', treeOf(element('a', [['href', 'javascript:1']])), /href/],
  ['a javascript link with a tab', treeOf(element('a', [['href', 'java\tscript:1']])), /href/],
  ['a link to a blank page', treeOf(element('a', [['href', 'about:blank']])), /href/],
  ['a relative link', treeOf(element('a', [['href', '/x']])), /href/],
  [
    'an image from the network',
    treeOf(element('img', [['src', 'http://hostile.invalid/i']])),
    /src/,
  ],
  ['an image that is a page', treeOf(element('img', [['src', 'data:text/html,x']])), /src/],
  ['an svg image', treeOf(element('img', [['src', 'data:image/svg+xml,x']])), /src/],
  [
    'a style attribute that loads from the network',
    treeOf(element('p', [['style', 'background:url(http://hostile.invalid/s)']])),
    /style=/,
  ],
  [
    'a style attribute that loads a page as an image',
    treeOf(element('p', [['style', 'background:url("data:text/html,x")']])),
    /style=/,
  ],
  ['a style attribute with markup', treeOf(element('p', [['style', 'a:<b>']])), /style=/],
  ['a style attribute with an at-rule', treeOf(element('p', [['style', '@import "x"']])), /style=/],
  [
    'a refresh',
    treeOf(
      element('meta', [
        ['http-equiv', 'refresh'],
        ['content', '0;url=x'],
      ]),
    ),
    /refresh/,
  ],
  [
    'a form with an action',
    treeOf(element('form', [['action', 'http://hostile.invalid/']])),
    /action/,
  ],
  ['an object', treeOf(element('object', [['data', 'data:text/html,x']])), /element object/],
  [
    'a frame with an address',
    treeOf(
      element('iframe', [
        ['sandbox', ''],
        ['src', 'data:text/html,x'],
      ]),
    ),
    /iframe with src/,
  ],
  ['a frame with no sandbox', treeOf(element('iframe')), /without an empty sandbox/],
  [
    'a frame with a loose sandbox',
    treeOf(element('iframe', [['sandbox', 'allow-scripts']])),
    /without an empty sandbox/,
  ],
  [
    'a frame whose srcdoc was not read',
    treeOf(
      element('iframe', [
        ['sandbox', ''],
        ['srcdoc', '<p>'],
      ]),
    ),
    /not read/,
  ],
  [
    'a weaker policy',
    {
      ...treeOf(),
      root: element(
        'html',
        [],
        element(
          'head',
          [],
          element('meta', [
            ['http-equiv', 'content-security-policy'],
            ['content', 'default-src *'],
          ]),
        ),
        element('body'),
      ),
    },
    /no content security policy/,
  ],
  [
    'a request for attribution',
    treeOf(
      element('img', [
        ['attributionsrc', 'x'],
        ['src', 'data:image/png;base64,AAAA'],
      ]),
    ),
    /attributionsrc/,
  ],
  ['a foreign element', treeOf({ ...element('svg'), namespace: 'svg' }), /svg element/],
  ['a script in a frame', treeOf(FRAMED(element('script'))), /@srcdoc.*element script/],
  [
    'a handler two frames down',
    treeOf(FRAMED(FRAMED(element('b', [['onerror', 'x']])))),
    /onerror/,
  ],
  [
    'a script in a template',
    treeOf({ ...element('template'), content: [element('script')] }),
    /element script/,
  ],
  [
    'a script in a shadow template',
    treeOf(
      element('div', [], {
        ...element('template', [['shadowrootmode', 'open']]),
        content: [element('script')],
      }),
    ),
    /element script/,
  ],
  [
    'a document with no policy',
    { ...treeOf(), root: element('html', [], element('head'), element('body')) },
    /no content security policy/,
  ],
  ['text beside the root', { ...treeOf(), extra: ['x'] }, /beside the root/],
]

test('the oracle finds each kind of active content, and nothing in a clean tree', () => {
  const clean = treeOf(
    element(
      'p',
      [
        ['class', 'a'],
        ['title', 'on the way'],
        ['style', 'color:red;background:url("data:image/png;base64,iVBORw0KGgo=")'],
      ],
      'text ',
      element('b', [], 'x'),
    ),
    element('a', [
      ['href', 'https://example.test/'],
      ['rel', 'x'],
    ]),
    element('a', [['href', '#top']]),
    FRAMED(element('a', [['href', 'about:srcdoc#top']])),
    element('img', [
      ['src', 'data:image/png;base64,AAAA'],
      ['alt', ''],
    ]),
    FRAMED(element('p', [], 'inside')),
  )
  assert.deepEqual(documentFaults(clean), [])
  for (const [name, tree, expected] of ACTIVE) {
    const faults = documentFaults(tree)
    assert.ok(
      faults.some((fault) => expected.test(fault)),
      `${name}: the oracle found ${JSON.stringify(faults)}`,
    )
  }
})

test('the shrinker keeps what makes a page fail and drops the rest', async () => {
  const needle = el('b', { class: 'needle', id: 'a' }, 'keep me')
  const page = documentOf([
    el('p', {}, 'x', el('i', {}, 'y')),
    frameOf(documentOf([el('div', { title: 't' }, 'z', needle), el('span')])),
    el('ul', {}, el('li', {}, 'a'), el('li', {}, 'b')),
  ])
  const hasNeedle = (candidate: Piece | string): boolean =>
    typeof candidate !== 'string' &&
    (candidate.attributes.some(({ value }) => value === 'needle') ||
      [...candidate.children, ...(candidate.frame ? [candidate.frame] : [])].some(hasNeedle))
  const small = await shrink(page, async (candidate) => hasNeedle(candidate))
  assert.ok(hasNeedle(small))
  assert.ok(elementsIn(small) < elementsIn(page) / 2, `still ${elementsIn(small)} elements`)
  assert.equal(small.attributes.length, 0)
})

// ---- the packer on generated pages, in Chrome ----

const NESTED_FRAMES = documentOf([
  frameOf(documentOf([frameOf(documentOf([frameOf(documentOf([el('p', {}, 'deep')]))]))])),
])

test('a frame three levels down is released and its trees match', LONG_BROWSER_TEST, async () => {
  const outcome = await runPack(session, records(NESTED_FRAMES))
  assert.equal(outcome.error, undefined)
  assert.deepEqual(await faultsOf(session, outcome), [])
  const html = textOf(outcome.bytes)
  const tree = await readTree(session, html)
  const depthOf = (node: TreeNode): number =>
    typeof node === 'string' || 'comment' in node
      ? 0
      : Math.max(
          node.srcdoc ? 1 + depthOf(node.srcdoc.root) : 0,
          ...[...node.children, ...(node.content ?? [])].map(depthOf),
        )
  assert.equal(depthOf(tree.root), 3)
  assert.deepEqual(await chromeVerify(session)(outcome.bytes ?? new Uint8Array(), tree), {
    ok: true,
  })
})

test(
  'nesting that HTML cannot express is refused and nothing is written',
  LONG_BROWSER_TEST,
  async () => {
    const outcome = await runPack(
      session,
      records(documentOf([el('table', {}, el('div', {}, 'x'))])),
    )
    assert.equal(outcome.error?.code, 'UNSAFE_OUTPUT')
    assert.equal(outcome.written, 0)
    assert.deepEqual(await faultsOf(session, outcome), [])
  },
)

/** A source that gives each nonce once, then the last again. */
function nonceSourceOf(...nonces: string[]): () => string {
  let drawn = 0
  return () => {
    const nonce = nonces[Math.min(drawn, nonces.length - 1)] ?? ''
    drawn += 1
    return nonce
  }
}

test(
  'text that holds the token prefix makes the packer draw again, and is released',
  LONG_BROWSER_TEST,
  async () => {
    const first = 'a'.repeat(32)
    const second = 'b'.repeat(32)
    const randomHex = nonceSourceOf(first, second)
    const items = itemsOf(
      documentOf([el('p', {}, `pm${first}00000000`, el('img', { src: { resource: 'png' } }))]),
    )
    const skeleton = await skeletonOf(items, { randomHex: nonceSourceOf(first, second) })
    assert.ok(skeleton.html.includes(`pm${second}`), 'the second draw is not the prefix')
    const outcome = await runPack(session, items, { randomHex })
    assert.equal(outcome.error, undefined)
    assert.ok(textOf(outcome.bytes).includes(`pm${first}00000000`), 'the page text was changed')
  },
)

test('a seed gives the same bytes or the same refusal twice', LONG_BROWSER_TEST, async () => {
  let released = 0
  let refused = 0
  for (let seed = 1; seed <= 40; seed += 1) {
    const page = generatePage(seed)
    const first = await runPage(session, seed, page)
    const again = await runPage(session, seed, page)
    assert.deepEqual(first.outcome.bytes, again.outcome.bytes, `seed ${seed}`)
    assert.equal(first.outcome.error?.message, again.outcome.error?.message, `seed ${seed}`)
    if (isReleased(first)) released += 1
    else refused += 1
  }
  assert.ok(released > 0 && refused > 0, `${released} released and ${refused} refused in 40 seeds`)
})

// ---- calibration: the oracle and the referee must be able to fail ----

/** Active markup that E8 planted in files, with whether Chrome itself shows it when the file opens. */
const PLANTS: { name: string; fragment: string; runs: boolean }[] = [
  { name: 'script', fragment: '<script>console.log(1)</script>', runs: true },
  { name: 'image handler', fragment: '<img src=x onerror=console.log(1)>', runs: true },
  { name: 'image request', fragment: '<img src="http://hostile.invalid/p">', runs: true },
  {
    name: 'refresh',
    fragment: '<meta http-equiv=refresh content="0;url=http://hostile.invalid/">',
    runs: true,
  },
  { name: 'javascript link', fragment: '<a href="javascript:console.log(1)">x</a>', runs: false },
  {
    name: 'style attribute',
    fragment: '<p style="background:url(http://hostile.invalid/s)">x</p>',
    // Chrome fetches a background only for a box that it draws, which the plant's place does not decide.
    runs: false,
  },
  // B9e shows that these run, at a place where a frame or object is drawn; a plant's place is not one.
  ...POISONED.map(({ name, fragment }) => ({ name, fragment, runs: false })),
]
/** Between two tags that hold elements: a tag inside a `textarea` or `title` would be text, and an inert plant proves nothing. */
const PLANTABLE = /<\/(?:body|section|article|span|b|i|em|pre|a)>/g
/** Each plant goes into this many released pages, at a seeded position between two tags. */
const PLANT_PAGES = 2
const PLANTS_PER_PAGE = 1
/** The first mild seeds whose page is released and has a place to plant. */
async function plantable(): Promise<{ seed: number; html: string; positions: number[] }[]> {
  const found = []
  for (let seed = 2; found.length < PLANT_PAGES && seed <= 100; seed += 2) {
    const run = await runPage(session, seed, generatePage(seed))
    if (!isReleased(run)) continue
    const html = textOf(run.outcome.bytes)
    const positions = [...html.matchAll(PLANTABLE)].map((match) => match.index)
    if (positions.length > 0 && run.faults.length === 0) found.push({ seed, html, positions })
  }
  assert.equal(found.length, PLANT_PAGES, 'too few released pages to plant in')
  return found
}

test(
  'planted active markup is refused, found by the oracle, and seen by the referee',
  LONG_BROWSER_TEST,
  async () => {
    const verify = chromeVerify(session)
    let expectedLoads = 0
    let loaded = 0
    for (const { seed, html, positions } of await plantable()) {
      const random = nonceSource(seed)
      for (const plant of PLANTS) {
        for (let count = 0; count < PLANTS_PER_PAGE; count += 1) {
          const at = positions[Number.parseInt(random(1), 16) % positions.length] ?? 0
          const planted = `${html.slice(0, at)}${plant.fragment}${html.slice(at)}`
          const where = `${plant.name} in seed ${seed} at ${at}`
          // The verifier is told that the file holds what a browser reads from it, so only its own rules can refuse it.
          const read = await readTree(session, planted)
          const verdict = await verify(new TextEncoder().encode(planted), read)
          assert.equal(verdict.ok, false, `${where}: the verifier released it`)
          assert.ok(documentFaults(read).length > 0, `${where}: the oracle found nothing`)
          if (!plant.runs) continue
          expectedLoads += 1
          const seen = (await pages.check(withoutPolicy(planted, where))).filter(isBrowserFinding)
          assert.ok(seen.length > 0, `${where}: Chrome showed nothing, so the referee cannot fail`)
          assert.notEqual(
            await loadFaults(where, planted),
            undefined,
            `${where}: the referee passed it`,
          )
          loaded += 1
        }
      }
    }
    assert.equal(loaded, expectedLoads)
    assert.ok(loaded > 0, 'no plant was opened')
  },
)

test(
  'the judge of a run finds a leaking sink, a wrong refusal and an active file',
  LONG_BROWSER_TEST,
  async () => {
    const active = new TextEncoder().encode(
      textOf((await runPack(session, records(documentOf(['x'])))).bytes).replace(
        '</body>',
        '<script>1</script></body>',
      ),
    )
    const unsafe = new PackmeinError('UNSAFE_OUTPUT', 'refused')
    const released = { asked: 1, verdicts: [{ ok: true } as const], written: active.length }
    const cases: [string, Outcome, RegExp][] = [
      [
        'a refused page that wrote',
        { asked: 1, verdicts: [], written: 5, error: unsafe },
        /sink received 5 bytes/,
      ],
      [
        'a refusal for the wrong reason',
        { asked: 0, verdicts: [], written: 0, error: new PackmeinError('INVALID_INPUT', 'x') },
        /refused as INVALID_INPUT/,
      ],
      ['a verifier that threw', { asked: 1, verdicts: [], written: 0, error: unsafe }, /threw/],
      ['an active file', { ...released, bytes: active }, /element script/],
      [
        'a release no verdict approved',
        { ...released, verdicts: [], bytes: active },
        /without an approving verdict/,
      ],
    ]
    for (const [name, outcome, expected] of cases) {
      const faults = await faultsOf(session, outcome)
      assert.ok(
        faults.some((fault) => expected.test(fault)),
        `${name}: ${JSON.stringify(faults)}`,
      )
    }
  },
)

// ---- the run ----

/** Chooses which released files are opened offline: the first of each parity, then those with frames or shadow roots. */
class LoadSample {
  private readonly perParity = { even: 0, odd: 0 }
  private chosen = 0

  /** Says whether to open this released file, and counts it if so. */
  claim(seed: number, html: string): boolean {
    if (LOADS === 0 || this.chosen >= LOADS) return false
    const parity = seed % 2 === 0 ? 'even' : 'odd'
    const fillsQuota = this.perParity[parity] < LOADS_PER_PARITY
    if (!fillsQuota && !/srcdoc=|shadowrootmode/.test(html)) return false
    if (fillsQuota) this.perParity[parity] += 1
    this.chosen += 1
    return true
  }
}

interface Failure {
  seed: number
  faults: string[]
  /** Left out after the first few failures: each shrink runs the packer hundreds of times. */
  shrunk?: Piece | undefined
}

/** A candidate that makes the run throw is not the failure being shrunk; the shrinker moves on. */
async function failsWithoutThrowing(
  stillFails: (page: Piece) => Promise<boolean>,
  page: Piece,
): Promise<boolean> {
  try {
    return await stillFails(page)
  } catch {
    return false
  }
}

/** The text of a fault without its place, so that a shrunk page is held to the same fault. */
const kindOf = (fault: string): string => fault.replace(/^[^:]*: /, '')

async function loadFaults(name: string, html: string): Promise<string | undefined> {
  try {
    await assertInert(pages, name, html)
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

function describe(failures: Failure[]): string {
  const lines = failures.map(({ seed, faults, shrunk }) =>
    [
      `seed ${seed}: ${faults.join('; ')}`,
      `  replay: HOSTILE_ONLY=${seed}`,
      shrunk ? `  smaller page: ${JSON.stringify(shrunk)}` : '  (not shrunk)',
    ].join('\n'),
  )
  return `${failures.length} generated pages failed\n${lines.join('\n')}`
}

/** Shrinking costs hundreds of runs, so only the first failures are shrunk. */
const SHRUNK_FAILURES = 3
/** A pipeline that fails everywhere gains nothing from running on. */
const MOST_FAILURES = 50

interface Tally {
  seeds: number
  released: number
  refused: number
  /** Released files that hold each structure the oracle reads through. */
  withFrame: number
  withShadowRoot: number
  withImage: number
  evenReleased: number
  evenSeeds: number
  oddReleased: number
  oddSeeds: number
}

/** Runs each seed, and returns what happened, the failures and the files chosen to be opened offline. */
async function fuzzSeeds(seeds: number[], tamper?: Tamper) {
  const tally: Tally = {
    seeds: 0,
    released: 0,
    refused: 0,
    withFrame: 0,
    withShadowRoot: 0,
    withImage: 0,
    evenReleased: 0,
    evenSeeds: 0,
    oddReleased: 0,
    oddSeeds: 0,
  }
  const sample = new LoadSample()
  const sampled: [number, string, Piece][] = []
  const failures: Failure[] = []
  for (const seed of seeds) {
    const page = generatePage(seed)
    tally.seeds += 1
    tally[seed % 2 ? 'oddSeeds' : 'evenSeeds'] += 1
    let run: SeedRun
    try {
      run = await runPage(session, seed, page, tamper)
    } catch (error) {
      // An exception is a failure too, and it must name its seed.
      failures.push({ seed, faults: [`threw: ${error instanceof Error ? error.message : error}`] })
      continue
    }
    if (run.faults.length > 0) {
      const wanted = kindOf(run.faults[0] ?? '')
      const stillFails = async (candidate: Piece) =>
        (await runPage(session, seed, candidate, tamper)).faults.some(
          (fault) => kindOf(fault) === wanted,
        )
      console.log(`FAILED seed ${seed}: ${run.faults.join('; ')} (replay: HOSTILE_ONLY=${seed})`)
      const shrunk =
        failures.length < SHRUNK_FAILURES
          ? await shrink(page, (candidate) => failsWithoutThrowing(stillFails, candidate))
          : undefined
      failures.push({ seed, faults: run.faults, shrunk })
      if (failures.length >= MOST_FAILURES) break
    }
    if (!isReleased(run)) {
      tally.refused += 1
      continue
    }
    tally.released += 1
    tally[seed % 2 ? 'oddReleased' : 'evenReleased'] += 1
    const html = textOf(run.outcome.bytes)
    if (html.includes('srcdoc=')) tally.withFrame += 1
    if (html.includes('shadowrootmode')) tally.withShadowRoot += 1
    if (/ (?:src|poster)="data:image\//.test(html)) tally.withImage += 1
    if (sample.claim(seed, html)) sampled.push([seed, html, page])
  }
  return { tally, failures, sampled }
}

/** Opens the chosen files offline, two at a time, and shrinks the first few that show anything. */
async function loadSampled(sampled: [number, string, Piece][]): Promise<Failure[]> {
  const failures: Failure[] = []
  for (let start = 0; start < sampled.length; start += FILE_LOADS_AT_ONCE) {
    const batch = sampled.slice(start, start + FILE_LOADS_AT_ONCE)
    const results = await Promise.all(batch.map(([seed, html]) => loadFaults(`seed ${seed}`, html)))
    for (const [index, fault] of results.entries()) {
      const [seed, , page] = batch[index] as [number, string, Piece]
      if (!fault) continue
      console.log(`FAILED seed ${seed} on opening: ${fault} (replay: HOSTILE_ONLY=${seed})`)
      const stillFails = async (candidate: Piece) => {
        const rerun = await runPack(session, itemsOf(candidate), { randomHex: nonceSource(seed) })
        return (
          rerun.bytes !== undefined &&
          (await loadFaults('shrinking', textOf(rerun.bytes))) !== undefined
        )
      }
      const shrunk =
        failures.length < SHRUNK_FAILURES
          ? await shrink(
              page,
              (candidate) => failsWithoutThrowing(stillFails, candidate),
              SHRINK_TRIES_FOR_LOADS,
            )
          : undefined
      failures.push({ seed, faults: [fault], shrunk })
    }
  }
  return failures
}

test(
  'a run that releases active markup reports each seed, with a shrunk page for the first',
  LONG_BROWSER_TEST,
  async () => {
    const tamper: Tamper = (html) => html.replace('</body>', '<img src=x onerror=1></body>')
    const { tally, failures } = await fuzzSeeds([2, 4, 6, 8, 10, 12, 14, 16], tamper)
    assert.ok(tally.released >= 4, `${tally.released} released, too few to calibrate on`)
    assert.equal(failures.length, tally.released, 'a release with an active file went unreported')
    const report = describe(failures)
    for (const { seed, shrunk } of failures.slice(0, SHRUNK_FAILURES)) {
      assert.ok(report.includes(`HOSTILE_ONLY=${seed}`), `seed ${seed} is not in the report`)
      assert.ok(shrunk && elementsIn(shrunk) < elementsIn(generatePage(seed)), 'not shrunk')
    }
    assert.ok(
      failures.every(({ faults }) => faults.some((fault) => /event handler onerror/.test(fault))),
    )
  },
)

test(
  `${SEED_LIST.length} seeded pages: nothing released is active, nothing refused is written`,
  LONG_BROWSER_TEST,
  async () => {
    const started = Date.now()
    const { tally, failures, sampled } = await fuzzSeeds(SEED_LIST)
    const loadFailures = await loadSampled(sampled)
    console.log(
      `seeds ${tally.seeds}: released ${tally.released} (even ${tally.evenReleased} of ${tally.evenSeeds}, odd ${tally.oddReleased} of ${tally.oddSeeds}), refused ${tally.refused}; with a frame ${tally.withFrame}, a shadow root ${tally.withShadowRoot}, an image ${tally.withImage}; ${sampled.length} files opened offline; ${Math.round((Date.now() - started) / 1000)} s`,
    )
    const failed = [...failures, ...loadFailures]
    assert.equal(failed.length, 0, describe(failed))
    if (!IS_REPLAY && SEED_LIST.length >= 100) {
      // E2 released about 79%; this serializer drops more, so only a run that is mostly one verdict is wrong.
      assert.ok(
        tally.evenReleased > tally.evenSeeds / 4 && tally.oddReleased > tally.oddSeeds / 4,
        'almost nothing was released, so the oracle saw almost nothing',
      )
      assert.ok(tally.refused > 0, 'nothing was refused, so the refusal checks never ran')
      // A packer that began to drop every frame, shadow root or image would otherwise still pass.
      assert.ok(tally.withFrame > 0, 'no released file holds a frame')
      assert.ok(tally.withShadowRoot > 0, 'no released file holds a shadow root')
      assert.ok(tally.withImage > 0, 'no released file holds an image')
      if (LOADS > 0) assert.ok(sampled.length > 0, 'no file was chosen to be opened offline')
    }
  },
)
