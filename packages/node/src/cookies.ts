import { type CaptureOptions, type Loss, PackmeinError } from '@packmein/cdp'

/** What a capture needs from its `cookies` option, before and after the page loads. */
export interface CookiePolicy {
  /**
   * Keys to merge into the fresh profile's `Default/Preferences` before Chrome starts. Chrome reads
   * them once, at launch, and applies them to every browser context.
   */
  preferences: Readonly<Record<string, unknown>>
  /** True when a cookie in the capture's context after the load means the promise was broken. */
  expectsNoCookies: boolean
  /** The losses that the option itself causes, for the report. */
  losses: readonly Loss[]
}

const STORAGE_DISABLED_DETAIL =
  'page storage, the Cache API and service workers are unavailable with cookies off, so the page may have rendered differently'

// Chrome's own content setting for cookies (2 is "block"), written as the profile preference that
// the settings page writes. No protocol method or header trick stopped a cookie from being sent and stored in Chrome 158:
// `Emulation.setDocumentCookieDisabled`, `Network.setCookieControls`, empty `Cookie` headers, `Fetch`
// interception and storage-access denial all failed (docs/research/capture-engine/byte-retrieval.md, "Cookies off needs a launch preference"); the settings page worked too, but it is private.
// The settings page itself is private and may change, so do not retry those, and rely on the check
// after the load (`requireNoStoredCookies`) to catch a Chrome that ignores this key.
const COOKIES_OFF_PREFERENCES = Object.freeze({
  profile: Object.freeze({
    default_content_setting_values: Object.freeze({ cookies: 2 }),
  }),
})

const ISOLATED: CookiePolicy = Object.freeze({
  preferences: Object.freeze({}),
  expectsNoCookies: false,
  losses: Object.freeze([]),
})
const OFF: CookiePolicy = Object.freeze({
  preferences: COOKIES_OFF_PREFERENCES,
  expectsNoCookies: true,
  // Always reported: packmein cannot know what the page would have done with storage.
  losses: Object.freeze([
    Object.freeze({ code: 'storage-disabled', detail: STORAGE_DISABLED_DETAIL }),
  ]),
})

/** Throws `INVALID_INPUT` unless `cookies` has the shape of the option; a cookie file or profile needs a text path. */
export function requireCookiesShape(cookies: unknown): void {
  if (cookies === undefined || cookies === 'isolated' || cookies === 'off') return
  if (typeof cookies === 'object' && cookies !== null && !Array.isArray(cookies)) {
    // Exactly one key, so that no other option can ride along with a file or a profile.
    const [key, ...others] = Object.keys(cookies)
    const path =
      key === 'file' || key === 'profile' ? (cookies as Record<string, unknown>)[key] : undefined
    if (others.length === 0 && typeof path === 'string' && path !== '') return
  }
  throw new PackmeinError(
    'INVALID_INPUT',
    "cookies must be 'isolated', 'off', { file: path } or { profile: path }",
  )
}

/**
 * What `cookies` asks of the launcher and of the capture. Each capture has a context of its own
 * (`createContext`), so `'isolated'`, the default, needs nothing more. A cookie file or a profile is
 * not supported yet and is refused, never ignored. The result is frozen and shared.
 */
export function cookiePolicy(cookies: CaptureOptions['cookies'] | undefined): CookiePolicy {
  requireCookiesShape(cookies)
  if (cookies === undefined || cookies === 'isolated') return ISOLATED
  if (cookies === 'off') return OFF
  throw new PackmeinError(
    'UNSUPPORTED_OPTION',
    "cookies: { file } and cookies: { profile } are not available yet; use 'isolated' or 'off'",
  )
}
