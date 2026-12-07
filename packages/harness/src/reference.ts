// The text that Chrome shows, read from a live page and from a saved file through the debugging
// interface, as the reference that a saved file's text is scored against.
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { type LiveOptions, openLivePage } from './open-live.ts'
import {
  type SnapshotDocument,
  type SnapshotTree,
  TEXT_NODE,
  watchIsolated,
} from './open-offline.ts'
import { snapshotDocuments } from './page-documents.ts'

// Elements that may hold a page of their own.
const FRAME_ELEMENTS = new Set(['IFRAME', 'FRAME', 'OBJECT', 'EMBED'])
// An object or an embed may hold no page, such as a plugin or an image, so a missing page there is no
// text. A missing page in any other frame element is a frame that was not read, which must fail.
const MAY_HOLD_NO_PAGE = new Set(['OBJECT', 'EMBED'])

/** What the text of a text node looks like on screen: runs of white space are one space. */
const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The index of the document that the node holds, for a frame in the same process. */
function documentHeldBy(
  node: number,
  { index, value }: SnapshotDocument['nodes']['contentDocumentIndex'],
) {
  const at = index.indexOf(node)
  return at < 0 ? undefined : value[at]
}

/**
 * The text that the page shows, one entry for each text node, in the order of the snapshot, which
 * lists slotted nodes under their slots. A text is shown as `isShown` of `page-documents.ts` says.
 * What it leaves out: text that only the size, the position, the colour or a clip hides; the markers of lists and the content of `::before` and `::after`, which are no text nodes; and
 * the values of form fields.
 *
 * The text of a frame stands where its element does, and is shown as the element is. Throws when a
 * frame that is shown has no page that was read.
 */
export function visibleText(tree: SnapshotTree, documentIndex = 0): string[] {
  const { snapshot, frames } = tree
  const stringAt = (index = -1) => snapshot.strings[index] ?? ''
  const document = snapshot.documents[documentIndex]
  if (!document) throw new Error(`the snapshot has no document ${documentIndex}`)
  const { nodes } = document

  const { isShown } = snapshotDocuments(snapshot)[documentIndex] ?? { isShown: () => false }
  const textOfFrame = (node: number): string[] => {
    const innerDocumentIndex = documentHeldBy(node, nodes.contentDocumentIndex)
    if (innerDocumentIndex !== undefined) return visibleText(tree, innerDocumentIndex)
    // No node has the id -1, so a node without an id finds no frame.
    const otherProcessTree = frames.get(nodes.backendNodeId[node] ?? -1)
    if (otherProcessTree) return visibleText(otherProcessTree)
    const name = stringAt(nodes.nodeName[node])
    if (MAY_HOLD_NO_PAGE.has(name)) return []
    throw new Error(`the page has a ${name.toLowerCase()} that was not read`)
  }

  const lines: string[] = []
  for (const [node, type] of nodes.nodeType.entries()) {
    if (!isShown(node)) continue
    if (type === TEXT_NODE) {
      const line = collapse(stringAt(nodes.nodeValue[node]))
      if (line !== '') lines.push(line)
    } else if (FRAME_ELEMENTS.has(stringAt(nodes.nodeName[node]))) lines.push(...textOfFrame(node))
  }
  return lines
}

/**
 * The text that Chrome shows of the live page at `url`, which the browser reaches through
 * `localOrigins` alone. Throws as `openLivePage` and `visibleText` do.
 */
export async function readLiveText(
  url: string,
  localOrigins: readonly string[],
  options: LiveOptions = {},
): Promise<string[]> {
  return visibleText((await openLivePage(url, localOrigins, options)).tree)
}

/**
 * The text that Chrome shows of the saved file at `path`, opened offline. Unlike `checkOffline`, it
 * reports nothing else the browser sees. Throws when `path` is not a regular file, as `visibleText`
 * does, and when the browser or the page fails.
 */
export async function readSavedText(
  path: string,
  { tempRoot }: LiveOptions = {},
): Promise<string[]> {
  const file = resolve(path)
  if (!(await stat(file)).isFile()) throw new Error(`${path} is not a regular file`)
  const { page } = await watchIsolated(pathToFileURL(file).href, {
    tempRoot,
    waitsForSilentConnections: false,
  })
  return visibleText(page.tree)
}
