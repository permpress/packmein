// The DOM functions the walker reads a page with, saved once, so that code which runs later cannot
// replace them. Nothing here runs on import: `Node` and the rest do not exist in Node or Bun.
//
// The call and storage rules keep a hostile page from changing a read. A saved function is called only through the
// saved `Reflect.apply`, never `.call`, and the walker keeps its state in null-prototype objects,
// because a setter on `Object.prototype` or `Array.prototype` swallows `list.push(x)` and
// `list[0] = x`. No code in the read path uses `for...of`, spread, `Map` or `JSON`, and the only recursion is one call per frame level, which
// `limits.frameDepth` bounds.

/** A saved native function: the walker never calls it directly, only through `SavedGetters.call`. */
type SavedFunction<Result = unknown> = (this: never, ...args: never[]) => Result

/** The functions that frame tools need; each is missing when the page took it away or replaced it. */
interface FrameTools {
  readonly createElement: SavedFunction<Element> | undefined
  readonly appendChild: SavedFunction | undefined
  readonly remove: SavedFunction | undefined
  readonly contentWindow: SavedFunction<unknown> | undefined
}

/** What the walker reads an image's address and load state with. A missing one makes images fail, not the capture. */
interface ImageTools {
  /** The address that an `img` shows: its `src` after the browser chose among the candidates. Empty until one loads. */
  readonly imageCurrentSrc: SavedFunction<string> | undefined
  /** True once the image has loaded or failed; read with `imageNaturalWidth` to tell which. */
  readonly imageComplete: SavedFunction<boolean> | undefined
  readonly imageNaturalWidth: SavedFunction<number> | undefined
  /** The resolved `src` of an `img`. */
  readonly imageSrc: SavedFunction<string> | undefined
  /** The resolved `src` of an `input`. */
  readonly inputSrc: SavedFunction<string> | undefined
}

/**
 * What the page fetcher reads an answer with. Each is missing when the page took it away, and the
 * resources then fail. Unlike the walk's own getters they are not required, so a script that
 * lacks them still walks.
 */
interface FetchTools {
  /** `scope.fetch`; call it with `global` as `this`. */
  readonly fetch: SavedFunction<Promise<unknown>> | undefined
  readonly responseOk: SavedFunction<boolean> | undefined
  readonly responseHeaders: SavedFunction<unknown> | undefined
  readonly responseBody: SavedFunction<unknown> | undefined
  readonly headersGet: SavedFunction<string | null> | undefined
  readonly getReader: SavedFunction<unknown> | undefined
  readonly readerRead: SavedFunction<Promise<unknown>> | undefined
  readonly readerCancel: SavedFunction<Promise<unknown>> | undefined
}

/**
 * What the walker reads stylesheets with. A page that lost one gets no stylesheets and a loss, not
 * a refused capture. `layerName` and `supportsText` are newer than the rest of the import rule.
 */
interface StyleTools {
  /** The sheet of a `style` or `link` element, or `null` while it has none. */
  readonly htmlStyleSheet: SavedFunction<CSSStyleSheet | null> | undefined
  readonly linkSheet: SavedFunction<CSSStyleSheet | null> | undefined
  readonly svgStyleSheet: SavedFunction<CSSStyleSheet | null> | undefined
  /** Throws `SecurityError` for a sheet that the page may not read. */
  readonly sheetRules: SavedFunction<CSSRuleList> | undefined
  readonly sheetHref: SavedFunction<string | null> | undefined
  readonly sheetMedia: SavedFunction<MediaList> | undefined
  readonly sheetDisabled: SavedFunction<boolean> | undefined
  readonly mediaText: SavedFunction<string> | undefined
  readonly ruleListLength: SavedFunction<number> | undefined
  readonly ruleListItem: SavedFunction<CSSRule | null> | undefined
  readonly ruleType: SavedFunction<number> | undefined
  readonly ruleCssText: SavedFunction<string> | undefined
  readonly importSheet: SavedFunction<CSSStyleSheet | null> | undefined
  readonly importMedia: SavedFunction<MediaList> | undefined
  readonly importLayerName: SavedFunction<string | null> | undefined
  readonly importSupportsText: SavedFunction<string | null> | undefined
  readonly documentAdopted: SavedFunction<readonly CSSStyleSheet[]> | undefined
  readonly rootAdopted: SavedFunction<readonly CSSStyleSheet[]> | undefined
  /** The address that a relative `url()` in a `style` element resolves against. */
  readonly baseURI: SavedFunction<string> | undefined
}

