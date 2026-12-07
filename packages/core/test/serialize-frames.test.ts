import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  chooseTokenPrefix,
  DEFAULT_FRAME_DEPTH,
  type FrameInput,
  MAX_FRAME_DEPTH,
  RECORD_LIMITS,
  type SerializeContext,
  serializeFrame,
  type TreeElement,
} from '../src/index.ts'
import { ADDRESS_ATTRIBUTES } from '../src/rules.ts'
import {
  bodyHtml,
  build,
  contextFor,
  frameInput,
  frameRecord,
  h,
  iframeOf,
  loadedResource,
  lossCodes,
  SCAFFOLD_HEAD,
  withFrames,
  withShadow,
} from './helpers.ts'

/** Written independently of the serializer: the characters an attribute value escapes. */
function asAttribute(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

const EMPTY_DOCUMENT = `<!doctype html><html><head>${SCAFFOLD_HEAD}</head><body></body></html>`
const EMPTY_FRAME = `<iframe sandbox="" srcdoc="${asAttribute(EMPTY_DOCUMENT)}"></iframe>`

function serializeWithFrames(
  bodyChildren: Parameters<typeof frameInput>[1],
  inputs: FrameInput[],
  frameDepth = DEFAULT_FRAME_DEPTH,
  context = contextFor(),
) {
  const top = frameInput(0, bodyChildren)
  return serializeFrame(top.frame, top.ops, withFrames(context, [top, ...inputs], frameDepth))
}

function iframeElement(tree: TreeElement): TreeElement {
  const body = tree.children[1]
  assert.ok(body && typeof body !== 'string' && 'children' in body)
  const frame = body.children.find(
    (child): child is TreeElement =>
      typeof child !== 'string' && 'name' in child && child.name === 'iframe',
  )
  assert.ok(frame)
  return frame
}

test('an iframe with a child frame is written as a sandboxed srcdoc holding the child document', () => {
  const child = frameInput(1, [h('p', {}, 'inside')])
  const result = serializeWithFrames([iframeOf(1, { id: 'f', title: 't' })], [child])
  const childHtml = `<!doctype html><html><head>${SCAFFOLD_HEAD}</head><body><p>inside</p></body></html>`
  assert.equal(
    bodyHtml(result),
    `<iframe id="f" title="t" sandbox="" srcdoc="${asAttribute(childHtml)}"></iframe>`,
  )
  const frame = iframeElement(result.tree.root)
  assert.deepEqual(frame.attributes, [
    ['id', 'f'],
    ['title', 't'],
    ['sandbox', ''],
    ['srcdoc', childHtml],
  ])
  assert.deepEqual(frame.children, [])
  assert.deepEqual(frame.srcdoc, serializeFrame(child.frame, child.ops, contextFor()).tree)
  assert.deepEqual(result.losses, [])
})

test('a resource used in a child frame has its token once, inside srcdoc, and is listed in uses', () => {
  const child = frameInput(1, [h('img', { src: { resource: 'r1' } })])
  const context = contextFor(loadedResource('r1', 'image/png'))
  const result = serializeWithFrames([iframeOf(1)], [child], DEFAULT_FRAME_DEPTH, context)
  assert.equal(result.uses.length, 1)
  const token = result.uses[0]?.token ?? ''
  assert.equal(result.html.split(token).length - 1, 1)
  assert.ok(
    iframeElement(result.tree.root).attributes.some(
      ([name, value]) => name === 'srcdoc' && value.includes(token),
    ),
  )
})

test('tokens in parent and child frames share one counter and stay unique', () => {
  const child = frameInput(1, [h('img', { src: { resource: 'r1' } })])
  const context = contextFor(loadedResource('r1', 'image/png'))
  const result = serializeWithFrames(
    [h('img', { src: { resource: 'r1' } }), iframeOf(1), h('img', { src: { resource: 'r1' } })],
    [child],
    DEFAULT_FRAME_DEPTH,
    context,
  )
  const tokens = result.uses.map((use) => use.token)
  assert.equal(tokens.length, 3)
  assert.equal(new Set(tokens).size, 3)
})

test('quotes, ampersands and angle brackets in a child are escaped once, and the tree holds them raw', () => {
  const child = frameInput(1, [h('p', { title: 'a"b&c' }, 'x<y & "z"')])
  const result = serializeWithFrames([iframeOf(1)], [child])
  assert.ok(result.html.includes('x&amp;lt;y &amp;amp; &quot;z&quot;'))
  assert.equal(result.html.includes('x<y'), false)
  const frame = iframeElement(result.tree.root)
  const srcdoc = frame.attributes.find(([name]) => name === 'srcdoc')?.[1] ?? ''
  assert.ok(srcdoc.includes('<p title="a&quot;b&amp;c">x&lt;y &amp; "z"</p>'))
  assert.deepEqual(frame.srcdoc, serializeFrame(child.frame, child.ops, contextFor()).tree)
})

test('a carriage return in a child survives two levels of escaping', () => {
  const child = frameInput(1, [h('p', {}, 'a\r\nb')])
  const result = serializeWithFrames([iframeOf(1)], [child])
  assert.equal(result.html.includes('\r'), false)
  const srcdoc = iframeElement(result.tree.root).srcdoc
  assert.equal(srcdoc?.root.children.length, 2)
})

test('frames three deep give three nested srcdoc, each escaped again', () => {
  const innermost = frameInput(3, [h('p', {}, 'a&b')])
  const middle = frameInput(2, [iframeOf(3)])
  const outer = frameInput(1, [iframeOf(2)])
  const result = serializeWithFrames([iframeOf(1)], [outer, middle, innermost])
  assert.ok(result.html.includes('a&amp;amp;amp;amp;b'))
  const first = iframeElement(result.tree.root)
  const second = iframeElement(first.srcdoc?.root ?? result.tree.root)
  const third = iframeElement(second.srcdoc?.root ?? result.tree.root)
  assert.deepEqual(third.srcdoc, serializeFrame(innermost.frame, innermost.ops, contextFor()).tree)
  assert.deepEqual(result.losses, [])
})

test('a frame past the depth limit is replaced by the empty document, with the depth in the loss', () => {
  const deepest = frameInput(2, [h('p', {}, 'too deep')])
  const outer = frameInput(1, [iframeOf(2)])
  const result = serializeWithFrames([iframeOf(1)], [outer, deepest], 1)
  assert.equal(result.html.includes('too deep'), false)
  assert.deepEqual(result.losses, [
    { code: 'frame-unreadable', detail: 'depth 2 over the limit 1 (1)' },
  ])
  const inner = iframeElement(iframeElement(result.tree.root).srcdoc?.root ?? result.tree.root)
  assert.equal(inner.srcdoc?.root.children.length, 2)
})

test('a depth limit of 0 writes no child frame, and one of 1 writes one', () => {
  const child = frameInput(1, [h('p', {}, 'seen')])
  assert.equal(serializeWithFrames([iframeOf(1)], [child], 0).html.includes('seen'), false)
  assert.equal(serializeWithFrames([iframeOf(1)], [child], 1).html.includes('seen'), true)
})

test('a frameDepth that is not an integer from 0 to the maximum is refused', () => {
  const child = frameInput(1, [])
  for (const depth of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, MAX_FRAME_DEPTH + 1]) {
    assert.throws(() => serializeWithFrames([iframeOf(1)], [child], depth), {
      code: 'INVALID_INPUT',
    })
  }
})

