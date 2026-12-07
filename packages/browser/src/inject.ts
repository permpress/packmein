// The entry of INJECTED_SCRIPT: an expression whose value is the object below. The host wraps it in
// a function whose parameter is named PACKMEIN_HOOK, the property that INSTALL_SCRIPT defined. With
// no hook, the getters are saved now and the capture is late.
import { base64Chunks, PackmeinError } from '@packmein/core'
import type { SnapshotHooks } from './hooks.ts'
import { type Installed, install } from './install.ts'
import { type SnapshotResult, snapshotWith } from './snapshot.ts'
import { type WalkResult, walk } from './walk.ts'

declare const PACKMEIN_HOOK: string | undefined

/** A whole number of 3-byte groups just under 8 MiB, so only the last chunk is padded. */
const CHUNK_RAW_BYTES = 3 * 2_796_202

export interface Injected {
  /**
   * One synchronous copy; `optionsJson` holds `{ limits: { nodes, frameDepth } }` at most. A host
   * that evaluates the script in the page may pass `iframe` elements to place (`WalkResult.ownerPlaces`).
   */
  walk(optionsJson: string, owners?: readonly Element[]): WalkResult
  /**
   * The whole capture; the output comes as base64 text of at most 8 MiB of raw bytes each. A host
   * that evaluates the script in the page may pass hooks, which are functions and so cannot travel
   * in the JSON.
   */
  run(
    optionsJson: string,
    hooks?: SnapshotHooks,
  ): Promise<{ chunks: string[]; report: SnapshotResult['report'] }>
}

function installedFor(): Installed {
  const hook =
    typeof PACKMEIN_HOOK === 'string'
      ? // `window` cannot be replaced by a page, and `globalThis` can.
        (window as unknown as Record<string, unknown>)[PACKMEIN_HOOK]
      : undefined
  return (hook as Installed | undefined) ?? install('late')
}

function optionsOf(json: string) {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch (cause) {
    throw new PackmeinError('INVALID_INPUT', 'the options are not valid JSON', { cause })
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new PackmeinError('INVALID_INPUT', 'the options are not a JSON object')
  }
  return parsed
}

async function* singly(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  yield bytes
}

async function base64Of(bytes: Uint8Array): Promise<string[]> {
  const decoder = new TextDecoder('latin1')
  const chunks: string[] = []
  for (let start = 0; start < bytes.length; start += CHUNK_RAW_BYTES) {
    let text = ''
    for await (const piece of base64Chunks(
      singly(bytes.subarray(start, start + CHUNK_RAW_BYTES)),
    )) {
      text += decoder.decode(piece)
    }
    chunks.push(text)
  }
  return chunks
}

export const injected: Injected = {
  walk: (optionsJson, owners) =>
    walk(
      document,
      installedFor(),
      // A literal for the same reason as everywhere: the options come from JSON, the owners from the host.
      owners === undefined ? optionsOf(optionsJson) : { ...optionsOf(optionsJson), owners },
    ),
  async run(optionsJson, hooks) {
    const { bytes, report } = await snapshotWith(
      document,
      optionsOf(optionsJson),
      installedFor,
      hooks,
    )
    return { chunks: await base64Of(bytes), report }
  },
}