/** What the page route reads the loaded resources with; a page that lacks one has every font fetched. */
interface TimingTools {
  /** `performance.getEntriesByType`; call it with the page's `performance`. */
  readonly timingEntries: SavedFunction<readonly unknown[]> | undefined
  readonly entryName: SavedFunction<string> | undefined
  /** What started the load; a font that CSS asked for says `css`. */
  readonly entryInitiator: SavedFunction<string> | undefined
  /** The window that a document belongs to, which tells a page's own document from another's. */
  readonly defaultView: SavedFunction<unknown> | undefined
  /** The document's font set, and its `status`: `loading` while a font is still being fetched. */
  readonly documentFonts: SavedFunction<object> | undefined
  readonly fontSetStatus: SavedFunction<string> | undefined
}

export interface SavedGetters extends FrameTools, FetchTools, ImageTools, StyleTools, TimingTools {
  /** The global object that these functions were saved from. */
  readonly global: object
  /** `Reflect.apply(fn, self, args)`, with the saved `Reflect.apply`. Without `args`, none are passed. */
  readonly call: <Result>(
    fn: SavedFunction<Result>,
    self: object,
    args?: readonly unknown[],
  ) => Result
  /** A new object with no prototype. */
  readonly plain: () => Record<number, unknown>
  /** The own data property `name` of `object`, or `undefined`: an inherited one or an accessor is never read. */
  readonly ownValue: (object: object, name: string) => unknown
  /** Adds `value` at the end of `list` as an own property, which no setter on a prototype can catch. */
  readonly append: (list: unknown[], value: unknown) => void
  /** `Object.freeze`, as saved before the page ran. */
  readonly freeze: <Value extends object>(value: Value) => Readonly<Value>

  readonly documentElement: SavedFunction<Element | null>
  readonly contentType: SavedFunction<string>
  readonly url: SavedFunction<string>
  readonly compatMode: SavedFunction<string>
  /** `loading` while the parser has not finished the document. */
  readonly readyState: SavedFunction<string>
  readonly nodeType: SavedFunction<number>
  readonly firstChild: SavedFunction<Node | null>
  readonly nextSibling: SavedFunction<Node | null>
  readonly localName: SavedFunction<string>
  readonly namespaceURI: SavedFunction<string | null>
  readonly attributes: SavedFunction<NamedNodeMap>
  readonly shadowRoot: SavedFunction<ShadowRoot | null>
  /** The host of a shadow root, which tells a real root from any other object. */
  readonly shadowHost: SavedFunction<Element>
  readonly attributesLength: SavedFunction<number>
  readonly attributesItem: SavedFunction<Attr | null>
  readonly attrName: SavedFunction<string>
  readonly attrValue: SavedFunction<string>
  readonly attrNamespaceURI: SavedFunction<string | null>
  readonly data: SavedFunction<string>
  readonly anchorHref: SavedFunction<string>
  readonly areaHref: SavedFunction<string>
  /** The document of an `iframe` that the page can read, or `null` when it cannot. */
  readonly contentDocument: SavedFunction<Document | null>
  /** The resolved `src` of an `iframe`, or an empty string when it has none. */
  readonly iframeSrc: SavedFunction<string>
  /** The `srcdoc` of an `iframe`: empty when the attribute is missing or empty. */
  readonly iframeSrcdoc: SavedFunction<string>
}

export interface ReadGetters {
  saved: SavedGetters
  /** Functions that are not native or named wrongly, such as `nonnative:firstChild`. */
  suspects: string[]
  /** Functions that the page took away; the walker cannot read without them. */
  missing: string[]
}

type Kind = 'getter' | 'method'
/** Where a saved function comes from: the key it is kept under, its owner, its name and its kind. */
type Source = readonly [key: string, owner: string, name: string, kind: Kind]

