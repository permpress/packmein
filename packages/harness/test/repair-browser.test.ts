// The repair loop against Chrome: each case is a page that a parser reads differently from its
// tree. Released pages are written to a file, loaded from disk in a second Chrome, and read back.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import {
  settleNesting,
  type TreeDocument,
  type TreeElement,
  type TreeNode,
  writeTree,
} from '@packmein/core'
import { type ChromeSession, chromeVerify } from '../src/in-chrome.ts'
import { BROWSER_TEST, leavesNothingBehind } from './offline-helpers.ts'
import { openLimitedSession } from './step-limit.ts'
import { el, type Piece, pageOf, writePages } from './verify-pages.ts'

/** One Chrome verifies every case, so its time limit covers all of them. */
const SESSION_LIMIT_MS = 300_000
const DISK_LOADS_AT_ONCE = 4

let session: ChromeSession
before(async () => {
  session = await openLimitedSession({ timeLimitMs: SESSION_LIMIT_MS })
}, BROWSER_TEST)
after(() => session?.close(), BROWSER_TEST)

const noCheck = { checkSkeleton: () => {} }

const link = (...children: (Piece | string)[]): Piece => ({
  name: 'a',
  attributes: { href: '#x' },
  children,
})

/** The names of E9's catalogue, with the repairs this loop makes, or `null` where it refuses. */
const CASES: [name: string, body: (Piece | string)[], steps: string | null][] = [
  // A p closed by a block.
  ['p>div', [el('p', 'text ', el('div', 'in'), 'after')], 'split p'],
  ['p>ul', [el('p', 'text ', el('ul', el('li', 'x')), 'after')], 'split p'],
  ['p>h1', [el('p', 'text ', el('h1', 'in'), 'after')], 'split p'],
  ['p>blockquote', [el('p', el('blockquote', 'in'))], 'split p'],
  ['p>pre', [el('p', 'text ', el('pre', 'in'))], 'split p'],
  ['p>form', [el('p', 'text ', el('form', 'in'), 'after')], 'split p'],
  ['p>table', [el('p', el('table', el('tbody', el('tr', el('td', 'c')))))], 'split p'],
  ['p>p', [el('p', 'a', el('p', 'b'))], 'split p'],
  ['p>span>div', [el('p', el('span', el('div', 'in')))], 'split span, split p'],
  ['p>a>div', [el('p', link(el('div', 'in')))], 'split a, split p'],
  ['p>b>p', [el('p', el('b', el('p', 'in')))], 'split b, split p'],
  ['p>li', [el('p', el('li', 'x'))], 'split p'],
  ['p>dd', [el('p', el('dd', 'x'))], 'split p'],
  ['p>ruby>div', [el('p', el('ruby', el('div', 'in')))], 'split ruby, split p'],
  ['p>button>div', [el('p', el('button', el('div', 'in')))], ''],
  ['p>td>div', [el('p', el('table', el('tbody', el('tr', el('td', el('div', 'in'))))))], 'split p'],
  // Table parts.
  ['table>tr', [el('table', el('tr', el('td', 'c')))], 'wrap tr in tbody'],
  ['table>td', [el('table', el('td', 'c'))], 'wrap td in tr, wrap tr in tbody'],
  ['tbody>td', [el('table', el('tbody', el('td', 'c')))], 'wrap td in tr'],
  ['table>th', [el('table', el('th', 'c'))], 'wrap th in tr, wrap tr in tbody'],
  // An element inside itself.
  ['a>a', [link('x', link('y'))], 'split a'],
  ['a>b>a', [link(el('b', link('y')))], 'split b, split a'],
  ['a>div>a', [link(el('div', link('y')))], 'split div, split a'],
  [
    'a>div>div>a keeps both links',
    [link('x', el('div', 'p', el('div', 'q', link('y'), 'r'), 's'), 't')],
    'split div, split div, split a',
  ],
  ['a>button>a', [link(el('button', link('y')))], 'split button, split a'],
  ['form>form', [el('form', el('input'), el('form', el('input')))], 'split form'],
  ['form>div>form', [el('form', el('div', el('form', el('input'))))], 'split div, split form'],
  [
    'form>table>form',
    [el('form', el('table', el('tbody', el('tr', el('td', el('form', el('input')))))))],
    'retag form to span',
  ],
  ['form x form y z', [el('form', 'x', el('form', 'y'), 'z')], 'split form'],
  ['a x a y z', [link('x', link('y'), 'z')], 'split a'],
  ['button>button', [el('button', 'a', el('button', 'b'))], 'split button'],
  ['button>span>button', [el('button', el('span', el('button', 'b')))], 'split span, split button'],
  ['h1>h2', [el('h1', 'a', el('h2', 'b'))], 'split h1'],
  ['h2>h2', [el('h2', el('h2', 'b'))], 'split h2'],
  ['li>li', [el('ul', el('li', 'a', el('li', 'b')))], 'split li'],
  ['li>div>li', [el('ul', el('li', el('div', el('li', 'b'))))], 'split div, split li'],
  ['li>span>li', [el('ul', el('li', el('span', el('li', 'b'))))], 'split span, split li'],
  ['li>ul>li', [el('ul', el('li', 'a', el('ul', el('li', 'b'))))], ''],
  ['dd>dd', [el('dl', el('dd', 'a', el('dd', 'b')))], 'split dd'],
  ['dt>dd', [el('dl', el('dt', 'a', el('dd', 'b')))], 'split dt'],
  ['dd>dt', [el('dl', el('dd', 'a', el('dt', 'b')))], 'split dd'],
  ['option>option', [el('select', el('option', 'a', el('option', 'b')))], 'split option'],
  ['rt>rt', [el('ruby', 'a', el('rt', 'b', el('rt', 'c')))], 'split rt'],
  // Two classes and several defects in one page.
  [
    'p>div, a>a and table>tr together',
    [el('p', 'a', el('div', 'b')), link('x', link('y')), el('table', el('tr', el('td', 'c')))],
    'split p, split a, wrap tr in tbody',
  ],
  // Refused: nothing in the three classes fits, or the wrappers of this loop do not reach a match.
  ['table>div', [el('table', el('div', 'x'))], null],
  ['table>text', [el('table', 'loose')], null],
  ['table>span', [el('table', el('span', 'x'))], null],
  ['table>a', [el('table', link('x'))], null],
  ['table>p', [el('table', el('p', 'x'))], null],
  ['tbody>div', [el('table', el('tbody', el('div', 'x')))], null],
  ['tr>text', [el('table', el('tbody', el('tr', 'x')))], null],
  ['tbody>tbody', [el('table', el('tbody', el('tbody', el('tr', el('td', 'x')))))], null],
  ['thead>thead', [el('table', el('thead', el('thead', el('tr', el('td', 'x')))))], null],
  ['tr>tr', [el('table', el('tbody', el('tr', el('tr', el('td', 'x')))))], null],
  ['tr>tbody', [el('table', el('tbody', el('tr', el('tbody'))))], null],
  ['td>td', [el('table', el('tbody', el('tr', el('td', el('td', 'x')))))], null],
  ['td>tr', [el('table', el('tbody', el('tr', el('td', el('tr', el('td', 'x'))))))], null],
  ['th>th', [el('table', el('tbody', el('tr', el('th', el('th', 'x')))))], null],
  ['tr>table', [el('table', el('tbody', el('tr', el('table'))))], null],
  ['caption>tr', [el('table', el('caption', el('tr', el('td', 'x'))))], null],
  ['td outside a table', [{ name: 'td', children: ['x'] }], null],
  ['tr outside a table', [el('tr', el('td', 'x'))], null],
  ['tr in a div', [el('div', el('tr', el('td', 'x')))], null],
  ['nobr>nobr', [el('nobr', 'a', el('nobr', 'b'))], null],
  ['select>input', [el('select', el('input'))], null],
  ['select>select', [el('select', el('select', el('option', 'b')))], null],
  ['option>optgroup', [el('select', el('option', 'a', el('optgroup', el('option', 'b'))))], null],
  ['rt>rp', [el('ruby', el('rt', 'b', el('rp', 'c')))], null],
  ['rb>rt', [el('ruby', el('rb', 'b', el('rt', 'c')))], null],
  [
    'html in the body',
    [{ name: 'html', attributes: { lang: 'xx' }, children: [el('div', 'x')] }],
    null,
  ],
  [
    'body in the body',
    [{ name: 'body', attributes: { class: 'late' }, children: [el('div', 'x')] }],
    null,
  ],
  ['head in the body', [el('head', el('div', 'x'))], null],
  ['a void element with children', [el('hr', 'x')], null],
  ['p>img>div, an img with children', [el('p', el('img', el('div', 'in')))], null],
  ['a>img>a, an img with children', [link(el('img', link('y')))], null],
  ['text in img', [el('img', 'x')], null],
  ['div in input', [el('input', el('div', 'x'))], null],
]

