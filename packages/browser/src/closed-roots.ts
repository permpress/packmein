// The closed shadow roots of a page cannot be read from page script, so the install script wraps
// `Element.prototype.attachShadow` once, at document start, and keeps each closed root by its host.
// Nothing here runs on import: `Element` does not exist in Node or Bun.
//
// The wrapper is a `Proxy` of the native function, so its `name` and `length` are the native ones,
// its `toString` shows `[native code]` (V8 prints a Proxy without the name), and the page's own call
// still reaches the original with its arguments unchanged. An error that the original throws carries
// the trap's stack frame, which a page could use to tell the wrapper from the native function. The
// handler has no prototype, because a `get` or `apply` that a page put on `Object.prototype` would
// otherwise run when the page reads the wrapper's properties.

import type { SavedGetters } from './getters.ts'
import type { ClosedShadowRootOf } from './hooks.ts'

export interface ClosedRoots {
  /** The closed shadow root that `attachShadow` made on `host`, or `null`. Any value may be asked about. */
  readonly lookup: ClosedShadowRootOf
  /** False once the page replaced the wrapper, after which a closed root may have been missed. */
  readonly isIntact: () => boolean
  /**
   * Whether `lookup` also knows the closed roots of frames inside the page. The tracker does not: a
   * frame has its own `attachShadow`, which the page's tracker never wrapped. A host's lookup answers
   * for any element it is asked about.
   */
  readonly coversFrames: boolean
}

/**
 * Wraps `attachShadow` in `scope` and returns the lookup, or `undefined` when `scope` has no data
 * property `Element.prototype.attachShadow` to wrap. Call it once, before page code runs, with the
 * `saved` getters of the same scope.
 */
export function trackClosedRoots(
  saved: SavedGetters,
  scope: typeof globalThis,
): ClosedRoots | undefined {
  const { call } = saved
  const ObjectConstructor = scope.Object
  const apply = scope.Reflect.apply
  const getDescriptor = ObjectConstructor.getOwnPropertyDescriptor
  const defineProperty = ObjectConstructor.defineProperty
  const freeze = ObjectConstructor.freeze
  const prototype = scope.Element.prototype
  const originalDescriptor: PropertyDescriptor | undefined = apply(
    getDescriptor,
    ObjectConstructor,
    [prototype, 'attachShadow'],
  )
  const original: unknown = originalDescriptor?.value
  if (originalDescriptor === undefined || typeof original !== 'function') return undefined

  const getRoot = scope.WeakMap.prototype.get
  const setRoot = scope.WeakMap.prototype.set
  const rootsByHost = new scope.WeakMap<object, ShadowRoot>()

  const handler = saved.plain() as unknown as ProxyHandler<(...args: unknown[]) => unknown>
  handler.apply = (_target, host, args) => {
    const root = call(original as never, host as object, args)
    // A root is closed when its own host does not hand it out. The page's `mode` is not asked.
    if (call(saved.shadowRoot, host as Element) === null) {
      apply(setRoot, rootsByHost, [host, root])
    }
    return root
  }
  freeze(handler)
  const wrapper = new scope.Proxy(original as (...args: unknown[]) => unknown, handler)
  // No prototype, so that nothing inherited can turn the descriptor into an accessor.
  const wrapperDescriptor = saved.plain() as unknown as PropertyDescriptor
  wrapperDescriptor.value = wrapper
  wrapperDescriptor.writable = originalDescriptor.writable === true
  wrapperDescriptor.enumerable = originalDescriptor.enumerable === true
  wrapperDescriptor.configurable = originalDescriptor.configurable === true
  apply(defineProperty, ObjectConstructor, [prototype, 'attachShadow', wrapperDescriptor])

  const lookup: ClosedShadowRootOf = (host) => apply(getRoot, rootsByHost, [host]) ?? null
  const isIntact = (): boolean => {
    // Own data property only: an accessor's `value` would be read from `Object.prototype`.
    return saved.ownValue(prototype, 'attachShadow') === wrapper
  }
  return freeze({ lookup: freeze(lookup), isIntact: freeze(isIntact), coversFrames: false })
}
