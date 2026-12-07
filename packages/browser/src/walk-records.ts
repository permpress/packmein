import { type CaptureRecord, type NodeOp, RECORD_LIMITS } from '@packmein/core'
import type { SavedGetters } from './getters.ts'
import type { Tree } from './walk.ts'

/**
 * Cuts the trees of a capture into records: for each frame, in id order, its `frame` record and then
 * its `nodes` records. The records are the same for the same trees, so two reads of one page can be
 * compared record by record.
 */
export function recordsOf(saved: SavedGetters, trees: readonly Tree[]): CaptureRecord[] {
  const records: CaptureRecord[] = []
  for (let at = 0; at < trees.length; at++) {
    const tree = trees[at] as Tree
    saved.append(
      records,
      tree.base === undefined
        ? { kind: 'frame', frame: tree.frame, url: tree.url, compatMode: tree.compatMode }
        : {
            kind: 'frame',
            frame: tree.frame,
            url: tree.url,
            base: tree.base,
            compatMode: tree.compatMode,
          },
    )
    for (let start = 0; start < tree.ops.length; start += RECORD_LIMITS.opsPerBatch) {
      const batch: NodeOp[] = []
      const batchEnd = start + RECORD_LIMITS.opsPerBatch
      // biome-ignore lint/complexity/useMathMinMax: the page may have replaced `Math`
      const end = batchEnd < tree.ops.length ? batchEnd : tree.ops.length
      for (let index = start; index < end; index++) saved.append(batch, tree.ops[index])
      saved.append(records, { kind: 'nodes', frame: tree.frame, ops: batch })
    }
    for (let sheet = 0; sheet < tree.sheets.length; sheet++) {
      saved.append(records, tree.sheets[sheet])
    }
  }
  return records
}