/** The text nodes of a tree in order, to see that a repair moved none. */
function textOf(nodes: readonly TreeNode[]): string[] {
  return nodes.flatMap((node) => {
    if (typeof node === 'string') return [node]
    return 'comment' in node ? [] : textOf(node.children)
  })
}

function elementNames(nodes: readonly TreeNode[], names = new Set<string>()): Set<string> {
  for (const node of nodes) {
    if (typeof node === 'string' || 'comment' in node) continue
    names.add(node.name)
    elementNames(node.children, names)
  }
  return names
}

function withoutFrames(node: TreeNode): TreeNode {
  if (typeof node === 'string' || 'comment' in node) return node
  const { srcdoc: _frame, ...rest } = node
  return { ...rest, children: rest.children.map(withoutFrames) }
}

/** Reads the document that Chrome loaded from a file, in the shape of a tree, with no frame's content. */
const READ_LOADED = `(() => {
  const NS = { 'http://www.w3.org/1999/xhtml': 'html', 'http://www.w3.org/2000/svg': 'svg', 'http://www.w3.org/1998/Math/MathML': 'math' }
  const read = (node) => {
    if (node.nodeType === 3) return node.data
    if (node.nodeType === 8) return { comment: node.data }
    const element = { namespace: NS[node.namespaceURI], name: node.localName, attributes: Array.from(node.attributes, (a) => [a.name, a.value]), children: Array.from(node.childNodes, read) }
    if (node.localName === 'template') element.content = Array.from(node.content.childNodes, read)
    return element
  }
  return JSON.stringify({ doctype: document.doctype && document.doctype.name, mode: document.compatMode, root: read(document.documentElement) })
})()`

