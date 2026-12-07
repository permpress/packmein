import { LEADING_NEWLINE_ELEMENTS, UNESCAPED_TEXT_ELEMENTS, VOID_ELEMENTS } from './rules.ts'
import { escapeAttribute, escapeText } from './text.ts'

/** One element as a correct HTML parser must read it. */
export interface TreeElement {
  namespace: 'html' | 'svg' | 'math'
  name: string
  /** In source order. */
  attributes: [name: string, value: string][]
  children: TreeNode[]
  /** Children of a `template`. */
  content?: TreeNode[]
  /** An iframe's `srcdoc`, parsed as its own document. */
  srcdoc?: TreeDocument
}

/** The serializer writes no comments; a parser may read some. */
export interface TreeComment {
  comment: string
}

export type TreeNode = TreeElement | string | TreeComment

export interface TreeDocument {
  doctypeName: string | null
  compatMode: 'standards' | 'quirks'
  /** Anything beside the root element; it must be empty. */
  extra: TreeNode[]
  root: TreeElement
}

export type VerifyFailure = 'encoding' | 'mismatch' | 'violation' | 'closed-shadow-root' | 'depth'

export type VerifyResult =
  | { ok: true }
  | { ok: false; reason: VerifyFailure; path: string; detail: string }

/**
 * Parses `bytes` and compares what it reads with the tree the serializer intended. A rejected
 * promise means the parse could not be trusted (a throw, a crash, a time limit): refuse, never release.
 */
export type Verifier = (bytes: Uint8Array, intended: TreeDocument) => Promise<VerifyResult>

export function doctypeTag(name: string): string {
  return `<!doctype ${name}>`
}

export function startTag(name: string, attributes: readonly [string, string][]): string {
  const written = attributes.map(([key, value]) => ` ${key}="${escapeAttribute(value)}"`).join('')
  return `<${name}${written}>`
}

/** Empty for a void element, which a parser never gives an end tag. */
export function endTag(name: string): string {
  return VOID_ELEMENTS.has(name) ? '' : `</${name}>`
}

/** A parser drops one newline right after some start tags, so a first text that starts with one needs another. */
export function writtenText(parentName: string, text: string, isFirstChild: boolean): string {
  if (UNESCAPED_TEXT_ELEMENTS.has(parentName)) return text
  const needsExtraNewline =
    isFirstChild && LEADING_NEWLINE_ELEMENTS.has(parentName) && text.startsWith('\n')
  return (needsExtraNewline ? '\n' : '') + escapeText(text)
}

function writeNodes(nodes: readonly TreeNode[], parentName: string, parts: string[]): void {
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index]
    if (typeof node === 'string') {
      parts.push(writtenText(parentName, node, index === 0))
    } else if (node !== undefined && 'comment' in node) {
      parts.push(`<!--${node.comment}-->`)
    } else if (node !== undefined) {
      writeElement(node, parts)
    }
  }
}

function writeElement(element: TreeElement, parts: string[]): void {
  parts.push(startTag(element.name, element.attributes))
  writeNodes(element.content ?? element.children, element.name, parts)
  parts.push(endTag(element.name))
}

/**
 * Writes a document from its tree, so that the string and the tree cannot disagree. A frame's
 * `srcdoc` is written as the attribute value the tree holds: whoever changes a nested document
 * must write it again into that attribute.
 */
export function writeTree(doc: TreeDocument): string {
  const parts: string[] = []
  if (doc.doctypeName !== null) parts.push(doctypeTag(doc.doctypeName))
  writeElement(doc.root, parts)
  writeNodes(doc.extra, '', parts)
  return parts.join('')
}