test('text inside an iframe is not written, and an element inside it is a loss', () => {
  const result = serializeWithFrames(
    [iframeOf(undefined, {}, '</iframe><img src=x onerror=1>', h('b', {}, 'x'))],
    [],
  )
  assert.equal(bodyHtml(result), EMPTY_FRAME)
  assert.deepEqual(lossCodes(result), ['invalid-nesting-dropped', 'frame-unreadable'])
})

test('an iframe with a src and no child frame is written as an empty document with a loss', () => {
  const result = serializeWithFrames([iframeOf(undefined, { src: 'http://remote/' })], [])
  assert.equal(bodyHtml(result), EMPTY_FRAME)
  assert.deepEqual(result.losses, [
    { code: 'reference-dropped', detail: 'src (1)' },
    { code: 'frame-unreadable', detail: 'no captured frame (1)' },
  ])
})

test('a child frame with no records, a null entry, or a root that is not html is unreadable', () => {
  const notHtml = frameInput(2, [])
  const div = build(h('div'))
  const bad: FrameInput = { frame: notHtml.frame, ops: div }
  const context = withFrames(contextFor(), [bad])
  const frames = new Map(context.frames)
  frames.set(3, null as unknown as FrameInput)
  frames.set(4, { frame: frameRecord(), ops: [] })
  for (const id of [1, 2, 3, 4]) {
    const top = frameInput(0, [iframeOf(id)])
    const result = serializeFrame(top.frame, top.ops, { ...context, frames })
    assert.equal(bodyHtml(result), EMPTY_FRAME, `frame ${id}`)
    assert.deepEqual(lossCodes(result), ['frame-unreadable'], `frame ${id}`)
  }
})

