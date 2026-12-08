import {
  type CaptureFrame,
  type CaptureOptions,
  DEFAULT_RESOURCE_BYTES,
  DEFAULT_TOTAL_BYTES,
  type FetchResource,
  type FontsOption,
  type Loss,
  PackmeinError,
  pack,
  type Report,
  type Sink,
} from '@packmein/core'
import { createPageFetcher } from './fetch-in-page.ts'
import { fontsLoadedBy } from './font-timing.ts'
import { itemsWithHostFrames } from './frame-items.ts'
import type { ClosedShadowRootOf, SnapshotHooks } from './hooks.ts'
import { type Installed, install } from './install.ts'
import { itemsWithResources } from './resource-items.ts'
import { resolveStylesheets } from './stylesheet-items.ts'
import { verifyBytes } from './verify.ts'
import { VERSION } from './version.ts'
import { type WalkResult, walk } from './walk.ts'

export interface SnapshotResult {
  bytes: Uint8Array
  report: Report
}

/** What each option may be for a page to honor it; the rest are `unsupportedInPage`'s list. */
interface PageOptions {
  javascript?: unknown
  cookies?: unknown
  scroll?: unknown
  viewport?: unknown
  timeouts?: unknown
  allowPrivateNetwork?: unknown
  formText?: unknown
  fonts?: unknown
  signal?: CaptureOptions['signal']
  /** Unchecked: `walk` refuses a value that is not a count, and `pack` the other limits. */
  nodes?: unknown
  frameDepth?: unknown
  /** Unchecked here: `createPageFetcher` refuses a value that is not a count. */
  resourceBytes?: unknown
  totalBytes?: unknown
}

const FONTS_VALUES: readonly unknown[] = ['embed', 'local', 'omit']

/** Reads each option once: a page or a JSON string hands them over, and a getter that throws is a refusal. */
function readPageOptions(options: CaptureOptions): PageOptions {
  if (typeof options !== 'object' || options === null) {
    throw new PackmeinError('INVALID_INPUT', 'the options are not an object')
  }
  try {
    const {
      javascript,
      cookies,
      scroll,
      viewport,
      timeouts,
      allowPrivateNetwork,
      formText,
      fonts,
    } = options
    const { signal, limits } = options
    const hasLimits = typeof limits === 'object' && limits !== null
    const nodes = hasLimits ? limits.nodes : undefined
    const frameDepth = hasLimits ? limits.frameDepth : undefined
    const resourceBytes = hasLimits ? limits.resourceBytes : undefined
    const totalBytes = hasLimits ? limits.totalBytes : undefined
    return {
      javascript,
      cookies,
      scroll,
      viewport,
      timeouts,
      allowPrivateNetwork,
      formText,
      fonts,
      signal,
      nodes,
      frameDepth,
      resourceBytes,
      totalBytes,
    }
  } catch (cause) {
    throw new PackmeinError('INVALID_INPUT', 'the options cannot be read', { cause })
  }
}

/**
 * A page cannot turn scripts off, use cookie files or profiles, or resize itself, and nothing here
 * waits, scrolls or reads typed text yet. Leaving out `cookies` is the honest way to ask for the
 * page's own cookies, so `'isolated'` given explicitly is refused too.
 */
function unsupportedNames(read: PageOptions): string[] {
  const names: string[] = []
  if (read.javascript === false) names.push('javascript')
  if (read.cookies !== undefined) names.push('cookies')
  if (read.scroll === true) names.push('scroll')
  if (read.viewport !== undefined) names.push('viewport')
  if (read.timeouts !== undefined) names.push('timeouts')
  if (read.allowPrivateNetwork === true) names.push('allowPrivateNetwork')
  if (read.formText === true) names.push('formText')
  return names
}

/** The names of the options that a page cannot honor, as `snapshot` refuses them. */
export function unsupportedInPage(options: CaptureOptions): string[] {
  return unsupportedNames(readPageOptions(options))
}

/** Gathers what the sink is given. The packer hands over a piece only after verification passed. */
function collectingSink(): { sink: Sink; bytes: () => Uint8Array } {
  const pieces: Uint8Array[] = []
  return {
    sink: {
      async write(bytes) {
        // The packer may reuse its buffer.
        pieces.push(bytes.slice())
      },
    },
    bytes() {
      const joined = new Uint8Array(pieces.reduce((total, piece) => total + piece.length, 0))
      let at = 0
      for (const piece of pieces) {
        joined.set(piece, at)
        at += piece.length
      }
      return joined
    },
  }
}

/**
 * The host's `fetchResource` hook if it gave one, else the page's own `fetch`. Like the other
 * hooks it is read as an own data property, so that a page cannot supply one.
 */
function fetcherFor(
  installed: Installed,
  hooks: SnapshotHooks,
  resourceBytes: unknown,
): FetchResource {
  const given =
    typeof hooks === 'object' && hooks !== null
      ? installed.saved.ownValue(hooks, 'fetchResource')
      : undefined
  if (typeof given === 'function') return given as FetchResource
  return createPageFetcher({
    resourceBytes: (resourceBytes ?? DEFAULT_RESOURCE_BYTES) as number,
    saved: installed.saved,
  })
}

/**
 * The whole page route with the getters that `installedOf` supplies. It checks the signal and the
 * options before anything is read, copies the page in one synchronous step (`walk` runs before the
 * first await), then packs and verifies. `installedOf` runs after the checks, because a late
 * install adds a frame to the page.
 */