const WALK_SOURCES: readonly Source[] = [
  ['documentElement', 'Document', 'documentElement', 'getter'],
  ['contentType', 'Document', 'contentType', 'getter'],
  ['url', 'Document', 'URL', 'getter'],
  ['compatMode', 'Document', 'compatMode', 'getter'],
  ['readyState', 'Document', 'readyState', 'getter'],
  ['nodeType', 'Node', 'nodeType', 'getter'],
  ['firstChild', 'Node', 'firstChild', 'getter'],
  ['nextSibling', 'Node', 'nextSibling', 'getter'],
  ['localName', 'Element', 'localName', 'getter'],
  ['namespaceURI', 'Element', 'namespaceURI', 'getter'],
  ['attributes', 'Element', 'attributes', 'getter'],
  ['shadowRoot', 'Element', 'shadowRoot', 'getter'],
  ['shadowHost', 'ShadowRoot', 'host', 'getter'],
  ['attributesLength', 'NamedNodeMap', 'length', 'getter'],
  ['attributesItem', 'NamedNodeMap', 'item', 'method'],
  ['attrName', 'Attr', 'name', 'getter'],
  ['attrValue', 'Attr', 'value', 'getter'],
  ['attrNamespaceURI', 'Attr', 'namespaceURI', 'getter'],
  ['data', 'CharacterData', 'data', 'getter'],
  ['anchorHref', 'HTMLAnchorElement', 'href', 'getter'],
  ['areaHref', 'HTMLAreaElement', 'href', 'getter'],
  ['contentDocument', 'HTMLIFrameElement', 'contentDocument', 'getter'],
  ['iframeSrc', 'HTMLIFrameElement', 'src', 'getter'],
  ['iframeSrcdoc', 'HTMLIFrameElement', 'srcdoc', 'getter'],
]

/** Needed for an image's address only: a page that lost one gets failed images, not a refused capture. */
const IMAGE_SOURCES: readonly Source[] = [
  ['imageCurrentSrc', 'HTMLImageElement', 'currentSrc', 'getter'],
  ['imageComplete', 'HTMLImageElement', 'complete', 'getter'],
  ['imageNaturalWidth', 'HTMLImageElement', 'naturalWidth', 'getter'],
  ['imageSrc', 'HTMLImageElement', 'src', 'getter'],
  ['inputSrc', 'HTMLInputElement', 'src', 'getter'],
]

/** Needed to read stylesheets only: a page that lacks one loses its styles with a loss. */
const STYLE_SOURCES: readonly Source[] = [
  ['htmlStyleSheet', 'HTMLStyleElement', 'sheet', 'getter'],
  ['linkSheet', 'HTMLLinkElement', 'sheet', 'getter'],
  ['svgStyleSheet', 'SVGStyleElement', 'sheet', 'getter'],
  ['sheetRules', 'CSSStyleSheet', 'cssRules', 'getter'],
  ['sheetHref', 'StyleSheet', 'href', 'getter'],
  ['sheetMedia', 'StyleSheet', 'media', 'getter'],
  ['sheetDisabled', 'StyleSheet', 'disabled', 'getter'],
  ['mediaText', 'MediaList', 'mediaText', 'getter'],
  ['ruleListLength', 'CSSRuleList', 'length', 'getter'],
  ['ruleListItem', 'CSSRuleList', 'item', 'method'],
  ['ruleType', 'CSSRule', 'type', 'getter'],
  ['ruleCssText', 'CSSRule', 'cssText', 'getter'],
  ['importSheet', 'CSSImportRule', 'styleSheet', 'getter'],
  ['importMedia', 'CSSImportRule', 'media', 'getter'],
  ['importLayerName', 'CSSImportRule', 'layerName', 'getter'],
  ['importSupportsText', 'CSSImportRule', 'supportsText', 'getter'],
  ['documentAdopted', 'Document', 'adoptedStyleSheets', 'getter'],
  ['rootAdopted', 'ShadowRoot', 'adoptedStyleSheets', 'getter'],
  ['baseURI', 'Node', 'baseURI', 'getter'],
]

/** Needed to tell which fonts the page loaded: a page that lacks one has every font fetched. */
const TIMING_SOURCES: readonly Source[] = [
  ['timingEntries', 'Performance', 'getEntriesByType', 'method'],
  ['entryName', 'PerformanceEntry', 'name', 'getter'],
  ['entryInitiator', 'PerformanceResourceTiming', 'initiatorType', 'getter'],
  ['defaultView', 'Document', 'defaultView', 'getter'],
  ['documentFonts', 'Document', 'fonts', 'getter'],
  ['fontSetStatus', 'FontFaceSet', 'status', 'getter'],
]

