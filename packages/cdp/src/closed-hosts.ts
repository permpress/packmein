import type { Loss } from '@packmein/core'
import { CdpError, type CdpSession } from './client.ts'
import type { TargetTree } from './targets.ts'

/** The part of a DevTools Protocol node that the count reads; every field comes from Chrome, but its values describe the page. */
interface ProtocolNode {
  shadowRootType?: unknown
  children?: unknown
  shadowRoots?: unknown
  contentDocument?: unknown
}

const DISABLE_TIMEOUT_MS = 2_000

const isNode = (value: unknown): value is ProtocolNode =>
  typeof value === 'object' && value !== null

/**
 * How many shadow roots of the mode `closed` the node and everything below it holds, in the same
 * process: shadow trees and the documents of frames that share the process are searched, and a
 * frame in a process of its own has a session of its own. Uses a stack, not recursion, so a page
 * nested a million deep cannot overflow it. A host holds one root, so this is also the number of
 * hosts.
 */
export function countClosedRoots(root: unknown): number {
  const pending: unknown[] = [root]
  let count = 0
  while (pending.length > 0) {
    const node = pending.pop()
    if (!isNode(node)) continue
    if (node.shadowRootType === 'closed') count += 1
    pending.push(node.contentDocument)
    // Loops, not spread: a list of 200,000 children would exceed the call's argument limit.
    for (const list of [node.children, node.shadowRoots]) {
      if (!Array.isArray(list)) continue
      for (const child of list) pending.push(child)
    }
  }
  return count
}

export interface ClosedRootOptions {
  signal?: AbortSignal | undefined
  /** The most that one command may take, in milliseconds; the client's own limit if left out. */
  timeoutMs?: number | undefined
}

/**
 * Counts the hosts of closed shadow roots in the frames that one session reaches, with one
 * `DOM.getDocument` that pierces shadow roots and frames.
 */
export async function countClosedHosts(
  session: CdpSession,
  { signal, timeoutMs }: ClosedRootOptions = {},
): Promise<number> {
  const answer = await session.send<{ root?: unknown }>(
    'DOM.getDocument',
    { depth: -1, pierce: true },
    { signal, ...(timeoutMs === undefined ? {} : { timeoutMs }) },
  )
  if (!isNode(answer.root)) {
    throw new CdpError('protocol', 'DOM.getDocument answered with something that is not a document')
  }
  return countClosedRoots(answer.root)
}

/**
 * Counts one session's closed roots, then switches the DOM agent off again: `DOM.getDocument`
 * switches it on, and a page that keeps changing would send a DOM event for every change until
 * the session ends. Failing to switch it off is not a failure of the count.
 */
async function countAndDisable(session: CdpSession, options: ClosedRootOptions): Promise<number> {
  try {
    return await countClosedHosts(session, options)
  } finally {
    await session.send('DOM.disable', undefined, { timeoutMs: DISABLE_TIMEOUT_MS }).catch(() => {})
  }
}

/**
 * The loss for the closed shadow roots of a capture that the walk did not read: one loss that
 * holds the number of hosts and nothing the page wrote. One `DOM.getDocument` runs per process
 * that holds a page or a frame, so a page with 10,000 hosts costs no more commands than one with
 * a single host. A frame whose command fails, or that is gone, costs only itself, as an unreadable
 * frame does elsewhere. A failure on the capture's own page ends the capture.
 */
export async function closedRootLosses(
  tree: TargetTree,
  options: ClosedRootOptions = {},
): Promise<Loss[]> {
  // The tree lists the capture's own page first.
  const sessions = tree
    .targets()
    .filter(({ kind, gone }) => (kind === 'page' || kind === 'frame') && !gone.aborted)
    .map(({ session }) => session)
  const counted = await Promise.allSettled(
    sessions.map((session) => countAndDisable(session, options)),
  )
  const [pageCount] = counted
  if (pageCount?.status === 'rejected') throw pageCount.reason
  if (options.signal?.aborted) throw options.signal.reason
  let hosts = 0
  for (const count of counted) {
    if (count.status === 'fulfilled') hosts += count.value
  }
  if (hosts === 0) return []
  return [
    {
      code: 'shadow-root-dropped',
      detail: `shadow roots that could not be read, on ${hosts} closed ${hosts === 1 ? 'host' : 'hosts'}`,
    },
  ]
}