test('a frame that names itself, its parent, or is named twice is written once', () => {
  const child = frameInput(1, [iframeOf(1), iframeOf(0), h('p', {}, 'once')])
  const result = serializeWithFrames([iframeOf(1), iframeOf(1)], [child])
  assert.equal(result.html.split('once').length - 1, 1)
  assert.deepEqual(result.losses, [
    { code: 'frame-unreadable', detail: 'frame already written (3)' },
  ])
})

test('many iframes naming one frame write its document once', () => {
  const leaf = frameInput(1, [h('p', {}, 'x'.repeat(1000))])
  const many = Array.from({ length: 50 }, () => iframeOf(1))
  const result = serializeWithFrames(many, [leaf])
  assert.equal(result.html.split('x'.repeat(1000)).length - 1, 1)
})

test('the output limit stops a document that escaping would grow past it', () => {
  const child = frameInput(1, [h('p', {}, '&'.repeat(5000))])
  const top = frameInput(0, [iframeOf(1)])
  const context = withFrames({ ...contextFor(), maxSkeletonLength: 20_000 }, [top, child])
  assert.throws(() => serializeFrame(top.frame, top.ops, context), { code: 'INVALID_INPUT' })
})

test('only id, class, title, name, width and height stay on an iframe', () => {
  const attributes = {
    id: 'a',
    class: 'b',
    title: 'c',
    name: 'd',
    width: '1',
    height: '2',
    src: 'http://remote/',
    srcdoc: '<script>1</script>',
    sandbox: 'allow-scripts',
    allow: 'camera',
    allowfullscreen: '',
    csp: 'x',
    credentialless: '',
    referrerpolicy: 'origin',
    loading: 'lazy',
    onload: 'x()',
  }
  const result = serializeWithFrames([iframeOf(undefined, attributes)], [])
  const names = iframeElement(result.tree.root).attributes.map(([name]) => name)
  assert.deepEqual(names, ['id', 'class', 'title', 'name', 'width', 'height', 'sandbox', 'srcdoc'])
  assert.equal(result.html.includes('allow-scripts'), false)
  assert.equal(result.html.includes('<script>'), false)
  assert.deepEqual(lossCodes(result), [
    'reference-dropped',
    'attribute-dropped-by-policy',
    'frame-unreadable',
  ])
})

test('a duplicate iframe attribute keeps the first, as a parser does', () => {
  const frame = iframeOf(undefined)
  frame.attributes = [
    { name: 'id', value: 'first' },
    { name: 'id', value: 'second' },
  ]
  const result = serializeWithFrames([frame], [])
  assert.deepEqual(iframeElement(result.tree.root).attributes[0], ['id', 'first'])
})

test('a fragment link is kept at depth 0 and becomes about:srcdoc#id inside a frame', () => {
  const child = frameInput(1, [h('a', { href: '#t' }, 'in'), h('area', { href: '#u' })])
  const result = serializeWithFrames([h('a', { href: '#t' }, 'out'), iframeOf(1)], [child])
  assert.ok(result.html.startsWith('<!doctype html>'))
  assert.equal(bodyHtml(result).startsWith('<a href="#t">out</a>'), true)
  const srcdoc = iframeElement(result.tree.root).attributes.find(([name]) => name === 'srcdoc')?.[1]
  assert.ok(srcdoc?.includes('<a href="about:srcdoc#t">in</a>'))
  assert.ok(srcdoc?.includes('<area href="about:srcdoc#u">'))
})

test('fragment links are rewritten at every depth of frames, and other links are left alone', () => {
  const inner = frameInput(2, [
    h('a', { href: '#deep' }),
    h('a', { href: 'https://example.com/#x' }),
  ])
  const outer = frameInput(1, [iframeOf(2)])
  const result = serializeWithFrames([iframeOf(1)], [outer, inner])
  const middle = iframeElement(result.tree.root).srcdoc
  const innermost = iframeElement(middle?.root ?? result.tree.root).srcdoc
  const body = innermost?.root.children[1]
  assert.ok(body && typeof body !== 'string' && 'children' in body)
  assert.deepEqual(
    body.children.map((child) =>
      typeof child !== 'string' && 'attributes' in child ? child.attributes : [],
    ),
    [[['href', 'about:srcdoc#deep']], [['href', 'https://example.com/#x']]],
  )
})

