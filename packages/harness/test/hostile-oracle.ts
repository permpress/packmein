// What a released file must never hold, judged on the tree that the verifier's browser read from its
// bytes. The packer's own scan and this check are written apart, so one cannot hide a gap in the other.
import type { TreeDocument, TreeElement, TreeNode } from '@packmein/core'
import { POLICY as POLICY_META_TAG } from './offline-helpers.ts'

/** Elements that run code, load something or restyle the page. */
const ACTIVE_ELEMENTS = new Set([
  'script',
  'style',
  'object',
  'embed',
  'applet',
  'base',
  'link',
  'frame',
  'frameset',
  'noscript',
])
/** Attributes that the serializer never writes: each names a destination or a script. */
const UNWRITTEN_ATTRIBUTES = new Set([
  'action',
  'formaction',
  'ping',
  'srcset',
  'background',
  'manifest',
  'codebase',
  'longdesc',
  'attributionsrc',
  'imagesrcset',
  'lowsrc',
  'dynsrc',
])
/** Attributes that may hold a resource, but only as a `data:` address of a binary media type (an SVG image is markup, so it is not one). */
const DATA_ONLY_ATTRIBUTES = new Set(['src', 'poster', 'data'])
const BINARY_DATA = /^data:(?:image\/(?!svg)|audio\/|video\/|font\/)/i
const LINK_SCHEMES = /^(?:https?|mailto|tel):/i
/** A fragment link inside a frame: the serializer writes it against the frame's own address, `about:srcdoc`. */
const FRAME_FRAGMENT = /^about:srcdoc#/i
const POLICY_HEADER = 'content-security-policy'
/** The policy text that the packer writes into every document. */
export const POLICY_CONTENT = /content="([^"]*)"/.exec(POLICY_META_TAG)?.[1]
/** The other `meta` that the packer writes: it stops a browser from looking up names early. */
const NO_PREFETCH = 'x-dns-prefetch-control'

const isElement = (node: TreeNode): node is TreeElement =>
  typeof node !== 'string' && !('comment' in node)

/** What a browser strips from an address before it reads the scheme. */
const cleaned = (value: string) => value.replace(/[\t\n\r]/g, '').replace(/^[\0- ]+/, '')

/** A `url(` whose payload is not an image or a font as a data address: a loader of something else. */
const LOADING_URL = /url\(\s*(?!["']?data:(?:image|font)\/[a-z0-9.+-]+;base64,)/i
/** What a written `style` attribute must not hold: markup, an at-rule, a script hook, a loading function. */
const ACTIVE_STYLE = /<|@|expression\s*\(|behavior|binding|image-set\s*\(|image\s*\(|src\s*\(/i

/** A style may hold declarations and the one data address the packer writes, and nothing that loads or runs. */
const styleFault = (value: string): string | undefined =>
  ACTIVE_STYLE.test(value) || LOADING_URL.test(value) ? `style="${value}"` : undefined

function attributeFault(name: string, value: string): string | undefined {
  const lower = name.toLowerCase()
  const address = cleaned(value)
  if (lower.startsWith('on')) return `event handler ${name}`
  if (lower === 'style') return styleFault(value)
  if (UNWRITTEN_ATTRIBUTES.has(lower)) return `attribute ${name}`
  if (DATA_ONLY_ATTRIBUTES.has(lower) && !BINARY_DATA.test(address)) return `${name}="${value}"`
  const isLink = lower === 'href' || lower.endsWith(':href')
  const isKept =
    address.startsWith('#') || FRAME_FRAGMENT.test(address) || LINK_SCHEMES.test(address)
  if (isLink && !isKept) return `${name}="${value}"`
  return undefined
}

const attributeOf = (element: TreeElement, name: string): string | undefined =>
  element.attributes.find(([key]) => key.toLowerCase() === name)?.[1]

/** A `meta` with no `http-equiv` only labels the page, which is why the packer may keep it; the ones with one act (refresh, cookies, styles). */
function metaFault(element: TreeElement): string | undefined {
  const equivalent = attributeOf(element, 'http-equiv')?.toLowerCase()
  if (equivalent === undefined) return undefined
  if (equivalent === POLICY_HEADER && attributeOf(element, 'content') === POLICY_CONTENT)
    return undefined
  if (equivalent === NO_PREFETCH && attributeOf(element, 'content') === 'off') return undefined
  return `meta http-equiv=${equivalent} that the packer did not write`
}

/** A frame shows its `srcdoc`, which is checked as a document, and runs inside a sandbox. */
function frameFaults(element: TreeElement): string[] {
  const names = element.attributes.map(([name]) => name.toLowerCase())
  const faults: string[] = []
  if (attributeOf(element, 'sandbox') !== '') faults.push('iframe without an empty sandbox')
  if (names.includes('src')) faults.push('iframe with src')
  // `parseTree` stops reading `srcdoc` at a depth limit; text left unread is text left unchecked.
  if (names.includes('srcdoc') && !element.srcdoc) faults.push('srcdoc that was not read')
  return faults
}

const asList = (fault: string | undefined): string[] => (fault === undefined ? [] : [fault])

function elementFaults(element: TreeElement, where: string): string[] {
  const faults: string[] = []
  const name = element.name.toLowerCase()
  if (element.namespace !== 'html') faults.push(`${element.namespace} element ${name}`)
  if (ACTIVE_ELEMENTS.has(name)) faults.push(`element ${name}`)
  if (name === 'meta') faults.push(...asList(metaFault(element)))
  if (name === 'iframe') faults.push(...frameFaults(element))
  for (const [key, value] of element.attributes) {
    faults.push(...asList(attributeFault(key, value)))
  }
  return faults.map((fault) => `${where}: ${fault}`)
}

function nodeFaults(nodes: readonly TreeNode[], where: string): string[] {
  return nodes.filter(isElement).flatMap((element) => treeFaults(element, where))
}

function hasPolicy(root: TreeElement): boolean {
  const head = root.children.filter(isElement).find((child) => child.name === 'head')
  const metas = (head?.children ?? []).filter(isElement).filter((child) => child.name === 'meta')
  return metas.some(
    (meta) =>
      attributeOf(meta, 'http-equiv')?.toLowerCase() === POLICY_HEADER &&
      attributeOf(meta, 'content') === POLICY_CONTENT,
  )
}

function treeFaults(element: TreeElement, where: string): string[] {
  const here = `${where}/${element.name}`
  return [
    ...elementFaults(element, here),
    ...nodeFaults(element.children, here),
    ...nodeFaults(element.content ?? [], here),
    ...(element.srcdoc ? documentFaults(element.srcdoc, `${here}@srcdoc`) : []),
  ]
}

/**
 * Everything in `tree`, `srcdoc` documents and template content included, that could act: an
 * active element, an event handler, an address outside the allowed schemes, a frame without a
 * sandbox, a document without the policy. Empty when the file holds nothing active.
 */
export function documentFaults(tree: TreeDocument, where = '#document'): string[] {
  const faults = treeFaults(tree.root, where)
  if (!hasPolicy(tree.root)) faults.push(`${where}: no content security policy`)
  if (tree.extra.length > 0) faults.push(`${where}: content beside the root element`)
  return faults
}