async function loadedFromDisk(
  html: string,
): Promise<{ doctype: string; mode: string; root: TreeElement }> {
  const folder = await mkdtemp(join(tmpdir(), 'pm-repair-'))
  try {
    const file = join(folder, 'page.html')
    await writeFile(file, html)
    const own = await openLimitedSession({ url: pathToFileURL(file).href })
    try {
      return JSON.parse(String(await own.evaluate(READ_LOADED)))
    } finally {
      await own.close()
    }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

/** Writes the pages with the serializer, then runs the loop against Chrome. */
function settled(pages: Piece[], maxSteps?: number) {
  const written = writePages(pages)
  const options = maxSteps === undefined ? noCheck : { ...noCheck, maxSteps }
  return { written, run: () => settleNesting(written, chromeVerify(session), options) }
}

const released: { name: string; html: string; tree: TreeDocument }[] = []

const describeSteps = (steps: { kind: string; names: string[] }[]) =>
  steps
    .map(({ kind, names }) => `${kind} ${names.join(' in ')}`.replace(/ in span$/, ' to span'))
    .join(', ')

for (const [name, body, expected] of CASES) {
  test(`${name}: ${expected === null ? 'refused' : 'released'}`, BROWSER_TEST, async () => {
    const { written, run } = settled([pageOf(body)])
    const result = await run()
    if (expected === null) {
      assert.equal(result.ok, false, 'a page that no class fits was released')
      assert.equal(result.ok ? '' : result.failure.reason, 'mismatch')
      return
    }
    assert.equal(
      result.ok,
      true,
      result.ok ? '' : `${result.failure.path}: ${result.failure.detail}`,
    )
    if (!result.ok) return
    assert.equal(describeSteps(result.steps), expected)
    assert.equal(result.html, writeTree(result.tree))

    const bodyBefore = (written.tree.root.children[1] as TreeElement).children
    const bodyAfter = (result.tree.root.children[1] as TreeElement).children
    assert.deepEqual(textOf(bodyAfter), textOf(bodyBefore), 'the text moved or changed')
    const namesBefore = elementNames(bodyBefore)
    for (const added of elementNames(bodyAfter)) {
      assert.ok(namesBefore.has(added) || ['span', 'tbody', 'tr'].includes(added), added)
    }

    released.push({ name, html: result.html, tree: result.tree })
  })
}

test(
  'every released file, loaded from disk in Chrome, is the repaired tree',
  BROWSER_TEST,
  async () => {
    assert.ok(released.length > 0 || process.argv.includes('--test-name-pattern'))
    const queue = [...released]
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const loaded = await loadedFromDisk(next.html)
        assert.equal(loaded.doctype, 'html', next.name)
        assert.equal(loaded.mode, 'CSS1Compat', next.name)
        assert.deepEqual(loaded.root, withoutFrames(next.tree.root), next.name)
      }
    }
    await Promise.all(Array.from({ length: DISK_LOADS_AT_ONCE }, worker))
  },
)