test('an about:srcdoc address from the page is dropped, inside a frame as well', () => {
  const child = frameInput(1, [
    h('a', { href: 'about:srcdoc#t' }, 'x'),
    h('a', { href: ' #t' }, 'y'),
  ])
  const result = serializeWithFrames([iframeOf(1)], [child])
  assert.equal(result.html.includes('href'), false)
  assert.ok(lossCodes(result).includes('reference-dropped'))
})

test('a srcdoc attribute on any other element is dropped', () => {
  const result = serializeWithFrames([h('div', { srcdoc: '<p>x</p>' }, 'd')], [])
  assert.equal(bodyHtml(result), '<div>d</div>')
})

test('a childFrame on an element other than an iframe changes nothing', () => {
  const plain = h('div', {}, 'd')
  plain.childFrame = 1
  const result = serializeWithFrames([plain], [frameInput(1, [h('p', {}, 'x')])])
  assert.equal(bodyHtml(result), '<div>d</div>')
})

test('a childFrame that is not an integer is refused', () => {
  for (const childFrame of ['1', 1.5, null, Number.NaN]) {
    const top = frameInput(0, [iframeOf(1)])
    const ops = top.ops.map((op) =>
      op.op === 'element' && op.name === 'iframe' ? { ...op, childFrame } : op,
    )
    assert.throws(() => serializeFrame(top.frame, ops as never, withFrames(contextFor(), [top])), {
      code: 'INVALID_INPUT',
    })
  }
})

test('a malformed child frame is refused, not skipped', () => {
  const child: FrameInput = {
    frame: frameRecord(),
    ops: [{ op: 'text', id: 1, parent: 9, text: 'x' }],
  }
  const top = frameInput(0, [iframeOf(1)])
  const context = withFrames(contextFor(), [top, { ...child, frame: { ...child.frame, frame: 1 } }])
  assert.throws(() => serializeFrame(top.frame, top.ops, context), { code: 'INVALID_INPUT' })
})

test('each child document has its own scaffold, policy and prefetch tags', () => {
  const child = frameInput(1, [])
  const result = serializeWithFrames([iframeOf(1)], [child])
  const srcdoc = iframeElement(result.tree.root).attributes.find(([name]) => name === 'srcdoc')?.[1]
  assert.equal(srcdoc, EMPTY_DOCUMENT)
})

test('a child frame reports its own dropped style element, state records and quirks mode', () => {
  const child: FrameInput = {
    ...frameInput(1, [h('style', {}, 'p{}')]),
    ignored: [{ kind: 'state', frame: 1, node: 4, state: { type: 'open', open: true } }],
  }
  child.frame = { ...child.frame, compatMode: 'quirks' }
  const result = serializeWithFrames([iframeOf(1)], [child])
  assert.deepEqual(lossCodes(result), ['quirks-mode-changed', 'state-dropped', 'style-dropped'])
})

test('a prefix chosen over the strings of every frame avoids one that a child frame holds', () => {
  const draws = ['a'.repeat(32), 'b'.repeat(32)]
  const prefix = chooseTokenPrefix(
    ['page text', `inside pm${'a'.repeat(32)} frame`],
    () => draws.shift() ?? '',
  )
  assert.equal(prefix, `pm${'b'.repeat(32)}`)
})

function nestedDivs(levels: number, innermost: Parameters<typeof h>[2]) {
  let inner = innermost
  for (let level = 0; level < levels; level += 1) inner = h('div', {}, inner)
  return inner
}

test('eight nested empty frames at the default depth are written', () => {
  const inputs = Array.from({ length: 8 }, (_, id) =>
    frameInput(id + 1, id < 7 ? [iframeOf(id + 2)] : []),
  )
  const result = serializeWithFrames([iframeOf(1)], inputs)
  assert.deepEqual(result.losses, [])
})

test('elements nested across frames share one limit, so the call stack stays bounded', () => {
  const inputs = Array.from({ length: 9 }, (_, id) =>
    frameInput(id + 1, [nestedDivs(500, id < 8 ? iframeOf(id + 2) : 'x')]),
  )
  const result = serializeWithFrames([iframeOf(1)], inputs)
  assert.ok(result.losses.some((loss) => loss.detail.startsWith('nesting across frames over 512')))
  const single = frameInput(1, [nestedDivs(200, iframeOf(2))])
  const inner = frameInput(2, [nestedDivs(100, 'x')])
  const fits = serializeWithFrames([nestedDivs(200, iframeOf(1))], [single, inner])
  assert.deepEqual(fits.losses, [])
})

