// The state that a page holds and shows: what is checked, typed and selected in its forms, whether
// its dialogs are open, and what is drawn in its canvases. Read from a live page, where a script may
// have set it, and from a saved file, where it must be in the markup.
import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { type LiveOptions, openLivePage } from './open-live.ts'
import { ELEMENT_NODE, type SnapshotTree, TEXT_NODE, watchIsolated } from './open-offline.ts'
import { documentsOf, NO_STRING } from './page-documents.ts'
import { decodePng, type Pixels } from './png.ts'

/** Each piece of state as a line of text, such as `checkbox:checked` or `value:Ada`. */
export type PageState = string[]

/** Input types that hold no value that a person typed or chose, or that may hold a secret. */
const NOT_VALUE_TYPES = new Set([
  'checkbox',
  'radio',
  'password',
  'hidden',
  'file',
  'button',
  'submit',
  'reset',
  'image',
])

/** The whole-word secret `autocomplete` tokens: the harness's own copy of the rule, so a change in core cannot hide a failure. Payment tokens are matched by the `cc-` prefix in `namesSecret`. */
const SECRET_AUTOCOMPLETE_TOKENS = new Set(['one-time-code', 'current-password', 'new-password'])

/**
 * Whether an `autocomplete` value names a payment field (`cc-number`, `cc-csc`, ...), a password
 * (`current-password`, `new-password`) or a one-time code, which the safety rules remove as a
 * secret. The value is a list of tokens, as in `section-pay billing cc-number`, in any letter case.
 */
const namesSecret = (autocomplete: string | undefined): boolean =>
  (autocomplete ?? '')
    .toLowerCase()
    .split(/[\t\n\f\r ]+/)
    .some((token) => SECRET_AUTOCOMPLETE_TOKENS.has(token) || token.startsWith('cc-'))

/** What a snapshot says of one document, with the lookups that the state of its elements needs. */
type Document = ReturnType<typeof documentsOf>[number]

/**
 * A hash of the pixels inside a box of the image, or `outside` when the box is not on the image: a
 * box below the fold, past an edge or scrolled away has no pixels to compare, and says so.
 */
function canvasLine(
  { width: imageWidth, rgba }: Pixels,
  { x, y, width, height }: { x: number; y: number; width: number; height: number },
): string {
  const imageHeight = rgba.length / 4 / imageWidth
  const left = Math.max(0, Math.floor(x))
  const right = Math.min(imageWidth, Math.ceil(x + width))
  const top = Math.max(0, Math.floor(y))
  const bottom = Math.min(imageHeight, Math.ceil(y + height))
  if (right <= left || bottom <= top) return 'outside'
  const hash = createHash('sha256')
  for (let row = top; row < bottom; row += 1)
    hash.update(rgba.subarray((row * imageWidth + left) * 4, (row * imageWidth + right) * 4))
  return hash.digest('hex').slice(0, 16)
}

/** The attributes of an element, by name. */
function attributesOf({ document, stringAt }: Document, node: number): Map<string, string> {
  const attributes = new Map<string, string>()
  const pairs = document.nodes.attributes[node] ?? []
  for (let at = 0; at + 1 < pairs.length; at += 2)
    attributes.set(stringAt(pairs[at] ?? NO_STRING), stringAt(pairs[at + 1] ?? NO_STRING))
  return attributes
}