test(
  'a defect in a frame is repaired in the nested document and the srcdoc is written again',
  BROWSER_TEST,
  async () => {
    const frames = [
      pageOf([{ name: 'iframe', frame: 1 }, el('p', 'top ', el('div', 'in'))]),
      pageOf([el('p', 'a', el('div', 'b'), 'c'), link('x', link('y'))]),
    ]
    const written = writePages(frames)
    const result = await settleNesting(written, chromeVerify(session), noCheck)
    assert.equal(
      result.ok,
      true,
      result.ok ? '' : `${result.failure.path}: ${result.failure.detail}`,
    )
    if (!result.ok) return
    assert.deepEqual(
      result.steps.map(({ path }) => path.includes('/srcdoc/')),
      [true, true, false],
    )
    const iframe = (result.tree.root.children[1] as TreeElement).children[0] as TreeElement
    const nested = iframe.srcdoc as TreeDocument
    assert.equal(iframe.attributes.find(([name]) => name === 'srcdoc')?.[1], writeTree(nested))
    assert.match(
      writeTree(nested),
      /<p>a<\/p><div>b<\/div><p>c<\/p><a href="about:srcdoc#x">x<\/a><a href="about:srcdoc#x">y<\/a>/,
    )
    const loaded = await loadedFromDisk(result.html)
    const frame = (loaded.root.children[1] as TreeElement).children[0] as TreeElement
    assert.equal(frame.attributes.find(([name]) => name === 'srcdoc')?.[1], writeTree(nested))
  },
)

const HOSTILE_HEAD: TreeNode[] = [
  { namespace: 'html', name: 'meta', attributes: [['charset', 'utf-8']], children: [] },
]

function handBuilt(...body: TreeNode[]): TreeDocument {
  const section = (name: string, children: TreeNode[]): TreeElement => ({
    namespace: 'html',
    name,
    attributes: [],
    children,
  })
  return {
    doctypeName: 'html',
    compatMode: 'standards',
    extra: [],
    root: section('html', [section('head', HOSTILE_HEAD), section('body', body)]),
  }
}

test(
  'the loop parses without running anything: a hand-built hostile tree is refused as a violation',
  BROWSER_TEST,
  async () => {
    await leavesNothingBehind(async (tempRoot) => {
      const own = await openLimitedSession({ tempRoot })
      try {
        const hostile = handBuilt({
          namespace: 'html',
          name: 'p',
          attributes: [],
          children: [
            {
              namespace: 'html',
              name: 'img',
              attributes: [
                ['src', 'http://remote.invalid/a.png'],
                ['onerror', 'globalThis.ran = 1'],
              ],
              children: [],
            },
            { namespace: 'html', name: 'div', attributes: [], children: ['x'] },
          ],
        })
        const result = await settleNesting(
          { html: writeTree(hostile), tree: hostile },
          chromeVerify(own),
          noCheck,
        )
        assert.equal(result.ok, false)
        assert.equal(result.ok ? '' : result.failure.reason, 'violation')
        assert.deepEqual(result.steps, [])
        await new Promise((done) => setTimeout(done, 500))
        assert.equal(await own.evaluate('globalThis.ran'), undefined)
      } finally {
        await own.close()
      }
    })
  },
)

test(
  'a chain of 600 divs, which Chrome flattens, is refused: no class fits and no repair is tried',
  BROWSER_TEST,
  async () => {
    let chain: TreeElement = {
      namespace: 'html',
      name: 'div',
      attributes: [],
      children: ['bottom'],
    }
    for (let level = 1; level < 600; level += 1) {
      chain = { namespace: 'html', name: 'div', attributes: [], children: [chain] }
    }
    const deep = handBuilt(chain)
    const result = await settleNesting(
      { html: writeTree(deep), tree: deep },
      chromeVerify(session),
      noCheck,
    )
    assert.equal(result.ok, false)
    assert.equal(result.ok ? '' : result.failure.reason, 'mismatch')
    assert.deepEqual(result.steps, [])
  },
)

test(
  'the cap stops the loop in Chrome, and maxSteps 0 refuses every repairable tree',
  BROWSER_TEST,
  async () => {
    const defects = Array.from({ length: 5 }, () => el('p', 'a', el('div', 'b')))
    const capped = await settled([pageOf(defects)], 3).run()
    assert.equal(capped.ok, false)
    assert.equal(capped.steps.length, 3)
    const none = await settled([pageOf(defects)], 0).run()
    assert.equal(none.ok, false)
    assert.equal(none.steps.length, 0)
    assert.equal((await settled([pageOf(defects)], 5).run()).ok, true)
  },
)

test('a split gives no two elements the same id', BROWSER_TEST, async () => {
  const page = pageOf([
    {
      name: 'p',
      attributes: { id: 'one', class: 'c' },
      children: ['a', el('div'), 'b', el('div'), 'c'],
    },
  ])
  const result = await settled([page]).run()
  assert.equal(result.ok, true)
  if (!result.ok) return
  const ids = ((result.tree.root.children[1] as TreeElement).children as TreeElement[]).flatMap(
    ({ attributes }) => attributes.filter(([name]) => name === 'id'),
  )
  assert.deepEqual(ids, [['id', 'one']])
})
