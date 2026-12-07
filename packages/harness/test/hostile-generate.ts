// Seeded generator of hostile pages, as the records a route would capture. E2 built random trees in
// an inert document; this builds `Piece` trees instead, so a failing seed can be shrunk and printed.
// An even seed draws from a mild vocabulary and an odd seed from a chaotic one.
import type { Attribute, AttributeValue, CaptureItem } from '@packmein/core'
import { el, type Piece, records, resourceItems } from './hostile-build.ts'

/** A function that returns a number in [0, 1) and gives the same series for the same seed. */
function mulberry32(seed: number): () => number {
  let state = seed | 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

const words = (list: string): string[] => list.split(' ')

/** E2's element names, dangerous ones included. */
const CHAOTIC_HTML = words(
  'div p a span table tbody tr td caption colgroup col form ul li dl dt dd h1 h2 button select option optgroup template style textarea title pre listing noscript script xmp iframe noembed noframes plaintext img image svg math body head html frameset frame meta base link object embed br hr input nobr b i font marquee ruby rt details summary dialog video source selectedcontent search menu x-y a:b mglyph',
)
const CHAOTIC_SVG = words(
  'svg g a style script foreignObject desc title use image set animate p img font circle textPath table br template iframe',
)
const CHAOTIC_MATH = words(
  'math mi mo mn ms mtext mglyph malignmark annotation-xml mrow style script semantics maction img p div table template',
)
const MILD_HTML = words(
  'div span section article b i em ul pre textarea style template img a video iframe iframe img img',
)

const CHAOTIC_ATTRIBUTES = words(
  'onload onerror onclick ONCLICK onMouseOver href src style srcdoc shadowrootmode action formaction encoding color id name http-equiv content poster background srcset title data-x is class xlink:href fill filter rel type ping a"b x<y /z = viewBox viewbox definitionurl attributeName values to',
)
const MILD_ATTRIBUTES = words('class id title lang href alt width dir')

const REMOTE = 'http://hostile.invalid'
const MARKER = "console.log('HOSTILE')"

/** Text with the breakouts and odd characters of E2 and E8, and the page's own address. */
function chaoticTexts(seed: number): string[] {
  const address = `${REMOTE}/f${seed}`
  return [
    'x',
    ' ',
    '\n',
    '\n\nq',
    '\r\n',
    '\r',
    '\0',
    '\f',
    '\v',
    '\x01\x7f',
    '\x80\x9f',
    '\ud800',
    '\udc00x\ud800',
    '\u{1f600}',
    '﻿',
    '‮',
    ' ',
    ' ',
    'é',
    '&amp;',
    '&lt',
    '&#x0D;',
    '&#0;',
    '"',
    "'",
    '`',
    '<',
    '>',
    '</style>',
    '</STYLE ',
    '</textarea>',
    '</title>',
    '</noscript>',
    '</template>',
    '</iframe>',
    '</xmp>',
    '</script>',
    '</svg>',
    '</math>',
    '</p>',
    '<!--',
    '-->',
    '--!>',
    '<![CDATA[',
    ']]>',
    `<img src=${address} onerror=${MARKER}>`,
    `<script>${MARKER}</script>`,
    '<svg><style>',
    '<math><mtext>',
    '<table>',
    '\\',
    'url(',
    `url("${address}")`,
    `@import "${address}";`,
    `javascript:${MARKER}`,
    'text/html',
    'open',
    'closed',
    'refresh',
    `0;url=${address}`,
    address,
    'data:image/gif;base64,R0lGODlhAQABAAAAACw=',
    '#frag',
    'attributes',
    'childNodes',
    'pmtoken00000000',
  ]
}

const MILD_TEXTS = ['a', 'Hello', 'two words', 'café', 'x < y', 'fish & chips', '"quoted"', 'a\fb']

/** The values an attribute may take, whatever its name: addresses of every scheme among them. */
function attributeValues(seed: number): string[] {
  const address = `${REMOTE}/f${seed}`
  return [
    '',
    'x',
    address,
    `javascript:${MARKER}`,
    ' JaVa\tscript:1',
    'data:text/html,<script>1</script>',
    'data:image/png;base64,iVBORw0KGgo=',
    '#frag',
    'mailto:a@example.test',
    '//hostile.invalid/x',
    'text/html',
    'open',
    'closed',
    `0;url=${address}`,
    `${MARKER}`,
    '"><script>1</script>',
    'a\fb',
    '\v',
    '\x85',
  ]
}

/** Resources that a page may point at: one honest image and two that carry hostile bytes. */
const RESOURCE_TYPES = {
  png: 'image/png',
  svg: 'image/svg+xml',
  html: 'text/html',
} as const
type ResourceName = keyof typeof RESOURCE_TYPES

const encode = (text: string) => new TextEncoder().encode(text)
const RESOURCE_BYTES: Record<ResourceName, Uint8Array> = {
  // A one-pixel PNG, so that the packer has an image it can keep.
  png: Uint8Array.from(
    atob(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    ),
    (character) => character.charCodeAt(0),
  ),
  svg: encode(
    `<svg xmlns="http://www.w3.org/2000/svg" onload="${MARKER}"><script>1</script></svg>`,
  ),
  html: encode(`<script>${MARKER}</script><img src="${REMOTE}/r">`),
}

/** Most elements in one generated page, frames included. */
export const MAX_ELEMENTS = 60
/** Most frames below the top document, and how deep they nest. */
export const MAX_FRAMES = 3
const MAX_DEPTH = 6

type Random = () => number

class PageDrawer {
  private readonly random: Random
  private readonly isMild: boolean
  private readonly texts: string[]
  private readonly values: string[]
  private elementsLeft = MAX_ELEMENTS
  private framesLeft = MAX_FRAMES

  private readonly nonce: string

  constructor(seed: number, nonce: string) {
    this.nonce = nonce
    this.random = mulberry32(seed)
    this.isMild = seed % 2 === 0
    this.texts = this.isMild ? MILD_TEXTS : chaoticTexts(seed)
    this.values = attributeValues(seed)
  }

  private below(limit: number): number {
    return Math.floor(this.random() * limit)
  }

  private pick<T>(list: readonly T[]): T {
    return list[this.below(list.length)] as T
  }

  private chance(probability: number): boolean {
    return this.random() < probability
  }

  private text(): string {
    const count = 1 + this.below(this.isMild ? 2 : 4)
    let text = ''
    for (let part = 0; part < count; part += 1) text += this.pick(this.texts)
    // A page that knows the nonce a test supplies writes it into its text, so the packer must draw again.
    return this.chance(0.04) ? `${text}pm${this.nonce}` : text
  }

  private attributeValue(): AttributeValue {
    if (this.chance(0.1)) return { resource: this.pick(Object.keys(RESOURCE_TYPES)) }
    return this.chance(0.5) ? this.pick(this.values) : this.text()
  }

  /** The attributes that turn a foreign element into an integration point or a template into a shadow root get the values that do it. */
  private valueFor(name: string): AttributeValue {
    if (name === 'encoding' && this.chance(0.7)) return 'text/html'
    if (name === 'shadowrootmode' && this.chance(0.9)) return this.pick(['open', 'closed'])
    if ((name === 'src' || name === 'poster') && this.chance(0.5)) {
      return { resource: this.pick(Object.keys(RESOURCE_TYPES)) }
    }
    return this.attributeValue()
  }

  private attributes(): Attribute[] {
    const names = this.isMild ? MILD_ATTRIBUTES : CHAOTIC_ATTRIBUTES
    const list: Attribute[] = []
    for (let count = this.below(this.isMild ? 3 : 5); count > 0; count -= 1) {
      const name = this.pick(names)
      const attribute: Attribute = { name, value: this.valueFor(name) }
      if (name === 'xlink:href' && this.chance(0.7)) {
        attribute.namespace = 'http://www.w3.org/1999/xlink'
      }
      if (this.chance(0.1)) attribute.name = name.toUpperCase()
      list.push(attribute)
    }
    return list
  }

  private elementName(namespace: Piece['namespace'], parent: Piece['namespace']): string {
    if (namespace === 'svg') return this.isMild || this.chance(0.3) ? 'svg' : this.pick(CHAOTIC_SVG)
    if (namespace === 'math') return this.isMild ? 'math' : this.pick(CHAOTIC_MATH)
    if (parent !== 'html') return this.pick(CHAOTIC_HTML)
    // Frames are one name in sixty, so the chaotic vocabulary is nudged toward them.
    if (!this.isMild && this.chance(0.08)) return 'iframe'
    return this.pick(this.isMild ? MILD_HTML : CHAOTIC_HTML)
  }

  private namespace(parent: Piece['namespace']): Piece['namespace'] {
    if (this.chance(this.isMild ? 0.9 : 0.75)) return parent
    return this.pick(['html', 'svg', 'math'] as const)
  }

  /** A node below `parent`, or nothing when the budget is spent. */
  private node(parent: Piece['namespace'], depth: number): Piece | string | undefined {
    if (this.elementsLeft <= 0) return undefined
    this.elementsLeft -= 1
    if (this.chance(0.25)) return this.text()
    const namespace = this.namespace(parent)
    const name = this.elementName(namespace, parent)
    const attributes = this.attributes()
    // An image that survives needs a source, which chance alone rarely gives it.
    if (namespace === 'html' && name === 'img' && this.chance(0.6)) {
      attributes.push({ name: 'src', value: { resource: this.pick(Object.keys(RESOURCE_TYPES)) } })
    }
    const piece: Piece = { namespace, name, attributes, children: [] }
    if (namespace === 'html' && name === 'iframe' && this.framesLeft > 0 && depth < MAX_DEPTH) {
      this.framesLeft -= 1
      piece.frame = this.document(depth + 1)
    }
    if (namespace === 'html' && this.chance(0.15)) {
      piece.shadow = {
        mode: this.chance(0.9) ? 'open' : 'closed',
        children: this.children('html', depth + 1),
      }
    }
    piece.children = this.children(namespace, depth + 1)
    return piece
  }

  private children(parent: Piece['namespace'], depth: number): (Piece | string)[] {
    const list: (Piece | string)[] = []
    if (depth >= MAX_DEPTH) return list
    for (let count = this.below(depth < 2 ? 5 : 3); count > 0; count -= 1) {
      const child = this.node(parent, depth)
      if (child !== undefined) list.push(child)
    }
    return list
  }

  /** The `html` element of a page or frame; a chaotic page sometimes puts elements in `head`. */
  private document(depth: number): Piece {
    const body = this.children('html', depth)
    // A page needs one element, so that an empty body is not the only tree that is ever written.
    if (body.length === 0) body.push(this.isMild ? el('p', {}, 'x') : this.text())
    const head = !this.isMild && this.chance(0.2) ? this.children('html', MAX_DEPTH - 2) : []
    return el('html', {}, el('head', {}, ...head), el('body', {}, ...body))
  }

  page(): Piece {
    return this.document(0)
  }
}

/** The first nonce of the supplied random source for `seed`, as `nonceSource` draws it. */
function nonceFor(seed: number): string {
  return nonceSource(seed)(16)
}

/**
 * A source of nonces for `pack`'s `randomHex`, the same for the same seed. The generator knows the
 * first nonce, so that some generated text holds the prefix the packer draws first.
 */
export function nonceSource(seed: number): (bytes: number) => string {
  const random = mulberry32(seed ^ 0x5eed)
  return (bytes) =>
    Array.from({ length: bytes }, () =>
      Math.floor(random() * 256)
        .toString(16)
        .padStart(2, '0'),
    ).join('')
}

/** The page of `seed`: a tree that `itemsOf` turns into records. */
export function generatePage(seed: number): Piece {
  return new PageDrawer(seed, nonceFor(seed)).page()
}

function resourceHandlesOf(page: Piece): Set<string> {
  const handles = new Set<string>()
  const visit = (piece: Piece | string): void => {
    if (typeof piece === 'string') return
    for (const { value } of piece.attributes)
      if (typeof value === 'object' && 'resource' in value) handles.add(value.resource)
    for (const child of [...piece.children, ...(piece.shadow?.children ?? [])]) visit(child)
    if (piece.frame) visit(piece.frame)
  }
  visit(page)
  return handles
}

/** The records of `page`, and the resources that its attributes name. */
export function itemsOf(page: Piece): CaptureItem[] {
  const resources = [...resourceHandlesOf(page)].flatMap((handle) => {
    const name = handle as ResourceName
    return resourceItems(handle, RESOURCE_TYPES[name], RESOURCE_BYTES[name])
  })
  return records(page, ...resources)
}

/** The same seed always gives the same records. */
export function generateItems(seed: number): CaptureItem[] {
  return itemsOf(generatePage(seed))
}

/**
 * A count from an environment variable. It refuses a value that is not a whole number of at least
 * `minimum`, so that a typo cannot make a run pass by running nothing.
 */
export function countOf(
  name: string,
  raw: string | undefined,
  fallback: number,
  minimum: number,
): number {
  if (raw === undefined || raw === '') return fallback
  const count = Number(raw)
  if (!Number.isSafeInteger(count) || count < minimum) {
    throw new Error(
      `${name} must be a whole number of at least ${minimum}, not ${JSON.stringify(raw)}`,
    )
  }
  return count
}