/** The owner of a function that sits on the global object itself, not on a prototype. */
const GLOBAL_OWNER = '(global)'

const FETCH_SOURCES: readonly Source[] = [
  ['fetch', GLOBAL_OWNER, 'fetch', 'method'],
  ['responseOk', 'Response', 'ok', 'getter'],
  ['responseHeaders', 'Response', 'headers', 'getter'],
  ['responseBody', 'Response', 'body', 'getter'],
  ['headersGet', 'Headers', 'get', 'method'],
  ['getReader', 'ReadableStream', 'getReader', 'method'],
  ['readerRead', 'ReadableStreamDefaultReader', 'read', 'method'],
  ['readerCancel', 'ReadableStreamDefaultReader', 'cancel', 'method'],
]

/** None of these sets is needed to walk: a page that lacks a function gets failed images, none fetched, no stylesheets, or every font fetched. */
const OPTIONAL_SOURCES: readonly Source[] = [
  ...IMAGE_SOURCES,
  ...FETCH_SOURCES,
  ...STYLE_SOURCES,
  ...TIMING_SOURCES,
]

const FRAME_SOURCES: readonly Source[] = [
  ['createElement', 'Document', 'createElement', 'method'],
  ['appendChild', 'Node', 'appendChild', 'method'],
  ['remove', 'Element', 'remove', 'method'],
  ['contentWindow', 'HTMLIFrameElement', 'contentWindow', 'getter'],
]

/** The built-ins that the walker itself relies on, with the name each must carry. */
const HELPER_NAMES = [
  'Reflect.apply',
  'Object.create',
  'Object.defineProperty',
  'Object.getOwnPropertyDescriptor',
  'Object.prototype.hasOwnProperty',
  'Function.prototype.toString',
  'String.prototype.indexOf',
] as const

const NO_ARGUMENTS: readonly unknown[] = []
const NATIVE_MARK = ['[native code]']

/** What is wrong with a saved function, if anything: it is missing, not native, or named otherwise. */
function problemWith(
  fn: unknown,
  expectedName: string,
  looksNative: (fn: unknown) => boolean,
): 'missing' | 'nonnative' | 'name' | undefined {
  if (typeof fn !== 'function') return 'missing'
  if (!looksNative(fn)) return 'nonnative'
  return (fn as { name: unknown }).name !== expectedName ? 'name' : undefined
}

/**
 * Reads the functions from `scope`'s prototypes, which are the page's own in an early or late read
 * and a fresh frame's in the frame comparison. It calls nothing on a prototype but the saved
 * built-ins, and it reads a descriptor's `get` or `value` only when the descriptor owns it, so a
 * `get` on `Object.prototype` cannot stand in for a data property.
 *
 * Saved before page code runs, the functions are the browser's own. Saved later, they are whatever
 * the page left, so `suspects` lists those that do not look native: its text must hold
 * `[native code]` and its name must be `get ` plus the property, or the method's name. A page can
 * defeat both tests, so an empty list is no guarantee.
 */
