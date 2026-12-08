/** `embedded` is a `loaded` resource written into the file; the others match `ResourceRecord.status`. */
export type ResourceOutcome = 'embedded' | 'failed' | 'blocked' | 'oversized'

export interface ReportResource {
  url: string
  outcome: ResourceOutcome
  /** Size of the raw resource, as the packer counted it; absent when no bytes arrived. */
  bytes?: number
  /** Hex SHA-256 digest that the packer computed; absent unless the resource was loaded and read in full. */
  sha256?: string
  /** The route or hook that fetched the bytes. */
  via?: string
}

export interface Loss {
  code: string
  detail: string
}

/** How the walker read the page's DOM getters, from safest to weakest. */
export const GETTERS_SOURCES = ['early', 'isolated', 'late-unflagged', 'late-flagged'] as const
export type GettersSource = (typeof GETTERS_SOURCES)[number]

/**
 * Whether the capture could look up closed shadow roots: `tracked` when the early hook in the page's
 * own world (or a host's `closedShadowRoot` hook) was there, `open-only` when only open roots
 * could be read (an isolated world, a late install, or a page that replaced `attachShadow`).
 * `tracked` is no proof that every closed root was found: the early hook sees only roots made by
 * the page's own `attachShadow` after document start. It misses roots that the HTML parser makes
 * from `<template shadowrootmode="closed">`, roots made by `setHTMLUnsafe`, roots made by cloning
 * a host with a clonable root, roots made through an `iframe`'s realm, and roots made before a late
 * injection. Suspect getters make it `open-only`, even with a host's hook.
 */
export const SHADOW_ROOTS_SOURCES = ['tracked', 'open-only'] as const
export type ShadowRootsSource = (typeof SHADOW_ROOTS_SOURCES)[number]

/** Things worth knowing about a capture that are not losses and do not change `status`. */
export const REPORT_FLAGS = ['frame-unavailable'] as const
export type ReportFlag = (typeof REPORT_FLAGS)[number]

/**
 * `status` is `partial` when a resource is not embedded or a loss drops content (`LOSS_DROPS_CONTENT`);
 * losses that drop no content keep it `complete`.
 *
 * A timeout with a usable page gives `status: 'partial'`.
 */
export interface Report {
  status: 'complete' | 'partial'
  /** Which route captured the page; free-form. */
  route: string
  /** Why the capture stopped; free-form. */
  stopReason: string
  url?: string
  finalUrl?: string
  capturedAt: string
  version: string
  resources: ReportResource[]
  losses: Loss[]
  /**
   * How the DOM getters were read: `early` (saved before page code ran), `isolated` (saved in an
   * isolated world, out of the page's reach), `late-unflagged` (saved after page code ran, and
   * no replacement seen) or `late-flagged` (replacement seen, with the loss `getters-replaced`).
   * Both late values carry `getters-unverified`: a page built to hide its tampering passes the
   * checks, so `late-unflagged` is no proof that the getters were clean.
   * A route that reads no live page leaves it out.
   */
  getters?: GettersSource
  /**
   * Whether closed shadow roots were tracked (`tracked`) or only open ones could be read
   * (`open-only`). A closed root is written open and adds no loss (D59), so this field is how a
   * caller learns that some closed roots may be missing. A route that reads no live page leaves it out.
   * `tracked` means that the lookup was there, not that it found every closed root. It misses roots
   * that the HTML parser makes from `<template shadowrootmode="closed">`, roots made by
   * `setHTMLUnsafe`, roots made by cloning a host with a clonable root, roots made through an
   * `iframe`'s realm, and roots made before a late injection. Suspect getters make it `open-only`.
   */
  shadowRoots?: ShadowRootsSource
  /** `frame-unavailable`: the frame that a late check compares with could not be made or read. */
  flags?: readonly ReportFlag[]
}

/**
 * The loss codes in use. `Loss.code` stays `string` so that a later step can add its own code
 * here without changing the type of a report.
 */
export const LOSS_CODES = [
  'frame-unreadable',
  'frame-over-limit',
  'resource-unreadable',
  'element-dropped',
  'element-dropped-by-policy',
  'attribute-dropped',
  'attribute-dropped-by-policy',
  'reference-dropped',
  'style-dropped',
  'state-dropped',
  'foreign-content-dropped',
  'media-type-refused',
  'invalid-nesting-dropped',
  'nesting-repaired',
  'quirks-mode-changed',
  'shadow-root-dropped',
  'getters-replaced',
  'getters-unverified',
  'control-character-replaced',
  'wait-timed-out',
  'address-cleaned',
  'storage-disabled',
  'private-network-allowed',
  'font-omitted',
  'font-timeline-untrusted',
] as const
