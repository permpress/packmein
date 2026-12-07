import assert from 'node:assert/strict'
import { test } from 'node:test'
import { trackClosedRoots } from '../src/closed-roots.ts'
import type { SavedGetters } from '../src/getters.ts'

const nativeApply = Reflect.apply

/** A stand-in for a page's globals: an `Element` whose `attachShadow` makes a root of the given mode. */
function fakePage() {
  class FakeElement {
    open: object | null = null
    attached = false
    attachShadow(init: { mode: string }): object {
      if (this.attached || init === undefined) throw new TypeError('cannot attach')
      this.attached = true
      const root = { host: this, mode: init.mode }
      if (init.mode === 'open') this.open = root
      return root
    }
  }
  const saved = {
    call: (fn: never, self: object, args: unknown[] = []) => nativeApply(fn, self, args),
    plain: () => Object.create(null),
    ownValue: (object: object, name: string) =>
      Object.getOwnPropertyDescriptor(object, name)?.value,
    shadowRoot: function (this: FakeElement) {
      return this.open
    },
  } as unknown as SavedGetters
  const scope = {
    Object,
    Reflect,
    Proxy,
    WeakMap,
    Element: FakeElement,
  } as unknown as typeof globalThis
  return { FakeElement, saved, scope }
}

const attach = (element: object, init?: unknown) =>
  nativeApply(Reflect.get(Object.getPrototypeOf(element), 'attachShadow'), element, [init])

test('a closed root is found by its host, and an open root is left to the page', () => {
  const { FakeElement, saved, scope } = fakePage()
  const tracked = trackClosedRoots(saved, scope)
  assert.ok(tracked)
  const closedHost = new FakeElement()
  const openHost = new FakeElement()
  const closedRoot = attach(closedHost, { mode: 'closed' })
  attach(openHost, { mode: 'open' })
  assert.equal(tracked.lookup(closedHost as never), closedRoot)
  assert.equal(tracked.lookup(openHost as never), null)
  assert.equal(tracked.lookup(new FakeElement() as never), null)
})

test('the wrapper hands back what the original returns and throws what it throws', () => {
  const { FakeElement, saved, scope } = fakePage()
  const tracked = trackClosedRoots(saved, scope)
  const host = new FakeElement()
  assert.equal((attach(host, { mode: 'closed' }) as { mode: string }).mode, 'closed')
  assert.throws(() => attach(host, { mode: 'closed' }), TypeError)
  assert.throws(() => attach(new FakeElement()), TypeError)
  assert.equal(tracked?.isIntact(), true)
})

test('the wrapper keeps the name, the length and the native look of the function', () => {
  const { FakeElement, saved, scope } = fakePage()
  const before = FakeElement.prototype.attachShadow
  trackClosedRoots(saved, scope)
  const wrapped = FakeElement.prototype.attachShadow
  assert.notEqual(wrapped, before)
  assert.equal(wrapped.name, 'attachShadow')
  assert.equal(wrapped.length, before.length)
  assert.match(Function.prototype.toString.call(wrapped), /\[native code\]/)
})

test('a lookup or a handler that a page put on Object.prototype never runs', () => {
  const { FakeElement, saved, scope } = fakePage()
  const tracked = trackClosedRoots(saved, scope)
  const seen: string[] = []
  const planted = ['get', 'getOwnPropertyDescriptor', 'has', 'set', 'ownKeys']
  try {
    for (const name of planted) {
      const descriptor = Object.assign(Object.create(null), {
        configurable: true,
        value: () => seen.push(name),
      })
      Object.defineProperty(Object.prototype, name, descriptor)
    }
    const wrapped = FakeElement.prototype.attachShadow
    void wrapped.name
    void wrapped.length
    void Object.getOwnPropertyDescriptor(wrapped, 'name')
    void Function.prototype.toString.call(wrapped)
    const host = new FakeElement()
    attach(host, { mode: 'closed' })
    assert.ok(tracked?.lookup(host as never))
  } finally {
    for (const name of planted) delete (Object.prototype as Record<string, unknown>)[name]
  }
  assert.deepEqual(seen, [])
})

test('WeakMap and Reflect changes made after the install change no lookup', () => {
  const { FakeElement, saved, scope } = fakePage()
  const tracked = trackClosedRoots(saved, scope)
  const host = new FakeElement()
  const root = attach(host, { mode: 'closed' })
  const { get, set } = WeakMap.prototype
  WeakMap.prototype.get = () => undefined
  WeakMap.prototype.set = () => {
    throw new Error('page set')
  }
  Reflect.apply = () => {
    throw new Error('page apply')
  }
  try {
    assert.equal(tracked?.lookup(host as never), root)
    const second = new FakeElement()
    const secondRoot = attach(second, { mode: 'closed' })
    assert.equal(tracked?.lookup(second as never), secondRoot)
  } finally {
    WeakMap.prototype.get = get
    WeakMap.prototype.set = set
    Reflect.apply = nativeApply
  }
})

test('the lookup answers null for any value, and says when the page replaced the wrapper', () => {
  const { FakeElement, saved, scope } = fakePage()
  const tracked = trackClosedRoots(saved, scope)
  for (const value of [undefined, null, 1, 'x', {}, Symbol('s'), () => 1]) {
    assert.equal(tracked?.lookup(value as never), null)
  }
  assert.equal(tracked?.isIntact(), true)
  FakeElement.prototype.attachShadow = () => ({})
  assert.equal(tracked?.isIntact(), false)
})

test('the result is frozen, and a page without the function gets no tracker', () => {
  const { saved, scope } = fakePage()
  const tracked = trackClosedRoots(saved, scope)
  assert.ok(tracked && Object.isFrozen(tracked) && Object.isFrozen(tracked.lookup))
  const bare = { ...scope, Element: { prototype: {} } } as unknown as typeof globalThis
  assert.equal(trackClosedRoots(saved, bare), undefined)
})
