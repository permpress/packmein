// What a saved file costs: its size against the bytes of the resources it holds, and the time and
// memory of opening it.
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** How many times the unique resource bytes the output may take, before the markup is added. */
const SIZE_FACTOR = 1.6

export interface SizeScores {
  /** The size that the output may be, over the size it is, at most 1: below 1 it is too large. */
  size: number
}

/** What a saved file weighs, and how much of that is markup rather than embedded resources. */
export interface OutputSize {
  outputBytes: number
  /** The bytes of the file once each `data:` address is cut down to its scheme. */
  markupBytes: number
}

/**
 * The text with each `data:` address cut down to its scheme: one inside quotes or their entities,
 * which may run over lines and hold the other kind of quote, one inside `url(` and `)`, and else one up to a space.
 * A `data:` that ends at a semicolon, a space or the end of the text is the keyword of a content
 * security policy, which has no data, so it stays in the markup.
 */
function withoutDataAddresses(text: string): string {
  return text
    .replace(/(&quot;|&#39;)data:[\s\S]*?\1/gi, '$1data:$1')
    .replace(/(["'])data:(?:(?!\1)[\s\S])*\1/gi, '$1data:$1')
    .replace(/url\(\s*data:[^)]*\)/gi, 'url(data:)')
    .replace(/(?<![\w-])data:(?![;\s]|$)[^\s"'()<>]*/gi, 'data:')
}

/** The size of the saved file at `path`, with the bytes that its embedded resources take left out. */
export async function readOutputSize(path: string): Promise<OutputSize> {
  // Read as latin1 so that each byte is one character, and bytes that are not UTF-8 count once.
  const text = (await readFile(path)).toString('latin1')
  return { outputBytes: text.length, markupBytes: withoutDataAddresses(text).length }
}

/**
 * Scores the size of a saved file against the bytes of the resources that the live page loaded,
 * each of different bytes counted once. The output may take `SIZE_FACTOR` times those bytes plus its
 * own markup; a resource embedded twice, or more than once in another form, spends that quickly.
 */
export function compareSize(
  uniqueResourceBytes: number,
  { outputBytes, markupBytes }: OutputSize,
): SizeScores {
  const budget = SIZE_FACTOR * uniqueResourceBytes + markupBytes
  return { size: outputBytes <= budget ? 1 : budget / outputBytes }
}

export interface Measured<T> {
  result: T
  /** Wall-clock milliseconds that the run took. */
  milliseconds: number
  /**
   * The most memory, in bytes, that the browser's processes held together at one sample, as the sum
   * of their resident sizes, so that pages shared between them are counted more than once; undefined
   * when it could not be read.
   */
  peakMemoryBytes: number | undefined
  /** What the reads of the process list came to, to say why the memory is missing. */
  reads: ReadSummary
}

/** How the reads of the process list went: how many were tried, and what each that failed said. */
interface ReadSummary {
  tried: number
  /** Each kind of failure with its count, such as "ps did not answer in 2000 ms: 3". */
  problems: string[]
}

/**
 * How long a read of the process list may go on after the run has ended. A read is never cut short
 * while the run lasts: a loaded machine can be slow to start `ps`, and a read that is thrown away
 * leaves a short run with no sample at all.
 */
const GIVE_UP_MS = 30_000

/** How often the memory of the browser is sampled, in milliseconds. */
const SAMPLE_EVERY_MS = 50

/** The kilobytes that the processes whose command names `marker` hold, or what `ps` said was wrong. */
function sumResident(stdout: string, marker: string): { kilobytes: number } | { problem: string } {
  const lines = stdout.split('\n')
  const sizes = lines
    .filter((line) => line.includes(marker))
    .map((line) => Number.parseInt(line.trim(), 10))
    .filter((size) => Number.isFinite(size))
  if (sizes.length === 0)
    return { problem: `no process named the marker among ${lines.length} lines` }
  return { kilobytes: sizes.reduce((sum, size) => sum + size, 0) }
}

/** What went wrong with a run of `ps`: an abort is the give-up of `measured`, anything else is `ps`. */
function describeFailure(error: unknown): string {
  const { name, code, signal } = error as { name?: string; code?: unknown; signal?: unknown }
  return name === 'AbortError'
    ? `ps gave no answer ${GIVE_UP_MS} ms after the run`
    : `ps failed (${String(code ?? signal)})`
}

/** The kilobytes of resident memory that `ps` lists for each process whose command names `marker`, or what went wrong. */
async function residentKilobytes(
  marker: string,
  ps: string,
  giveUp: AbortSignal,
): Promise<{ kilobytes: number } | { problem: string }> {
  try {
    const { stdout } = await run(ps, ['-axo', 'rss=,command='], {
      maxBuffer: 64 * 1024 * 1024,
      signal: giveUp,
    })
    return sumResident(stdout, marker)
  } catch (error) {
    return { problem: describeFailure(error) }
  }
}

/**
 * Runs `work` and records its time and the peak memory of the browser processes that it starts,
 * which are found by `marker`, a text that only their command lines hold, such as a folder made for
 * this run that holds their profiles; a marker that other runs share would add their browsers in.
 * A timer reads the process list while `work` runs. A short run on a loaded machine may end before
 * `ps` has taken its snapshot, so `work` gets `readNow`, which reads once and resolves when the
 * read is done: a caller that holds the browser open until it resolves is sure of one read. When no
 * read sees a process, or `ps` fails, the memory is undefined and not zero: nothing was measured.
 */
export async function measured<T>(
  marker: string,
  work: (readNow: () => Promise<void>) => Promise<T>,
  ps = 'ps',
): Promise<Measured<T>> {
  let peak: number | undefined
  let sampling = true
  const giveUp = new AbortController()
  const reads: ReadSummary = { tried: 0, problems: [] }
  const problemCounts = new Map<string, number>()
  const readNow = async () => {
    const outcome = await residentKilobytes(marker, ps, giveUp.signal)
    reads.tried += 1
    if ('kilobytes' in outcome) peak = Math.max(peak ?? 0, outcome.kilobytes)
    else problemCounts.set(outcome.problem, (problemCounts.get(outcome.problem) ?? 0) + 1)
  }
  const sampler = (async () => {
    while (sampling) {
      await readNow()
      await new Promise((done) => setTimeout(done, SAMPLE_EVERY_MS))
    }
  })()
  const started = performance.now()
  let result: T
  let milliseconds: number
  try {
    result = await work(readNow)
    // Taken before the wait for the last read, which is no part of the work.
    milliseconds = performance.now() - started
  } finally {
    sampling = false
    const giveUpTimer = setTimeout(() => giveUp.abort(), GIVE_UP_MS)
    // A read that began during the run is waited for: it may be the only one that saw the browser.
    await sampler
    clearTimeout(giveUpTimer)
  }
  reads.problems = [...problemCounts].map(([problem, count]) => `${problem}: ${count}`)
  return {
    result,
    milliseconds,
    peakMemoryBytes: peak === undefined ? undefined : peak * 1024,
    reads,
  }
}