export async function snapshotWith(
  document: Document,
  options: CaptureOptions,
  installedOf: () => Installed,
  hooks: SnapshotHooks = {},
): Promise<SnapshotResult> {
  const read = readPageOptions(options)
  if (read.signal?.aborted === true) throw new PackmeinError('ABORTED', 'the capture was aborted')
  if (read.fonts !== undefined && !FONTS_VALUES.includes(read.fonts)) {
    throw new PackmeinError('INVALID_INPUT', "fonts is not 'embed', 'local' or 'omit'")
  }
  const unsupported = unsupportedNames(read)
  if (unsupported.length > 0) {
    throw new PackmeinError(
      'UNSUPPORTED_OPTION',
      `a page cannot honor these options: ${unsupported.join(', ')}`,
    )
  }
  // `walk` checks that `nodes` and `frameDepth` are counts.
  const limitOptions = {
    limits: {
      ...(read.nodes === undefined ? {} : { nodes: read.nodes as number }),
      ...(read.frameDepth === undefined ? {} : { frameDepth: read.frameDepth as number }),
    },
  }
  const installed = installedOf()
  // An own data property only: a function that a page put on `Object.prototype` is not the host's hook.
  const closedShadowRoot =
    typeof hooks === 'object' && hooks !== null
      ? installed.saved.ownValue(hooks, 'closedShadowRoot')
      : undefined
  const closedRootOption =
    typeof closedShadowRoot === 'function'
      ? { closedShadowRoot: closedShadowRoot as ClosedShadowRootOf }
      : {}
  const captureFrame =
    typeof hooks === 'object' && hooks !== null
      ? installed.saved.ownValue(hooks, 'captureFrame')
      : undefined
  const fetchResource = fetcherFor(installed, hooks, read.resourceBytes)
  const copied = walk(document, installed, { ...limitOptions, ...closedRootOption })
  // The copy is done. Each sheet's references become handles now, which is later than the copy so that no tokenizer runs inside it.
  const sheets = resolveStylesheets(
    installed.saved,
    copied.records,
    copied.resourceRequests,
    undefined,
    {
      fonts: read.fonts as FontsOption | undefined,
      // `local` and `omit` fetch no font, so there is nothing for the timeline to decide.
      ...(read.fonts === undefined || read.fonts === 'embed'
        ? { fontTimeline: fontsLoadedBy(installed.saved, document) }
        : {}),
    },
  )
  const losses: Loss[] = []
  for (let at = 0; at < copied.losses.length; at++) {
    installed.saved.append(losses, copied.losses[at])
  }
  for (let at = 0; at < sheets.losses.length; at++) {
    installed.saved.append(losses, sheets.losses[at])
  }
  const walked: WalkResult = {
    ...copied,
    records: sheets.records,
    resourceRequests: sheets.resourceRequests,
    losses,
  }
  // A report with nothing to flag leaves `flags` out.
  const flags = walked.flags.length > 0 ? { flags: walked.flags } : {}
  const output = collectingSink()
  // Every frame the walk found is in `walked.records` or asked of the hook after the copy, never both.
  const hostFrames =
    typeof captureFrame === 'function'
      ? itemsWithHostFrames(installed.saved, walked, captureFrame as CaptureFrame, read.signal)
      : undefined
  const items = itemsWithResources(
    installed.saved,
    walked,
    fetchResource,
    {
      signal: read.signal,
      totalBytes: typeof read.totalBytes === 'number' ? read.totalBytes : DEFAULT_TOTAL_BYTES,
      resourceBytes:
        typeof read.resourceBytes === 'number' ? read.resourceBytes : DEFAULT_RESOURCE_BYTES,
    },
    hostFrames,
  )
  const report = await pack(items, {
    verify: verifyBytes,
    sink: output.sink,
    route: 'page',
    version: VERSION,
    losses: walked.losses,
    getters: walked.getters,
    shadowRoots: walked.shadowRoots,
    ...flags,
    url: walked.url,
    // The value read once above, so that a getter cannot give the browser side and the packer different answers.
    options: {
      ...(options.limits === undefined ? {} : { limits: options.limits }),
      ...(read.signal === undefined ? {} : { signal: read.signal }),
      ...(read.fonts === undefined ? {} : { fonts: read.fonts as FontsOption }),
    },
  })
  return { bytes: output.bytes(), report }
}

/**
 * Saves `document` as one HTML file and says what it lost. In a page, the getters are saved now,
 * after the page's scripts ran, so the report says `late-unflagged` or `late-flagged` and carries
 * `getters-unverified`. A host that can run a script at document start gets `early` or `isolated`
 * from `INSTALL_SCRIPT` instead.
 * Each image that the page shows is fetched with the page's own `fetch` (saved with the getters) and
 * embedded; `hooks.fetchResource` replaces that. An image that the page cannot read, such as a
 * cross-origin one without CORS, is `resource-unreadable` and the report is `partial`.
 * `hooks.closedShadowRoot` supplies the closed shadow roots that a page cannot read, and then the report says
 * `shadowRoots: 'tracked'`, unless a getter failed the native-code or name test when it was saved,
 * which makes it `open-only`.
 * A frame whose document the page can read is part of the copy. For any other frame `hooks.captureFrame`
 * supplies the records, and without it, or when it throws, the frame is written empty with
 * `frame-unreadable`.
 * Rejects with `UNSUPPORTED_OPTION` for an option a page cannot honor, `ABORTED` for an aborted
 * signal, and `INVALID_INPUT` for a document that is not HTML or breaks a limit.
 */
export function snapshot(
  document: Document,
  options: CaptureOptions = {},
  hooks: SnapshotHooks = {},
): Promise<SnapshotResult> {
  return snapshotWith(document, options, () => install('late'), hooks)
}
