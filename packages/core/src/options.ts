/** The part of `AbortSignal` that core uses; core's language library does not declare `AbortSignal`. */
export interface AbortSignalLike {
  readonly aborted: boolean
  readonly reason?: unknown
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void
  removeEventListener(type: 'abort', listener: () => void): void
}

/** What to do with the font files of a page; see `CaptureOptions.fonts`. */
export type FontsOption = 'embed' | 'local' | 'omit'

/** A route raises `UNSUPPORTED_OPTION` rather than ignoring an option it cannot honour. */
export interface CaptureOptions {
  /** true: run page scripts while capturing; saved files never contain scripts. */
  javascript?: boolean
  /** `file` reads a cookie file; `profile` uses a dedicated browser profile (Node and Bun only). */
  cookies?: 'isolated' | 'off' | { file: string } | { profile: string }
  viewport?: { width: number; height: number; scale?: number }
  /** true: scroll the page before the copy, to load lazy content. The default is true when driving Chrome and false in a page. */
  scroll?: boolean
  timeouts?: { totalMs?: number; loadMs?: number; settleMs?: number; scrollMs?: number }
  /** true: keep text typed into form fields. */
  formText?: boolean
  /** `poster` saves a media element's poster image; `embed` saves its media file. */
  media?: 'poster' | 'embed'
  /** `embed` saves font files; `local` relies on fonts installed on the reader's device; `omit` saves none. */
  fonts?: FontsOption
  limits?: { resourceBytes?: number; totalBytes?: number; nodes?: number; frameDepth?: number }
  /** true: allow addresses on private networks. */
  allowPrivateNetwork?: boolean
  signal?: AbortSignalLike
}

/**
 * Only the defaults that plan section 5.3 states. `scroll` depends on the route and `timeouts`
 * has no stated value yet. The defaults of `limits` are `DEFAULT_RESOURCE_BYTES`,
 * `DEFAULT_TOTAL_BYTES` and `DEFAULT_FRAME_DEPTH` in `limits.ts`, and `RECORD_LIMITS.nodes`.
 */
export const OPTION_DEFAULTS: Readonly<
  Pick<
    CaptureOptions,
    'javascript' | 'cookies' | 'viewport' | 'formText' | 'media' | 'fonts' | 'allowPrivateNetwork'
  >
> = {
  javascript: true,
  cookies: 'isolated',
  viewport: { width: 1280, height: 800 },
  formText: false,
  media: 'poster',
  fonts: 'embed',
  allowPrivateNetwork: false,
}
