import { type GettersSource, type Loss, PackmeinError, type ReportFlag } from '@packmein/core'
import type { ClosedRoots } from './closed-roots.ts'
import { compareWithFrame } from './frame-check.ts'
import { type SavedGetters, saveGetters } from './getters.ts'
import type { CaptureRead, WalkLimits, WalkOptions, WalkResult } from './walk.ts'

/**
 * Where the install script runs. `new-document` is the page's own world at document start,
 * `isolated-world` an isolated world at document start, and `late` any time after page scripts ran.
 */
export type InstallMode = 'new-document' | 'isolated-world' | 'late'

/** What a late install can only say once the page was read: how far that read can be trusted. */
interface Judgement {
  readonly getters: GettersSource
  readonly flags: ReportFlag[]
  readonly losses: Loss[]
}

export interface Installed {
  readonly mode: InstallMode
  readonly saved: SavedGetters
  readonly getters: GettersSource
  readonly flags: readonly ReportFlag[]
  /**
   * Whether a getter failed the native-code or name test when it was saved. The getters that vouch
   * for a closed root (`ShadowRoot.host`, `shadowRoot`) may then be fakes, so the walk reports
   * `open-only`. The late frame comparison does not count: it runs after the read, and the field
   * must not change once the tree is read.
   */
  readonly getterSuspects: boolean
  /**
   * Early installs: `getters-replaced` when a suspect was found at save time. Late installs: always
   * empty; `judge` returns `getters-replaced` (if flagged) and `getters-unverified` with the read.
   */
  readonly losses: readonly Loss[]
  /**
   * `walk` as it was at document start, with these getters. A hook that the install script
   * defined carries it, so that a page that replaces a built-in later cannot change the code that
   * reads the page; the copy that a later script brings in its own bundle cannot promise that.
   * Always an own property, even when `undefined`: a lookup must not reach `Object.prototype`.
   */
  readonly walk: ((document: Document, options?: WalkOptions) => WalkResult) | undefined
  /**
   * Late installs only: judges the tree that `walk` read, so that the frame comparison covers the
   * very records that are returned. Always an own property, for the reason above.
   */
  readonly judge:
    | ((
        document: Document,
        read: CaptureRead,
        limits: WalkLimits,
        closedRoots: ClosedRoots | undefined,
      ) => Judgement)
    | undefined
  /**
   * The closed shadow roots that the page made after document start, when the install script wrapped
   * `attachShadow` (`new-document` mode only). The hook's own `walk` closes over it, and the frozen
   * hook shows `undefined`, so a page cannot ask for live roots. Always an own property.
   */
  readonly closedRoots: ClosedRoots | undefined
}

const REPLACED_NOTE =
  'A JavaScript function stands where a native getter was, which a harmless library can also cause.'
const DIFFERS_NOTE =
  'The page read through its own getters differs from a read through a fresh frame, so a getter may have been replaced.'

const UNVERIFIED_DETAIL =
  "The getters were saved after the page's scripts ran and could not be shown clean. A caller who needs proof uses the early hook."

function replacementLoss(saved: SavedGetters, suspects: readonly string[], differs: boolean): Loss {
  const reasons: string[] = []
  for (let at = 0; at < suspects.length; at++) saved.append(reasons, suspects[at])
  if (differs) saved.append(reasons, 'differs-from-frame')
  // Suspects name what a page replaced; a difference alone means a getter may be faked well.
  const note = suspects.length > 0 ? REPLACED_NOTE : DIFFERS_NOTE
  return { code: 'getters-replaced', detail: `${listed(reasons)}. ${note}` }
}

/**
 * Saved at document start, the getters are the browser's own. A suspect here means that something
 * ran first (another early script, or a host that registered too late), so the report says so.
 */
function early(
  mode: 'new-document' | 'isolated-world',
  saved: SavedGetters,
  suspects: readonly string[],
): Installed {
  const losses: Loss[] = []
  if (suspects.length > 0) saved.append(losses, replacementLoss(saved, suspects, false))
  return {
    mode,
    saved,
    getters: mode === 'isolated-world' ? 'isolated' : 'early',
    flags: [],
    getterSuspects: suspects.length > 0,
    losses,
    walk: undefined,
    judge: undefined,
    closedRoots: undefined,
  }
}

/** `names` joined by commas; no array method, because a late page may have replaced them. */
function listed(names: readonly string[]): string {
  let text = ''
  for (let at = 0; at < names.length; at++) text += `${at > 0 ? ', ' : ''}${names[at]}`
  return text
}

/**
 * The late checks: the look of each saved function, then, once the page is read, a read through
 * a fresh frame's own getters that must give the same tree.
 */
function late(saved: SavedGetters, suspects: readonly string[]): Installed {
  const judge = (
    document: Document,
    read: CaptureRead,
    limits: WalkLimits,
    closedRoots: ClosedRoots | undefined,
  ): Judgement => {
    const verdict = compareWithFrame(document, saved, read, limits, closedRoots)
    const differs = verdict === 'differs'
    const flagged = suspects.length > 0 || differs
    const flags: ReportFlag[] = []
    if (verdict === 'unavailable') saved.append(flags, 'frame-unavailable')
    const losses: Loss[] = []
    if (flagged) saved.append(losses, replacementLoss(saved, suspects, differs))

    // Always: a late read can never show its getters clean (D50).
    saved.append(losses, { code: 'getters-unverified', detail: UNVERIFIED_DETAIL })
    return { getters: flagged ? 'late-flagged' : 'late-unflagged', flags, losses }
  }
  return {
    mode: 'late',
    saved,
    getters: suspects.length > 0 ? 'late-flagged' : 'late-unflagged',
    flags: [],
    getterSuspects: suspects.length > 0,
    losses: [],
    walk: undefined,
    judge,
    closedRoots: undefined,
  }
}

/**
 * Saves the DOM getters and says how far they can be trusted. Run it at document start, before
 * page scripts (`new-document`, or `isolated-world` in an isolated world), or later (`late`), in
 * which case it also runs the checks that can find a replaced getter. Nothing runs on import.
 * Throws `INVALID_INPUT` when the page lacks a getter that the walker needs.
 */
export function install(mode: InstallMode): Installed {
  const { saved, suspects, missing } = saveGetters()
  if (missing.length > 0) {
    throw new PackmeinError('INVALID_INPUT', `the page lacks DOM getters: ${listed(missing)}`)
  }
  return mode === 'late' ? late(saved, suspects) : early(mode, saved, suspects)
}