/** The text of the node and everything inside it, as the person reads it. */
function textWithin({ document, stringAt }: Document, node: number): string {
  const { nodeType, nodeValue, parentIndex } = document.nodes
  const isWithin = (child: number): boolean => {
    for (let at = parentIndex[child] ?? -1; at >= 0; at = parentIndex[at] ?? -1)
      if (at === node) return true
    return false
  }
  return nodeType
    .flatMap((type, child) =>
      type === TEXT_NODE && isWithin(child) ? [stringAt(nodeValue[child] ?? NO_STRING)] : [],
    )
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Whether the node is inside a select whose `autocomplete` names a secret, such as `cc-exp-month`. */
function isInSecretSelect(page: Document, node: number): boolean {
  const { nodeName, parentIndex } = page.document.nodes
  for (let at = parentIndex[node] ?? -1; at >= 0; at = parentIndex[at] ?? -1)
    if (page.stringAt(nodeName[at] ?? NO_STRING) === 'SELECT')
      return namesSecret(attributesOf(page, at).get('autocomplete'))
  return false
}

/** What the person sees of an option: its label if it has one, and else its text. */
const optionText = (page: Document, node: number): string =>
  attributesOf(page, node).get('label') || textWithin(page, node)

/**
 * The state of one element as the kind of control and what it holds, or undefined when it holds
 * none. A canvas is read only in the main document, as the boxes of a frame are not in the
 * coordinates of the screenshot, and only where it is shown.
 */
function stateOfElement(
  page: Document,
  node: number,
  pixels: Pixels,
  isMainDocument: boolean,
): { kind: string; content: string } | undefined {
  const { document, stringAt, boxes } = page
  const { inputChecked, inputValue, textValue, optionSelected } = document.nodes
  const name = stringAt(document.nodes.nodeName[node] ?? NO_STRING)
  const attributes = attributesOf(page, node)
  const type = (attributes.get('type') ?? '').toLowerCase()
  const valueIn = ({ index, value }: { index: number[]; value: number[] }) =>
    stringAt(value[index.indexOf(node)] ?? NO_STRING)
  const box = boxes.get(node)
  if (name === 'INPUT' && (type === 'checkbox' || type === 'radio'))
    return { kind: type, content: inputChecked.index.includes(node) ? 'checked' : 'unchecked' }
  const holdsSecret = namesSecret(attributes.get('autocomplete'))
  if (name === 'INPUT' && !NOT_VALUE_TYPES.has(type) && !holdsSecret)
    return { kind: 'value', content: valueIn(inputValue) }
  if (name === 'TEXTAREA' && !holdsSecret) return { kind: 'value', content: valueIn(textValue) }
  if (name === 'OPTION' && !isInSecretSelect(page, node))
    return {
      kind: 'option',
      content: optionSelected.index.includes(node) ? optionText(page, node) : '',
    }
  if (name === 'DIALOG')
    return { kind: 'dialog', content: attributes.has('open') ? 'open' : 'closed' }
  if (name === 'CANVAS' && isMainDocument && box && page.isShown(node)) {
    // Boxes are in the document's coordinates, and the screenshot is of what is scrolled into view.
    const { scrollOffsetX = 0, scrollOffsetY = 0 } = document
    return {
      kind: 'canvas',
      content: canvasLine(pixels, { ...box, x: box.x - scrollOffsetX, y: box.y - scrollOffsetY }),
    }
  }
  return undefined
}

/**
 * The state of the page, in the order of the snapshot, as lines of `kind:content`. An option that
 * is not selected holds nothing and has no line. The value of a password, hidden or file field, or
 * of a field that `autocomplete` marks as a payment field or a one-time code, is not state, as it
 * may be a secret. A field with no `autocomplete` is not recognised as one.
 */
function stateOf(tree: SnapshotTree, pixels: Pixels): PageState {
  const state: PageState = []
  for (const page of documentsOf(tree)) {
    const isMainDocument = page.document === tree.snapshot.documents[0]
    for (const [node, type] of page.document.nodes.nodeType.entries()) {
      const found =
        type === ELEMENT_NODE ? stateOfElement(page, node, pixels, isMainDocument) : undefined
      if (found && (found.content !== '' || found.kind !== 'option'))
        state.push(`${found.kind}:${found.content}`)
    }
  }
  return state
}

/** The state of a page that was opened with its screenshot. */
function stateOfPage(page: { tree: SnapshotTree; screenshot: Buffer | undefined }): PageState {
  if (!page.screenshot) throw new Error('the page was opened without a screenshot')
  return stateOf(page.tree, decodePng(page.screenshot))
}

/** The state of the live page at `url`, which the browser reaches through `localOrigins` alone. */
export async function readLiveState(
  url: string,
  localOrigins: readonly string[],
  options: LiveOptions = {},
): Promise<PageState> {
  return stateOfPage(await openLivePage(url, localOrigins, { ...options, readPixels: true }))
}

/** The state of the saved file at `path`, opened offline. */
export async function readSavedState(
  path: string,
  { tempRoot }: LiveOptions = {},
): Promise<PageState> {
  const file = resolve(path)
  if (!(await stat(file)).isFile()) throw new Error(`${path} is not a regular file`)
  const { page } = await watchIsolated(pathToFileURL(file).href, {
    tempRoot,
    readPixels: true,
    waitsForSilentConnections: false,
  })
  return stateOfPage(page)
}