test('the top document alone may nest to the limit, and no further', () => {
  const top = frameInput(0, [nestedDivs(520, 'x')])
  assert.throws(() => serializeFrame(top.frame, top.ops, withFrames(contextFor(), [top])), {
    code: 'INVALID_INPUT',
  })
})

test('a shadow root at the depth limit is refused, even with no element inside', () => {
  const page = frameInput(0, [nestedDivs(509, withShadow(h('div'), ['t']))])
  assert.throws(() => serializeFrame(page.frame, page.ops, withFrames(contextFor(), [page])), {
    code: 'INVALID_INPUT',
  })
})

test('unwritten and sheet records of all frames count against one budget', () => {
  const sheet = { kind: 'stylesheet' as const, frame: 1, scope: 0, segments: [] }
  const stylesheets = Array.from({ length: RECORD_LIMITS.nodes / 2 }, () => sheet)
  const children = [1, 2, 3].map((id) => ({ ...frameInput(id, []), stylesheets }))
  const top = frameInput(0, [iframeOf(1), iframeOf(2), iframeOf(3)])
  const context = withFrames(contextFor(), [top, ...children])
  assert.throws(() => serializeFrame(top.frame, top.ops, context), { code: 'INVALID_INPUT' })
})

test('a throwing getter in a child operation is INVALID_INPUT, and a missing frame map is refused', () => {
  const trap = {
    get op(): never {
      throw new Error('boom')
    },
    id: 1,
  }
  const bad = { frame: { ...frameRecord(), frame: 1 }, ops: [trap] } as unknown as FrameInput
  const top = frameInput(0, [iframeOf(1)])
  assert.throws(() => serializeFrame(top.frame, top.ops, withFrames(contextFor(), [top, bad])), {
    code: 'INVALID_INPUT',
  })
  const noFrames = { ...contextFor(), frames: undefined } as unknown as SerializeContext
  assert.throws(() => serializeFrame(top.frame, top.ops, noFrames), { code: 'INVALID_INPUT' })
})

test('the length limit counts every nested copy of a document', () => {
  const body = [h('p', {}, 'x'.repeat(3000))]
  const inputs = [frameInput(1, [iframeOf(2)]), frameInput(2, [iframeOf(3)]), frameInput(3, body)]
  const top = frameInput(0, [iframeOf(1)])
  const fits = withFrames({ ...contextFor(), maxSkeletonLength: 20_000 }, [top, ...inputs])
  assert.doesNotThrow(() => serializeFrame(top.frame, top.ops, fits))
  const tight = withFrames({ ...contextFor(), maxSkeletonLength: 9_000 }, [top, ...inputs])
  assert.throws(() => serializeFrame(top.frame, top.ops, tight), { code: 'INVALID_INPUT' })
})

test('the operations of all frames together stay within the node limit', () => {
  const many = Array.from({ length: RECORD_LIMITS.nodes / 2 }, () => h('b'))
  const inputs = [frameInput(1, many), frameInput(2, many)]
  const top = frameInput(0, [iframeOf(1), iframeOf(2), h('i')])
  const context = withFrames(contextFor(), [top, ...inputs])
  assert.throws(() => serializeFrame(top.frame, top.ops, context), { code: 'INVALID_INPUT' })
})

test('a child frame whose properties are getters is read once', () => {
  let reads = 0
  const child = frameInput(1, [h('p', {}, 'x')])
  const trap = {
    get frame() {
      reads += 1
      return reads > 1 ? undefined : child.frame
    },
    get ops() {
      reads += 1
      return child.ops
    },
  } as unknown as FrameInput
  const top = frameInput(0, [iframeOf(1)])
  const context = withFrames(contextFor(), [top])
  const frames = new Map(context.frames).set(1, trap)
  assert.doesNotThrow(() => serializeFrame(top.frame, top.ops, { ...context, frames }))
  const throwing = {
    get frame(): never {
      throw new Error('boom')
    },
    ops: [],
  } as unknown as FrameInput
  assert.throws(
    () =>
      serializeFrame(top.frame, top.ops, { ...context, frames: new Map(frames).set(1, throwing) }),
    { code: 'INVALID_INPUT' },
  )
})