export function readGetters(scope: typeof globalThis): ReadGetters {
  // `Object` is read once: on a page's global it is a configurable property, and a getter there
  // would run in the middle of every later call.
  const ObjectConstructor = scope.Object
  const apply = scope.Reflect.apply
  const create = ObjectConstructor.create
  const defineProperty = ObjectConstructor.defineProperty
  const freezeObject = ObjectConstructor.freeze
  const getOwnDescriptor = ObjectConstructor.getOwnPropertyDescriptor
  const hasOwn = ObjectConstructor.prototype.hasOwnProperty
  const functionToString = scope.Function.prototype.toString
  const indexOf = scope.String.prototype.indexOf

  const call = <Result>(
    fn: SavedFunction<Result>,
    self: object,
    args: readonly unknown[] = NO_ARGUMENTS,
  ): Result => apply(fn, self as never, args as never)
  const plain = (): Record<number, unknown> => apply(create, ObjectConstructor, [null])

  const descriptor = plain() as unknown as PropertyDescriptor
  descriptor.writable = true
  descriptor.enumerable = true
  descriptor.configurable = true
  const append = (list: unknown[], value: unknown): void => {
    descriptor.value = value
    apply(defineProperty, ObjectConstructor, [list, list.length, descriptor])
  }

  const freeze = <Value extends object>(value: Value): Readonly<Value> =>
    apply(freezeObject, ObjectConstructor, [value]) as Readonly<Value>

  const ownValue = (object: object, name: string): unknown => {
    const found = apply(getOwnDescriptor, ObjectConstructor, [object, name])
    return found !== undefined && apply(hasOwn, found, ['value']) ? found.value : undefined
  }

  const looksNative = (fn: unknown): boolean => {
    if (typeof fn !== 'function') return false
    const text: unknown = apply(functionToString, fn, NO_ARGUMENTS)
    return typeof text === 'string' && apply(indexOf, text, NATIVE_MARK) >= 0
  }

  /** The function an own descriptor holds, and the name it must have. */
  const take = (prototype: object, name: string, kind: Kind) => {
    const found = apply(getOwnDescriptor, ObjectConstructor, [prototype, name])
    const field = kind === 'getter' ? 'get' : 'value'
    const owned = found !== undefined && apply(hasOwn, found, [field])
    const fn: unknown = owned ? found[field] : undefined
    return { fn, expectedName: kind === 'getter' ? `get ${name}` : name }
  }

  const saved = plain() as Record<string, unknown>
  saved.global = scope
  saved.call = call
  saved.plain = plain
  saved.append = append
  saved.freeze = freeze
  saved.ownValue = ownValue
  const suspects: string[] = []
  const missing: string[] = []
  const suspect = (reason: string, name: string) => append(suspects, `${reason}:${name}`)

  /** The object that owns the function: a prototype, or the global object for `GLOBAL_OWNER`. */
  const holderOf = (source: Source): object | undefined => {
    if (source[1] === GLOBAL_OWNER) return scope
    const owner = (scope as unknown as Record<string, { prototype: object } | undefined>)[source[1]]
    return owner?.prototype
  }

  const readSources = (
    sources: readonly Source[],
    onProblem: (source: Source, why: string) => void,
    keepsSuspect: boolean,
  ) => {
    for (let at = 0; at < sources.length; at++) {
      const source = sources[at] as Source
      const holder = holderOf(source)
      const { fn, expectedName } =
        holder === undefined
          ? { fn: undefined, expectedName: '' }
          : take(holder, source[2], source[3])
      const why = problemWith(fn, expectedName, looksNative)
      if (why !== undefined) onProblem(source, why)
      // A late read keeps what the page left, flagged; a tool that would run page code is not kept.
      if (typeof fn === 'function' && (why === undefined || keepsSuspect)) saved[source[0]] = fn
    }
  }
  readSources(
    WALK_SOURCES,
    (source, why) => {
      if (why === 'missing') append(missing, source[2])
      else suspect(why, source[2])
    },
    true,
  )
  // A frame tool the page took away only makes the frame comparison unavailable. One it replaced
  // is a suspect: replacing it switches off the check that finds faked native getters.
  readSources(
    FRAME_SOURCES,
    (source, why) => {
      if (why !== 'missing') suspect(why, source[2])
    },
    false,
  )

  // A page may lack these (a script-less embed) or wrap `fetch` (a harmless library does). A wrapper
  // is kept and flagged, as for the walk's getters: the bytes it returns are judged by the packer.
  readSources(
    OPTIONAL_SOURCES,
    (source, why) => {
      if (why !== 'missing') suspect(why, source[2])
    },
    true,
  )

  const helpers = [
    apply,
    create,
    defineProperty,
    getOwnDescriptor,
    hasOwn,
    functionToString,
    indexOf,
  ]
  for (let at = 0; at < helpers.length; at++) {
    if (!looksNative(helpers[at])) suspect('nonnative', HELPER_NAMES[at] as string)
  }

  return { saved: saved as unknown as SavedGetters, suspects, missing }
}

let firstRead: ReadGetters | undefined

/**
 * `readGetters` for the page's own globals, once: a second call returns the first read, so a page
 * that replaces a getter between two captures cannot change what is read.
 */
export function saveGetters(): ReadGetters {
  firstRead ??= readGetters(globalThis)
  return firstRead
}
