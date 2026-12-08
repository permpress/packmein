// Runs one generated page through `pack` with the Chrome verifier and judges the outcome.

import type { ChromeSession } from '../src/in-chrome.ts'
import type { Piece } from './hostile-build.ts'
import { itemsOf, nonceSource } from './hostile-generate.ts'
import { documentFaults } from './hostile-oracle.ts'
import { type Outcome, readTree, runPack } from './hostile-run.ts'

export interface SeedRun {
  seed: number
  page: Piece
  outcome: Outcome
  /** What the released file broke; empty for a rejection that nothing leaked from. */
  faults: string[]
}

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

/** A rejected page stops at the packer's token check or at the verifier, and nothing reaches the sink. */
function rejectionFaults({ error, written, asked, verdicts }: Outcome): string[] {
  const faults: string[] = []
  if (error?.code !== 'UNSAFE_OUTPUT') faults.push(`refused as ${error?.code}: ${error?.message}`)
  if (written > 0) faults.push(`the sink received ${written} bytes of a refused page`)
  if (verdicts.length !== asked) faults.push('the verifier threw instead of judging')
  return faults
}

/** A released file is read by the verifier's browser again, and the tree it reads must hold nothing active. */
async function releaseFaults(session: ChromeSession, outcome: Outcome): Promise<string[]> {
  const faults: string[] = []
  // A repaired page is refused first and approved after its repair, so only the last verdict counts.
  if (!outcome.verdicts.at(-1)?.ok) faults.push('released without an approving verdict')
  if (!outcome.bytes) return [...faults, 'nothing was released']
  faults.push(...documentFaults(await readTree(session, decode(outcome.bytes))))
  return faults
}

export async function faultsOf(session: ChromeSession, outcome: Outcome): Promise<string[]> {
  return outcome.error ? rejectionFaults(outcome) : releaseFaults(session, outcome)
}

/** Rewrites what the sink received; a calibration uses it to release active markup on purpose. */
export type Tamper = (html: string) => string

export async function runPage(
  session: ChromeSession,
  seed: number,
  page: Piece,
  tamper?: Tamper,
): Promise<SeedRun> {
  const outcome = await runPack(session, itemsOf(page), {
    randomHex: nonceSource(seed),
    options: { formText: true },
  })
  if (tamper && outcome.bytes)
    outcome.bytes = new TextEncoder().encode(tamper(decode(outcome.bytes)))
  return { seed, page, outcome, faults: await faultsOf(session, outcome) }
}

export const isReleased = ({ outcome }: SeedRun): boolean => outcome.bytes !== undefined