test('ignored and stylesheet records that are not a bounded list are refused', () => {
  const top = frameInput(0, [iframeOf(1)])
  const context = withFrames(contextFor(), [top])
  for (const list of ['x', new Array(2 ** 32 - 1), new Array(RECORD_LIMITS.nodes + 1)]) {
    for (const field of ['ignored', 'stylesheets']) {
      const child = { ...frameInput(1, []), [field]: list } as unknown as FrameInput
      const frames = new Map(context.frames).set(1, child)
      assert.throws(() => serializeFrame(top.frame, top.ops, { ...context, frames }), {
        code: 'INVALID_INPUT',
      })
    }
    assert.throws(() => serializeFrame(top.frame, top.ops, context, list as never), {
      code: 'INVALID_INPUT',
    })
    assert.throws(() => serializeFrame(top.frame, top.ops, context, [], list as never), {
      code: 'INVALID_INPUT',
    })
  }
})

test('maxSkeletonLength must be an integer from 1 to the default', () => {
  const top = frameInput(0, [])
  for (const maxSkeletonLength of [Number.NaN, 0, 1.5, 2 ** 30]) {
    const context = { ...withFrames(contextFor(), [top]), maxSkeletonLength }
    assert.throws(() => serializeFrame(top.frame, top.ops, context), { code: 'INVALID_INPUT' })
  }
})

test('a shadow root on an iframe is dropped with a loss', () => {
  const host = withShadow(iframeOf(undefined), [h('p', {}, 'hidden')])
  const result = serializeWithFrames([host], [])
  assert.equal(result.html.includes('hidden'), false)
  assert.ok(result.losses.some((loss) => loss.code === 'element-dropped'))
})

test('a malformed child frame fails the capture, as a malformed top frame does', () => {
  const bad: FrameInput = {
    frame: { ...frameRecord(), frame: 1 },
    ops: [{ op: 'text', id: 1, parent: 9, text: 'x' }],
  }
  const top = frameInput(0, [iframeOf(1)])
  assert.throws(() => serializeFrame(top.frame, top.ops, withFrames(contextFor(), [top, bad])), {
    code: 'INVALID_INPUT',
  })
})

test('the src of a captured frame is no loss, and its address is not in the file', () => {
  const child = frameInput(1, [h('p', {}, 'inner')])
  const result = serializeWithFrames([iframeOf(1, { src: 'https://example.test/inner' })], [child])
  assert.deepEqual(result.losses, [])
  assert.equal(result.html.includes('example.test'), false)
  assert.equal(result.html.includes('inner'), true)
})

test('the src of a frame that is not captured is a loss, and a frame with no src has none', () => {
  const withSrc = serializeWithFrames([iframeOf(1, { src: 'https://example.test/x' })], [])
  assert.deepEqual(lossCodes(withSrc), ['reference-dropped', 'frame-unreadable'])
  const withoutSrc = serializeWithFrames([iframeOf(1)], [])
  assert.deepEqual(lossCodes(withoutSrc), ['frame-unreadable'])
})

test('a captured empty document is captured, so its src is no loss', () => {
  const result = serializeWithFrames(
    [iframeOf(1, { src: 'https://example.test/' })],
    [frameInput(1, [])],
  )
  assert.deepEqual(result.losses, [])
})

test('a namespaced src on a captured frame is still dropped as an attribute', () => {
  const frame = iframeOf(1)
  frame.attributes = [{ name: 'src', namespace: 'urn:other', value: 'x' }]
  const result = serializeWithFrames([frame], [frameInput(1, [])])
  assert.deepEqual(lossCodes(result), ['attribute-dropped'])
})

for (const name of ADDRESS_ATTRIBUTES) {
  if (name === 'src') continue
  test(`on a captured frame, the address attribute ${name} keeps its loss`, () => {
    const attributes = { [name]: 'https://example.test/a' }
    const captured = serializeWithFrames([iframeOf(1, attributes)], [frameInput(1, [])])
    const notCaptured = serializeWithFrames([iframeOf(1, attributes)], [])
    const expected = lossCodes(notCaptured).filter((code) => code !== 'frame-unreadable')
    assert.deepEqual(lossCodes(captured), expected)
  })
}

test('a captured frame whose own iframe has no records loses its address only once', () => {
  const parent = frameInput(1, [iframeOf(2, { src: 'https://example.test/inner' })])
  const result = serializeWithFrames([iframeOf(1, { src: 'https://example.test/outer' })], [parent])
  assert.deepEqual(result.losses, [
    { code: 'reference-dropped', detail: 'src (1)' },
    { code: 'frame-unreadable', detail: 'no records for the frame (1)' },
  ])
})
